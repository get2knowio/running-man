import { describe, expect, test } from "bun:test";
import { OWN_LABELS, events, takeWithOwnRunner } from "../../tests/cloud-support";
import { bringUp, createHarness, enable, pollMac, ready, report, selectRepo, setCapacity, view, type Harness } from "../../tests/support";
import { heartbeatReasonText } from "../../shared/heartbeat";
import { freshHeartbeat } from "./context";
import { NOT_FOUND_TO_STOP } from "./heartbeat";
import { REQUESTS_PER_HOUR } from "./request-budget";
import { refreshInstallations } from "./installations";

const MIN = 60_000;
const FILE = "runner-heartbeat.yml";
const REPO = "octo/private-repo";
/** Long stretches pass half a minute at a time: the Mac stays in contact, and every wait here is a whole number of half minutes. */
const HALF = 30_000;

/** Requests the heartbeat made of GitHub, by method. */
const asked = (h: Harness) => ({ lists: h.github.count("listWorkflowRuns"), dispatches: h.github.count("dispatchWorkflow") });
const requests = (h: Harness) => h.github.count("listWorkflowRuns", "dispatchWorkflow", "getDefaultBranch");
const heartbeat = async (h: Harness) => (await view(h)).heartbeat;
const save = (h: Harness, body: Record<string, unknown> = {}) => h.operator("PUT", "/api/heartbeat", { enabled: true, workflow: FILE, ref: "main", ...body });

/** Time passes five seconds at a time, with the Mac polling and the reconciler ticking as they do. */
async function pass(h: Harness, token: string | null, ms: number, running: string[] = [], step = 5_000) {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    h.clock.advance(step);
    if (token) await pollMac(h, token, 1, running);
    await h.reconciler.tick();
  }
}

/** The run the last dispatch started is taken and ends, as a runner would end it. */
function finish(h: Harness, conclusion = "success") {
  const { jobId } = h.github.dispatches.at(-1)!;
  h.github.assign(jobId, { id: 1, name: "a-runner" });
  h.github.complete(jobId, conclusion);
}

/** An ephemeral runner finishes its job: GitHub drops the registration and the Mac removes the container. */
async function gone(h: Harness, token: string, runner: { id: string; name: string }) {
  h.github.completeJob(runner.name);
  await report(h, token, runner.id, { type: "container_exited", exitCode: 0 });
  await report(h, token, runner.id, { type: "cleanup", containerRemoved: true });
  await h.reconciler.tick();
}

/** A run of the workflow somebody else started. */
function runElsewhere(h: Harness, state: "queued" | "in_progress" | "success" | "failure", branch = "main", event = "workflow_dispatch") {
  const jobId = h.github.queueJob(OWN_LABELS, { workflowFile: FILE, branch, event });
  if (state !== "queued") h.github.assign(jobId, { id: 2, name: "another-runner" });
  if (state === "success" || state === "failure") h.github.complete(jobId, state);
  return jobId;
}

/** A connected repository, an App that may dispatch, the workflow in place, and a paired Mac. The pool is not started. */
async function paired() {
  const context = await ready();
  const { h } = context;
  h.github.grantActions("write");
  h.github.addWorkflow(FILE, { labels: OWN_LABELS });
  await refreshInstallations(h.core, true);
  return context;
}

/** The same with the pool started and one runner idle and online. */
async function idle() {
  const context = await paired();
  await enable(context.h, context.token);
  const [runner] = await bringUp(context.h, context.token);
  return { ...context, runner: runner!, running: [runner!.id] };
}

describe("the availability heartbeat is off unless an operator turns it on", () => {
  test("a pool with an idle runner dispatches nothing and asks GitHub nothing about workflows", async () => {
    const { h, token, running } = await idle();
    await pass(h, token, 30 * MIN, running, HALF);
    expect(requests(h)).toBe(0);
    expect(await heartbeat(h)).toMatchObject({ setting: null, status: "off", reason: null, lastDispatchedAt: null });
  });

  test("turned on and then off again, it stops at once", async () => {
    const { h, token, running } = await idle();
    await save(h);
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 1 });
    await save(h, { enabled: false });
    finish(h);
    await pass(h, token, 60 * MIN, running, HALF);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 1 });
    expect(await heartbeat(h)).toMatchObject({ status: "off", setting: { enabled: false, workflow: FILE } });
  });
});

