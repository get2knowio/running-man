/**
 * The single definition of "native" (002 research R7; 008 contracts/worker-api.md "checks"):
 * native to the architecture a host measured, ARM64 or x64. The worker uses it to print
 * reasons; the server uses it to decide. Architecture comes from measured facts only: no
 * label, tag, name or operator value is consulted. No I/O.
 */
import type { OfferingArch } from "./offerings";
import { engineHoldText } from "./reasons";
import { isPullRefused, PULL_REFUSED_FIX } from "./runner-image";
import { holdOf, MAX_MEASURED_KEYS } from "./separation";

export const RUNNER_BINARY_PATH = "/home/runner/bin/Runner.Listener";
/** ELF `e_machine` for AArch64 (bytes 18-19, little-endian). */
export const ELF_MACHINE_AARCH64 = "b7 00";
/** ELF `e_machine` for x86-64. */
export const ELF_MACHINE_X86_64 = "3e 00";

export type ContainerCheckId =
  | "host"
  | "worker"
  | "engine_location"
  | "engine_architecture"
  | "image"
  | "runner_binary"
  | "emulation";
/** A container's checks, and the one an engine offering has instead of the engine's and the image's (013). */
export type CheckId = ContainerCheckId | "offering";

export type RefusalCode =
  | "host_not_apple_silicon"
  | "worker_translated"
  | "engine_remote"
  | "engine_not_arm64"
  | "image_missing_arm64"
  | "image_not_arm64"
  | "runner_binary_not_arm64"
  | "emulation_required"
  | "check_incomplete"
  // Native to an architecture other than a Mac's ARM64 (008). Each carries `expected` and `observed`.
  | "host_arch_unsupported"
  | "engine_not_native"
  | "image_missing_native"
  | "image_not_native"
  | "runner_binary_not_native"
  // The engine is there and refused this user (0.6.1). A side that does not know it says `check_incomplete` for the same facts.
  | "engine_not_permitted"
  // An engine offering whose gates were not all measured true (013). `observed` names the hold.
  | "offering_held";

export interface Facts {
  host: {
    hwOptionalArm64: string | null;
    unameM: string | null;
    procTranslated: string | null;
    processArch: string | null;
    chip: string | null;
    /** `uname -s`, lower case: "darwin" or "linux". Left out by a worker older than 0.6.0, which was necessarily on macOS. */
    os?: string | null;
  };
  engine: {
    contextName: string | null;
    endpoint: string | null;
    dockerHostEnv: string | null;
    osType: string | null;
    architecture: string | null;
    serverVersion: string | null;
  };
  image: {
    ref: string | null;
    present: boolean | null;
    id: string | null;
    repoDigests: string[];
    os: string | null;
    architecture: string | null;
    pullError: string | null;
    /**
     * The user the image is configured to run as (`Config.User`), read from the image and never from
     * its name. Empty: the image names none, and the engine runs it as root. Null or absent: not read
     * (a worker before 0.6.1 does not send it).
     */
    user?: string | null;
  };
  runnerBinary: {
    path: string | null;
    containerUnameM: string | null;
    elfMachine: string | null;
  };
  /** Commands that failed or produced unreadable output. */
  errors: Array<{ check: CheckId; message: string }>;
  /**
   * What a launch method other than a container measured for its offering, as short text (013; the keys are in
   * shared/separation.ts). Absent for a container offering, whose facts are the fields above: nothing is sent
   * or stored for one that was not before.
   */
  measured?: Record<string, string>;
}

export interface Reason {
  code: RefusalCode;
  check: CheckId;
  observed: string;
  message: string;
  /** What the measurement had to be, for the codes that are not specific to ARM64. */
  expected?: string;
}

export interface CheckResult {
  check: CheckId;
  status: "pass" | "fail" | "skipped";
  code: RefusalCode | null;
  observed: string;
  message: string;
  expected?: string;
}

export interface Verdict {
  pass: boolean;
  checks: CheckResult[];
  reasons: Reason[];
}

