/** `running-man-worker`: the side of Running Man that runs on a host, a Mac or a Linux machine (contracts/worker-cli.md). */
import { randomBytes } from "crypto";
import { resolve } from "path";
import { parseArgs } from "util";
import { homedir } from "os";
import { isValidImageRef } from "../shared/labels";
import { DEFAULT_RUNNER_IMAGE } from "../shared/runner-image";
import { decodePairingToken, isLoopbackUrl, PAIRING_TOKEN_PREFIX } from "../shared/protocol";
import { VERSION } from "../shared/version";
import { isolationNotMeasured, isolationNotice, isolationSentences, type Isolation, type MachineNoun } from "../shared/isolation";
import {
  capacityNote,
  capacityRefusal,
  cpuHintEnvironment,
  cpuHintsText,
  DEFAULT_PIDS_LIMIT,
  describeRunnerLimits,
  limitAbsence,
  reservedSum,
  reservedTable,
  reservedText,
  type Reserved,
  isCpuCount,
  isMemoryBytes,
  isPidsLimit,
  isRootUser,
  MAX_PIDS_LIMIT,
  MIN_PIDS_LIMIT,
  parseMemory,
  withCpuHints,
  type EngineCapacity,
  type RunnerLimits,
} from "../shared/resources";
import { checkTitle, ENGINE_NOT_PERMITTED, evaluateNative, isEnginePermissionRefusal, isLinuxHost } from "../shared/verification";
import { LINUX_ARM64_SBX, offeringKey } from "../shared/offerings";
import { createWorkerClient, WorkerApiError, type FetchLike } from "./client";
import { bunCommandRunner, type CommandRunner } from "./exec";
import { cleanup } from "./cleanup";
import { loadCredential, type TokenStore } from "./credential";
import { enginePlatform, measureOfferings, PLATFORMS, resolvePlatform, UnsupportedPlatform, type Platform } from "./platform";
import { createDocker, parseContainerList } from "./docker";
import { createJournal } from "./journal";
import { createKeychain } from "./keychain";
import { archOf, collectFacts, measureEngine } from "./facts";
import { measureIsolation } from "./isolation";
import { limitPath, readLimit, writeLimit, type Limit } from "./limits";
import { ENGINE_USAGE, engineCheck, engineCommand, engineStatus, limitOffering } from "./engine-cli";
import { readSbxConfig } from "./engine-config";
import type { OwnerKind } from "./kinds";
import { dockerContainer, methodsOf, OWNER_KINDS, sbxSandbox } from "./methods";
import { CredentialRefused, runLoop, type LoopTimer } from "./loop";
import type { MethodFactory } from "./method";
import { createSbxMethod, type SbxOptions } from "./methods/sbx";
import { measureCapacity, measureImageUser, readResources, resourcesPath, writeResources, type StoredResources } from "./resources";
import { measureReserved } from "./reserved";
import {
  clearStopped,
  createLogSink,
  createService,
  findOnPath,
  loadStopped,
  logPath,
  saveStopped,
  SERVICE_ENV,
} from "./service";
import {
  acquireRunLock,
  deleteState,
  loadLastContact,
  loadLastIsolation,
  loadLastReconciliation,
  loadState,
  saveLastContact,
  saveLastIsolation,
  saveLastReconciliation,
  saveState,
  statePath,
  useConfigHome,
} from "./state";
import type { WakeClocks } from "./wake";
import { createActivitySampler, cpuShare, engineNote, readMachine, SOURCES, systemReaders, type ActivityReaders } from "./activity";
import { SAMPLE_EVERY_MS } from "../shared/activity";
import { LIFECYCLE, sentence } from "../shared/lifecycle";
import { isManagedProgram } from "./lifecycle/layout";
import { pulledImagesPath, remove } from "./lifecycle/remove";
import { programRootOf, setup } from "./lifecycle/setup";
import { createSecrets } from "./secrets";
import { createRemoteUpdater } from "./lifecycle/remote";
import { REMOTE_UPDATE } from "../shared/update";
import { clearRestartRequest, confirmUpdate, EXIT_RESTART, guard, installReport, markRestart, overdue, readUpdate, requestRestart, restartRequested, rollBack, rollbackBelowFloor, selftest, update, updateLines } from "./lifecycle/update";
import { createSystemdService, isAccountName, SYSTEMD_SERVICE, systemPaths, accountHomeOf, troubleLines, type SystemdService } from "./service-systemd";
import { readInstall } from "./lifecycle/layout";
import { heldPath, readJson, writePrivate } from "./state";

export interface Io {
  runner: CommandRunner;
  env: Record<string, string | undefined>;
  processArch: string;
  /**
   * The operating system this process runs on (`process.platform`), which `uname -s` then has to
   * confirm. Left out by the suites that were written when there was only macOS: they stand for a Mac.
   */
  osPlatform?: string;
  home: string;
  out: (line: string) => void;
  err: (line: string) => void;
  fetch?: FetchLike;
  /** Aborted to stop `run` (Ctrl-C). */
  signal: AbortSignal;
  delayMs?: number;
  clocks?: WakeClocks;
  wakeEveryMs?: number;
  /** How `run` waits, and what it spreads its retries with: the real timer and `Math.random` where nothing is said. */
  timer?: LoopTimer;
  random?: () => number;
  /** The absolute path of this program, for the login service to start. */
  program?: string;
  /** Asks the person at the Mac before something is removed. */
  confirm?: () => Promise<boolean>;
  /** Where the machine's own directories begin: empty on a real machine; a test puts a machine under a directory of its own. */
  root?: string;
  /** Runs one command with the terminal, for the single `sudo` of setup and removal; what it exits with. */
  escalate?: (argv: string[], stdin?: string) => Promise<number>;
  /** The pairing token: from standard input, or typed at a prompt that does not echo. Never from an argument. */
  readCode?: (from: "stdin" | "prompt") => Promise<string | null>;
  /** A typed answer to a question that `--yes` does not answer. */
  ask?: (question: string) => Promise<string>;
  /** The version floor for updates of this worker's release. Left out: the release's own (`UPDATE_FLOOR`); a test states another. */
  updateFloor?: string | null;
  /** Waiting, in the lifecycle commands; a test does not wait. */
  sleep?: (ms: number) => Promise<unknown>;
  /** The launch methods `run` uses (worker/method.ts). The worker's own where nothing is said; a test adds a stand-in. */
  methods?: readonly MethodFactory[];
  /** The kinds of runner an owner can turn on by a command of their own (worker/kinds.ts). This build's own where nothing is said; a test names them. */
  kinds?: readonly OwnerKind[];
  /** For the test by data of engine runners: where a test listens and what it takes for this machine's address. */
  sbx?: SbxOptions;
  /** How the machine's own activity is read (012). Left out: `run` measures and reports none, as a worker before 0.9.0. */
  activityReaders?: (os: "linux" | "darwin") => ActivityReaders;
}

export const EXIT = { ok: 0, error: 1, refused: 2, checkFailed: 3 } as const;

/** Commands that read or change the pairing: on a managed Linux host they are the service account's. */
const AS_THE_ACCOUNT = new Set(["pair", "check", "run", "status", "unpair", "limit", "resources", "hardening", "cleanup", "update", "engine"]);

const kindsOf = (io: Io): readonly OwnerKind[] => io.kinds ?? OWNER_KINDS;
/** The usage, with the commands of the kinds this build has. */
const usageOf = (io: Io): string => [USAGE, ...kindsOf(io).map((kind) => kind.usage)].join("\n");

/** A kind's own maximum is never more than the kind may ever have, whatever the file says. */
function withinCeilings(io: Io, limit: Limit): Limit {
  if (!limit.offerings) return limit;
  const offerings = { ...limit.offerings };
  for (const kind of kindsOf(io)) if (offerings[kind.offering] !== undefined) offerings[kind.offering] = Math.min(offerings[kind.offering]!, kind.ceiling);
  return { ...limit, offerings };
}

/** The launch methods of a run: the one every machine has, and each kind its owner turned on. Undefined: the loop's own. */
async function methodsFor(io: Io, platform: Platform): Promise<readonly MethodFactory[] | undefined> {
  if (io.methods) return io.methods;
  const on: MethodFactory[] = [];
  if (methodsOf(platform.name, io.processArch).includes(sbxSandbox) && (await readSbxConfig(io.home)).state !== "absent") on.push((context) => createSbxMethod(context, io.sbx));
  for (const kind of kindsOf(io)) if (await kind.enabled(io.home)) on.push(kind.method(io));
  return on.length ? [dockerContainer, ...on] : undefined;
}

