/**
 * The single definition of "native ARM64" (research.md R7). The worker uses it
 * to print reasons; the server uses it to decide. Architecture comes from
 * measured facts only: no label, tag, name or operator value is consulted.
 * No I/O.
 */

export const RUNNER_BINARY_PATH = "/home/runner/bin/Runner.Listener";
/** ELF `e_machine` for AArch64 (bytes 18-19, little-endian). */
export const ELF_MACHINE_AARCH64 = "b7 00";

export type CheckId =
  | "host"
  | "worker"
  | "engine_location"
  | "engine_architecture"
  | "image"
  | "runner_binary"
  | "emulation";

export type RefusalCode =
  | "host_not_apple_silicon"
  | "worker_translated"
  | "engine_remote"
  | "engine_not_arm64"
  | "image_missing_arm64"
  | "image_not_arm64"
  | "runner_binary_not_arm64"
  | "emulation_required"
  | "check_incomplete";

export interface Facts {
  host: {
    hwOptionalArm64: string | null;
    unameM: string | null;
    procTranslated: string | null;
    processArch: string | null;
    chip: string | null;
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
  };
  runnerBinary: {
    path: string | null;
    containerUnameM: string | null;
    elfMachine: string | null;
  };
  /** Commands that failed or produced unreadable output. */
  errors: Array<{ check: CheckId; message: string }>;
}

export interface Reason {
  code: RefusalCode;
  check: CheckId;
  observed: string;
  message: string;
}

export interface CheckResult {
  check: CheckId;
  status: "pass" | "fail" | "skipped";
  code: RefusalCode | null;
  observed: string;
  message: string;
}

export interface Verdict {
  pass: boolean;
  checks: CheckResult[];
  reasons: Reason[];
}

export const CHECK_TITLES: Record<CheckId, string> = {
  host: "Host is Apple Silicon",
  worker: "Worker runs natively",
  engine_location: "Container engine is local",
  engine_architecture: "Engine is native ARM64 Linux",
  image: "Image is linux/arm64",
  runner_binary: "Runner program is ARM64",
  emulation: "No emulation",
};

const MAX_FIELD = 500;

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value.slice(0, MAX_FIELD) : null;
}

function obj(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const CHECK_IDS = Object.keys(CHECK_TITLES) as CheckId[];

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
        check: CHECK_IDS.includes(check as CheckId) ? (check as CheckId) : "host",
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
    },
    runnerBinary: {
      path: str(binary.path),
      containerUnameM: str(binary.containerUnameM),
      elfMachine: str(binary.elfMachine),
    },
    errors,
  };
}

type Outcome = { code: RefusalCode; observed: string; message: string } | { code: null; observed: string };

const pass = (observed: string): Outcome => ({ code: null, observed });
const fail = (code: RefusalCode, observed: string, message: string): Outcome => ({ code, observed, message });
const incomplete = (check: CheckId, observed: string): Outcome =>
  fail("check_incomplete", observed, `The "${CHECK_TITLES[check]}" check could not be completed (observed: ${observed}).`);

const shown = (value: string | null) => value ?? "unknown";

function isTranslated(host: Facts["host"]): boolean {
  return host.procTranslated === "1" || (host.hwOptionalArm64 === "1" && host.processArch !== null && host.processArch !== "arm64");
}