export const CHECK_TITLES: Record<ContainerCheckId, string> = {
  host: "Host is Apple Silicon",
  worker: "Worker runs natively",
  engine_location: "Container engine is local",
  engine_architecture: "Engine is native ARM64 Linux",
  image: "Image is linux/arm64",
  runner_binary: "Runner program is ARM64",
  emulation: "No emulation",
};
/** The one check of an engine offering that a container has not (013). */
export const OFFERING_CHECK_TITLE = "A machine of its own for the job, measured";
/** The title of any check, for a record that may hold either kind. */
export const titleOfCheck = (check: CheckId): string => (check === "offering" ? OFFERING_CHECK_TITLE : CHECK_TITLES[check]);

/** What a host's own measurements say it is. A Mac measured by an older worker says nothing about its operating system. */
export const isLinuxHost = (host: Pick<Facts["host"], "os">) => host.os === "linux";

const ARCH_NAME: Record<OfferingArch, string> = { arm64: "ARM64", x64: "x64" };
const IMAGE_ARCH: Record<OfferingArch, string> = { arm64: "arm64", x64: "amd64" };

/**
 * The title of a check for the architecture being checked. For a Mac's ARM64 these are
 * `CHECK_TITLES` word for word, so that what a Mac's owner reads does not change.
 */
export function checkTitle(check: CheckId, arch: OfferingArch, linux: boolean): string {
  if (check === "offering") return OFFERING_CHECK_TITLE;
  if (arch === "arm64" && !linux) return CHECK_TITLES[check];
  const name = ARCH_NAME[arch];
  switch (check) {
    case "host":
      return `Host is native ${name}`;
    case "engine_architecture":
      return `Engine is native ${name} Linux`;
    case "image":
      return `Image is linux/${IMAGE_ARCH[arch]}`;
    case "runner_binary":
      return `Runner program is ${name}`;
    default:
      return CHECK_TITLES[check];
  }
}

const MAX_FIELD = 500;

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value.slice(0, MAX_FIELD) : null;
}

function obj(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const CHECK_IDS = Object.keys(CHECK_TITLES) as ContainerCheckId[];

/** Coerces untrusted JSON into `Facts`; anything unexpected becomes null. */
export function parseFacts(input: unknown): Facts {
  const root = obj(input);
  const host = obj(root.host);
  const engine = obj(root.engine);
  const image = obj(root.image);
  const binary = obj(root.runnerBinary);
  const errors: Facts["errors"] = [];
  if (Array.isArray(root.errors)) {
    for (const entry of root.errors.slice(0, 20)) {
      const check = obj(entry).check;
      errors.push({
        check: check === "offering" || CHECK_IDS.includes(check as ContainerCheckId) ? (check as CheckId) : "host",
        message: str(obj(entry).message) ?? "unreported error",
      });
    }
  } else if (root.errors !== undefined) {
    errors.push({ check: "host", message: "unreadable error list" });
  }
  return {
    host: {
      hwOptionalArm64: str(host.hwOptionalArm64),
      unameM: str(host.unameM),
      procTranslated: str(host.procTranslated),
      processArch: str(host.processArch),
      chip: str(host.chip),
      ...(str(host.os) ? { os: str(host.os)!.toLowerCase() } : {}),
    },
    engine: {
      contextName: str(engine.contextName),
      endpoint: str(engine.endpoint),
      dockerHostEnv: str(engine.dockerHostEnv),
      osType: str(engine.osType),
      architecture: str(engine.architecture),
      serverVersion: str(engine.serverVersion),
    },
    image: {
      ref: str(image.ref),
      present: typeof image.present === "boolean" ? image.present : null,
      id: str(image.id),
      repoDigests: Array.isArray(image.repoDigests)
        ? image.repoDigests.slice(0, 10).map(str).filter((d): d is string => d !== null)
        : [],
      os: str(image.os),
      architecture: str(image.architecture),
      pullError: str(image.pullError),
      // Empty is a value here: no USER in the image. Anything but plain text is not kept.
      ...(typeof image.user === "string" && /^[\x20-\x7e]{0,100}$/.test(image.user) ? { user: image.user } : {}),
    },
    runnerBinary: {
      path: str(binary.path),
      containerUnameM: str(binary.containerUnameM),
      elfMachine: str(binary.elfMachine),
    },
    errors,
    ...measuredOf(root.measured),
  };
}

/** A method's own measurements: plain short text only, a bounded number of keys. Nothing where none were sent. */
function measuredOf(input: unknown): { measured?: Record<string, string> } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return {};
  const measured: Record<string, string> = {};
  for (const [key, value] of Object.entries(input).slice(0, MAX_MEASURED_KEYS)) {
    if (typeof value === "string") measured[key.slice(0, 60)] = value.slice(0, 300);
  }
  return { measured };
}