const USAGE = `Usage:
  running-man-worker setup [--account <name>] [--max <1-8>] [--cpus <n>] [--memory <size>] [--ca-cert <file>] [--json]
  running-man-worker remove [--now] [--yes] [--keep-images] [--json]
  running-man-worker update [--to <x.y.z>] [--sha256 <hex>] [--from <directory>] [--wait] [--drain] [--json]
  running-man-worker update status|rollback
  running-man-worker pair [--code-stdin] [--ca-cert <file>] [--allow-insecure-loopback] [--token-store keychain|file]
  running-man-worker check [--image <ref>] [--json]
  running-man-worker activity [--json]
  running-man-worker run
  running-man-worker status
  running-man-worker limit [<1-8>]
${ENGINE_USAGE}
  running-man-worker resources [--cpus <n>] [--memory <size>] [--pids <n>]
  running-man-worker resources --cpu-hints on|off
  running-man-worker resources --clear
  running-man-worker hardening [on|off]
  running-man-worker service install|uninstall|start|stop|status
  running-man-worker service logs [-n <lines>]
  running-man-worker cleanup [--yes]
  running-man-worker unpair
  running-man-worker --version`;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The platform of the machine this runs on: measured where the caller says which program this is,
 * a Mac's otherwise. Asked for when a command first needs it, so that a command refused for what
 * it was given has still run nothing.
 */
type Measured = () => Promise<Platform>;
function platformOf(io: Io): Measured {
  let found: Promise<Platform> | null = null;
  return () => (found ??= io.osPlatform === undefined ? Promise.resolve(PLATFORMS.darwin) : resolvePlatform(io.runner, io.osPlatform));
}

async function pair(
  io: Io,
  measured: Measured,
  token: string,
  caCert: string | undefined,
  allowInsecureLoopback: boolean,
  asked: TokenStore | undefined
): Promise<number> {
  let client;
  let payload;
  const caCertPath = caCert ? resolve(caCert) : undefined;
  try {
    payload = decodePairingToken(token);
    const ca = caCertPath ? await Bun.file(caCertPath).text() : undefined;
    client = createWorkerClient({ url: payload.url, ca, allowInsecureLoopback, fetch: io.fetch });
  } catch (error) {
    io.err(message(error));
    return EXIT.refused;
  }

  const platform = await measured();
  const store = asked ?? platform.tokenStores[0]!;
  if (!platform.tokenStores.includes(store)) {
    io.err(`There is no login Keychain on this ${platform.noun}. The credential is kept in a private file here: leave \`--token-store\` out.`);
    return EXIT.refused;
  }
  const keychain = createKeychain(io.runner);
  if (store === "keychain") {
    // Looked at before the single-use code is spent.
    const probe = `probe_${randomBytes(6).toString("hex")}`;
    try {
      await keychain.write(probe, probe);
      await keychain.remove(probe);
    } catch (error) {
      io.err(`${message(error)}\nNothing was paired. To keep the token in a private file instead, add \`--token-store file\`.`);
      return EXIT.refused;
    }
  }

  // Also before the code is spent: the credential would be stored in the home of a user who cannot run a runner.
  // An engine that is stopped or absent is another matter, and can be put right after pairing.
  const info = await createDocker(io.runner).info();
  const said = `${info.stderr}\n${info.stdout}`;
  if (info.exitCode !== 0 && isEnginePermissionRefusal(said)) {
    io.err(
      `${ENGINE_NOT_PERMITTED}\nNothing was paired, and the pairing command has not been used: run it again as that user. ` +
        "The credential is kept in the home of the user who pairs, so pair as the user the worker will run as."
    );
    return EXIT.refused;
  }

  try {
    const host = await platform.describeHost(io.runner);
    const paired = await client.pair({ code: payload.code, host });
    const state = { url: payload.url, hostId: paired.hostId, caCertPath, tokenStore: store };
    if (store === "keychain") await keychain.write(paired.hostId, paired.token);
    await saveState(io.home, store === "file" ? { ...state, token: paired.token } : state);
    io.out(`Paired "${host.displayName}" (${host.chip}) with ${payload.url}.`);
    // What the operator called it and the label its runners carry, where the server says (0.6.0 and later).
    if (paired.name && paired.name !== host.displayName) io.out(`It is called "${paired.name}" in the dashboard.`);
    if (paired.deploymentLabel) io.out(`Its runners carry the label ${paired.deploymentLabel}.`);
    io.out(`The credential is kept in ${store === "keychain" ? "the login Keychain" : statePath(io.home)}.`);
    io.out("Next: `running-man-worker check`, then `running-man-worker run`.");
    return EXIT.ok;
  } catch (error) {
    io.err(`Pairing failed: ${message(error)}`);
    return error instanceof WorkerApiError && error.status < 500 ? EXIT.refused : EXIT.error;
  }
}

/** Never FAIL: the result decides nothing. */
const ISOLATION_MARKS = { isolated: "INFO", not_isolated: "WARN", unknown: "NOTE" } as const;
const ISOLATION_TITLE = "Runners kept apart on the network";

/** What `limit` and `status` say about more than one runner, from the latest measurement on this Mac. */
async function isolationAdvice(io: Io, wanted: number, noun: MachineNoun): Promise<string | null> {
  const notice = isolationNotice(await loadLastIsolation(io.home), wanted, noun);
  if (!notice) return null;
  const how = notice.text === isolationNotMeasured(noun) ? " `running-man-worker check` measures it." : "";
  return `${notice.level === "warning" ? "Warning" : "Note"}: ${notice.text}${how}`;
}

/** What stands in the way of starting a runner with the stored limits, as far as the engine can be asked now. */
interface LimitsVerdict {
  refusal: string | null;
  note: string | null;
  /** The engine said nothing at all, so nothing could be compared. The same is asked again before every start. */
  unasked: boolean;
  capacity: EngineCapacity | null;
}

async function limitsVerdict(io: Io, limits: RunnerLimits, slots: number): Promise<LimitsVerdict> {
  if (limits.cpus === null && limits.memoryBytes === null) return { refusal: null, note: null, unasked: false, capacity: null };
  const capacity = await measureCapacity(createDocker(io.runner));
  const unasked = capacity.cpus === null && capacity.memoryBytes === null;
  return {
    refusal: unasked ? null : capacityRefusal(limits, slots, capacity),
    note: capacityNote(limits, slots, capacity),
    unasked,
    capacity,
  };
}

const UNASKED = "the container engine did not answer, so the per-runner limits could not be checked against what it has. They are checked before every start.";

const HARDENING_OFF =
  "Hardening is off: runners can gain privileges (`sudo` works in an image that has it) and keep Docker's default capabilities.";

/**
 * What `run` would report of this machine's activity, measured now: two readings a second apart. Reads only; needs no
 * pairing, sends nothing. For comparing with `top`, `free` or Activity Monitor on the same machine.
 */
async function activity(io: Io, platform: Platform, asJson: boolean): Promise<number> {
  if (!io.activityReaders) {
    io.err("This build cannot measure activity.");
    return EXIT.error;
  }
  const readers = io.activityReaders(platform.name);
  const errors: Parameters<typeof measureEngine>[2] = [];
  let note = engineNote(null, platform.name, null);
  await measureEngine(createDocker(io.runner), io.env, errors, (info, endpoint) => (note = engineNote(info, platform.name, endpoint)));
  const first = await readMachine(readers, note.dataRoot);
  await (io.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms))))(1000);
  const second = await readMachine(readers, note.dataRoot);
  const cpu = first.cpu && second.cpu ? cpuShare(first.cpu, second.cpu) : null;
  const measured = {
    os: platform.name,
    sources: SOURCES[platform.name],
    cores: second.cpu?.cores ?? null,
    cpu: cpu === null ? null : Math.round(cpu * 10_000) / 10_000,
    memUsedBytes: second.memory?.usedBytes ?? null,
    memTotalBytes: second.memory?.totalBytes ?? null,
    diskFreeBytes: second.disk?.freeBytes ?? null,
    diskTotalBytes: second.disk?.totalBytes ?? null,
    engine: { cpus: note.cpus, memoryBytes: note.memoryBytes, dataRoot: note.dataRoot },
  };
  if (asJson) {
    io.out(JSON.stringify(measured));
    return EXIT.ok;
  }
  const gib = (value: number | null) => (value === null ? "not measured" : `${(value / 1024 ** 3).toFixed(2)} GiB`);
  const percent = (value: number | null) => (value === null ? "not measured" : `${(value * 100).toFixed(1)}%`);
  io.out(`CPU: ${percent(measured.cpu)} of ${measured.cores ?? "?"} logical CPUs busy over 1 s (${measured.sources.cpu})`);
  io.out(`Memory: ${gib(measured.memUsedBytes)} in use of ${gib(measured.memTotalBytes)}${measured.memUsedBytes !== null && measured.memTotalBytes ? ` (${percent(measured.memUsedBytes / measured.memTotalBytes)})` : ""} (${measured.sources.memory})`);
  io.out(
    measured.diskTotalBytes === null
      ? `Engine disk: not measured (${platform.name === "darwin" ? "the engine keeps its data inside its own Linux VM" : "the engine did not say where it keeps its data, or that is not on this machine"})`
      : `Engine disk: ${gib(measured.diskFreeBytes)} free of ${gib(measured.diskTotalBytes)} at ${note.dataRoot} (statfs)`
  );
  io.out(note.cpus === null && note.memoryBytes === null ? "Engine: did not answer" : `Engine: ${note.cpus ?? "?"} CPUs, ${gib(note.memoryBytes)} (docker info)`);
  return EXIT.ok;
}

