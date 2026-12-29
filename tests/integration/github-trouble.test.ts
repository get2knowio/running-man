/**
 * What is asked of a GitHub that refuses a place or does not answer, and how soon its return is noticed.
 * SIMULATED against stand-in workers, a fake GitHub and a manual clock: requests and log lines are counted
 * over simulated time, and nothing here says what GitHub does.
 */
import { describe, expect, test } from "bun:test";
import { WITHDRAW_RETRY_MS } from "../../src/core/capacity";
import { LIST_LOG_EVERY_MS, LIST_RETRY_MAX_MS, LIST_UNREACHABLE_MAX_MS } from "../../src/core/listing";
import { TICK_MS } from "../../src/core/reconciler";
import { getRunner } from "../../src/db/runners";
import type { Where } from "../../src/github/client";
import { bringUp, claim, enable, pollMac, ready, report, setCapacity, type Harness } from "../support";
import { ACME, ALICE, fleet, serve, severalAccounts, targetOf } from "../targets-support";

const MIN = 60_000;
const HOUR = 60 * MIN;
const notFound = () => Object.assign(new Error("Not Found"), { status: 404 });
const noAnswer = () => Object.assign(new Error("connect ETIMEDOUT"), { status: 500 });

/** Counts what is asked about runners, and answers with `trouble()` for the places it names while it is set. */
function meter(h: Harness) {
  const counts = { list: 0, retire: 0 };
  let trouble: { error: () => Error; at: (where: Where) => boolean } | null = null;
  const list = h.github.listRunners.bind(h.github);
  const retire = h.github.retireIdleRunner.bind(h.github);
  h.github.listRunners = async (where) => {
    counts.list++;
    if (trouble?.at(where)) throw trouble.error();
    return list(where);
  };
  h.github.retireIdleRunner = async (where, runnerId) => {
    counts.retire++;
    if (trouble?.at(where)) throw trouble.error();
    return retire(where, runnerId);
  };
  return {
    counts,
    begin: (error: () => Error, at: (where: Where) => boolean = () => true) => (trouble = { error, at }),
    end: () => (trouble = null),
  };
}

/** One host with a full pool of two idle runners of the one connected repository. */
async function idlePair() {
  const context = await ready();
  await enable(context.h, context.token, 2);
  const up = await bringUp(context.h, context.token, 2);
  return { ...context, ids: up.map((runner) => runner.id) };
}

/** Time passes in reconciler ticks while the host keeps polling. */
async function elapse(h: Harness, token: string, ms: number, running: string[], maxRunners = 2) {
  for (let passed = 0; passed < ms; passed += TICK_MS) {
    h.clock.advance(TICK_MS);
    if (passed % 30_000 === 0) await pollMac(h, token, maxRunners, running);
    await h.reconciler.tick();
  }
}

