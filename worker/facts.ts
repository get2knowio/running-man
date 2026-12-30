/**
 * Measures the engine, the image and the runner program on this machine (research.md R7).
 * What the machine itself is comes from its platform (worker/platform). Reports what it
 * observed; the verdict belongs to shared/verification.ts.
 */
import { evaluateNative, type Facts } from "../shared/verification";
import type { OfferingArch } from "../shared/offerings";
import { createDocker, type Docker } from "./docker";
import type { CommandResult, CommandRunner } from "./exec";
import { enginePlatform, PLATFORMS, type Platform } from "./platform";
import { imageUserOf } from "./resources";

// On macOS, where these have always been (worker/platform/darwin.ts).
export { describeHost, measureHost } from "./platform/darwin";

export interface MeasureOptions {
  imageRef: string;
  env: Record<string, string | undefined>;
  processArch: string;
  /** The operating system this runs on, as measured. macOS where a caller says nothing, as before there was another. */
  platform?: Platform;
  /** The architecture of the offering being checked or launched. The machine's own where none is named. */
  arch?: OfferingArch;
}

const MAX_MESSAGE = 300;
/** What an image of each architecture reports as its own. */
const IMAGE_ARCH: Record<OfferingArch, string> = { arm64: "arm64", x64: "amd64" };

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

/** `seen` is given the engine's whole answer, when it answered, for what is read from it besides (worker/activity.ts). */
export async function measureEngine(
  docker: Docker,
  env: MeasureOptions["env"],
  errors: Errors,
  seen?: (info: Record<string, unknown> | null, endpoint: string | null) => void
): Promise<Facts["engine"]> {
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
  seen?.(parsedInfo, engine.endpoint);
  engine.osType = textOrNull(parsedInfo?.OSType);
  engine.architecture = textOrNull(parsedInfo?.Architecture);
  engine.serverVersion = textOrNull(parsedInfo?.ServerVersion);
  if (!engine.osType || !engine.architecture) {
    const observed = parsedInfo?.ServerErrors?.[0] ?? (info.exitCode === 0 ? "no platform reported" : lastLine(info));
    errors.push({ check: "engine_architecture", message: `docker info: ${String(observed).slice(0, MAX_MESSAGE)}` });
  }
  return engine;
}

async function measureImage(docker: Docker, ref: string, arch: OfferingArch, errors: Errors): Promise<Facts["image"]> {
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
    image.user = imageUserOf(parsed);
  }

  await inspect();
  // Absent, or present only for another platform: try to obtain the one that is native here.
  if (image.present === false || (image.present && image.architecture !== IMAGE_ARCH[arch])) {
    const pulled = await docker.pull(ref, enginePlatform(arch));
    if (pulled.exitCode === 0) await inspect();
    else image.pullError = lastLine(pulled);
  }
  return image;
}

async function measureRunnerBinary(docker: Docker, imageId: string, arch: OfferingArch, errors: Errors): Promise<Facts["runnerBinary"]> {
  const result = await docker.probe(imageId, enginePlatform(arch));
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
  const platform = options.platform ?? PLATFORMS.darwin;
  const errors: Errors = [];
  const host = await platform.measureHost(runner, options.processArch, errors);
  // What is checked is what is asked for; with nothing asked, the machine's own. A machine that is
  // neither architecture is checked as ARM64 and refused by that check, as an Intel Mac always was.
  const arch = options.arch ?? platform.nativeArch(host) ?? "arm64";
  const facts: Facts = {
    host,
    engine: await measureEngine(docker, options.env, errors),
    image: { ref: options.imageRef, present: null, id: null, repoDigests: [], os: null, architecture: null, pullError: null },
    runnerBinary: { path: null, containerUnameM: null, elfMachine: null },
    errors,
  };

  // Pull and probe only on a verified local engine of the machine's own architecture.
  const platformOk = evaluateNative(arch, facts).reasons.every((r) => ["image", "runner_binary", "emulation"].includes(r.check));
  if (!platformOk) return facts;

  facts.image = await measureImage(docker, options.imageRef, arch, errors);
  const { present, os, architecture, id } = facts.image;
  if (present && os === "linux" && architecture === IMAGE_ARCH[arch] && id) {
    facts.runnerBinary = await measureRunnerBinary(docker, id, arch, errors);
  }
  return facts;
}

/** The architecture a measurement was made for: the one asked, else the machine's own. */
export const archOf = (platform: Platform, host: Facts["host"], asked?: OfferingArch | null): OfferingArch =>
  asked ?? platform.nativeArch(host) ?? "arm64";
