/**
 * Which command, if any, the paired Mac should get next. Derived from saved
 * columns and the inventory the Mac reported, so a restart loses nothing
 * (research R7). Removing things comes before starting things.
 */
import { effectiveCapacity } from "../../shared/capacity";
import type { InventoryEntry, PollResponse } from "../../shared/protocol";
import { CHECK_RESEND_MS } from "../../shared/recovery";
import { supportsReconcile } from "../../shared/version";
import { getCapacity } from "../db/capacity";
import { listRunnerEvents } from "../db/events";
import { getHost, type Host } from "../db/hosts";
import { getRunner, isTerminal, listActiveRunners, listSlotRunners, transition, type Runner } from "../db/runners";
import { getSettings } from "../db/settings";
import type { Core } from "./context";
import { logState } from "./lifecycle";
import { launchGate } from "./reconcile";

/** A Mac still polling this long after a command was sent did not get it. Repeating these is harmless. */
const RESEND_MS = 10_000;

function once(core: Core, command: "stop" | "retire" | "cleanup", runnerId: string): PollResponse | null {
  const now = core.clock.now();
  const key = `${command}:${runnerId}`;
  const sentAt = core.sent.get(key);
  if (sentAt !== undefined && now - sentAt < RESEND_MS) return null;
  core.sent.set(key, now);
  return { command, runnerId };
}

const hasExited = (core: Core, runnerId: string) =>
  listRunnerEvents(core.db, runnerId).some((event) => event.type === "container_exited");

function stopCommand(core: Core, host: Host, active: Runner[], inventory: InventoryEntry[]): PollResponse | null {
  for (const runner of active) {
    if (runner.stopRequestedAt === null || hasExited(core, runner.id)) continue;
    const command = once(core, "stop", runner.id);
    if (command) return command;
  }
  // Something still running, or still being prepared, for a runner the server has
  // already ended. A held poll describes the past, so it may have gone since.
  for (const entry of inventory) {
    const stale = getRunner(core.db, entry.runnerId);
    if (!stale || stale.hostId !== host.id || !isTerminal(stale.state)) continue;
    const running = entry.container === "running" && stale.containerRemoved !== true && !hasExited(core, stale.id);
    const preparing = entry.container === "absent" && stale.launchClaimedAt === null;
    if (!running && !preparing) continue;
    const command = once(core, "stop", stale.id);
    if (command) return command;
  }
  return null;
}

function retireCommand(core: Core, host: Host, active: Runner[]): PollResponse | null {
  for (const runner of active) {
    if (runner.retireRequestedAt === null || runner.registrationRetired !== true || hasExited(core, runner.id)) continue;
    // A 002 worker does not know `retire`. GitHub has let the registration go, so no job can be on it.
    const command = once(core, host.maxRunners === null ? "stop" : "retire", runner.id);
    if (command) return command;
  }
  return null;
}

function cleanupCommand(core: Core, host: Host): PollResponse | null {
  for (const runner of listSlotRunners(core.db, host.id)) {
    if (runner.cleanupRequestedAt === null || runner.containerRemoved === true) continue;
    const command = once(core, "cleanup", runner.id);
    if (command) return command;
  }
  return null;
}

/** A preflight that is wanted and has not been answered. */
function checkCommand(core: Core, host: Host): PollResponse | null {
  const now = core.clock.now();
  if (host.checkRequestedAt === null || now < host.checkRequestedAt) return null;
  if (!supportsReconcile(host.workerVersion) || host.reconcileState !== "complete") return null;
  const key = `check:${host.id}`;
  const sentAt = core.sent.get(key);
  if (sentAt !== undefined && now - sentAt < CHECK_RESEND_MS) return null;
  core.sent.set(key, now);
  return { command: "check", imageRef: getSettings(core.db).runnerImage };
}

function startCommand(core: Core, host: Host, active: Runner[]): PollResponse | null {
  if (launchGate(core, host) !== null) return null;
  const capacity = getCapacity(core.db, host.id);
  if (!capacity.enabled && capacity.drainRequestedAt !== null) return null;
  // A pool never started still delivers a runner that was under way at the upgrade.
  if (capacity.enabled) {
    const allowed = effectiveCapacity(true, capacity.target, host.maxRunners);
    if (listSlotRunners(core.db, host.id).length > allowed) return null;
  }
  for (const runner of active) {
    if (runner.state !== "requested" || core.clock.now() >= runner.launchExpiresAt) continue;
    // The guarded transition is what makes `start` deliverable only once.
    if (!transition(core.db, runner.id, ["requested"], "verifying", core.clock.now())) continue;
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
  return null;
}

export function nextCommand(core: Core, pairedHost: Host, inventory: InventoryEntry[]): PollResponse {
  // Read again: the Mac's limit may have changed while the poll was held.
  const host = getHost(core.db, pairedHost.id)!;
  const active = listActiveRunners(core.db, host.id);
  return (
    stopCommand(core, host, active, inventory) ??
    retireCommand(core, host, active) ??
    cleanupCommand(core, host) ??
    checkCommand(core, host) ??
    startCommand(core, host, active) ?? { command: "none" }
  );
}