describe("dispatching, when everything holds", () => {
  test("the named workflow is dispatched on the ref, once, with one listing before it and one look a minute after", async () => {
    const { h, token, running } = await idle();
    await save(h, { ref: "release/1.x" });
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 1 });
    expect(h.github.dispatches).toMatchObject([{ repoFullName: REPO, workflowFile: FILE, ref: "release/1.x" }]);
    expect(await heartbeat(h)).toMatchObject({ status: "ok", reason: null, lastDispatchedAt: h.clock.now(), checkedAt: h.clock.now() });
    // The run succeeds. One look a minute after the dispatch finds that, and nothing more is asked until the interval has passed.
    finish(h);
    await pass(h, token, 9 * MIN, running, HALF);
    expect(asked(h)).toEqual({ lists: 2, dispatches: 1 });
    expect(await heartbeat(h)).toMatchObject({ status: "ok", reason: null, lastSuccessAt: expect.any(Number) });
  });

  test("steady state: three requests an interval (the look after the dispatch, the look when it is due, the dispatch) and nothing in between", async () => {
    const { h, token, running } = await idle();
    await save(h, { intervalMinutes: 10 });
    await pass(h, token, 5_000, running);
    for (let round = 1; round <= 6; round++) {
      finish(h);
      const before = requests(h);
      await pass(h, token, 10 * MIN, running, HALF);
      expect(requests(h) - before).toBe(3);
      expect(h.github.dispatches).toHaveLength(round + 1);
    }
    // An hour and a bit: seven dispatches, twenty requests in all.
    expect(asked(h)).toEqual({ lists: 13, dispatches: 7 });
    const shown = await heartbeat(h);
    expect(shown.status).toBe("ok");
    // The last success is the run before the one just dispatched, at the time GitHub says it finished.
    expect(shown.lastSuccessAt).toBeLessThan(shown.lastDispatchedAt!);
    expect(shown.lastDispatchedAt! - shown.lastSuccessAt!).toBeGreaterThan(9 * MIN);
    expect(shown.lastDispatchedAt! - shown.lastSuccessAt!).toBeLessThan(11 * MIN);
  });

  test("the interval is the operator's: five minutes dispatches twice as often as ten", async () => {
    const { h, token, running } = await idle();
    await save(h, { intervalMinutes: 5 });
    await pass(h, token, 5_000, running);
    for (let round = 0; round < 4; round++) {
      finish(h);
      await pass(h, token, 5 * MIN + HALF, running, HALF);
    }
    expect(h.github.dispatches).toHaveLength(5);
  });

  test("it never dispatches another workflow, and changes nothing else in GitHub", async () => {
    const { h, token, running } = await idle();
    h.github.addWorkflow("deploy.yml");
    h.github.addWorkflow("release.yaml");
    await save(h);
    const writesBefore = h.github.writes().length;
    await pass(h, token, 5_000, running);
    for (let round = 0; round < 3; round++) {
      finish(h);
      await pass(h, token, 11 * MIN, running, HALF);
    }
    expect(new Set(h.github.dispatches.map((entry) => entry.workflowFile))).toEqual(new Set([FILE]));
    expect(h.github.writes().slice(writesBefore).map((entry) => entry.method)).toEqual(["dispatchWorkflow", "dispatchWorkflow", "dispatchWorkflow", "dispatchWorkflow"]);
  });
});

describe("it does nothing, and says why, unless a runner can really take the workflow", () => {
  test("no Mac is paired", async () => {
    const h = createHarness();
    await selectRepo(h);
    h.github.grantActions("write");
    h.github.addWorkflow(FILE);
    await save(h);
    await pass(h, null, 30 * MIN, [], HALF);
    expect(requests(h)).toBe(0);
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "not_paired" });
  });

  test("the pool is not started", async () => {
    const { h, token } = await paired();
    await save(h);
    await pass(h, token, 30 * MIN, [], HALF);
    expect(requests(h)).toBe(0);
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "pool_off" });
  });

  test("the pool is draining, or drained", async () => {
    const { h, token, running } = await idle();
    await save(h);
    await pass(h, token, 5_000, running);
    finish(h);
    await setCapacity(h, { enabled: false });
    await pass(h, token, 5_000, running);
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "draining" });
    await pass(h, token, 30 * MIN, running, HALF);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 1 });
    expect(["draining", "pool_off"]).toContain((await heartbeat(h)).reason!);
  });

  test("the Mac is out of contact", async () => {
    const { h, token, running } = await idle();
    await save(h);
    await pass(h, token, 5_000, running);
    finish(h);
    // The Mac stops polling. Once it counts as out of contact nothing more is asked.
    await pass(h, null, 2 * MIN, [], HALF);
    const before = requests(h);
    await pass(h, null, 30 * MIN, [], HALF);
    expect(requests(h)).toBe(before);
    expect(asked(h).dispatches).toBe(1);
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "not_in_contact" });
  });

  test("no runner is idle: the only one is busy with a job", async () => {
    const { h, token, runner, running } = await idle();
    h.github.takeJob(runner.name);
    await pass(h, token, 5_000, running);
    await save(h);
    await pass(h, token, 30 * MIN, running, HALF);
    expect(requests(h)).toBe(0);
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "all_busy" });
  });

  test("no runner is online yet: the container is up and GitHub has not seen the runner", async () => {
    const { h, token } = await paired();
    await enable(h, token);
    const [runner] = await bringUp(h, token, 1, { online: false });
    await save(h);
    await pass(h, token, 60_000, [runner!.id]);
    expect(requests(h)).toBe(0);
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "all_busy" });
    // It comes online: the heartbeat follows on the next tick.
    h.github.goOnline(runner!.name);
    await pass(h, token, 10_000, [runner!.id]);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 1 });
    expect(await heartbeat(h)).toMatchObject({ status: "ok", reason: null });
  });

  test("the reason is one current reason: it is logged when it changes, not on every tick", async () => {
    const { h, token } = await paired();
    await save(h);
    await pass(h, token, 30 * MIN, [], HALF);
    expect(h.logs.filter((line) => line.includes("heartbeat_not_dispatching"))).toHaveLength(1);
    expect(h.logs.filter((line) => line.includes("heartbeat_not_dispatching"))[0]).toContain("pool_off");
    // Nothing of it is written to the change record either: only the operator's own change is there.
    expect(events(h).filter((event) => event.type.startsWith("heartbeat"))).toHaveLength(1);
  });
});

