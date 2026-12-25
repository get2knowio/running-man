/** The worker API (contracts/worker-api.md). Authenticates every call itself. */
import { Hono } from "hono";
import {
  MAX_WORKER_BODY_BYTES,
  type HostDescription,
  parsePollRequest,
  type PairResponse,
  type ParsedPoll,
  type PollResponse,
  type RunnerEventReport,
} from "../../shared/protocol";
import { applyLocalMaximum, engineVerdict } from "../core/capacity";
import { claimLaunch } from "../core/claim";
import { AppError, securityEvent, type Core } from "../core/context";
import { nextCommand } from "../core/dispatch";
import { applyWorkerReport } from "../core/lifecycle";
import { createHost, getHost, getPairedHost, recordHostReport, touchHost, type Host } from "../db/hosts";
import { findPairingCode, redeemPairingCode, setPairingCodeHost } from "../db/pairing";
import { getRunner } from "../db/runners";
import { getSettings } from "../db/settings";
import { createWorkerAuth, type WorkerEnv } from "../middleware/worker-auth";
import { errorHandler } from "./errors";

export const DEFAULT_POLL_HOLD_MS = 25_000;
export const PAIR_ATTEMPTS_PER_MINUTE = 10;

const invalid = (message: string) => new AppError(400, "invalid_request", message);

async function workerBody(request: Request): Promise<Record<string, unknown>> {
  const tooLarge = () => new AppError(413, "body_too_large", "The request body is too large.");
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_WORKER_BODY_BYTES) throw tooLarge();
  // A chunked body declares no length, so count while reading.
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_WORKER_BODY_BYTES) throw tooLarge();
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value;
  } catch {
    // Reported below.
  }
  throw invalid("The request body must be a JSON object.");
}

const HOST_FIELDS = ["displayName", "hardwareIdHash", "model", "chip", "osVersion", "hwArch", "workerVersion"] as const;

function hostDescription(input: unknown): HostDescription {
  const value = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const description = {} as HostDescription;
  for (const field of HOST_FIELDS) {
    const entry = value[field];
    if (typeof entry !== "string" || !entry || entry.length > 200) throw invalid(`host.${field} is missing or invalid.`);
    description[field] = entry;
  }
  if (!/^[0-9a-f]{64}$/.test(description.hardwareIdHash)) throw invalid("host.hardwareIdHash must be a SHA-256 hex digest.");
  return description;
}

function runnerReport(body: Record<string, unknown>): RunnerEventReport {
  const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : null);
  switch (body.type) {
    case "container_started": {
      const containerId = text(body.containerId, 100);
      if (containerId) return { type: "container_started", containerId };
      break;
    }
    case "container_exited":
      if (Number.isSafeInteger(body.exitCode)) return { type: "container_exited", exitCode: body.exitCode as number };
      break;
    case "start_failed": {
      const reason = text(body.reason, 500);
      if (reason) return { type: "start_failed", reason };
      break;
    }
    case "cleanup":
      if (typeof body.containerRemoved === "boolean") {
        return { type: "cleanup", containerRemoved: body.containerRemoved, detail: text(body.detail, 500) ?? undefined };
      }
      break;
    case "declined":
      if (body.reason === "local_limit") return { type: "declined", reason: "local_limit" };
      break;
    case "retire_declined":
      if (body.reason === "job_running" || body.reason === "cannot_tell") return { type: "retire_declined", reason: body.reason };
      break;
  }
  throw invalid("Unknown or incomplete event.");
}

