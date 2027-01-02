/**
 * What a kind's card compares "ready" with (issue #323): the standing runners that what is served asks for, by
 * the maximum of each repository or organization — not the slots the kind may hold on the host. REPORTED by the
 * operator on 2027-01-01 and 02 (not verified by us): with a maximum of 1 and a host limit of 2 the card read
 * "Starting - 1 of 2 ready" for as long as anybody looked, with nothing stuck. SIMULATED here.
 */
import { describe, expect, test } from "bun:test";
import { finish, NAME, snapshotOf, turn, withScaleSet } from "../scale-set-support";
import { targetOf } from "../targets-support";

const capacityOf = async (s: Awaited<ReturnType<typeof withScaleSet>>) => (await snapshotOf(s.h)).hosts[0]!.offerings.find((offering) => offering.capacity !== null)!.capacity!;

describe("a pool that is full at what is served asks for is idle, not starting (SIMULATED)", () => {
  test("two targets with a maximum of 1 each on three slots: idle with 2 ready, the third slot said to be free for a scale set's job; it settles as confirmed", async () => {
    const s = await withScaleSet({ maximum: 3 });
    // The host reports again, later than the capacity was set.
    s.h.clock.advance(5_000);
    await turn(s, 3);
    const idle = await capacityOf(s);
    expect(idle).toMatchObject({ status: "idle", target: 3, effective: 3, asked: 2, actual: { starting: 0, idle: 2, busy: 0 }, agreement: "confirmed" });
    expect(idle.sentence).toBe("Idle — 2 ready. What is served asks for 2 of the 3 wanted here, by the maximum of each repository or organization: the other slot is left free for a scale set's job, and nothing more is started.");
    expect(idle.hold).toBeNull();
    // The totals say the same: two runners, and two wanted — not "2 of 3 runners wanted".
    const whole = await snapshotOf(s.h);
    expect(whole.pool.runners).toEqual({ wanted: 2, idle: 2, busy: 0 });
    expect(whole.landscape!.totals).toMatchObject({ runners: 2, wanted: 2 });
    // A scale set's job takes the free slot: busy is said as before, and what the host lists (three) still agrees.
    s.h.github.actions.jobRunsMs = null;
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    await turn(s, 3);
    const busy = await capacityOf(s);
    expect(busy).toMatchObject({ status: "busy", sentence: "Busy — 1 of 3 running a job.", asked: 2, agreement: "confirmed" });
    await finish(s, job.requestId);
    await turn(s, 3);
    expect(await capacityOf(s)).toMatchObject({ status: "idle", asked: 2 });
    // A maximum taken away: the target asks for all there is, and the card says so in the words it always had.
    expect((await s.h.operator("PUT", `/api/targets/${targetOf(s.h, "octo").id}`, { max: null })).status).toBe(200);
    const starting = await capacityOf(s);
    expect(starting.asked).toBeUndefined();
    expect(starting).toMatchObject({ status: "starting", sentence: "Starting — 2 of 3 ready." });
    await turn(s, 3);
    expect(await capacityOf(s)).toMatchObject({ status: "idle", sentence: "Idle — 3 ready.", agreement: "confirmed" });
  });
});
