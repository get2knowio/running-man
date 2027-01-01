/**
 * Types and codecs shared by the server and every worker
 * (specs/002-first-arm64-job/contracts/worker-api.md, as changed by 004 and by
 * specs/008-runner-host-pool/contracts/worker-api.md). Everything 008 adds is optional on the
 * wire, so a 0.5.0 worker keeps working against this server. No I/O.
 */
import type { UpdateInstruction } from "./update";
import { parseActivity, type ActivityReport, type ParsedActivity } from "./activity";
import { isSlotCount } from "./capacity";
import type { Isolation } from "./isolation";
import { ceilingOf } from "./offerings";
import { parseReserved, parseRunnerLimits, type Reserved, type RunnerLimits } from "./resources";
import { MAX_MEASURED_KEYS } from "./separation";
import { parseFacts, type Facts, type Reason } from "./verification";
import { compareVersions, MIN_DRAINING_SERVER } from "./version";

export const PAIRING_TOKEN_PREFIX = "rmpair1.";
export const WORKER_VERSION_HEADER = "X-Running-Man-Worker";
export const MAX_WORKER_BODY_BYTES = 16 * 1024;
/** A reconciliation carries an inventory and a backlog of outcomes, and no secret. */
export const MAX_RECONCILE_BODY_BYTES = 64 * 1024;

export interface PairingTokenPayload {
  url: string;
  code: string;
}

export function encodePairingToken(payload: PairingTokenPayload): string {
  const json = JSON.stringify({ url: payload.url, code: payload.code });
  return PAIRING_TOKEN_PREFIX + Buffer.from(json, "utf8").toString("base64url");
}

export function decodePairingToken(token: string): PairingTokenPayload {
  const invalid = () => new Error("Not a valid Running Man pairing token.");
  if (!token.startsWith(PAIRING_TOKEN_PREFIX)) throw invalid();
  const encoded = token.slice(PAIRING_TOKEN_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) throw invalid();
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    throw invalid();
  }
  const { url, code } = (value ?? {}) as Partial<PairingTokenPayload>;
  if (typeof url !== "string" || typeof code !== "string" || !url || !code) throw invalid();
  return { url, code };
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isLoopbackUrl(url: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** https:// always; http:// only for loopback and only when explicitly allowed. */
export function isSecureServerUrl(url: string, allowInsecureLoopback: boolean): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  if (parsed.protocol === "https:") return true;
  return parsed.protocol === "http:" && allowInsecureLoopback && isLoopbackUrl(url);
}

export type WorkerErrorCode =
  | "unauthorized"
  | "invalid_request"
  | "body_too_large"
  | "rate_limited"
  | "pairing_invalid"
  | "pairing_expired"
  | "pairing_used"
  | "host_already_paired"
  | "machine_already_paired"
  | "label_taken"
  | "name_taken"
  | "host_ceiling"
  | "offering_not_native"
  | "verification_failed"
  | "launch_already_claimed"
  | "launch_expired"
  | "wrong_host"
  | "unknown_runner"
  | "repo_not_private"
  | "repo_renamed"
  | "runner_access_missing"
  | "github_unavailable"
  | "reconcile_required"
  | "superseded"
  | "unknown_reconciliation";

export interface HostDescription {
  displayName: string;
  hardwareIdHash: string;
  model: string;
  chip: string;
  osVersion: string;
  hwArch: string;
  workerVersion: string;
  /** The host's own operating system, measured by the worker (`uname -s`). Absent from a worker older than 0.6.0, which was on macOS. */
  os?: "darwin" | "linux";
}

export interface PairRequest {
  code: string;
  host: HostDescription;
}

export interface PairResponse {
  hostId: string;
  token: string;
  /** This host's own label. (0.5.0 sent the installation's one label in the same field.) */
  deploymentLabel: string;
  /** The host's name as the operator chose it. Absent from a server older than 0.6.0. */
  name?: string;
}

