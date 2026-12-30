/**
 * The commands of the machine's owner for engine runners (013, increment B): turning the kind on and off,
 * its allow list, what its jobs were not allowed to reach, and what `check` and `status` say of it. Everything
 * here that changes anything changes the worker's own files. No command here, and nothing else in the worker,
 * changes a setting of Docker Sandboxes: where one holds the kind, the command to run is printed for its owner.
 */
import { realpath } from "fs/promises";
import { isAbsolute, normalize } from "path";
import { DEFAULT_SLOTS, MAX_SLOTS } from "../shared/capacity";
import { parseOffering } from "../shared/offerings";
import { engineHoldText } from "../shared/reasons";
import { blockedSentence, parseBlocked, type OfferingHold } from "../shared/separation";
import {
  allowList,
  allowProblem,
  blockedKind,
  blockedSummary,
  DEFAULT_CPUS,
  DEFAULT_MEMORY_MB,
  engineConfigPath,
  engineRoot,
  isRunnerVersion,
  isSha256,
  isTemplateName,
  LICENCE_CONSTRAINT,
  MIN_SBX_VERSION,
  readBlocked,
  readSbxConfig,
  releaseAllowList,
  SBX_OFFERING,
  writeSbxConfig,
  type SbxConfig,
  type Wildcards,
} from "./engine-config";
import { readLimit, writeOfferingLimit } from "./limits";
import type { Io } from "./main";
import type { MethodContext } from "./method";
import { createSbxMethod, markOf, type SbxMeasurement, type SbxOptions } from "./methods/sbx";
import { parseSandboxes, staticCheck, type CheckLine, type Held } from "./methods/sbx-check";
import { createSbx } from "./methods/sbx-env";
import { makeRoot } from "./methods/sbx-folder";
import type { Platform } from "./platform";
import { readResources } from "./resources";
import { loadState } from "./state";
import { rm } from "fs/promises";

const OK = 0;
const REFUSED = 2;

export interface EngineValues {
  "sbx-path"?: string;
  cpus?: string;
  "memory-mb"?: string;
  "runner-version"?: string;
  "runner-sha256"?: string;
  template?: string;
  "no-folder"?: boolean;
  wildcards?: string;
  "no-lan-probe"?: boolean;
  list?: boolean;
  offering?: string;
  clear?: boolean;
}

export const ENGINE_USAGE = `  running-man-worker engine sbx enable [--sbx-path <file>] [--cpus <n>] [--memory-mb <n>] [--runner-version <x.y.z> --runner-sha256 <hex>]
  running-man-worker engine disable sbx
  running-man-worker engine allow <name> | --list
  running-man-worker engine blocked
  running-man-worker limit --offering <kind> [<0-8> | --clear]`;

const isAppleSilicon = (io: Io, platform: Platform) => platform.name === "darwin" && io.processArch === "arm64";

const holdLines = (hold: OfferingHold): string[] => {
  const { sentence, fix } = engineHoldText(hold.code);
  const observed = [hold.detail, "local" in hold ? (hold as Held).local : null].filter((part) => part).join(" ");
  return [`Held (${hold.code}): ${sentence}`, ...(observed ? [`  Observed: ${observed}`] : []), `  To put it right: ${fix}`];
};
const lineOf = (line: CheckLine) => `${line.ok ? "PASS" : "FAIL"}  ${line.what}: ${line.observed}`;

/** The reserve a maximum of this kind implies: said, and never a refusal (FR-030). */
const reserve = (config: Pick<SbxConfig, "memoryMb">, max: number) =>
  max === 0
    ? `Maximum of this kind: 0 — nothing is started until you raise it: \`running-man-worker limit --offering ${SBX_OFFERING} <n>\`.`
    : `Maximum of this kind: ${max}. Each sandbox may use up to ${config.memoryMb} MB of this host's memory under load (about 800 MB idle, as reported): ${max} × ${config.memoryMb} MB = ${max * config.memoryMb} MB at most.`;