describe("the newest run of the workflow", () => {
  test.each(["queued", "in_progress"] as const)("is %s: nothing is dispatched, and it is looked at again no more than five times an interval", async (state) => {
    const { h, token, running } = await idle();
    runElsewhere(h, state);
    await save(h, { intervalMinutes: 10 });
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 0 });
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "run_in_progress" });
    await pass(h, token, 10 * MIN, running, HALF);
    expect(asked(h).dispatches).toBe(0);
    expect(asked(h).lists).toBeLessThanOrEqual(6);
  });

  test("a run that never finishes holds the heartbeat back for as long as it lasts", async () => {
    const { h, token, running } = await idle();
    const stuck = runElsewhere(h, "queued");
    await save(h, { intervalMinutes: 5 });
    await pass(h, token, 60 * MIN, running, HALF);
    expect(asked(h).dispatches).toBe(0);
    expect(asked(h).lists).toBeLessThanOrEqual(61);
    // Cancelled in GitHub: the next look dispatches.
    h.github.complete(stuck, "cancelled");
    await pass(h, token, 2 * MIN, running);
    expect(asked(h).dispatches).toBe(1);
  });

  test("succeeded less than an interval ago, whoever started it: nothing is dispatched until it is older than the interval", async () => {
    const { h, token, running } = await idle();
    runElsewhere(h, "success");
    await pass(h, token, 4 * MIN, running);
    await save(h, { intervalMinutes: 10 });
    await pass(h, token, 5 * MIN, running);
    // Nine minutes old: one look, no dispatch, and no second look before it is due.
    expect(asked(h)).toEqual({ lists: 1, dispatches: 0 });
    expect(await heartbeat(h)).toMatchObject({ status: "ok", reason: null, lastDispatchedAt: null, lastSuccessAt: expect.any(Number) });
    await pass(h, token, MIN + 5_000, running);
    expect(asked(h)).toEqual({ lists: 2, dispatches: 1 });
  });

  test("failed, with it and the last success older than the interval: a second listing finds that success, and the workflow is dispatched (three requests)", async () => {
    const { h, token, running } = await idle();
    runElsewhere(h, "success");
    await pass(h, token, 20 * MIN, running);
    runElsewhere(h, "failure");
    await pass(h, token, 10 * MIN, running);
    await save(h);
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: 2, dispatches: 1 });
    expect((await heartbeat(h)).lastSuccessAt).toBe(h.clock.now() - 30 * MIN - 5_000);
  });

  test("failed inside the interval, with the last success older: nothing is dispatched until the interval after the failed run was created has passed", async () => {
    const { h, token, running } = await idle();
    runElsewhere(h, "success");
    await pass(h, token, 20 * MIN, running);
    runElsewhere(h, "failure");
    await pass(h, token, 2 * MIN, running);
    await save(h, { intervalMinutes: 10 });
    await pass(h, token, 8 * MIN - 5_000, running);
    expect(asked(h)).toEqual({ lists: 2, dispatches: 0 });
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "last_run_failed", lastDispatchedAt: null });
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: 4, dispatches: 1 });
  });

  test("failed just now, but started by something other than a dispatch: it is not Running Man's attempt, and does not hold the heartbeat back", async () => {
    const { h, token, running } = await idle();
    runElsewhere(h, "failure", "main", "schedule");
    await save(h);
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: 2, dispatches: 1 });
  });

  test("failed, with a success inside the interval: nothing is dispatched", async () => {
    const { h, token, running } = await idle();
    runElsewhere(h, "success");
    await pass(h, token, 2 * MIN, running);
    runElsewhere(h, "failure");
    await save(h);
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: 2, dispatches: 0 });
  });

  test("failed more than an interval ago, and it never succeeded: dispatched", async () => {
    const { h, token, running } = await idle();
    runElsewhere(h, "failure");
    await pass(h, token, 10 * MIN, running);
    await save(h);
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: 2, dispatches: 1 });
    expect((await heartbeat(h)).lastSuccessAt).toBeNull();
  });

  test("a ref saved as refs/heads/<branch> finds that branch's runs: a success inside the interval holds the dispatch back (#81)", async () => {
    const { h, token, running } = await idle();
    runElsewhere(h, "success", "release");
    await save(h, { ref: "refs/heads/release" });
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 0 });
    expect(await heartbeat(h)).toMatchObject({ status: "ok", setting: { ref: "release" }, lastSuccessAt: expect.any(Number) });
    await pass(h, token, 10 * MIN, running);
    expect(h.github.dispatches).toMatchObject([{ ref: "release" }]);
  });

  test("only runs on the ref count: a success on another branch does not stand for this one", async () => {
    const { h, token, running } = await idle();
    runElsewhere(h, "success", "feature");
    await save(h, { ref: "main" });
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 1 });
  });

  test("a heartbeat run that failed is not retried at once: the next attempt is an interval later", async () => {
    const { h, token, running } = await idle();
    await save(h, { intervalMinutes: 10 });
    await pass(h, token, 5_000, running);
    finish(h, "failure");
    await pass(h, token, 9 * MIN, running);
    // The look a minute later finds the failure, and that nothing ever succeeded: two listings, and no second dispatch.
    expect(asked(h)).toEqual({ lists: 3, dispatches: 1 });
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "last_run_failed" });
    await pass(h, token, MIN + 5_000, running);
    expect(asked(h)).toEqual({ lists: 5, dispatches: 2 });
  });
});

