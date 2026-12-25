/** The claim use-case: verify the measured facts, then (and only then) mint the registration. */
import type { ClaimResponse } from "../../shared/protocol";
import { evaluate, parseFacts } from "../../shared/verification";
import { appendRunnerEvent, type SecurityEventKind } from "../db/events";
import type { Host } from "../db/hosts";
import { claimLaunchTicket, getRunner, isTerminal, transition, updateRunner } from "../db/runners";
import { constantTimeEqual } from "../secrets";
import { AppError, githubUnavailable, securityEvent, type Core } from "./context";
import { endRunner, failUnlaunched, logState, retireRegistration } from "./lifecycle";

export async function claimLaunch(
  core: Core,
  host: Host,
  runnerId: string,
  request: { launchId?: unknown; verification?: unknown }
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
    failUnlaunched(core, runnerId, "launch_expired: The launch ticket was not claimed within 2 minutes.");
    throw refuse(410, "launch_expired", "claim_expired", "This launch configuration has expired.");
  }

  const facts = parseFacts(request.verification);
  // The facts must be about the image this runner was started with.
  if (facts.image.ref !== runner.imageRef) {
    facts.errors.push({ check: "image", message: `measured image ${facts.image.ref ?? "unknown"}, expected ${runner.imageRef}` });
  }
  const verdict = evaluate(facts);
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

  let registration;
  try {
    registration = await core.github.generateJitConfig(runner.repoFullName, { name: runner.name, labels: runner.labels });
  } catch (error) {
    const failure = githubUnavailable(core, error);
    // Without a configuration the Mac never starts a container.
    updateRunner(core.db, runnerId, { containerRemoved: true }, core.clock.now());
    await endRunner(core, runnerId, "failed", "github_unavailable: GitHub did not issue a runner registration.");
    throw failure;
  }
  updateRunner(core.db, runnerId, { githubRunnerId: registration.runnerId }, core.clock.now());

  // The runner may have been stopped, retired or failed while GitHub was answering.
  const after = getRunner(core.db, runnerId)!;
  if (isTerminal(after.state) || after.stopRequestedAt !== null || after.retireRequestedAt !== null) {
    updateRunner(core.db, runnerId, { registrationRetired: false, containerRemoved: true }, core.clock.now());
    if (isTerminal(after.state)) await retireRegistration(core, runnerId);
    else if (after.stopRequestedAt !== null) {
      await endRunner(core, runnerId, "failed", "stopped_before_start: Stopped by the operator before the runner came online.");
    } else await endRunner(core, runnerId, "finished", "retired_before_start: Withdrawn before it came online.");
    core.kick();
    throw refuse(410, "launch_expired", "claim_expired", "The launch was cancelled.");
  }

  core.log.info("claim_accepted", { runnerId, githubRunnerId: registration.runnerId });
  return { jitConfig: registration.jitConfig, name: runner.name, imageId: facts.image.id! };
}
