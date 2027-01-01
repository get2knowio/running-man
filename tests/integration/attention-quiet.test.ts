/**
 * #302, the owner's decision of 2027-01-01: a job that waits only because its scale set's own slot is busy is said
 * at the top of the home page, and is not something that needs a look. The live run of that day is played here:
 * one host, the organization's idle standing runner on one slot, the scale set's one slot busy with a job, and a
 * second job that names the scale set. Then each condition of `waitsBehindOwnSlot` is made false in turn, on the
 * facts the page was built from: each brings the warning back.
 *
 * SIMULATED: it shows what the logic does, and nothing about GitHub. Time is the harness's clock, moved by hand.
 */
import { describe, expect, test } from "bun:test";
import type { AttentionEntry, RunnerView, ScaleSetView, Snapshot } from "../../shared/snapshot";
import { landscapeView, waitQuietly, waitsBehindOwnSlot, type LandscapeFacts } from "../../src/core/landscape";
import { finish, NAME, snapshotOf, turn, withScaleSet, type S } from "../scale-set-support";

const MIN = 60_000;

/** One slot for the scale set, busy; a second job that names it has waited `minutes`. */
async function behindItsOwnSlot(minutes = 3) {
  // Three slots: a standing runner of each account, and one left for the scale set.
  const s = await withScaleSet({ maximum: 3 });
  const fake = s.h.github.actions;
  fake.jobRunsMs = null;
  const first = fake.queueJob("acme/api", NAME);
  for (let i = 0; i < 6 && (first.state as string) !== "running"; i++) {
    s.h.clock.advance(5000);
    await turn(s);
  }
  expect(first.state as string).toBe("running");
  const second = fake.queueJob("acme/api", NAME);
  await passes(s, minutes * MIN);
  return { s, first, second };
}

async function passes(s: S, ms: number) {
  for (let left = ms; left > 0; left -= 30_000) {
    s.h.clock.advance(30_000);
    await turn(s);
    await s.f.pass(0);
  }
}

const jobsOf = (snapshot: Snapshot): AttentionEntry[] => snapshot.landscape!.attention.filter((entry) => entry.kind === "job");
const factsOf = (snapshot: Snapshot): LandscapeFacts => ({
  hosts: snapshot.hosts,
  runners: snapshot.runners,
  targets: snapshot.targets!,
  cloud: snapshot.cloud!,
  lastRevocation: snapshot.lastRevocation,
  wanted: snapshot.landscape!.totals.wanted,
  scaleSets: snapshot.scaleSets!,
});
/** The strip's entry for the waiting job, were the scale set or the runners otherwise. */
function entryWith(s: S, snapshot: Snapshot, change: { set?: (set: ScaleSetView) => ScaleSetView; runners?: (runners: RunnerView[]) => RunnerView[] }): AttentionEntry {
  const facts = factsOf(snapshot);
  const entries = landscapeView(s.h.core, {
    ...facts,
    scaleSets: facts.scaleSets!.map((set) => (change.set ? change.set(set) : set)),
    runners: change.runners ? change.runners(facts.runners) : facts.runners,
  }).attention.filter((entry) => entry.kind === "job");
  expect(entries).toHaveLength(1);
  return entries[0]!;
}
const ofSet = (runner: RunnerView) => runner.target?.scaleSet !== undefined;