describe("when GitHub cannot be asked", () => {
  test("it waits a minute, then twice as long each time, up to an hour, and starts again from a minute after a success", async () => {
    const { h, token, running } = await idle();
    h.github.failing.add("listWorkflowRuns");
    await save(h);
    const attempts: number[] = [];
    let seen = 0;
    const start = h.clock.now();
    for (let elapsed = 0; elapsed < 4.2 * 60 * MIN; elapsed += HALF) {
      await pass(h, token, HALF, running, HALF);
      if (asked(h).lists > seen) {
        seen = asked(h).lists;
        attempts.push(h.clock.now());
      }
    }
    // At 0, then after 1, 2, 4, 8, 16, 32 and 60 minutes, and every hour from then on.
    expect(attempts.map((at) => (at - attempts[0]!) / MIN)).toEqual([0, 1, 3, 7, 15, 31, 63, 123, 183, 243]);
    expect(attempts[0]! - start).toBeLessThanOrEqual(HALF);
    expect(asked(h).dispatches).toBe(0);
    const shown = await heartbeat(h);
    expect(shown).toMatchObject({ status: "not_dispatching", reason: "github_unreachable" });
    expect(shown.nextAttemptAt).toBeGreaterThan(h.clock.now());
    // GitHub answers again: at the next attempt it dispatches, and the waiting starts over.
    h.github.failing.delete("listWorkflowRuns");
    for (let elapsed = 0; elapsed < 60 * MIN && asked(h).dispatches === 0; elapsed += HALF) await pass(h, token, HALF, running, HALF);
    expect(asked(h).dispatches).toBe(1);
    expect(await heartbeat(h)).toMatchObject({ status: "ok", reason: null, nextAttemptAt: null });
    finish(h);
    h.github.failing.add("listWorkflowRuns");
    const before = asked(h).lists;
    await pass(h, token, 4 * MIN + HALF, running, HALF);
    // The look a minute after the dispatch failed, then one a minute later, then one two minutes after that.
    expect(asked(h).lists - before).toBe(3);
  });

  test("a dispatch GitHub did not answer is waited on the same way, and is not counted as dispatched", async () => {
    const { h, token, running } = await idle();
    h.github.failing.add("dispatchWorkflow");
    await save(h);
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 1 });
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "github_unreachable", lastDispatchedAt: null });
    await pass(h, token, 50_000, running);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 1 });
    h.github.failing.delete("dispatchWorkflow");
    await pass(h, token, 10_000, running);
    expect(asked(h)).toEqual({ lists: 2, dispatches: 2 });
    expect(h.github.dispatches).toHaveLength(1);
  });

  test("the hour's requests are used up: it makes none, says so, and goes on when there is room", async () => {
    const { h, token, running } = await idle();
    await save(h);
    while (h.core.requests.charge("operator"));
    expect(h.core.requests.used()).toBe(REQUESTS_PER_HOUR);
    await pass(h, token, 10 * MIN, running, HALF);
    expect(requests(h)).toBe(0);
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "request_budget" });
    for (let elapsed = 0; elapsed < 51 * MIN && asked(h).dispatches === 0; elapsed += HALF) await pass(h, token, HALF, running, HALF);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 1 });
  });
});

describe("what only a person can put right stops it, with a notice", () => {
  test("the App lacks Actions: write, as GitHub lists the installation: nothing is asked, and it resumes by itself once granted", async () => {
    const { h, token, running } = await idle();
    h.github.grantActions("read");
    await refreshInstallations(h.core, true);
    await save(h);
    await pass(h, token, 30 * MIN, running, HALF);
    expect(requests(h)).toBe(0);
    expect(await heartbeat(h)).toMatchObject({ status: "stopped", reason: "permission_missing", permission: "approval_pending" });
    expect(h.logs.filter((line) => line.includes("heartbeat_not_dispatching"))).toHaveLength(1);
    // The account approves it. The installations are listed again within ten minutes.
    h.github.grantActions("write");
    for (let elapsed = 0; elapsed < 11 * MIN && asked(h).dispatches === 0; elapsed += HALF) await pass(h, token, HALF, running, HALF);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 1 });
    expect(await heartbeat(h)).toMatchObject({ status: "ok", reason: null, permission: "granted" });
  });

  test("an App as Running Man creates it does not request the permission at all", async () => {
    const { h, token, running } = await idle();
    h.github.grantActions("read");
    h.github.app.permissions.actions = "read";
    await refreshInstallations(h.core, true);
    await save(h);
    await pass(h, token, 5 * MIN, running, HALF);
    expect(requests(h)).toBe(0);
    expect(await heartbeat(h)).toMatchObject({ status: "stopped", reason: "permission_missing", permission: "not_requested" });
  });

  test("the workflow file does not exist (404, twice in a row): it stops after the second answer, a minute after the first", async () => {
    const { h, token, running } = await idle();
    await save(h, { workflow: "no-such-workflow.yml" });
    await pass(h, token, 5_000, running);
    // One answer is not believed yet.
    expect(asked(h)).toEqual({ lists: 1, dispatches: 0 });
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "workflow_unconfirmed", nextAttemptAt: h.clock.now() + MIN });
    await pass(h, token, 60 * MIN, running, HALF);
    expect(asked(h)).toEqual({ lists: NOT_FOUND_TO_STOP, dispatches: 0 });
    expect(await heartbeat(h)).toMatchObject({ status: "stopped", reason: "workflow_missing", nextAttemptAt: null });
    expect(h.logs.filter((line) => line.includes("heartbeat_not_dispatching") && line.includes("workflow_missing"))).toHaveLength(1);
    // Saving the setting again looks afresh.
    await save(h, { workflow: FILE });
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: 3, dispatches: 1 });
  });

  test("a dispatch answered 404 twice in a row stops it too, though the listing between them was answered", async () => {
    const { h, token, running } = await idle();
    // GitHub lists the workflow's runs, and does not find the workflow when it is dispatched.
    const key = `${REPO}/${FILE}`;
    const workflow = h.github.workflows.get(key)!;
    const dispatch = h.github.dispatchWorkflow.bind(h.github);
    h.github.dispatchWorkflow = async (...args) => {
      h.github.workflows.delete(key);
      try {
        return await dispatch(...args);
      } finally {
        h.github.workflows.set(key, workflow);
      }
    };
    await save(h);
    await pass(h, token, 60 * MIN, running, HALF);
    expect(asked(h)).toEqual({ lists: 2, dispatches: 2 });
    expect(await heartbeat(h)).toMatchObject({ status: "stopped", reason: "workflow_missing" });
  });

  test("the workflow has no workflow_dispatch trigger (422): it stops, and says so", async () => {
    const { h, token, running } = await idle();
    h.github.addWorkflow("ci.yml", { dispatchable: false });
    await save(h, { workflow: "ci.yml" });
    await pass(h, token, 60 * MIN, running, HALF);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 1 });
    expect(h.github.dispatches).toEqual([]);
    expect(await heartbeat(h)).toMatchObject({ status: "stopped", reason: "not_dispatchable", lastDispatchedAt: null });
    expect(h.logs.filter((line) => line.includes("heartbeat_not_dispatching") && line.includes("not_dispatchable"))).toHaveLength(1);
  });

});

