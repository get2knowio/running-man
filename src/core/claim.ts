/** The claim use-case: verify the measured facts, then (and only then) mint the registration. */
import type { ClaimResponse } from "../../shared/protocol";
import { parseFacts } from "../../shared/verification";
import { appendRunnerEvent, type SecurityEventKind } from "../db/events";
import { getActiveHost, getHost, type Host } from "../db/hosts";
import { renameRepo } from "../db/settings";
import { isHttpStatus, isRateLimited, MISSING_REPOSITORY } from "../github/client";
import { claimLaunchTicket, getRunner, isTerminal, ticketText, transition, updateRunner, type Runner } from "../db/runners";
import { constantTimeEqual } from "../secrets";
import { MUST_BE_PRIVATE } from "./access";
import { AppError, githubUnavailable, securityEvent, type Core } from "./context";
import { endRunner, failUnlaunched, logState, NEVER_LAUNCHED, retireRegistration } from "./lifecycle";
import { judge } from "./offerings";
import { launchGate } from "./reconcile";

import { getTarget } from "../db/targets";
import { isPrimaryTarget, placeOfTarget, registrationRefusal } from "./targets";
import { ofScaleSet, scaleSetClaimRefusal, scaleSetRegistration } from "./scale-set-runners";
/**
 * Asks GitHub about the repository itself, for every launch: the pool started
 * this runner on an answer that may be minutes old, and since then the repository
 * may have turned public, or its name may have passed to another one.
 * Returns why nothing may be registered, or null.
 */
async function repositoryRefusal(core: Core, runner: Runner): Promise<{ code: string; reason: string } | null> {
  const repo = await core.github.getRepo(runner.repoId);
  if (!repo) {
    core.access.record(runner.repoId, { ok: false, missing: [MISSING_REPOSITORY] });
    return { code: "runner_access_missing", reason: "repo_unavailable: The GitHub connection can no longer access the repository." };
  }
  if (!repo.private) {
    core.access.record(runner.repoId, { ok: false, missing: [MUST_BE_PRIVATE] });
    return { code: "repo_not_private", reason: "repo_not_private: The repository is no longer private, so no runner was registered." };
  }
  if (repo.fullName !== runner.repoFullName) {
    renameRepo(core.db, repo);
    return { code: "repo_renamed", reason: "repo_renamed: The repository was renamed. The next runner uses its new name." };
  }
  // Known since the launch, and the control step has not withdrawn this runner yet.
  if (core.access.refusal() !== null) {
    return {
      code: "runner_access_missing",
      reason: "runner_access_missing: The last check found that the GitHub connection may not run runners for the repository.",
    };
  }
  return null;
}

