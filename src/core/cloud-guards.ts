/**
 * What keeps a cloud destination from being left on by accident: the reading every
 * minute, the switch-back time, and the budget action (FR-028 to FR-033, FR-043).
 * Called on every reconciler tick, after the pool logic and apart from it.
 */
import { READ_EVERY_MS } from "../../shared/cloud";
import { appendCloudEvent } from "../db/cloud-events";
import { getCloudSettings, writeCloud } from "../db/cloud";
import { pruneJobs } from "../db/jobs";
import { pruneReadings, setMark } from "../db/usage";
import { periodOf } from "../../shared/spend";
import type { Core } from "./context";
import { connectedRepo, lastKnownState, readVariable, switchBackNow } from "./cloud-switch";
import { heartbeatTick } from "./heartbeat";
import { refreshInstallations } from "./installations";
import { observeJobs } from "./job-observer";
import { errorMessage } from "./log";
import { poolFacts } from "./snapshot";
import { evaluateSpend, noteCountingWidened, readUsage, settleCountingWidened } from "./spend";
import { listServed } from "../db/targets";

/** A failed switch-back is tried again no sooner than this, doubling to the longest wait. */
export const RETRY_MIN_MS = 15_000;
export const RETRY_MAX_MS = 60_000;
const INSTALLATIONS_EVERY_MS = 10 * 60_000;
const MAINTAIN_EVERY_MS = 24 * 60 * 60_000;

async function read(core: Core): Promise<void> {
  const now = core.clock.now();
  const settings = getCloudSettings(core.db);
  const runtime = core.cloud;
  // After a start nothing is known of the repository, and a reading stored by the process before would be shown as where
  // new jobs go until the variable is next asked for (0.8.2). The repository is asked about first, at most once a minute
  // until it answers: a pool that is started asks the same in its own step, and keeps the answer current from then on.
  if (settings.goodAt !== null && core.access.current().accessOk === null) await core.access.watch();
  // A token says what was granted when it was issued: while writing is not allowed, ask for a new one each minute.
  const askAfresh = settings.readingAccess !== "write" || settings.readingError === "permission";
  if (settings.readingAccess === "none" || settings.readingAccess === "unknown") {
    if (runtime.accessAskedAt !== null && now - runtime.accessAskedAt < READ_EVERY_MS) return;
  } else if (settings.readingAt !== null && now - settings.readingAt < READ_EVERY_MS) return;
  runtime.accessAskedAt = now;
  await readVariable(core, { refresh: askAfresh });
}

/** A due switch-back time: DELETE and read back, if the state is not own runners. */
async function switchBackIfDue(core: Core): Promise<void> {
  const now = core.clock.now();
  const settings = getCloudSettings(core.db);
  const state = lastKnownState(core, settings);
  if (settings.switchBackAt === null || now < settings.switchBackAt || !state || state.kind === "own") return;
  if (settings.switchBackNextTryAt !== null && now < settings.switchBackNextTryAt) return;
  const outcome = await switchBackNow(core, "timer");
  if (outcome === "done" || outcome === "already_own") return;
  const runtime = core.cloud;
  runtime.switchBackRetryMs = Math.min(RETRY_MAX_MS, Math.max(RETRY_MIN_MS, runtime.switchBackRetryMs * 2));
  const at = core.clock.now();
  writeCloud(core.db, { switchBackOverdueSince: settings.switchBackOverdueSince ?? at, switchBackNextTryAt: at + runtime.switchBackRetryMs });
  if (settings.switchBackOverdueSince === null) {
    appendCloudEvent(core.db, {
      at,
      type: "auto_switch_back",
      cause: "timer",
      detail: { outcome: "overdue", reason: outcome === "no_access" ? "no_write_access" : "github_did_not_confirm", dueAt: settings.switchBackAt },
    });
    core.log.warn("cloud_switch_back_overdue", { reason: outcome });
    core.bus.publish();
  }
}

