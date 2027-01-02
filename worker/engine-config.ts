/**
 * What the machine's owner set for engine runners in Docker Sandboxes (013, increment B): `engine-sbx.json`
 * in the worker's state directory, written by `running-man-worker engine sbx enable` and by nothing else.
 * Absent: the kind is not offered, and the worker runs no `sbx` command at all.
 *
 * Three settings follow rows of the proof that the operator reported on this Mac's kind of installation
 * (specs/013-engine-runners/evidence/proof-sbx-mac.md; reported, not observed by this project). Each keeps
 * the earlier variant as a switch:
 *   - `folder`    "none":  a sandbox is made with no folder of the host's at all (P-SBX-20); "empty" gives it
 *                          one that holds nothing;
 *   - `wildcards` "actions": the two patterns of the allow list — GitHub's Actions service (P-SBX-21) and,
 *                          since the owner's decision of 2027-01-02, GitHub's results storage;
 *                          "none" writes both out by name (the storage names can then go stale);
 *   - `template`  null:    the stock image, and the runner downloaded and verified per sandbox; a name: the
 *                          template `engine sbx template` saved, and no download at all (P-SBX-22).
 * Whichever is set, every check measures what the sandbox really has: a shared mount that should not be there,
 * or a name that answers although it is on no list, holds the offering.
 */
import { join } from "path";
import { LINUX_ARM64_SBX } from "../shared/offerings";
import { isAllowName, LOCAL_ENDINGS, TEMPLATE_NAME } from "./methods/sbx-env";
import { directory, readJson, writePrivate } from "./state";

export const SBX_OFFERING = LINUX_ARM64_SBX;
export const MIN_SBX_VERSION = "0.57.0";
/** The Actions runner reported to work in a sandbox (P-SBX-22). Its digest is not known to this release: the owner gives it. */
export const DEFAULT_RUNNER_VERSION = "2.339.1";
/** The licence constraint, said wherever the kind is turned on or shown as on (FR-046). */
export const LICENCE_CONSTRAINT = "Docker's terms accepted for now; not for commercial or multi-tenant use until re-read";

export const engineConfigPath = (home: string) => join(directory(home), "engine-sbx.json");
export const engineRoot = (home: string) => join(directory(home), "engine-sbx");
export const blockedPath = (home: string) => join(directory(home), "engine-sbx-blocked.json");
export const checkAskedPath = (home: string) => join(directory(home), "engine-sbx-asked.json");
export const keptTemplatePath = (home: string) => join(directory(home), "engine-sbx-template.json");

export type Wildcards = "none" | "actions";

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
  /** The runner the worker's own template was saved with. */
  templateRunner: { version: string; sha256: string } | null;
  /** The id and digest the tool listed for the worker's own template right after it was saved. */
  templateImage: { id: string | null; digest: string | null } | null;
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

export const isRunnerVersion = (value: unknown): value is string => typeof value === "string" && VERSION.test(value);
export const isSha256 = (value: unknown): value is string => typeof value === "string" && SHA256.test(value);
export const isTemplateName = (value: unknown): value is string => typeof value === "string" && TEMPLATE_NAME.test(value);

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
  const saved = stored.templateRunner ?? null;
  if (saved !== null && !(isRunnerVersion(saved.version) && isSha256(saved.sha256))) return bad("the runner a template was saved with");
  // (`templateKit`, which releases through 0.14.1 wrote, is not read: the image it named is the tool's own, and
  // nothing is done with it. A file that still has it — whatever it holds there — is read as one without it.)
  const image = stored.templateImage ?? null;
  const imageId = (value: unknown): value is string | null => value === null || (typeof value === "string" && /^[A-Za-z0-9:._-]{1,128}$/.test(value));
  if (image !== null && !(typeof image === "object" && imageId(image.id) && imageId(image.digest))) return bad("the image a template was saved as");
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
      templateRunner: saved === null ? null : { version: saved.version, sha256: saved.sha256 },
      templateImage: image === null ? null : { id: image.id, digest: image.digest },
      folder: stored.folder === "empty" ? "empty" : "none",
      wildcards: stored.wildcards === "none" ? "none" : "actions",
      allow,
      probeLan: stored.probeLan !== false,
    },
  };
}

export const writeSbxConfig = (home: string, config: SbxConfig) => writePrivate(home, engineConfigPath(home), config);

