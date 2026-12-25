/**
 * Measures this Mac (research.md R7). Reports what it observed; the verdict
 * belongs to shared/verification.ts.
 */
import { createHash } from "crypto";
import { VERSION } from "../shared/version";
import { evaluate, type CheckId, type Facts } from "../shared/verification";
import type { HostDescription } from "../shared/protocol";
import { createDocker, type Docker } from "./docker";
import type { CommandResult, CommandRunner } from "./exec";

export interface MeasureOptions {
  imageRef: string;
  env: Record<string, string | undefined>;
  processArch: string;
}

const MAX_MESSAGE = 300;

function lastLine(result: CommandResult): string {
  const lines = (result.stderr.trim() || result.stdout.trim()).split("\n");
  return (lines[lines.length - 1] || `exit code ${result.exitCode}`).slice(0, MAX_MESSAGE);
}

function parseJson(text: string): Record<string, any> | null {
  try {
    const value = JSON.parse(text);
    const first = Array.isArray(value) ? value[0] : value;
    return typeof first === "object" && first !== null ? first : null;
  } catch {
    return null;
  }
}

const textOrNull = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

type Errors = Facts["errors"];

/** A command's trimmed output, or null with the failure recorded. */
async function read(runner: CommandRunner, argv: string[], check: CheckId, errors: Errors): Promise<string | null> {
  const result = await runner.run(argv);
  if (result.exitCode === 0 && result.stdout.trim()) return result.stdout.trim();
  // Intel Macs do not have these sysctls at all; that absence is itself a measurement.
  if (argv[0] === "sysctl" && /unknown oid/i.test(result.stderr)) return null;
  errors.push({ check, message: `${argv.join(" ")}: ${lastLine(result)}` });
  return null;
}

export async function measureHost(runner: CommandRunner, processArch: string, errors: Errors = []): Promise<Facts["host"]> {
  return {
    hwOptionalArm64: await read(runner, ["sysctl", "-n", "hw.optional.arm64"], "host", errors),
    unameM: await read(runner, ["uname", "-m"], "host", errors),
    procTranslated: await read(runner, ["sysctl", "-n", "sysctl.proc_translated"], "worker", errors),
    processArch,
    chip: await read(runner, ["sysctl", "-n", "machdep.cpu.brand_string"], "host", errors),
  };
}

/** What the dashboard shows about this Mac. The raw hardware UUID never leaves it. */
export async function describeHost(runner: CommandRunner): Promise<HostDescription> {
  const output = async (argv: string[]) => {
    const result = await runner.run(argv);
    return result.exitCode === 0 ? result.stdout.trim() : "";
  };
  const registry = await output(["ioreg", "-rd1", "-c", "IOPlatformExpertDevice"]);
  const uuid = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(registry)?.[1];
  if (!uuid) throw new Error("Could not read this Mac's hardware UUID (ioreg).");

  const appleSilicon = (await output(["sysctl", "-n", "hw.optional.arm64"])) === "1";
  const unknown = (value: string) => value.slice(0, 200) || "unknown";
  return {
    displayName: unknown(await output(["hostname"])),
    hardwareIdHash: createHash("sha256").update(uuid).digest("hex"),
    model: unknown(await output(["sysctl", "-n", "hw.model"])),
    chip: unknown(await output(["sysctl", "-n", "machdep.cpu.brand_string"])),
    osVersion: unknown(await output(["sw_vers", "-productVersion"])),
    hwArch: appleSilicon ? "arm64" : unknown(await output(["uname", "-m"])),
    workerVersion: VERSION,
  };
}