/** One thing a host can provide, each part measured on that host. */
export interface OfferingReport {
  /** Runner operating system. */
  os: "linux" | "macos";
  /** Runner architecture: equal to the machine's own. */
  arch: "arm64" | "x64";
  /** "docker-container"; later "tart-vm". */
  method: string;
  /** This offering's own maximum, 0-8, where the host has one. */
  max?: number;
  measuredAgoMs: number;
  /** What was measured: uname, engine architecture and the like. No secret. */
  evidence: Record<string, string>;
}

/** Optional for a paired host. Parsed and not used by this release; the built-in host of a later one needs it. */
export interface ResourceReport {
  cpus: number;
  memoryBytes: number;
  memoryAvailableBytes: number;
  engineCpuLimit?: number;
  engineMemoryLimitBytes?: number;
  measuredAgoMs: number;
}

export interface ParsedOffering {
  os: string;
  arch: string;
  method: string;
  max: number | null;
  measuredAgoMs: number;
  evidence: Record<string, string>;
}

/** The most offerings one host may report. */
export const MAX_OFFERINGS = 8;

/** `running`: a container with that runner's label exists. `absent`: none (yet, or any more). */
export interface InventoryEntry {
  runnerId: string;
  container: "running" | "absent";
}

export interface EngineReport {
  measuredAgoMs: number;
  facts: Facts["engine"];
  errors: Facts["errors"];
  /**
   * What the Mac's owner has the engine give each runner, and whether runners are
   * hardened. Shown, never decided on. Left out by a worker before 0.5.1, and by one
   * that cannot read its own setting; a server before 0.5.1 ignores it.
   * Its `cpuHints` is optional and additive: sent only with a CPU limit, by a worker that has CPU
   * hints; a server from before them picks the other four fields by name and drops it.
   */
  perRunner?: RunnerLimits;
  /**
   * What every kind of runner on the host reserves together, beside what the machine has (shared/resources.ts
   * `Reserved`). Shown, never decided on. Optional and additive: left out by a worker before it, and a server
   * before it picks the fields it knows by name and drops this one.
   */
  reserved?: Reserved;
}

const reserved = (input: unknown): { reserved?: Reserved } => {
  const parsed = parseReserved(input);
  return parsed ? { reserved: parsed } : {};
};

/** The optional part of an engine report, as a spread: absent unless it is a valid description. */
const perRunner = (input: unknown): { perRunner?: RunnerLimits } => {
  const limits = parseRunnerLimits(input);
  return limits ? { perRunner: limits } : {};
};

export interface PollRequest {
  workerVersion: string;
  /** New for every worker process: the server reconciles with each one before it starts anything. */
  sessionId?: string;
  /** The host owner's local maximum. */
  maxRunners?: number;
  /** Whether listing the runner containers succeeded: for every launch method of the worker, and whole. */
  inventoryOk?: boolean;
  /**
   * The launch methods that could not answer now (issue #59): what they have was not listed and what they offer
   * was not measured. Everything else in this report is whole for the other methods. Absent: none, or a worker
   * that has one method — `inventoryOk` then speaks for the host, as it always did.
   */
  unable?: string[];
  /** Measured with the container engine, not remembered. */
  runners?: InventoryEntry[];
  engine?: EngineReport;
  /** Sent by a 002 worker only. */
  active?: InventoryEntry;
  /** The complete set the host offers now. Absent: a worker older than 0.6.0, which has exactly Linux ARM64 in a container. */
  offerings?: OfferingReport[];
  resources?: ResourceReport;
  /** How this worker is installed (009). Absent: a worker older than 0.8.0, which cannot replace itself. */
  install?: InstallReport;
  /** What the machine measured of itself since the last poll the server took (012). Absent: a worker older than 0.9.0, shown as not reporting. */
  activity?: ActivityReport;
}