/** How long `check` waits for the server to say which image it uses, before it checks the built-in default instead. */
const ASK_IMAGE_MS = 10_000;

/** The image `check` looks at, and where its name came from. */
export interface CheckedImage {
  ref: string;
  /** `option`: `--image`. `server`: what the server this host is paired with starts runners from. `default`: built into this worker. */
  source: "option" | "server" | "default";
  /** With `default`: why it is not the server's. */
  reason?: string;
}

/**
 * Which image to check. `--image` always wins. Otherwise a paired host asks its server (an authenticated request
 * with no effect), since that is the image its runners are really started from: a custom one, or a newer release's
 * default. Unpaired, unanswered, or answered by a server that does not say, it is this worker's built-in default.
 */
async function imageToCheck(io: Io, given: string | undefined): Promise<CheckedImage> {
  if (given !== undefined) return { ref: given, source: "option" };
  const builtIn = (reason: string): CheckedImage => ({ ref: DEFAULT_RUNNER_IMAGE, source: "default", reason });
  let credential: Awaited<ReturnType<typeof loadCredential>>;
  try {
    credential = await loadCredential(io.home, io.runner);
  } catch {
    return builtIn("this host's credential cannot be read, so its server was not asked");
  }
  if (!credential) return builtIn("this host is not paired");
  try {
    const ca = credential.caCertPath ? await Bun.file(credential.caCertPath).text() : undefined;
    const client = createWorkerClient({ url: credential.url, token: credential.token, ca, allowInsecureLoopback: isLoopbackUrl(credential.url), fetch: io.fetch });
    const said = (await client.hello(AbortSignal.any([io.signal, AbortSignal.timeout(ASK_IMAGE_MS)]))).runnerImage;
    if (typeof said === "string" && isValidImageRef(said)) return { ref: said, source: "server" };
    return builtIn("the server does not say which image it uses (it is older than this worker)");
  } catch {
    return builtIn("the server did not answer");
  }
}

const checkedImageLine = (image: CheckedImage): string =>
  image.source === "server"
    ? `Image: the server's image: ${image.ref}`
    : image.source === "option"
      ? `Image: ${image.ref} (given with --image)`
      : `Image: this worker's built-in default: ${image.ref} (${image.reason}; the server may start runners from another)`;

/** What every kind of runner here reserves together, for `check`, `resources` and `status`. */
async function reservedHere(io: Io, platform: Platform, stored: StoredResources, capacity: EngineCapacity | null): Promise<Reserved> {
  const engine = capacity ?? (await measureCapacity(createDocker(io.runner)));
  return measureReserved({ io, limit: withinCeilings(io, await readLimit(io.home)), stored, engine, kinds: kindsOf(io), readers: io.activityReaders?.(platform.name) ?? null });
}

async function check(io: Io, measured: Measured, given: string | undefined, asJson: boolean): Promise<number> {
  if (given !== undefined && !isValidImageRef(given)) {
    io.err("That is not a valid image reference.");
    return EXIT.refused;
  }
  const checkedImage = await imageToCheck(io, given);
  const imageRef = checkedImage.ref;
  const platform = await measured();
  const facts = await collectFacts(io.runner, { imageRef, env: io.env, processArch: io.processArch, platform });
  // Checked for the machine's own architecture: the only one it is ever asked to run.
  const arch = archOf(platform, facts.host);
  const verdict = evaluateNative(arch, facts);
  const offered = measureOfferings(platform, facts.host, facts.engine);
  // Information, never a refusal: one runner at a time has nothing to be kept apart from.
  let isolation: Isolation | null = null;
  if (verdict.pass && facts.image.id) {
    const now = io.clocks?.wall ?? Date.now;
    isolation = await measureIsolation(createDocker(io.runner), { imageId: facts.image.id, now, platform: enginePlatform(arch) });
    await saveLastIsolation(io.home, { ...isolation, at: now() }).catch(() => {});
  }
  // Measured from the image itself, never read from its name.
  const imageUser = facts.image.id ? await measureImageUser(createDocker(io.runner), facts.image.id) : null;
  const stored = await readResources(io.home);
  const fit = stored.problem ? null : await limitsVerdict(io, stored.limits, (await readLimit(io.home)).maxRunners);
  const limitsRefusal = stored.problem ?? fit?.refusal ?? null;
  // Limits that leave CPU or memory open: a warning where more than one runner may run at once, never a refusal.
  const absence = stored.problem ? null : limitAbsence(stored.limits, (await readLimit(io.home)).maxRunners);
  // One sum over every kind of runner here, against the machine's own memory. Said, never refused.
  const reserved = await reservedHere(io, platform, stored, fit?.capacity ?? null);
  const reservedWarning = reservedSum(reserved).warning;
  // Where the machine's owner turned engine runners on: measured as well, and said. Nowhere else is anything added.
  const engineRunners = await engineCheck(io, platform, imageRef, io.sbx);
  if (asJson) {
    const offerings = offered === null ? {} : { offerings: offered.map((offering) => offeringKey(offering)) };
    io.out(
      JSON.stringify(
        {
          ...facts,
          checkedImage,
          ...(isolation ? { isolation } : {}),
          ...offerings,
          imageUser,
          perRunner: stored.problem ? null : withCpuHints(stored.limits),
          limitsRefusal,
          limitsWarning: absence === null ? null : { code: absence.code, level: absence.level, missing: absence.missing, message: absence.text },
          reserved: { ...reserved, memoryBytes: reservedSum(reserved).memoryBytes, warning: reservedWarning },
          ...(engineRunners ? { engineRunners: engineRunners.json } : {}),
        },
        null,
        2
      )
    );
  } else {
    const marks = { pass: "PASS", fail: "FAIL", skipped: "SKIP" } as const;
    io.out(checkedImageLine(checkedImage));
    for (const result of verdict.checks) {
      io.out(`${marks[result.status]}  ${checkTitle(result.check, arch, isLinuxHost(facts.host))}: ${result.observed}${result.code ? ` [${result.code}]` : ""}`);
    }
    if (isolation) {
      io.out(`${ISOLATION_MARKS[isolation.result]}  ${ISOLATION_TITLE}: ${isolation.result.replace("_", " ")} (${isolation.observed})`);
    }
    if (facts.image.id) {
      if (imageUser === null) io.out("NOTE  Image user: could not be read from the image");
      else if (isRootUser(imageUser)) {
        const effect = stored.limits.hardened ? "hardening takes root's capabilities away" : "hardening is off, so it keeps root's usual capabilities";
        io.out(`WARN  Image user: root (${imageUser === "" ? "the image names no user" : `"${imageUser}"`}); ${effect}. An image with a non-root USER is safer.`);
      } else io.out(`INFO  Image user: ${imageUser} (not root)`);
    }
    io.out(limitsRefusal ? `FAIL  Per-runner limits: ${limitsRefusal}` : `INFO  ${describeRunnerLimits(stored.limits)}`);
    const hinted = stored.problem ? null : cpuHintsText(withCpuHints(stored.limits));
    if (hinted) io.out(`INFO  ${hinted}`);
    if (absence && !limitsRefusal) io.out(`${absence.level === "warning" ? "WARN" : "NOTE"}  Per-runner limits: ${absence.text}`);
    if (reserved.kinds.length > 1 || reservedWarning) io.out(`${reservedWarning ? "WARN" : "INFO"}  Reserved together: ${reservedWarning ?? reservedText(reserved)}`);
    if (fit?.unasked) io.out(`Note: ${UNASKED}`);
    if (!limitsRefusal && !stored.limits.hardened) io.out(`Note: ${HARDENING_OFF}`);
    if (fit?.note && !limitsRefusal) io.out(`Note: ${fit.note}`);
    // What it reports to the server as offered: measured, never chosen. Said before the verdict, which stays the last thing read.
    const turnedOn = await kindsTurnedOn(io, platform);
    if (offered !== null || turnedOn.length > 0) io.out(`Offers: ${[...(offered ?? []).map((offering) => offeringKey(offering)), ...turnedOn].join(", ") || "nothing (this machine and its engine cannot run a runner natively)"}`);
    for (const line of engineRunners?.lines ?? []) io.out(line);
    if (!verdict.pass) io.out(`Refused: ${verdict.reasons[0]!.message}`);
    else if (limitsRefusal) io.out("Refused: no runner is started with these per-runner limits.");
    else io.out(`Ready: this ${platform.noun} can run a native ${enginePlatform(arch)} runner.`);
    if (isolation && isolation.result !== "isolated") io.out(`${isolation.result === "not_isolated" ? "Warning" : "Note"}: ${isolationSentences(platform.noun)[isolation.result]}`);
  }
  return verdict.pass && !limitsRefusal ? EXIT.ok : EXIT.checkFailed;
}

