/**
 * Activity's "jobs waiting" is known whenever some served repository is being looked at (0.9.1 showed "not known" at
 * every point of a real installation). It follows the one list of repositories served now and looked at
 * (`src/core/counted.ts`), as the Availability card and Spend do; what cannot be counted makes the figure a lower
 * bound, never unknown. SIMULATED against the in-memory GitHub.
 */
import { describe, expect, test } from "bun:test";
import type { ActivityView } from "../../shared/activity";
import { waitingJobs, waitingLastKnown, waitingNow } from "../../src/core/activity";
import { events } from "../cloud-support";
import { MIN, restarted } from "../landscape-support";
import type { Harness } from "../support";
import { ACME, fleet, serve, severalAccounts } from "../targets-support";

const X64 = ["self-hosted", "linux", "X64"];
const activity = async (h: Harness): Promise<ActivityView> => (await h.json(h.operator("GET", "/api/activity?window=1h"))) as ActivityView;

async function base(add: number[]) {
  const { h } = await severalAccounts();
  if (add.length) expect((await serve(h, add.map((repoId) => ({ installationId: ACME, repoId })))).status).toBe(200);
  const hosts = fleet(h, 2);
  await hosts.pair(["linux-arm64"], 2);
  await hosts.pass(3 * MIN);
  return { h, hosts };
}

describe("jobs waiting, as Activity records them", () => {
  test("the first repository's observation is read where it is kept: a stale mark on its served row does not make the count unknown", async () => {
    const { h, hosts } = await base([]);
    h.github.queueJob(X64, { repoFullName: "octo/private-repo", workflowName: "x64 tests" });
    await hosts.pass(3 * MIN);
    expect(waitingNow(h.core)).toEqual({ jobs: 1, atLeast: false });
    // The first repository's cursors live in the cloud settings; nothing ever clears this column of its row.
    h.db.run("UPDATE target_repositories SET observer_behind_since = 1 WHERE repo_id = 1");
    await hosts.pass(3 * MIN);
    expect(waitingNow(h.core)).toEqual({ jobs: 1, atLeast: false });
    const view = await activity(h);
    expect(view.fleet.waiting.slice(-4)).toEqual([1, 1, 1, 1]);
    expect(view.waitingAtLeast).toBe(false);
  });

  test("a repository that is not being looked at contributes nothing, and the count of the others is a lower bound", async () => {
    const { h, hosts } = await base([21, 22]);
    h.github.queueJob(X64, { repoFullName: "octo/private-repo", workflowName: "x64 tests" });
    h.github.queueJob(X64, { repoFullName: "acme/api", workflowName: "x64 tests" });
    await hosts.pass(3 * MIN);
    expect(waitingNow(h.core)).toEqual({ jobs: 2, atLeast: false });
    h.github.installations.find((entry) => entry.id === ACME)!.suspended = true;
    await hosts.pass(15 * MIN);
    // What was last seen waiting in the suspended account says nothing about now: it is not counted, and not guessed.
    expect(waitingNow(h.core)).toEqual({ jobs: 1, atLeast: true });
    expect(waitingJobs(h.core)).toBe(1);
    const view = await activity(h);
    expect(view.fleet.waiting.at(-1)).toBe(1);
    expect(view.waitingAtLeast).toBe(true);
    // It is said apart, as last known with when: beside the count, never in it, and never recorded as a point.
    expect(view.waitingLastKnown!.jobs).toBe(1);
    expect(view.waitingLastKnown!.asOf).toBeLessThan(h.clock.now() - 10 * MIN);
    expect(view.waitingLastKnown!.asOf).toBeGreaterThan(h.clock.now() - 20 * MIN);
  });

  test("while every repository is looked at and was lately, nothing is last known apart from the count", async () => {
    const { h, hosts } = await base([21, 22]);
    h.github.queueJob(X64, { repoFullName: "acme/api", workflowName: "x64 tests" });
    await hosts.pass(3 * MIN);
    expect(waitingNow(h.core)).toEqual({ jobs: 1, atLeast: false });
    expect(waitingLastKnown(h.core)).toBeNull();
    expect(await activity(h)).not.toHaveProperty("waitingLastKnown");
  });

  test("a deep queue is counted, not unknown: more open runs than one pass looks at leaves a lower bound", async () => {
    const { h, hosts } = await base([21, 22]);
    for (let run = 0; run < 6; run++) h.github.queueJob(X64, { repoFullName: "acme/web", workflowName: `x64 ${run}` });
    h.github.queueJob(X64, { repoFullName: "octo/private-repo", workflowName: "x64 tests" });
    await hosts.pass(12 * MIN);
    const now = waitingNow(h.core)!;
    expect(now.atLeast).toBe(true);
    expect(now.jobs).toBeGreaterThanOrEqual(5);
    expect(now.jobs).toBeLessThanOrEqual(7);
    const view = await activity(h);
    expect(view.fleet.waiting.at(-1)).toBe(now.jobs);
    expect(view.waitingAtLeast).toBe(true);
  });

  test("with no served repository looked at lately there is nothing to count: unknown, not none", async () => {
    const context = await base([21]);
    context.h.github.queueJob(X64, { repoFullName: "acme/api", workflowName: "x64 tests" });
    await context.hosts.pass(3 * MIN);
    // As after a restart, before the first look.
    const { h } = restarted(context);
    expect(waitingNow(h.core)).toBeNull();
    expect((await activity(h)).waitingAtLeast).toBe(false);
    // What is stored says what was waiting and when it was last written: last known, with its age, and not "now".
    h.clock.advance(11 * MIN);
    expect(waitingNow(h.core)).toBeNull();
    const last = (await activity(h)).waitingLastKnown!;
    expect(last.jobs).toBe(1);
    expect(last.asOf).toBeLessThanOrEqual(h.clock.now() - 11 * MIN);
  });

  test("only jobs that wait for own runners are counted: one that names a cloud runner waits for none of ours", async () => {
    const { h, hosts } = await base([21]);
    h.github.queueJob(["ubuntu-latest"], { repoFullName: "acme/api", workflowName: "lint" });
    h.github.queueJob(["macos-15"], { repoFullName: "octo/private-repo", workflowName: "ios" });
    h.github.queueJob(X64, { repoFullName: "acme/api", workflowName: "x64 tests" });
    await hosts.pass(3 * MIN);
    expect(waitingNow(h.core)).toEqual({ jobs: 1, atLeast: false });
  });
});