/**
 * The worker's own template, as it was recorded when the kind was turned off: `engine disable sbx` removes
 * nothing from the tool, so the template stays there, and so does this record of it — its name, the runner it
 * was saved with, and the id and digest the tool listed for it. `engine sbx enable` takes it back, and every
 * check then reads that the tool's template is still that image. Read as strictly as the settings: a file that
 * is not what `disable` writes is no record.
 */
export type KeptTemplate = { template: string; templateRunner: { version: string; sha256: string }; templateImage: SbxConfig["templateImage"] };
export async function readKeptTemplate(home: string): Promise<KeptTemplate | null> {
  const stored = await readJson<Partial<KeptTemplate>>(keptTemplatePath(home)).catch(() => null);
  if (stored === null || typeof stored !== "object") return null;
  const { template, templateRunner: runner, templateImage: image } = stored;
  const imageId = (value: unknown): value is string | null => value === null || (typeof value === "string" && /^[A-Za-z0-9:._-]{1,128}$/.test(value));
  if (typeof template !== "string" || !/^running-man-runner:/.test(template) || !isTemplateName(template)) return null;
  if (typeof runner !== "object" || runner === null || !isRunnerVersion(runner.version) || !isSha256(runner.sha256)) return null;
  if (image != null && !(typeof image === "object" && imageId(image.id) && imageId(image.digest))) return null;
  return { template, templateRunner: { version: runner.version, sha256: runner.sha256 }, templateImage: image == null ? null : { id: image.id, digest: image.digest } };
}
export const writeKeptTemplate = (home: string, kept: KeptTemplate) => writePrivate(home, keptTemplatePath(home), kept);

/**
 * That a full check was asked for on this machine, and when: written by `running-man-worker check` once its own
 * check is over, and read by the running worker, which then makes a full check of its own — the one thing that
 * lifts a hold. Only a time: nothing a check by hand found is taken over from a file. Null when none was asked.
 */
export async function readCheckAsked(home: string): Promise<number | null> {
  const stored = await readJson<{ at?: unknown }>(checkAskedPath(home)).catch(() => null);
  return typeof stored?.at === "number" && Number.isFinite(stored.at) ? stored.at : null;
}
export const noteCheckAsked = (home: string, at: number) => writePrivate(home, checkAskedPath(home), { at });

// ── The allow list (contracts/sbx-method.md §9) ─────────────────────────────────────────────

/**
 * GitHub's storage for job logs, step summaries, artifacts and caches, by default: ONE PATTERN, every storage
 * account of that cloud. **DECIDED by the owner on 2027-01-02** (D11/D16; asked "Do you want the wildcard?",
 * answered "Yes, use the wildcard and release 0.15.2", and of exact names: "It seems like we're playing
 * whack-a-mole"): GitHub sends a job to `productionresultssa<number>.blob.core.windows.net` and chooses the
 * number; two real jobs lost their logs to numbers that were not listed (9, then 30 — REPORTED).
 *
 * What it opens: `blob.core.windows.net` is NOT GitHub's alone. Anybody can register a storage account there, so
 * a job can connect, and send data, to any of them. The owner accepted that: `github.com`, the registries and
 * npm on the same list are as open a way out already, and this kind runs trusted workflows only. The `*` stands
 * for one label and never for a dot.
 *
 * NOT SEEN: the tool was reported to accept and match `*.actions.githubusercontent.com` (P-SBX-21); nobody
 * reported this pattern tried. It goes to the tool in a command of its own (`allowNames`), and a tool that
 * refuses it fails the launch with the tool's own words.
 */
export const STORAGE_PATTERN = "*.blob.core.windows.net";
/** GitHub's Actions service by default: one pattern under a domain that is GitHub's alone (reported accepted, P-SBX-21). */
export const ACTIONS_PATTERN = "*.actions.githubusercontent.com";
/**
 * For `--wildcards none`: the numbers of GitHub's storage accounts as ranges with both ends included — 0 to 19,
 * 30 to 49 and 100 to 199, 140 accounts. REPORTED by the operator on 2027-01-02, who read GitHub's meta endpoint
 * and said it names exactly these; its answer was not received, and nobody of this project compared it. The
 * gaps are GitHub's — 20 to 29 and 50 to 99 are not named there, as reported — and are kept.
 * THIS LIST CAN GO STALE: a number GitHub adds is not on it, and a job sent there passes and loses its log.
 */