/** What a worker says about how it is installed, at each contact (009 contracts/worker-api.md). Stored by the server since increment B. */
export interface InstallReport {
  /** The program is in the managed layout, or was put somewhere by hand. */
  layout: "managed" | "manual";
  service: "managed" | "manual" | "none";
  /** Which release asset this machine takes, as measured. */
  asset?: string;
  /** Whether this worker can replace itself (`update`). */
  selfUpdate: boolean;
  /** Present when it cannot. */
  reason?: "layout_not_managed" | "service_not_managed" | "program_not_writable";
  /** The version of the `update` instruction this worker acts on when a poll is answered with it (009 increment B). Absent: it acts on none, and is sent none. */
  remoteUpdate?: number;
  /** The account the worker runs as, where its install records one (a managed Linux host). Said so that a line shown for this host names it rather than assumes it. */
  account?: string;
  /** The directory the program is installed in, for a managed install. */
  root?: string;
  /** The version floor for updates this worker's release sets (`UPDATE_FLOOR`): it refuses to be moved below it. Absent: it sets none, or is from before it said so. */
  updateFloor?: string;
}

/** An account name and a directory as they may be put into a line an operator copies: nothing a shell would read as more than a word. */
const ACCOUNT_NAME = /^[a-z_][a-z0-9_-]{0,31}$/;
const INSTALL_ROOT = /^\/[A-Za-z0-9._\/ -]{1,200}$/;

const INSTALL_REASONS = ["layout_not_managed", "service_not_managed", "program_not_writable"] as const;

/** Null for anything that is not a whole report: an older worker, or one that says something else. */
export function parseInstallReport(input: unknown): InstallReport | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  if (value.layout !== "managed" && value.layout !== "manual") return null;
  if (value.service !== "managed" && value.service !== "manual" && value.service !== "none") return null;
  if (typeof value.selfUpdate !== "boolean") return null;
  const reason = INSTALL_REASONS.find((known) => known === value.reason);
  const asset = typeof value.asset === "string" && /^[A-Za-z0-9._-]{1,80}$/.test(value.asset) ? value.asset : undefined;
  const remoteUpdate = Number.isInteger(value.remoteUpdate) && (value.remoteUpdate as number) >= 1 && (value.remoteUpdate as number) <= 99 ? (value.remoteUpdate as number) : undefined;
  const account = typeof value.account === "string" && ACCOUNT_NAME.test(value.account) ? value.account : undefined;
  const root = typeof value.root === "string" && INSTALL_ROOT.test(value.root) && !value.root.split("/").includes("..") ? value.root : undefined;
  const updateFloor = typeof value.updateFloor === "string" && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(value.updateFloor) ? value.updateFloor : undefined;
  return {
    layout: value.layout,
    service: value.service,
    selfUpdate: value.selfUpdate,
    ...(asset ? { asset } : {}),
    ...(reason ? { reason } : {}),
    ...(remoteUpdate ? { remoteUpdate } : {}),
    ...(account ? { account } : {}),
    ...(root ? { root } : {}),
    ...(updateFloor ? { updateFloor } : {}),
  };
}

/** `GET /worker/v1/hello`: an authenticated request with no effect (009). */
export interface HelloResponse {
  serverVersion: string;
  hostId: string;
  name: string;
  deploymentLabel: string;
  /** Per release asset, the SHA-256 the server's image was built with. Absent where the image carries none. */
  checksums?: Record<string, string>;
  /**
   * The image this server starts runners from: the one its operator named, or its release's default. Additive:
   * `check` with no `--image` on a paired host checks this one. Absent from a server before it, and the worker
   * then checks its own built-in default and says so.
   */
  runnerImage?: string;
  /**
   * What this server can do that a worker may ask of it, by name (`HELLO_SUPPORTS`). Absent: a server from before
   * it said so, which is judged by its version as before (`canDrainForUpdate`). A name this worker does not know is ignored.
   */
  supports?: string[];
  /**
   * The lowest worker version this server's release lets a host be moved to (`UPDATE_FLOOR`): MAJOR.MINOR.PATCH.
   * Absent where the release sets none, and from a server before it said so.
   */
  updateFloor?: string;
}

