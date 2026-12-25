/**
 * Types and codecs shared by the server and the Mac worker
 * (specs/002-first-arm64-job/contracts/worker-api.md). No I/O.
 */
import { isSlotCount } from "./capacity";
import { parseFacts, type Facts, type Reason } from "./verification";

export const PAIRING_TOKEN_PREFIX = "rmpair1.";
export const WORKER_VERSION_HEADER = "X-Running-Man-Worker";
export const MAX_WORKER_BODY_BYTES = 16 * 1024;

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
  | "github_unavailable";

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
}

export interface PollRequest {
  workerVersion: string;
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
  /** null when not reported, or reported as something else than 1-8. */
  maxRunners: number | null;
  maxRunnersInvalid: boolean;
  inventory: { ok: boolean; runners: InventoryEntry[] };
  engine: EngineReport | null;
}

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
  return { measuredAgoMs, facts: engine, errors };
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
  | { command: "cleanup"; runnerId: string };

export interface ClaimRequest {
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
  | { type: "container_exited"; exitCode: number }
  | { type: "cleanup"; containerRemoved: boolean; detail?: string }
  | { type: "start_failed"; reason: string }
  /** Sent instead of `claim`: the Mac is at its local maximum. */
  | { type: "declined"; reason: "local_limit" }
  | { type: "retire_declined"; reason: "job_running" | "cannot_tell" };