export const RESULTS_STORAGE_RANGES: ReadonlyArray<readonly [first: number, last: number]> = [
  [0, 19],
  [30, 49],
  [100, 199],
];
/** Those accounts by name, each written out to the tool: what `--wildcards none` puts in place of `STORAGE_PATTERN`. */
export const RESULTS_STORAGE: readonly string[] = RESULTS_STORAGE_RANGES.flatMap(([first, last]) =>
  Array.from({ length: last - first + 1 }, (_, index) => `productionresultssa${first + index}.blob.core.windows.net`)
);
/** The names of GitHub's Actions service that a job was reported to use. A region GitHub adds is not among them. */
const ACTIONS = ["broker", "run", "token", "results-receiver", "pipelinesghubeus24", "run-actions-2-azure-eastus"].map((name) => `${name}.actions.githubusercontent.com`);
/**
 * Where the runner's archive is fetched from, beside `github.com`: the host GitHub serves the files of public
 * releases from. ON a job's list by the owner's decision (asked, and answered yes): actions that fetch a tool
 * from a release (`setup-*`) need it. By its exact name, never a pattern. What it lets a job do: fetch any
 * public release file of any repository. The sandbox a TEMPLATE is made in is still given it for the download
 * only, and has it taken away, and seen to be gone, before it is saved.
 */
export const DOWNLOAD_ONLY = "release-assets.githubusercontent.com";
const ALWAYS = ["github.com", "api.github.com", "codeload.github.com", DOWNLOAD_ONLY];

/**
 * What a typical image build fetches, on every job's list by the owner's decision of 2027-01-01 (D11: "Also
 * Docker Hub and package registries", chosen over GitHub's essentials only), and two names more by the owner's
 * decision of the same day after the first real jobs: `cdn.alpinelinux.org` and `dhi.io`. THE ONE PLACE these names are
 * written: `engine allow --list` prints the groups below as they stand, the guide's list is held to them by a
 * test, and nothing else in the worker names a registry.
 *
 * Every entry is a whole host name; there is no pattern here and none may be added (a test holds that). What
 * the list costs is said in the guide: every job of this kind can reach every one of these hosts, and so can
 * send data to them — a package registry takes an upload from whoever holds a token for it.
 *
 * `seen` says where a name comes from. "observed": on 2027-01-01 an anonymous fetch made for this list (a
 * pull of three public images; one package of each registry) was answered by, or sent on to, that host.
 * "not observed": the name is the well-known default of that tool or distribution and could not be tried from
 * where the list was written; whether a fetch is also sent on to a further host was not seen either. A name
 * a job needed and did not get is shown by `engine blocked`.
 */
export interface AllowGroup {
  id: string;
  /** What the group is for, as `engine allow --list` and the guide say it. */
  what: string;
  names: readonly { name: string; seen: "observed" | "not observed" }[];
}
const seen = (...names: string[]) => names.map((name) => ({ name, seen: "observed" as const }));
const unseen = (...names: string[]) => names.map((name) => ({ name, seen: "not observed" as const }));
export const BUILD_GROUPS: readonly AllowGroup[] = [
  {
    id: "docker-hub",
    what: "Docker Hub: pulling images",
    // The registry, its token service, and where it sent every layer of the three pulls that were tried. The
    // layer host Docker published before is not here: no pull was sent to it, and the owner had it left out.
    names: seen("registry-1.docker.io", "auth.docker.io", "production.cloudfront.docker.com"),
  },
  { id: "ghcr", what: "GitHub's container registry: pulling images", names: seen("ghcr.io", "pkg-containers.githubusercontent.com") },
  { id: "npm", what: "npm packages", names: seen("registry.npmjs.org") },
  { id: "pypi", what: "Python packages (PyPI)", names: seen("pypi.org", "files.pythonhosted.org") },
  {
    id: "apt",
    what: "Debian and Ubuntu packages (apt)",
    // `ports.ubuntu.com` is where Ubuntu serves ARM64 from; the two before it serve x64.
    names: unseen("deb.debian.org", "security.debian.org", "archive.ubuntu.com", "security.ubuntu.com", "ports.ubuntu.com"),
  },
  // `cdn.alpinelinux.org`: REPORTED 2027-01-01 as the name `apk` asked for in a `docker build` of a real job, and
  // blocked; on the list by the owner's decision of that day. Nobody has seen it answer from a sandbox.
  { id: "alpine", what: "Alpine packages (apk)", names: unseen("dl-cdn.alpinelinux.org", "cdn.alpinelinux.org") },
  { id: "go", what: "Go modules", names: seen("proxy.golang.org", "sum.golang.org") },
  { id: "rust", what: "Rust crates", names: seen("crates.io", "static.crates.io", "index.crates.io") },
  // REPORTED 2027-01-01: the sandbox image's own apt source; blocked, `apt-get update` in a job's sandbox exits
  // 100. On the list by the owner's decision of that day. Nobody has seen it answer from a sandbox.
  { id: "sandbox-image", what: "The sandbox image's own package source (apt in the sandbox itself)", names: unseen("dhi.io") },
];
const BUILD = BUILD_GROUPS.flatMap((group) => group.names.map((entry) => entry.name));

