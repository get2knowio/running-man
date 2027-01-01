/** The worker API (contracts/worker-api.md). Authenticates every call itself. */
import { Hono } from "hono";
import {
  MAX_RECONCILE_BODY_BYTES,
  MAX_WORKER_BODY_BYTES,
  type HostDescription,
  parsePollRequest,
  parseReconcileRequest,
  parseReconcileResult,
  parseRunnerEvent,
  type PairResponse,
  type ParsedPoll,
  type PollResponse,
} from "../../shared/protocol";
import { isKnown, normalizeArch, offeringKey } from "../../shared/offerings";
import { supportsReconcile } from "../../shared/version";
import { applyLocalMaximum, engineVerdict } from "../core/capacity";
import { recordActivityReport } from "../core/activity";
import { claimLaunch } from "../core/claim";
import { leave } from "../core/leave";
import { readManifest, workerChecksums } from "../core/setup-command";
import { HELLO_SUPPORTS, listUsable, parseLeaveRequest, type HelloResponse } from "../../shared/protocol";
import { VERSION } from "../../shared/version";
import { AppError, securityEvent, type Core } from "../core/context";
import { errorMessage } from "../core/log";
import { nextCommand } from "../core/dispatch";
import { applyUpdateEvent, noteWorkerVersion, requestFromHost, serverFloor, statusForHost, updateCommand } from "../core/update";
import { getInstall, setInstall } from "../db/updates";
import { LOCAL_UPDATE_ID, parseUpdateEvent, UPDATE_ID } from "../../shared/update";
import { applyWorkerReport } from "../core/lifecycle";
import { recordCheck } from "../core/preflight";
import { beginReconciliation, completeReconciliation, wantCheckOf } from "../core/reconcile";
import { ensureCapacityRow } from "../db/capacity";
import { appendHostEvent } from "../db/host-events";
import {
  createHost,
  freeDeploymentLabel,
  freeHostName,
  getActiveHost,
  getHost,
  HostConflictError,
  markOfferingsReported,
  recordHostReport,
  requestCheck,
  setReconcileState,
  touchHost,
  type Host,
  assertExtraLabelsUsable,
  setExtraLabels,
} from "../db/hosts";
import { impliedOffering, listOfferings, replaceOfferings } from "../db/offerings";
import { listDestinations } from "../db/cloud";
import { findPairingCode, redeemPairingCode, setPairingCodeHost } from "../db/pairing";
import { getRunner, updateRunner } from "../db/runners";
import { getSettings } from "../db/settings";
import { createWorkerAuth, type WorkerEnv } from "../middleware/worker-auth";
import { errorHandler } from "./errors";

export const DEFAULT_POLL_HOLD_MS = 25_000;
export const PAIR_ATTEMPTS_PER_MINUTE = 10;

const invalid = (message: string) => new AppError(400, "invalid_request", message);

async function workerBody(request: Request, limit = MAX_WORKER_BODY_BYTES): Promise<Record<string, unknown>> {
  const tooLarge = () => new AppError(413, "body_too_large", "The request body is too large.");
  if (Number(request.headers.get("Content-Length") ?? 0) > limit) throw tooLarge();
  // A chunked body declares no length, so count while reading.
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > limit) throw tooLarge();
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
  // Measured by the worker. A worker older than 0.6.0 does not say, and ran on macOS only.
  if (value.os === "darwin" || value.os === "linux") description.os = value.os;
  else if (value.os !== undefined) throw invalid("host.os must be darwin or linux.");
  return description;
}