export async function claimLaunch(
  core: Core,
  host: Host,
  runnerId: string,
  request: { sessionId?: unknown; launchId?: unknown; verification?: unknown }
): Promise<ClaimResponse> {
  const refuse = (status: 403 | 404 | 409 | 410, code: string, kind: SecurityEventKind, message: string) => {
    securityEvent(core, kind, { hostId: host.id, runnerId, detail: { error: code } });
    return new AppError(status, code, message);
  };

  const runner = getRunner(core.db, runnerId);
  if (!runner) throw refuse(404, "unknown_runner", "claim_wrong_host", "No such runner.");
  if (runner.hostId !== host.id) throw refuse(403, "wrong_host", "claim_wrong_host", "That runner belongs to another host.");
  if (typeof request.launchId !== "string" || !constantTimeEqual(request.launchId, runner.launchId)) {
    throw refuse(404, "unknown_runner", "claim_replayed", "Unknown launch ticket.");
  }
  if (runner.launchClaimedAt !== null) {
    throw refuse(409, "launch_already_claimed", "claim_replayed", "This launch configuration has already been claimed.");
  }
  const now = core.clock.now();
  if (now >= runner.launchExpiresAt || isTerminal(runner.state) || !claimLaunchTicket(core.db, runnerId, runner.launchId, now)) {
    failUnlaunched(core, runnerId, `launch_expired: The launch ticket was not claimed within ${ticketText(runner)}.`);
    throw refuse(410, "launch_expired", "claim_expired", "This launch configuration has expired.");
  }

  // Claimed by a process that has not said what it has, or not been checked since it did, so
  // nothing is registered for it. Its own facts may have been measured before the host came back.
  const reported = getHost(core.db, host.id)!;
  const gate = launchGate(core, reported, runner.offering);
  if (gate !== null || request.sessionId !== reported.reconcileSession) {
    // A kind the host itself reported as held between the start and this claim is said as that: it is not a
    // reconciliation the host owes (the first real sandbox jobs, 2027-01-01, were answered "Reconcile before
    // claiming a launch" for exactly this, and nobody could tell why). The code on the wire is the same.
    const held = gate === "offering_held" && request.sessionId === reported.reconcileSession;
    failUnlaunched(
      core,
      runnerId,
      held
        ? "launch_abandoned: The host reported this kind of runner as held after it was asked to start this runner and before it claimed the launch."
        : "launch_abandoned: The host had not finished reconciling, or had not been checked since, when it asked to start this runner."
    );
    core.kick();
    throw new AppError(409, "reconcile_required", held ? "This kind of runner is held on the host now (what it last reported is not as required); nothing is started for it." : "Reconcile before claiming a launch.");
  }

  const facts = parseFacts(request.verification);
  // The facts must be about the image this runner was started with.
  if (facts.image.ref !== runner.imageRef) {
    facts.errors.push({ check: "image", message: `measured image ${facts.image.ref ?? "unknown"}, expected ${runner.imageRef}` });
  }
  // Judged for the architecture of the offering this runner was started for: emulation is refused, whatever the host.
  const verdict = judge(runner.offering, facts);
  const patch = {
    verification: { facts, verdict },
    imageId: facts.image.id,
    imageDigest: facts.image.repoDigests[0] ?? null,
  };

  if (!verdict.pass) {
    const reason = verdict.reasons[0]!;
    appendRunnerEvent(core.db, runnerId, "verification_refused", now, {
      reasons: verdict.reasons.map((r) => ({ code: r.code, check: r.check, observed: r.observed })),
    });
    failUnlaunched(core, runnerId, `${reason.code}: ${reason.message}`, patch);
    core.log.warn("claim_refused", { runnerId, code: reason.code });
    throw new AppError(422, "verification_failed", reason.message, { reasons: verdict.reasons });
  }

  transition(core.db, runnerId, ["requested", "verifying"], "starting", now, {
    patch,
    event: "verification_passed",
    detail: { imageId: facts.image.id },
  });
  appendRunnerEvent(core.db, runnerId, "claimed", now);
  logState(core, runnerId);
  core.bus.publish();

  /** Stopped, retired or failed, or the host revoked, while GitHub was answering. */
  const cancelled = async (registered: boolean): Promise<AppError | null> => {
    const after = getRunner(core.db, runnerId)!;
    const unpaired = getActiveHost(core.db, host.id) === null;
    if (unpaired) {
      // Whatever was just registered is withdrawn, and nothing usable leaves the server.
      updateRunner(
        core.db,
        runnerId,
        registered ? { registrationRetired: false, containerRemoved: true } : NEVER_LAUNCHED,
        core.clock.now()
      );
      if (isTerminal(after.state)) await retireRegistration(core, runnerId);
      else await endRunner(core, runnerId, "failed", "host_revoked: The host was revoked while the launch was being authorised.");
      securityEvent(core, "claim_after_revoke", { hostId: host.id, runnerId });
      return new AppError(401, "unauthorized", "This host is no longer paired.");
    }
    if (!isTerminal(after.state) && after.stopRequestedAt === null && after.retireRequestedAt === null) return null;
    updateRunner(core.db, runnerId, registered ? { registrationRetired: false, containerRemoved: true } : NEVER_LAUNCHED, core.clock.now());
    if (isTerminal(after.state)) await retireRegistration(core, runnerId);
    else if (after.stopRequestedAt !== null) {
      await endRunner(core, runnerId, "failed", "stopped_before_start: Stopped by the operator before the runner came online.");
    } else await endRunner(core, runnerId, "finished", "retired_before_start: Withdrawn before it came online.");
    core.kick();
    return refuse(410, "launch_expired", "claim_expired", "The launch was cancelled.");
  };

  // Asked of the runner's own target: the primary repository as 0.6.x asked, an organization's group read afresh.
  const target = runner.targetId === null ? null : getTarget(core.db, runner.targetId);
  const elsewhere = target !== null && !isPrimaryTarget(core, target);
  let refusal;
  try {
    refusal = elsewhere ? await registrationRefusal(core, target, runner) : await repositoryRefusal(core, runner);
    // A scale set's runner (011): the scale set is read again too, and the count that started this runner looked at
    // again, immediately before anything is asked for.
    if (!refusal && ofScaleSet(runner)) {
      const refused = await scaleSetClaimRefusal(core, runner);
      // The host is answered with a code it has always known (FR-052): the reason is on the runner's record.
      if (refused) refusal = { code: refused.retry ? "github_unavailable" : "launch_expired", reason: refused.reason };
    }
  } catch (error) {
    const failure = githubUnavailable(core, error);
    updateRunner(core.db, runnerId, NEVER_LAUNCHED, core.clock.now());
    await endRunner(core, runnerId, "failed", "github_unavailable: GitHub could not be asked about the repository.");
    throw failure;
  }
  if (refusal) {
    updateRunner(core.db, runnerId, NEVER_LAUNCHED, core.clock.now());
    await endRunner(core, runnerId, "failed", refusal.reason);
    core.log.warn("claim_refused", { runnerId, code: refusal.code });
    core.kick();
    throw new AppError(409, refusal.code, refusal.reason.slice(refusal.reason.indexOf(" ") + 1));
  }
  const cancelledBefore = await cancelled(false);
  if (cancelledBefore) throw cancelledBefore;

  let registration;
  if (ofScaleSet(runner)) {
    // Through the scale-set interface, and nowhere else. The configuration is held for the answer below and no longer.
    const answer = await scaleSetRegistration(core, runner);
    if (!answer.ok) {
      updateRunner(core.db, runnerId, { containerRemoved: true }, core.clock.now());
      await endRunner(
        core,
        runnerId,
        "failed",
        answer.refused ? "registration_refused: GitHub refused to register a runner for the scale set." : "github_unavailable: GitHub did not issue a runner registration."
      );
      core.kick();
      throw new AppError(502, "github_unavailable", "GitHub did not issue a runner registration.");
    }
    updateRunner(core.db, runnerId, { githubRunnerId: answer.value.runnerId }, core.clock.now());
    const cancelledAfterScaleSet = await cancelled(true);
    if (cancelledAfterScaleSet) throw cancelledAfterScaleSet;
    core.log.info("claim_accepted", { runnerId, githubRunnerId: answer.value.runnerId, scaleSetId: runner.scaleSetId });
    return { jitConfig: answer.value.jitConfig, name: runner.name, imageId: facts.image.id! };
  }
  try {
    registration = await core.github.generateJitConfig(elsewhere ? placeOfTarget(core, target, runner.repoFullName) : runner.repoFullName, {
      name: runner.name,
      labels: runner.labels,
    });
  } catch (error) {
    const failure = githubUnavailable(core, error);
    // Without a configuration the host never starts a container.
    updateRunner(core.db, runnerId, { containerRemoved: true }, core.clock.now());
    // Being asked too often is not a refusal: waiting fixes it.
    const refused = isHttpStatus(error, 401, 403, 404) && !isRateLimited(error);
    await endRunner(
      core,
      runnerId,
      "failed",
      refused
        ? "registration_refused: GitHub refused to register a runner for the repository."
        : "github_unavailable: GitHub did not issue a runner registration."
    );
    throw failure;
  }
  updateRunner(core.db, runnerId, { githubRunnerId: registration.runnerId }, core.clock.now());

  const cancelledAfter = await cancelled(true);
  if (cancelledAfter) throw cancelledAfter;

  core.log.info("claim_accepted", { runnerId, githubRunnerId: registration.runnerId });
  return { jitConfig: registration.jitConfig, name: runner.name, imageId: facts.image.id! };
}
