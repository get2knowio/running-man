/** Which command, if any, the paired Mac should get next. */
import type { PollRequest, PollResponse } from "../../shared/protocol";
import { listRunnerEvents } from "../db/events";
import type { Host } from "../db/hosts";
import { getActiveRunner, getRunner, isTerminal, transition } from "../db/runners";
import type { Core } from "./context";
import { logState } from "./lifecycle";

/** A Mac still polling this long after its stop was sent did not get it. Repeating a stop is harmless. */
const STOP_RESEND_MS = 10_000;

function stopOnce(core: Core, runnerId: string): PollResponse | null {
  const now = core.clock.now();
  const sentAt = core.commands.stopsDelivered.get(runnerId);
  if (sentAt !== undefined && now - sentAt < STOP_RESEND_MS) return null;
  core.commands.stopsDelivered.set(runnerId, now);
  return { command: "stop", runnerId };
}

export function nextCommand(core: Core, host: Host, active: PollRequest["active"]): PollResponse {
  const runner = getActiveRunner(core.db);

  if (runner && runner.hostId === host.id) {
    if (runner.state === "requested" && core.clock.now() < runner.launchExpiresAt) {
      // The guarded transition is what makes `start` deliverable only once.
      if (transition(core.db, runner.id, ["requested"], "verifying", core.clock.now())) {
        logState(core, runner.id);
        core.bus.publish();
        return {
          command: "start",
          runner: {
            id: runner.id,
            name: runner.name,
            launchId: runner.launchId,
            launchExpiresAt: runner.launchExpiresAt,
            imageRef: runner.imageRef,
            labels: runner.labels,
          },
        };
      }
    }
    if (runner.stopRequestedAt !== null) {
      const stop = stopOnce(core, runner.id);
      if (stop) return stop;
    }
  }

  // A container still running for a runner the server has already ended. A held
  // poll describes the past, so its container may have exited since.
  if (active?.container === "running") {
    const stale = getRunner(core.db, active.runnerId);
    if (
      stale &&
      stale.hostId === host.id &&
      isTerminal(stale.state) &&
      !listRunnerEvents(core.db, stale.id).some((event) => event.type === "container_exited")
    ) {
      const stop = stopOnce(core, stale.id);
      if (stop) return stop;
    }
  }

  for (const runnerId of core.commands.cleanups) {
    const pending = getRunner(core.db, runnerId);
    if (pending && pending.hostId !== host.id) continue;
    core.commands.cleanups.delete(runnerId);
    if (pending) return { command: "cleanup", runnerId };
  }

  return { command: "none" };
}