/** The server takes `POST /worker/v1/updates`: it drains a host for an update the host's own `update --drain` asks for. */
export const SUPPORTS_UPDATE_DRAIN = "update_drain";
/** Everything this server says it supports in `hello`. */
export const HELLO_SUPPORTS: readonly string[] = [SUPPORTS_UPDATE_DRAIN];
/**
 * Whether the server that answered `hello` drains a host for an update: `yes` and `no` are what it says itself;
 * a server that says nothing of what it supports is from before it did, and is `no` when its version is from
 * before the route existed, and otherwise `unsaid` — the one release that has the route and does not say so, which
 * is asked as it always was.
 */
export function canDrainForUpdate(hello: Pick<HelloResponse, "supports" | "serverVersion">): "yes" | "no" | "unsaid" {
  if (Array.isArray(hello.supports)) return hello.supports.includes(SUPPORTS_UPDATE_DRAIN) ? "yes" : "no";
  const compared = typeof hello.serverVersion === "string" ? compareVersions(hello.serverVersion, MIN_DRAINING_SERVER) : null;
  return compared === -1 ? "no" : "unsaid";
}

/** `POST /worker/v1/leave`: a host asking to be drained, then unpaired, for its own removal (009). */
export type LeaveRequest = { action: "drain" } | { action: "unpair"; force?: boolean };
export interface LeaveDrainResponse {
  runners: number;
  busy: Array<{ runnerName: string; jobUrl: string | null }>;
}
export interface LeaveUnpairResponse {
  unpaired: true;
}

export function parseLeaveRequest(body: Record<string, unknown>): LeaveRequest | null {
  if (body.action === "drain") return { action: "drain" };
  if (body.action === "unpair" && (body.force === undefined || typeof body.force === "boolean")) return { action: "unpair", force: body.force === true };
  return null;
}

export const MAX_INVENTORY = 32;

export interface ParsedPoll {
  workerVersion: string | null;
  sessionId: string | null;
  /** null when not reported, or reported as something else than 1-8. */
  maxRunners: number | null;
  maxRunnersInvalid: boolean;
  inventory: Inventory;
  /** The launch methods the worker says cannot answer now, whatever the list says; none for a worker that names none. */
  unable: string[];
  engine: EngineReport | null;
  /** null when the worker sent none: an older worker. */
  offerings: ParsedOffering[] | null;
  /** Why the offerings sent cannot be taken; the poll is then refused whole. */
  offeringsInvalid: "too_many" | "malformed" | null;
  resources: ResourceReport | null;
  /** null when the worker sent none, or something that is not a report. */
  install: InstallReport | null;
  /** null when the worker sent none, or a block this server does not read. */
  activity: ParsedActivity | null;
}

const ago = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.min(value, 24 * 60 * 60 * 1000) : 0);
const OFFERING_PART = /^[a-z0-9][a-z0-9._-]{0,31}$/;

export function parseOfferingReport(input: unknown): ParsedOffering | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  const part = (entry: unknown) => (typeof entry === "string" && OFFERING_PART.test(entry.toLowerCase()) ? entry.toLowerCase() : null);
  const [os, arch, method] = [part(value.os), part(value.arch), part(value.method)];
  if (!os || !arch || !method) return null;
  if (value.max !== undefined && !(Number.isInteger(value.max) && (value.max as number) >= 0 && (value.max as number) <= 8)) return null;
  const evidence: Record<string, string> = {};
  if (typeof value.evidence === "object" && value.evidence !== null && !Array.isArray(value.evidence)) {
    for (const [key, entry] of Object.entries(value.evidence).slice(0, MAX_MEASURED_KEYS)) {
      if (typeof entry === "string") evidence[key.slice(0, 60)] = entry.slice(0, 300);
    }
  }
  // A kind with a ceiling of its own is never read as allowing more, whatever a host reports.
  const ceiling = ceilingOf(`${os}/${arch}/${method}`);
  const max = value.max === undefined ? null : ceiling === null ? (value.max as number) : Math.min(value.max as number, ceiling);
  return { os, arch, method, max, measuredAgoMs: ago(value.measuredAgoMs), evidence };
}

