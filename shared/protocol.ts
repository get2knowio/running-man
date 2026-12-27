/**
 * Types and codecs shared by the server and the Mac worker
 * (specs/002-first-arm64-job/contracts/worker-api.md). No I/O.
 */
import { isSlotCount } from "./capacity";
import type { Isolation } from "./isolation";
import { parseRunnerLimits, type RunnerLimits } from "./resources";
import { parseFacts, type Facts, type Reason } from "./verification";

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
}

export interface PairRequest {
  code: string;
  host: HostDescription;
}

export interface PairResponse {
  hostId: string;
  token: string;
  deploymentLabel: string;
}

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
   */
  perRunner?: RunnerLimits;
}

/** The optional part of an engine report, as a spread: absent unless it is a valid description. */
const perRunner = (input: unknown): { perRunner?: RunnerLimits } => {
  const limits = parseRunnerLimits(input);
  return limits ? { perRunner: limits } : {};
};

export interface PollRequest {
  workerVersion: string;
  /** New for every worker process: the server reconciles with each one before it starts anything. */
  sessionId?: string;
  /** The Mac owner's local maximum. */
  maxRunners?: number;
  /** Whether listing the runner containers succeeded. */
  inventoryOk?: boolean;
  /** Measured with the container engine, not remembered. */
  runners?: InventoryEntry[];
  engine?: EngineReport;
  /** Sent by a 002 worker only. */
  active?: InventoryEntry;
}

export const MAX_INVENTORY = 32;

export interface ParsedPoll {
  workerVersion: string | null;
  sessionId: string | null;
  /** null when not reported, or reported as something else than 1-8. */
  maxRunners: number | null;
  maxRunnersInvalid: boolean;
  inventory: { ok: boolean; runners: InventoryEntry[] };
  engine: EngineReport | null;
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
  return { measuredAgoMs, facts: engine, errors, ...perRunner(value.perRunner) };
}

export function parsePollRequest(body: Record<string, unknown>): ParsedPoll {
  const maxRunners = isSlotCount(body.maxRunners) ? body.maxRunners : null;
  let inventory: ParsedPoll["inventory"];
  if (Array.isArray(body.runners)) {
    const runners = body.runners.slice(0, MAX_INVENTORY).map(inventoryEntry);
    // A list that was cut short or garbled confirms nothing.
    const whole = body.runners.length <= MAX_INVENTORY && runners.every((entry) => entry !== null);
    inventory = { ok: body.inventoryOk === true && whole, runners: runners.filter((entry) => entry !== null) };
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
    engine: engineReport(body.engine),
  };
}

export interface StartRunner {
  id: string;
  name: string;
  launchId: string;
  launchExpiresAt: number;
  imageRef: string;
  labels: string[];
}

export type PollResponse =
  | { command: "none" }
  | { command: "start"; runner: StartRunner }
  | { command: "stop"; runnerId: string }
  /** The registration is withdrawn: remove the container unless a job is executing in it. */
  | { command: "retire"; runnerId: string }
  | { command: "cleanup"; runnerId: string }
  /** Say what is really on this Mac before anything else happens. */
  | { command: "resync" }
  /** Run every native-ARM64 check for this image and post what was measured. */
  | { command: "check"; imageRef: string };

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
   * Sent instead of `claim`: the Mac is at its local maximum, or, with `detail`, its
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

/** Something on the Mac that carries the `running-man.runner` label, as measured. */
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
  /** The Mac's time of the fact. */
  at: number;
}

export interface ReconcileRequest {
  workerVersion: string;
  sessionId: string;
  cause: ReconcileCause;
  gapMs: number;
  maxRunners: number;
  host: Facts["host"];
  engine: { facts: Facts["engine"]; errors: Facts["errors"]; perRunner?: RunnerLimits };
  /** Whether listing containers and networks succeeded. */
  inventoryOk: boolean;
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
  containers: ContainerItem[];
  networks: NetworkItem[];
}

export interface ChecksRequest {
  imageRef: string;
  verification: Facts;
  trigger: "requested" | "image_changed";
  /**
   * Whether runners on this Mac can reach each other, when it was measured: only once the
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
    engine: { facts: facts.engine, errors: facts.errors, ...perRunner(engine.perRunner) },
    inventoryOk: body.inventoryOk === true,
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
  return containers && networks && removed ? { removed, inventoryOk: body.inventoryOk === true, containers, networks } : null;
}
