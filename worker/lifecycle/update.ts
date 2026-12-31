/**
 * `update`: steps U1 to U9 of the host lifecycle (research R4, R15). A managed host moves to a named
 * published version: staged beside the running one, checked against the release's checksums and the
 * expected one, tried once, switched in only when the host holds no runner — and switched back when
 * the new worker does not start or does not reach the server.
 *
 * The worker fetches from the project's release itself. Nothing here takes an address from the server.
 */
import { constants } from "fs";
import { access, chmod, readFile, rm, writeFile } from "fs/promises";
import { join } from "path";
import { LIFECYCLE, type ReasonCode, type RollbackCause } from "../../shared/lifecycle";
import type { InstallReport } from "../../shared/protocol";
import { canDrainForUpdate, isLoopbackUrl, type HelloResponse } from "../../shared/protocol";
import { assetFor, belowFloor, highestFloor, isReleaseVersion, isSha256, SUMS_FILE, UPDATE_FLOOR } from "../../shared/release";
import { compareVersions, VERSION } from "../../shared/version";
import { createWorkerClient, WorkerApiError } from "../client";
import { loadCredential } from "../credential";
import { createDocker, parseContainerList } from "../docker";
import type { Io } from "../main";
import type { Platform } from "../platform";
import { plistPath } from "../service";
import { systemPaths } from "../service-systemd";
import { directory, readJson, writePrivate } from "../state";
import { discardStaging, installedVersions, PROGRAM, point, pointed, promote, prune, readInstall, stage, stagingDir, type Stager } from "./layout";
import { assertReleaseBase, directorySource, httpSource, ReleaseRefusal, verify } from "./release";
import { createReporter, type Reporter } from "./report";
import { measureMachine, programRootOf } from "./setup";

export interface UpdateRecord {
  id: string;
  from: string;
  to: string;
  state: "switched" | "confirmed" | "rolled_back";
  switchedAt: number;
  /** Starts of the service since the switch, counted by the guard. */
  starts: number;
  cause?: RollbackCause;
  endedAt?: number;
  /** The server has been told how it ended (increment B). */
  reported?: boolean;
}

const updatePath = (home: string) => join(directory(home), "update.json");
const restartPath = (home: string) => join(directory(home), "restart-request.json");
export const readUpdate = (home: string) => readJson<UpdateRecord>(updatePath(home)).catch(() => null);
export const writeUpdate = (home: string, record: UpdateRecord) => writePrivate(home, updatePath(home), record);

/** The running service is asked to end with an error, so that its service manager starts it again on `current`. */
export const requestRestart = (home: string, at: number) => writePrivate(home, restartPath(home), { at });
export const restartRequested = async (home: string) => (await readJson<{ at: number }>(restartPath(home)).catch(() => null)) !== null;
export const clearRestartRequest = (home: string) => rm(restartPath(home), { force: true });
/** What a worker that ends in order to be started again exits with: an error to the service manager, which restarts on failure only. */
export const EXIT_RESTART = 75;

const now = (io: Io) => (io.clocks?.wall ?? Date.now)();
/** The version floor this worker's release sets, or null. A test states another through `io.updateFloor`. */
export const ownFloor = (io: Pick<Io, "updateFloor">): string | null => highestFloor(io.updateFloor === undefined ? UPDATE_FLOOR : io.updateFloor);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** How this worker is installed, for the server (FR-050) and for `status`. Measured, not remembered. */
export async function installReport(io: Io, platform: Platform): Promise<InstallReport> {
  const root = programRootOf(platform, io);
  const install = await readInstall(root);
  const current = install ? await pointed(root, "current") : null;
  // The asset is measured only for a managed install: a worker placed by hand is not replaced, so nothing is asked of the machine for it.
  const choice = install ? assetFor(await measureMachine(io)) : null;
  const asset = choice && "asset" in choice ? { asset: choice.asset } : {};
  const serviceThere = platform.name === "linux" ? await exists(systemPaths(io.root).unitPath) : await exists(plistPath(io.home));
  const service = install && serviceThere ? "managed" : serviceThere ? "manual" : "none";
  if (!install || current === null) return { layout: "manual", service, ...asset, selfUpdate: false, reason: "layout_not_managed" };
  // Where it is and whose it is, as the install itself records: a line shown for this host then names them rather than assumes them.
  const floor = ownFloor(io);
  const where = { root, ...(install.account ? { account: install.account } : {}), ...(floor ? { updateFloor: floor } : {}) };
  if (service !== "managed") return { layout: "managed", service, ...asset, ...where, selfUpdate: false, reason: "service_not_managed" };
  if (!(await writable(root))) return { layout: "managed", service, ...asset, ...where, selfUpdate: false, reason: "program_not_writable" };
  return { layout: "managed", service, ...asset, ...where, selfUpdate: true };
}