type Outcome =
  | { code: RefusalCode; observed: string; message: string; expected?: string }
  | { code: null; observed: string };

const pass = (observed: string): Outcome => ({ code: null, observed });
const fail = (code: RefusalCode, observed: string, message: string, expected?: string): Outcome => ({
  code,
  observed,
  message,
  ...(expected === undefined ? {} : { expected }),
});

const shown = (value: string | null | undefined) => value ?? "unknown";

function isTranslated(host: Facts["host"]): boolean {
  return host.procTranslated === "1" || (host.hwOptionalArm64 === "1" && host.processArch !== null && host.processArch !== "arm64");
}

/** How each level spells the architecture it measured. */
const SPELLINGS: Record<OfferingArch, { uname: string[]; engine: string[]; image: string; elf: string; container: string }> = {
  arm64: { uname: ["arm64", "aarch64"], engine: ["aarch64", "arm64"], image: "arm64", elf: ELF_MACHINE_AARCH64, container: "aarch64" },
  x64: { uname: ["x86_64"], engine: ["x86_64", "amd64"], image: "amd64", elf: ELF_MACHINE_X86_64, container: "x86_64" },
};

interface Context {
  arch: OfferingArch;
  linux: boolean;
  incomplete: (check: CheckId, observed: string) => Outcome;
}

function checkMacHost({ host }: Facts, { incomplete }: Context): Outcome {
  const observed = `hw.optional.arm64=${shown(host.hwOptionalArm64)}, uname -m=${shown(host.unameM)}, chip=${shown(host.chip)}`;
  const refused = () =>
    fail("host_not_apple_silicon", observed, `This Mac is not running natively on Apple Silicon (${observed}).`);
  if (host.hwOptionalArm64 === "1") {
    // Under translation uname reports x86_64; the worker check names that.
    if (host.unameM === "arm64" || (host.unameM !== null && isTranslated(host))) return pass(observed);
    return host.unameM === null ? incomplete("host", observed) : refused();
  }
  if (host.hwOptionalArm64 !== null) return refused();
  if (host.unameM !== null && host.unameM !== "arm64") return refused();
  return incomplete("host", observed);
}

function checkHost(facts: Facts, context: Context): Outcome {
  const { host } = facts;
  const { arch, linux } = context;
  if (!linux) {
    if (arch === "arm64") return checkMacHost(facts, context);
    // A Mac offers ARM64 only: one that is not Apple Silicon is refused, and so is an x64 offering on one that is.
    const observed = `hw.optional.arm64=${shown(host.hwOptionalArm64)}, uname -m=${shown(host.unameM)}, chip=${shown(host.chip)}`;
    if (host.unameM === null && host.hwOptionalArm64 === null) return context.incomplete("host", observed);
    return fail(
      "host_arch_unsupported",
      observed,
      `This Mac cannot run native x64 runners (${observed}). A Mac is supported on Apple Silicon only, for ARM64.`,
      "a Linux host whose uname -m is x86_64"
    );
  }
  const observed = `uname -s=linux, uname -m=${shown(host.unameM)}`;
  if (host.unameM === null) return context.incomplete("host", observed);
  const expected = SPELLINGS[arch].uname;
  if (!expected.includes(host.unameM)) {
    return fail(
      "host_arch_unsupported",
      observed,
      `This host does not measure ${ARCH_NAME[arch]} (${observed}). A host offers only the architecture it measures; anything else would need emulation.`,
      `uname -m=${expected.join(" or ")}`
    );
  }
  return pass(observed);
}