describe("withdrawing runners at a place GitHub refuses or does not answer for", () => {
  test("the App cannot see the repository: over an hour two idle runners cost a handful of withdrawal requests and warnings, not one every 15 seconds each", async () => {
    const { h, token, ids } = await idlePair();
    const asked = meter(h);
    // The App was replaced by one that does not see the repository: every request about it is "Not Found".
    h.github.repos = [];
    asked.begin(notFound);
    const logged = h.logs.length;
    await elapse(h, token, HOUR, ids);

    // The withdrawals were asked for, and are still owed.
    for (const id of ids) expect(getRunner(h.db, id)).toMatchObject({ retireReason: "repository_untrusted", registrationRetired: null });
    // 0.7.0 before this asked 240 times an hour for each runner. Now: the first two failures of the place, and then with its listing.
    expect(asked.counts.retire).toBeLessThanOrEqual(2 * ids.length);
    expect(asked.counts.list).toBeLessThanOrEqual(HOUR / LIST_RETRY_MAX_MS + 12);
    const since = h.logs.slice(logged);
    const withdrawals = since.filter((line) => line.includes("retirement") && line.includes("unknown"));
    expect(withdrawals.length).toBe(asked.counts.retire);
    // The place's trouble is said when it changes and then every ten minutes.
    const lookups = since.filter((line) => line.includes("runner_lookup_failed"));
    expect(lookups.length).toBeGreaterThanOrEqual(1);
    expect(lookups.length).toBeLessThanOrEqual(HOUR / LIST_LOG_EVERY_MS + 2);
    // Every warning and error of the hour, of any kind.
    expect(since.filter((line) => /"level":"(warn|error)"/.test(line)).length).toBeLessThanOrEqual(40);

    // The App sees it again: the withdrawals go through with the next listing, within five minutes and a tick.
    h.github.repos = [{ id: 1, fullName: "octo/private-repo", private: true }];
    asked.end();
    await elapse(h, token, LIST_RETRY_MAX_MS + TICK_MS, ids);
    for (const id of ids) expect(getRunner(h.db, id)!.registrationRetired).toBe(true);
  });

  test("GitHub not answering while a host is drained: the withdrawals wait for the listing, which is asked every 30 seconds, and go through within 30 seconds of its return", async () => {
    const { h, token, ids } = await idlePair();
    const asked = meter(h);
    asked.begin(noAnswer);
    const logged = h.logs.length;
    expect((await setCapacity(h, { enabled: false })).status).toBe(200);
    await elapse(h, token, HOUR, ids);

    for (const id of ids) expect(getRunner(h.db, id)).toMatchObject({ retireReason: "drain", registrationRetired: null });
    // 0.7.0 before this asked every tick for each runner: 1440 requests in the hour.
    expect(asked.counts.retire).toBeLessThanOrEqual(2 * ids.length);
    expect(asked.counts.list).toBeLessThanOrEqual(HOUR / LIST_UNREACHABLE_MAX_MS + 12);
    const since = h.logs.slice(logged);
    expect(since.filter((line) => line.includes("retirement") && line.includes("unknown")).length).toBe(asked.counts.retire);
    expect(since.filter((line) => line.includes("runner_lookup_failed")).length).toBeLessThanOrEqual(HOUR / LIST_LOG_EVERY_MS + 2);

    asked.end();
    await elapse(h, token, LIST_UNREACHABLE_MAX_MS + TICK_MS, ids);
    for (const id of ids) expect(getRunner(h.db, id)!.registrationRetired).toBe(true);
  });

  test("a withdrawal GitHub refuses while it answers for the place is still asked again every 15 seconds", async () => {
    const { h, token, ids } = await idlePair();
    const asked = meter(h);
    h.github.repos[0]!.private = false;
    h.github.failing.add("retireIdleRunner");
    await elapse(h, token, 65_000, ids);
    const before = asked.counts.retire;
    await elapse(h, token, MIN, ids);
    expect(asked.counts.retire - before).toBe((MIN / WITHDRAW_RETRY_MS) * ids.length);
  });

  test("with several targets, one target's place in trouble costs its own runners' withdrawals nothing per tick, and the other targets' withdrawals are not delayed", async () => {
    const world = await severalAccounts();
    const { h } = world;
    expect((await serve(h, [{ installationId: ACME, repoId: 21 }, { installationId: ALICE, repoId: 31 }])).status).toBe(200);
    const hosts = fleet(h, 3);
    await hosts.pair(["linux-arm64"], 3);
    await hosts.pass(3 * MIN);
    const alice = targetOf(h, "alice");
    const acme = targetOf(h, "acme");
    const of = (targetId: string) => h.db.query<{ id: string }, [string]>("SELECT id FROM runners WHERE target_id = ? AND ended_at IS NULL").all(targetId).map((row) => row.id);
    expect(of(alice.id).length).toBeGreaterThanOrEqual(1);
    expect(of(acme.id).length).toBeGreaterThanOrEqual(1);

    const asked = meter(h);
    // Only alice's repository stops being visible to its App; both targets are paused, so both give their idle runners up.
    asked.begin(notFound, (where) => typeof where !== "string" && where.installationId === ALICE);
    for (const target of [alice, acme]) expect((await h.operator("PUT", `/api/targets/${target.id}`, { paused: true })).status).toBe(200);
    const aliceRunners = of(alice.id);
    const acmeRunners = of(acme.id);
    await hosts.pass(MIN);
    // The organization's runners were withdrawn at once.
    for (const id of acmeRunners) expect(getRunner(h.db, id)!.registrationRetired).toBe(true);
    const afterFirstMinute = asked.counts.retire;
    await hosts.pass(8 * MIN);
    for (const id of aliceRunners) expect(getRunner(h.db, id)!.registrationRetired).not.toBe(true);
    // Eight more minutes of ticks asked nothing more for alice's runners than her listing's own retries allow.
    expect(asked.counts.retire - afterFirstMinute).toBe(0);
    expect(afterFirstMinute).toBeLessThanOrEqual(acmeRunners.length + 2 * aliceRunners.length);
  });
});

describe("a target whose check fails", () => {
  test("is logged when the failure starts and then every ten minutes, not every minute; and again at once when it starts anew", async () => {
    const world = await severalAccounts();
    const { h } = world;
    expect((await serve(h, [{ installationId: ACME, repoId: 21 }])).status).toBe(200);
    const hosts = fleet(h, 2);
    await hosts.pair(["linux-arm64"], 2);
    await hosts.pass(3 * MIN);
    const failed = () => h.logs.filter((line) => line.includes("target_check_failed")).length;
    expect(failed()).toBe(0);
    // The organization's repositories cannot be listed: its check throws once a minute.
    h.github.failing.add("listRepos");
    await hosts.pass(HOUR);
    const first = failed();
    expect(first).toBeGreaterThanOrEqual(HOUR / LIST_LOG_EVERY_MS);
    expect(first).toBeLessThanOrEqual(HOUR / LIST_LOG_EVERY_MS + 1);
    h.github.failing.clear();
    await hosts.pass(3 * MIN);
    expect(failed()).toBe(first);
    h.github.failing.add("listRepos");
    await hosts.pass(2 * MIN);
    expect(failed()).toBe(first + 1);
  });
});