function parseResources(input: unknown): ResourceReport | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  const positive = (entry: unknown) => (typeof entry === "number" && Number.isFinite(entry) && entry >= 0 ? entry : null);
  const [cpus, memoryBytes, memoryAvailableBytes] = [positive(value.cpus), positive(value.memoryBytes), positive(value.memoryAvailableBytes)];
  if (cpus === null || memoryBytes === null || memoryAvailableBytes === null) return null;
  const [engineCpuLimit, engineMemoryLimitBytes] = [positive(value.engineCpuLimit), positive(value.engineMemoryLimitBytes)];
  return {
    cpus,
    memoryBytes,
    memoryAvailableBytes,
    ...(engineCpuLimit === null ? {} : { engineCpuLimit }),
    ...(engineMemoryLimitBytes === null ? {} : { engineMemoryLimitBytes }),
    measuredAgoMs: ago(value.measuredAgoMs),
  };
}

export const sessionId = (value: unknown): string | null =>
  typeof value === "string" && /^[A-Za-z0-9_-]{16,80}$/.test(value) ? value : null;

function inventoryEntry(input: unknown): InventoryEntry | null {
  const value = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  if (typeof value.runnerId !== "string" || !value.runnerId || value.runnerId.length > 80) return null;
  if (value.container !== "running" && value.container !== "absent") return null;
  return { runnerId: value.runnerId, container: value.container };
}

function engineReport(input: unknown): EngineReport | null {
  if (typeof input !== "object" || input === null) return null;
  const value = input as Record<string, unknown>;
  const { engine, errors } = parseFacts({ engine: value.facts, errors: value.errors });
  const ago = value.measuredAgoMs;
  const measuredAgoMs = typeof ago === "number" && Number.isFinite(ago) && ago > 0 ? Math.min(ago, 24 * 60 * 60 * 1000) : 0;
  return { measuredAgoMs, facts: engine, errors, ...perRunner(value.perRunner), ...reserved(value.reserved) };
}

/** What a host listed of its runners. `unable` is stored only when a method could not be listed. */
export interface Inventory {
  ok: boolean;
  runners: InventoryEntry[];
  unable?: string[];
}

const METHOD_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** The methods a worker says cannot answer; anything malformed is read as none, which is the careful reading. */
export function parseUnable(input: unknown): string[] {
  if (!Array.isArray(input) || input.length > MAX_OFFERINGS) return [];
  return input.every((entry) => typeof entry === "string" && METHOD_NAME.test(entry)) ? [...new Set(input as string[])] : [];
}

/**
 * Whether a list says anything about the runners of one launch method: it does when it is whole, and when it is
 * whole but for methods that could not answer and this is not one of them. An absence from a list that does not
 * cover a runner's method is not an absence.
 */
export const listCovers = (inventory: { ok: boolean; unable?: readonly string[] } | null | undefined, method: string): boolean =>
  inventory?.ok === true || ((inventory?.unable?.length ?? 0) > 0 && !inventory!.unable!.includes(method.toLowerCase()));

/** Whether a list can be worked with at all: whole, or whole for the methods that answered. */
export const listUsable = (inventory: { ok: boolean; unable?: readonly string[] } | null | undefined): boolean =>
  inventory?.ok === true || (inventory?.unable?.length ?? 0) > 0;

