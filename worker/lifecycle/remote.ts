/**
 * An update asked for by the server (009 increment B; contracts/worker-api.md "Threat model"). The server
 * answers a poll with a version and a checksum, and nothing else. What this worker then does is what `update`
 * typed on the machine does, by the same code: it fetches that version of its own asset from the project's
 * release, checks it against the release's checksums and against the server's, tries it once, and switches
 * only when the machine holds no runner. An instruction cannot name an address, a file or a command, and
 * nothing in it is ever run.
 */
import { rm } from "fs/promises";
import { isReasonCode } from "../../shared/lifecycle";
import { scrubText } from "../../shared/scrub";
import { parseUpdateInstruction, UPDATE_DETAIL_MAX, type UpdateEvent } from "../../shared/update";
import { WorkerApiError } from "../client";
import type { Io } from "../main";
import type { Platform } from "../platform";
import type { Secrets } from "../secrets";
import { discardStaging, pointed, stagingDir, versionDir } from "./layout";
import { createReporter } from "./report";
import { prepareUpdate, readUpdate, rollBack, stagedIntact, switchUpdate, writeUpdate, type Prepared, type UpdateRecord } from "./update";

export interface RemoteUpdaterDeps {
  io: Io;
  platform: Platform;
  /** Tells the server; rejects when it could not be told. */
  send: (updateId: string, event: UpdateEvent) => Promise<void>;
  log: (line: string) => void;
  /** The launch secrets this process holds: whatever an update logs or tells the server is cleared of them first. */
  secrets?: Pick<Secrets, "scrub" | "scrubbed">;
}

const REPORT_WITHIN_MS = 24 * 60 * 60_000;

/**
 * How an update that was not confirmed is told to the server. One that was never switched in is said with
 * `switched: false`, and with a cause a server from before that field knows: that server reads the roll-back it
 * always read, and a server that knows the field ends the update as failed, never switched.
 */
export const rolledBack = (record: Pick<UpdateRecord, "cause" | "from" | "to">): UpdateEvent =>
  record.cause === "never_switched"
    ? { type: "rolled_back", cause: "did_not_start", from: record.to, to: record.from, switched: false }
    : { type: "rolled_back", cause: record.cause ?? "by_hand", from: record.to, to: record.from };

interface Job {
  id: string;
  version: string;
  state: "preparing" | "staged" | "switched";
  cancelled: boolean;
  prepared: Prepared | null;
  /** Ends when the preparation has: for a test, and for nothing else. */
  done: Promise<void>;
}

export interface RemoteUpdater {
  /** A poll's answer. `held` says how many runners this machine has now, or null when it cannot say. */
  handle(command: unknown, held: () => Promise<number | null>): Promise<void>;
  /** At each accepted contact: what the server has not yet been told, and how the last update ended. */
  flush(): Promise<void>;
  /** The preparation under way, if any. */
  settled(): Promise<void>;
}

/** The server answered: the event is dealt with, whatever the answer was. Anything else is tried again. */
const answered = (error: unknown) => error instanceof WorkerApiError && error.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 429;