async function run(io: Io, platform: Platform): Promise<number> {
  // Under launchd the worker keeps its own log file; under systemd its standard output is the journal.
  const asService = io.env[SERVICE_ENV] === "1" || io.env[SERVICE_ENV] === SYSTEMD_SERVICE;
  const sink = io.env[SERVICE_ENV] === "1" ? createLogSink(io.home) : null;
  // An update that was switched in and is not yet confirmed (009): this run either confirms it or puts the previous version back.
  const managed = isManagedProgram(programRootOf(platform, io), io.program ?? process.execPath);
  const restart = new AbortController();
  let restarting: string | null = null;
  let waitingToRestart: string | false = false;
  const putBack = async (cause: "no_contact" | "credential_unreadable" | "refused_by_server"): Promise<boolean> => {
    if (!managed || (await readUpdate(io.home))?.state !== "switched") return false;
    const ended = await rollBack(io, platform, cause).catch(() => null);
    if (!ended) return false;
    restarting = `The update to ${ended.to} is put back: ${ended.from} runs again (${cause.replaceAll("_", " ")}).`;
    return true;
  };
  const out = (line: string) => (sink ? sink.line(line) : io.out(line));
  const err = (line: string) => (sink ? sink.line(line) : io.err(line));
  /** Something starting again would not change. The service stays stopped, and says why. */
  const hopeless = async (reason: string, code: number) => {
    err(reason);
    if (!asService) return code;
    await saveStopped(io.home, { stoppedBecause: reason, at: Date.now() });
    return EXIT.ok;
  };

  let lock;
  let sampling: ReturnType<typeof setInterval> | undefined;
  try {
    // The pairing and its credential. A version just switched in that cannot read them — the file itself, or the
    // credential it names — puts the previous one back at once rather than wait to be found not to start.
    const unreadable = async (error: unknown) => {
      if (!(await putBack("credential_unreadable"))) throw error;
      err(restarting!);
      return EXIT_RESTART;
    };
    let paired;
    try {
      paired = await loadState(io.home);
    } catch (error) {
      return await unreadable(error);
    }
    if (!paired) return await hopeless(`This ${platform.noun} is not paired. Start pairing in the dashboard.`, EXIT.refused);
    lock = await acquireRunLock(io.home);
    if (!lock) {
      err(`\`running-man-worker run\` is already running on this ${platform.noun}.`);
      return EXIT.refused;
    }
    let state;
    try {
      state = (await loadCredential(io.home, io.runner))!;
    } catch (error) {
      return await unreadable(error);
    }
    await clearStopped(io.home);
    if (managed) await clearRestartRequest(io.home);
    const measured = await installReport(io, platform).catch(() => undefined);
    // Said only by a worker that can replace itself and runs from the managed layout: then the server may ask (increment B).
    const install = measured && measured.selfUpdate && managed ? { ...measured, remoteUpdate: REMOTE_UPDATE } : measured;
    const images = new Set<string>((await readJson<{ images: string[] }>(pulledImagesPath(io.home)).catch(() => null))?.images ?? []);
    const ca = state.caCertPath ? await Bun.file(state.caCertPath).text() : undefined;
    // A loopback http:// URL can only have been stored with the pairing flag.
    const client = createWorkerClient({
      url: state.url,
      token: state.token,
      ca,
      allowInsecureLoopback: isLoopbackUrl(state.url),
      fetch: io.fetch,
    });
    // What the machine is doing, sampled beside the loop and sent with each poll (012). Nothing is started or held back for it.
    const sampler = io.activityReaders ? createActivitySampler({ readers: io.activityReaders(platform.name), now: Date.now, ...(platform.name === "darwin" ? { machinePath: homedir() } : {}) }) : undefined;
    const takeSample = () => void sampler?.sample().catch(() => {});
    sampling = sampler ? setInterval(takeSample, SAMPLE_EVERY_MS) : undefined;
    takeSample();
    // One choke point for everything that is logged or sent, by the loop and by an update beside it.
    const secrets = createSecrets();
    const remote = install?.remoteUpdate ? createRemoteUpdater({ io, platform, secrets, log: out, send: async (id, event) => void (await client.updateEvent(id, event)) }) : null;
    await runLoop({
      client,
      activity: sampler,
      secrets,
      onUpdate: remote ? (command, held) => remote.handle(command, held) : undefined,
      hostId: state.hostId,
      sessionId: randomBytes(16).toString("base64url"),
      journal: await createJournal(io.home, out),
      runner: io.runner,
      env: io.env,
      processArch: io.processArch,
      platform,
      log: out,
      signal: AbortSignal.any([io.signal, restart.signal]),
      delayMs: io.delayMs,
      clocks: io.clocks,
      wakeEveryMs: io.wakeEveryMs,
      timer: io.timer,
      random: io.random,
      limit: async () => withinCeilings(io, await readLimit(io.home)),
      resources: () => readResources(io.home),
      reserved: async (engine) => reservedHere(io, platform, await readResources(io.home), engine ?? { cpus: null, memoryBytes: null }),
      install,
      // A kind its owner turned on is started with; one that was never turned on is not part of the run at all.
      methods: await methodsFor(io, platform),
      home: io.home,
      held: {
        read: async () => (await readJson<Record<string, string[]>>(heldPath(io.home))) ?? undefined,
        write: (held) => writePrivate(io.home, heldPath(io.home), held),
      },
      // For removal (009): the runner images this worker used, by id.
      onImage: async (imageId) => {
        if (images.has(imageId)) return;
        images.add(imageId);
        await writePrivate(io.home, pulledImagesPath(io.home), { images: [...images] }).catch(() => {});
      },
      // Only `status` reads these; failing to write them must not end the run.
      onContact: async (ok, text, running) => {
        await saveLastContact(io.home, { at: Date.now(), ok, message: text }).catch(() => {});
        if (!managed) return;
        if (ok) {
          const confirmed = await confirmUpdate(io, platform).catch(() => null);
          if (confirmed) out(`Update confirmed: ${confirmed.from} → ${confirmed.to}.`);
          // What the server has not been told of an update it asked for, and how the last one ended.
          await remote?.flush().catch(() => {});
        } else if ((await overdue(io)) && (await putBack("no_contact"))) return restart.abort();
        // `update` on this machine switched the program: end with an error, so that the service manager starts the new one.
        // Ending removes the runners this worker holds, so it waits until it holds none: no runner is ended for an update (FR-049).
        if (await restartRequested(io.home)) {
          // Of every launch method: a runner that is not a container is not ended for an update either.
          // Null is "cannot tell", never "none": starting again ends every runner this worker holds.
          const held = await running();
          if (held === null || held > 0) {
            const why =
              held === null
                ? `Waiting until it can be told whether this ${platform.noun} holds a runner: what runs one kind of runner cannot be listed now, and what it held was not kept. Nothing is ended on a guess. It starts again by itself once that answers; to start again now, ending whatever it holds, run \`running-man-worker service stop\` and then \`service start\`.`
                : `Waiting until this ${platform.noun} holds no runner (${held} now): none is ended for it.`;
            if (waitingToRestart !== why.slice(0, 40)) out(`Asked to start again on another version. ${why}`);
            waitingToRestart = why.slice(0, 40);
            return;
          }
          await clearRestartRequest(io.home);
          await markRestart(io).catch(() => {});
          restarting = "Starting again on the version that was switched in.";
          restart.abort();
        }
      },
      onReconciled: (cause) => saveLastReconciliation(io.home, { at: Date.now(), cause }).catch(() => {}),
      onIsolation: (isolation) => saveLastIsolation(io.home, { ...isolation, at: Date.now() }).catch(() => {}),
    });
    if (restarting !== null) {
      out(restarting);
      return EXIT_RESTART;
    }
    out("Stopped.");
    return EXIT.ok;
  } catch (error) {
    if (error instanceof CredentialRefused && (await putBack("refused_by_server"))) {
      err(restarting!);
      return EXIT_RESTART;
    }
    if (error instanceof CredentialRefused) return hopeless(error.message, EXIT.error);
    err(message(error));
    return EXIT.error;
  } finally {
    clearInterval(sampling);
    lock?.release();
    await sink?.flush();
  }
}

