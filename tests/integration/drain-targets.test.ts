/**
 * A drain of a host whose runners belong to several targets is confirmed by each target's own listing
 * (spec 010, story 3 scenario 4). SIMULATED against stand-in workers and a fake GitHub.
 */
import { describe, expect, test } from "bun:test";
import { getRunner } from "../../src/db/runners";
import { setCapacity } from "../support";
import { ACME, ALICE, fleet, serve, severalAccounts, state, targetOf } from "../targets-support";

const MIN = 60_000;

/** One host holding one idle runner of the organization and one of the person's repository, and none of the primary repository. */
async function twoTargetsOnOneHost() {
  const world = await severalAccounts();
  const { h } = world;
  expect((await serve(h, [{ installationId: ACME, repoId: 21 }, { installationId: ALICE, repoId: 31 }])).status).toBe(200);
  // The primary repository takes no slot here: every runner of the host is of another target.
  expect((await h.operator("PUT", `/api/targets/${targetOf(h, "octo").id}`, { paused: true })).status).toBe(200);
  const hosts = fleet(h, 2);
  const [host] = await hosts.pair(["linux-arm64"], 2);
  await hosts.pass(3 * MIN);
  const runners = h.db.query<{ id: string; target_id: string }, []>("SELECT id, target_id FROM runners WHERE ended_at IS NULL").all();
  const of = (account: string) => runners.find((runner) => runner.target_id === targetOf(h, account).id)!.id;
  expect(runners).toHaveLength(2);
  const capacity = async () => (await state(h)).hosts.find((entry) => entry.id === host!.hostId)!.offerings[0]!.capacity!;
  return { ...world, hosts, host: host!, acme: of("acme"), alice: of("alice"), capacity };
}

describe("draining a host whose runners are all of targets other than the primary repository", () => {
  test("is confirmed only when each runner is gone from its own target's listing: one GitHub still lists holds it, is asked about again, and then it is drained", async () => {
    const { h, hosts, host, acme, alice, capacity } = await twoTargetsOnOneHost();
    // GitHub says the person's runner was withdrawn and goes on listing it, as it does while an App's access is in doubt.
    const retire = h.github.retireIdleRunner.bind(h.github);
    h.github.retireIdleRunner = async (where, runnerId) => (typeof where !== "string" && where.installationId === ALICE ? "retired" : retire(where, runnerId));
    h.github.failing.add("deleteRunner");
    expect((await setCapacity(h, { enabled: false }, host.hostId)).status).toBe(200);
    await hosts.pass(2 * MIN);

    // Both containers are gone and both registrations were recorded as removed; the organization's is in fact gone.
    expect(getRunner(h.db, acme)).toMatchObject({ state: "finished", containerRemoved: true, registrationRetired: true });
    expect(getRunner(h.db, alice)).toMatchObject({ state: "finished", containerRemoved: true });
    expect([...h.github.runners.values()].map((runner) => runner.repoFullName)).toEqual(["alice/dotfiles"]);
    // Not drained: the person's own listing still has the runner, and that is what is said.
    const held = await capacity();
    expect(held.status).not.toBe("drained");
    expect(held.drainedConfirmedAt).toBeNull();
    expect(getRunner(h.db, alice)!.registrationRetired).toBe(false);
    expect(held.waitingFor).toContain("GitHub to remove a runner registration");

    // GitHub lets it go: the next listing of that target no longer has it, and the drain is confirmed.
    h.github.failing.clear();
    await hosts.pass(MIN);
    expect(h.github.runners.size).toBe(0);
    const drained = await capacity();
    expect(drained.status).toBe("drained");
    expect(drained.drainedConfirmedAt).not.toBeNull();
  });

  test("a target GitHub does not answer for leaves the drain unconfirmed and says for which account; once it answers, the drain is confirmed", async () => {
    const { h, hosts, host, acme, alice, capacity } = await twoTargetsOnOneHost();
    expect((await setCapacity(h, { enabled: false }, host.hostId)).status).toBe(200);
    await h.reconciler.tick();
    // Both were withdrawn at GitHub; then GitHub stops answering for the person's account before anything is confirmed.
    expect(getRunner(h.db, acme)!.registrationRetired).toBe(true);
    expect(getRunner(h.db, alice)!.registrationRetired).toBe(true);
    h.github.unreachableFor.add(ALICE);
    await hosts.pass(5 * MIN);

    for (const id of [acme, alice]) expect(getRunner(h.db, id)).toMatchObject({ state: "finished", containerRemoved: true, registrationRetired: true });
    const held = await capacity();
    expect(held.status).not.toBe("drained");
    expect(held.drainedConfirmedAt).toBeNull();
    expect(held.waitingFor).toEqual(["GitHub to answer for alice: until it does, its runners are not confirmed gone"]);

    h.github.unreachableFor.delete(ALICE);
    await hosts.pass(MIN);
    const drained = await capacity();
    expect(drained.status).toBe("drained");
    expect(drained.waitingFor).toEqual([]);
  });

  test("a host with runners of the primary repository and of another target needs both listings", async () => {
    const world = await severalAccounts();
    const { h } = world;
    expect((await serve(h, [{ installationId: ALICE, repoId: 31 }])).status).toBe(200);
    const hosts = fleet(h, 2);
    const [host] = await hosts.pair(["linux-arm64"], 2);
    await hosts.pass(3 * MIN);
    const capacity = async () => (await state(h)).hosts.find((entry) => entry.id === host!.hostId)!.offerings[0]!.capacity!;
    expect((await setCapacity(h, { enabled: false }, host!.hostId)).status).toBe(200);
    await h.reconciler.tick();
    h.github.unreachableFor.add(ALICE);
    await hosts.pass(5 * MIN);
    expect((await capacity()).status).not.toBe("drained");
    expect((await capacity()).waitingFor).toEqual(["GitHub to answer for alice: until it does, its runners are not confirmed gone"]);
    h.github.unreachableFor.delete(ALICE);
    await hosts.pass(MIN);
    expect((await capacity()).status).toBe("drained");
  });
});
