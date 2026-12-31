/**
 * Where a busy runner's job comes from (0.9.0): the repository, and the workflow and the job's page once they have
 * been read. The real server over a fake GitHub and a manual clock; it shows what the logic does and how soon in the
 * server's own time, and nothing about how quickly GitHub lists a job.
 */
import { describe, expect, test } from "bun:test";
import type { Snapshot } from "../../shared/snapshot";
import { TICK_MS } from "../../src/core/reconciler";
import { JOB_NAME_MAX, OBSERVE_EVERY_MS } from "../../src/core/job-observer";
import { createHarness, selectRepo } from "../support";
import { ACME, fleet, JOB_LABELS, serve, severalAccounts, state } from "../targets-support";

const runnersOf = (shown: Snapshot) => shown.runners.map((runner) => ({ state: runner.state, target: runner.target?.kind, jobFrom: runner.jobFrom }));
const calls = (h: ReturnType<typeof createHarness>) => h.github.count();

describe("where a busy runner's job comes from", () => {
  test("the job's own name is said beside its workflow, from the listing already read: as text, cut at a stated length, held while the job is open, and for no extra request", async () => {
    const h = createHarness();
    await selectRepo(h);
    const hosts = fleet(h, 2);
    await hosts.pair(["linux-arm64"], 2);
    const long = `unit (${"x".repeat(120)})`;
    h.github.queueJob(JOB_LABELS, { workflowName: "Build and test", jobName: "lint\n\u0007 <b>and</b>   types" });
    h.github.queueJob(JOB_LABELS, { workflowName: "Build and test", jobName: long });
    const plain = h.github.queueJob(JOB_LABELS, { workflowName: "Build and test" });
    // Waiting, before any runner has them: two jobs of one workflow are told apart in the waiting list's own data.
    await hosts.pass(2 * OBSERVE_EVERY_MS);
    const waiting = ((await h.json(h.operator("GET", "/api/cloud"))) as { unservedJobs: Array<{ jobId: number; workflowName: string; jobName?: string | null }> }).unservedJobs;
    // (Two runners took two of the three; whichever waits says its name, or null when GitHub gave none.)
    for (const job of waiting) expect(job.jobName).toEqual(job.jobId === plain ? undefined : expect.any(String));
    h.github.matchJobs();
    await hosts.pass(2 * OBSERVE_EVERY_MS);
    const names = (await state(h)).runners.filter((runner) => runner.jobFrom !== null).map((runner) => runner.jobFrom!.job);
    expect(names.length).toBe(2);
    for (const name of names) {
      if (name === undefined) continue;
      expect(name.length).toBeLessThanOrEqual(JOB_NAME_MAX);
      // One line of text: no control character survives, and markup is not interpreted anywhere (it is a string).
      expect(name).not.toMatch(/[\u0000-\u001f]/);
      expect(["lint <b>and</b> types", `${long.slice(0, JOB_NAME_MAX - 1)}…`]).toContain(name);
    }
    expect(names.filter((name) => typeof name === "string").length).toBeGreaterThan(0);
    // The requests made are those the observer makes anyway: a job with a name costs none more than one without.
    const before = calls(h);
    await state(h);
    expect(calls(h)).toBe(before);
    // Ended: the name is not kept (nothing is stored for it), and the workflow still is.
    for (const job of [...h.github.workflowJobs.values()]) if (job.status === "in_progress") h.github.finishJob(job.id);
    await hosts.pass(3 * OBSERVE_EVERY_MS);
    expect([...h.core.targets.jobNames.values()]).toEqual([]);
  });

  test("a repository's runner: the repository at once, the job's page at the tick that finds it busy, the workflow at the next look at the repository's jobs", async () => {
    const h = createHarness();
    await selectRepo(h);
    const hosts = fleet(h, 2);
    await hosts.pair(["linux-arm64"], 2);
    // Idle: it has taken no job, and says only what it is registered for.
    expect(runnersOf(await state(h))).toEqual([
      { state: "waiting", target: "repository", jobFrom: null },
      { state: "waiting", target: "repository", jobFrom: null },
    ]);
    expect((await state(h)).runners[0]!.target).toMatchObject({ repository: "octo/private-repo" });

    const jobId = h.github.queueJob(JOB_LABELS, { workflowName: "Build and test" });
    const [assigned] = h.github.matchJobs();
    const runId = h.github.workflowJobs.get(jobId)!.runId;
    // GitHub has handed the job over; the server has not looked yet.
    expect((await state(h)).runners.find((runner) => runner.name === assigned!.runnerName)).toMatchObject({ state: "waiting", jobFrom: null });

    // One tick, five seconds on: busy, and the same tick found the job.
    h.clock.advance(TICK_MS);
    await h.reconciler.tick();
    const busy = () => state(h).then((shown) => shown.runners.find((runner) => runner.name === assigned!.runnerName)!);
    const url = `https://github.com/octo/private-repo/actions/runs/${runId}/job/${jobId}`;
    expect(await busy()).toMatchObject({ state: "busy", job: { known: true, runId, jobId, url }, jobFrom: { repository: "octo/private-repo", url } });
    // The workflow's name is not in the runner's own record: it comes with the next look at the repository's jobs, at most a minute apart.
    const first = (await busy()).jobFrom!.workflow;
    let waited = TICK_MS;
    while ((await busy()).jobFrom!.workflow === null && waited <= 2 * OBSERVE_EVERY_MS) {
      h.clock.advance(TICK_MS);
      waited += TICK_MS;
      await h.reconciler.tick();
    }
    expect(await busy()).toMatchObject({ state: "busy", jobFrom: { repository: "octo/private-repo", workflow: "Build and test", url } });
    expect(first === null ? waited : TICK_MS).toBeLessThanOrEqual(OBSERVE_EVERY_MS + TICK_MS);

    // Showing it asks GitHub nothing: the snapshot is read from what is held.
    const before = calls(h);
    await state(h);
    await state(h);
    expect(calls(h)).toBe(before);
    // The other runner is still idle and still says nothing of a job.
    expect((await state(h)).runners.find((runner) => runner.name !== assigned!.runnerName)).toMatchObject({ state: "waiting", jobFrom: null });
  });

  test("a group's runner: 'not known yet' while it is busy and its job has not been found, then the repository the job is from — not the group", async () => {
    const { h } = await severalAccounts();
    expect((await serve(h, [{ installationId: ACME, repoId: 21 }, { installationId: ACME, repoId: 22 }])).status).toBe(200);
    const hosts = fleet(h, 3);
    await hosts.pair(["linux-arm64"], 3);
    await hosts.pass(60_000);
    const group = (await state(h)).runners.filter((runner) => runner.target?.kind === "organization");
    expect(group.length).toBeGreaterThan(0);
    expect(group.every((runner) => runner.state === "waiting" && runner.jobFrom === null && runner.target!.repository === null && runner.target!.account === "acme")).toBe(true);

    // GitHub shows the runner busy before any listing of jobs names it: the registration says busy and nothing else.
    const early = group[0]!;
    h.github.runners.get([...h.github.runners.values()].find((runner) => runner.name === early.name)!.id)!.busy = true;
    h.clock.advance(TICK_MS);
    await h.reconciler.tick();
    const shown = () => state(h).then((snapshot) => snapshot.runners.find((runner) => runner.name === early.name)!);
    expect(await shown()).toMatchObject({ state: "busy", job: { known: false }, jobFrom: { repository: null, workflow: null, url: null } });

    // And it stays in words for as long as nothing names its job: never a blank, never the group passed off as a repository.
    await hosts.pass(30_000);
    expect((await shown()).jobFrom).toEqual({ repository: null, workflow: null, url: null });

    // Another of the group's runners takes a job of the group's second repository. The tick that sees it busy finds the job there.
    const jobId = h.github.queueJob(JOB_LABELS, { repoFullName: "acme/web", workflowName: "Deploy" });
    const runId = h.github.workflowJobs.get(jobId)!.runId;
    const [assigned] = h.github.matchJobs();
    expect(assigned).toMatchObject({ repoFullName: "acme/web" });
    expect(assigned!.runnerName).not.toBe(early.name);
    const taken = () => state(h).then((snapshot) => snapshot.runners.find((runner) => runner.name === assigned!.runnerName)!);
    expect((await taken()).jobFrom).toBeNull();
    const observed = h.github.count("listRunJobs");
    let waited = 0;
    while (((await taken()).jobFrom?.repository ?? null) === null && waited < 60_000) {
      h.clock.advance(TICK_MS);
      waited += TICK_MS;
      await h.reconciler.tick();
    }
    // Five seconds when no search of the group's repositories was made in the last fifteen; here one was, for the runner above.
    // (Before 0.9.0 only the group's first repository was ever searched, and a job in "acme/web" waited for the job observer.)
    expect(waited).toBeLessThanOrEqual(15_000 + TICK_MS);
    expect(h.github.count("listRunJobs")).toBe(observed);
    const url = `https://github.com/acme/web/actions/runs/${runId}/job/${jobId}`;
    expect(await taken()).toMatchObject({ state: "busy", target: { kind: "organization", account: "acme", repository: "acme/web" }, jobFrom: { repository: "acme/web", url } });
    // The workflow follows with the look at that repository's jobs.
    await hosts.pass(3 * OBSERVE_EVERY_MS);
    expect((await taken()).jobFrom).toEqual({ repository: "acme/web", workflow: "Deploy", url });
  });

  test("the job's address is passed on only when it is an https page of github.com; anything else is no link", async () => {
    const h = createHarness();
    await selectRepo(h);
    const hosts = fleet(h, 2);
    await hosts.pair(["linux-arm64"], 2);
    const [a, b] = (await state(h)).runners;
    h.github.takeJob(a!.name, { runId: 71, jobId: 72, url: "https://github.com.example.org/octo/private-repo/actions/runs/71/job/72", conclusion: null });
    h.github.takeJob(b!.name, { runId: 81, jobId: 82, url: "http://github.com/octo/private-repo/actions/runs/81/job/82", conclusion: null });
    h.clock.advance(TICK_MS);
    await h.reconciler.tick();
    const shown = (await state(h)).runners;
    expect(shown.map((runner) => [runner.state, runner.jobFrom])).toEqual([
      ["busy", { repository: "octo/private-repo", workflow: null, url: null }],
      ["busy", { repository: "octo/private-repo", workflow: null, url: null }],
    ]);
  });

  test("a runner that has ended keeps where its job ran, and one that never took a job says nothing of one", async () => {
    const { h } = await severalAccounts();
    expect((await serve(h, [{ installationId: ACME, repoId: 21 }])).status).toBe(200);
    const hosts = fleet(h, 3);
    await hosts.pair(["linux-arm64"], 3);
    await hosts.pass(60_000);
    const jobId = h.github.queueJob(JOB_LABELS, { repoFullName: "acme/api", workflowName: "Release" });
    const [assigned] = await hosts.runJobs();
    await hosts.pass(2 * OBSERVE_EVERY_MS);
    await hosts.finish(jobId);
    await hosts.pass(OBSERVE_EVERY_MS);
    const ended = (await state(h)).recentRunners.find((runner) => runner.name === assigned!.runnerName)!;
    expect(ended.endedAt).not.toBeNull();
    expect(ended.jobFrom).toMatchObject({ repository: "acme/api", workflow: "Release" });
    expect(ended.job).toMatchObject({ known: true, conclusion: "success" });
    expect((await state(h)).runners.filter((runner) => runner.state === "waiting").every((runner) => runner.jobFrom === null)).toBe(true);
  });
});