async function cleanupCommand(io: Io, platform: Platform, yes: boolean): Promise<number> {
  const lock = await acquireRunLock(io.home);
  if (!lock) {
    io.err("`running-man-worker run` is running. Stop it first (Ctrl-C, or `service stop`).");
    return EXIT.refused;
  }
  try {
    const confirm = async () => yes || (await (io.confirm?.() ?? Promise.resolve(false)));
    const result = await cleanup({ runner: io.runner, out: io.out, confirm, noun: platform.noun });
    return result === "done" ? EXIT.ok : result === "declined" ? EXIT.refused : EXIT.error;
  } finally {
    lock.release();
  }
}

/** `service …` on Linux: the systemd unit (009). `install` and `uninstall` are the administrator's; the rest say what `systemctl` says. */
async function systemdService(io: Io, action: string | undefined, lines: number): Promise<number> {
  const paths = systemPaths(io.root);
  const unit = createSystemdService({ runner: io.runner, paths });
  if (!unit.present()) {
    io.err("No systemd was found here (/run/systemd/system), so there is no service to manage. docs/linux-worker.md has the way by hand.");
    return EXIT.refused;
  }
  const root = (await io.runner.run(["id", "-u"])).stdout.trim() === "0";
  const needsRoot = (what: string) => {
    io.err(`\`service ${what}\` needs administrator rights. Run: sudo running-man-worker service ${what}`);
    return EXIT.refused;
  };
  try {
    switch (action) {
      case "install": {
        if (!root) return needsRoot("install");
        const install = await readInstall(paths.programRoot);
        // The record is the service account's to write; what goes from it into a unit that the administrator installs is a user name or nothing.
        if (!install?.account || !isAccountName(install.account)) {
          io.err("The worker is not in the managed layout, so there is nothing for the service to start. Run `running-man-worker setup`: it installs the service too.");
          return EXIT.refused;
        }
        const changed = await unit.install({ account: install.account, home: accountHomeOf(install.account), dockerDirectory: findOnPath("docker", io.env.PATH) });
        io.out(changed.length ? "Installed: the worker starts now and at boot, as its own user." : "The service is installed, enabled and running.");
        return EXIT.ok;
      }
      case "uninstall":
        if (!root) return needsRoot("uninstall");
        io.out((await unit.uninstall()) ? "Uninstalled: the unit is removed. The pairing is kept." : "The service is not installed.");
        return EXIT.ok;
      case "start":
      case "stop":
        if (!root) return needsRoot(action);
        if (!unit.installed()) {
          io.err("The service is not installed. Run `sudo running-man-worker service install`.");
          return EXIT.refused;
        }
        if (action === "stop") io.out("Stopping. It removes its runners first.");
        await unit[action]();
        io.out(action === "start" ? "Started." : "Stopped.");
        return EXIT.ok;
      case "status":
        io.out(`Service: ${(await unit.state()).replace("not installed", "not installed (`running-man-worker setup` installs it)")}${unit.installed() ? ((await unit.enabled()) ? ", starts at boot" : ", not enabled at boot") : ""}`);
        await sayTrouble(io, unit);
        return EXIT.ok;
      case "logs":
        for (const line of await unit.logs(lines)) io.out(line);
        return EXIT.ok;
    }
  } catch (error) {
    io.err(message(error));
    return EXIT.error;
  }
  io.err(USAGE);
  return EXIT.refused;
}

/** A service that gave up, keeps failing or ended with an error: said, with what to run (issue 047). Never an error of its own. */
async function sayTrouble(io: Io, unit: SystemdService): Promise<void> {
  const trouble = await unit.trouble().catch(() => null);
  if (trouble) for (const line of troubleLines(trouble)) io.out(line);
}

async function service(io: Io, platform: Platform, action: string | undefined, lines: number): Promise<number> {
  if (platform.name === "linux") return systemdService(io, action, lines);
  if (!platform.service.managed) {
    for (const line of platform.service.instead) io.out(line);
    return EXIT.ok;
  }
  const agent = createService({ runner: io.runner, home: io.home });
  try {
    switch (action) {
      case "install": {
        if (!(await loadCredential(io.home, io.runner))) {
          io.err(`Pair this ${platform.noun} first: the service would have nothing to do.`);
          return EXIT.refused;
        }
        const dockerDirectory = findOnPath("docker", io.env.PATH);
        if (!dockerDirectory) {
          io.err("`docker` is not on this terminal's PATH, so the service could not find it either. Nothing was installed.");
          return EXIT.refused;
        }
        await agent.install({ program: io.program ?? process.execPath, dockerDirectory });
        io.out("Installed. The worker starts now and at each login. It does not keep the Mac awake.");
        io.out(`Log: ${logPath(io.home)}`);
        return EXIT.ok;
      }
      case "uninstall":
        await agent.uninstall();
        io.out("Uninstalled: the service and its logs are removed. The pairing is kept.");
        return EXIT.ok;
      case "start":
      case "stop":
        if (!agent.installed()) {
          io.err("The service is not installed. Run `running-man-worker service install`.");
          return EXIT.refused;
        }
        if (action === "stop") io.out("Stopping. It removes its runners first.");
        await agent[action]();
        io.out(action === "start" ? "Started." : "Stopped.");
        return EXIT.ok;
      case "status":
        await serviceStatus(io, platform);
        return EXIT.ok;
      case "logs":
        for (const line of await agent.logs(lines)) io.out(line);
        return EXIT.ok;
    }
  } catch (error) {
    io.err(message(error));
    return EXIT.error;
  }
  io.err(USAGE);
  return EXIT.refused;
}

async function serviceStatus(io: Io, platform: Platform = PLATFORMS.darwin): Promise<void> {
  if (platform.name === "linux") {
    const unit = createSystemdService({ runner: io.runner, paths: systemPaths(io.root) });
    if (!unit.present()) return io.out("Service: no systemd here (docs/linux-worker.md has the way by hand)");
    io.out(`Service: ${unit.installed() ? `installed, ${await unit.state()}` : "not installed (`running-man-worker setup` installs it)"}`);
    await sayTrouble(io, unit);
    const stopped = await loadStopped(io.home);
    if (stopped) io.out(`Stopped on ${new Date(stopped.at).toISOString()}: ${stopped.stoppedBecause}`);
    return;
  }
  if (!platform.service.managed) return io.out("Service: not managed by this worker here");
  const agent = createService({ runner: io.runner, home: io.home });
  if (!agent.installed()) return io.out("Service: not installed");
  io.out(`Service: installed, ${await agent.state().catch(() => "unknown")}`);
  const stopped = await loadStopped(io.home);
  if (stopped) io.out(`Stopped on ${new Date(stopped.at).toISOString()}: ${stopped.stoppedBecause}`);
  io.out(`Log: ${logPath(io.home)}`);
}