function checkWorker({ host }: Facts, { arch, linux, incomplete }: Context): Outcome {
  if (linux) {
    const observed = `process.arch=${shown(host.processArch)}`;
    if (host.processArch === null) return incomplete("worker", observed);
    if (host.processArch !== arch) {
      return fail(
        "worker_translated",
        observed,
        `The worker is not a native ${ARCH_NAME[arch]} process (${observed}). Install the worker built for this machine's architecture.`,
        `process.arch=${arch}`
      );
    }
    return pass(observed);
  }
  const observed = `sysctl.proc_translated=${shown(host.procTranslated)}, process.arch=${shown(host.processArch)}`;
  if (host.procTranslated === "1" || (host.processArch !== null && host.processArch !== "arm64")) {
    return fail(
      "worker_translated",
      observed,
      `The worker is not a native ARM64 process (${observed}). Install the darwin-arm64 build and do not run it under Rosetta.`
    );
  }
  if (host.procTranslated !== "0" || host.processArch !== "arm64") return incomplete("worker", observed);
  return pass(observed);
}

function checkEngineLocation({ engine }: Facts, { linux, incomplete }: Context): Outcome {
  const remote = (value: string | null) => value !== null && !value.startsWith("unix://");
  const observed = `context=${shown(engine.contextName)}, endpoint=${shown(engine.endpoint)}, DOCKER_HOST=${engine.dockerHostEnv ?? "unset"}`;
  if (remote(engine.dockerHostEnv) || remote(engine.endpoint)) {
    return fail("engine_remote", observed, `The container engine is not local to this ${linux ? "host" : "Mac"} (${observed}).`);
  }
  if (engine.endpoint === null) return incomplete("engine_location", observed);
  return pass(observed);
}

function checkEngineArchitecture({ engine }: Facts, { arch, incomplete }: Context): Outcome {
  const observed = `${shown(engine.osType)}/${shown(engine.architecture)}`;
  if (engine.osType === null || engine.architecture === null) return incomplete("engine_architecture", observed);
  if (engine.osType !== "linux" || !SPELLINGS[arch].engine.includes(engine.architecture)) {
    if (arch === "arm64") {
      return fail("engine_not_arm64", observed, `The container engine is not native ARM64 Linux (it reports ${observed}).`);
    }
    return fail(
      "engine_not_native",
      observed,
      `The container engine is not native ${ARCH_NAME[arch]} Linux (it reports ${observed}).`,
      `linux/${SPELLINGS[arch].engine[0]}`
    );
  }
  return pass(observed);
}

function checkImage({ image }: Facts, { arch, incomplete }: Context): Outcome {
  const ref = shown(image.ref);
  const wanted = `linux/${SPELLINGS[arch].image}`;
  if (image.present === false && image.pullError !== null) {
    const observed = `no ${wanted} image for ${ref}: ${image.pullError}`;
    // The registry saying no is not the image lacking a build: the fix is on the host or at the registry.
    const message = isPullRefused(image.pullError)
      ? `This host could not pull ${ref} (${image.pullError}). ${PULL_REFUSED_FIX}`
      : `No ${wanted} image is available for ${ref} (${image.pullError}).`;
    return arch === "arm64" ? fail("image_missing_arm64", observed, message) : fail("image_missing_native", observed, message, wanted);
  }
  if (image.present !== true) return incomplete("image", `${ref}: not inspected`);
  if (image.os === null || image.architecture === null || image.id === null) {
    return incomplete("image", `${ref}: platform=${shown(image.os)}/${shown(image.architecture)}, id=${shown(image.id)}`);
  }
  const platform = `${image.os}/${image.architecture}`;
  if (image.os !== "linux" || image.architecture !== SPELLINGS[arch].image) {
    const message = `Image ${ref} is ${platform}, not ${wanted}.`;
    return arch === "arm64" ? fail("image_not_arm64", platform, message) : fail("image_not_native", platform, message, wanted);
  }
  return pass(`${platform} ${image.id}`);
}

