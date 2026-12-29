/**
 * The `run` command: say what is on this machine and what it offers, then poll, verify, claim, run
 * runners up to this machine's limit, report, clean up. Polling continues while
 * runners are up so that stop and retire can arrive. Runners kept from an
 * earlier process are adopted, never swept away.
 *
 * How a runner is started, listed, waited for and removed is its launch method's business
 * (worker/method.ts): the loop asks the method the offering names, and knows none itself (issue #59).
 * The machine's one limit counts the runners of every method together.
 */
import { DEFAULT_SLOTS } from "../shared/capacity";
import { isValidImageRef, RUNNER_ID_PATTERN, RUNNER_NAME_PATTERN } from "../shared/labels";
import {
  MAX_INVENTORY,
  MAX_RECONCILE_ITEMS,
  MAX_RECONCILE_JOURNAL_BYTES,
  type ContainerItem,
  type EngineReport,
  type InventoryEntry,
  type JournalEntry,
  type NetworkItem,
  type OfferingReport,
  type PollRequest,
  type ReconcileCause,
  type RunnerEventReport,
  type InstallReport,
  type StartRunner,
} from "../shared/protocol";
import { VERSION } from "../shared/version";
import { WAKE_EVERY_MS } from "../shared/recovery";
import { evaluateEngine, type Facts } from "../shared/verification";
import { offeringKey, parseOffering, type OfferingArch } from "../shared/offerings";
import { isolationSentences, type Isolation } from "../shared/isolation";
import { DEFAULT_RUNNER_LIMITS, type RunnerLimits } from "../shared/resources";
import { createBackoff } from "./backoff";
import { WorkerApiError, type WorkerClient } from "./client";
import { createDocker } from "./docker";
import type { CommandRunner } from "./exec";
import { measureEngine } from "./facts";
import { PLATFORMS, type Platform } from "./platform";
import type { Journal } from "./journal";
import type { Limit } from "./limits";
import type { Instance, LaunchMethod, Measurement, MethodFactory, Offered, Placement, RunOutcome } from "./method";
import { METHODS } from "./methods";
import type { StoredResources } from "./resources";
import { engineNote, type ActivitySampler } from "./activity";
import { createWakeDetector, systemClocks, type WakeClocks } from "./wake";

export interface LoopDeps {
  client: WorkerClient;
  /** The pairing this process speaks for; marked on what it creates. */
  hostId: string;
  journal: Journal;
  /** New for every process: the server reconciles with each one. */
  sessionId: string;
  runner: CommandRunner;
  env: Record<string, string | undefined>;
  processArch: string;
  /** The operating system this runs on, as measured. macOS where a caller says nothing, as before there was another. */
  platform?: Platform;
  log: (line: string) => void;
  signal: AbortSignal;
  /** Delay between retries and while waiting for the container to appear. */
  delayMs?: number;
  /** `running` counts the runners that are up here now, of every method; null when one of them cannot be listed. */
  onContact?: (ok: boolean, message: string, running: () => Promise<number | null>) => void | Promise<void>;
  onReconciled?: (cause: ReconcileCause) => void | Promise<void>;
  /** Whether runners here can reach each other, each time it has been measured. */
  onIsolation?: (isolation: Isolation) => void | Promise<void>;
  /** How this worker is installed, told to the server at each contact (009). */
  install?: InstallReport;
  /**
   * A poll answered with `update` (009 increment B): handed on as it came, with a way to ask how many runners this
   * machine holds or is starting now. Absent: this worker acts on no such instruction, and says so by not claiming to.
   */
  onUpdate?: (command: unknown, held: () => Promise<number | null>) => void | Promise<void>;
  /** A runner image this worker verified for use, by id: what removal of the host later takes away. */
  onImage?: (imageId: string) => void | Promise<void>;
  /** The machine owner's limit, read before every poll and every start. */
  limit?: () => Promise<Limit>;
  /** What the machine's owner has each runner given, read before every start and every report. */
  resources?: () => Promise<StoredResources>;
  /** For pacing measurements and noticing sleep. */
  clocks?: WakeClocks;
  /** How often to look for a sleep; tests make this short. */
  wakeEveryMs?: number;
  random?: () => number;
  /**
   * The launch methods of this worker, in the order what they offer is said. `METHODS` where a caller
   * says nothing; a test adds a stand-in of its own beside it.
   */
  methods?: readonly MethodFactory[];
  /** What the machine measured of itself (012): sent with every poll, and marked as taken when the server answers. */
  activity?: Pick<ActivitySampler, "report" | "accepted" | "noteEngine">;
}

/** In units of `delayMs`: how long before asking again about a kept container that could not be waited for. */
const REWAIT_UNITS = 5;
/** In units of `delayMs`: how long the end of a container that is no longer listed may take to be known here. */
const EXIT_KNOWN_UNITS = 5;
/** After these an outcome waits in the journal for the next contact. */
const REPORT_ATTEMPTS = 4;
export const ENGINE_EVERY_MS = 30_000;
export const IMAGE_EVERY_MS = 60_000;
/** An outage this long is reconciled after, even if the server does not ask. */
const OUTAGE_RECONCILE_MS = 60_000;

interface Launch {
  runnerId: string;
  name: string;
  /** The method that starts, or started, this runner. */
  method: LaunchMethod;
  stopRequested: boolean;
  /** The runner has been started and has not ended. */
  containerRunning: boolean;
  /** Its container has been seen: no longer a launch in progress. */
  started: boolean;
  /** Its container is gone, or will never exist: it no longer counts towards the limit. */
  released: boolean;
  /**
   * The place its method chose for a runner that may not be listed yet. Only that gap is
   * covered from here; a runner that exists says which place it holds itself. Null until one is chosen.
   */
  placement: Placement | null;
  /** Resolves once the end of its container is in the journal. */
  exitKept: Promise<void>;
  keptExit: () => void;
  done: Promise<void>;
}

