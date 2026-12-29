/**
 * What it costs to find the job of a runner of an organization's group (0.9.0), counted in searches of a repository
 * (`findJobsForRunners`; against GitHub one fruitless search is two list requests and up to one per run listed).
 * The real server over a fake GitHub and a manual clock: it shows what the logic asks and when, in the server's own
 * time, and nothing about how soon GitHub lists a job.
 */
import { describe, expect, test } from "bun:test";
import { GROUP_REPOSITORIES_PER_PASS, TICK_MS } from "../../src/core/reconciler";
import { upsertJob, type ListedJob } from "../../src/db/jobs";
import { createHarness, selectRepo, TEST_PRIVATE_KEY, type Harness } from "../support";
import { fleet, JOB_LABELS, ORG_PERMISSIONS, serve, state } from "../targets-support";

const ORG = 20;
const repoName = (index: number) => `acme/r${String(index).padStart(2, "0")}`;

/** An organization with `n` repositories, all served as one group, and one host with runners standing for it. */
async function group(n: number) {
  const h: Harness = createHarness();
  await selectRepo(h);
  const app = h.credentials.addApp("43", "running-man-acme", TEST_PRIVATE_KEY, { public: false, owner: "acme" });
  h.github.appsByRef.set(app, { slug: "running-man-acme", owner: "acme", ownerType: "Organization", permissions: { ...ORG_PERMISSIONS } });
  h.github.addInstallation(
    { id: ORG, account: "acme", appRef: app, permissions: { ...ORG_PERMISSIONS } },
    Array.from({ length: n }, (_, index) => ({ id: 100 + index, fullName: repoName(index), private: true }))
  );
  expect((await h.operator("POST", `/api/github/installations/${ORG}/accept`, {})).status).toBe(200);
  expect((await serve(h, Array.from({ length: n }, (_, index) => ({ installationId: ORG, repoId: 100 + index })))).status).toBe(200);
  const hosts = fleet(h, 4);
  await hosts.pair(["linux-arm64"], 4);
  await hosts.pass(60_000);
  const standing = async () => (await state(h)).runners.filter((runner) => runner.target?.kind === "organization" && runner.state === "waiting");
  expect((await standing()).length).toBeGreaterThanOrEqual(2);
  const searches = () => h.github.count("findJobsForRunners");
  /** Five-second passes, the host working, until `done` or for `ms`; how long it took and what was asked meanwhile. */
  const run = async (ms: number, done: () => Promise<boolean> = async () => false) => {
    const before = searches();
    let waited = 0;
    while (waited < ms && !(await done())) {
      h.clock.advance(TICK_MS);
      waited += TICK_MS;
      for (const host of hosts.hosts()) await hosts.work(host);
      await h.reconciler.tick();
    }
    return { waited, searches: searches() - before };
  };
  const shown = async (name: string) => {
    const snapshot = await state(h);
    return [...snapshot.runners, ...snapshot.recentRunners].find((runner) => runner.name === name)!;
  };
  /** A job of repository `index` goes to a runner of the group, as GitHub hands it over: nothing here has listed it. */
  const take = (index: number) => {
    h.github.queueJob(JOB_LABELS, { repoFullName: repoName(index), workflowName: "Build" });
    const [assigned] = h.github.matchJobs();
    expect(assigned).toMatchObject({ repoFullName: repoName(index) });
    return assigned!.runnerName;
  };
  const found = (name: string) => async () => ((await shown(name)).jobFrom?.repository ?? null) !== null;
  return { h, hosts, standing, run, shown, take, found, searches };
}

/** Searches and the server's time until the job is found, for a job in the group's first and in its last repository. */
async function measure(n: number) {
  const first = await group(n);
  const inFirst = await first.run(120_000, first.found(first.take(0)));
  const last = await group(n);
  const inLast = await last.run(120_000, last.found(last.take(n - 1)));
  // A runner GitHub shows busy whose job no repository ever lists, for five minutes.
  const never = await group(n);
  const [early] = await never.standing();
  [...never.h.github.runners.values()].find((runner) => runner.name === early!.name)!.busy = true;
  const neverListed = await never.run(5 * 60_000);
  expect(await never.shown(early!.name)).toMatchObject({ state: "busy", jobFrom: { repository: null } });
  return { first: inFirst, last: inLast, neverListed: neverListed.searches };
}

describe("looking for the job of a group's runner", () => {
  test("costs at most three searches a pass whatever the size of the group, stops at the search that finds it, still reaches every repository, and asks less often of a runner whose job is never listed", async () => {
    expect(GROUP_REPOSITORIES_PER_PASS).toBe(3);
    expect({ 1: await measure(1), 3: await measure(3), 10: await measure(10) }).toEqual({
      1: { first: { waited: 5_000, searches: 1 }, last: { waited: 5_000, searches: 1 }, neverListed: 20 },
      3: { first: { waited: 5_000, searches: 1 }, last: { waited: 5_000, searches: 3 }, neverListed: 21 },
      10: { first: { waited: 5_000, searches: 1 }, last: { waited: 50_000, searches: 10 }, neverListed: 26 },
    });
  });

  test("the repositories the job observer saw a waiting or running job in are searched first: a job in the tenth of ten is found by the first search", async () => {
    const g = await group(10);
    const listed: ListedJob = { id: 9_001, runId: 9_000, runAttempt: 1, workflowName: "Build", htmlUrl: null, labels: JOB_LABELS, status: "queued", conclusion: null, createdAt: g.h.clock.time, startedAt: null, completedAt: null, runnerId: null, runnerName: null, runnerGroupName: null };
    upsertJob(g.h.db, 109, listed, g.h.clock.time, () => ({ askedFor: "self-hosted", routed: null }), null);
    expect(await g.run(120_000, g.found(g.take(9)))).toEqual({ waited: 5_000, searches: 1 });
  });

  test("two runners of the group turn busy in the same pass with jobs in different repositories: each gets its own", async () => {
    const g = await group(3);
    const a = g.take(0);
    const b = g.take(2);
    expect(a).not.toBe(b);
    await g.run(5_000);
    expect((await g.shown(a)).jobFrom).toMatchObject({ repository: repoName(0) });
    expect((await g.shown(b)).jobFrom).toMatchObject({ repository: repoName(2) });
    expect((await g.shown(a)).jobFrom!.url).not.toBe((await g.shown(b)).jobFrom!.url);
  });

  test("a runner the server withdrew while it was idle had no job, and none is looked for", async () => {
    const g = await group(10);
    const [idle] = await g.standing();
    expect((await g.h.operator("POST", `/api/runners/${idle!.id}/stop`, {})).status).toBe(202);
    const after = await g.run(6 * 60_000);
    const ended = await g.shown(idle!.name);
    expect(ended.endedAt).not.toBeNull();
    expect(ended.stateReason).toStartWith("stopped_before_job");
    expect(after.searches).toBe(0);
  });
});