function checkRunnerBinary({ runnerBinary }: Facts, { arch, incomplete }: Context): Outcome {
  const observed = `${shown(runnerBinary.path)}: e_machine=${shown(runnerBinary.elfMachine)}`;
  if (runnerBinary.elfMachine === null) return incomplete("runner_binary", observed);
  const elf = SPELLINGS[arch].elf;
  if (runnerBinary.elfMachine !== elf) {
    const message = `The runner program in the image is not an ${ARCH_NAME[arch]} build (ELF e_machine ${runnerBinary.elfMachine}, expected ${elf}).`;
    return arch === "arm64"
      ? fail("runner_binary_not_arm64", observed, message)
      : fail("runner_binary_not_native", observed, message, `e_machine=${elf}`);
  }
  return pass(observed);
}

function checkEmulation({ runnerBinary }: Facts, { arch, incomplete }: Context): Outcome {
  const observed = `container uname -m=${shown(runnerBinary.containerUnameM)}`;
  if (runnerBinary.containerUnameM === null) return incomplete("emulation", observed);
  const wanted = SPELLINGS[arch].container;
  if (runnerBinary.containerUnameM !== wanted) {
    return fail("emulation_required", observed, `Running this image would rely on emulation (${observed}, expected ${wanted}).`, wanted);
  }
  return pass(observed);
}

const CHECKS: ReadonlyArray<[CheckId, (facts: Facts, context: Context) => Outcome]> = [
  ["host", checkHost],
  ["worker", checkWorker],
  ["engine_location", checkEngineLocation],
  ["engine_architecture", checkEngineArchitecture],
  ["image", checkImage],
  ["runner_binary", checkRunnerBinary],
  ["emulation", checkEmulation],
];

/**
 * Checks that pull or run an image. The worker does not measure them once an
 * earlier check has failed, so it never touches a remote or wrong engine.
 */
const DEPENDENT_CHECKS = new Set<CheckId>(["image", "runner_binary", "emulation"]);

/**
 * Whether what a `docker` command said is the engine refusing this user: its socket is there and
 * the user may not open it. The wording of Docker's client, old ("the Docker daemon socket") and new
 * ("the docker API"); an engine that is stopped or absent says something else.
 */
export const isEnginePermissionRefusal = (text: string): boolean =>
  /permission denied while trying to connect to the docker (api|daemon socket)/i.test(text);

/** What to do about it, for whoever reads it: on the host after a command, or on the dashboard for a worker's service. */
export const ENGINE_NOT_PERMITTED =
  "The user running the worker is not allowed to use the container engine. Run the command as the user the worker runs as, " +
  "for example `sudo -iu <service user> running-man-worker check`; or add this user to the engine's group " +
  "(for Docker: `sudo usermod -aG docker <user>`) and start a new login, or restart the worker's service, for it to take effect.";

/**
 * Whether everything measured on a host agrees on `arch`: the machine, the worker process,
 * the engine, the image and the runner program in it (FR-019). `arch` is the architecture of
 * the offering being checked, which the host itself measured; nothing here is a label or a name.
 */
export function evaluateNative(arch: OfferingArch, facts: Facts): Verdict {
  const checks: CheckResult[] = [];
  const reasons: Reason[] = [];
  const linux = isLinuxHost(facts.host);
  const title = (check: CheckId) => checkTitle(check, arch, linux);
  const incomplete = (check: CheckId, observed: string): Outcome =>
    fail("check_incomplete", observed, `The "${title(check)}" check could not be completed (observed: ${observed}).`);
  const context: Context = { arch, linux, incomplete };

  for (const [check, run] of CHECKS) {
    let outcome = run(facts, context);
    const error = facts.errors.find((entry) => entry.check === check);
    // A command failure can never turn into a pass.
    if (error && (outcome.code === null || outcome.code === "check_incomplete")) {
      outcome =
        check.startsWith("engine") && isEnginePermissionRefusal(error.message)
          ? fail("engine_not_permitted", error.message, ENGINE_NOT_PERMITTED)
          : incomplete(check, error.message);
    } else if (outcome.code === "check_incomplete" && DEPENDENT_CHECKS.has(check) && reasons.length > 0) {
      checks.push({ check, status: "skipped", code: null, observed: "not measured", message: "Not measured because an earlier check failed." });
      continue;
    }
    if (outcome.code === null) {
      checks.push({ check, status: "pass", code: null, observed: outcome.observed, message: title(check) });
      continue;
    }
    const expected = outcome.expected === undefined ? {} : { expected: outcome.expected };
    checks.push({ check, status: "fail", code: outcome.code, observed: outcome.observed, message: outcome.message, ...expected });
    reasons.push({ code: outcome.code, check, observed: outcome.observed, message: outcome.message, ...expected });
  }

  return { pass: reasons.length === 0, checks, reasons };
}