describe("how soon a returning GitHub is noticed", () => {
  /** Ticks until `done` is true; the simulated time that took. */
  async function until(h: Harness, done: () => boolean, work: () => Promise<unknown>, limit = 10 * MIN): Promise<number> {
    let waited = 0;
    while (!done() && waited < limit) {
      h.clock.advance(TICK_MS);
      waited += TICK_MS;
      await work();
      await h.reconciler.tick();
    }
    return waited;
  }

  test("one repository served: after twenty minutes without GitHub, a runner that was starting is seen online within 30 seconds and a tick of GitHub's return", async () => {
    const { h, token } = await ready();
    await enable(h, token, 1);
    const [runner] = await bringUp(h, token, 1, { online: false });
    expect(getRunner(h.db, runner!.id)!.state).toBe("starting");
    const asked = meter(h);
    h.github.unreachable = true;
    // The runner itself reached GitHub all along; only the server could not.
    h.github.goOnline(runner!.name);
    // The worst moment for GitHub to return: just after it was asked and did not answer.
    let before = asked.counts.list;
    let outage = 0;
    await until(
      h,
      () => {
        const justAsked = asked.counts.list > before;
        before = asked.counts.list;
        outage += TICK_MS;
        return outage > 20 * MIN && justAsked;
      },
      () => pollMac(h, token, 1, [runner!.id]),
      30 * MIN
    );
    expect(getRunner(h.db, runner!.id)!.state).toBe("starting");
    h.github.unreachable = false;
    const waited = await until(h, () => getRunner(h.db, runner!.id)!.state === "waiting", () => pollMac(h, token, 1, [runner!.id]));
    expect(waited).toBeLessThanOrEqual(LIST_UNREACHABLE_MAX_MS + TICK_MS);
    expect(getRunner(h.db, runner!.id)!.state).toBe("waiting");
  });

  test("several targets: after GitHub was away for less than the ten minutes that stop a target, a starting runner of the primary repository and one of another account are seen online within 30 seconds and a tick", async () => {
    const world = await severalAccounts();
    const { h } = world;
    expect((await serve(h, [{ installationId: ALICE, repoId: 31 }])).status).toBe(200);
    const hosts = fleet(h, 2);
    const [host] = await hosts.pair(["linux-arm64"], 2);
    await hosts.pass(3 * MIN);
    const mine = hosts.running.get(host!.hostId)!;
    expect(mine).toHaveLength(2);
    // Both runners take a job and end; their replacements start and are not yet seen online.
    const jobs = [h.github.queueJob(["self-hosted", "linux", "ARM64"], { repoFullName: "octo/private-repo" }), h.github.queueJob(["self-hosted", "linux", "ARM64"], { repoFullName: "alice/dotfiles" })];
    expect((await hosts.runJobs()).length).toBe(2);
    for (const job of jobs) await hosts.finish(job);
    const starting: Array<{ id: string; name: string }> = [];
    for (;;) {
      const command = await pollMac(h, host!.token, 2, starting.map((runner) => runner.id));
      if (command.command !== "start") break;
      expect((await claim(h, host!.token, command.runner)).status).toBe(200);
      await report(h, host!.token, command.runner.id, { type: "container_started", containerId: `c-${command.runner.id}` });
      starting.push(command.runner);
      await h.reconciler.tick();
    }
    expect(starting).toHaveLength(2);
    const targets = new Set(starting.map((runner) => getRunner(h.db, runner.id)!.targetId));
    expect(targets).toEqual(new Set([targetOf(h, "octo").id, targetOf(h, "alice").id]));

    const asked = meter(h);
    h.github.unreachable = true;
    for (const runner of starting) h.github.goOnline(runner.name);
    const poll = () => pollMac(h, host!.token, 2, starting.map((runner) => runner.id));
    let before = asked.counts.list;
    let outage = 0;
    await until(
      h,
      () => {
        const justAsked = asked.counts.list > before;
        before = asked.counts.list;
        outage += TICK_MS;
        return outage > 5 * MIN && justAsked;
      },
      poll,
      9 * MIN
    );
    expect(outage).toBeLessThan(9 * MIN);
    for (const runner of starting) expect(getRunner(h.db, runner.id)!.state).toBe("starting");
    h.github.unreachable = false;
    const waited = await until(h, () => starting.every((runner) => getRunner(h.db, runner.id)!.state === "waiting"), poll);
    expect(waited).toBeLessThanOrEqual(LIST_UNREACHABLE_MAX_MS + TICK_MS);
  });
});

