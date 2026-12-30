/**
 * What the machine's owner set for engine runners in Docker Sandboxes (013, increment B): `engine-sbx.json`
 * in the worker's state directory, written by `running-man-worker engine sbx enable` and by nothing else.
 * Absent: the kind is not offered, and the worker runs no `sbx` command at all.
 *
 * Three settings exist because a row of the proof has not been run (specs/013-engine-runners/evidence/
 * proof-sbx-mac.md). Each defaults to the variant that assumes nothing:
 *   - `folder`    "empty": every sandbox is given a folder that holds nothing (P-SBX-20 would allow "none");
 *   - `wildcards` "none":  every name on the allow list is written out (P-SBX-21 would allow a pattern);
 *   - `template`  null:    the stock image, and the runner downloaded and verified per sandbox (P-SBX-22
 *                          would allow a saved template).
 */
import { join } from "path";
import { LINUX_ARM64_SBX } from "../shared/offerings";
import { isAllowName } from "./methods/sbx-env";
import { directory, readJson, writePrivate } from "./state";

export const SBX_OFFERING = LINUX_ARM64_SBX;
export const MIN_SBX_VERSION = "0.57.0";
/** The licence constraint, said wherever the kind is turned on or shown as on (FR-046). */
export const LICENCE_CONSTRAINT = "Docker's terms accepted for now; not for commercial or multi-tenant use until re-read";

export const engineConfigPath = (home: string) => join(directory(home), "engine-sbx.json");
export const engineRoot = (home: string) => join(directory(home), "engine-sbx");
export const blockedPath = (home: string) => join(directory(home), "engine-sbx-blocked.json");

export type Wildcards = "none" | "actions" | "all";

export interface SbxConfig {
  /**
   * Absolute, as the owner's own shell resolved it once — the stable path, which may be a link a package manager
   * keeps pointing at its newest version. The worker never searches `PATH` for it, and looks at what it leads to
   * again at every check (worker/methods/sbx-check.ts `toolProblem`).
   */
  sbxPath: string;
  enabledAt: number;
  cpus: number;
  memoryMb: number;
  /** The Actions runner each sandbox is given, by version and by the SHA-256 of its archive. */
  runner: { version: string; sha256: string } | null;
  template: string | null;
  folder: "empty" | "none";
  wildcards: Wildcards;
  /** Names the owner added with `engine allow`. */
  allow: string[];
  /** Whether a check may listen on this machine's own LAN address for a moment (the test by data). */
  probeLan: boolean;
}

export const DEFAULT_CPUS = 2;
export const DEFAULT_MEMORY_MB = 4096;

const VERSION = /^\d{1,3}\.\d{1,4}\.\d{1,4}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const TEMPLATE = /^[a-z0-9][a-z0-9._/-]{0,100}(:[A-Za-z0-9._-]{1,100})?$/;

export const isRunnerVersion = (value: unknown): value is string => typeof value === "string" && VERSION.test(value);
export const isSha256 = (value: unknown): value is string => typeof value === "string" && SHA256.test(value);
export const isTemplateName = (value: unknown): value is string => typeof value === "string" && TEMPLATE.test(value);

export type StoredConfig = { state: "absent" } | { state: "unreadable"; problem: string } | { state: "set"; config: SbxConfig };