const exists = (path: string) => access(path).then(
  () => true,
  () => false
);
const writable = (path: string) => access(path, constants.W_OK).then(
  () => true,
  () => false
);

export interface UpdateOptions {
  to?: string;
  sha256?: string;
  from?: string;
  wait: boolean;
  /**
   * Ask the server to drain this host for the update, switch it and resume it afterwards (issue #119): the same
   * operation an operator starts in the dashboard. This command then changes nothing on the machine itself.
   */
  drain?: boolean;
  json: boolean;
}

/** A version that was fetched, verified, tried once and waits in its staging directory (U1 to U4 done). */
export interface Prepared {
  root: string;
  running: string;
  target: string;
  /** Who staged it: the name of its staging directory, and the only staging this stager ever removes. */
  by: Stager;
  /** The SHA-256 of the program as it was verified against the release's checksums (and the expected one, where one was given). */
  sha256: string;
}

/** The staged program of a prepared version. */
export const stagedProgram = (prepared: Pick<Prepared, "root" | "target" | "by">) => join(stagingDir(prepared.root, prepared.target, prepared.by), PROGRAM);

/**
 * Whether what was staged is still there and still the program that was verified: asked again just before the
 * switch, because between staging and switching hours may pass (a drain waits for jobs) and the directory is a
 * directory like any other. `expected` is a checksum that must hold besides the one it was verified by.
 */
export async function stagedIntact(prepared: Prepared, expected?: string): Promise<boolean> {
  const bytes = await readFile(stagedProgram(prepared)).catch(() => null);
  if (bytes === null) return false;
  const actual = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  return actual === prepared.sha256 && (expected === undefined || actual === expected);
}

export interface PrepareOptions {
  to?: string;
  sha256?: string;
  from?: string;
  /**
   * The instruction came from the server (increment B). Then a version and a checksum are both required; the
   * release is the project's and nothing else — no other base is read from anywhere — and an older version is
   * refused unless it was asked for as one.
   */
  remote?: { downgrade: boolean };
  /**
   * `--drain`: the rest is the server's to do. Asked in `hello`, before anything is fetched, whether it can; a
   * server that says it cannot, has no `hello`, or is of a version from before the route, is older, and the
   * command is refused there with nothing staged.
   */
  drain?: boolean;
  /** Told as each part begins, for whoever shows progress. Never part of the records. */
  onPhase?: (phase: "fetching" | "verifying") => void;
  /** Asked between the parts: a prepare that was cancelled stops there and removes what it staged. */
  cancelled?: () => boolean;
}

/**
 * U1 to U4: able, fetch, verify, self-test. Nothing that runs has changed when it returns: the version waits in
 * its staging directory. Null when a step refused or failed, which the reporter then holds; the staging is gone.
 */
