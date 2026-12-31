/**
 * "As Running Man left it" (011, contracts/scale-set-session.md §3): what is read before a scale set is listened
 * to, every minute while it is, and again at every claim, immediately before a one-job configuration is asked for.
 *
 * Three outcomes, kept apart. `ok`: everything reads as recorded. `held`: something differs — the scale set is
 * held and stays held until a person acts, or (for the organization's own state) until GitHub reads as recorded
 * again. `unknown`: GitHub did not answer or is limiting requests — nothing is started on an answer nobody
 * gave, and nothing is held either: a rate limit on one account is not a difference.
 */
import { getScaleSet, type ScaleSet } from "../db/scale-sets";
import { getTarget } from "../db/targets";
import type { Core } from "./context";
import { holdScaleSet, placeOfScaleSet } from "./scale-sets";
import { GROUP_FRESH_MS, GROUP_WATCH_MS, readGroup, targetStatus } from "./targets";

export type GuardResult =
  | { ok: true }
  /** `stored`: written on the scale set, cleared by a person. Otherwise it is the organization's own state and clears with it. */
  | { ok: false; kind: "held"; code: string; detail: string; stored: boolean }
  | { ok: false; kind: "unknown"; detail: string };

/** How often a listening scale set's guards are read. */
export const GUARD_EVERY_MS = 60_000;

const sameLabels = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

/**
 * Reads every guard now. `fresh` is for a claim: the runner group is then read again unless it was read in the
 * last ten seconds, as for any registration. Holds the scale set where a difference is one a person must end.
 */
export async function checkGuards(core: Core, setId: string, fresh: boolean): Promise<GuardResult> {
  const port = core.scaleSetPort;
  const set = getScaleSet(core.db, setId);
  if (!port || !set || set.removedAt !== null) return { ok: false, kind: "held", code: "removed", detail: "The scale set was removed.", stored: false };
  if (set.holdCode !== null) return { ok: false, kind: "held", code: set.holdCode, detail: set.holdDetail ?? "", stored: true };
  const found = placeOfScaleSet(core, set);
  if (!found || set.githubId === null) return { ok: false, kind: "held", code: "no_runner_group", detail: "The organization has no runner group.", stored: false };
  const held = (code: string, detail: string): GuardResult => {
    holdScaleSet(core, set, code, detail);
    return { ok: false, kind: "held", code, detail, stored: true };
  };

  // The App, the installation, the runner group and its members: the reads 0.7.0 makes for any registration there.
  let asWritten: boolean;
  try {
    asWritten = await readGroup(core, found.target.id, fresh ? GROUP_FRESH_MS : GROUP_WATCH_MS);
  } catch {
    return { ok: false, kind: "unknown", detail: "The runner group could not be read." };
  }
  const target = getTarget(core.db, found.target.id)!;
  const of = targetStatus(core, target);
  if (of.state === "checking" || of.state === "unreachable") return { ok: false, kind: "unknown", detail: "GitHub has not answered for this organization." };
  if (!asWritten || !of.serving) {
    return { ok: false, kind: "held", code: of.state, detail: of.detail ?? `The organization is ${of.state.replace(/_/g, " ")}.`, stored: false };
  }

  // The scale set itself, by the id recorded when Running Man created it.
  const now = await port.getScaleSet(found.place, set.githubId);
  if (!now.ok) return unanswered(core, set, now.failure);
  if (now.value === null) return held("scale_set_gone", "GitHub no longer has it.");
  const { written } = set;
  if (now.value.name !== written.name) return held("scale_set_changed", "Its name was changed.");
  if (now.value.runnerGroupId !== written.runnerGroupId) return held("scale_set_changed", "It was moved to another runner group.");
  if (!sameLabels(now.value.labels, written.labels)) return held("scale_set_changed", "Its labels were changed.");

  // The group's identity: the name the target records must still be this one group, under the id written at creation.
  const group = await port.findRunnerGroupId(found.place, target.runnerGroupName ?? "");
  if (!group.ok && group.failure !== "conflict") return unanswered(core, set, group.failure);
  if (!group.ok) return held("group_identity", `More than one runner group is called ${target.runnerGroupName}.`);
  if (group.value !== written.runnerGroupId || group.value !== target.runnerGroupId) return held("group_identity", `The runner group ${target.runnerGroupName} is not the one recorded.`);
  return { ok: true };
}

/** GitHub did not answer, refused, or answered something this release cannot read. Only the last holds, and only this set. */
function unanswered(core: Core, set: ScaleSet, failure: string): GuardResult {
  if (failure === "unexpected") {
    holdScaleSet(core, set, "not_understood", "An answer about the scale set could not be read.");
    return { ok: false, kind: "held", code: "not_understood", detail: "An answer about the scale set could not be read.", stored: true };
  }
  return { ok: false, kind: "unknown", detail: `GitHub did not answer (${failure.replace(/_/g, " ")}).` };
}

/** The guards as last read, read again when that was more than a minute ago. For the loop; a claim always reads. */
export async function guardsPass(core: Core, setId: string): Promise<boolean> {
  const last = core.scaleSets.guards.get(setId);
  const now = core.clock.now();
  if (last && now - last.at < GUARD_EVERY_MS) return last.ok;
  const result = await checkGuards(core, setId, false);
  core.scaleSets.guards.set(setId, { at: core.clock.now(), ok: result.ok });
  return result.ok;
}
