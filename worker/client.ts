/** HTTPS client for /worker/v1. Outbound only; refuses plaintext except flagged loopback. */
import { VERSION } from "../shared/version";
import type { HostUpdateStatus, UpdateEvent } from "../shared/update";
import {
  isSecureServerUrl,
  WORKER_VERSION_HEADER,
  type ChecksRequest,
  type ReconcileRequest,
  type ReconcileResponse,
  type ReconcileResult,
  type ClaimRequest,
  type ClaimResponse,
  type HelloResponse,
  type LeaveDrainResponse,
  type LeaveUnpairResponse,
  type PairRequest,
  type PairResponse,
  type PollRequest,
  type PollResponse,
  type RunnerEventReport,
} from "../shared/protocol";

export class WorkerApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: Record<string, any>
  ) {
    super(typeof body.message === "string" ? body.message : `The server answered ${status} ${body.error ?? ""}`.trim());
  }
}

export type FetchLike = (url: string, init: RequestInit & { tls?: { ca: string } }) => Promise<Response>;

export interface ClientOptions {
  url: string;
  token?: string;
  /** PEM of a private certificate authority. */
  ca?: string;
  allowInsecureLoopback?: boolean;
  fetch?: FetchLike;
}

/** Longer than the server holds a poll. */
const REQUEST_TIMEOUT_MS = 45_000;

export function createWorkerClient(options: ClientOptions) {
  if (!isSecureServerUrl(options.url, options.allowInsecureLoopback ?? false)) {
    throw new Error(
      `Refusing to use ${options.url}: the server URL must be https:// (loopback http:// needs --allow-insecure-loopback).`
    );
  }
  const base = `${options.url.replace(/\/+$/, "")}/worker/v1`;
  const fetchImpl: FetchLike = options.fetch ?? fetch;

  const post = <T>(path: string, body: unknown, signal?: AbortSignal) => send<T>("POST", path, body, signal);

  async function send<T>(method: "POST" | "GET", path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const response = await fetchImpl(base + path, {
      method,
      headers: {
        ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
        [WORKER_VERSION_HEADER]: VERSION,
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      },
      ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
      // Never follow a redirect with the host token.
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...(options.ca ? { tls: { ca: options.ca } } : {}),
    });
    if (response.status === 204) return undefined as T;
    const value: unknown = await response.json().catch(() => null);
    const isObject = typeof value === "object" && value !== null && !Array.isArray(value);
    if (!response.ok) throw new WorkerApiError(response.status, isObject ? value : {});
    // Typically a sign-in page: the proxy does not let the worker through.
    if (!isObject) throw new Error("Something other than Running Man answered. Check that the proxy exempts /worker/v1/ from sign-in.");
    return value as T;
  }

  return {
    pair: (request: PairRequest) => post<PairResponse>("/pair", request),
    /** An authenticated request with no effect: is this pairing still accepted, and which version is the server's (009). */
    hello: (signal?: AbortSignal) => send<HelloResponse>("GET", "/hello", undefined, signal),
    /** This host asking to be drained, for its own removal: how many runners it still holds. */
    leaveDrain: () => post<LeaveDrainResponse>("/leave", { action: "drain" }),
    /** This host asking to be unpaired. The credential is revoked by the answer. */
    leaveUnpair: (force: boolean) => post<LeaveUnpairResponse>("/leave", { action: "unpair", force }),
    poll: (request: PollRequest, signal?: AbortSignal) => post<PollResponse>("/poll", request, signal),
    reconcile: (request: ReconcileRequest, signal?: AbortSignal) => post<ReconcileResponse>("/reconcile", request, signal),
    reconcileResult: (id: string, result: ReconcileResult, signal?: AbortSignal) =>
      post<void>(`/reconcile/${encodeURIComponent(id)}/result`, result, signal),
    checks: (request: ChecksRequest) => post<void>("/checks", request),
    claim: (runnerId: string, request: ClaimRequest) =>
      post<ClaimResponse>(`/runners/${encodeURIComponent(runnerId)}/claim`, request),
    /** What this worker says about an update of itself (009 increment B). */
    updateEvent: (updateId: string, event: UpdateEvent) => post<{ ok: true }>(`/updates/${encodeURIComponent(updateId)}/events`, event),
    /** `update --drain`: this host asks the server to drain it, update it and resume it — the operation the dashboard starts (issue #119). */
    requestUpdate: (version: string, sha256: string) => post<HostUpdateStatus>("/updates", { version, sha256 }),
    updateStatus: (updateId: string) => send<HostUpdateStatus>("GET", `/updates/${encodeURIComponent(updateId)}`, undefined),
    report: (runnerId: string, report: RunnerEventReport) =>
      post<void>(`/runners/${encodeURIComponent(runnerId)}/events`, report),
  };
}

export type WorkerClient = ReturnType<typeof createWorkerClient>;