/**
 * The verdict on an engine offering (013): the machine and the worker as for any offering, and then what the
 * method measured for a machine of the job's own — every gate measured true, and no hold. The host's container
 * engine, the runner image and the program in it are not part of it: an engine runner uses none of them.
 * Anything that could not be measured, and any error at all, fails it: nothing here passes for lack of an answer.
 */
export function evaluateEngineKind(arch: OfferingArch, facts: Facts): Verdict {
  const machine = evaluateNative(arch, { ...facts, errors: facts.errors.filter((entry) => entry.check === "host" || entry.check === "worker") });
  const checks = machine.checks.filter((entry) => entry.check === "host" || entry.check === "worker");
  const reasons = machine.reasons.filter((entry) => entry.check === "host" || entry.check === "worker");
  const error = facts.errors.find((entry) => entry.check !== "host" && entry.check !== "worker");
  const hold = error ? { code: "check_incomplete", detail: error.message } : holdOf(facts.measured, arch);
  if (hold === null) {
    checks.push({ check: "offering", status: "pass", code: null, observed: "every gate measured true, by data", message: OFFERING_CHECK_TITLE });
  } else {
    const code: RefusalCode = error ? "check_incomplete" : "offering_held";
    const text = error ? `The measurement of this kind of runner could not be completed (${error.message}).` : engineHoldText(hold.code, facts.measured?.hold_detail ?? null);
    const message = typeof text === "string" ? text : `${text.sentence} ${text.fix}`;
    const observed = error ? error.message : `hold=${hold.code}${hold.detail ? `: ${hold.detail}` : ""}`;
    checks.push({ check: "offering", status: "fail", code, observed, message });
    reasons.push({ code, check: "offering", observed, message });
  }
  return { pass: reasons.length === 0, checks, reasons };
}

/** Native ARM64, as every release before 0.6.0 defined it. */
export const evaluate = (facts: Facts): Verdict => evaluateNative("arm64", facts);

export interface EngineVerdict {
  pass: boolean;
  code: RefusalCode | null;
  observed: string;
  message: string;
}

/** The two engine checks alone, for what a host reports between starts. */
export function evaluateEngine(engine: Facts["engine"], errors: Facts["errors"], arch: OfferingArch = "arm64"): EngineVerdict {
  const facts = { ...parseFacts({}), engine, errors };
  const results = evaluateNative(arch, facts).checks.filter((c) => c.check === "engine_location" || c.check === "engine_architecture");
  const failed = results.find((c) => c.status !== "pass");
  if (failed) return { pass: false, code: failed.code, observed: failed.observed, message: failed.message };
  const architecture = results.find((c) => c.check === "engine_architecture")!;
  return { pass: true, code: null, observed: `local, ${architecture.observed}`, message: "The container engine is available." };
}

/** The host and worker checks alone, for what a host reports when it reconciles. */
export function evaluateHost(host: Facts["host"], errors: Facts["errors"], arch: OfferingArch = "arm64"): EngineVerdict {
  const facts = { ...parseFacts({}), host, errors };
  const results = evaluateNative(arch, facts).checks.filter((c) => c.check === "host" || c.check === "worker");
  const failed = results.find((c) => c.status !== "pass");
  if (failed) return { pass: false, code: failed.code, observed: failed.observed, message: failed.message };
  const machine = results.find((c) => c.check === "host")!;
  return {
    pass: true,
    code: null,
    observed: machine.observed,
    message: isLinuxHost(host) ? `This host runs natively on ${ARCH_NAME[arch]}.` : "This Mac runs natively on Apple Silicon.",
  };
}