export function parsePollRequest(body: Record<string, unknown>): ParsedPoll {
  const maxRunners = isSlotCount(body.maxRunners) ? body.maxRunners : null;
  let inventory: ParsedPoll["inventory"];
  if (Array.isArray(body.runners)) {
    const runners = body.runners.slice(0, MAX_INVENTORY).map(inventoryEntry);
    // A list that was cut short or garbled confirms nothing.
    const whole = body.runners.length <= MAX_INVENTORY && runners.every((entry) => entry !== null);
    const unable = whole && body.inventoryOk !== true ? parseUnable(body.unable) : [];
    inventory = { ok: body.inventoryOk === true && whole, runners: runners.filter((entry) => entry !== null), ...(unable.length ? { unable } : {}) };
  } else {
    const active = inventoryEntry(body.active);
    inventory = { ok: false, runners: active ? [active] : [] };
  }
  return {
    workerVersion: typeof body.workerVersion === "string" ? body.workerVersion.slice(0, 50) : null,
    sessionId: sessionId(body.sessionId),
    maxRunners,
    maxRunnersInvalid: body.maxRunners !== undefined && maxRunners === null,
    inventory,
    unable: parseUnable(body.unable),
    engine: engineReport(body.engine),
    ...offeringsOf(body.offerings),
    resources: parseResources(body.resources),
    install: parseInstallReport(body.install),
    activity: parseActivity(body.activity),
  };
}

function offeringsOf(input: unknown): Pick<ParsedPoll, "offerings" | "offeringsInvalid"> {
  if (input === undefined) return { offerings: null, offeringsInvalid: null };
  if (!Array.isArray(input)) return { offerings: null, offeringsInvalid: "malformed" };
  if (input.length > MAX_OFFERINGS) return { offerings: null, offeringsInvalid: "too_many" };
  const parsed = input.map(parseOfferingReport);
  // Half a set would withdraw what the host still offers.
  if (parsed.some((entry) => entry === null)) return { offerings: null, offeringsInvalid: "malformed" };
  return { offerings: parsed as ParsedOffering[], offeringsInvalid: null };
}

export interface StartRunner {
  id: string;
  name: string;
  launchId: string;
  launchExpiresAt: number;
  imageRef: string;
  labels: string[];
  /** The offering of the host this runner is for. Absent from a server older than 0.6.0: Linux ARM64 in a container. */
  offering?: string;
}

export type PollResponse =
  | { command: "none" }
  | { command: "start"; runner: StartRunner }
  | { command: "stop"; runnerId: string }
  /** The registration is withdrawn: remove the container unless a job is executing in it. */
  | { command: "retire"; runnerId: string }
  | { command: "cleanup"; runnerId: string }
  /** Say what is really on this host before anything else happens. */
  | { command: "resync" }
  /** Run every native check of `offering` for this image and post what was measured. Without `offering`: Linux ARM64 in a container. */
  | { command: "check"; imageRef: string; offering?: string }
  /** Move to the server's version: a version and a checksum, never an address (009 increment B). Sent only to a worker that said it acts on it. */
  | UpdateInstruction;

export interface ClaimRequest {
  sessionId: string;
  launchId: string;
  verification: Facts;
}

export interface ClaimResponse {
  /** The launch secret. Never logged, stored or placed on a command line. */
  jitConfig: string;
  name: string;
  imageId: string;
}

export interface VerificationFailedResponse {
  error: "verification_failed";
  reasons: Reason[];
}

export type RunnerEventReport =
  | { type: "container_started"; containerId: string }
  /** `null`: the container was gone when looked for, so how it ended is unknown. */
  | { type: "container_exited"; exitCode: number | null }
  /** The worker re-attached to a kept container after restarting. */
  | { type: "adopted"; containerId: string }
  | { type: "cleanup"; containerRemoved: boolean; detail?: string }
  | { type: "start_failed"; reason: string }
  /**
   * Sent instead of `claim`: the host is at its local maximum, or, with `detail`, its
   * per-runner limits do not allow another runner. A server before 0.5.1 ignores `detail`.
   */
  | { type: "declined"; reason: "local_limit"; detail?: string }
  | { type: "retire_declined"; reason: "job_running" | "cannot_tell" };

