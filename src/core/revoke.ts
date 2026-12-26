/** Ending a pairing at once, whatever the Mac is doing (FR-028 to FR-030). Not reversible. */
import { setDesiredCapacity } from "../db/capacity";
import { appendRunnerEvent } from "../db/events";
import { appendHostEvent } from "../db/host-events";
import { getPairedHost, listRevokedHosts, revokeHost as revokeCredential } from "../db/hosts";
import { ACTIVE_STATES, getRunner, isTerminal, listHostRunners, transition, updateRunner } from "../db/runners";
import { AppError, type Core } from "./context";
import { correlateJob, logState, repoName } from "./lifecycle";
import { errorMessage } from "./log";

/** How long between attempts at a registration GitHub will not yet let go. */
export const REVOKE_RETRY_MS = 60_000;

const REASON = "host_revoked: The Mac was revoked. Its container is not confirmed removed.";

export async function revokeHost(core: Core, operator: string, options: { confirmBusy: boolean }): Promise<void> {
  const host = getPairedHost(core.db);
  if (!host) throw new AppError(409, "host_not_paired", "No Mac is paired.");
  const unfinished = () => listHostRunners(core.db, host.id).filter((r) => !isTerminal(r.state));
  const busy = unfinished().filter((r) => r.state === "busy");
  if (busy.length && !options.confirmBusy) {
    const names = busy.map((r) => r.name);
    throw new AppError(409, "confirm_busy_required", `A job is running on ${names.join(", ")}. Revoking interrupts it.`, {
      busy: names,
    });
  }

  const now = core.clock.now();
  // One transaction: from here on nothing this Mac asks is answered.
  core.db.transaction(() => {
    setDesiredCapacity(core.db, host.id, { enabled: false }, operator, now, unfinished().length);
    revokeCredential(core.db, host.id, now, "revoked");
    for (const runner of unfinished()) {
      // A launch never claimed has nothing in GitHub and no container.
      const never = runner.launchClaimedAt === null;
      transition(core.db, runner.id, ACTIVE_STATES, "failed", now, {
        patch: { stateReason: REASON, ...(never ? { containerRemoved: true, registrationRetired: true } : {}) },
        event: "failed",
        detail: { reason: REASON },
      });
    }
    appendHostEvent(core.db, host.id, "revoked", now, { by: operator, hadBusy: busy.length });
  })();
  core.log.warn("host_revoked", { hostId: host.id, hadBusy: busy.length });
  for (const runner of busy) {
    // Recorded after the fact: the state no longer says it was busy.
    updateRunner(core.db, runner.id, { jobInterruptedAt: now, interruptionCause: "revoked" }, now);
    logState(core, runner.id);
  }
  core.sent.clear();
  core.bus.publish();

  for (const runner of busy) await lookForJob(core, runner.id);
  await retryRevocations(core);
  core.kick();
}

/** Already marked as interrupted; this finds out which run it was, and whether it had in fact finished. */
async function lookForJob(core: Core, runnerId: string): Promise<void> {
  let runner = getRunner(core.db, runnerId)!;
  if (runner.jobConclusion === null) runner = await correlateJob(core, runnerId);
  if (runner.jobConclusion === "success") {
    updateRunner(core.db, runnerId, { jobInterruptedAt: null, interruptionCause: null }, core.clock.now());
  } else appendRunnerEvent(core.db, runnerId, "job_interrupted", runner.jobInterruptedAt!, { cause: "revoked" });
  core.bus.publish();
}

/** Withdraws what revoked Macs still have registered. One GitHub calls busy is asked about again later. */
export async function retryRevocations(core: Core): Promise<void> {
  for (const host of listRevokedHosts(core.db)) {
    for (const runner of listHostRunners(core.db, host.id)) {
      if (!isTerminal(runner.state) || runner.registrationRetired === true || runner.launchClaimedAt === null) continue;
      const key = `revoke:${runner.id}`;
      const tried = core.sent.get(key);
      if (tried !== undefined && core.clock.now() - tried < REVOKE_RETRY_MS) continue;
      core.sent.set(key, core.clock.now());
      try {
        const repo = repoName(core, runner);
        const githubId = runner.githubRunnerId ?? (await core.github.findRunnerId(repo, runner.name));
        if (githubId !== null && (await core.github.retireIdleRunner(repo, githubId)) === "busy") continue;
      } catch (error) {
        core.log.warn("retirement", { runnerId: runner.id, outcome: "unknown", error: errorMessage(error) });
        continue;
      }
      const now = core.clock.now();
      updateRunner(core.db, runner.id, { registrationRetired: true }, now);
      appendRunnerEvent(core.db, runner.id, "cleanup_registration", now, { retired: true });
      core.bus.publish();
    }
  }
}