export function createRemoteUpdater(deps: RemoteUpdaterDeps): RemoteUpdater {
  const { io, platform } = deps;
  const log = (line: string) => deps.log(deps.secrets ? deps.secrets.scrub(line) : line);
  const send = (updateId: string, event: UpdateEvent) => deps.send(updateId, deps.secrets ? deps.secrets.scrubbed(event) : event);
  let job: Job | null = null;
  let queue: Array<{ updateId: string; event: UpdateEvent }> = [];
  let flushing: Promise<void> = Promise.resolve();

  const say = (updateId: string, event: UpdateEvent) => {
    // Progress is only ever the latest: an older phase that was never sent is not sent after a newer one.
    if (event.type === "progress") queue = queue.filter((entry) => !(entry.updateId === updateId && entry.event.type === "progress"));
    queue.push({ updateId, event });
  };

  async function drain(): Promise<void> {
    while (queue.length > 0) {
      const next = queue[0]!;
      try {
        await send(next.updateId, next.event);
      } catch (error) {
        if (!answered(error)) return;
      }
      queue = queue.filter((entry) => entry !== next);
    }
    // How the last update ended, said by whichever version runs now: kept on disk until the server has it.
    const record = await readUpdate(io.home).catch(() => null);
    if (!record || record.reported || record.state === "switched") return;
    // One that ended long ago, before the server could be told of any: not news.
    if ((io.clocks?.wall ?? Date.now)() - (record.endedAt ?? record.switchedAt) > REPORT_WITHIN_MS) return void (await writeUpdate(io.home, { ...record, reported: true }).catch(() => {}));
    const event: UpdateEvent = record.state === "confirmed" ? { type: "confirmed", version: record.to } : rolledBack(record);
    try {
      await send(record.id, event);
    } catch (error) {
      if (!answered(error)) return;
    }
    await writeUpdate(io.home, { ...record, reported: true }).catch(() => {});
    if (job?.id === record.id) job = null;
  }

  // One after another: what is said while one is under way is sent by the next, never left behind.
  const flush = (): Promise<void> => (flushing = flushing.then(drain, drain));

  async function prepare(current: Job, sha256: string, downgrade: boolean): Promise<void> {
    const records: string[] = [];
    const report = createReporter("update", (line) => records.push(line), true);
    let prepared: Prepared | null = null;
    let failure: string | null = null;
    try {
      prepared = await prepareUpdate(
        io,
        platform,
        {
          to: current.version,
          sha256,
          remote: { downgrade },
          onPhase: (phase) => {
            say(current.id, { type: "progress", phase });
            void flush();
          },
          cancelled: () => current.cancelled,
        },
        report
      );
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    if (current.cancelled) {
      if (prepared) await rm(stagingDir(prepared.root, prepared.target, prepared.by), { recursive: true, force: true }).catch(() => {});
      if (job === current) job = null;
      say(current.id, { type: "cancelled" });
      log(`Update to ${current.version}: cancelled before it was installed. Nothing changed.`);
    } else if (prepared) {
      current.prepared = prepared;
      current.state = "staged";
      say(current.id, { type: "prepared" });
      log(`Update to ${current.version}: fetched from the project's release, checked against its checksums and the server's, and tried. It is installed when this machine holds no runner.`);
    } else {
      const refusal = report.records.find((entry) => entry.result === "refused");
      const code = refusal?.code && isReasonCode(refusal.code) ? refusal.code : "failed";
      const detail = scrubText(refusal?.detail ?? failure ?? "").slice(0, UPDATE_DETAIL_MAX);
      if (job === current) job = null;
      say(current.id, { type: "prepare_failed", code, ...(detail ? { detail } : {}) });
      log(`Update to ${current.version}: not installed — ${detail || code}`);
    }
    await flush();
  }

  return {
    flush,
    settled: () => job?.done ?? Promise.resolve(),
    async handle(command, held) {
      const instruction = parseUpdateInstruction(command);
      if (!instruction) {
        // Not a version and a checksum: nothing of it is used, and where it names an update the server is told.
        const id = (command as { updateId?: unknown } | null)?.updateId;
        log("The server sent an update instruction that is not a version and a checksum. It was not acted on.");
        if (typeof id === "string" && /^upd_[A-Za-z0-9_-]{6,40}$/.test(id)) {
          say(id, { type: "prepare_failed", code: "invalid_instruction" });
          await flush();
        }
        return;
      }
      const { updateId: id, version, sha256 } = instruction;
      if (instruction.action === "prepare") {
        if (job?.id === id) {
          // Told again: the answer that carried it once may have been lost, and so may what was said back.
          if (job.state === "staged") say(id, { type: "prepared" });
          return flush();
        }
        if (job && job.state !== "staged") {
          say(id, { type: "prepare_failed", code: "update_in_progress", detail: `An update to ${job.version} is in progress on this host.` });
          return flush();
        }
        // What an earlier instruction staged and nobody came back for is dropped for this one.
        if (job?.prepared) await rm(stagingDir(job.prepared.root, job.prepared.target, job.prepared.by), { recursive: true, force: true }).catch(() => {});
        const current: Job = { id, version, state: "preparing", cancelled: false, prepared: null, done: Promise.resolve() };
        job = current;
        log(`Update to ${version} asked for by the server. Fetching it from the project's release.`);
        // Beside the loop: this machine goes on serving and polling while it fetches.
        current.done = prepare(current, sha256, instruction.downgrade === true).catch((error) => log(`Update to ${version}: ${error instanceof Error ? error.message : String(error)}`));
        return;
      }
      if (instruction.action === "cancel") {
        if (job?.id === id && job.state === "switched") return;
        if (job?.id === id && job.state === "preparing") {
          // Said when the step under way has ended and what it staged is gone.
          job.cancelled = true;
          return;
        }
        if (job?.id === id) {
          if (job.prepared) await rm(stagingDir(job.prepared.root, job.prepared.target, job.prepared.by), { recursive: true, force: true }).catch(() => {});
          log(`Update to ${job.version}: cancelled. What was fetched is removed; nothing changed.`);
          job = null;
        }
        say(id, { type: "cancelled" });
        return flush();
      }
      // apply
      if (job?.id === id && (job.state === "switched" || job.state === "preparing")) return flush();
      if (job?.id !== id || !job.prepared) {
        // Already switched by this process's predecessor: it says how it ended by itself.
        const record = await readUpdate(io.home).catch(() => null);
        if (record?.id !== id) say(id, { type: "apply_refused", code: "not_prepared" });
        return flush();
      }
      // The last look before anything changes: a runner here is never ended for an update.
      const runners = await held();
      if (runners !== 0) {
        say(id, { type: "apply_refused", code: "busy", ...(runners === null ? {} : { runners }) });
        log(
          runners === null
            ? `Update to ${version}: waiting until it can be told whether this ${platform.noun} holds a runner. What runs one kind of runner cannot be listed now, and what it held was not kept; nothing is ended on a guess. It is installed once that answers and it holds none.`
            : `Update to ${version}: this ${platform.noun} holds ${runners} runner(s). It is installed when it holds none; none is ended for it.`
        );
        return flush();
      }
      // Staged hours ago, perhaps: it is switched in only if it is still there and still the program that was
      // verified, by the release's checksum and by the one this very instruction states. Otherwise nothing is
      // switched and the server is told that nothing is prepared here; it may ask for it to be fetched again.
      const other = await readUpdate(io.home).catch(() => null);
      if (other?.state === "switched" || !(await stagedIntact(job.prepared, sha256))) {
        await rm(stagingDir(job.prepared.root, job.prepared.target, job.prepared.by), { recursive: true, force: true }).catch(() => {});
        job = null;
        say(id, { type: "apply_refused", code: "not_prepared" });
        log(
          other?.state === "switched"
            ? `Update to ${version}: not installed by this instruction — an update typed on this ${platform.noun} has switched to ${other.to} and is not yet confirmed. Nothing else was changed.`
            : `Update to ${version}: what was fetched and verified is no longer here as it was verified, so it is not installed. Nothing changed; the server is told, and may ask for it to be fetched again.`
        );
        return flush();
      }
      say(id, { type: "progress", phase: "installing" });
      await flush();
      const report = createReporter("update", () => {}, true);
      try {
        await switchUpdate(io, job.prepared, id, report);
      } catch (error) {
        // The switch failed in this very process, so the new program was never started, wherever it stopped: before
        // the links moved (nothing to put back) or after (`current` goes back). Settled as never switched, and said
        // as that by `flush`: not as a roll-back, because the host never left the version it runs.
        await discardStaging(job.prepared.root, job.prepared.by).catch(() => {});
        await rollBack(io, platform, "never_switched").catch(() => null);
        // What was put in place for the switch and is not what runs: not left behind as an installed version.
        const { root, target } = job.prepared;
        if ((await pointed(root, "current").catch(() => null)) !== target) await rm(versionDir(root, target), { recursive: true, force: true }).catch(() => {});
        job = null;
        log(`Update to ${version}: could not be installed, and the new version was never started; the version that runs goes on as before — ${scrubText(error instanceof Error ? error.message : String(error)).slice(0, UPDATE_DETAIL_MAX)}`);
        return flush();
      }
      job.state = "switched";
      say(id, { type: "progress", phase: "restarting" });
      log(`Update to ${version}: installed. Starting again on it; the version before is kept and is put back if this one does not reach the server.`);
      return flush();
    },
  };
}
