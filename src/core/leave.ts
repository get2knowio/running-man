/**
 * A host removing itself (009, research R10): the worker's `remove` asks, with the host's own
 * credential, to be drained and then unpaired. It can ask for nothing about another host.
 */
import type { LeaveDrainResponse, LeaveRequest, LeaveUnpairResponse } from "../../shared/protocol";
import { appendHostEvent } from "../db/host-events";
import { getActiveHost, revokeHost as revokeCredential } from "../db/hosts";
import { isTerminal, listHostRunners } from "../db/runners";
import { setHostDraining } from "./capacity";
import { AppError, type Core } from "./context";
import { revokeHost } from "./revoke";

/** Who a change made this way is recorded as made by. */
export const leavingActor = (hostId: string) => `host:${hostId}`;

export async function leave(core: Core, hostId: string, request: LeaveRequest): Promise<LeaveDrainResponse | LeaveUnpairResponse> {
  const host = getActiveHost(core.db, hostId);
  if (!host) throw new AppError(404, "host_not_found", "No such host.");
  const unfinished = () => listHostRunners(core.db, host.id).filter((runner) => !isTerminal(runner.state));
  if (request.action === "drain") {
    if (setHostDraining(core, leavingActor(host.id), host.id, true)) {
      appendHostEvent(core.db, host.id, "leaving", core.clock.now(), {});
      core.log.info("host_leaving", { hostId: host.id });
      core.bus.publish();
      core.kick();
    }
    const runners = unfinished();
    return { runners: runners.length, busy: runners.filter((runner) => runner.state === "busy").map((runner) => ({ runnerName: runner.name, jobUrl: runner.jobUrl })) };
  }
  const left = unfinished();
  if (left.length > 0 && !request.force) {
    throw new AppError(409, "not_drained", `This host still holds ${left.length} runner(s). Ask to drain first, or confirm on the machine that their jobs may end.`);
  }
  if (left.length > 0) {
    // What the operator confirmed on the machine, job by job: the same as Revoke in the dashboard.
    await revokeHost(core, leavingActor(host.id), host.id, { confirmBusy: true });
  } else {
    const now = core.clock.now();
    revokeCredential(core.db, host.id, now);
    appendHostEvent(core.db, host.id, "left", now, {});
    core.log.info("host_unpaired", { hostId: host.id, by: "host" });
    core.bus.publish();
  }
  return { unpaired: true };
}