/**
 * Thresholds are recorded as they are crossed; the action fires once per budget per period. A budget held because
 * counting every repository is what reached it is passed over (`countingHolds`): any other budget that is due acts.
 */
async function budgetAction(core: Core): Promise<void> {
  const evaluation = evaluateSpend(core);
  const act = evaluation.act;
  if (!act) {
    core.cloud.budgetBlocked = null;
    return;
  }
  // The switch is the first repository's variable. With no such repository connected there is nothing to delete and
  // nobody to ask: it is said once, in the log, and not tried again on every tick. The warning on the page says the same.
  if (!connectedRepo(core)) {
    if (core.cloud.budgetBlocked !== act.budget) {
      core.cloud.budgetBlocked = act.budget;
      core.log.warn("cloud_budget_action_blocked", { budget: act.budget === "total" ? "total" : "destination", reason: "no_repository_connected" });
    }
    return;
  }
  core.cloud.budgetBlocked = null;
  const now = core.clock.now();
  if (now < core.cloud.budgetRetryAt) return;
  const outcome = await switchBackNow(core, "budget", act);
  if (outcome === "done") {
    setMark(core.db, { period: periodOf(now), budget: act.budget, mark: "action", at: core.clock.now(), figureMicros: act.figureMicros, basis: act.basis });
    core.log.warn("cloud_budget_switch_back", { budget: act.budget === "total" ? "total" : "destination", basis: act.basis });
    core.bus.publish();
    return;
  }
  if (outcome !== "already_own") core.cloud.budgetRetryAt = now + RETRY_MIN_MS;
}

function maintain(core: Core): void {
  const now = core.clock.now();
  if (core.cloud.maintainedAt !== null && now - core.cloud.maintainedAt < MAINTAIN_EVERY_MS) return;
  core.cloud.maintainedAt = now;
  pruneReadings(core.db, now);
  pruneJobs(core.db, now);
}

/** One step of everything 006 does on its own. A failure of one part does not stop the others. */
export async function cloudTick(core: Core): Promise<void> {
  // It runs for whatever is served (014 increment B): a first repository that is missing, or whose App is not
  // installed, no longer stops the others from being looked at. The switch itself still acts on the first one only,
  // and each step that needs it does nothing without it.
  if (!connectedRepo(core) && listServed(core.db).length === 0) return;
  try {
    noteCountingWidened(core);
  } catch (error) {
    core.log.error("cloud_tick_failed", { step: "counting", error: errorMessage(error) });
  }
  const steps: Array<[string, () => Promise<void> | void]> = [
    [
      "installations",
      async () => {
        const cached = core.cloud.installations;
        if (!cached || core.clock.now() - cached.at >= INSTALLATIONS_EVERY_MS) await refreshInstallations(core, true);
      },
    ],
    // The switch is the first repository's: without it there is no variable to read and nothing to switch back.
    ["read", () => (connectedRepo(core) ? read(core) : undefined)],
    ["switch_back", () => (connectedRepo(core) ? switchBackIfDue(core) : undefined)],
    ["observe", () => observeJobs(core)],
    ["usage", () => readUsage(core)],
    [
      "budget",
      () => {
        // After the look, and before the budgets are compared: the record that every repository is counted waits for
        // each one's first complete look. Not a step of its own: it asks nobody and waits for nothing.
        try {
          settleCountingWidened(core);
        } catch (error) {
          core.log.error("cloud_tick_failed", { step: "counting", error: errorMessage(error) });
        }
        return budgetAction(core);
      },
    ],
    // The availability heartbeat: last, with the pool as this tick left it.
    ["heartbeat", () => heartbeatTick(core, () => poolFacts(core))],
    ["maintain", () => maintain(core)],
  ];
  for (const [step, run] of steps) {
    try {
      await run();
    } catch (error) {
      core.log.error("cloud_tick_failed", { step, error: errorMessage(error) });
    }
  }
}