/** Read strictly: a value that is not what `enable` writes is a file the worker does not act on. */
export async function readSbxConfig(home: string): Promise<StoredConfig> {
  let stored: Partial<SbxConfig> | null;
  try {
    stored = await readJson<Partial<SbxConfig>>(engineConfigPath(home));
  } catch (error) {
    return { state: "unreadable", problem: `${engineConfigPath(home)} could not be read (${error instanceof Error ? error.message : String(error)})` };
  }
  if (stored === null) return { state: "absent" };
  const bad = (what: string): StoredConfig => ({ state: "unreadable", problem: `${engineConfigPath(home)} does not hold ${what}; run \`running-man-worker engine sbx enable\` again` });
  if (typeof stored !== "object" || typeof stored.sbxPath !== "string" || !stored.sbxPath.startsWith("/") || /[\s"'`$\\]/.test(stored.sbxPath)) return bad("an absolute path of `sbx`");
  const whole = (value: unknown, min: number, max: number): value is number => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
  if (!whole(stored.cpus, 1, 64) || !whole(stored.memoryMb, 1024, 1024 * 1024)) return bad("sizes for a sandbox");
  const runner = stored.runner ?? null;
  if (runner !== null && !(isRunnerVersion(runner.version) && isSha256(runner.sha256))) return bad("a runner version and SHA-256");
  const template = stored.template ?? null;
  if (template !== null && !isTemplateName(template)) return bad("a template name");
  const allow = Array.isArray(stored.allow) ? stored.allow.filter((name): name is string => typeof name === "string" && isAllowName(name)).slice(0, 100) : [];
  return {
    state: "set",
    config: {
      sbxPath: stored.sbxPath,
      enabledAt: typeof stored.enabledAt === "number" ? stored.enabledAt : 0,
      cpus: stored.cpus,
      memoryMb: stored.memoryMb,
      runner: runner === null ? null : { version: runner.version, sha256: runner.sha256 },
      template,
      folder: stored.folder === "none" ? "none" : "empty",
      wildcards: stored.wildcards === "actions" || stored.wildcards === "all" ? stored.wildcards : "none",
      allow,
      probeLan: stored.probeLan !== false,
    },
  };
}

export const writeSbxConfig = (home: string, config: SbxConfig) => writePrivate(home, engineConfigPath(home), config);

// ── The allow list (contracts/sbx-method.md §9) ─────────────────────────────────────────────

const STORAGE = Array.from({ length: 20 }, (_, n) => `productionresultssa${n}.blob.core.windows.net`);
/** The names of GitHub's Actions service that a job was reported to use. A region GitHub adds is not among them. */
const ACTIONS = ["broker", "run", "token", "results-receiver", "pipelinesghubeus24", "run-actions-2-azure-eastus"].map((name) => `${name}.actions.githubusercontent.com`);
const ALWAYS = ["github.com", "api.github.com", "codeload.github.com", "release-assets.githubusercontent.com"];

/** The part of the list that comes with this release, for these settings. */
export function releaseAllowList(config: Pick<SbxConfig, "wildcards" | "template">): string[] {
  return [
    ...ALWAYS,
    ...(config.wildcards === "none" ? ACTIONS : ["*.actions.githubusercontent.com"]),
    ...(config.wildcards === "all" ? ["productionresultssa*.blob.core.windows.net"] : STORAGE),
  ];
}

/** Every name a job's sandbox is allowed: this release's, then the owner's own. No name twice. */
export const allowList = (config: Pick<SbxConfig, "wildcards" | "template" | "allow">): string[] => [...new Set([...releaseAllowList(config), ...config.allow])];

/** Why a name cannot be added by `engine allow`, or null. */
export function allowProblem(name: string): string | null {
  if (name === "*" || name === "localhost" || /^[\d.:[\]]+$/.test(name)) return "The worker never allows `*`, `localhost` or an address: only names.";
  if (!isAllowName(name)) return "That is not a host name the allow list can hold: a whole name in lower case, such as registry-1.docker.io. Patterns are not added by hand.";
  return null;
}

// ── What a job was not allowed to reach (FR-053) ───────────────────────────────────────────

export type BlockedKind = "log_storage" | "actions_service" | "other";
export const blockedKind = (name: string): BlockedKind =>
  /^productionresultssa\d+\.blob\.core\.windows\.net$/.test(name) ? "log_storage" : /^[a-z0-9-]+\.actions\.githubusercontent\.com$/.test(name) ? "actions_service" : "other";

export interface BlockedJob {
  runnerId: string;
  at: number;
  /** Name → how many connections. Names are kept on this machine only; the server is told kinds and counts. */
  names: Record<string, number>;
}
const KEPT_JOBS = 20;

export async function readBlocked(home: string): Promise<BlockedJob[]> {
  const stored = await readJson<{ jobs?: BlockedJob[] }>(blockedPath(home)).catch(() => null);
  return Array.isArray(stored?.jobs) ? stored.jobs.filter((job) => typeof job?.runnerId === "string" && typeof job.names === "object" && job.names !== null).slice(-KEPT_JOBS) : [];
}

export async function noteBlocked(home: string, job: BlockedJob): Promise<void> {
  const names = Object.fromEntries(
    Object.entries(job.names)
      .filter(([name, count]) => /^[a-z0-9.*-]{1,253}$/.test(name) && Number.isInteger(count) && count > 0)
      .slice(0, 50)
  );
  const jobs = [...(await readBlocked(home)).filter((kept) => kept.runnerId !== job.runnerId), { ...job, names }].slice(-KEPT_JOBS);
  await writePrivate(home, blockedPath(home), { jobs });
}

/** `log_storage:1,other:3`: what the server is told. Empty when nothing was blocked. */
export function blockedSummary(jobs: readonly BlockedJob[]): string {
  const counts: Record<BlockedKind, number> = { log_storage: 0, actions_service: 0, other: 0 };
  for (const job of jobs) for (const [name, count] of Object.entries(job.names)) counts[blockedKind(name)] += count;
  return (Object.keys(counts) as BlockedKind[]).filter((kind) => counts[kind] > 0).map((kind) => `${kind}:${Math.min(counts[kind], 999_999)}`).join(",");
}

/** The names of a sandbox's blocked connections, from what `policy log --json` printed; null when it cannot be read. */
export function parseBlockedLog(text: string): Record<string, number> | null {
  // No output is not "nothing was blocked": it is a log that could not be read.
  if (text.trim() === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // One JSON object per line is the other form such a log takes.
    try {
      parsed = text.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
    } catch {
      return null;
    }
  }
  const entries = Array.isArray(parsed) ? parsed : Array.isArray((parsed as { entries?: unknown })?.entries) ? (parsed as { entries: unknown[] }).entries : null;
  if (entries === null) return null;
  const names: Record<string, number> = {};
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const verdict = [record.action, record.decision, record.verdict, record.result, record.status].find((value) => typeof value === "string") as string | undefined;
    if (verdict === undefined || !/den|block|reject/i.test(verdict)) continue;
    const target = [record.host, record.hostname, record.domain, record.destination, record.target].find((value) => typeof value === "string") as string | undefined;
    const name = target?.toLowerCase().replace(/:\d+$/, "");
    if (name && /^[a-z0-9.-]{1,253}$/.test(name)) names[name] = (names[name] ?? 0) + (typeof record.count === "number" && record.count > 0 ? Math.floor(record.count) : 1);
  }
  return names;
}