async function limit(io: Io, platform: Platform, value: string | undefined): Promise<number> {
  if (value !== undefined) {
    if (!/^[1-8]$/.test(value)) {
      io.err("The limit is a whole number from 1 to 8. Nothing was changed.");
      return EXIT.refused;
    }
    // More runners at once need more of the engine. Asked of the engine now, where it answers.
    const stored = await readResources(io.home);
    const fit = stored.problem ? null : await limitsVerdict(io, stored.limits, Number(value));
    // Only what this change would cause: a limit that was already too much is for `resources` to say.
    if (fit?.refusal && fit.capacity && fit.refusal !== capacityRefusal(stored.limits, (await readLimit(io.home)).maxRunners, fit.capacity)) {
      io.err(`${fit.refusal} Nothing was changed.`);
      return EXIT.refused;
    }
    await writeLimit(io.home, Number(value));
    io.out(`This ${platform.noun} now allows at most ${value} runner(s) at once.`);
    // Said, not enforced: how many run together is the Mac owner's decision.
    const advice = await isolationAdvice(io, Number(value), platform.noun);
    if (advice) io.err(advice);
    return EXIT.ok;
  }
  const current = await readLimit(io.home);
  if (current.warning) io.err(current.warning);
  io.out(`This ${platform.noun} allows at most ${current.maxRunners} runner(s) at once.`);
  io.out(`Stored in: ${limitPath(io.home)}`);
  const advice = await isolationAdvice(io, current.maxRunners, platform.noun);
  if (advice) io.err(advice);
  return EXIT.ok;
}

/** Prints the stored limits; false when they cannot be read. */
async function showResources(io: Io): Promise<boolean> {
  const stored = await readResources(io.home);
  if (stored.problem) {
    io.err(stored.problem);
    return false;
  }
  io.out(describeRunnerLimits(stored.limits));
  const hints = cpuHintLine(stored.limits);
  if (hints) io.out(hints);
  if (!stored.limits.hardened) io.out(HARDENING_OFF);
  return true;
}

/**
 * What a runner's environment is given because of its CPU limit, as one line; null where there is no CPU
 * limit to speak of. Names and a number only: nothing of a job.
 */
function cpuHintLine(limits: RunnerLimits): string | null {
  const said = cpuHintsText(withCpuHints(limits));
  if (said === null) return limits.cpuHints === false ? "CPU hints: off. There is no CPU limit, so there would be nothing to hint at." : null;
  const given = cpuHintEnvironment(limits);
  return given.length === 0
    ? `${said}. Tools that count the system's CPUs see the container engine's, not the runner's. Turn them on with \`running-man-worker resources --cpu-hints on\`.`
    : `${said}. Each runner's environment is given ${given.map(([name, value]) => `${name}=${value}`).join(" ")}; a job's own \`env:\` wins. Turn them off with \`running-man-worker resources --cpu-hints off\`.`;
}

async function resources(io: Io, measured: Measured, given: { cpus?: string; memory?: string; pids?: string; cpuHints?: string; clear: boolean }): Promise<number> {
  const limiting = given.cpus !== undefined || given.memory !== undefined || given.pids !== undefined;
  const setting = limiting || given.cpuHints !== undefined;
  if (given.clear && setting) {
    io.err("`--clear` removes the limits; it does not go with `--cpus`, `--memory`, `--pids` or `--cpu-hints`. Nothing was changed.");
    return EXIT.refused;
  }
  if (given.cpuHints !== undefined && given.cpuHints !== "on" && given.cpuHints !== "off") {
    io.err("`--cpu-hints` is `on` or `off`. Nothing was changed.");
    return EXIT.refused;
  }
  const stored = await readResources(io.home);
  if (!given.clear && !setting) {
    if (!(await showResources(io))) return EXIT.error;
    io.out(`Stored in: ${resourcesPath(io.home)}`);
    const absence = limitAbsence(stored.limits, (await readLimit(io.home)).maxRunners);
    if (absence) io.out(`${absence.level === "warning" ? "Warning" : "Note"}: ${absence.text}`);
    // One table over every kind of runner this machine has, against what the machine has.
    const reserved = await reservedHere(io, await measured(), stored, null);
    io.out("");
    for (const line of reservedTable(reserved)) io.out(line);
    const over = reservedSum(reserved).warning;
    if (over) io.out(`Warning: ${over}`);
    return EXIT.ok;
  }
  // A file that cannot be read is replaced, not built on.
  const next: RunnerLimits = { ...stored.limits };
  if (given.clear) Object.assign(next, { cpus: null, memoryBytes: null, pidsLimit: DEFAULT_PIDS_LIMIT });
  if (given.cpus !== undefined) {
    const cpus = /^\d+$/.test(given.cpus) ? Number(given.cpus) : null;
    if (!isCpuCount(cpus)) {
      io.err("`--cpus` is a whole number of CPUs, 1 or more: each runner is pinned to its own. Nothing was changed.");
      return EXIT.refused;
    }
    next.cpus = cpus;
  }
  if (given.memory !== undefined) {
    const bytes = parseMemory(given.memory);
    if (!isMemoryBytes(bytes)) {
      io.err("`--memory` is a size such as 8g or 512m, of at least 6m. Nothing was changed.");
      return EXIT.refused;
    }
    next.memoryBytes = bytes;
  }
  if (given.pids !== undefined) {
    const pids = /^\d+$/.test(given.pids) ? Number(given.pids) : null;
    if (!isPidsLimit(pids)) {
      io.err(`\`--pids\` is a whole number from ${MIN_PIDS_LIMIT} to ${MAX_PIDS_LIMIT}. Nothing was changed.`);
      return EXIT.refused;
    }
    next.pidsLimit = pids;
  }
  // Kept by `--clear`, as hardening is: it is not a limit, and what the owner turned off stays off.
  if (given.cpuHints !== undefined) next.cpuHints = given.cpuHints === "on";
  // Turning hints on or off asks nothing more of the engine: only a limit that was changed is measured against it.
  const fit = limiting || given.clear ? await limitsVerdict(io, next, (await readLimit(io.home)).maxRunners) : { refusal: null, note: null, unasked: false };
  if (fit.refusal) {
    io.err(`${fit.refusal} Nothing was changed.`);
    return EXIT.refused;
  }
  await writeResources(io.home, next);
  io.out(describeRunnerLimits(next));
  const hints = cpuHintLine(next);
  if (hints) io.out(hints);
  io.out("It applies to runners started from now on; those already running keep what they were started with.");
  if (fit.unasked) io.err(`Note: ${UNASKED}`);
  if (fit.note) io.err(`Note: ${fit.note}`);
  return EXIT.ok;
}

async function hardening(io: Io, value: string | undefined): Promise<number> {
  if (value === undefined) return (await showResources(io)) ? EXIT.ok : EXIT.error;
  if (value !== "on" && value !== "off") {
    io.err("Hardening is `on` or `off`. Nothing was changed.");
    return EXIT.refused;
  }
  const stored = await readResources(io.home);
  const next = { ...stored.limits, hardened: value === "on" };
  await writeResources(io.home, next);
  io.out(
    value === "on"
      ? "Hardening is on: runners cannot gain privileges and have no capabilities. `sudo` does not work in them."
      : HARDENING_OFF
  );
  // A file that could not be read is replaced, and whatever CPU or memory limit it was meant to hold is gone.
  if (stored.problem) io.err(`Note: the stored limits could not be read and were replaced. ${describeRunnerLimits(next)}. Set CPU and memory again with \`running-man-worker resources\` if they were limited.`);
  io.out("It applies to runners started from now on.");
  return EXIT.ok;
}

async function localState(io: Io, platform: Platform): Promise<void> {
  const noun = platform.noun;
  io.out(`Local maximum: ${(await readLimit(io.home)).maxRunners}`);
  const engineRunners = await engineStatus(io);
  if (engineRunners) io.out(engineRunners);
  for (const kind of kindsOf(io)) for (const line of await kind.status(io)) io.out(line);
  const stored = await readResources(io.home);
  io.out(stored.problem ? `Per runner: unknown (${stored.problem})` : describeRunnerLimits(stored.limits));
  const hints = stored.problem ? null : cpuHintsText(withCpuHints(stored.limits));
  if (hints) io.out(hints);
  const absence = stored.problem ? null : limitAbsence(stored.limits, (await readLimit(io.home)).maxRunners);
  if (absence) io.out(`${absence.level === "warning" ? "Warning" : "Note"}: ${absence.text}`);
  // Said only where there is more than one kind to add up, or the sum is too much: a host of containers alone reads as it did.
  const reserved = await reservedHere(io, platform, stored, null);
  const over = reservedSum(reserved).warning;
  if (reserved.kinds.length > 1 || over) io.out(`Reserved together: ${reservedText(reserved)}`);
  if (over) io.out(`Warning: ${over}`);
  const isolation = await loadLastIsolation(io.home);
  io.out(
    isolation
      ? `Runner isolation: ${isolation.result.replace("_", " ")} (${isolation.observed}; measured ${new Date(isolation.at).toISOString()})`
      : "Runner isolation: not measured (`check` measures it)"
  );
  if (isolation && isolation.result !== "isolated") io.out(`  ${isolationSentences(noun)[isolation.result]}`);
  const listed = await createDocker(io.runner).list();
  io.out(`Runner containers: ${listed.exitCode === 0 ? parseContainerList(listed.stdout).length : "unknown (the engine did not answer)"}`);
}