describe("what may pass by itself is waited on, and says what is wrong (#79)", () => {
  test("a single 404 followed by success resumes by itself, a minute later", async () => {
    const { h, token, running } = await idle();
    const workflow = h.github.workflows.get(`${REPO}/${FILE}`)!;
    h.github.workflows.delete(`${REPO}/${FILE}`);
    await save(h);
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 0 });
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "workflow_unconfirmed" });
    h.github.workflows.set(`${REPO}/${FILE}`, workflow);
    await pass(h, token, MIN, running);
    expect(asked(h)).toEqual({ lists: 2, dispatches: 1 });
    expect(await heartbeat(h)).toMatchObject({ status: "ok", reason: null, nextAttemptAt: null });
  });

  test("a 404 now and then never adds up to a stop: only two in a row do", async () => {
    const { h, token, running } = await idle();
    const workflow = h.github.workflows.get(`${REPO}/${FILE}`)!;
    await save(h, { intervalMinutes: 5 });
    await pass(h, token, 5_000, running);
    for (let round = 0; round < 6; round++) {
      finish(h);
      // GitHub does not find the workflow at the look a minute after the dispatch, and finds it again after that.
      h.github.workflows.delete(`${REPO}/${FILE}`);
      await pass(h, token, MIN, running);
      expect((await heartbeat(h)).reason).toBe("workflow_unconfirmed");
      h.github.workflows.set(`${REPO}/${FILE}`, workflow);
      await pass(h, token, 4 * MIN, running);
      expect((await heartbeat(h)).status).toBe("ok");
    }
    expect(h.github.dispatches).toHaveLength(7);
  });

  test("a suspended installation is said to be about the credential, not the workflow, is never a stop, and resumes when it is restored", async () => {
    const { h, token, running } = await idle();
    await save(h);
    h.github.installations[0]!.suspended = true;
    const attempts: number[] = [];
    for (let elapsed = 0; elapsed < 3 * 60 * MIN; elapsed += HALF) {
      const before = asked(h).lists;
      await pass(h, token, HALF, running, HALF);
      if (asked(h).lists > before) attempts.push(h.clock.now());
    }
    // Asked again and again, each wait twice the last, up to an hour: never given up.
    expect(attempts.map((at) => (at - attempts[0]!) / MIN)).toEqual([0, 1, 3, 7, 15, 31, 63, 123]);
    expect(asked(h).dispatches).toBe(0);
    const shown = await heartbeat(h);
    expect(shown).toMatchObject({ status: "not_dispatching", reason: "credential_refused" });
    expect(shown.nextAttemptAt).toBeGreaterThan(h.clock.now());
    expect(heartbeatReasonText(shown.reason!)).toContain("credential");
    expect(heartbeatReasonText(shown.reason!)).not.toContain("workflow");
    expect(h.logs.some((line) => line.includes("workflow_missing"))).toBe(false);
    // The installation is restored. Nobody presses anything.
    h.github.installations[0]!.suspended = false;
    for (let elapsed = 0; elapsed < 61 * MIN && asked(h).dispatches === 0; elapsed += HALF) await pass(h, token, HALF, running, HALF);
    expect(asked(h).dispatches).toBe(1);
    expect(await heartbeat(h)).toMatchObject({ status: "ok", reason: null, nextAttemptAt: null });
  });

  test("a 401 on the dispatch is the credential's too, and the next attempt goes through", async () => {
    const { h, token, running } = await idle();
    const dispatch = h.github.dispatchWorkflow.bind(h.github);
    let refusals = 1;
    h.github.dispatchWorkflow = async (...args) => (refusals-- > 0 ? { ok: false, failure: "gone", credential: true } : dispatch(...args));
    await save(h);
    await pass(h, token, 5_000, running);
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "credential_refused", lastDispatchedAt: null });
    await pass(h, token, MIN, running);
    expect(h.github.dispatches).toHaveLength(1);
    expect(await heartbeat(h)).toMatchObject({ status: "ok", reason: null });
  });

  test("GitHub refuses the dispatch (403) although the installation is listed with the permission: it is tried again, longer and longer apart, and goes on by itself", async () => {
    const { h, token, running } = await idle();
    h.github.notPermitted.add("dispatchWorkflow");
    await save(h);
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 1 });
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "access_refused", permission: "granted", lastDispatchedAt: null, nextAttemptAt: h.clock.now() + MIN });
    await pass(h, token, 60 * MIN, running, HALF);
    // At 0, then after 1, 2, 4, 8, 16 and 32 minutes: the wait is not started over by the listing that goes through before each dispatch.
    expect(asked(h)).toEqual({ lists: 6, dispatches: 6 });
    expect(h.github.dispatches).toEqual([]);
    h.github.notPermitted.delete("dispatchWorkflow");
    for (let elapsed = 0; elapsed < 33 * MIN && h.github.dispatches.length === 0; elapsed += HALF) await pass(h, token, HALF, running, HALF);
    expect(h.github.dispatches).toHaveLength(1);
    expect(await heartbeat(h)).toMatchObject({ status: "ok", reason: null });
  });

  test("the App may not read the workflow's runs (403 on the listing): the same", async () => {
    const { h, token, running } = await idle();
    h.github.notPermitted.add("listWorkflowRuns");
    await save(h);
    await pass(h, token, 60 * MIN, running, HALF);
    expect(asked(h)).toEqual({ lists: 6, dispatches: 0 });
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "access_refused" });
  });

  test("a 403 because the permission was withdrawn since the installations were last listed: they are listed afresh, and it stops with that reason, asking nothing more until it is granted again", async () => {
    const { h, token, running } = await idle();
    await save(h);
    // Withdrawn in GitHub. Running Man's listing, read a moment ago, still says it is granted.
    h.github.grantActions("read");
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 1 });
    expect(await heartbeat(h)).toMatchObject({ status: "stopped", reason: "permission_missing", permission: "approval_pending", nextAttemptAt: null });
    await pass(h, token, 60 * MIN, running, HALF);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 1 });
    // Granted again: the listing every ten minutes finds it, and it goes on by itself.
    h.github.grantActions("write");
    for (let elapsed = 0; elapsed < 11 * MIN && h.github.dispatches.length === 0; elapsed += HALF) await pass(h, token, HALF, running, HALF);
    expect(h.github.dispatches).toHaveLength(1);
    expect(await heartbeat(h)).toMatchObject({ status: "ok", reason: null, permission: "granted" });
  });
});

