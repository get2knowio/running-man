/** Bearer host token -> host. Operator identity headers are never read here. */
import type { MiddlewareHandler } from "hono";
import { securityEvent, type Core } from "../core/context";
import { findHostByToken, getHost, isInContact, isRevokedToken, touchHost, type Host } from "../db/hosts";
import { noteContactLost } from "../core/reconcile";

export type WorkerEnv = { Variables: { host: Host } };

/** The endpoint is reachable without sign-in, so bound what a flood can write. */
const BAD_TOKEN_RECORDS_PER_MINUTE = 30;

export function createWorkerAuth(core: Core): MiddlewareHandler<WorkerEnv> {
  let windowStart = 0;
  let recorded = 0;

  return async (c, next) => {
    const match = /^Bearer ([A-Za-z0-9_-]+)$/.exec(c.req.header("Authorization") ?? "");
    const host = match ? findHostByToken(core.db, match[1]!) : null;
    if (!host) {
      const now = core.clock.now();
      if (now - windowStart >= 60_000) {
        windowStart = now;
        recorded = 0;
      }
      if (recorded++ < BAD_TOKEN_RECORDS_PER_MINUTE) {
        // Told apart in the records only: the answer is the same.
        const revoked = match ? isRevokedToken(core.db, match[1]!) : null;
        securityEvent(core, revoked ? "worker_revoked_token" : "worker_bad_token", { hostId: revoked?.id });
        const claim = /\/runners\/([^/]+)\/claim$/.exec(c.req.path);
        if (claim) securityEvent(core, "claim_unpaired", { runnerId: claim[1]!.slice(0, 80) });
      }
      return c.json({ error: "unauthorized" }, 401);
    }

    const now = core.clock.now();
    const reconnected = !isInContact(host, now);
    // Back after being out of contact: what it has is not known until it says.
    if (reconnected) noteContactLost(core, host);
    touchHost(core.db, host.id, now);
    if (reconnected) core.bus.publish();
    // Read again: the loss of contact just noted is what a reconciliation answers.
    c.set("host", getHost(core.db, host.id)!);
    return next();
  };
}