function newLaunch(runnerId: string, name: string, up: boolean, method: LaunchMethod): Launch {
  const { promise, resolve } = Promise.withResolvers<void>();
  return {
    runnerId,
    name,
    method,
    stopRequested: false,
    containerRunning: up,
    started: up,
    released: false,
    placement: null,
    exitKept: promise,
    keptExit: resolve,
    done: Promise.resolve(),
  };
}

export async function runLoop(deps: LoopDeps): Promise<void> {
  const { client, log, signal } = deps;
  const docker = createDocker(deps.runner);
  const platform = deps.platform ?? PLATFORMS.darwin;
  /** "this Mac", "this host": what the machine is called in what is said on it. */
  const machine = platform.noun;
  const delayMs = deps.delayMs ?? 1000;
  const clocks = deps.clocks ?? systemClocks;
  const now = clocks.wall;
  const readLimit = deps.limit ?? (async (): Promise<Limit> => ({ maxRunners: DEFAULT_SLOTS }));
  const readResources = deps.resources ?? (async (): Promise<StoredResources> => ({ limits: DEFAULT_RUNNER_LIMITS }));
  const launches = new Map<string, Launch>();
  const sleep = (ms: number, abort?: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (abort?.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        abort?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      abort?.addEventListener("abort", done);
    });
  let limitWarning: string | undefined;
  async function maxRunners(): Promise<number> {
    const current = await readLimit();
    if (current.warning && current.warning !== limitWarning) log(`Warning: ${current.warning}`);
    limitWarning = current.warning;
    return current.maxRunners;
  }
  /** Every way this worker starts a runner. The loop below names none of them. */
  const methods: LaunchMethod[] = (deps.methods ?? METHODS).map((create) =>
    create({ runner: deps.runner, env: deps.env, processArch: deps.processArch, platform, now, log, delayMs, signal, maxRunners, resources: readResources, onImage: deps.onImage })
  );
  let engineMeasuredAt: number | null = null;
  /** A reconciliation that is owed, and why. */
  type Owed = { cause: ReconcileCause; gapMs: number };
  let owed = { cause: "start", gapMs: 0 } as Owed | null;
  let engineOk: boolean | null = null;
  /** Said when it begins and when it ends, not at every measurement. */
  let engineRefused = false;
  /** Whether the engine can be used, as reported to the server; a refusal of this user is said here too, with what to do. */
  function engineVerdict(...measured: Parameters<typeof evaluateEngine>): boolean {
    const verdict = evaluateEngine(...measured);
    const refused = verdict.code === "engine_not_permitted";
    if (refused && !engineRefused) log(`Container engine refused (engine_not_permitted): ${verdict.message}`);
    if (!refused && engineRefused && verdict.pass) log("The container engine can be used again.");
    if (refused || verdict.pass) engineRefused = refused;
    return verdict.pass;
  }
  let checking = false;
  /** Asked for after what is being sent was measured, so not answered by it. */
  let askedAgain: { imageRef: string; offering: string | undefined } | null = null;
  let measuring = false;
  /** The image each method last checked, by method: watched for another image behind the same name. */
  const lastImages = new Map<LaunchMethod, { ref: string; id: string | null; at: number; offering: string | undefined }>();
  /** What this machine is, as last measured: at the first engine measurement, and at every reconciliation. */
  let hostFacts: Facts["host"] | null = null;
  /** What this machine offers, and when that was measured. Null until every method has answered once: nothing is then said. */
  let offered: { set: Offered[]; at: number } | null = null;
  /** What each method last measured that it offers. A method that cannot measure now leaves its last answer standing. */
  const offeredBy = new Map<LaunchMethod, Offered[]>();
  let offeredSaid: string | null = null;

  /** The architecture checks are made for where the server names none: the machine's own; ARM64 where it has neither, which that check then refuses. */
  const ownArch = (host: Facts["host"] | null): OfferingArch => (host ? platform.nativeArch(host) : null) ?? "arm64";

  /**
   * The method that starts the offering a command names; the first where a server older than 0.6.0
   * names none. Undefined when it names one this worker cannot run: nothing is then measured or started for it.
   */
  function methodFor(offering: string | undefined): LaunchMethod | undefined {
    if (offering === undefined) return methods[0];
    const parsed = parseOffering(offering.toLowerCase());
    return parsed ? methods.find((method) => method.method === parsed.method && method.runs(parsed)) : undefined;
  }

  /** The complete set, as every poll carries it: the server replaces what it had. Nothing until an engine has answered. */
  function offeringsNow(): { offerings?: OfferingReport[] } {
    const measured = offered as { set: Offered[]; at: number } | null;
    if (!measured) return {};
    const measuredAgoMs = Math.max(0, now() - measured.at);
    return { offerings: measured.set.map((offering) => ({ ...offering, measuredAgoMs })) };
  }

  /**
   * What was just measured of the machine and its engine, as the set it offers: what each method offers,
   * in the methods' order. A method that could not measure (an engine that did not answer) leaves its last
   * answer standing. Until one has answered nothing is said; a method that has never answered is named to
   * the server as unable, which then leaves what that method offered as it was instead of withdrawing it.
   */
  async function noteOfferings(host: Facts["host"], engine: Facts["engine"], at: number): Promise<void> {
    for (const method of methods) {
      const measured = await method.offerings({ host, engine });
      if (measured !== null) offeredBy.set(method, measured);
    }
    // Nothing until a method has answered: the server takes the set for what the answering methods offer, and is
    // told which methods have not answered yet (`unable`), whose offerings it then leaves as they were.
    if (offeredBy.size === 0) return;
    const set = methods.flatMap((method) => offeredBy.get(method) ?? []);
    offered = { set, at };
    const said = set.map((offering) => offeringKey(offering)).join(", ") || "nothing";
    if (said !== offeredSaid) log(`This ${machine} offers: ${said}.`);
    offeredSaid = said;
  }
  let resourcesProblem: string | undefined;
  /** The last isolation result that was said in the log. */
  let isolationSaid: Isolation["result"] | null = null;
  /** Ended to cut short whatever is being waited for, after a sleep. */
  let interrupt = new AbortController();
  /** Requests under way, so that no outcome is sent twice at once. */
  const sending = new Map<JournalEntry, Promise<boolean>>();
  /** Runners with an outcome that whoever learnt it is still keeping or sending, and how many. */
  const reporting = new Map<string, number>();
  /** The server is being told what is here, and has not yet answered. */
  let telling = false;
  /** Moves on whenever what was measured before may no longer be so. */
  let era = 0;
  /** Runners to clean up once their launch has wound down. */
  const cleaning = new Set<string>();

  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

  /** What each runner is given, for the server to show; nothing when the setting cannot be read. */
  async function perRunner(): Promise<{ perRunner?: RunnerLimits }> {
    const current = await readResources();
    if (current.problem && current.problem !== resourcesProblem) log(`Warning: ${current.problem}`);
    resourcesProblem = current.problem;
    return current.problem ? {} : { perRunner: current.limits };
  }

  /**
   * Where one more runner of this launch's method goes, or why it must not be started. The places other
   * launches of the same method hold are theirs until they end; the method reads the rest from what is there.
   */
  async function place(self: Launch): Promise<{ placement: Placement } | { refused: string }> {
    return self.method.place({
      held: () => [...launches.values()].flatMap((l) => (l.method === self.method && l.placement !== null && !l.released ? [l.placement] : [])),
      hold: (placement) => void (self.placement = placement),
    });
  }

  /** One request; false when it is worth another later. */
  function send(entry: JournalEntry): Promise<boolean> {
    const under = sending.get(entry);
    if (under) return under;
    const sent = (async () => {
      try {
        await client.report(entry.runnerId, entry.event);
      } catch (error) {
        // A refusal is final: it would be refused again.
        if (!(error instanceof WorkerApiError && error.status < 500 && error.status !== 401)) return false;
        log(`Could not report ${entry.event.type}: ${message(error)}`);
      }
      await deps.journal.remove(entry);
      return true;
    })().finally(() => sending.delete(entry));
    sending.set(entry, sent);
    return sent;
  }

  /**
   * An outcome learnt after a sleep belongs to the account of that sleep, which
   * carries the journal and says why. Sent on its own it could arrive first, and
   * the server would not know what had ended the runner.
   */
  async function deliver(entry: JournalEntry): Promise<boolean> {
    if (!signal.aborted) {
      noticeSleep();
      if (telling || owed?.cause === "wake") return false;
    }
    return send(entry);
  }

  /** Sends this entry after anything older about the same runner: a removal must not arrive before the exit. */
  async function deliverInOrder(entry: JournalEntry): Promise<boolean> {
    for (const older of deps.journal.entries()) {
      if (older === entry) break;
      if (older.runnerId === entry.runnerId && !(await deliver(older))) return false;
    }
    return !deps.journal.entries().includes(entry) || deliver(entry);
  }

  /** Saved first, then sent. What cannot be sent now is kept, however long it takes. */
  async function report(runnerId: string, event: RunnerEventReport, kept?: () => void): Promise<void> {
    // In hand from before it is kept: it is in the journal while it is still being written there.
    reporting.set(runnerId, (reporting.get(runnerId) ?? 0) + 1);
    try {
      const entry = await deps.journal.append(runnerId, event, now());
      kept?.();
      for (let attempt = 1; attempt <= REPORT_ATTEMPTS; attempt++) {
        if (await deliverInOrder(entry)) return;
        if (attempt < REPORT_ATTEMPTS) await sleep(delayMs * attempt, signal.aborted ? undefined : signal);
      }
      log(`Cannot report ${event.type} yet. It is kept and will be sent when the server answers.`);
    } finally {
      const others = reporting.get(runnerId)! - 1;
      if (others > 0) reporting.set(runnerId, others);
      else reporting.delete(runnerId);
    }
  }

  /**
   * What earlier attempts, or an earlier process, left behind. In order. Runners with an
   * outcome in hand, or a request under way, can be passed over: one that hangs must not keep
   * the Mac from polling, and an outcome taken up here while it is still being kept would.
   */
  async function flush(passOver = false): Promise<void> {
    const busy = new Set(passOver ? [...reporting.keys(), ...[...sending.keys()].map((entry) => entry.runnerId)] : []);
    for (const entry of deps.journal.entries()) {
      if (busy.has(entry.runnerId)) continue;
      if (!(await deliver(entry))) return;
    }
  }

  /**
   * Removes everything of a runner, whichever method made it, and confirms nothing of it is left. Every
   * method is asked: a record of which one started it would be a memory, and this is asked of what is there.
   */
  async function removeContainers(runnerId: string): Promise<{ removed: boolean; detail?: string }> {
    let failed: { removed: false; detail?: string } | null = null;
    for (const method of methods) {
      const result = await method.remove(runnerId);
      if (!result.removed) failed ??= { removed: false, detail: result.detail };
    }
    return failed ?? { removed: true };
  }

  async function cleanUp(runnerId: string, name?: string, self?: Launch): Promise<void> {
    const result = await removeContainers(runnerId);
    // The server may hand out the freed slot before this report has returned.
    if (self && result.removed) self.released = true;
    const prefix = name ? `${name}: ` : "";
    log(prefix + (result.removed ? "Cleanup complete." : `Cleanup incomplete: ${result.detail}`));
    await report(runnerId, { type: "cleanup", containerRemoved: result.removed, detail: result.detail });
  }

  /** Cleaning up as asked by the server, after a launch that is just winding down. One that is up is for `stop`. */
  async function cleanUpAfter(runnerId: string): Promise<void> {
    const current = launches.get(runnerId);
    if (!current) return cleanUp(runnerId);
    if (current.containerRunning || cleaning.has(runnerId)) return;
    cleaning.add(runnerId);
    void current.done
      .then(() => cleanUp(runnerId))
      .catch((error) => log(`${runnerId}: Cleanup failed: ${message(error)}`))
      .finally(() => cleaning.delete(runnerId));
  }

  /** Reports a container that no launch is looking after as gone. */
  async function removeAndReport(runnerId: string): Promise<void> {
    const result = await removeContainers(runnerId);
    await report(runnerId, { type: "container_exited", exitCode: 137 });
    await report(runnerId, { type: "cleanup", containerRemoved: result.removed, detail: result.detail });
  }

  async function launch(start: StartRunner, self: Launch): Promise<void> {
    const say = (line: string) => log(`${start.name}: ${line}`);
    const method = self.method;
    log(`Start requested: ${start.name}. Checking this ${machine}...`);
    const measurement = await method.measure({ offering: start.offering, imageRef: start.imageRef, purpose: "launch" });
    const { facts, verdict } = measurement;
    for (const reason of verdict.reasons) say(`  refused (${reason.code}): ${reason.message}`);
    if (self.stopRequested) return say("Stopped before launch.");
    // Looked at again: a first image pull takes minutes, in which the owner can lower
    // the limit, and a count the engine did not give is not a count below it.
    let placed: { placement: Placement } | null = null;
    if (verdict.pass) {
      const [limit, present] = [await maxRunners(), await occupying(method)];
      if (present === null || present.size > limit) return decline(start, limit, present === null);
      // Before the claim as well: this machine knows its own limits, and a claim costs a GitHub
      // registration. The place chosen here is held by this launch until it ends.
      const chosen = await place(self);
      if ("refused" in chosen) return declineLimits(start, chosen.refused);
      placed = chosen;
      // A method that needs time to make its runner ready does so now: the launch secret is asked for only
      // once there is something to hand it to, and GitHub is asked for nothing that never comes up.
      if (method.ready) {
        const stopped = new AbortController();
        const watching = setInterval(() => (self.stopRequested || signal.aborted) && stopped.abort(), Math.min(delayMs, 250));
        let unready: string | null;
        try {
          unready = await method.ready({ runner: { id: start.id, name: start.name }, hostId: deps.hostId, measurement, placement: chosen.placement, stopped: stopped.signal, deadline: start.launchExpiresAt });
        } finally {
          clearInterval(watching);
        }
        if (self.stopRequested) unready ??= "stopped before it was ready";
        if (unready !== null) {
          await removeContainers(start.id);
          self.released = true;
          return declineLimits(start, `could not be made ready: ${unready}`);
        }
      }
    }

    // Claim even after a local refusal: the server decides and records the reason.
    let claimed;
    try {
      claimed = await client.claim(start.id, { sessionId: deps.sessionId, launchId: start.launchId, verification: facts });
    } catch (error) {
      say(`Claim refused: ${message(error)}`);
      return;
    }
    const { jitConfig } = claimed;
    const imageId = facts.image.id;
    if (!imageId || claimed.imageId !== imageId || !verdict.pass) {
      await report(start.id, { type: "start_failed", reason: `the claim did not match what this ${machine} verified` });
      return cleanUp(start.id, start.name, self);
    }

    const unprepared = self.stopRequested ? null : await method.prepare(start.id);
    if (unprepared !== null) {
      say(`The container could not be started: ${unprepared}`);
      await report(start.id, { type: "start_failed", reason: unprepared.slice(-400) });
      return cleanUp(start.id, start.name, self);
    }
    if (self.stopRequested || !placed) {
      await report(start.id, { type: "container_exited", exitCode: 0 });
      return cleanUp(start.id, start.name, self);
    }

    say("Verified. Starting the container.");
    let result: RunOutcome | null = null;
    self.containerRunning = true;
    // The launch secret goes to the method as a value, and nowhere else from here.
    const running = method
      .run({ runner: { id: start.id, name: start.name }, hostId: deps.hostId, measurement, placement: placed.placement, jitConfig })
      .then((r) => (result = r));

    // The method stays with its runner, so look for the runner to report it started.
    let containerId: string | null = null;
    while (!result && !containerId) {
      containerId = (await method.list(start.id))?.[0]?.containerId || null;
      if (!containerId && !result) await Promise.race([sleep(delayMs), running]);
    }
    if (containerId) {
      self.started = true;
      // A stop may have arrived before the container existed.
      if (self.stopRequested) await method.removeInstance(containerId);
      await report(start.id, { type: "container_started", containerId });
    }

    const finished = await running;
    self.containerRunning = false;
    if (!containerId && finished.neverStarted !== null && !self.stopRequested) {
      const reason = finished.neverStarted.replaceAll(jitConfig, "[redacted]");
      say(`The container could not be started: ${reason}`);
      await report(start.id, { type: "start_failed", reason: reason.slice(-400) });
    } else {
      // A container too short-lived to be seen did still start.
      if (!containerId) await report(start.id, { type: "container_started", containerId: start.name });
      say(`Runner exited with code ${finished.exitCode}.`);
      await report(start.id, { type: "container_exited", exitCode: finished.exitCode }, self.keptExit);
    }
    await cleanUp(start.id, start.name, self);
  }

  /** Before `claim`, so GitHub is never asked for a registration. */
  async function decline(start: StartRunner, limit: number, uncounted = false): Promise<void> {
    const why = uncounted ? "the containers already here cannot be counted" : `this ${machine} allows at most ${limit} runner(s) at once`;
    log(`${start.name}: Declined: ${why}.`);
    await report(start.id, { type: "declined", reason: "local_limit" });
  }

  /** Before `claim` too: what this machine's owner set, or what its engine has, does not allow another runner. */
  async function declineLimits(start: StartRunner, why: string): Promise<void> {
    log(`${start.name}: Declined: ${why}`);
    // A server before 0.5.1 reads the reason and ignores the detail.
    await report(start.id, { type: "declined", reason: "local_limit", detail: why.slice(0, 400) });
  }

  /**
   * Runner ids that count towards the limit, of every method together: runners present, and launches
   * that may still make one. Null when a method cannot list what it has.
   */
  async function occupying(launching?: LaunchMethod): Promise<Set<string> | null> {
    const ids = new Set<string>();
    for (const method of methods) {
      const listed = await method.list();
      if (listed !== null) lastListed.set(method, new Set(listed.map((instance) => instance.runnerId || instance.containerId)));
      // A count the method being launched with did not give is not a count below the limit. Another method that
      // cannot answer now is counted as it last was: its runners are not forgotten, and it does not stop this one.
      else if (methods.length === 1 || method === launching || launching === undefined) return null;
      for (const id of lastListed.get(method) ?? []) ids.add(id);
    }
    for (const current of launches.values()) if (!current.released) ids.add(current.runnerId);
    return ids;
  }

  /** What each method last listed, for counting it while it cannot answer. */
  const lastListed = new Map<LaunchMethod, Set<string>>();

  /** Watches a container this process did not start, as it would one it had. */
  function adopt(container: ContainerItem, method: LaunchMethod): void {
    const { runnerId, containerId } = container;
    const self = newLaunch(runnerId, runnerId, true, method);
    launches.set(runnerId, self);
    log(`${runnerId}: Keeping the container that is already running.`);
    // Waited for from now on: once a container has been removed its exit code is lost.
    let waiting = method.wait(containerId);
    self.done = (async () => {
      await report(runnerId, { type: "adopted", containerId });
      let exitCode: number | null = null;
      for (;;) {
        const code = await waiting;
        if (code !== null) {
          exitCode = code;
          break;
        }
        // Not being able to wait is not the same as the container having gone: an engine
        // that restarts ends every wait. Ask until it says which it is.
        const listed = await method.list(runnerId);
        if (listed !== null && !listed.some((c) => c.state === "running")) break;
        if (self.stopRequested || signal.aborted) {
          // Ctrl-C in a terminal ends the wait too. The runner is still removed and reported first.
          if ((await removeContainers(runnerId)).removed) {
            exitCode = 137;
            break;
          }
          log(`${runnerId}: Could not remove the container; it is left as it is.`);
          return;
        }
        await sleep(delayMs * REWAIT_UNITS, signal);
        waiting = method.wait(containerId);
      }
      self.containerRunning = false;
      log(`${runnerId}: Runner exited${exitCode === null ? "" : ` with code ${exitCode}`}.`);
      await report(runnerId, { type: "container_exited", exitCode }, self.keptExit);
      await cleanUp(runnerId, runnerId, self);
    })()
      .catch((error) => log(`${runnerId}: Runner failed: ${message(error)}`))
      .finally(() => launches.delete(runnerId));
  }

  /** Everything on this Mac that carries the mark, as the engine lists it now. */
  async function measured(): Promise<{ inventoryOk: boolean; unable?: string[]; containers: ContainerItem[]; networks: NetworkItem[] }> {
    const unlisted: LaunchMethod[] = [];
    const containers: Instance[] = [];
    const nets: NetworkItem[] = [];
    owners.clear();
    for (const method of methods) {
      const [listed, networks] = [await method.list(), method.leftovers ? await method.leftovers() : []];
      if (listed === null || networks === null) unlisted.push(method);
      for (const instance of listed ?? []) {
        if (!RUNNER_ID_PATTERN.test(instance.runnerId)) continue;
        containers.push(instance);
        owners.set(instance.containerId, method);
      }
      nets.push(...(networks ?? []).filter((n) => RUNNER_ID_PATTERN.test(n.runnerId)));
    }
    const whole = containers.length <= MAX_RECONCILE_ITEMS && nets.length <= MAX_RECONCILE_ITEMS;
    return {
      inventoryOk: unlisted.length === 0 && whole,
      ...(whole ? unableOf(unlisted) : {}),
      containers: containers.slice(0, MAX_RECONCILE_ITEMS),
      networks: nets.slice(0, MAX_RECONCILE_ITEMS),
    };
  }
  /**
   * The methods that cannot answer now, as the server is told: those that could not list what they have, and
   * those that have never yet said what they offer. Said only when another method could answer — a worker whose
   * every method is silent says what it always said, that its list is not to be relied on.
   */
  function unableOf(unlisted: readonly LaunchMethod[]): { unable?: string[] } {
    const unable = methods.filter((method) => unlisted.includes(method) || (offered !== null && !offeredBy.has(method)));
    noteUnable(unlisted);
    return unable.length > 0 && unable.length < methods.length ? { unable: unable.map((method) => method.method) } : {};
  }

  /** A method that stops or starts being listable changes what the server may conclude: it is reconciled with again. */
  let unlistedSaid: string | null = null;
  /** The methods that could not list, at the latest look. */
  let lastUnlisted: readonly LaunchMethod[] = [];
  function noteUnable(unlisted: readonly LaunchMethod[]): void {
    lastUnlisted = unlisted;
    const said = unlisted.map((method) => method.method).join(",");
    // A worker with one method has the engine's own verdict for this, as it always had.
    if (methods.length > 1 && unlistedSaid !== null && said !== unlistedSaid && unlisted.length < methods.length) {
      const fewer = said.length < unlistedSaid.length;
      for (const method of methods) {
        const was = unlistedSaid.split(",").includes(method.method);
        if (was !== unlisted.includes(method)) log(was ? `${method.method}: can be listed again.` : `${method.method}: cannot be listed now; its runners are left as they are, and nothing is started with it.`);
      }
      owed ??= { cause: fewer ? "engine_restored" : "engine_stopped", gapMs: 0 };
    }
    unlistedSaid = said;
  }

  /** Which method listed each instance at the last measurement: the one to wait with when it is adopted. */
  const owners = new Map<string, LaunchMethod>();

  /**
   * What is here, and the journal to match: a container that ended a moment ago is
   * unlisted before its launch has said so, and would read as one that was lost.
   */
  async function measuredWithExits() {
    const found = await measured();
    if (!found.inventoryOk && !found.unable) return found;
    const present = new Set(found.containers.map((c) => c.runnerId));
    const ending = [...launches.values()].filter((l) => l.started && !present.has(l.runnerId)).map((l) => l.exitKept);
    if (ending.length) await Promise.race([Promise.all(ending), sleep(delayMs * EXIT_KNOWN_UNITS, AbortSignal.any([signal, interrupt.signal]))]);
    return found;
  }

  /** What of the journal fits in one request. Anything older than that is sent first, by itself. */
  async function journalToTell(): Promise<JournalEntry[]> {
    const size = (entries: JournalEntry[]) => Buffer.byteLength(JSON.stringify(entries));
    while (size(deps.journal.entries()) > MAX_RECONCILE_JOURNAL_BYTES) {
      if (!(await send(deps.journal.entries()[0]!))) break;
    }
    const entries = deps.journal.entries();
    while (size(entries) > MAX_RECONCILE_JOURNAL_BYTES) entries.pop();
    return entries;
  }

  /** Says what is really here, does exactly what the server answers, and says how that went. */
  async function reconcile(cause: ReconcileCause, gapMs: number): Promise<void> {
    // A ticket this process held across a sleep has expired.
    if (cause === "wake") {
      for (const current of launches.values()) {
        if (current.containerRunning) continue;
        current.stopRequested = true;
        current.released = true;
      }
    }
    era++;
    const until = AbortSignal.any([signal, interrupt.signal]);
    for (const method of methods) await method.sweep?.(cause);
    const errors: Facts["errors"] = [];
    const host = await platform.measureHost(deps.runner, deps.processArch, errors);
    hostFacts = host;
    const measuredAt = now();
    const engine = await measureEngine(docker, deps.env, errors);
    engineOk = engineVerdict(engine, errors.filter((e) => e.check.startsWith("engine")), ownArch(host));
    await noteOfferings(host, engine, measuredAt);
    // Before the containers are listed: a launch whose container appears meanwhile is then in
    // both, never in neither, which would read as a launch that came to nothing.
    const launching = [...launches.values()].filter((l) => !l.started && !l.stopRequested).map((l) => l.runnerId);
    const found = await measuredWithExits();
    // Those being retried as well: without them a container that ended reads as one that was lost.
    const sent = await journalToTell();
    const answer = await client.reconcile(
      {
        workerVersion: VERSION,
        sessionId: deps.sessionId,
        cause,
        gapMs,
        maxRunners: await maxRunners(),
        host,
        engine: { facts: engine, errors: errors.filter((e) => e.check.startsWith("engine")), ...(await perRunner()) },
        ...found,
        launching,
        journal: sent,
      },
      until
    );
    for (const entry of sent) await deps.journal.remove(entry);
    telling = false;

    // A launch the server has cancelled must never be claimed.
    for (const runnerId of answer.cancelled) {
      const current = launches.get(runnerId);
      if (current) current.stopRequested = true;
    }
    const removed: Array<{ runnerId: string; removed: boolean; detail?: string }> = [];
    for (const decision of answer.decisions) {
      if (!RUNNER_ID_PATTERN.test(decision.runnerId)) continue;
      const current = launches.get(decision.runnerId);
      if (decision.action === "remove") {
        log(`${current?.name ?? decision.runnerId}: Removing (${decision.reason}).`);
        if (current) current.stopRequested = true;
        removed.push({ runnerId: decision.runnerId, ...(await removeContainers(decision.runnerId)) });
      } else if (decision.action === "leave") {
        log(`${decision.runnerId}: Left alone: the server has no record of it. See \`running-man-worker cleanup\`.`);
      } else if (!current) {
        const container = found.containers.find((c) => c.runnerId === decision.runnerId && c.state === "running");
        if (container) adopt(container, owners.get(container.containerId) ?? methods[0]!);
      }
    }
    const left = await measuredWithExits();
    // What ended meanwhile is told before it is seen to be missing.
    await flush();
    era++;
    try {
      await client.reconcileResult(answer.reconciliationId, { removed, ...left }, until);
    } catch (error) {
      if (!(error instanceof WorkerApiError && error.status === 409)) throw error;
      log("A newer reconciliation replaced this one.");
    }
    log("Reconciled with the server.");
    await deps.onReconciled?.(cause);
  }

  /** The early check the server asks for. Runs beside the loop: a first pull takes minutes. */
  function check(imageRef: string, trigger: "requested" | "image_changed", offering?: string): void {
    if (!isValidImageRef(imageRef)) return;
    const method = methodFor(offering);
    if (method === undefined) {
      log(`Ignoring a check for ${offering!.slice(0, 80)}, which this worker cannot run.`);
      return;
    }
    if (checking) {
      if (!measuring && trigger === "requested") askedAgain = { imageRef, offering };
      return;
    }
    checking = measuring = true;
    void (async () => {
      let measurement: Measurement;
      let isolation: Isolation | undefined;
      let begun: number;
      // Measured on both sides of a sleep or a reconciliation, it would pass for one made since.
      do {
        begun = era;
        measurement = await method.measure({ offering, imageRef, purpose: "check" });
        // With the checks and from the image they verified; never for each launch.
        isolation = measurement.verdict.pass && !signal.aborted ? await method.isolation?.(measurement) : undefined;
        noticeSleep();
      } while (begun !== era && !signal.aborted);
      measuring = false;
      const verification = measurement.facts;
      lastImages.set(method, { ref: imageRef, id: verification.image.id, at: now(), offering });
      await method.checked?.(imageRef, measurement);
      if (isolation) {
        if (isolation.result !== isolationSaid) log(`${isolationSentences(machine)[isolation.result]} (${isolation.observed})`);
        isolationSaid = isolation.result;
        await deps.onIsolation?.(isolation);
      }
      // Which offering was measured: the one asked for, else this machine's own.
      await client.checks({ imageRef, verification, trigger, offering: measurement.offering, ...(isolation ? { isolation } : {}) });
    })()
      .catch((error) => log(`Could not send the image check: ${message(error)}`))
      .finally(() => {
        checking = measuring = false;
        const again = askedAgain;
        askedAgain = null;
        if (again !== null && !signal.aborted) check(again.imageRef, "requested", again.offering);
      });
  }

  /** Another image behind the same name is looked at before anything is started from it. */
  async function watchImage(): Promise<void> {
    for (const [method, lastImage] of lastImages) {
      if (!method.imageId || checking || now() - lastImage.at < IMAGE_EVERY_MS) continue;
      lastImage.at = now();
      const id = await method.imageId(lastImage.ref);
      if (id !== null && id !== lastImage.id) check(lastImage.ref, "image_changed", lastImage.offering);
    }
  }

  async function begin(start: StartRunner): Promise<void> {
    // These reach a command line, so only accept the shapes the server generates.
    if (!RUNNER_ID_PATTERN.test(start.id) || !RUNNER_NAME_PATTERN.test(start.name) || !isValidImageRef(start.imageRef)) {
      log("Ignoring a start command with unexpected values.");
      return;
    }
    if (launches.has(start.id)) return;
    const limit = await maxRunners();
    const method = methodFor(start.offering);
    const present = await occupying(method);
    // An engine that is down is for the checks to report; they come before the second look.
    if (present && !present.has(start.id) && present.size >= limit) return decline(start, limit);
    if (method === undefined) {
      // Never claimed: GitHub is not asked for a registration nothing here could use.
      log(`Start requested: ${start.name}. Checking this ${machine}...`);
      log(`${start.name}: Declined: this worker cannot run ${start.offering!.slice(0, 80)}.`);
      await report(start.id, { type: "start_failed", reason: "this worker does not run that offering" });
      return;
    }
    const self = newLaunch(start.id, start.name, false, method);
    launches.set(start.id, self);
    self.done = launch(start, self)
      .catch((error) => log(`${start.name}: Runner failed: ${message(error)}`))
      .finally(() => launches.delete(start.id));
  }

  async function stop(current: Launch): Promise<void> {
    current.stopRequested = true;
    if (current.containerRunning) await removeContainers(current.runnerId);
    // With no `docker run` under way none will come.
    else current.released = true;
  }

  /** The server has withdrawn the registration; only a job already here may keep the container. */
  async function retire(runnerId: string): Promise<void> {
    const current = launches.get(runnerId);
    // The launch notices before its `docker run` and reports the rest itself.
    if (current && !current.containerRunning) {
      current.stopRequested = true;
      return;
    }
    // Asked of what is there: the method that lists it is the one that can say whether a job runs in it.
    let container: Instance | undefined;
    let owner: LaunchMethod | undefined;
    let listedAll = true;
    for (const method of current ? [current.method] : methods) {
      const listed = await method.list(runnerId);
      if (listed === null) listedAll = false;
      else if (listed[0]) [container, owner] = [listed[0], method];
      if (container) break;
    }
    if (listedAll && !container) {
      // Still being created: the server asks again.
      if (current) return;
      return removeAndReport(runnerId);
    }
    const job = container ? await owner!.job(container.containerId) : "unknown";
    if (job !== "none") {
      log(`${current?.name ?? runnerId}: Not retiring: ${job === "running" ? "a job is running" : "cannot tell whether a job is running"}.`);
      await report(runnerId, { type: "retire_declined", reason: job === "running" ? "job_running" : "cannot_tell" });
      return;
    }
    log(`${current?.name ?? runnerId}: Retiring the idle runner.`);
    if (current) await stop(current);
    else await removeAndReport(runnerId);
  }

  /** What is really there, asked of the engine rather than remembered. */
  async function inventory(): Promise<{ inventoryOk: boolean; unable?: string[]; runners: InventoryEntry[] }> {
    const unlisted: LaunchMethod[] = [];
    const found = new Set<string>();
    for (const method of methods) {
      const listed = await method.list();
      if (listed === null) unlisted.push(method);
      for (const instance of listed ?? []) if (RUNNER_ID_PATTERN.test(instance.runnerId)) found.add(instance.runnerId);
    }
    const runners: InventoryEntry[] = [...found].map((runnerId) => ({ runnerId, container: "running" }));
    // A launch whose method cannot be listed is not said to have nothing: it may well be running.
    for (const [runnerId, launch] of launches) if (!found.has(runnerId) && !unlisted.includes(launch.method)) runners.push({ runnerId, container: "absent" });
    const whole = runners.length <= MAX_INVENTORY;
    return { inventoryOk: unlisted.length === 0 && whole, ...(whole ? unableOf(unlisted) : {}), runners: runners.slice(0, MAX_INVENTORY) };
  }

  /** How many runners are up here now, of every method; null when one of them cannot be listed. */
  async function runningNow(): Promise<number | null> {
    let count = 0;
    for (const method of methods) {
      const listed = await method.list();
      if (listed === null) return null;
      count += listed.filter((instance) => instance.state === "running").length;
    }
    return count;
  }

  /** As `runningNow`, and counting a runner that is being started and has not ended: none of either may be lost to an update. */
  async function heldNow(): Promise<number | null> {
    const up = await runningNow();
    if (up === null) return null;
    return Math.max(up, [...launches.values()].filter((launch) => !launch.released).length);
  }

  /** At most every 30 seconds; observations only, the server decides. */
  async function engine(): Promise<EngineReport | undefined> {
    const at = now();
    if (engineMeasuredAt !== null && at - engineMeasuredAt < ENGINE_EVERY_MS) return undefined;
    engineMeasuredAt = at;
    const errors: Facts["errors"] = [];
    // What the machine is does not change while this runs: measured once, and again at every reconciliation.
    hostFacts ??= await platform.measureHost(deps.runner, deps.processArch, []);
    const facts = await measureEngine(docker, deps.env, errors, (info, endpoint) => deps.activity?.noteEngine(engineNote(info, platform.name, endpoint)));
    const ok = engineVerdict(facts, errors, ownArch(hostFacts));
    await noteOfferings(hostFacts, facts, at);
    if (engineOk !== null && ok !== engineOk) owed = { cause: ok ? "engine_restored" : "engine_stopped", gapMs: 0 };
    engineOk = ok;
    return { measuredAgoMs: Math.max(0, now() - at), facts, errors, ...(await perRunner()) };
  }

  async function stopAll(): Promise<void> {
    const remaining = [...launches.values()];
    for (const current of remaining) await stop(current);
    await Promise.all(remaining.map((current) => current.done));
  }

  const backoff = createBackoff(deps.random);
  /** The delays are those of a 1 s unit; tests shorten the unit. */
  const wait = () => sleep((backoff.next() * delayMs) / 1000, AbortSignal.any([signal, interrupt.signal]));
  let contact = null as boolean | null;
  let lostAt: number | null = null;

  const detector = createWakeDetector(clocks, deps.wakeEveryMs);
  function noticeSleep(): void {
    const gap = detector.check();
    if (gap === null) return;
    log(`This ${machine} was asleep for about ${Math.round(gap / 1000)} s.`);
    owed = { cause: "wake", gapMs: gap };
    era++;
    backoff.reset();
    interrupt.abort();
  }
  const watchingSleep = setInterval(noticeSleep, deps.wakeEveryMs ?? WAKE_EVERY_MS);
  /** Reconciliations asked for one after another, with nothing else in between. */
  let resyncs = 0;
  const resyncBackoff = createBackoff(deps.random);

  /** Contact is gone, or the credential is: the only two ways a request here matters. */
  async function failed(error: unknown): Promise<void> {
    await deps.onContact?.(false, message(error), runningNow);
    if (error instanceof WorkerApiError && error.status === 401) {
      await stopAll();
      throw new CredentialRefused(machine);
    }
    if (contact !== false) log(`Cannot reach the server: ${message(error)}. Retrying.`);
    contact = false;
    lostAt ??= now();
    await wait();
  }

  try {
    log("Waiting for work. Press Ctrl-C to stop.");
    while (!signal.aborted) {
      if (interrupt.signal.aborted) interrupt = new AbortController();
      const reconciling = owed as Owed | null;
      if (reconciling) {
        owed = null;
        telling = true;
        try {
          await reconcile(reconciling.cause, reconciling.gapMs);
          backoff.reset();
        } catch (error) {
          if (signal.aborted) break;
          // Cut short on purpose, after a sleep, which is what is owed now.
          if (interrupt.signal.aborted) continue;
          if (error instanceof WorkerApiError && error.status === 404) {
            log("The server cannot reconcile; update it to the same version as this worker.");
          } else {
            owed ??= reconciling;
            telling = false;
            await failed(error);
            continue;
          }
        } finally {
          telling = false;
        }
      }

      const limit = await maxRunners();
      const listed = await inventory();
      const measuredEngine = await engine();
      const request: PollRequest = {
        workerVersion: VERSION,
        sessionId: deps.sessionId,
        maxRunners: limit,
        inventoryOk: listed.inventoryOk,
        runners: listed.runners,
        // Said after the engine was measured, which is when a method first says what it offers: a method is not
        // named as unable in the very poll that carries its first answer.
        ...(listed.inventoryOk || listed.unable ? unableOf(lastUnlisted) : {}),
        engine: measuredEngine,
        ...offeringsNow(),
        ...(deps.install ? { install: deps.install } : {}),
      };
      // Last, so that "how long ago" is said as the poll leaves.
      const activity = deps.activity?.report();
      if (activity) request.activity = activity;
      let command;
      try {
        command = await client.poll(request, AbortSignal.any([signal, interrupt.signal]));
      } catch (error) {
        if (signal.aborted) break;
        // The measurement did not arrive.
        if (request.engine) engineMeasuredAt = null;
        // Cut short on purpose, after a sleep.
        if (interrupt.signal.aborted) continue;
        await failed(error);
        continue;
      }
      // The server has them: they are not sent again.
      if (activity) deps.activity?.accepted(activity);
      if (contact === false) log("Back in contact.");
      await deps.onContact?.(true, "connected", runningNow);
      contact = true;
      backoff.reset();
      const outage = lostAt === null ? 0 : now() - lostAt;
      lostAt = null;
      if (outage >= OUTAGE_RECONCILE_MS) owed ??= { cause: "contact_restored", gapMs: outage };

      if (command.command !== "resync") {
        resyncs = 0;
        resyncBackoff.reset();
      }
      switch (command.command) {
        case "resync":
          owed ??= { cause: "server_requested", gapMs: 0 };
          // Something the last one could not settle: an engine that lists containers but not networks, say.
          if (++resyncs > 1) await sleep((resyncBackoff.next() * delayMs) / 1000, AbortSignal.any([signal, interrupt.signal]));
          continue;
        case "check":
          check(command.imageRef, "requested", command.offering);
          break;
        case "start":
          await begin(command.runner);
          break;
        case "stop": {
          const current = launches.get(command.runnerId);
          log(`${current?.name ?? command.runnerId}: Stop requested.`);
          if (current) await stop(current);
          else if (RUNNER_ID_PATTERN.test(command.runnerId)) await removeAndReport(command.runnerId);
          break;
        }
        case "retire":
          if (RUNNER_ID_PATTERN.test(command.runnerId)) await retire(command.runnerId);
          break;
        case "cleanup":
          if (RUNNER_ID_PATTERN.test(command.runnerId)) await cleanUpAfter(command.runnerId);
          break;
        case "update":
          // Never while a runner would be lost: the handler asks, and switches only when the answer is none.
          await deps.onUpdate?.(command, heldNow);
          await sleep(Math.min(delayMs, 250), AbortSignal.any([signal, interrupt.signal]));
          break;
        case "none":
        default:
          await flush(true);
          await watchImage();
          // The server holds the poll; this only guards against a hot loop.
          await sleep(Math.min(delayMs, 250), AbortSignal.any([signal, interrupt.signal]));
          break;
      }
    }

    if (launches.size > 0) {
      log("Stopping: removing the active runner containers first.");
      await stopAll();
    }
  } finally {
    clearInterval(watchingSleep);
  }
}

export class CredentialRefused extends Error {
  constructor(noun: "Mac" | "host" = "Mac") {
    super(`The server no longer accepts this ${noun}'s credential. Run \`unpair\`, then pair again.`);
  }
}