/** The body of an events call, or of one journal entry; null when it is not one. */
export function parseRunnerEvent(input: unknown): RunnerEventReport | null {
  const body = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const text = (value: unknown, max: number) => (typeof value === "string" && value ? value.slice(0, max) : null);
  switch (body.type) {
    case "container_started":
    case "adopted": {
      const containerId = text(body.containerId, 100);
      return containerId ? { type: body.type, containerId } : null;
    }
    case "container_exited":
      return body.exitCode === null || Number.isSafeInteger(body.exitCode)
        ? { type: "container_exited", exitCode: body.exitCode as number | null }
        : null;
    case "start_failed": {
      const reason = text(body.reason, 500);
      return reason ? { type: "start_failed", reason } : null;
    }
    case "cleanup":
      return typeof body.containerRemoved === "boolean"
        ? { type: "cleanup", containerRemoved: body.containerRemoved, detail: text(body.detail, 500) ?? undefined }
        : null;
    case "declined":
      if (body.reason !== "local_limit") return null;
      return { type: "declined", reason: "local_limit", ...(text(body.detail, 400) ? { detail: text(body.detail, 400)! } : {}) };
    case "retire_declined":
      return body.reason === "job_running" || body.reason === "cannot_tell" ? { type: "retire_declined", reason: body.reason } : null;
    default:
      return null;
  }
}

// ── Reconciliation and checks ────────────────────────────────────────────────

export const RECONCILE_CAUSES = ["start", "wake", "contact_restored", "engine_restored", "engine_stopped", "server_requested"] as const;
export type ReconcileCause = (typeof RECONCILE_CAUSES)[number];

export const MAX_RECONCILE_ITEMS = 64;
export const MAX_JOURNAL = 200;
/** Leaves the rest of a reconciliation room within `MAX_RECONCILE_BODY_BYTES`. */
export const MAX_RECONCILE_JOURNAL_BYTES = 24 * 1024;

/** Something on the host that carries the `running-man.runner` label, as measured. */
export interface ContainerItem {
  runnerId: string;
  containerId: string;
  state: "running" | "exited";
  exitCode?: number | null;
  hostLabel: string | null;
}

export interface NetworkItem {
  runnerId: string;
  networkId: string;
}

export interface JournalEntry {
  runnerId: string;
  event: RunnerEventReport;
  /** The host's time of the fact. */
  at: number;
}

export interface ReconcileRequest {
  workerVersion: string;
  sessionId: string;
  cause: ReconcileCause;
  gapMs: number;
  maxRunners: number;
  host: Facts["host"];
  engine: { facts: Facts["engine"]; errors: Facts["errors"]; perRunner?: RunnerLimits; reserved?: Reserved };
  /** Whether listing containers and networks succeeded. */
  inventoryOk: boolean;
  /** The launch methods that could not be listed (see `PollRequest.unable`). */
  unable?: string[];
  containers: ContainerItem[];
  networks: NetworkItem[];
  /** Launches between `start` and a running container. */
  launching: string[];
  journal: JournalEntry[];
}

export interface ReconcileResponse {
  reconciliationId: string;
  state: "in_progress" | "waiting_for_github" | "waiting_for_engine";
  decisions: Array<{ runnerId: string; action: "keep" | "remove" | "leave"; reason: string }>;
  cancelled: string[];
  journalAccepted: number;
}

export interface ReconcileResult {
  removed: Array<{ runnerId: string; removed: boolean; detail?: string }>;
  inventoryOk: boolean;
  unable?: string[];
  containers: ContainerItem[];
  networks: NetworkItem[];
}

export interface ChecksRequest {
  imageRef: string;
  verification: Facts;
  trigger: "requested" | "image_changed";
  /** Which offering was measured. Absent from a worker older than 0.6.0: Linux ARM64 in a container. */
  offering?: string;
  /**
   * Whether runners on this host can reach each other, when it was measured: only once the
   * image has been verified. Left out otherwise, and by workers that do not measure it.
   */
  isolation?: Isolation;
}