describe("a job that waits behind its scale set's own busy slot (#302, SIMULATED)", () => {
  test("is said after two minutes, and is not something that needs a look; when the slot frees it runs and the line goes", async () => {
    const { s, first, second } = await behindItsOwnSlot(1);
    // Not yet two minutes: nothing is said.
    expect(jobsOf(await snapshotOf(s.h))).toEqual([]);
    await passes(s, 2 * MIN);
    const snapshot = await snapshotOf(s.h);
    const set = snapshot.scaleSets![0]!;
    // As the live run had it: GitHub does not give the second job while no slot is reported for it.
    expect(second.state as string).toBe("waiting");
    expect(set).toMatchObject({ state: "listening", offer: { state: "no_free_slot" }, place: { waiting: 0, takenBack: 0 }, jobs: { noRunner: { count: 0 } } });
    expect(snapshot.runners.map((runner) => `${runner.target!.account} ${runner.target!.scaleSet ?? "standing"} ${runner.state}`).sort()).toEqual([
      `acme ${NAME} busy`,
      "acme standing waiting",
      "octo standing waiting",
    ]);
    expect(snapshot.landscape!.attention).toEqual([{ kind: "job", ref: s.acme.id, name: "acme/api", line: "1 job waiting, the oldest 3 min", quiet: true }]);
    // The same facts, unchanged, give the same answer: what follows changes one thing at a time.
    expect(entryWith(s, snapshot, {})).toEqual(snapshot.landscape!.attention[0]!);

    await finish(s, first.requestId);
    await passes(s, 30_000);
    expect(second.state as string).toBe("running");
    // Once the repository's queue has been read again.
    await passes(s, 2 * MIN);
    expect((await snapshotOf(s.h)).landscape!.attention).toEqual([]);
  });

  test("needs a look again as soon as one condition is not so", async () => {
    const { s } = await behindItsOwnSlot();
    const snapshot = await snapshotOf(s.h);
    expect(jobsOf(snapshot)).toMatchObject([{ quiet: true }]);
    const loud = (change: Parameters<typeof entryWith>[2]) => {
      const entry = entryWith(s, snapshot, change);
      expect(entry).toMatchObject({ kind: "job", name: "acme/api", line: "1 job waiting, the oldest 3 min" });
      return !("quiet" in entry);
    };
    const late = { count: 1, since: snapshot.landscape!.at - MIN, lastOffer: 0, line: "1 job has been given to this scale set for 1 min with no runner started." };

    // The scale set is not listening.
    for (const state of ["connecting", "unreachable", "held", "paused", "no_host", "not_listening", "taking_over", "removing"] as const) expect(loud({ set: (set) => ({ ...set, state }) })).toBe(true);
    // A job has been given to it with no runner started: that has its own amber entry too, and this one is amber beside it.
    expect(loud({ set: (set) => ({ ...set, jobs: { ...set.jobs, noRunner: late } }) })).toBe(true);
    const both = landscapeView(s.h.core, { ...factsOf(snapshot), scaleSets: snapshot.scaleSets!.map((set) => ({ ...set, jobs: { ...set.jobs, noRunner: late } })) }).attention;
    expect(both.map((entry) => [entry.kind, entry.quiet ?? false])).toEqual([["job", false], ["scale_set", false]]);
    // A job assigned to it waits for a place, or was taken back while it did.
    expect(loud({ set: (set) => ({ ...set, place: { ...set.place, waiting: 1 } }) })).toBe(true);
    expect(loud({ set: (set) => ({ ...set, place: { ...set.place, takenBack: 1 } }) })).toBe(true);
    // It is offered nothing for another reason than full slots, or is on offer and the job still waits.
    for (const state of ["on_offer", "waiting_turn", "owed", null] as const) expect(loud({ set: (set) => ({ ...set, offer: { ...set.offer, state } }) })).toBe(true);
    // Its runner is not busy: starting, or idle with the job still waiting.
    for (const state of ["starting", "waiting"] as const) expect(loud({ runners: (runners) => runners.map((runner) => (ofSet(runner) ? { ...runner, state } : runner)) })).toBe(true);
    // It has no runner at all: nothing of its own holds a slot.
    expect(loud({ runners: (runners) => runners.filter((runner) => !ofSet(runner)) })).toBe(true);
    // Another organization's scale set has a slot of the kind.
    const others = (runners: RunnerView[]) => [...runners, { ...runners.find(ofSet)!, id: "rnr_other", name: "rm-other", target: { id: "tgt_other", account: "bolt", kind: "organization" as const, repository: null, scaleSet: NAME } }];
    expect(loud({ runners: others })).toBe(true);
    // The scale set is another target's: the repository's own target has none that holds a slot.
    expect(loud({ set: (set) => ({ ...set, targetId: "tgt_other" }) })).toBe(true);

    // What does not bring it back: the standing runners, whatever they do, since their slots were never the scale set's.
    expect(loud({ runners: (runners) => runners.map((runner) => (ofSet(runner) ? runner : { ...runner, state: "starting" as const })) })).toBe(false);
    // At its organization's maximum, with its own runner busy: the same wait. Another organization's runner does not count then.
    expect(loud({ set: (set) => ({ ...set, offer: { ...set.offer, state: "account_max" } }) })).toBe(false);
    expect(loud({ set: (set) => ({ ...set, offer: { ...set.offer, state: "account_max" } }), runners: others })).toBe(false);
    expect(loud({ set: (set) => ({ ...set, offer: { ...set.offer, state: "account_max" } }), runners: (runners) => runners.filter((runner) => !ofSet(runner)) })).toBe(true);
  });

  test("a second waiting job of the repository that names no scale set keeps the warning for both", async () => {
    const { s } = await behindItsOwnSlot();
    const snapshot = await snapshotOf(s.h);
    const set = snapshot.scaleSets![0]!;
    const active = snapshot.runners.filter((runner) => runner.endedAt === null);
    expect(waitsBehindOwnSlot(set, active)).toBe(true);
    expect(waitQuietly([[NAME]], set.targetId, [set], active)).toBe(true);
    expect(waitQuietly([[NAME.toUpperCase()], ["self-hosted", NAME]], set.targetId, [set], active)).toBe(true);
    expect(waitQuietly([[NAME], ["self-hosted", "linux", "ARM64"]], set.targetId, [set], active)).toBe(false);
    expect(waitQuietly([], set.targetId, [set], active)).toBe(false);
    expect(waitQuietly([[NAME]], "tgt_other", [set], active)).toBe(false);
    expect(waitQuietly([[NAME]], set.targetId, [], active)).toBe(false);
  });
});