export async function measureEngine(docker: Docker, env: MeasureOptions["env"], errors: Errors): Promise<Facts["engine"]> {
  const engine: Facts["engine"] = {
    contextName: null,
    endpoint: null,
    dockerHostEnv: env.DOCKER_HOST || null,
    osType: null,
    architecture: null,
    serverVersion: null,
  };

  const context = await docker.contextInspect();
  const parsedContext = context.exitCode === 0 ? parseJson(context.stdout) : null;
  if (parsedContext) {
    engine.contextName = textOrNull(parsedContext.Name);
    engine.endpoint = textOrNull(parsedContext.Endpoints?.docker?.Host);
  }
  if (!engine.endpoint) {
    const observed = context.exitCode === 0 ? `unrecognised output ${context.stdout.trim().slice(0, 200)}` : lastLine(context);
    errors.push({ check: "engine_location", message: `docker context inspect: ${observed}` });
  }

  const info = await docker.info();
  const parsedInfo = info.exitCode === 0 ? parseJson(info.stdout) : null;
  engine.osType = textOrNull(parsedInfo?.OSType);
  engine.architecture = textOrNull(parsedInfo?.Architecture);
  engine.serverVersion = textOrNull(parsedInfo?.ServerVersion);
  if (!engine.osType || !engine.architecture) {
    const observed = parsedInfo?.ServerErrors?.[0] ?? (info.exitCode === 0 ? "no platform reported" : lastLine(info));
    errors.push({ check: "engine_architecture", message: `docker info: ${String(observed).slice(0, MAX_MESSAGE)}` });
  }
  return engine;
}

async function measureImage(docker: Docker, ref: string, errors: Errors): Promise<Facts["image"]> {
  const image: Facts["image"] = {
    ref,
    present: null,
    id: null,
    repoDigests: [],
    os: null,
    architecture: null,
    pullError: null,
  };

  async function inspect(): Promise<void> {
    const result = await docker.imageInspect(ref);
    if (result.exitCode !== 0) {
      if (/no such (image|object)/i.test(result.stderr)) image.present = false;
      else errors.push({ check: "image", message: `docker image inspect: ${lastLine(result)}` });
      return;
    }
    const parsed = parseJson(result.stdout);
    if (!parsed) {
      errors.push({ check: "image", message: "docker image inspect: unrecognised output" });
      return;
    }
    image.present = true;
    image.id = textOrNull(parsed.Id);
    image.repoDigests = Array.isArray(parsed.RepoDigests) ? parsed.RepoDigests.slice(0, 5) : [];
    image.os = textOrNull(parsed.Os);
    image.architecture = textOrNull(parsed.Architecture);
  }

  await inspect();
  // Absent, or present only for another platform: try to obtain linux/arm64.
  if (image.present === false || (image.present && image.architecture !== "arm64")) {
    const pulled = await docker.pull(ref);
    if (pulled.exitCode === 0) await inspect();
    else image.pullError = lastLine(pulled);
  }
  return image;
}

async function measureRunnerBinary(docker: Docker, imageId: string, errors: Errors): Promise<Facts["runnerBinary"]> {
  const result = await docker.probe(imageId);
  if (result.exitCode !== 0) {
    errors.push({ check: "runner_binary", message: `runner program probe: ${lastLine(result)}` });
  }
  const field = (name: string) => new RegExp(`^${name}=(.*)$`, "m").exec(result.stdout)?.[1]?.trim() || null;
  return {
    path: field("path"),
    containerUnameM: field("uname"),
    elfMachine: field("elf")?.replace(/\s+/g, " ") ?? null,
  };
}

/** The id behind an image reference now, without pulling or running anything; null when it cannot be read. */
export async function measureImageId(docker: Docker, ref: string): Promise<string | null> {
  const inspected = await docker.imageInspect(ref);
  if (inspected.exitCode !== 0) return null;
  try {
    const parsed = JSON.parse(inspected.stdout);
    const id = (Array.isArray(parsed) ? parsed[0] : parsed)?.Id;
    return typeof id === "string" ? id : null;
  } catch {
    return null;
  }
}

export async function collectFacts(runner: CommandRunner, options: MeasureOptions): Promise<Facts> {
  const docker = createDocker(runner);
  const errors: Errors = [];
  const facts: Facts = {
    host: await measureHost(runner, options.processArch, errors),
    engine: await measureEngine(docker, options.env, errors),
    image: { ref: options.imageRef, present: null, id: null, repoDigests: [], os: null, architecture: null, pullError: null },
    runnerBinary: { path: null, containerUnameM: null, elfMachine: null },
    errors,
  };

  // Pull and probe only on a verified local ARM64 engine.
  const platformOk = evaluate(facts).reasons.every((r) => ["image", "runner_binary", "emulation"].includes(r.check));
  if (!platformOk) return facts;

  facts.image = await measureImage(docker, options.imageRef, errors);
  const { present, os, architecture, id } = facts.image;
  if (present && os === "linux" && architecture === "arm64" && id) {
    facts.runnerBinary = await measureRunnerBinary(docker, id, errors);
  }
  return facts;
}