/**
 * The kinds of runner this machine's owner turned on here, by their offering: an engine runner in a sandbox
 * (013), macOS guests (005). Each is reported to the server as offered for as long as it is turned on — held or
 * not, which its own line and `check` say — so each is named where the machine says what it offers. Read from
 * the owner's own records; no tool is run for it.
 */
async function kindsTurnedOn(io: Io, platform: Platform): Promise<string[]> {
  const on: string[] = [];
  if (methodsOf(platform.name, io.processArch).includes(sbxSandbox) && (await readSbxConfig(io.home)).state !== "absent") on.push(LINUX_ARM64_SBX);
  for (const kind of kindsOf(io)) if (await kind.enabled(io.home)) on.push(kind.offering);
  return on;
}

/** What this machine offers now: containers as measured, as `run` reports them to the server, then every kind its owner turned on. */
async function offeringsLine(io: Io, platform: Platform): Promise<void> {
  const host = await platform.measureHost(io.runner, io.processArch, []);
  const engine = await measureEngine(createDocker(io.runner), io.env, []);
  const offered = measureOfferings(platform, host, engine)?.map((offering) => offeringKey(offering)) ?? null;
  const turnedOn = await kindsTurnedOn(io, platform);
  // With nothing turned on, the line is what it always was.
  if (turnedOn.length === 0) return io.out(`Offers: ${offered === null ? "unknown (the engine did not answer)" : offered.join(", ") || "nothing"}`);
  io.out(`Offers: ${[...(offered ?? []), ...turnedOn].join(", ")}${offered === null ? " (containers of this machine's engine: unknown, the engine did not answer)" : ""}`);
}

async function status(io: Io, platform: Platform): Promise<number> {
  const paired = await loadState(io.home);
  if (!paired) {
    io.out("Not paired.");
    await localState(io, platform);
    await offeringsLine(io, platform);
    await serviceStatus(io, platform);
    for (const line of await updateLines(io, platform)) io.out(line);
    return EXIT.ok;
  }
  // Reading it moves a token an earlier version left in the file.
  const problem = await loadCredential(io.home, io.runner).then(
    () => null,
    (error) => message(error)
  );
  const state = (await loadState(io.home))!;
  io.out(`Paired as ${state.hostId}`);
  io.out(`Server: ${state.url}`);
  io.out(`State file: ${statePath(io.home)}`);
  io.out(`Credential store: ${state.tokenStore === "keychain" ? "login Keychain" : "private file"}`);
  if (problem) io.out(`Credential problem: ${problem}`);
  const contact = await loadLastContact(io.home);
  io.out(
    contact
      ? `Last contact: ${new Date(contact.at).toISOString()} (${contact.ok ? "ok" : "failed"}: ${contact.message})`
      : "Last contact: never (`run` has not connected yet)"
  );
  const reconciled = await loadLastReconciliation(io.home);
  io.out(reconciled ? `Last reconciliation: ${new Date(reconciled.at).toISOString()} (${reconciled.cause})` : "Last reconciliation: never");
  io.out(`Outcomes waiting to be sent: ${(await createJournal(io.home)).entries().length}`);
  await localState(io, platform);
  await offeringsLine(io, platform);
  await serviceStatus(io, platform);
  for (const line of await updateLines(io, platform)) io.out(line);
  return EXIT.ok;
}

async function unpair(io: Io, platform: Platform): Promise<number> {
  const state = await loadState(io.home);
  if (state && state.tokenStore !== "file" && platform.tokenStores.includes("keychain")) await createKeychain(io.runner).remove(state.hostId);
  await deleteState(io.home);
  io.out(`Local pairing removed. Also remove the ${platform.noun} in the dashboard to revoke it on the server.`);
  if (platform.service.managed && createService({ runner: io.runner, home: io.home }).installed()) {
    io.out("The login service is still installed: `running-man-worker service uninstall` removes it.");
  }
  return EXIT.ok;
}

/**
 * A pairing code is never an argument (009 FR-023, the owner's decision of 2026-12-27): an argument is in the
 * process list for every local user, and in the shell's history. `pair` and `setup` take no word after their
 * name, and no command takes a word that is a pairing code, wherever it stands. Nothing is read from it.
 */
const refuseCodeAsArgument = (io: Io): number => {
  io.err(sentence("code_as_argument"));
  return EXIT.refused;
};