// 0.8.2. A host out of contact for ten minutes has its idle registrations withdrawn. Before, that asked GitHub about
// each runner at every tick for as long as GitHub refused or did not answer: 240 times an hour for each.
describe("withdrawing the idle runners of a host that went away, at a place GitHub refuses or does not answer for", () => {
  /** The host stops polling; only the server's own ticks pass. */
  async function away(h: Harness, ms: number) {
    for (let passed = 0; passed < ms; passed += TICK_MS) {
      h.clock.advance(TICK_MS);
      await h.reconciler.tick();
    }
  }
  /** As `meter`, and the question about one runner counted too. */
  function meterAll(h: Harness) {
    const asked = meter(h);
    const one = { get: 0, find: 0 };
    let failing: (() => Error) | null = null;
    const get = h.github.getRunner.bind(h.github);
    const find = h.github.findRunnerId.bind(h.github);
    h.github.getRunner = async (where, id) => {
      one.get++;
      if (failing) throw failing();
      return get(where, id);
    };
    h.github.findRunnerId = async (where, name) => {
      one.find++;
      if (failing) throw failing();
      return find(where, name);
    };
    return {
      counts: asked.counts,
      one,
      begin: (error: () => Error) => (asked.begin(error), (failing = error)),
      end: () => (asked.end(), (failing = null)),
    };
  }

  for (const [name, error, every] of [
    ["GitHub does not answer", noAnswer, LIST_UNREACHABLE_MAX_MS],
    ["the App cannot see the repository", notFound, LIST_RETRY_MAX_MS],
  ] as const) {
    test(`${name}: over an hour the place is asked about on its listing's clock, and each runner a handful of times at most`, async () => {
      const { h, ids } = await idlePair();
      const asked = meterAll(h);
      asked.begin(error);
      const logged = h.logs.length;
      await away(h, HOUR);

      // Nothing could be withdrawn, and nothing was given up: the runners are still owed their withdrawal.
      // Nothing could be withdrawn, and nothing was given up: the runners are still owed their withdrawal.
      for (const id of ids) expect(getRunner(h.db, id)).toMatchObject({ endedAt: null, registrationRetired: null });
      const perRunner = asked.one.get + asked.one.find + asked.counts.retire;
      // One runner is asked about, the place's listing fails, and from then on only the listing is asked.
      expect(perRunner).toBeLessThanOrEqual(2 * ids.length);
      expect(asked.counts.list).toBeLessThanOrEqual(HOUR / every + 12);
      const since = h.logs.slice(logged);
      expect(since.filter((line) => line.includes("retirement") && line.includes("unknown")).length).toBeLessThanOrEqual(2 * ids.length);
      expect(since.filter((line) => line.includes("runner_lookup_failed")).length).toBeLessThanOrEqual(HOUR / LIST_LOG_EVERY_MS + 2);

      // GitHub answers again: the withdrawals go through with the next listing.
      asked.end();
      await away(h, every + 2 * TICK_MS);
      for (const id of ids) expect(getRunner(h.db, id)!.registrationRetired).toBe(true);
      expect(h.github.runners.size).toBe(0);
    });
  }

  test("one runner GitHub will not answer for, at a place it does answer for, holds up no other runner of the place", async () => {
    const { h, ids } = await idlePair();
    const [first, second] = ids.map((id) => getRunner(h.db, id)!);
    const asked = meterAll(h);
    // Every question about the first runner fails, for as long as it is asked; the place's listing answers.
    const get = h.github.getRunner;
    h.github.getRunner = async (where, id) => {
      if (id === first!.githubRunnerId) throw noAnswer();
      return get(where, id);
    };
    await away(h, 12 * MIN);
    expect(getRunner(h.db, second!.id)).toMatchObject({ state: "failed", registrationRetired: true });
    expect(h.github.runners.has(second!.githubRunnerId!)).toBe(false);
    // The first is still owed its withdrawal, and is asked about again; the listing is asked no more than once a pass for it.
    expect(getRunner(h.db, first!.id)).toMatchObject({ endedAt: null });
    expect(asked.counts.list).toBeLessThanOrEqual(2 * ((12 * MIN) / TICK_MS) + 4);
  });

  test("a GitHub that answers is asked exactly as before: each idle runner looked at and withdrawn once", async () => {
    const { h, ids } = await idlePair();
    const asked = meterAll(h);
    await away(h, 11 * MIN);
    for (const id of ids) expect(getRunner(h.db, id)).toMatchObject({ state: "failed", registrationRetired: true });
    expect(asked.one.get).toBe(ids.length);
    expect(asked.counts.retire).toBe(ids.length);
    expect(h.github.runners.size).toBe(0);
  });
});
