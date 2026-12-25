/**
 * Types and codecs shared by the server and the Mac worker
 * (specs/002-first-arm64-job/contracts/worker-api.md). No I/O.
 */
import type { Facts, Reason } from "./verification";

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

export interface PollRequest {
  workerVersion: string;
  active?: { runnerId: string; container: "running" | "absent" };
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
  | { type: "start_failed"; reason: string };