describe("the record of counting every repository", () => {
  const widened = (h: Harness) => events(h).filter((event) => event.type === "counting_widened").map((event) => event.detail);

  test("says how many repositories are served now, beside how many were ever counted", async () => {
    const context = await base([21, 22, 24]);
    expect((await serve(context.h, [], [24])).status).toBe(200);
    await context.hosts.pass(3 * MIN);
    context.h.db.run("DELETE FROM cloud_events WHERE type = 'counting_widened'");
    const { h, hosts } = restarted(context);
    await hosts.pass(12 * MIN);
    expect(widened(h)).toHaveLength(1);
    expect(widened(h)[0]).toMatchObject({ repositories: 4, repositoriesServed: 3, repositoriesLookedAt: 3, repositoriesNotLookedAt: 0 });
  });

  test("is not written while fewer than two repositories are served now, however many were served before", async () => {
    const context = await base([21, 22, 24]);
    expect((await serve(context.h, [], [21, 22, 24])).status).toBe(200);
    await context.hosts.pass(3 * MIN);
    context.h.db.run("DELETE FROM cloud_events WHERE type = 'counting_widened'");
    const { h, hosts } = restarted(context);
    await hosts.pass(70 * MIN);
    expect(widened(h)).toEqual([]);
    // A second repository is served again: from then on several are counted, and the record says so.
    expect((await serve(h, [{ installationId: ACME, repoId: 21 }])).status).toBe(200);
    await hosts.pass(12 * MIN);
    expect(widened(h)).toHaveLength(1);
    expect(widened(h)[0]).toMatchObject({ repositoriesServed: 2 });
  });
});