describe("retrying", () => {
  test("\"Try again\" asks at once, whatever it was waiting for", async () => {
    const { h, token, running } = await idle();
    h.github.notPermitted.add("dispatchWorkflow");
    await save(h);
    await pass(h, token, 10 * MIN, running, HALF);
    const before = asked(h);
    h.github.notPermitted.delete("dispatchWorkflow");
    expect((await h.operator("POST", "/api/heartbeat/retry", {})).status).toBe(200);
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: before.lists + 1, dispatches: before.dispatches + 1 });
    expect(await heartbeat(h)).toMatchObject({ status: "ok", reason: null });
  });

  test("retrying while it is off is refused", async () => {
    const { h } = await paired();
    expect((await h.operator("POST", "/api/heartbeat/retry", {})).status).toBe(409);
  });
});

describe("a restart", () => {
  test("costs one look: a success inside the interval is found, and nothing is dispatched early", async () => {
    const { h, token, running } = await idle();
    await save(h);
    await pass(h, token, 5_000, running);
    finish(h);
    await pass(h, token, 3 * MIN, running);
    // What a restart loses: everything the heartbeat holds in memory.
    Object.assign(h.core.heartbeat, { reason: null, stopped: null, stoppedAt: null, nextCheckAt: 0, waitReason: null, retryMs: 0, checkedAt: null, lastDispatchedAt: null, lastSuccessAt: null });
    expect(asked(h)).toEqual({ lists: 2, dispatches: 1 });
    await pass(h, token, 5 * MIN, running);
    expect(asked(h)).toEqual({ lists: 3, dispatches: 1 });
    expect(await heartbeat(h)).toMatchObject({ status: "ok", lastDispatchedAt: null, lastSuccessAt: expect.any(Number) });
    await pass(h, token, 2 * MIN + 5_000, running);
    expect(asked(h)).toEqual({ lists: 4, dispatches: 2 });
  });
});