async function enable(io: Io, platform: Platform, values: EngineValues): Promise<number> {
  if (!isAppleSilicon(io, platform)) {
    io.err("Engine runners in Docker Sandboxes are for an Apple Silicon Mac. Nothing was changed.");
    return REFUSED;
  }
  const before = await readSbxConfig(io.home);
  const kept = before.state === "set" ? before.config : null;
  // Where `sbx` is, found once in the owner's own shell: a login service's PATH does not hold it (reported).
  let asked = values["sbx-path"] ?? null;
  if (asked === null) {
    const found = await io.runner.run(["/bin/sh", "-c", "command -v sbx"]);
    asked = found.exitCode === 0 && found.stdout.trim().startsWith("/") ? found.stdout.trim().split("\n")[0]! : null;
  }
  if (asked === null) {
    io.err("`sbx` was not found in this shell. Install Docker Sandboxes for this account (`brew install docker/tap/sbx`), or name it with --sbx-path <file>. Nothing was changed.");
    return REFUSED;
  }
  // The path as the shell resolved it, not where its links lead today: a package manager moves the target with
  // every upgrade and keeps this path. It must lead to a program now; what it leads to is looked at at every check.
  const sbxPath = isAbsolute(asked) && (await realpath(asked).catch(() => null)) !== null ? normalize(asked) : null;
  if (sbxPath === null || /[\s"'`$\\]/.test(sbxPath)) {
    io.err(`${asked} is not a file whose path the worker can record. Nothing was changed.`);
    return REFUSED;
  }
  const whole = (text: string | undefined, min: number, max: number, otherwise: number): number | null =>
    text === undefined ? otherwise : /^\d{1,7}$/.test(text) && Number(text) >= min && Number(text) <= max ? Number(text) : null;
  const cpus = whole(values.cpus, 1, 64, kept?.cpus ?? DEFAULT_CPUS);
  const memoryMb = whole(values["memory-mb"], 1024, 1024 * 1024, kept?.memoryMb ?? DEFAULT_MEMORY_MB);
  if (cpus === null || memoryMb === null) {
    io.err("--cpus is a whole number from 1 to 64, and --memory-mb a whole number of megabytes, at least 1024. Nothing was changed.");
    return REFUSED;
  }
  const [version, sha] = [values["runner-version"], values["runner-sha256"]?.toLowerCase()];
  if ((version === undefined) !== (sha === undefined) || (version !== undefined && !(isRunnerVersion(version) && isSha256(sha)))) {
    io.err("Give both --runner-version <x.y.z> and --runner-sha256 <64 hex characters>: the SHA-256 of actions-runner-linux-arm64-<x.y.z>.tar.gz as its release page states it. Nothing was changed.");
    return REFUSED;
  }
  if (values.template !== undefined && !isTemplateName(values.template)) {
    io.err("That is not a template name. Nothing was changed.");
    return REFUSED;
  }
  const wildcards = values.wildcards ?? kept?.wildcards ?? "none";
  if (wildcards !== "none" && wildcards !== "actions" && wildcards !== "all") {
    io.err("--wildcards is none, actions or all. Nothing was changed.");
    return REFUSED;
  }
  const config: SbxConfig = {
    sbxPath,
    enabledAt: Date.now(),
    cpus,
    memoryMb,
    runner: version !== undefined ? { version, sha256: sha! } : (kept?.runner ?? null),
    template: values.template ?? kept?.template ?? null,
    folder: values["no-folder"] ? "none" : (kept?.folder ?? "empty"),
    wildcards: wildcards as Wildcards,
    allow: kept?.allow ?? [],
    probeLan: values["no-lan-probe"] ? false : (kept?.probeLan ?? true),
  };
  await writeSbxConfig(io.home, config);
  await makeRoot(engineRoot(io.home));

  io.out(`Engine runners in Docker Sandboxes are turned on for this Mac (${SBX_OFFERING}).`);
  io.out(`${LICENCE_CONSTRAINT}.`);
  io.out(`Recorded in ${engineConfigPath(io.home)}: sbx at ${sbxPath}; ${cpus} CPUs and ${memoryMb} MB per sandbox.`);
  io.out(config.template !== null ? `Sandboxes are made from the template ${config.template}.` : config.runner ? `Each sandbox downloads the Actions runner ${config.runner.version} and uses it only if its SHA-256 is the one recorded.` : "No Actions runner is named yet: give --runner-version and --runner-sha256.");
  if (config.folder === "none") io.out("Sandboxes are made without a folder (--no-folder). That a sandbox made so stays up has not been observed by Running Man.");
  if (config.wildcards !== "none") io.out(`The allow list uses patterns (--wildcards ${config.wildcards}). That the tool accepts and matches them has not been observed by Running Man.`);
  const mark = markOf((await loadState(io.home).catch(() => null))?.hostId ?? "");
  const fixed = await staticCheck(createSbx(io.runner, { path: sbxPath, mark }), config, "full");
  for (const line of fixed.lines) io.out(lineOf(line));
  if (fixed.hold) for (const line of holdLines(fixed.hold)) io.out(line);
  else io.out("Nothing read from the tool holds it. `running-man-worker check` makes the test with two sandboxes; until that has passed, nothing is started.");
  const max = (await readLimit(io.home)).offerings?.[SBX_OFFERING] ?? 0;
  io.out(reserve(config, max));
  io.out("Running Man changes no setting of Docker Sandboxes. Restart the worker for the kind to be offered: `running-man-worker service stop`, then `running-man-worker service start`.");
  io.out(`Workflows ask for it with: runs-on: [self-hosted, linux-engine, ARM64]`);
  return OK;
}

async function disable(io: Io): Promise<number> {
  const stored = await readSbxConfig(io.home);
  if (stored.state === "absent") {
    io.out("Engine runners were not turned on on this host. Nothing was changed.");
    return OK;
  }
  if (stored.state === "set") {
    // Sandboxes of this pairing still there are a runner's: they are ended from the dashboard (Drain), not here.
    const state = await loadState(io.home).catch(() => null);
    const mark = markOf(state?.hostId ?? "");
    const listed = await createSbx(io.runner, { path: stored.config.sbxPath, mark }).run(["ls", "--json"]).catch(() => null);
    const here = listed && listed.exitCode === 0 ? parseSandboxes(listed.stdout) : null;
    // Turned off only when the tool was seen to hold nothing of this host's: a list that cannot be read is not an empty one.
    if (here === null) {
      io.err("The sandboxes here could not be listed, so it cannot be seen that none of this host's is left. Nothing was changed. Once `sbx ls` answers for this account, run this again.");
      return REFUSED;
    }
    if (here.some((sandbox) => sandbox.name.startsWith(`rm-${mark}-`))) {
      io.err("Sandboxes of this host are still there. Drain this kind on the dashboard and wait until none is left, then run this again. Nothing was changed.");
      return REFUSED;
    }
  }
  await rm(engineConfigPath(io.home), { force: true });
  io.out("Engine runners are turned off on this host: the kind is no longer offered, and the worker runs no `sbx` command. Nothing of Docker Sandboxes itself was changed.");
  return OK;
}

async function allow(io: Io, name: string | undefined, values: EngineValues): Promise<number> {
  const stored = await readSbxConfig(io.home);
  if (stored.state !== "set") {
    io.err(stored.state === "absent" ? "Engine runners are not turned on on this host: `running-man-worker engine sbx enable`." : stored.problem);
    return REFUSED;
  }
  const { config } = stored;
  if (values.list || name === undefined) {
    io.out(`A job's sandbox may connect to these ${allowList(config).length} names, and to nothing else:`);
    io.out("With this release:");
    for (const entry of releaseAllowList(config)) io.out(`  ${entry}`);
    io.out(config.allow.length ? "Added on this host:" : "Added on this host: none");
    for (const entry of config.allow) io.out(`  ${entry}`);
    return OK;
  }
  const lower = name.toLowerCase();
  const problem = allowProblem(lower);
  if (problem) {
    io.err(`${problem} Nothing was changed.`);
    return REFUSED;
  }
  if (allowList(config).includes(lower)) {
    io.out(`${lower} is already allowed.`);
    return OK;
  }
  await writeSbxConfig(io.home, { ...config, allow: [...config.allow, lower] });
  io.out(`${lower} is allowed for the sandboxes of jobs started from now on. It is a rule of each such sandbox alone, and goes with it.`);
  if (lower.startsWith("*.")) io.out("A pattern allows every name under it: a job can then send data to any of them.");
  return OK;
}

async function blocked(io: Io): Promise<number> {
  const jobs = await readBlocked(io.home);
  const names = new Map<string, number>();
  for (const job of jobs) for (const [name, count] of Object.entries(job.names)) names.set(name, (names.get(name) ?? 0) + count);
  if (names.size === 0) {
    io.out(`No connection of the last ${jobs.length} job(s) here was blocked.`);
    return OK;
  }
  const summary = parseBlocked(blockedSummary(jobs));
  if (summary) io.out(blockedSentence(summary)!.replace(/ On the host:.*$/, ""));
  for (const [name, count] of [...names].sort((a, b) => b[1] - a[1])) {
    const kind = blockedKind(name);
    io.out(`  ${name}: ${count}${kind === "other" ? "" : `  — GitHub's ${kind === "log_storage" ? "log storage" : "Actions service"}; to allow it: running-man-worker engine allow ${name}`}`);
  }
  io.out("A name that is not GitHub's is allowed only if you decide a job should reach it: `running-man-worker engine allow <name>`.");
  return OK;
}

export async function engineCommand(io: Io, platform: Platform, positionals: string[], values: EngineValues): Promise<number | null> {
  const [, first, second] = positionals;
  if (first === "sbx" && second === "enable" && positionals.length === 3) return enable(io, platform, values);
  if (first === "disable" && second === "sbx" && positionals.length === 3) return disable(io);
  if (first === "allow" && positionals.length <= 3) return allow(io, second, values);
  if (first === "blocked" && positionals.length === 2) return blocked(io);
  return null;
}

/** `limit --offering <kind> [<0-8> | --clear]`: the maximum of one kind of runner alone, stored beside the host's. */
export async function limitOffering(io: Io, key: string, value: string | undefined, clear: boolean): Promise<number> {
  const offering = key.toLowerCase();
  if (!parseOffering(offering)) {
    io.err("That is not a kind of runner (for example linux/arm64/sbx-sandbox). Nothing was changed.");
    return REFUSED;
  }
  const current = await readLimit(io.home);
  if (value === undefined && !clear) {
    const own = current.offerings?.[offering];
    io.out(own === undefined ? `${offering} has no maximum of its own on this host${offering === SBX_OFFERING ? ", so none is started (0)" : `: it may have what the host maximum (${current.maxRunners}) leaves it`}.` : `This host allows at most ${own} runner(s) of ${offering} at once.`);
    return OK;
  }
  if (clear) {
    await writeOfferingLimit(io.home, offering, null);
    io.out(`${offering} has no maximum of its own on this host any more.`);
    return OK;
  }
  if (!/^[0-8]$/.test(value!)) {
    io.err(`The maximum of a kind is a whole number from 0 to ${MAX_SLOTS}. Nothing was changed.`);
    return REFUSED;
  }
  const max = Number(value);
  await writeOfferingLimit(io.home, offering, max);
  io.out(`This host now allows at most ${max} runner(s) of ${offering} at once.`);
  if (max > current.maxRunners) io.out(`The host maximum is ${current.maxRunners}, for every kind together: no more than that run at once. \`running-man-worker limit <1-8>\` changes it.`);
  if (offering === SBX_OFFERING) {
    const stored = await readSbxConfig(io.home);
    if (stored.state === "set") io.out(reserve(stored.config, max));
    else io.out("Engine runners are not turned on on this host yet: `running-man-worker engine sbx enable`.");
  }
  return OK;
}

/** What `check` adds for a host where the kind is turned on. Null where it is not: `check` then says what it always said. */
export async function engineCheck(io: Io, platform: Platform, imageRef: string, options: SbxOptions = {}): Promise<{ lines: string[]; json: Record<string, unknown> } | null> {
  if (!isAppleSilicon(io, platform) || (await readSbxConfig(io.home)).state === "absent") return null;
  const state = await loadState(io.home).catch(() => null);
  const context: MethodContext = {
    runner: io.runner,
    env: io.env,
    processArch: io.processArch,
    platform,
    now: io.clocks?.wall ?? Date.now,
    log: () => {},
    delayMs: io.delayMs ?? 1000,
    signal: io.signal ?? new AbortController().signal,
    maxRunners: async () => (await readLimit(io.home)).maxRunners,
    resources: () => readResources(io.home),
    home: io.home,
    hostId: state?.hostId ?? "",
    offeringMax: async (offering) => (await readLimit(io.home)).offerings?.[offering] ?? null,
  };
  const method = createSbxMethod(context, { ...options, probeAlways: true });
  const measurement = (await method.measure({ offering: SBX_OFFERING, imageRef, purpose: "check" })) as SbxMeasurement;
  const stored = await readSbxConfig(io.home);
  const max = (await readLimit(io.home)).offerings?.[SBX_OFFERING] ?? 0;
  const lines = [`Engine runners (${SBX_OFFERING}): ${measurement.hold ? "HELD — no job is given one" : "every gate measured true"}`, `  ${LICENCE_CONSTRAINT}.`];
  for (const line of measurement.lines) lines.push(`  ${lineOf(line)}`);
  if (measurement.hold) for (const line of holdLines(measurement.hold)) lines.push(`  ${line}`);
  const measured = measurement.facts.measured ?? {};
  lines.push(`  This host's own network: not measured (this method answers connections itself; reported once, by hand, in the proof).`);
  const blockedNow = parseBlocked(measured.egress_blocked);
  if (blockedNow && blockedSentence(blockedNow)) lines.push(`  ${blockedSentence(blockedNow)}`);
  if (stored.state === "set") lines.push(`  ${reserve(stored.config, max)}`);
  lines.push(`  Asked for with: runs-on: [self-hosted, linux-engine, ARM64]`);
  return { lines, json: { offering: SBX_OFFERING, held: measurement.hold !== null, hold: measurement.hold, measured, max, licence: LICENCE_CONSTRAINT } };
}

/** One line for `status`; null where the kind is not turned on. */
export async function engineStatus(io: Io): Promise<string | null> {
  const stored = await readSbxConfig(io.home);
  if (stored.state === "absent") return null;
  const max = (await readLimit(io.home)).offerings?.[SBX_OFFERING] ?? 0;
  return stored.state === "unreadable"
    ? `Engine runners (sbx-sandbox): turned on, and held: ${stored.problem}`
    : `Engine runners (sbx-sandbox): turned on; maximum ${max}${max === 0 ? " (nothing is started; `limit --offering` raises it)" : ""}. ${LICENCE_CONSTRAINT}. \`check\` says whether it is held.`;
}

export { DEFAULT_SLOTS, MIN_SBX_VERSION };
