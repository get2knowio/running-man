/** Bearer host token -> host. Operator identity headers are never read here. */
import type { MiddlewareHandler } from "hono";
import { securityEvent, type Core } from "../core/context";
import { findHostByToken, isInContact, touchHost, type Host } from "../db/hosts";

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
        securityEvent(core, "worker_bad_token");
        const claim = /\/runners\/([^/]+)\/claim$/.exec(c.req.path);
        if (claim) securityEvent(core, "claim_unpaired", { runnerId: claim[1]!.slice(0, 80) });
      }
      return c.json({ error: "unauthorized" }, 401);
    }

    const now = core.clock.now();
    const reconnected = !isInContact(host, now);
    touchHost(core.db, host.id, now);
    if (reconnected) core.bus.publish();
    c.set("host", host);
    return next();
  };
}