export async function main(argv: string[], io: Io): Promise<number> {
  // Before the arguments are parsed, so that no message about a malformed command line can repeat the code.
  if (argv.some((word) => word.includes(PAIRING_TOKEN_PREFIX))) return refuseCodeAsArgument(io);
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "ca-cert": { type: "string" },
        "allow-insecure-loopback": { type: "boolean" },
        image: { type: "string" },
        json: { type: "boolean" },
        version: { type: "boolean" },
        help: { type: "boolean" },
        "token-store": { type: "string" },
        yes: { type: "boolean" },
        lines: { type: "string", short: "n" },
        cpus: { type: "string" },
        memory: { type: "string" },
        pids: { type: "string" },
        clear: { type: "boolean" },
        "cpu-hints": { type: "string" },
        // The host lifecycle (009).
        account: { type: "string" },
        max: { type: "string" },
        system: { type: "boolean" },
        "host-stage": { type: "string" },
        "code-stdin": { type: "boolean" },
        staged: { type: "string" },
        adopt: { type: "string" },
        marker: { type: "string" },
        now: { type: "boolean" },
        "keep-images": { type: "boolean" },
        to: { type: "string" },
        sha256: { type: "string" },
        from: { type: "string" },
        wait: { type: "boolean" },
        drain: { type: "boolean" },
        expect: { type: "string" },
        // Engine runners (013).
        "sbx-path": { type: "string" },
        "memory-mb": { type: "string" },
        "runner-version": { type: "string" },
        "runner-sha256": { type: "string" },
        template: { type: "string" },
        "no-folder": { type: "boolean" },
        "empty-folder": { type: "boolean" },
        remove: { type: "boolean" },
        replace: { type: "boolean" },
        wildcards: { type: "string" },
        "no-lan-probe": { type: "boolean" },
        list: { type: "boolean" },
        offering: { type: "string" },
        // A kind of runner its owner turns on by a command of its own (worker/kinds.ts).
        tart: { type: "string" },
        softnet: { type: "string" },
        "acknowledge-own-use": { type: "boolean" },
        "own-session": { type: "string" },
        probe: { type: "boolean" },
        "macos-image": { type: "string" },
      },
    });
  } catch (error) {
    io.err(`${message(error)}\n${usageOf(io)}`);
    return EXIT.refused;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    io.out(VERSION);
    return EXIT.ok;
  }
  const [command, argument] = positionals;
  if (values.help) {
    io.out(usageOf(io));
    return EXIT.ok;
  }
  // Before anything is read, measured or sent: the refusal needs nothing, and the word is never used.
  if ((command === "pair" || command === "setup") && positionals.length > 1) return refuseCodeAsArgument(io);
  // On Linux the state lives where the desktop specification says a user's configuration does.
  if (io.osPlatform === "linux") useConfigHome(io.home, io.env.XDG_CONFIG_HOME);
  const measured = platformOf(io);
  try {
    // A managed Linux host keeps its pairing with the service account (009 FR-101). Someone else who asks is told
    // whom to ask as, rather than "not paired" — or, worse, being paired a second time as the wrong user.
    if (io.osPlatform === "linux" && command !== undefined && AS_THE_ACCOUNT.has(command) && !(command === "update" && argument !== undefined)) {
      const install = await readInstall(systemPaths(io.root).programRoot);
      // A pairing that is there and cannot be read is the command's own to report, not a reason to send its owner elsewhere.
      if (install?.account && (await loadState(io.home).catch(() => "unreadable")) === null) {
        const who = (await io.runner.run(["id", "-un"])).stdout.trim();
        if (who !== install.account) {
          io.err(`This host's worker runs as its own user, \`${install.account}\`, which holds the pairing. Run: sudo -u ${install.account} running-man-worker ${argv.join(" ")}`);
          if (command === "pair") io.err("Or run `running-man-worker setup`, which pairs as that user by itself.");
          return EXIT.refused;
        }
      }
    }
    // An option of `check` that belongs to a kind its owner turns on: that kind's own check, and nothing of the worker's.
    if (command === "check" && values["macos-image"] !== undefined) {
      if (positionals.length === 1) for (const kind of kindsOf(io)) {
        const code = (await kind.check?.(io, await measured(), values)) ?? null;
        if (code !== null) return code;
      }
      io.err(`\`check --macos-image\` is for macOS guests, which this build of the worker does not have.\n${usageOf(io)}`);
      return EXIT.refused;
    }
    switch (command) {
      case "pair": {
        const store = values["token-store"];
        if (store !== undefined && store !== "keychain" && store !== "file") break;
        // Said before a code is asked for: a machine that is paired has no use for one.
        if (await loadState(io.home)) {
          io.err(`This ${(await measured()).noun} is already paired. Run \`running-man-worker unpair\` first.`);
          return EXIT.refused;
        }
        // The token on standard input, or typed at a prompt that does not echo. A word after `pair` was refused above.
        const token = (await io.readCode?.(values["code-stdin"] ? "stdin" : "prompt"))?.trim() || undefined;
        if (!token) {
          if (values["code-stdin"]) {
            io.err("No pairing code arrived on standard input. Ask for a command in the dashboard.");
            return EXIT.refused;
          }
          break;
        }
        return await pair(io, measured, token, values["ca-cert"], values["allow-insecure-loopback"] ?? false, store);
      }
      case "setup": {
        const store = values["token-store"];
        if (store !== undefined && store !== "keychain" && store !== "file") break;
        const account = values.account ?? LIFECYCLE.account;
        if (!isAccountName(account)) {
          io.err("`--account` is a user name: lower-case letters, digits, `-` and `_`.");
          return EXIT.refused;
        }
        return await setup(io, await measured(), {
          system: values.system ?? false,
          hostStage: values["host-stage"] !== undefined,
          account,
          max: values.max,
          cpus: values.cpus,
          memory: values.memory,
          caCert: values["ca-cert"],
          allowInsecureLoopback: values["allow-insecure-loopback"] ?? false,
          tokenStore: store,
          json: values.json ?? false,
          staged: values.staged,
          codeStdin: values["code-stdin"] ?? false,
          adopt: values.adopt,
          marker: values.marker,
        });
      }
      case "remove": {
        const stage = values["host-stage"];
        if (positionals.length > 1 || (stage !== undefined && stage !== "drain" && stage !== "unpair" && stage !== "unpair-force")) break;
        return await remove(io, await measured(), {
          now: values.now ?? false,
          yes: values.yes ?? false,
          keepImages: values["keep-images"] ?? false,
          json: values.json ?? false,
          system: values.system ?? false,
          hostStage: stage,
          marker: values.marker,
        });
      }
      case "update": {
        const platform = await measured();
        if (argument === "guard") return await guard(io, platform);
        if (argument === "selftest") return await selftest(io, values.expect);
        if (argument === "status") {
          for (const line of await updateLines(io, platform)) io.out(line);
          return EXIT.ok;
        }
        if (argument === "rollback") {
          const below = await rollbackBelowFloor(io, platform);
          if (below) {
            io.err(
              `Not put back: ${below.version} is below ${below.floor}, the lowest version a host may be moved to, set by a release that fixes a vulnerability in the worker. Nothing was changed. If this version does not serve, update forward instead: \`running-man-worker update --to <a version from ${below.floor} on>\`.`
            );
            return EXIT.refused;
          }
          const ended = await rollBack(io, platform, "by_hand");
          if (!ended) {
            io.err("There is no earlier version to go back to.");
            return EXIT.refused;
          }
          if (ended.cause === "never_switched") {
            io.out(`Nothing to put back: the update to ${ended.to} was never switched in, and ${ended.from} runs as before.`);
            return EXIT.ok;
          }
          await requestRestart(io.home, (io.clocks?.wall ?? Date.now)());
          io.out(`Put back: ${ended.from} runs again once the service has started again, which it does when it holds no runner.`);
          return EXIT.ok;
        }
        if (argument !== undefined) break;
        return await update(io, platform, { to: values.to, sha256: values.sha256, from: values.from, wait: values.wait ?? false, drain: values.drain ?? false, json: values.json ?? false });
      }
      case "cleanup":
        return await cleanupCommand(io, await measured(), values.yes ?? false);
      case "service": {
        const lines = Number(values.lines ?? 100);
        return await service(io, await measured(), argument, Number.isSafeInteger(lines) && lines > 0 ? lines : 100);
      }
      case "check":
        return await check(io, measured, values.image, values.json ?? false);
      case "activity":
        return await activity(io, await measured(), values.json ?? false);
      case "run":
        return await run(io, await measured());
      case "status":
        return await status(io, await measured());
      case "limit":
        if (positionals.length > 2) break;
        if (values.offering !== undefined) return await limitOffering(io, values.offering, argument, values.clear ?? false, kindsOf(io));
        return await limit(io, await measured(), argument);
      case "engine": {
        const code = await engineCommand(io, await measured(), positionals, values);
        if (code === null) break;
        return code;
      }
      case "unpair":
        return await unpair(io, await measured());
      // What each runner is given is kept in this machine's own files, the same way on macOS
      // and on Linux: neither command asks the machine or its engine which it is.
      case "resources":
        if (positionals.length > 1) break;
        return await resources(io, measured, { cpus: values.cpus, memory: values.memory, pids: values.pids, cpuHints: values["cpu-hints"], clear: values.clear ?? false });
      case "hardening":
        if (positionals.length > 2) break;
        return await hardening(io, argument);
      default: {
        // A kind of runner its owner turns on by a command of its own (worker/kinds.ts).
        const kind = kindsOf(io).find((candidate) => candidate.command === command);
        const code = kind ? await kind.run(io, await measured(), positionals, values) : null;
        if (code !== null) return code;
      }
    }
  } catch (error) {
    // Not macOS and not Linux, or not the operating system this program was built for: it does nothing.
    if (!(error instanceof UnsupportedPlatform)) throw error;
    io.err(error.message);
    return EXIT.refused;
  }
  io.err(usageOf(io));
  return EXIT.refused;
}

if (import.meta.main) {
  const stop = new AbortController();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(name, () => stop.abort());
  const code = await main(Bun.argv.slice(2), {
    runner: bunCommandRunner,
    env: process.env,
    processArch: process.arch,
    osPlatform: process.platform,
    home: homedir(),
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    signal: stop.signal,
    program: process.execPath,
    activityReaders: (os) => systemReaders(os, (argv, options) => bunCommandRunner.run(argv, options)),
    // The one `sudo`: it asks for the password at the terminal, and the token, where there is one, goes to its standard input.
    escalate: async (argv, stdin) => {
      const child = Bun.spawn(argv, { stdin: stdin === undefined ? "inherit" : new TextEncoder().encode(stdin), stdout: "inherit", stderr: "inherit" });
      return child.exited;
    },
    readCode: async (from) => {
      if (from === "stdin" || !process.stdin.isTTY) {
        if (process.stdin.isTTY) return null;
        // At most 4 KiB: a token is a few hundred characters.
        return (await new Response(Bun.stdin.stream()).text()).slice(0, 4096).trim() || null;
      }
      // Typed at the terminal, not echoed.
      process.stderr.write("Pairing code (from the dashboard; it is not shown as you paste it): ");
      Bun.spawnSync(["stty", "-echo"], { stdin: "inherit" });
      try {
        for await (const line of console) return line.trim() || null;
      } finally {
        Bun.spawnSync(["stty", "echo"], { stdin: "inherit" });
        process.stderr.write("\n");
      }
      return null;
    },
    ask: async (question) => {
      process.stdout.write(question);
      for await (const line of console) return line;
      return "";
    },
    confirm: async () => {
      // Nothing has been removed yet, so Ctrl-C here simply leaves.
      stop.signal.addEventListener("abort", () => process.exit(EXIT.refused), { once: true });
      process.stdout.write("Remove these? Type yes: ");
      for await (const line of console) return line.trim() === "yes";
      return false;
    },
  });
  process.exit(code);
}