function checkHost({ host }: Facts): Outcome {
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

function checkWorker({ host }: Facts): Outcome {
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

function checkEngineLocation({ engine }: Facts): Outcome {
  const remote = (value: string | null) => value !== null && !value.startsWith("unix://");
  const observed = `context=${shown(engine.contextName)}, endpoint=${shown(engine.endpoint)}, DOCKER_HOST=${engine.dockerHostEnv ?? "unset"}`;
  if (remote(engine.dockerHostEnv) || remote(engine.endpoint)) {
    return fail("engine_remote", observed, `The container engine is not local to this Mac (${observed}).`);
  }
  if (engine.endpoint === null) return incomplete("engine_location", observed);
  return pass(observed);
}

function checkEngineArchitecture({ engine }: Facts): Outcome {
  const observed = `${shown(engine.osType)}/${shown(engine.architecture)}`;
  if (engine.osType === null || engine.architecture === null) return incomplete("engine_architecture", observed);
  if (engine.osType !== "linux" || !["aarch64", "arm64"].includes(engine.architecture)) {
    return fail("engine_not_arm64", observed, `The container engine is not native ARM64 Linux (it reports ${observed}).`);
  }
  return pass(observed);
}

function checkImage({ image }: Facts): Outcome {
  const ref = shown(image.ref);
  if (image.present === false && image.pullError !== null) {
    const observed = `no linux/arm64 image for ${ref}: ${image.pullError}`;
    return fail("image_missing_arm64", observed, `No linux/arm64 image is available for ${ref} (${image.pullError}).`);
  }
  if (image.present !== true) return incomplete("image", `${ref}: not inspected`);
  if (image.os === null || image.architecture === null || image.id === null) {
    return incomplete("image", `${ref}: platform=${shown(image.os)}/${shown(image.architecture)}, id=${shown(image.id)}`);
  }
  const platform = `${image.os}/${image.architecture}`;
  if (image.os !== "linux" || image.architecture !== "arm64") {
    return fail("image_not_arm64", platform, `Image ${ref} is ${platform}, not linux/arm64.`);
  }
  return pass(`${platform} ${image.id}`);
}

function checkRunnerBinary({ runnerBinary }: Facts): Outcome {
  const observed = `${shown(runnerBinary.path)}: e_machine=${shown(runnerBinary.elfMachine)}`;
  if (runnerBinary.elfMachine === null) return incomplete("runner_binary", observed);
  if (runnerBinary.elfMachine !== ELF_MACHINE_AARCH64) {
    return fail(
      "runner_binary_not_arm64",
      observed,
      `The runner program in the image is not an ARM64 build (ELF e_machine ${runnerBinary.elfMachine}, expected ${ELF_MACHINE_AARCH64}).`
    );
  }
  return pass(observed);
}

function checkEmulation({ runnerBinary }: Facts): Outcome {
  const observed = `container uname -m=${shown(runnerBinary.containerUnameM)}`;
  if (runnerBinary.containerUnameM === null) return incomplete("emulation", observed);
  if (runnerBinary.containerUnameM !== "aarch64") {
    return fail("emulation_required", observed, `Running this image would rely on emulation (${observed}, expected aarch64).`);
  }
  return pass(observed);
}

const CHECKS: ReadonlyArray<[CheckId, (facts: Facts) => Outcome]> = [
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

export function evaluate(facts: Facts): Verdict {
  const checks: CheckResult[] = [];
  const reasons: Reason[] = [];

  for (const [check, run] of CHECKS) {
    let outcome = run(facts);
    const error = facts.errors.find((entry) => entry.check === check);
    // A command failure can never turn into a pass.
    if (error && (outcome.code === null || outcome.code === "check_incomplete")) {
      outcome = incomplete(check, error.message);
    } else if (outcome.code === "check_incomplete" && DEPENDENT_CHECKS.has(check) && reasons.length > 0) {
      checks.push({ check, status: "skipped", code: null, observed: "not measured", message: "Not measured because an earlier check failed." });
      continue;
    }
    if (outcome.code === null) {
      checks.push({ check, status: "pass", code: null, observed: outcome.observed, message: CHECK_TITLES[check] });
      continue;
    }
    checks.push({ check, status: "fail", code: outcome.code, observed: outcome.observed, message: outcome.message });
    reasons.push({ code: outcome.code, check, observed: outcome.observed, message: outcome.message });
  }

  return { pass: reasons.length === 0, checks, reasons };
}

export interface EngineVerdict {
  pass: boolean;
  code: RefusalCode | null;
  observed: string;
  message: string;
}

/** The two engine checks alone, for what the Mac reports between starts. */
export function evaluateEngine(engine: Facts["engine"], errors: Facts["errors"]): EngineVerdict {
  const facts = { ...parseFacts({}), engine, errors };
  const results = evaluate(facts).checks.filter((c) => c.check === "engine_location" || c.check === "engine_architecture");
  const failed = results.find((c) => c.status !== "pass");
  if (failed) return { pass: false, code: failed.code, observed: failed.observed, message: failed.message };
  const architecture = results.find((c) => c.check === "engine_architecture")!;
  return { pass: true, code: null, observed: `local, ${architecture.observed}`, message: "The container engine is available." };
}

/** The host and worker checks alone, for what the Mac reports when it reconciles. */
export function evaluateHost(host: Facts["host"], errors: Facts["errors"]): EngineVerdict {
  const facts = { ...parseFacts({}), host, errors };
  const results = evaluate(facts).checks.filter((c) => c.check === "host" || c.check === "worker");
  const failed = results.find((c) => c.status !== "pass");
  if (failed) return { pass: false, code: failed.code, observed: failed.observed, message: failed.message };
  const machine = results.find((c) => c.check === "host")!;
  return { pass: true, code: null, observed: machine.observed, message: "This Mac runs natively on Apple Silicon." };
}
