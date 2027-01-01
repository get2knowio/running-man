/** The operator API (contracts/operator-api.md). */
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { encodePairingToken } from "../../shared/protocol";
import type { PairingOffer } from "../../shared/snapshot";
import { AppError, githubUnavailable, type Core } from "../core/context";
import { buildRunnerRecord, buildSnapshot } from "../core/snapshot";
import { buildActivity } from "../core/activity";
import { ACTIVITY_WINDOWS, type ActivityWindow } from "../../shared/activity";

import { retryCleanup, stopRunner } from "../core/start";
import { setDesired, setHostDraining } from "../core/capacity";
import { readManifest, setupOffer } from "../core/setup-command";
import { cancelRun, cancelUpdate, dismissUpdate, goOn, holdForUpdate, planRun, requestUpdate, startRun } from "../core/update";
import { isLaunchable, offeringState, offeringStates } from "../core/offerings";
import { buildEvidence, buildPoolEvidence, buildQualificationEvidence } from "../core/evidence";
import { retryHeartbeat, setHeartbeat } from "../core/heartbeat";
import { releaseHold } from "../core/hold";
import { wantCheckOf } from "../core/reconcile";
import { revokeHost as revoke } from "../core/revoke";
import { appendHostEvent } from "../db/host-events";
import {
  assertExtraLabelsUsable,
  assertLabelFree,
  assertNameFree,
  countActiveHosts,
  freeDeploymentLabel,
  getActiveHost,
  HOST_CEILING,
  HostConflictError,
  isInContact,
  listActiveHosts,
  renameHost,
  requestCheck,
  revokeHost,
  setDeploymentLabel,
  setExtraLabels,
  type Host,
} from "../db/hosts";
import { createPairingCode } from "../db/pairing";
import { getRunner } from "../db/runners";
import {
  assertHostDrained,
  assertPoolDrained,
  assertUnpairable,
  CapacityEnabledError,
  getSettings,
  RunnerActiveError,
  setPrimaryRepo,
  setRepo,
  updateRunnerSettings,
} from "../db/settings";
import { MISSING_REPOSITORY } from "../github/client";
import type { OperatorAuth, OperatorEnv } from "../middleware/auth";
import { stateKey } from "../../shared/cloud";
import { currentState, rederive } from "../core/cloud-switch";
import { acceptInstallation, appsView, installationsView, refreshInstallations, usableInstallations } from "../core/installations";
import { changeServed, moveToGroup, restoreGroup, serialTargets, syncPrimaryTarget, type ServeResult } from "../core/targets";
import { appendTargetEvent, getTarget, listServed, ownerOf, SERVED_CEILING, targetOfRepo, updateTarget, type TargetPatch } from "../db/targets";
import { isValidMax, isValidMin } from "../../shared/targets";
import { appendCloudEvent } from "../db/cloud-events";
import { clearReadings, getCloudSettings, listDestinations } from "../db/cloud";
import { registerCloudRoutes } from "./cloud";
import { errorHandler } from "./errors";
import { changeTargetMode, clearScaleSetHold, createScaleSet, modeView, portOf, recreateScaleSet, removeScaleSet } from "../core/scale-sets";
import { acknowledgeTakeBacks, scaleSetJobsView, scaleSetsView, scaleSetView, setAccountLimit } from "../core/scale-set-view";