export function createWorkerRouter(core: Core, options: { pollHoldMs?: number } = {}): Hono<WorkerEnv> {
  const holdMs = options.pollHoldMs ?? DEFAULT_POLL_HOLD_MS;
  const router = new Hono<WorkerEnv>();
  router.onError(errorHandler(core));
  const authenticated = createWorkerAuth(core);
  let attempts: number[] = [];
  /** Ends the poll that is being held, if any. */
  let releaseHeld = () => {};

  router.post("/pair", async (c) => {
    const arrived = core.clock.now();
    attempts = attempts.filter((at) => arrived - at < 60_000);
    if (attempts.length >= PAIR_ATTEMPTS_PER_MINUTE) {
      throw new AppError(429, "rate_limited", "Too many pairing attempts. Wait a minute.");
    }
    attempts.push(arrived);

    const body = await workerBody(c.req.raw);
    if (typeof body.code !== "string" || !body.code) throw invalid("code is required.");
    const description = hostDescription(body.host);
    // Read after the body, which a client can send as slowly as it likes.
    const now = core.clock.now();

    const code = findPairingCode(core.db, body.code);
    if (!code) {
      securityEvent(core, "pair_invalid");
      throw new AppError(404, "pairing_invalid", "That pairing code is not valid.");
    }
    if (code.usedAt !== null) {
      securityEvent(core, "pair_reused");
      throw new AppError(409, "pairing_used", "That pairing code has already been used.");
    }
    const expired = () => {
      securityEvent(core, "pair_expired");
      return new AppError(410, "pairing_expired", "That pairing code has expired. Start a new pairing in the dashboard.");
    };
    if (now >= code.expiresAt) throw expired();
    if (getPairedHost(core.db)) {
      throw new AppError(409, "host_already_paired", "Another Mac is already paired. Remove it in the dashboard first.");
    }

    const paired = core.db.transaction(() => {
      if (!redeemPairingCode(core.db, code.id, now)) throw expired();
      const created = createHost(core.db, description, code.createdBy, now);
      setPairingCodeHost(core.db, code.id, created.hostId);
      touchHost(core.db, created.hostId, now);
      return created;
    })();
    core.log.info("host_paired", { hostId: paired.hostId });
    core.bus.publish();
    const response: PairResponse = { ...paired, deploymentLabel: getSettings(core.db).deploymentLabel };
    c.header("Cache-Control", "no-store");
    return c.json(response, 201);
  });

  /** Stores what the Mac said, and wakes whoever cares about what changed. */
  function storeReport(before: Host, report: ParsedPoll) {
    if (report.maxRunnersInvalid) core.log.warn("invalid_local_maximum", { hostId: before.id });
    // The limit and its effect on the target are stored together.
    const lowered = core.db.transaction(() => {
      recordHostReport(core.db, before.id, report, core.clock.now());
      return applyLocalMaximum(core, before, report.maxRunners);
    })();
    const after = getHost(core.db, before.id)!;
    const changed =
      lowered ||
      before.maxRunners !== after.maxRunners ||
      engineVerdict(before)?.pass !== engineVerdict(after)?.pass ||
      JSON.stringify(before.inventory) !== JSON.stringify(after.inventory);
    if (changed) {
      core.bus.publish();
      core.kick();
    }
  }

  router.post("/poll", authenticated, async (c) => {
    const host = c.get("host");
    const body = await workerBody(c.req.raw);
    const report = parsePollRequest(body);
    if (report.workerVersion !== null) touchHost(core.db, host.id, core.clock.now(), report.workerVersion);
    storeReport(getHost(core.db, host.id)!, report);
    const signal = c.req.raw.signal;

    let wake = () => {};
    let changed = false;
    const unsubscribe = core.bus.subscribe(() => {
      changed = true;
      wake();
    });
    const onAbort = () => wake();
    signal.addEventListener("abort", onAbort);
    // The Mac polls again only when it has given up on the previous poll, whose
    // connection may look alive here. That one must not take the next command.
    let superseded = false;
    releaseHeld();
    const release = (releaseHeld = () => {
      superseded = true;
      wake();
    });
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      wake();
    }, holdMs);
    try {
      // A command must not be consumed by a connection that has gone away.
      while (!signal.aborted && !superseded) {
        changed = false;
        // Unpairing while the request is held ends it.
        if (getPairedHost(core.db)?.id !== host.id) break;
        const command = nextCommand(core, host, report.inventory.runners);
        if (command.command !== "none") return c.json(command);
        if (expired || holdMs === 0) break;
        if (!changed) await new Promise<void>((resolve) => (wake = resolve));
      }
      return c.json({ command: "none" } satisfies PollResponse);
    } finally {
      clearTimeout(timer);
      unsubscribe();
      signal.removeEventListener("abort", onAbort);
      if (releaseHeld === release) releaseHeld = () => {};
    }
  });

  router.post("/runners/:id/claim", authenticated, async (c) => {
    const body = await workerBody(c.req.raw);
    c.header("Cache-Control", "no-store");
    return c.json(await claimLaunch(core, c.get("host"), c.req.param("id"), body));
  });

  router.post("/runners/:id/events", authenticated, async (c) => {
    const report = runnerReport(await workerBody(c.req.raw));
    const runner = getRunner(core.db, c.req.param("id"));
    if (!runner) throw new AppError(404, "unknown_runner", "No such runner.");
    if (runner.hostId !== c.get("host").id) throw new AppError(403, "wrong_host", "That runner belongs to another host.");
    await applyWorkerReport(core, runner.id, report);
    return c.body(null, 204);
  });

  return router;
}