/** The part of the list that is GitHub's own, for these settings: what a job needs to run at all. */
export const githubAllowList = (config: Pick<SbxConfig, "wildcards">): string[] => [
  ...ALWAYS,
  ...(config.wildcards === "none" ? [...ACTIONS, ...RESULTS_STORAGE] : [ACTIONS_PATTERN, STORAGE_PATTERN]),
];

/**
 * The part of the list that comes with this release, for these settings. First GitHub's own — by default 6
 * entries: four names and two patterns (150 with `--wildcards none`: four names, six of the Actions service
 * and 140 storage accounts) — then the 21 names of `BUILD_GROUPS`: 27 in all (171 with `--wildcards none`). A `*` covers one label and never a dot (reported, P-SBX-21: `a.b.actions…` is refused),
 * and every name of GitHub's Actions service that a job was reported to use is one label under
 * `actions.githubusercontent.com`, a domain that is GitHub's alone.
 */
export function releaseAllowList(config: Pick<SbxConfig, "wildcards" | "template">): string[] {
  return [...githubAllowList(config), ...BUILD];
}

/** Every name a job's sandbox is allowed: this release's, then the owner's own. No name twice. */
export const allowList = (config: Pick<SbxConfig, "wildcards" | "template" | "allow">): string[] => [...new Set([...releaseAllowList(config), ...config.allow])];

/** Why a name cannot be added by `engine allow`, or null. */
export function allowProblem(name: string): string | null {
  if (name === "*" || name === "localhost" || /^[\d.:[\]]+$/.test(name)) return "The worker never allows `*`, `localhost` or an address: only names.";
  if (!name.includes(".") || LOCAL_ENDINGS.some((ending) => name.endsWith(ending))) return "That is a name of a local network (one label, or an ending such as .local, .lan, .home, .home.arpa, .corp, .internal): the worker never allows one.";
  if (!isAllowName(name)) return "That is not a host name the allow list can hold: a whole name in lower case, such as registry-1.docker.io. Patterns are not added by hand.";
  return null;
}

// ── What a job was not allowed to reach (FR-053) ───────────────────────────────────────────

export type BlockedKind = "log_storage" | "actions_service" | "other";
/**
 * By the SHAPE of a name only. `log_storage` is "shaped like GitHub's log storage": anybody can register a
 * storage account under such a name, so nothing calls it GitHub's and nothing proposes to allow it.
 */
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

/**
 * The names of a sandbox's blocked connections, from what `policy log <name> --json` printed: an object whose
 * `blocked` is a list of entries with `host` (with its port) and `count` (reported, P-SBX-21). Null when it is
 * not that — also for no output: a log that could not be read is not "nothing was blocked".
 */
export function parseBlockedLog(text: string): Record<string, number> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const entries = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as { blocked?: unknown }).blocked : undefined;
  if (!Array.isArray(entries)) return null;
  const names: Record<string, number> = {};
  for (const entry of entries) {
    const host = typeof entry === "object" && entry !== null ? (entry as { host?: unknown }).host : undefined;
    if (typeof host !== "string") return null;
    const count = (entry as { count?: unknown }).count;
    const name = host.toLowerCase().replace(/:\d+$/, "");
    if (/^[a-z0-9.-]{1,253}$/.test(name)) names[name] = (names[name] ?? 0) + (typeof count === "number" && count > 0 ? Math.floor(count) : 1);
  }
  return names;
}

/** An address no job is to be sent to through a public-looking name: loopback, private, link-local, carrier-grade, unspecified. */
export function isLocalAddress(address: string): boolean {
  const lower = address.toLowerCase();
  if (lower.includes(":")) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)?.[1];
    if (mapped) return isLocalAddress(mapped);
    return lower === "::" || lower === "::1" || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower);
  }
  const parts = lower.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts as [number, number, number, number];
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
}