describe("a restart while heartbeats fail (#78)", () => {
  /** What a restart loses: everything the heartbeat holds in memory. */
  const restart = (h: Harness) => Object.assign(h.core.heartbeat, freshHeartbeat());

  test("the newest run failed two minutes ago: nothing is dispatched until the interval after that run was created has passed", async () => {
    const { h, token, running } = await idle();
    await save(h, { intervalMinutes: 10 });
    await pass(h, token, 5_000, running);
    const dispatchedAt = h.clock.now();
    finish(h, "failure");
    await pass(h, token, 2 * MIN, running);
    expect(asked(h)).toEqual({ lists: 3, dispatches: 1 });
    restart(h);
    // One look (two listings: the newest run, and that nothing ever succeeded), and then nothing until the run is an interval old.
    await pass(h, token, 8 * MIN - 5_000, running);
    expect(h.clock.now()).toBe(dispatchedAt + 10 * MIN - 5_000);
    expect(asked(h)).toEqual({ lists: 5, dispatches: 1 });
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "last_run_failed", lastDispatchedAt: null });
    await pass(h, token, 5_000, running);
    expect(asked(h)).toEqual({ lists: 7, dispatches: 2 });
  });

  test("a server that restarts every minute while heartbeats fail dispatches once an interval, not once a restart", async () => {
    const { h, token, running } = await idle();
    await save(h, { intervalMinutes: 10 });
    await pass(h, token, 5_000, running);
    for (let minute = 0; minute < 29; minute++) {
      if (h.github.workflowRuns.get(h.github.dispatches.at(-1)!.runId)!.status !== "completed") finish(h, "failure");
      await pass(h, token, MIN, running);
      restart(h);
    }
    // Twenty-nine minutes and twenty-nine restarts: the first dispatch, and one at ten and at twenty minutes.
    expect(h.github.dispatches).toHaveLength(3);
  });
});

describe("a save while a tick is waiting for GitHub (#80)", () => {
  /** The next listing of runs is held after GitHub has answered it, until `release` is called. */
  function hold(h: Harness) {
    const list = h.github.listWorkflowRuns.bind(h.github);
    let reached!: () => void;
    let release!: () => void;
    const listed = new Promise<void>((resolve) => (reached = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    h.github.listWorkflowRuns = async (...args) => {
      const answer = await list(...args);
      h.github.listWorkflowRuns = list;
      reached();
      await gate;
      return answer;
    };
    return { listed, release };
  }

  test("turned off between the listing and the dispatch: nothing is dispatched", async () => {
    const { h } = await idle();
    await save(h);
    const { listed, release } = hold(h);
    const tick = h.reconciler.tick();
    await listed;
    await save(h, { enabled: false });
    release();
    await tick;
    expect(asked(h)).toEqual({ lists: 1, dispatches: 0 });
    expect(h.github.dispatches).toEqual([]);
    expect(await heartbeat(h)).toMatchObject({ status: "off", lastDispatchedAt: null });
  });

  test.each([
    ["another workflow file", { workflow: "other-heartbeat.yml" }],
    ["another ref", { ref: "release" }],
    ["another label", { label: "team-ci" }],
  ])("changed to %s between the listing and the dispatch: nothing is dispatched with the old setting, and the next tick uses the new one", async (_what, change) => {
    const { h, token, running } = await idle();
    h.github.addWorkflow("other-heartbeat.yml", { labels: OWN_LABELS });
    await save(h);
    const { listed, release } = hold(h);
    const tick = h.reconciler.tick();
    await listed;
    await save(h, change);
    release();
    await tick;
    expect(h.github.dispatches).toEqual([]);
    // What the stale tick read is not kept either: the new setting is looked at afresh.
    expect((await heartbeat(h)).checkedAt).toBeNull();
    await pass(h, token, 5_000, running);
    if ("label" in change) {
      // No host carries the new label: nothing is dispatched at all.
      expect(h.github.dispatches).toEqual([]);
      expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "label_unmatched" });
    } else {
      expect(h.github.dispatches).toMatchObject(["workflow" in change ? { workflowFile: change.workflow, ref: "main" } : { workflowFile: FILE, ref: change.ref }]);
    }
  });
});

describe("the ref left empty follows the repository's default branch (#82)", () => {
  const defaults = (h: Harness) => h.github.count("getDefaultBranch");

  test("renamed: the next due heartbeat is dispatched on the new name, the setting shows it, and the change record says so", async () => {
    const { h, token, running } = await idle();
    await save(h, { ref: "" });
    expect(defaults(h)).toBe(1);
    await pass(h, token, 5_000, running);
    expect(h.github.dispatches).toMatchObject([{ ref: "main" }]);
    finish(h);
    await pass(h, token, 5 * MIN, running);
    h.github.defaultBranches.set(REPO, "trunk");
    const before = requests(h);
    await pass(h, token, 5 * MIN + 5_000, running);
    expect(h.github.dispatches).toMatchObject([{ ref: "main" }, { ref: "trunk" }]);
    // The look when due, the default branch, the dispatch: three, as at any due time with the ref left empty.
    // The rename itself costs two more, once: a listing of the runs on the new name, and the default branch read again before the dispatch.
    expect(requests(h) - before).toBe(5);
    expect(await heartbeat(h)).toMatchObject({ status: "ok", setting: { ref: "trunk", refIsDefault: true, changedBy: "alice" } });
    const followed = events(h).filter((event) => event.type === "heartbeat_changed").at(-1)!;
    expect(followed).toMatchObject({ cause: "system", by: null, detail: { ref: "trunk", from: "main", followed: "default_branch", refIsDefault: true } });
    expect(h.logs.some((line) => line.includes("heartbeat_default_branch_followed"))).toBe(true);
  });

  test("not renamed: one request more an interval than with a typed ref (four, not three), and no entry in the change record", async () => {
    const { h, token, running } = await idle();
    await save(h, { ref: "", intervalMinutes: 10 });
    await pass(h, token, 5_000, running);
    const entries = events(h).length;
    for (let round = 0; round < 3; round++) {
      finish(h);
      const before = requests(h);
      await pass(h, token, 10 * MIN, running, HALF);
      expect(requests(h) - before).toBe(4);
    }
    expect(events(h)).toHaveLength(entries);
  });

  test("nothing is asked about the default branch while no heartbeat is due", async () => {
    const { h, token, running } = await idle();
    await save(h, { ref: "" });
    await pass(h, token, 5_000, running);
    finish(h);
    const before = defaults(h);
    await pass(h, token, 9 * MIN, running, HALF);
    expect(defaults(h)).toBe(before);
  });

  test("a typed ref is used as typed, whatever the default branch is called, and the default branch is never asked for", async () => {
    const { h, token, running } = await idle();
    h.github.defaultBranches.set(REPO, "trunk");
    await save(h, { ref: "main" });
    await pass(h, token, 5_000, running);
    finish(h);
    await pass(h, token, 10 * MIN + 5_000, running);
    expect(h.github.dispatches).toMatchObject([{ ref: "main" }, { ref: "main" }]);
    expect(defaults(h)).toBe(0);
    expect(await heartbeat(h)).toMatchObject({ setting: { ref: "main", refIsDefault: false } });
  });

  test("the default branch cannot be read: nothing is dispatched on a name that may be stale, and it is asked again", async () => {
    const { h, token, running } = await idle();
    await save(h, { ref: "" });
    h.github.failing.add("getDefaultBranch");
    await pass(h, token, 5_000, running);
    expect(h.github.dispatches).toEqual([]);
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "github_unreachable" });
    h.github.failing.delete("getDefaultBranch");
    await pass(h, token, MIN, running);
    expect(h.github.dispatches).toMatchObject([{ ref: "main" }]);
  });
});