export function createWorkerRouter(core: Core, options: { pollHoldMs?: number } = {}): Hono<WorkerEnv> {
  const holdMs = options.pollHoldMs ?? DEFAULT_POLL_HOLD_MS;
  const router = new Hono<WorkerEnv>();
  router.onError(errorHandler(core));
  const authenticated = createWorkerAuth(core);
  let attempts: number[] = [];
  /** Ends the poll that is being held for a host, if any. Each host has its own: one host's poll never ends another's. */
  const releaseHeld = new Map<string, () => void>();
  /** Offerings already recorded as refused, so that one mistake is one security event. Lost on a restart, which records it once more. */
  const refusedOfferings = new Set<string>();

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

    let paired: { hostId: string; token: string };
    try {
      paired = core.db.transaction(() => {
        if (!redeemPairingCode(core.db, code.id, now)) throw expired();
        // Chosen by the operator when the code was issued; otherwise the machine's own name and the next free label.
        const name = code.name ?? freeHostName(core.db, description.displayName);
        const deploymentLabel = code.deploymentLabel ?? freeDeploymentLabel(core.db, getSettings(core.db).defaultDeploymentLabel);
        const created = createHost(
          core.db,
          description,
          { name, deploymentLabel, kind: "paired", os: description.os ?? null, operator: code.createdBy },
          now
        );
        if (code.extraLabels.length > 0) {
          // As they were chosen with the pairing, checked against things as they stand now. A refusal undoes the pairing.
          assertExtraLabelsUsable(core.db, created.hostId, code.extraLabels, {
            destinationLabels: listDestinations(core.db).flatMap((entry) => entry.labels),
            ownLabel: deploymentLabel,
            now,
          });
          setExtraLabels(core.db, created.hostId, code.extraLabels);
          appendHostEvent(core.db, created.hostId, "extra_labels_changed", now, { by: code.createdBy, count: code.extraLabels.length });
        }
        setPairingCodeHost(core.db, code.id, created.hostId);
        touchHost(core.db, created.hostId, now);
        // A worker that does not say what it runs on is older than 0.6.0: it has the one offering it could always verify.
        if (description.os === undefined && normalizeArch(description.hwArch) === "arm64") implied(created.hostId, now);
        return created;
      })();
    } catch (error) {
      // The transaction is undone: the code is not consumed, and no other host was touched.
      if (error instanceof HostConflictError) {
        if (error.code === "machine_already_paired") {
          securityEvent(core, "pair_refused_duplicate_machine", { hostId: error.holder?.id ?? null });
        } else if (error.code === "host_ceiling") securityEvent(core, "pair_refused_ceiling");
        throw new AppError(409, error.code, error.message);
      }
      throw error;
    }
    const host = getHost(core.db, paired.hostId)!;
    core.log.info("host_paired", { hostId: paired.hostId });
    core.bus.publish();
    const response: PairResponse = { ...paired, deploymentLabel: host.deploymentLabel, name: host.name };
    c.header("Cache-Control", "no-store");
    return c.json(response, 201);
  });

  /** The offering of a host whose worker reports none (FR-017), with a desired state that wants nothing. */
  function implied(hostId: string, now: number): void {
    if (impliedOffering(core.db, hostId, now)) appendHostEvent(core.db, hostId, "offering_reported", now, { offering: "linux/arm64/docker-container", source: "implied" });
    ensureCapacityRow(core.db, hostId, "linux/arm64/docker-container", now);
  }

  /**
   * What the host says it offers replaces what it offered. An offering of another architecture
   * than the machine's own would be emulation: it is refused, recorded, and not stored.
   */
  function storeOfferings(host: Host, report: ParsedPoll): boolean {
    const now = core.clock.now();
    if (report.offerings === null) {
      // An older worker. One that has reported a set before keeps it: silence is not a withdrawal.
      if (host.offeringsReportedAt !== null || normalizeArch(host.hwArch) !== "arm64") return false;
      const before = core.db.query("SELECT 1 FROM host_offerings WHERE host_id = ?").get(host.id);
      implied(host.id, now);
      return !before;
    }
    const own = normalizeArch(host.hwArch);
    const native = report.offerings.filter((offering) => {
      if (normalizeArch(offering.arch) === own && own !== null) return true;
      const key = `${host.id}:${offeringKey(offering)}`;
      if (!refusedOfferings.has(key)) {
        refusedOfferings.add(key);
        securityEvent(core, "offering_not_native", { hostId: host.id, detail: { offering: offeringKey(offering), machine: host.hwArch } });
      }
      return false;
    });
    const changes = core.db.transaction(() => {
      // A list that answers for no launch method says nothing of which method is silent, so with several
      // kinds on the host nothing is withdrawn on it: one that has not answered has not said it offers nothing.
      const stored = listOfferings(core.db, host.id);
      const silent = !listUsable(report.inventory) && stored.length > 1 ? stored.map((offering) => offering.method.toLowerCase()) : report.unable;
      const changed = replaceOfferings(core.db, host.id, native, now, silent);
      markOfferingsReported(core.db, host.id, now);
      // A new offering wants nothing until the operator says so (FR-020).
      for (const offering of changed.added) ensureCapacityRow(core.db, host.id, offering, now);
      for (const offering of changed.added) appendHostEvent(core.db, host.id, "offering_reported", now, { offering, known: isKnown(offering) });
      for (const offering of changed.withdrawn) appendHostEvent(core.db, host.id, "offering_withdrawn", now, { offering });
      for (const offering of changed.restored) appendHostEvent(core.db, host.id, "offering_restored", now, { offering });
      return changed;
    })();
    // What is offered anew, or again, is checked afresh before anything starts for it (FR-018).
    if ([...changes.added, ...changes.restored].some(isKnown)) {
      for (const offering of [...changes.added, ...changes.restored].filter(isKnown)) wantCheckOf(core, host.id, offering);
      requestCheck(core.db, host.id, now);
      core.sent.delete(`check:${host.id}`);
    }
    if (changes.added.length || changes.withdrawn.length || changes.restored.length) {
      core.log.info("offerings_changed", {
        hostId: host.id,
        added: changes.added.join(","),
        withdrawn: changes.withdrawn.join(","),
        restored: changes.restored.join(","),
      });
    }
    return changes.added.length + changes.withdrawn.length + changes.restored.length + changes.maxChanged.length > 0;
  }

  /** Stores what the host said, and wakes whoever cares about what changed. */
  function storeReport(before: Host, report: ParsedPoll) {
    if (report.maxRunnersInvalid) core.log.warn("invalid_local_maximum", { hostId: before.id });
    // The limit and its effect on the target are stored together.
    const lowered = core.db.transaction(() => {
      recordHostReport(core.db, before.id, report, core.clock.now());
      const offeringsChanged = storeOfferings(before, report);
      return applyLocalMaximum(core, before, report.maxRunners) || offeringsChanged;
    })();
    const after = getHost(core.db, before.id)!;
    const now = core.clock.now();
    const [wasOk, isOk] = [engineVerdict(core, before)?.pass, engineVerdict(core, after)?.pass];
    if (wasOk !== undefined && isOk !== undefined && wasOk !== isOk) {
      appendHostEvent(core.db, before.id, isOk ? "engine_restored" : "engine_unavailable", now);
    }
    for (const entry of report.inventory.runners) {
      if (entry.container !== "running" || getRunner(core.db, entry.runnerId)?.hostId !== before.id) continue;
      updateRunner(core.db, entry.runnerId, { lastConfirmedAt: now }, now);
    }
    const changed =
      lowered ||
      before.maxRunners !== after.maxRunners ||
      wasOk !== isOk ||
      JSON.stringify(before.engine?.perRunner) !== JSON.stringify(after.engine?.perRunner) ||
      JSON.stringify(before.engine?.reserved) !== JSON.stringify(after.engine?.reserved) ||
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
    if (report.offeringsInvalid === "too_many") throw invalid("A host reports at most 8 offerings.");
    if (report.offeringsInvalid) throw invalid("offerings must be a list of { os, arch, method, measuredAgoMs, evidence }.");
    const before = getHost(core.db, host.id)!;
    if (report.workerVersion !== null) {
      if (before.workerVersion !== report.workerVersion) {
        appendHostEvent(core.db, host.id, "worker_version_changed", core.clock.now(), {
          from: before.workerVersion,
          to: report.workerVersion,
        });
      }
      touchHost(core.db, host.id, core.clock.now(), report.workerVersion);
      // The target version, reported while its update is switching, is the confirmation if the event was lost.
      noteWorkerVersion(core, host.id, report.workerVersion);
    }
    // How the worker is installed, as it says now (009): what decides whether it can be told to update. One that stops saying is no longer told.
    if (JSON.stringify(getInstall(core.db, host.id)) !== JSON.stringify(report.install)) {
      setInstall(core.db, host.id, report.install, core.clock.now());
      core.bus.publish();
    }
    storeReport(getHost(core.db, host.id)!, report);
    // What the machine measured of itself: recorded, never decided on, and never a reason to wake anyone.
    // Storing it is fenced like the reconciler's own record: a record that cannot be written costs those samples (the
    // worker drops what a poll that succeeded carried) and never the command this poll was made for.
    if (report.activity) {
      try {
        recordActivityReport(core, host.id, report.activity);
      } catch (error) {
        core.log.error("activity_record_failed", { error: errorMessage(error) });
      }
    }
    // Before anything else: has this worker process said what it has?
    const current = getHost(core.db, host.id)!;
    const resync = { command: "resync" } satisfies PollResponse;
    if (supportsReconcile(current.workerVersion)) {
      // The host can list again: wholly, or for every method but ones that cannot answer. (A method that returns
      // later is reconciled with on the worker's own initiative, as an engine that returns always was.)
      const engineBack = current.reconcileState === "waiting_for_engine" && listUsable(report.inventory);
      if (
        report.sessionId !== current.reconcileSession ||
        current.reconcileState === "required" ||
        current.reconcileState === "in_progress" ||
        engineBack
      ) {
        if (current.reconcileState !== "required") setReconcileState(core.db, host.id, "required");
        return c.json(resync);
      }
    }
    const signal = c.req.raw.signal;

    let wake = () => {};
    let changed = false;
    const unsubscribe = core.bus.subscribe(() => {
      changed = true;
      wake();
    });
    const onAbort = () => wake();
    signal.addEventListener("abort", onAbort);
    // The host polls again only when it has given up on the previous poll, whose
    // connection may look alive here. That one must not take the next command.
    let superseded = false;
    releaseHeld.get(host.id)?.();
    const release = () => {
      superseded = true;
      wake();
    };
    releaseHeld.set(host.id, release);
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
        const paired = getActiveHost(core.db, host.id);
        if (!paired) break;
        // What this poll said is out of date: nothing is derived from it.
        if (supportsReconcile(paired.workerVersion) && paired.reconcileState === "required") return c.json(resync);
        const command = nextCommand(core, host, report.inventory.runners);
        if (command.command !== "none") return c.json(command);
        // After everything that removes or starts a runner: an update never takes the place of a stop.
        const update = updateCommand(core, paired, report.inventory, report.sessionId ?? null);
        if (update) return c.json(update);
        if (expired || holdMs === 0) break;
        if (!changed) await new Promise<void>((resolve) => (wake = resolve));
      }
      return c.json({ command: "none" } satisfies PollResponse);
    } finally {
      clearTimeout(timer);
      unsubscribe();
      signal.removeEventListener("abort", onAbort);
      if (releaseHeld.get(host.id) === release) releaseHeld.delete(host.id);
    }
  });

  // Who the server takes this host for, and the checksums its release was built with (009).
  router.get("/hello", authenticated, (c) => {
    const host = getHost(core.db, c.get("host").id)!;
    const checksums = workerChecksums(readManifest(core.config.releaseManifest));
    const floor = serverFloor(core);
    const hello: HelloResponse = {
      serverVersion: VERSION,
      hostId: host.id,
      name: host.name,
      deploymentLabel: host.deploymentLabel,
      ...(checksums ? { checksums } : {}),
      // What a worker may ask of this server, said before it asks: `update --drain` decides on this, not on how a missing route answers.
      supports: [...HELLO_SUPPORTS],
      ...(floor ? { updateFloor: floor } : {}),
      runnerImage: getSettings(core.db).runnerImage,
    };
    return c.json(hello);
  });

  // A host removing itself (009): drained, then unpaired, with its own credential and for itself only.
  router.post("/leave", authenticated, async (c) => {
    const request = parseLeaveRequest(await workerBody(c.req.raw));
    if (!request) throw invalid("action is `drain` or `unpair`.");
    return c.json(await leave(core, c.get("host").id, request));
  });

  router.post("/runners/:id/claim", authenticated, async (c) => {
    const body = await workerBody(c.req.raw);
    c.header("Cache-Control", "no-store");
    return c.json(await claimLaunch(core, c.get("host"), c.req.param("id"), body));
  });

  router.post("/reconcile", authenticated, async (c) => {
    const request = parseReconcileRequest(await workerBody(c.req.raw, MAX_RECONCILE_BODY_BYTES));
    if (!request) throw invalid("The reconciliation is incomplete or malformed.");
    touchHost(core.db, c.get("host").id, core.clock.now(), request.workerVersion);
    c.header("Cache-Control", "no-store");
    return c.json(await beginReconciliation(core, c.get("host"), request));
  });

  router.post("/reconcile/:id/result", authenticated, async (c) => {
    const result = parseReconcileResult(await workerBody(c.req.raw, MAX_RECONCILE_BODY_BYTES));
    if (!result) throw invalid("The result is incomplete or malformed.");
    await completeReconciliation(core, getHost(core.db, c.get("host").id)!, c.req.param("id"), result);
    return c.body(null, 204);
  });

  router.post("/checks", authenticated, async (c) => {
    recordCheck(core, getHost(core.db, c.get("host").id)!, await workerBody(c.req.raw));
    return c.body(null, 204);
  });

  // What a worker says about an update of itself (009 increment B). About its own host only.
  router.post("/updates/:id/events", authenticated, async (c) => {
    const id = c.req.param("id");
    if (!UPDATE_ID.test(id) && !LOCAL_UPDATE_ID.test(id)) throw new AppError(404, "unknown_update", "No such update of this host.");
    const event = parseUpdateEvent(await workerBody(c.req.raw));
    if (!event) throw invalid("Unknown or incomplete event.");
    applyUpdateEvent(core, getHost(core.db, c.get("host").id)!, id, event);
    return c.json({ ok: true });
  });

  // `update --drain` on the machine (issue #119): the host asks for the operation an operator starts in the dashboard,
  // for itself only (the host is the one its credential names; no field names another), for this server's version only,
  // and only with the checksum of what it has itself verified. Asked again, it is answered with the same update.
  router.post("/updates", authenticated, async (c) => {
    const host = getHost(core.db, c.get("host").id)!;
    const update = requestFromHost(core, host, await workerBody(c.req.raw));
    return c.json(statusForHost(core, host, update.id), 202);
  });

  router.get("/updates/:id", authenticated, (c) => {
    const id = c.req.param("id");
    if (!UPDATE_ID.test(id)) throw new AppError(404, "unknown_update", "No such update of this host.");
    return c.json(statusForHost(core, getHost(core.db, c.get("host").id)!, id));
  });

  router.post("/runners/:id/events", authenticated, async (c) => {
    const report = parseRunnerEvent(await workerBody(c.req.raw));
    if (!report) throw invalid("Unknown or incomplete event.");
    const runner = getRunner(core.db, c.req.param("id"));
    if (!runner) throw new AppError(404, "unknown_runner", "No such runner.");
    if (runner.hostId !== c.get("host").id) {
      // One host has no say about another's runner; that it tried is kept (FR-003).
      securityEvent(core, "report_wrong_host", { hostId: c.get("host").id, runnerId: runner.id, detail: { type: report.type } });
      throw new AppError(403, "wrong_host", "That runner belongs to another host.");
    }
    await applyWorkerReport(core, runner.id, report);
    return c.body(null, 204);
  });

  return router;
}
