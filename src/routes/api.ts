/** The operator API (contracts/operator-api.md). */
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { encodePairingToken } from "../../shared/protocol";
import type { PairingOffer } from "../../shared/snapshot";
import { AppError, githubUnavailable, type Core } from "../core/context";
import { buildRunnerRecord, buildSnapshot } from "../core/snapshot";
import { retryCleanup, stopRunner } from "../core/start";
import { setDesired } from "../core/capacity";
import { buildEvidence, buildPoolEvidence } from "../core/evidence";
import { getPairedHost, isInContact, revokeHost } from "../db/hosts";
import { createPairingCode } from "../db/pairing";
import { getRunner } from "../db/runners";
import { assertPoolDrained, setRepo, updateRunnerSettings } from "../db/settings";
import { MISSING_REPOSITORY } from "../github/client";
import type { OperatorAuth, OperatorEnv } from "../middleware/auth";
import { errorHandler } from "./errors";

const DEFAULT_PING_MS = 25_000;

async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (!text) return {};
  try {
    const value = JSON.parse(text);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value;
  } catch {
    // Reported below.
  }
  throw new AppError(400, "invalid_request", "The request body must be a JSON object.");
}

export function createApiRouter(core: Core, auth: OperatorAuth, options: { pingMs?: number } = {}): Hono<OperatorEnv> {
  const pingMs = options.pingMs ?? DEFAULT_PING_MS;
  const api = new Hono<OperatorEnv>();
  api.onError(errorHandler(core));
  api.use("*", auth.middleware);
  // A cross-site form cannot send this content type, so it cannot change state.
  api.use("*", async (c, next) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
      const type = c.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase();
      if (type !== "application/json") {
        return c.json({ error: "invalid_request", message: "Content-Type must be application/json." }, 400);
      }
    }
    return next();
  });

  const snapshot = (operator: string) => buildSnapshot(core, operator);

  function requireConnection() {
    if (!core.credentials.status().installed) {
      throw new AppError(409, "github_not_connected", "Connect and install the GitHub App first.");
    }
  }

  api.get("/state", async (c) => {
    await core.access.refreshIfStale();
    return c.json(snapshot(c.get("session").userId));
  });

  api.get("/events", (c) => {
    const operator = c.get("session").userId;
    return streamSSE(c, async (stream) => {
      let changed = true;
      let closed = false;
      let wake = () => {};
      const unsubscribe = core.bus.subscribe(() => {
        changed = true;
        wake();
      });
      stream.onAbort(() => {
        closed = true;
        unsubscribe();
        wake();
      });

      // One writer: changes that arrive during a write are folded into the next snapshot.
      while (!closed) {
        if (changed) {
          changed = false;
          await stream.writeSSE({ event: "snapshot", data: JSON.stringify(snapshot(operator)) });
          continue;
        }
        // Access can be lost while a dashboard stays open.
        void core.access.refreshIfStale();
        let timer: ReturnType<typeof setTimeout> | undefined;
        await new Promise<void>((resolve) => {
          wake = resolve;
          timer = setTimeout(resolve, pingMs);
        });
        clearTimeout(timer);
        if (!changed && !closed) await stream.writeSSE({ event: "ping", data: "" });
      }
    });
  });

  api.get("/github/repos", async (c) => {
    requireConnection();
    try {
      return c.json(await core.github.listPrivateRepos());
    } catch (error) {
      throw githubUnavailable(core, error);
    }
  });

  api.put("/github/repo", async (c) => {
    const { repoId } = await jsonBody(c.req.raw);
    if (!Number.isSafeInteger(repoId)) throw new AppError(400, "invalid_request", "repoId must be a number.");
    requireConnection();
    assertPoolDrained(core.db);

    let repo;
    let access;
    try {
      repo = await core.github.getRepo(repoId as number);
      access = repo?.private ? await core.github.checkRunnerAccess(repo.fullName) : null;
    } catch (error) {
      throw githubUnavailable(core, error);
    }
    if (!repo) {
      throw new AppError(422, "runner_access_missing", "The GitHub connection cannot access that repository.", {
        missing: [MISSING_REPOSITORY],
      });
    }
    if (!repo.private || !access) {
      throw new AppError(422, "repo_not_private", "Only a private repository can be connected.");
    }
    if (!access.ok) {
      throw new AppError(422, "runner_access_missing", `The GitHub connection is missing: ${access.missing.join(", ")}.`, {
        missing: access.missing,
      });
    }
    const operator = c.get("session").userId;
    setRepo(core.db, repo, operator, core.clock.now());
    core.access.record(repo.id, access);
    core.log.info("repository_selected", { repoId: repo.id });
    core.bus.publish();
    return c.json(snapshot(operator));
  });

  api.put("/settings", async (c) => {
    const body = await jsonBody(c.req.raw);
    updateRunnerSettings(core.db, { deploymentLabel: body.deploymentLabel, runnerImage: body.runnerImage });
    core.bus.publish();
    return c.json(snapshot(c.get("session").userId));
  });

  api.post("/pairing", (c) => {
    if (getPairedHost(core.db)) {
      throw new AppError(409, "host_already_paired", "A Mac is already paired. Remove that pairing first; this release supports one.");
    }
    const { code, expiresAt } = createPairingCode(core.db, c.get("session").userId, core.clock.now());
    const token = encodePairingToken({ url: core.config.workerUrl, code });
    const flag = core.config.workerUrl.startsWith("http://") ? " --allow-insecure-loopback" : "";
    core.log.info("pairing_started");
    const offer: PairingOffer = { command: `running-man-worker pair '${token}'${flag}`, token, expiresAt };
    c.header("Cache-Control", "no-store");
    return c.json(offer, 201);
  });

  api.delete("/host", (c) => {
    const host = getPairedHost(core.db);
    if (host) {
      // A Mac that is not heard from can never confirm its containers gone.
      assertPoolDrained(core.db, { ignoreUnconfirmed: !isInContact(host, core.clock.now()) });
      revokeHost(core.db, host.id, core.clock.now());
      core.log.info("host_unpaired", { hostId: host.id });
      core.bus.publish();
    }
    return c.json(snapshot(c.get("session").userId));
  });

  api.put("/capacity", async (c) => {
    const operator = c.get("session").userId;
    const changed = setDesired(core, operator, await jsonBody(c.req.raw));
    await core.access.refreshIfStale();
    // Taken before the control step runs: the response never holds a new runner.
    const body = snapshot(operator);
    if (changed) core.kick();
    return c.json(body);
  });

  api.get("/capacity/evidence", (c) => {
    const host = getPairedHost(core.db);
    if (!host) throw new AppError(409, "host_not_paired", "Pair a Mac first.");
    const since = Number(c.req.query("since") ?? 0);
    if (!Number.isSafeInteger(since) || since < 0) throw new AppError(400, "invalid_request", "since must be a time in milliseconds.");
    c.header("Content-Disposition", 'attachment; filename="pool-evidence.json"');
    return c.json(buildPoolEvidence(core, host, since));
  });

  const record = (id: string) => {
    const found = buildRunnerRecord(core, id);
    if (!found) throw new AppError(404, "unknown_runner", "No such runner.");
    return found;
  };

  api.get("/runners/:id", (c) => c.json(record(c.req.param("id"))));

  api.post("/runners/:id/stop", async (c) => {
    const body = await jsonBody(c.req.raw);
    await stopRunner(core, c.req.param("id"), body.confirmBusy === true, c.get("session").userId);
    return c.body(null, 202);
  });

  api.post("/runners/:id/cleanup", async (c) => {
    await retryCleanup(core, c.req.param("id"));
    return c.body(null, 202);
  });

  api.get("/runners/:id/evidence", (c) => {
    const id = c.req.param("id");
    if (!getRunner(core.db, id)) throw new AppError(404, "unknown_runner", "No such runner.");
    c.header("Content-Disposition", `attachment; filename="evidence-${id.replace(/[^A-Za-z0-9_-]/g, "")}.json"`);
    return c.json(buildEvidence(core, id, c.req.query("includeRepo") === "1"));
  });

  return api;
}