describe("each heartbeat uses up one runner", () => {
  test("the pool's only runner takes the workflow and is gone; nothing is dispatched until its replacement is idle, and then the heartbeat goes on", async () => {
    const { h, token, runner } = await idle();
    await save(h, { intervalMinutes: 5 });
    await pass(h, token, 5_000, [runner.id]);
    const first = h.github.dispatches[0]!;
    // The runner picks the heartbeat up, runs it and exits, as an ephemeral runner does.
    takeWithOwnRunner(h, first.jobId, runner.name);
    await pass(h, token, 5_000, [runner.id]);
    expect((await view(h)).runners[0]).toMatchObject({ id: runner.id, display: "busy" });
    h.github.complete(first.jobId);
    await gone(h, token, runner);
    // With a capacity of one there is no idle runner now: a job arriving at this moment waits for the replacement.
    expect((await view(h)).cloud.availability).toMatchObject({ ownCanTakeWork: false, reason: "all_busy" });
    const [replacement] = await bringUp(h, token);
    expect(replacement!.id).not.toBe(runner.id);
    // A real job takes the replacement for longer than the interval: the heartbeat waits for a runner, and asks GitHub nothing.
    h.github.takeJob(replacement!.name);
    await pass(h, token, 6 * MIN, [replacement!.id], HALF);
    expect(asked(h)).toEqual({ lists: 1, dispatches: 1 });
    expect(await heartbeat(h)).toMatchObject({ status: "not_dispatching", reason: "all_busy" });
    await gone(h, token, replacement!);
    const [third] = await bringUp(h, token);
    await pass(h, token, 5_000, [third!.id]);
    expect(asked(h)).toEqual({ lists: 2, dispatches: 2 });
    expect(await heartbeat(h)).toMatchObject({ status: "ok", reason: null, lastSuccessAt: expect.any(Number) });
    // The job observer saw the heartbeat's job as one of the own runners' jobs.
    const observed = h.db.query<{ status: string; own_runner: string | null }, [number]>("SELECT status, own_runner FROM job_observations WHERE job_id = ?").get(first.jobId);
    expect(observed).toMatchObject({ status: "completed", own_runner: runner.id });
  });
});

describe("never two dispatches inside one interval", () => {
  test("whatever the runs do, over six hours the dispatches are at least an interval apart and the requests stay within three an interval", async () => {
    const { h, token, running } = await idle();
    await save(h, { intervalMinutes: 10 });
    const outcomes = ["success", "failure", "success", "cancelled", "leave", "success"];
    let handled = 0;
    for (let elapsed = 0; elapsed < 6 * 60 * MIN; elapsed += HALF) {
      await pass(h, token, HALF, running, HALF);
      if (h.github.dispatches.length > handled) {
        const outcome = outcomes[handled++ % outcomes.length]!;
        // "leave": the run is left queued for this round and ends at the next dispatch's turn.
        if (outcome !== "leave") finish(h, outcome);
        else {
          const { jobId } = h.github.dispatches.at(-1)!;
          h.github.assign(jobId, { id: 1, name: "a-runner" });
        }
      } else if (handled > 0 && h.github.workflowJobs.get(h.github.dispatches.at(-1)!.jobId)!.status === "in_progress" && elapsed % (20 * MIN) === 0) {
        h.github.complete(h.github.dispatches.at(-1)!.jobId);
      }
    }
    const times = h.github.log.filter((entry) => entry.method === "dispatchWorkflow").map((entry) => entry.at);
    expect(times.length).toBeGreaterThan(20);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(10 * MIN);
    // Per rolling hour: at most a few requests an interval. Here never more than 30, of the 600 the hour allows.
    const all = h.github.log.filter((entry) => entry.method === "dispatchWorkflow" || entry.method === "listWorkflowRuns").map((entry) => entry.at);
    let start = 0;
    for (let end = 0; end < all.length; end++) {
      while (all[end]! - all[start]! >= 60 * MIN) start++;
      expect(end - start + 1).toBeLessThanOrEqual(30);
    }
  });
});