const isActivityWindow = (value: string): value is ActivityWindow => (ACTIVITY_WINDOWS as readonly string[]).includes(value);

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

  /** The host a route names. One that is revoked, or that never was, is not found: no route reaches another host through it. */
  function hostOf(id: string): Host {
    const host = getActiveHost(core.db, id);
    if (!host) throw new AppError(404, "host_not_found", "No such host.");
    return host;
  }

  /** The offering a route names, of the host it names. */
  function offeringOf(host: Host, raw: string) {
    const state = offeringState(core.db, host.id, raw.toLowerCase());
    if (!state) throw new AppError(404, "offering_not_found", `${host.name} has never reported that offering.`);
    return state;
  }

  /** Releases holds of the given kinds on every offering of every host, and asks each host to check again. */
  function releaseEverywhere(kinds: string[], operator: string, recheck: boolean): void {
    for (const host of listActiveHosts(core.db)) {
      for (const state of offeringStates(core.db, host.id)) {
        if (kinds.includes(state.capacity.holdKind ?? "")) releaseHold(core, host.id, state.key, "setting_changed", operator);
      }
      if (recheck) {
        requestCheck(core.db, host.id, core.clock.now());
        core.sent.delete(`check:${host.id}`);
      }
    }
  }

  registerCloudRoutes(api, core);

  // Whether the operator is still signed in, and nothing else: a page asks it before a form is filled in further
  // (frontend/src/api/check.ts). Signed out, the middleware has answered before this is reached.
  api.get("/session", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ signedIn: true });
  });

  api.get("/state", async (c) => {
    await core.access.refreshIfStale();
    return c.json(snapshot(c.get("session").userId));
  });

  // What the fleet has been doing: read by the dashboard on its own timer, so that the pushed snapshot does not grow.
  api.get("/activity", (c) => {
    const window = c.req.query("window") ?? "1h";
    if (!isActivityWindow(window)) throw new AppError(400, "invalid_request", "window is 1h, 24h or 7d.");
    const after = c.req.query("after");
    if (after !== undefined && !/^\d{1,15}$/.test(after)) throw new AppError(400, "invalid_request", "after is a time in milliseconds.");
    c.header("Cache-Control", "no-store");
    return c.json(buildActivity(core, window, after === undefined ? null : Number(after)));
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

  // Private repositories of every installation the operator accepted that is not suspended, each with its account.
  api.get("/github/repos", async (c) => {
    requireConnection();
    await refreshInstallations(core);
    const inUse = core.credentials.installationId();
    const listed = usableInstallations(core);
    // Until GitHub has listed the installations, the one in use is the only one known to be the operator's.
    const installations = listed.length ? listed.map((entry) => ({ id: entry.id, account: entry.account })) : [{ id: inUse!, account: core.credentials.status().owner ?? "" }];
    const primary = getSettings(core.db).repo?.id;
    const repos: Array<Record<string, unknown>> = [];
    let failure: unknown = null;
    for (const installation of installations) {
      try {
        const found = await core.github.listPrivateRepos(installation.id === inUse ? undefined : installation.id);
        for (const repo of found) {
          // What is served already, and through which target (0.7.0). Public repositories are never listed: they are never served.
          const target = targetOfRepo(core.db, repo.id);
          repos.push({
            ...repo,
            installationId: installation.id,
            // The account a repository is listed under is its owner's (0.8.1).
            account: ownerOf(repo.fullName) || installation.account,
            ...(target ? { served: true, targetId: target.id, primary: primary === repo.id } : {}),
          });
        }
      } catch (error) {
        // One account that does not answer does not hide the others, unless it is the one in use.
        if (installation.id === inUse) throw githubUnavailable(core, error);
        failure = error;
      }
    }
    if (failure) core.log.warn("installation_repositories_unavailable");
    return c.json(repos);
  });

  /**
   * Connects a repository as the one the cloud switch, the heartbeat and GitHub's billing figures act on: the first
   * repository ever served, or another one chosen in its place. With several served it only says which of them it is.
   */
  async function connectRepository(body: Record<string, unknown>, operator: string): Promise<void> {
    const { repoId } = body;
    if (!Number.isSafeInteger(repoId)) throw new AppError(400, "invalid_request", "repoId must be a number.");
    requireConnection();
    // With several repositories served, this only says which of them it is: no pool is touched (0.7.0).
    const several = listServed(core.db).length > 1;
    const servedBy = several ? targetOfRepo(core.db, repoId as number) : null;
    if (several && !servedBy) {
      throw new AppError(409, "not_served", "Several repositories are served. Add this one to the served repositories first; then the cloud switch can be kept in it.");
    }
    if (!several) assertPoolDrained(core.db);
    const inUse = core.credentials.installationId()!;
    const installationId = servedBy ? servedBy.installationId : body.installationId === undefined ? inUse : body.installationId;
    if (!Number.isSafeInteger(installationId)) throw new AppError(400, "invalid_request", "installationId must be a number.");
    let moveTo: { id: number; account: string; accountType: "User" | "Organization" | null } | null = null;
    if (installationId !== inUse) {
      await refreshInstallations(core);
      const found = usableInstallations(core).find((entry) => entry.id === installationId);
      if (!found) {
        throw new AppError(422, "installation_not_accepted", "That installation is not one you have accepted, or it is suspended or gone.");
      }
      moveTo = { id: found.id, account: found.account, accountType: found.accountType };
    }
    const from = moveTo ? moveTo.id : undefined;

    let repo;
    let access;
    try {
      repo = await core.github.getRepo(repoId as number, from);
      access = repo?.private ? await core.github.checkRunnerAccess(repo.fullName, from) : null;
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
    const previous = getSettings(core.db).repo;
    const leaving = previous !== null && previous.id !== repo.id;
    if (leaving) {
      // The variable stays in the repository being left, where Running Man will no longer look at it.
      const cloud = getCloudSettings(core.db);
      if (cloud.goodAt !== null || cloud.readingAccess === "read" || cloud.readingAccess === "write") {
        const state = currentState(core);
        if (state.kind !== "own" && body.leaveVariable !== true) {
          if (state.kind === "unknown") {
            throw new AppError(409, "cloud_state_unknown", `What the switch variable holds in ${previous.fullName} cannot be read just now. Confirm to leave it as it is.`, {
              lastKnown: state.lastKnown ? stateKey(state.lastKnown) : null,
            });
          }
          throw new AppError(409, "cloud_switch_on", `New jobs in ${previous.fullName} are not going to your own runners. Switch back first, or confirm leaving the variable as it is.`, {
            state: stateKey(state),
          });
        }
        if (state.kind !== "own") {
          appendCloudEvent(core.db, {
            at: core.clock.now(),
            type: "repository_left_with_variable",
            cause: "operator",
            by: operator,
            detail: { repository: previous.fullName, state: state.kind === "unknown" ? "unknown" : stateKey(state), leftVariable: true },
          });
        }
      }
    }
    if (moveTo) core.credentials.saveInstallation(moveTo.id, moveTo.account, moveTo.accountType, operator);
    if (several) setPrimaryRepo(core.db, repo, operator, core.clock.now());
    else setRepo(core.db, repo, operator, core.clock.now());
    // The connected repository is one served repository, and its target is kept in step.
    syncPrimaryTarget(core, operator);
    // What was read was read in the repository that was left.
    if (leaving || moveTo) clearReadings(core.db);
    // Another repository is another matter for what permission or retries had held, on every host.
    if (previous?.id !== repo.id) releaseEverywhere(["permission", "too_many_failures"], operator, false);
    if (moveTo) core.access.invalidate();
    core.access.record(repo.id, access);
    core.log.info("repository_selected", { repoId: repo.id });
    core.bus.publish();
  }

  // Deprecated (014 increment A): kept for callers of 0.8.x and for Settings, where the repository the cloud switch is kept in is changed.
  api.put("/github/repo", async (c) => {
    const operator = c.get("session").userId;
    await connectRepository(await jsonBody(c.req.raw), operator);
    return c.json(snapshot(operator));
  });

  // ── Several repositories (0.7.0) ───────────────────────────────────────────

  // Every stored App. Never a key.
  api.get("/github/apps", async (c) => {
    if (!core.credentials.status().created) throw new AppError(409, "github_not_connected", "Create the GitHub App first.");
    await refreshInstallations(core);
    return c.json(appsView(core));
  });

  // Forgets an App here: its key is erased. Refused while anything is served through it. The App still exists at GitHub.
  api.delete("/github/apps/:ref", (c) => {
    const ref = c.req.param("ref");
    const app = appsView(core).find((entry) => entry.ref === ref);
    if (!app) throw new AppError(404, "unknown_app", "No such GitHub App is stored here.");
    if (app.primary || app.targets > 0) {
      throw new AppError(409, "app_in_use", "Repositories are served through this GitHub App. Stop serving them first.");
    }
    const operator = c.get("session").userId;
    core.credentials.removeApp(ref, operator);
    core.cloud.installations = null;
    core.log.info("github_app_removed", { appRef: ref });
    core.bus.publish();
    return c.json({ removed: ref, stillAtGitHub: app.links.settings?.url ?? null, snapshot: snapshot(operator) });
  });

  // Which repositories are served. Adding derives the targets; removing withdraws idle runners and lets a running job finish.
  api.put("/served-repositories", async (c) => {
    const body = await jsonBody(c.req.raw);
    requireConnection();
    const add = body.add ?? [];
    const remove = body.remove ?? [];
    const whole = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0;
    if (
      !Array.isArray(add) ||
      !Array.isArray(remove) ||
      add.length + remove.length === 0 ||
      add.length > SERVED_CEILING ||
      !add.every((item) => item !== null && typeof item === "object" && whole((item as { installationId?: unknown }).installationId) && whole((item as { repoId?: unknown }).repoId)) ||
      !remove.every(whole)
    ) {
      throw new AppError(400, "invalid_request", "add is a list of { installationId, repoId }; remove is a list of repository ids.");
    }
    const operator = c.get("session").userId;
    let adding = add as Array<{ installationId: number; repoId: number }>;
    // The first repository ever served is added here like any other (014 increment A). It is connected as 0.6.x
    // connected one, and is the repository the cloud switch, the heartbeat and GitHub's billing figures act on.
    // Nothing is being replaced, and nothing can be running for it yet.
    let first: ServeResult["added"][number] | null = null;
    if (!getSettings(core.db).repo && adding.length) {
      const [head, ...others] = adding;
      await connectRepository({ repoId: head!.repoId, installationId: head!.installationId }, operator);
      const repo = getSettings(core.db).repo!;
      const target = targetOfRepo(core.db, repo.id)!;
      first = { repoId: repo.id, fullName: repo.fullName, targetId: target.id, kind: target.kind, fallback: target.fallbackReason };
      adding = others;
    }
    let result: ServeResult = { added: [], removed: [], moved: [], refused: [] };
    if (adding.length + remove.length > 0) {
      await refreshInstallations(core);
      // Removals and additions are decided together and recorded together: a refused request changes nothing.
      result = await serialTargets(core, () => changeServed(core, { add: adding, remove: remove as number[] }, operator));
    }
    if (first) result = { ...result, added: [first, ...result.added] };
    return c.json({ ...result, snapshot: snapshot(operator) });
  });

  // A target's standing minimum and maximum, per host offering, and whether it is paused.
  api.put("/targets/:id", async (c) => {
    const target = getTarget(core.db, c.req.param("id"));
    if (!target || target.removedAt !== null) throw new AppError(404, "unknown_target", "No such target.");
    // What is being removed takes no new minimum, maximum or pause: it is on its way out.
    if (target.removeRequestedAt !== null) {
      throw new AppError(409, "target_removing", "This target is being removed: its last repository is no longer served. Nothing about it can be changed.");
    }
    const body = await jsonBody(c.req.raw);
    const patch: TargetPatch = {};
    const operator = c.get("session").userId;
    if (body.min !== undefined) {
      if (!isValidMin(body.min)) throw new AppError(400, "invalid_request", "min is a whole number from 0 to 8.");
      patch.min = body.min;
    }
    if (body.max !== undefined) {
      if (!isValidMax(body.max)) throw new AppError(400, "invalid_request", "max is a whole number from 1 to 8, or null for none.");
      patch.max = body.max;
    }
    const max = patch.max !== undefined ? patch.max : target.max;
    if (max !== null && (patch.min ?? target.min) > max) throw new AppError(400, "invalid_request", "min cannot be more than max.");
    if (body.paused !== undefined) {
      if (typeof body.paused !== "boolean") throw new AppError(400, "invalid_request", "paused is true or false.");
      if (body.paused !== (target.pausedAt !== null)) {
        patch.pausedAt = body.paused ? core.clock.now() : null;
        patch.pausedBy = body.paused ? operator : null;
      }
    }
    if (!Object.keys(patch).length && body.min === undefined && body.max === undefined && body.paused === undefined) {
      throw new AppError(400, "invalid_request", "Nothing to change: give min, max or paused.");
    }
    updateTarget(core.db, target.id, patch);
    appendTargetEvent(core.db, target.id, "changed", core.clock.now(), operator, { min: patch.min, max: patch.max, paused: body.paused });
    core.bus.publish();
    core.kick();
    return c.json(snapshot(operator));
  });

  // Puts an organization's runner group back as Running Man wrote it. Never done without being asked.
  api.post("/targets/:id/group/restore", async (c) => {
    const operator = c.get("session").userId;
    await serialTargets(core, () => restoreGroup(core, c.req.param("id"), operator));
    return c.json(snapshot(operator));
  });

  // Moves an organization's repositories that are served on their own into its one runner group (0.8.2). Never done without being asked.
  api.post("/targets/:id/group/move", async (c) => {
    const operator = c.get("session").userId;
    requireConnection();
    await refreshInstallations(core);
    const result = await serialTargets(core, () => moveToGroup(core, c.req.param("id"), operator));
    return c.json({ ...result, snapshot: snapshot(operator) });
  });

  // ── Runner scale sets (011). Experimental. Without `SCALE_SETS` none of these routes exists: the answer is the
  // same "not found" as for any unknown address.
  if (core.scaleSetPort) {
    api.get("/scale-sets", (c) => {
      portOf(core);
      return c.json({ experimental: true, scaleSets: scaleSetsView(core) });
    });
    api.get("/scale-sets/:id/jobs", (c) => c.json({ jobs: scaleSetJobsView(core, c.req.param("id"), c.req.query("state")) }));
    api.get("/targets/:id/mode", (c) => c.json(modeView(core, c.req.param("id"))));
    api.post("/targets/:id/mode", async (c) => {
      portOf(core);
      const operator = c.get("session").userId;
      const body = await jsonBody(c.req.raw);
      // Without `confirm` nothing changes: the answer says what would.
      if (body.confirm !== true) return c.json({ ...modeView(core, c.req.param("id")), changed: false });
      return c.json({ ...changeTargetMode(core, c.req.param("id"), body.mode, operator), changed: true, snapshot: snapshot(operator) });
    });
    api.post("/targets/:id/scale-sets", async (c) => {
      portOf(core);
      const operator = c.get("session").userId;
      const body = await jsonBody(c.req.raw);
      const created = await serialTargets(core, () => createScaleSet(core, c.req.param("id"), body.kind, operator, { confirm: body.confirm === true }));
      return c.json({ scaleSet: scaleSetView(core, created), snapshot: snapshot(operator) }, 201);
    });
    api.delete("/scale-sets/:id", async (c) => {
      portOf(core);
      const operator = c.get("session").userId;
      const body = await jsonBody(c.req.raw).catch(() => ({}) as Record<string, unknown>);
      removeScaleSet(core, c.req.param("id"), operator, body.force === true || c.req.query("force") === "true");
      return c.json(snapshot(operator));
    });
    api.post("/scale-sets/:id/recreate", async (c) => {
      portOf(core);
      const operator = c.get("session").userId;
      const body = await jsonBody(c.req.raw);
      if (body.confirm !== true) throw new AppError(409, "confirm_required", "Creating the scale set again deletes the one Running Man created, if GitHub still has it, and creates a new one of the same name. Confirm to continue.");
      await serialTargets(core, () => recreateScaleSet(core, c.req.param("id"), operator));
      return c.json(snapshot(operator));
    });
    api.post("/scale-sets/:id/clear", (c) => {
      portOf(core);
      const operator = c.get("session").userId;
      clearScaleSetHold(core, c.req.param("id"), operator);
      return c.json(snapshot(operator));
    });
    // "Waited for a slot; GitHub took it back", of a job that has not come again: seen, and no longer shown.
    api.post("/scale-sets/:id/acknowledge", (c) => {
      portOf(core);
      const operator = c.get("session").userId;
      acknowledgeTakeBacks(core, c.req.param("id"), operator);
      return c.json(snapshot(operator));
    });
    // An account's maximum of live runners over all hosts, kinds and both ways of serving it: 1 to 64, or null.
    api.patch("/accounts/:installationId", async (c) => {
      portOf(core);
      const operator = c.get("session").userId;
      const body = await jsonBody(c.req.raw);
      if (!("maxRunners" in body)) throw new AppError(400, "invalid_request", "maxRunners is a whole number from 1 to 64, or null for none.");
      const account = setAccountLimit(core, Number(c.req.param("installationId")), body.maxRunners, operator);
      return c.json({ account, snapshot: snapshot(operator) });
    });
  }

  // Every installation as GitHub lists it now.
  api.get("/github/installations", async (c) => {
    if (!core.credentials.status().created) throw new AppError(409, "github_not_connected", "Create the GitHub App first.");
    const fresh = await refreshInstallations(core);
    return c.json(installationsView(core, fresh));
  });

  api.post("/github/installations/:id/accept", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isSafeInteger(id) || id < 1) throw new AppError(400, "invalid_request", "The installation id must be a number.");
    await acceptInstallation(core, id, c.get("session").userId);
    return c.json(installationsView(core));
  });

  // The runner image is the one setting of every host. A host's label is changed on the host.
  api.put("/settings", async (c) => {
    const body = await jsonBody(c.req.raw);
    if (body.deploymentLabel !== undefined) {
      throw new AppError(400, "invalid_request", "A deployment label belongs to a host. Change it on the host.");
    }
    const image = getSettings(core.db).runnerImage;
    updateRunnerSettings(core.db, { runnerImage: body.runnerImage });
    if (getSettings(core.db).runnerImage !== image) {
      releaseEverywhere(["image", "architecture", "too_many_failures"], c.get("session").userId, true);
    }
    core.bus.publish();
    return c.json(snapshot(c.get("session").userId));
  });

  // The availability heartbeat: off unless set here. Saving dispatches nothing: the next tick looks.
  api.put("/heartbeat", async (c) => {
    const operator = c.get("session").userId;
    await setHeartbeat(core, await jsonBody(c.req.raw), operator);
    return c.json(snapshot(operator));
  });

  api.post("/heartbeat/retry", async (c) => {
    await retryHeartbeat(core);
    return c.json(snapshot(c.get("session").userId));
  });

  // Updating a host's worker (009 increment B). Only an operator starts one; the target is always this server's version.
  api.post("/hosts/:hostId/update", async (c) => {
    const operator = c.get("session").userId;
    const update = requestUpdate(core, operator, c.req.param("hostId"), await jsonBody(c.req.raw));
    return c.json({ updateId: update.id, targetVersion: update.targetVersion, state: update.state, snapshot: snapshot(operator) }, 202);
  });

  api.post("/hosts/:hostId/update/hold", (c) => {
    const operator = c.get("session").userId;
    holdForUpdate(core, operator, c.req.param("hostId"));
    return c.json(snapshot(operator));
  });

  api.post("/hosts/:hostId/update/cancel", (c) => {
    const operator = c.get("session").userId;
    cancelUpdate(core, operator, c.req.param("hostId"));
    return c.json(snapshot(operator));
  });

  api.post("/hosts/:hostId/update/dismiss", (c) => {
    const operator = c.get("session").userId;
    dismissUpdate(core, operator, c.req.param("hostId"));
    return c.json(snapshot(operator));
  });

  // "Go on": the host is back from its update and has no runner yet; the next host is drained without waiting for one.
  api.post("/hosts/:hostId/update/go-on", (c) => {
    const operator = c.get("session").userId;
    goOn(core, operator, c.req.param("hostId"));
    return c.json(snapshot(operator));
  });

  // What "update all" would do, without doing it.
  api.get("/updates/plan", (c) => c.json(planRun(core)));

  api.post("/updates", async (c) => {
    const operator = c.get("session").userId;
    const { run, plan } = startRun(core, operator, await jsonBody(c.req.raw));
    return c.json({ runId: run.id, order: plan.order.map((entry) => entry.hostId), skipped: plan.skipped, snapshot: snapshot(operator) }, 202);
  });

  api.post("/updates/:runId/cancel", (c) => {
    const operator = c.get("session").userId;
    cancelRun(core, operator, c.req.param("runId"));
    return c.json(snapshot(operator));
  });

  // Issues a single-use command for one new host, whether or not others are paired.
  api.post("/pairing", async (c) => {
    const body = await jsonBody(c.req.raw);
    if (countActiveHosts(core.db) >= HOST_CEILING) {
      throw new AppError(409, "host_ceiling", `${HOST_CEILING} hosts are paired, which is the most this release is tested with. Unpair one first.`);
    }
    for (const field of ["name", "deploymentLabel"] as const) {
      if (body[field] !== undefined && body[field] !== null && typeof body[field] !== "string") {
        throw new AppError(400, "invalid_request", `${field} must be text.`);
      }
    }
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : null;
    if (name !== null) assertNameFree(core.db, name);
    const wanted = typeof body.deploymentLabel === "string" && body.deploymentLabel ? body.deploymentLabel : null;
    if (wanted !== null) assertLabelFree(core.db, wanted);
    const { extraLabels = [] } = body;
    if (!(Array.isArray(extraLabels) && extraLabels.every((label) => typeof label === "string"))) {
      throw new AppError(400, "invalid_request", "`extraLabels` is the list of the host's extra labels, each as text. Leave it out for none.");
    }
    // The installation's label for the first host; the next free `running-man-<n>` for a further one.
    const deploymentLabel = wanted ?? freeDeploymentLabel(core.db, getSettings(core.db).defaultDeploymentLabel);
    const now = core.clock.now();
    // The same rules, and the same words, as for a host's card. Checked again when the host pairs: ten minutes may pass.
    if (extraLabels.length > 0) {
      assertExtraLabelsUsable(core.db, null, extraLabels, { destinationLabels: listDestinations(core.db).flatMap((entry) => entry.labels), ownLabel: deploymentLabel, now });
    }
    const { code, expiresAt } = createPairingCode(core.db, c.get("session").userId, now, { name, deploymentLabel, extraLabels });
    const token = encodePairingToken({ url: core.config.workerUrl, code });
    const flag = core.config.workerUrl.startsWith("http://") ? " --allow-insecure-loopback" : "";
    core.log.info("pairing_started");
    // The token is never part of a command's arguments (009 FR-023): the worker reads it at a prompt or from standard input.
    const offer: PairingOffer = {
      command: `running-man-worker pair${flag}`,
      setup: setupOffer(readManifest(core.config.releaseManifest), { token, workerUrl: core.config.workerUrl }),
      token,
      expiresAt,
      name,
      deploymentLabel,
      extraLabels,
    };
    c.header("Cache-Control", "no-store");
    return c.json(offer, 201);
  });

  // A host's name, and its own label and extra labels while every offering of that host is drained.
  api.put("/hosts/:hostId", async (c) => {
    const host = hostOf(c.req.param("hostId"));
    const operator = c.get("session").userId;
    const body = await jsonBody(c.req.raw);
    const { name, deploymentLabel, extraLabels } = body;
    const absent = name === undefined && deploymentLabel === undefined && extraLabels === undefined;
    if (absent || [name, deploymentLabel].some((v) => v !== undefined && typeof v !== "string")) {
      throw new AppError(400, "invalid_request", "Send `name` or `deploymentLabel` as text, `extraLabels` as a list of labels, or several of them.");
    }
    if (extraLabels !== undefined && !(Array.isArray(extraLabels) && extraLabels.every((label) => typeof label === "string"))) {
      throw new AppError(400, "invalid_request", "`extraLabels` is the whole list of the host's extra labels, each as text. Send an empty list for none.");
    }
    const now = core.clock.now();
    const drained = () => {
      try {
        assertHostDrained(core.db, host.id);
      } catch (error) {
        if (!(error instanceof CapacityEnabledError) && !(error instanceof RunnerActiveError)) throw error;
        throw new AppError(
          409,
          "host_not_drained",
          `Drain ${host.name} first, and wait until nothing of it is left: its runners carry the labels they were started with.`
        );
      }
    };
    core.db.transaction(() => {
      if (typeof name === "string" && name.trim() !== host.name) {
        renameHost(core.db, host.id, name);
        appendHostEvent(core.db, host.id, "renamed", now, { by: operator });
      }
      const labelChanges = typeof deploymentLabel === "string" && deploymentLabel !== host.deploymentLabel;
      const wanted = extraLabels as string[] | undefined;
      // The same list in the same order and letter case is no change; anything else is what new runners would be registered with.
      const extraChanges = wanted !== undefined && JSON.stringify(wanted) !== JSON.stringify(host.extraLabels);
      // Checked first, so that labels that cannot be used are said to be so whatever the host is doing.
      if (labelChanges) assertLabelFree(core.db, deploymentLabel, host.id);
      if (extraChanges) {
        assertExtraLabelsUsable(core.db, host.id, wanted, {
          destinationLabels: listDestinations(core.db).flatMap((entry) => entry.labels),
          ownLabel: labelChanges ? deploymentLabel : host.deploymentLabel,
          now,
        });
      } else if (labelChanges && host.extraLabels.some((label) => label.toLowerCase() === deploymentLabel.toLowerCase())) {
        throw new HostConflictError(
          "extra_label_taken",
          `The label ${deploymentLabel} is one of this host's extra labels. Take it out of them in the same change.`
        );
      }
      if (labelChanges || extraChanges) drained();
      if (labelChanges) {
        setDeploymentLabel(core.db, host.id, deploymentLabel);
        appendHostEvent(core.db, host.id, "label_changed", now, { by: operator });
      }
      if (extraChanges) {
        setExtraLabels(core.db, host.id, wanted);
        appendHostEvent(core.db, host.id, "extra_labels_changed", now, { by: operator, count: wanted.length });
      }
    })();
    // The own-runner labels may have changed: what the stored value means is worked out again, with no request.
    rederive(core);
    core.log.info("host_changed", { hostId: host.id });
    core.bus.publish();
    return c.json(snapshot(operator));
  });

  // Unpair one host. Only its own runners are consulted.
  api.delete("/hosts/:hostId", (c) => {
    const host = hostOf(c.req.param("hostId"));
    try {
      assertUnpairable(core.db, host.id, isInContact(host, core.clock.now()));
    } catch (error) {
      if (error instanceof Error) error.message += " Or use Revoke, which ends the pairing at once.";
      throw error;
    }
    revokeHost(core.db, host.id, core.clock.now());
    core.log.info("host_unpaired", { hostId: host.id });
    rederive(core);
    core.bus.publish();
    return c.json(snapshot(c.get("session").userId));
  });

  api.post("/hosts/:hostId/revoke", async (c) => {
    const host = hostOf(c.req.param("hostId"));
    const operator = c.get("session").userId;
    const body = await jsonBody(c.req.raw);
    if (body.confirm !== true) throw new AppError(400, "confirm_required", "Send `confirm: true`. A revoked host has to be paired again.");
    await revoke(core, operator, host.id, { confirmBusy: body.confirmBusy === true });
    rederive(core);
    return c.json(snapshot(operator));
  });

  // Releases the hold of one offering for one attempt.
  api.post("/hosts/:hostId/offerings/:os/:arch/:method/retry", async (c) => {
    const operator = c.get("session").userId;
    const host = hostOf(c.req.param("hostId"));
    const state = offeringOf(host, `${c.req.param("os")}/${c.req.param("arch")}/${c.req.param("method")}`);
    if (releaseHold(core, host.id, state.key, "operator", operator)) {
      wantCheckOf(core, host.id, state.key);
      requestCheck(core.db, host.id, core.clock.now());
      core.sent.delete(`check:${host.id}`);
    } else if (core.access.refusal()) {
      // Held by what GitHub last said about the repository: ask again.
      await core.access.askAgain();
    } else throw new AppError(409, "no_hold", "Nothing is waiting for a retry.");
    const body = snapshot(operator);
    core.kick();
    return c.json(body);
  });

  api.get("/evidence/qualification", (c) => {
    const since = Number(c.req.query("since") ?? 0);
    if (!Number.isSafeInteger(since) || since < 0) throw new AppError(400, "invalid_request", "since must be a time in milliseconds.");
    c.header("Content-Disposition", 'attachment; filename="qualification-evidence.json"');
    return c.json(buildQualificationEvidence(core, since, c.req.query("includeRepo") === "1", c.req.query("includeLabels") === "1"));
  });

  // States what should be true of one offering of one host.
  api.put("/hosts/:hostId/offerings/:os/:arch/:method/capacity", async (c) => {
    const operator = c.get("session").userId;
    const host = hostOf(c.req.param("hostId"));
    const state = offeringOf(host, `${c.req.param("os")}/${c.req.param("arch")}/${c.req.param("method")}`);
    const changed = setDesired(core, operator, host.id, state.key, await jsonBody(c.req.raw));
    // Taken before the control step runs: the response never holds a new runner.
    // That step also asks about access: a Drain must not wait for GitHub to answer.
    const body = snapshot(operator);
    if (changed) core.kick();
    return c.json(body);
  });

  // Drain or Resume every offering of one host.
  api.put("/hosts/:hostId/capacity", async (c) => {
    const operator = c.get("session").userId;
    const host = hostOf(c.req.param("hostId"));
    const { drain, ...rest } = await jsonBody(c.req.raw);
    if (typeof drain !== "boolean" || Object.keys(rest).length) {
      throw new AppError(400, "invalid_request", "Send `drain` (true or false) only. A capacity is set on an offering.");
    }
    if (!drain && !offeringStates(core.db, host.id).some((state) => state.capacity.everEnabled && isLaunchable(state))) {
      throw new AppError(409, "nothing_to_resume", `Nothing on ${host.name} was started before. Start an offering.`);
    }
    const changed = setHostDraining(core, operator, host.id, drain);
    const body = snapshot(operator);
    if (changed) core.kick();
    return c.json(body);
  });

  api.get("/hosts/:hostId/evidence", (c) => {
    const host = hostOf(c.req.param("hostId"));
    const since = Number(c.req.query("since") ?? 0);
    if (!Number.isSafeInteger(since) || since < 0) throw new AppError(400, "invalid_request", "since must be a time in milliseconds.");
    c.header("Content-Disposition", 'attachment; filename="pool-evidence.json"');
    return c.json(buildPoolEvidence(core, host, since, c.req.query("includeLabels") === "1"));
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
    return c.json(buildEvidence(core, id, c.req.query("includeRepo") === "1", c.req.query("includeLabels") === "1"));
  });

  return api;
}