const record = (input: unknown) => (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
const id = (value: unknown) => (typeof value === "string" && value !== "" && value.length <= 100 ? value : null);

function items<T>(input: unknown, parse: (entry: Record<string, unknown>) => T | null): T[] | null {
  if (!Array.isArray(input) || input.length > MAX_RECONCILE_ITEMS) return null;
  const parsed = input.map((entry) => parse(record(entry)));
  return parsed.some((entry) => entry === null) ? null : (parsed as T[]);
}

function containerItem(entry: Record<string, unknown>): ContainerItem | null {
  const [runnerId, containerId] = [id(entry.runnerId), id(entry.containerId)];
  if (!runnerId || !containerId || (entry.state !== "running" && entry.state !== "exited")) return null;
  return {
    runnerId,
    containerId,
    state: entry.state,
    ...(Number.isSafeInteger(entry.exitCode) ? { exitCode: entry.exitCode as number } : {}),
    hostLabel: id(entry.hostLabel),
  };
}

function networkItem(entry: Record<string, unknown>): NetworkItem | null {
  const [runnerId, networkId] = [id(entry.runnerId), id(entry.networkId)];
  return runnerId && networkId ? { runnerId, networkId } : null;
}

/** Null when anything about it is wrong: half an inventory must not be acted on. */
export function parseReconcileRequest(body: Record<string, unknown>): ReconcileRequest | null {
  const session = sessionId(body.sessionId);
  const cause = RECONCILE_CAUSES.find((candidate) => candidate === body.cause);
  const containers = items(body.containers, containerItem);
  const networks = items(body.networks, networkItem);
  const { launching, journal } = body;
  if (!session || !cause || !containers || !networks || typeof body.workerVersion !== "string") return null;
  if (!Array.isArray(launching) || launching.length > MAX_RECONCILE_ITEMS || !launching.every((entry) => id(entry))) return null;
  if (!Array.isArray(journal) || journal.length > MAX_JOURNAL) return null;
  const engine = record(body.engine);
  const facts = parseFacts({ host: body.host, engine: engine.facts, errors: engine.errors });
  const gap = body.gapMs;
  return {
    workerVersion: body.workerVersion.slice(0, 50),
    sessionId: session,
    cause,
    gapMs: typeof gap === "number" && Number.isFinite(gap) && gap > 0 ? Math.round(gap) : 0,
    maxRunners: isSlotCount(body.maxRunners) ? body.maxRunners : 1,
    host: facts.host,
    engine: { facts: facts.engine, errors: facts.errors, ...perRunner(engine.perRunner), ...reserved(engine.reserved) },
    inventoryOk: body.inventoryOk === true,
    ...(body.inventoryOk !== true && parseUnable(body.unable).length ? { unable: parseUnable(body.unable) } : {}),
    containers,
    networks,
    launching: launching as string[],
    journal: journal.flatMap((entry) => {
      const { runnerId, event, at } = record(entry);
      const report = parseRunnerEvent(event);
      return id(runnerId) && report ? [{ runnerId: runnerId as string, event: report, at: Number.isFinite(at) ? (at as number) : 0 }] : [];
    }),
  };
}

export function parseReconcileResult(body: Record<string, unknown>): ReconcileResult | null {
  const containers = items(body.containers, containerItem);
  const networks = items(body.networks, networkItem);
  const removed = items(body.removed, (entry) => {
    const runnerId = id(entry.runnerId);
    if (!runnerId || typeof entry.removed !== "boolean") return null;
    return { runnerId, removed: entry.removed, ...(typeof entry.detail === "string" ? { detail: entry.detail.slice(0, 300) } : {}) };
  });
  const unable = body.inventoryOk !== true ? parseUnable(body.unable) : [];
  return containers && networks && removed ? { removed, inventoryOk: body.inventoryOk === true, ...(unable.length ? { unable } : {}), containers, networks } : null;
}