export async function prepareUpdate(io: Io, platform: Platform, options: PrepareOptions, report: Reporter): Promise<Prepared | null> {
  const root = programRootOf(platform, io);
  /** The service stages for the server's instruction, the command for whoever typed it: neither ever removes the other's. */
  const by: Stager = options.remote ? "service" : "cli";
  /** The version being staged, once it is known to be one: the only name a staging directory is ever removed by. */
  let staging: string | null = null;
  try {
    // U1: able.
    const ability = await installReport(io, platform);
    if (!ability.selfUpdate) {
      report.refuse("able", ability.reason as ReasonCode, { path: root, owner: "another user" });
      return null;
    }
    const pending = await readUpdate(io.home);
    if (pending?.state === "switched") {
      report.refuse("able", "update_in_progress", { version: pending.to });
      return null;
    }
    const running = (await pointed(root, "current"))!;
    let target = options.to;
    let expected = options.sha256;
    let asked = "";
    if (options.remote && (target === undefined || expected === undefined)) throw new Error("An update asked for by the server names a version and a checksum.");
    // Another base is only ever the choice of whoever types this command, in its own environment: it is not
    // remembered by setup, not read from a file, and never named by the server. An update the server asked for
    // reads none: it is fetched from the project's release. One that is no release base is refused before anything is asked.
    const base = options.remote ? undefined : io.env.RUNNING_MAN_RELEASE_BASE?.trim() || undefined;
    if (base && !options.from) assertReleaseBase(base);
    /** What the server says of itself, where this command asks it: never for an update the server itself asked for. */
    let hello: HelloResponse | null = null;
    if (!options.remote) {
      const credential = await loadCredential(io.home, io.runner);
      if (!credential && options.drain) throw new Error("This host is not paired, so there is no server to ask. Without `--drain`, the update is this machine's alone.");
      if (!credential && target === undefined) throw new Error("This host is not paired, so there is no server to ask for its version. Give one with `--to <x.y.z>`.");
      if (credential) {
        const ca = credential.caCertPath ? await readFile(credential.caCertPath, "utf8") : undefined;
        const client = createWorkerClient({ url: credential.url, token: credential.token, ca, allowInsecureLoopback: isLoopbackUrl(credential.url), fetch: io.fetch });
        try {
          hello = await client.hello();
        } catch (error) {
          const older = error instanceof WorkerApiError && error.status === 404;
          // A server that cannot be asked cannot drain either: said before anything is fetched.
          if (options.drain && older) {
            report.refuse("able", "drain_unsupported");
            return null;
          }
          if (options.drain) throw new Error(`The server could not be asked whether it can drain this host: ${message(error)}`);
          if (target === undefined) throw new Error(older ? "This server is older and cannot say its version. Give one with `--to <x.y.z>`." : `The server could not be asked for its version: ${message(error)}`);
          // With `--to` the server is asked only for the floor its release sets. One that cannot be asked now sets
          // none that is known here: this worker's own floor still holds, and the staged worker's self-test asks the server again.
        }
      }
    }
    // Decided on what the server says of itself, not on how a route it lacks happens to answer. Only the one
    // release that has the route and does not say so yet is asked as before, and judged by how the route answers.
    if (options.drain && canDrainForUpdate(hello!) === "no") {
      report.refuse("able", "drain_unsupported");
      return null;
    }
    if (target === undefined) {
      // The server's version, and the checksum the server was built with for this machine's worker.
      target = hello!.serverVersion;
      if (ability.asset && isSha256(hello!.checksums?.[ability.asset])) expected = hello!.checksums![ability.asset];
      asked = " (the server's version)";
    }
    if (!isReleaseVersion(target)) throw new Error("A version is MAJOR.MINOR.PATCH, such as 0.8.1.");
    staging = target;
    if (expected !== undefined && !isSha256(expected)) throw new Error("`--sha256` is the 64 hexadecimal digits of the worker's SHA-256.");
    if (target === running) {
      report.refuse("able", "already_current", { version: running });
      return null;
    }
    // Never below a floor this worker knows: its own release's, and the one the server's release states. Whoever asks.
    const floor = highestFloor(ownFloor(io), hello?.updateFloor);
    if (belowFloor(target, floor)) {
      report.refuse("able", "below_floor", { version: target, floor });
      return null;
    }
    // Told by the server to go back, without it having been asked for as going back: not done.
    if (options.remote && !options.remote.downgrade && compareVersions(target, running) === -1) {
      report.refuse("able", "downgrade_refused", { running, version: target });
      return null;
    }
    report.step("able", "done", `from ${running} to ${target}${asked}`);

    // U2, U3: fetch and verify into the staging directory. Nothing that runs has changed.
    const choice = assetFor(await measureMachine(io));
    if ("refused" in choice) {
      report.refuse("fetch", "cpu_too_old", { model: "this machine", flags: choice.lacks?.join(", ") });
      return null;
    }
    // The other base, said before anything is fetched from it.
    if (base && !options.from) report.note(`Fetching from ${base}, as RUNNING_MAN_RELEASE_BASE says, not from the project's release.`);
    const source = options.from && !options.remote ? directorySource(options.from, target) : httpSource(target, { base, fetch: io.fetch });
    let fetched;
    try {
      options.onPhase?.("fetching");
      const [sums, bytes] = [new TextDecoder().decode(await source.read(SUMS_FILE)), await source.read(choice.asset)];
      options.onPhase?.("verifying");
      fetched = { bytes, sha256: verify(choice.asset, bytes, sums, target, { sha256: expected }) };
    } catch (error) {
      if (!(error instanceof ReleaseRefusal)) throw error;
      // The contract reports a download and a checksum as two steps; which one refused says which.
      const verifying = ["server_checksum_mismatch", "checksum_mismatch", "checksum_missing"].includes(error.code);
      if (verifying) report.step("fetch", "done", `${choice.asset} and SHA256SUMS of v${target} from ${source.from}`);
      report.refuse(verifying ? "verify" : "fetch", error.code, error.measured);
      return null;
    }
    // What an earlier attempt of this same stager left, of whatever version, goes now; the other stager's stays.
    await discardStaging(root, by);
    const staged = await stage(root, target, by);
    try {
      await writeFile(join(staged, PROGRAM), fetched.bytes, { mode: 0o755 });
      await chmod(join(staged, PROGRAM), 0o755);
    } catch (error) {
      await discardStaging(root, by);
      if ((error as NodeJS.ErrnoException).code !== "ENOSPC") throw error;
      report.refuse("fetch", "no_space", { path: root });
      return null;
    }
    report.step("fetch", "done", `${choice.asset} and SHA256SUMS of v${target} from ${source.from}`);
    report.step(
      "verify",
      expected === undefined ? "warning" : "done",
      expected === undefined
        ? `${choice.asset} matches SHA256SUMS of v${target}. No expected checksum was given, so it was checked against the release only`
        : `${choice.asset} matches SHA256SUMS of v${target} and the expected checksum`
    );
    if (options.cancelled?.()) {
      await discardStaging(root, by);
      return null;
    }

    // U4: the staged worker, run once by this one.
    const tested = await io.runner.run([join(staged, PROGRAM), "update", "selftest", "--expect", target]);
    if (tested.exitCode !== 0) {
      const said = tested.stdout.trim().split("\n").at(-1) ?? "";
      const code = (["wrong_version", "credential_unreadable", "refused_by_server", "server_unreachable"] as const).find((known) => said.startsWith(known));
      await discardStaging(root, by);
      report.refuse("selftest", code ?? "not_runnable", { message: (tested.stderr.trim() || said || `exit code ${tested.exitCode}`).split("\n").at(-1), actual: said.split(" ")[1], expected: target, url: "the server" });
      return null;
    }
    report.step("selftest", "done", `${target} runs here, reads the pairing and is accepted by the server`);
    return { root, running, target, by, sha256: fetched.sha256 };
  } catch (error) {
    if (staging !== null) await rm(stagingDir(root, staging, by), { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

/**
 * U6 and U7: the staged version takes its place and the service is asked to start again on it. From here the
 * update is undone, not cancelled. The service itself ends only at a contact at which it holds no runner.
 */
export async function switchUpdate(io: Io, prepared: Prepared, id: string, report: Reporter): Promise<void> {
  const { root, running, target } = prepared;
  await writeUpdate(io.home, { id, from: running, to: target, state: "switched", switchedAt: now(io), starts: 0 });
  await promote(root, target, prepared.by);
  await point(root, "current", target);
  report.step("switch", "done", `current is ${target}; ${running} is kept as known-good`);
  await requestRestart(io.home, now(io));
  report.step("restart", "done", "the service was asked to start again on the new version");
}

const ENDED_STATES = new Set(["done", "failed", "rolled_back", "cancelled", "skipped"]);
/** How often `update --drain --wait` asks the server how the update goes. */
export const WAIT_EVERY_MS = 5000;
/** After this many answers in a row that did not come (two minutes of them), `--wait` gives up waiting; it cancels nothing. */
export const WAIT_UNANSWERED_MAX = 24;

/**
 * `--drain`: this command has fetched, verified and tried the version (U1 to U4); it now asks the server to do
 * with this host what an operator asks for in the dashboard. The worker gives up no capacity on its own
 * authority: the server drains, the running service fetches and verifies again by the server's instruction and
 * switches when it holds no runner, and the server resumes what was served before. What was staged here is
 * removed first: the service stages its own.
 */
async function handOver(io: Io, prepared: Prepared, options: UpdateOptions, report: Reporter): Promise<number> {
  const sleep = io.sleep ?? Bun.sleep;
  const checksum = new Bun.CryptoHasher("sha256").update(await readFile(stagedProgram(prepared))).digest("hex");
  // Only what this command staged: the service may already hold this very version staged for the server's update.
  await discardStaging(prepared.root, prepared.by);
  const credential = await loadCredential(io.home, io.runner);
  if (!credential) throw new Error("This host is not paired, so there is no server to ask. Without `--drain`, the update is this machine's alone.");
  const ca = credential.caCertPath ? await readFile(credential.caCertPath, "utf8") : undefined;
  const client = createWorkerClient({ url: credential.url, token: credential.token, ca, allowInsecureLoopback: isLoopbackUrl(credential.url), fetch: io.fetch });
  let status;
  try {
    status = await client.requestUpdate(prepared.target, checksum);
  } catch (error) {
    // A server from before this has no such route; one that has it says why not, in its own words.
    if (error instanceof WorkerApiError && (error.status === 404 || error.status === 405)) report.refuse("quiesce", "drain_unsupported");
    else if (error instanceof WorkerApiError && error.status >= 400 && error.status < 500) report.refuse("quiesce", "drain_refused", { message: message(error) });
    else throw new Error(`The server could not be asked to drain this host: ${message(error)}`);
    return report.exitCode();
  }
  report.step("quiesce", "not_applicable", `the server was asked to drain this host, update it to ${prepared.target} and resume it (${status.updateId}); this command changed nothing`);
  report.note("The server stops giving this host new runners and withdraws idle ones; a job in progress finishes first and none is ended.");
  report.note("The service then switches to the new version, and the server serves the host again as before. It can be followed, and cancelled, in the dashboard.");
  if (!options.wait) return report.exitCode();
  let said = "";
  /** Answers that did not come, one after the other, and what the last one was. */
  let unanswered = 0;
  let lastError = "";
  for (;;) {
    const line =
      status.state === "waiting"
        ? status.waitsItsTurn
          ? "Waiting: another host is being updated first."
          : status.runners > 0
            ? `Waiting: this host holds ${status.runners} runner(s), ${status.busy} with a job.`
            : "Waiting: the host holds no runner; it is told to switch at its next contact."
        : status.state === "applying"
          ? "Switching to the new version."
          : null;
    if (line && line !== said) report.note((said = line));
    if (ENDED_STATES.has(status.state)) break;
    // Not an end at the server, which waits for someone to look; it is the end of what this command can wait for.
    if (status.state === "not_returned") {
      io.err(
        `The service was told to switch to ${status.version} and the server has not heard of it on that version in time. The server keeps this host held until someone has looked: \`running-man-worker update status\` says which version runs here and why, and the host's card in the dashboard has "Stop waiting for it". This command stops waiting and changed nothing.`
      );
      return 1;
    }
    await sleep(WAIT_EVERY_MS);
    try {
      status = await client.updateStatus(status.updateId);
      unanswered = 0;
    } catch (error) {
      if (error instanceof WorkerApiError && error.status >= 400 && error.status < 500 && error.status !== 429) throw new Error(`The server no longer says how the update goes: ${message(error)}`);
      // Not reached just now: asked again, but not for ever. Giving up asks nothing of the server and cancels nothing.
      lastError = message(error);
      if (++unanswered >= WAIT_UNANSWERED_MAX) {
        io.err(
          `The server did not say how the update goes ${unanswered} times in a row, over ${Math.round((unanswered * WAIT_EVERY_MS) / 60_000)} minutes (last: ${lastError}). This command stops waiting. It changed nothing here and asked the server to change nothing: the update goes on there, and can be followed and cancelled in the dashboard.`
        );
        return 1;
      }
    }
  }
  if (status.state === "done") {
    report.note(`Updated to ${status.version}. The server serves this host again as before.`);
    return report.exitCode();
  }
  io.err(status.message ?? `The update ended as ${status.state.replaceAll("_", " ")}. The server no longer holds this host for it.`);
  return 1;
}

/** U1 to U7. U8 or U9 follows in the service, after its restart. */
export async function update(io: Io, platform: Platform, options: UpdateOptions): Promise<number> {
  const report = createReporter("update", io.out, options.json);
  const sleep = io.sleep ?? Bun.sleep;
  let prepared: Prepared | null = null;
  // Refused before anything is measured, asked or staged: the two cannot do together what was asked.
  if (options.drain && options.from !== undefined) {
    report.refuse("able", "drain_with_from");
    return report.exitCode();
  }
  try {
    prepared = await prepareUpdate(io, platform, { to: options.to, sha256: options.sha256, from: options.from, drain: options.drain }, report);
    if (!prepared) return report.exitCode();
    const { root } = prepared;
    if (options.drain) return await handOver(io, prepared, options, report);

    // U5: no runner held.
    const docker = createDocker(io.runner);
    for (;;) {
      const listed = await docker.list();
      const held = listed.exitCode === 0 ? parseContainerList(listed.stdout).length : 0;
      if (held === 0) break;
      if (!options.wait) {
        await discardStaging(root, prepared.by);
        report.refuse("quiesce", "busy", { job: `${held} runner container(s)` });
        report.note("Drain the host in the dashboard first, or add `--wait`.");
        return report.exitCode();
      }
      report.note(`Waiting: this host holds ${held} runner(s).`);
      await sleep(5000);
    }
    report.step("quiesce", "done", "the host holds no runner");

    // U6, U7: the switch, and the service ends itself with an error at its next contact, to be started again on `current`.
    await switchUpdate(io, prepared, `local_${now(io).toString(36)}`, report);
    report.note("It starts again at its next contact with the server, and not while it holds a runner: no runner is ended for it.");
    report.note("It is confirmed at its first accepted contact with the server, or put back. `running-man-worker update status` says which.");
    return report.exitCode();
  } catch (error) {
    if (prepared) await rm(stagingDir(prepared.root, prepared.target, prepared.by), { recursive: true, force: true }).catch(() => {});
    io.err(message(error));
    return 1;
  }
}

/** U4, as the staged program: it runs, it is the version asked for, it reads the pairing, the server accepts it. */
export async function selftest(io: Io, expect: string | undefined): Promise<number> {
  if (expect !== VERSION) {
    io.out(`wrong_version ${VERSION}`);
    return 2;
  }
  let credential;
  try {
    credential = await loadCredential(io.home, io.runner);
  } catch {
    credential = null;
  }
  if (!credential) {
    io.out("credential_unreadable");
    return 2;
  }
  try {
    const ca = credential.caCertPath ? await readFile(credential.caCertPath, "utf8") : undefined;
    await createWorkerClient({ url: credential.url, token: credential.token, ca, allowInsecureLoopback: isLoopbackUrl(credential.url), fetch: io.fetch }).hello();
  } catch (error) {
    // A server older than this feature has no such route: that it answered is what could be learned.
    if (error instanceof WorkerApiError && error.status === 404) {
      io.out(VERSION);
      return 0;
    }
    io.out(error instanceof WorkerApiError && (error.status === 401 || error.status === 403) ? "refused_by_server" : `server_unreachable ${message(error)}`);
    return 2;
  }
  io.out(VERSION);
  return 0;
}

/**
 * Back to the known-good version (U9). Returns what it did, or null when there was nothing to go back to.
 *
 * An update is recorded as switched just before the links are touched, and as confirmed just after. Where the
 * machine stopped between two of those writes, the record says "switched" while the links agree with each other.
 * The links are what the service runs, so the record is settled from them: `current` is the target and
 * known-good has followed it — it was confirmed; otherwise the switch never took place. Either way the record
 * ends here, and does not hold every later update off as "in progress".
 *
 * A switch that never took place is no roll-back, whatever was asked for: its cause is `never_switched`. The same
 * cause is given by whoever knows that the new program was never started although the links had moved (the
 * switch failed after `current` was pointed, in the process that made it): the link goes back, and it is said as that.
 */
export async function rollBack(io: Io, platform: Platform, cause: RollbackCause): Promise<UpdateRecord | null> {
  const root = programRootOf(platform, io);
  const record = await readUpdate(io.home);
  const good = await pointed(root, "known-good");
  const current = await pointed(root, "current");
  if (good === null) return null;
  if (good === current) {
    if (record?.state !== "switched") return null;
    if (current === record.to) {
      await writeUpdate(io.home, { ...record, state: "confirmed", endedAt: now(io) });
      return null;
    }
    const never: UpdateRecord = { ...record, state: "rolled_back", cause: "never_switched", endedAt: now(io) };
    await writeUpdate(io.home, never);
    return never;
  }
  await point(root, "current", good);
  const ended: UpdateRecord = { ...(record ?? { id: `local_${now(io).toString(36)}`, from: good, to: current ?? "unknown", switchedAt: now(io), starts: 0 }), state: "rolled_back", cause, endedAt: now(io) };
  await writeUpdate(io.home, ended);
  return ended;
}

/**
 * The guard (contract §3): run by the known-good program before every start of the service. An
 * update that is switched and unconfirmed is counted; on the third start, or five minutes after
 * the switch, `current` goes back. A record of a switch that the links do not show — the machine
 * stopped between the record and the switch — is settled at once. It never fails the start.
 */
export async function guard(io: Io, platform: Platform): Promise<number> {
  try {
    await clearRestartRequest(io.home);
    const record = await readUpdate(io.home);
    if (record?.state !== "switched") return 0;
    const starts = record.starts + 1;
    const switchedIn = (await pointed(programRootOf(platform, io), "current")) === record.to;
    if (!switchedIn || starts >= LIFECYCLE.guardMaxStarts || now(io) - record.switchedAt >= LIFECYCLE.guardRollbackAfterMs) {
      const ended = await rollBack(io, platform, "did_not_start");
      if (ended) io.out(switchedIn && ended.cause !== "never_switched" ? `The update to ${record.to} did not come up; ${ended.from} is put back.` : `The update to ${record.to} was cut short before the switch; ${ended.from} runs as before.`);
    } else await writeUpdate(io.home, { ...record, starts });
  } catch (error) {
    io.err(`update guard: ${message(error)}`);
  }
  return 0;
}

/**
 * The service is about to end so as to be started again (U7): the time an unconfirmed update is judged
 * from is this moment, not the moment `update` was typed — the service may have waited for a runner to end.
 */
export async function markRestart(io: Io): Promise<void> {
  const record = await readUpdate(io.home);
  if (record?.state === "switched") await writeUpdate(io.home, { ...record, switchedAt: now(io) });
}

/** U8: the new worker's first accepted contact. The known-good link moves; all but two versions go. */
export async function confirmUpdate(io: Io, platform: Platform): Promise<UpdateRecord | null> {
  const record = await readUpdate(io.home);
  if (record?.state !== "switched" || record.to !== VERSION) return null;
  const root = programRootOf(platform, io);
  await point(root, "known-good", VERSION);
  await prune(root, [VERSION, record.from]);
  const confirmed: UpdateRecord = { ...record, state: "confirmed", endedAt: now(io) };
  await writeUpdate(io.home, confirmed);
  return confirmed;
}

/** Whether a running new worker has gone too long without an accepted contact and must put the previous one back. */
export async function overdue(io: Io): Promise<UpdateRecord | null> {
  const record = await readUpdate(io.home);
  return record?.state === "switched" && record.to === VERSION && now(io) - record.switchedAt >= LIFECYCLE.selfRollbackAfterMs ? record : null;
}

const CAUSES: Record<RollbackCause, string> = {
  did_not_start: "the new worker did not start",
  no_contact: "the new worker had no accepted contact with the server in time",
  credential_unreadable: "the new worker could not read the pairing",
  refused_by_server: "the server did not accept the new worker",
  by_hand: "asked for on this machine",
  never_switched: "the switch failed or was cut short before the new worker was ever started",
};

/** The floor a roll-back by hand is held to, and the version it would go back to when that is below it; null when it may go back. */
export async function rollbackBelowFloor(io: Io, platform: Platform): Promise<{ version: string; floor: string } | null> {
  const root = programRootOf(platform, io);
  const [good, current] = [await pointed(root, "known-good"), await pointed(root, "current")];
  const floor = ownFloor(io);
  return good !== null && good !== current && belowFloor(good, floor) ? { version: good, floor } : null;
}

/** What `status` and `update status` say about the install and the last update. */
export async function updateLines(io: Io, platform: Platform): Promise<string[]> {
  const root = programRootOf(platform, io);
  const report = await installReport(io, platform);
  const lines = [
    report.layout === "managed" ? `Installed: managed, in ${root} (${(await installedVersions(root)).sort().join(", ") || "no version"})` : "Installed: by hand (not in the managed layout)",
    `Runs: ${(await pointed(root, "current")) ?? VERSION} · known-good: ${(await pointed(root, "known-good")) ?? "none"}`,
    report.selfUpdate ? "Can update itself: yes (`running-man-worker update`)" : `Can update itself: no — ${report.reason === "program_not_writable" ? "the worker cannot replace its own program" : "installed by hand; run the setup command once, it keeps the pairing"}`,
  ];
  const record = await readUpdate(io.home);
  if (record) {
    const when = new Date(record.endedAt ?? record.switchedAt).toISOString();
    if (record.state === "switched") lines.push(`Update: switched to ${record.to} on ${when}, not yet confirmed (${record.starts} start(s) since)`);
    else if (record.state === "confirmed") lines.push(`Update: ${record.from} → ${record.to}, confirmed on ${when}`);
    else if (record.cause === "never_switched") lines.push(`Update: to ${record.to} was never switched in (${when}) — ${CAUSES.never_switched}. ${record.from} runs as before; nothing was put back`);
    else lines.push(`Update: to ${record.to} was rolled back to ${record.from} on ${when} — ${CAUSES[record.cause ?? "by_hand"]}`);
  }
  return lines;
}
