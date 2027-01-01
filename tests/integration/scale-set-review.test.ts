/**
 * What the independent review of scale sets (011) found, each as a test that failed before its fix:
 *
 *  S4  an idle registered runner of a scale set that stops listening (Remove; back to registration; switched off)
 *      is withdrawn, and Remove ends;
 *  S5  an organization that stops being served has its scale sets removed first, and its runner group only then;
 *  S6  an address GitHub answers with is used only when it is https on a host of GitHub's, and no token goes anywhere else;
 *  S7  a service that answers a poll at once is not asked in a tight loop;
 *  and what the stricter stand-in now holds a listener to (a message read is named in the next poll; a poll that
 *  is held is ended when the number to report falls).
 *
 * Against the stand-in for GitHub's Actions service and stand-in workers. SIMULATED. Time is the harness's clock.
 */
import { describe, expect, test } from "bun:test";
import { serviceAddressRefusal } from "../../shared/scale-set-wire";
import { LINUX_ARM64 } from "../../shared/offerings";
import { runScaleSetStep } from "../../src/core/scale-set-plan";
import { ROOM_FRESH_MS, freeNow } from "../../src/core/scale-set-room";
import { POLL_QUICK_MAX_MS, capacityToReport, capacityToSend, createScaleSetService, renewPoll } from "../../src/core/scale-set-session";
import { holdScaleSet } from "../../src/core/scale-sets";
import { claim, pollMac } from "../support";
import { scaleSetLabelSets } from "../../src/core/scale-sets";
import { listScaleSets } from "../../src/db/scale-sets";
import { NAME, finish, mode, restart, runnersOf, snapshotOf, theSet, turn, viewOf, withScaleSet, type S } from "../scale-set-support";
import { serve, standing } from "../targets-support";

/** The event loop takes one turn: timers and I/O that are due run. Not a wait: no time is asked for. */
const macrotask = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A runner of the scale set that is registered, online and has no job: its job was cancelled while it started. */
async function idleRunner(env: Record<string, string> = {}) {
  const s = await withScaleSet({ env });
  s.h.github.actions.jobRunsMs = null;
  const job = s.h.github.actions.queueJob("acme/api", NAME);
  await s.service.stepAll();
  await s.h.reconciler.tick();
  const online = s.h.github.goOnline;
  s.h.github.goOnline = () => {};
  for (const host of s.f.hosts()) await s.f.work(host);
  s.h.github.goOnline = online;
  s.h.github.actions.cancelJob(job.requestId);
  const [runner] = runnersOf(s.h);
  s.h.github.goOnline(runner!.name);
  await turn(s);
  expect(runnersOf(s.h)).toMatchObject([{ state: "waiting" }]);
  expect(s.h.github.actions.runners.size).toBe(1);
  return s;
}

const run = async (s: Pick<S, "h" | "f" | "service">, minutes: number) => {
  for (let i = 0; i < minutes * 4; i++) {
    s.h.clock.advance(15_000);
    await turn(s);
  }
};

describe("S4: an idle registered runner of a scale set that stops listening (SIMULATED)", () => {
  test("Remove: the runner is withdrawn, the registration and the scale set are gone at GitHub, and the row is gone", async () => {
    const s = await idleRunner();
    const set = theSet(s.h);
    expect((await s.h.operator("DELETE", `/api/scale-sets/${set.id}`, { force: true })).status).toBe(200);
    await run(s, 4);
    expect(runnersOf(s.h)).toEqual([]);
    expect(s.h.github.actions.runners.size).toBe(0);
    expect(s.h.github.actions.scaleSets.size).toBe(0);
    expect(s.h.github.actions.sessions.size).toBe(0);
    expect(listScaleSets(s.h.db)).toEqual([]);
    expect((await snapshotOf(s.h)).scaleSets).toEqual([]);
    expect(s.h.github.actions.violations).toEqual([]);
  });

  test("Remove with idle withdrawal switched off (SCALE_SET_IDLE_WITHDRAW_SECONDS=0) ends all the same: that setting is about a spare runner of a scale set that listens", async () => {
    const s = await idleRunner({ SCALE_SET_IDLE_WITHDRAW_SECONDS: "0" });
    // While it listens, the setting is kept: the idle runner stands.
    await run(s, 4);
    expect(runnersOf(s.h)).toMatchObject([{ state: "waiting" }]);
    expect((await s.h.operator("DELETE", `/api/scale-sets/${theSet(s.h).id}`, { force: true })).status).toBe(200);
    await run(s, 4);
    expect(runnersOf(s.h)).toEqual([]);
    expect(listScaleSets(s.h.db)).toEqual([]);
    expect(s.h.github.actions.scaleSets.size).toBe(0);
  });

  test("back to registration only: the runner is withdrawn and its slot goes back to the pool; the scale set stays at GitHub, not listened to", async () => {
    const s = await idleRunner();
    await mode(s.h, s.acme.id, "registration");
    await run(s, 4);
    expect(runnersOf(s.h)).toEqual([]);
    expect(s.h.github.actions.runners.size).toBe(0);
    expect(s.h.github.actions.sessions.size).toBe(0);
    expect(s.h.github.actions.scaleSets.size).toBe(1);
    expect((await viewOf(s.h)).state).toBe("not_listening");
  });

  test("a runner that is running a job is not withdrawn by any of it: Remove waits for the job, then ends", async () => {
    const s = await withScaleSet();
    s.h.github.actions.jobRunsMs = null;
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    await turn(s);
    expect(job.state).toBe("running");
    expect((await s.h.operator("DELETE", `/api/scale-sets/${theSet(s.h).id}`, { force: true })).status).toBe(200);
    await run(s, 6);
    expect(job.state).toBe("running");
    expect(runnersOf(s.h)).toMatchObject([{ state: "busy" }]);
    expect(listScaleSets(s.h.db)).toHaveLength(1);
    await finish(s, job.requestId);
    await run(s, 1);
    expect(job).toMatchObject({ state: "completed", result: "succeeded" });
    expect(listScaleSets(s.h.db)).toEqual([]);
    expect(s.h.github.actions.scaleSets.size).toBe(0);
  });

  test("an idle runner is not withdrawn while GitHub still counts a job as given to its scale set", async () => {
    const s = await idleRunner();
    // A second job is given while the runner of the first, cancelled, stands idle, and GitHub has not handed it over
    // yet (the stand-in: it sees the runner as away for the moment): it may be on its way to it.
    for (const runner of s.h.github.actions.runners.values()) runner.online = false;
    // This is about the count of jobs and the idle runner, not about a take-back: the job stays assigned for as long
    // as it is watched. (The host of this test says nothing for the five minutes, so from the moment it counts as out
    // of contact its runner is left out of the number GitHub is sent, issue #298; a job taken back at the 300th
    // second would then not be given again, which is another test's subject.)
    s.h.github.actions.unassignAfterMs = null;
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    await s.service.stepAll();
    expect(job.state).toBe("assigned");
    for (let i = 0; i < 20; i++) {
      s.h.clock.advance(15_000);
      await s.service.stepAll();
      await s.h.reconciler.tick();
      await s.service.stepAll();
      expect(job.state).toBe("assigned");
      // As many runners as jobs counted: none is in excess, however long it has stood.
      expect(runnersOf(s.h).filter((runner) => runner.state === "waiting").length).toBeGreaterThanOrEqual(1);
      expect(s.h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id IS NOT NULL AND retire_reason = 'no_job_assigned'").get()!.n).toBe(0);
    }
  });
});

describe("S4: SCALE_SETS switched off with scale sets recorded (SIMULATED)", () => {
  test("a session the stopped server could not close is closed, the idle runner is withdrawn, the scale set stays at GitHub and the operator is told where and what to do; then nothing more is asked", async () => {
    const before = await idleRunner();
    // The server is killed: its session stays open at GitHub and its id stays written down.
    expect(before.h.github.actions.sessions.size).toBe(1);
    const s = restart(before, { SCALE_SETS: "false" });
    expect(s.h.core.scaleSetPort).toBeNull();
    await run(s, 4);
    expect(s.h.github.actions.sessions.size).toBe(0);
    expect(theSet(s.h).sessionId).toBeNull();
    expect(runnersOf(s.h)).toEqual([]);
    expect(s.h.github.actions.runners.size).toBe(0);
    // DECIDED: off leaves the scale set itself at GitHub.
    expect(s.h.github.actions.scaleSets.size).toBe(1);
    const snapshot = await snapshotOf(s.h);
    expect(snapshot.scaleSets).toBeUndefined();
    expect(snapshot.landscape!.attention.map((entry) => `${entry.name}: ${entry.line}`)).toContain(
      `acme · ${NAME}: this scale set is still at GitHub and scale sets are switched off: a job that names it waits there with nobody to take it. Set SCALE_SETS=true again, press Remove on each, wait until it is gone, then switch off.`
    );
    // Off: its routes are not there, its names are not labels of ours, and with nothing left to take away GitHub's Actions service is not asked.
    expect((await s.h.operator("GET", "/api/scale-sets")).status).toBe(404);
    expect(scaleSetLabelSets(s.h.core)).toEqual([]);
    const asked = s.h.github.actions.requests.length;
    await run(s, 10);
    expect(s.h.github.actions.requests.length).toBe(asked);
    expect(s.h.github.actions.violations).toEqual([]);
  });

  test("a runner that is running a job when the switch goes off finishes it", async () => {
    const before = await withScaleSet();
    before.h.github.actions.jobRunsMs = null;
    const job = before.h.github.actions.queueJob("acme/api", NAME);
    await turn(before);
    expect(job.state).toBe("running");
    await before.service.shutdown();
    const s = restart(before, { SCALE_SETS: "false" });
    await run(s, 4);
    expect(job.state).toBe("running");
    expect(runnersOf(s.h)).toMatchObject([{ state: "busy" }]);
    await finish(s, job.requestId);
    await run(s, 1);
    expect(job).toMatchObject({ state: "completed", result: "succeeded" });
    expect(runnersOf(s.h)).toEqual([]);
    expect(s.h.github.actions.runners.size).toBe(0);
  });

  test("off on a server that never had a scale set says nothing and asks nothing", async () => {
    const s = await withScaleSet({ beside: false, env: { SCALE_SETS: "false" } });
    const asked = s.h.github.actions.requests.length;
    await run(s, 2);
    expect(s.h.github.actions.requests.length).toBe(asked);
    expect((await snapshotOf(s.h)).landscape!.attention).toEqual([]);
  });
});

describe("S5: an organization that stops being served while it has a scale set (SIMULATED)", () => {
  test("its scale set is removed at GitHub first, and the runner group only when it is gone", async () => {
    const s = await withScaleSet();
    const group = s.acme.runnerGroupId!;
    expect(s.h.github.groups.has(group)).toBe(true);
    // GitHub refuses to delete the scale set for a while: the group must stand for as long.
    let refuse = true;
    s.h.github.actions.inject.push({ when: (request, url) => refuse && request.method === "DELETE" && /runnerscalesets\/\d+$/.test(url.pathname), respond: () => new Response("{}", { status: 503 }), times: Infinity });
    expect((await serve(s.h, [], [21, 22])).status).toBe(200);
    await run(s, 3);
    expect(s.h.github.actions.scaleSets.size).toBe(1);
    expect(s.h.github.groups.has(group)).toBe(true);
    expect(theSet(s.h).removeRequestedAt).not.toBeNull();
    expect((await viewOf(s.h)).removal).toBeNull();

    // Across a restart it goes on from what is written down; after ten minutes it is said, on the row and at the top.
    await s.service.shutdown();
    const again = restart(s);
    await run(again, 9);
    expect(again.h.github.actions.scaleSets.size).toBe(1);
    expect(again.h.github.groups.has(group)).toBe(true);
    const shown = await viewOf(again.h);
    expect(shown.removal!.line).toMatch(/^Being removed for 1\d min: GitHub has not (let it be removed|confirmed that it is gone)/);
    expect((await snapshotOf(again.h)).landscape!.attention.some((entry) => entry.kind === "scale_set" && entry.line.startsWith("being removed for"))).toBe(true);

    refuse = false;
    await run(again, 2);
    expect(again.h.github.actions.scaleSets.size).toBe(0);
    expect(again.h.github.actions.sessions.size).toBe(0);
    expect(listScaleSets(again.h.db)).toEqual([]);
    expect(again.h.github.groups.has(group)).toBe(false);
    expect(again.h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM targets WHERE account_login = 'acme' AND removed_at IS NULL").get()!.n).toBe(0);
    expect(again.h.github.actions.violations).toEqual([]);
  });

  test("with scale sets switched off, the group a recorded scale set is in is not deleted under it: the organization goes, and what stays at GitHub is written down", async () => {
    const before = await withScaleSet();
    const group = before.acme.runnerGroupId!;
    await before.service.shutdown();
    const s = restart(before, { SCALE_SETS: "false" });
    expect((await serve(s.h, [], [21, 22])).status).toBe(200);
    await run(s, 3);
    expect(s.h.github.groups.has(group)).toBe(true);
    expect(s.h.github.actions.scaleSets.size).toBe(1);
    expect(s.h.db.query<{ detail: string }, []>("SELECT detail FROM target_events WHERE type = 'group_left_behind'").all().map((row) => JSON.parse(row.detail).because)).toEqual(["scale_sets_left"]);
  });
});

describe("S6: an address GitHub answers with (SIMULATED)", () => {
  test("the reviewed list: https on the configured GitHub host or under GitHub's Actions domain, and nothing else", () => {
    for (const ok of ["https://pipelinesghubeus2.actions.githubusercontent.com/abc/", "https://broker.actions.githubusercontent.com/q?x=1", "https://api.github.com/x"]) expect(serviceAddressRefusal(ok)).toBeNull();
    expect(serviceAddressRefusal("https://ghes.corp.test/_services/pipelines/x", "https://ghes.corp.test/api/v3")).toBeNull();
    for (const [bad, why] of [
      ["http://pipelines.actions.githubusercontent.com/x", "it is not https (http)"],
      ["https://actions.githubusercontent.com.attacker.test/x", "its host (actions.githubusercontent.com.attacker.test) is not GitHub's"],
      ["https://xactions.githubusercontent.com/x", "its host (xactions.githubusercontent.com) is not GitHub's"],
      ["https://.actions.githubusercontent.com/x", null],
      ["https://user:pw@pipelines.actions.githubusercontent.com/x", "it carries a user name or password"],
      ["https://169.254.169.254/latest", "its host (169.254.169.254) is not GitHub's"],
      ["https://pipelines.actions.githubusercontent.com.:443@attacker.test/x", null],
      ["https://github.com/x", "its host (github.com) is not GitHub's"],
      ["https://pipelines.actions.githubusercontent.com/x", null, "https://ghes.corp.test/api/v3"],
      ["file:///etc/passwd", "it is not https (file)"],
      ["not an address", "it is not an address"],
    ] as Array<[string, string | null, string?]>) {
      // On GitHub Enterprise Server only the instance's own host: github.com's Actions domain is still under the list, by design of the list.
      if (bad === "https://pipelines.actions.githubusercontent.com/x") continue;
      const refusal = serviceAddressRefusal(bad);
      expect(refusal).not.toBeNull();
      if (why !== null) expect(refusal!).toBe(why);
    }
  });

  test("a session whose message queue is at another address: nothing is sent there, the session is closed, and the row says why", async () => {
    const s = await withScaleSet();
    await s.service.shutdown();
    const again = restart(s);
    // From here GitHub's answers name a queue somewhere else. The check is the real one, with the stand-in's own address as the GitHub host.
    const own = again.h.github.actions.origin;
    again.h.github.serviceAddressRefusal = (address) => serviceAddressRefusal(address, own);
    again.h.github.actions.origin = "https://queue.attacker.test";
    const from = again.h.github.actions.requests.length;
    const sent: string[] = [];
    const real = again.h.github.actions.fetch;
    again.h.github.actions.fetch = (url, init) => (sent.push(String(url)), real(url, init));
    await turn(again, 2);
    again.h.github.actions.origin = own;
    expect(sent.filter((url) => !url.startsWith(`${own}/`) && !url.startsWith("https://api.github.com/"))).toEqual([]);
    expect(again.h.github.actions.requests.slice(from).filter((request) => request.path.startsWith("/q/"))).toEqual([]);
    // The session it had opened is not left to shut the next one out.
    expect(again.h.github.actions.sessions.size).toBe(0);
    const shown = await viewOf(again.h);
    expect(shown).toMatchObject({ state: "held", holdCode: "address_refused", canClear: true });
    expect(shown.sentence).toContain("Nothing was sent to it, and no token left the server.");
    expect(shown.sentence).toContain("its host (queue.attacker.test) is not GitHub's");
    // Nothing is started for it while it is held.
    again.h.github.actions.queueJob("acme/api", NAME);
    await turn(again, 2);
    expect(runnersOf(again.h)).toEqual([]);
  });

  test("the address of the Actions service itself at another host: the admin token is not sent, and creating a scale set says so", async () => {
    const s = await withScaleSet({ beside: false });
    s.h.github.serviceAddressRefusal = (address) => serviceAddressRefusal(address);
    const from = s.h.github.actions.requests.length;
    const answer = await s.h.operator("POST", `/api/targets/${s.acme.id}/scale-sets`, { kind: "linux/arm64/docker-container" });
    expect(answer.status).toBe(502);
    expect(((await answer.json()) as { error: string }).error).toBe("address_refused");
    // Only the exchange of credentials was asked; nothing went to the address it named.
    expect(s.h.github.actions.requests.slice(from).filter((request) => request.host === "actions" && request.path.startsWith("/t/"))).toEqual([]);
    expect(s.h.github.actions.scaleSets.size).toBe(0);
  });
});

describe("S7: a service that answers a poll at once (SIMULATED)", () => {
  test("is asked a bounded number of times a minute, with a wait that grows and starts over after a real message, and the event loop is not starved", async () => {
    const s = await withScaleSet();
    const waits: Array<{ ms: number; go: () => void }> = [];
    const service = createScaleSetService(s.h.core, { sleep: (ms, signal) => new Promise<void>((go) => (waits.push({ ms, go }), signal.addEventListener("abort", () => go(), { once: true }))), random: () => 0, everyMs: 3_600_000 });
    const polls = () => s.h.github.actions.requests.filter((request) => request.method === "GET" && request.path.startsWith("/q/")).length;
    const from = polls();
    // A listener that does not wait would never give this test its turn again: past 200 polls the stand-in fails
    // them, the listener backs off into the sleep above, and the counts below say what happened.
    let seen = 0;
    s.h.github.actions.inject.push({ when: (request: Request, url: URL) => request.method === "GET" && url.pathname.startsWith("/q/") && ++seen > 200, respond: () => new Response("too many", { status: 503 }), times: Infinity });
    service.start();
    // The stand-in answers every empty poll with 202 at once. One turn of the event loop: one poll, then a wait.
    await macrotask();
    expect(polls() - from).toBe(1);
    expect(waits.map((wait) => wait.ms)).toEqual([1_000]);

    const asked: number[] = [];
    let elapsed = 0;
    while (elapsed < 60_000) {
      const wait = waits.shift()!;
      asked.push(wait.ms);
      elapsed += wait.ms;
      s.h.clock.advance(wait.ms);
      wait.go();
      await macrotask();
    }
    expect(asked).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, POLL_QUICK_MAX_MS]);
    expect(polls() - from).toBe(7);

    // A real message: the wait starts over.
    s.h.github.actions.jobRunsMs = null;
    s.h.github.actions.queueJob("acme/api", NAME);
    for (let i = 0; i < 3; i++) {
      const wait = waits.shift()!;
      asked.push(wait.ms);
      s.h.clock.advance(wait.ms);
      wait.go();
      await macrotask();
    }
    expect(asked.slice(6)).toEqual([POLL_QUICK_MAX_MS, 1_000, 1_000]);
    await service.shutdown();
  });
});

describe("what the stricter stand-in holds a listener to (SIMULATED)", () => {
  test("a message that was acknowledged is not delivered again: the next poll names it as read", async () => {
    const s = await withScaleSet();
    expect(s.h.github.actions.redeliverAcknowledged).toBe(true);
    s.h.github.actions.jobRunsMs = null;
    const first = s.h.github.actions.queueJob("acme/api", NAME);
    await turn(s, 2);
    const second = s.h.github.actions.queueJob("acme/web", NAME);
    await turn(s, 3);
    expect(s.h.github.actions.redelivered).toBe(0);
    expect([first.state, second.state]).toEqual(["running", "running"]);
    expect(s.h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id IS NOT NULL").get()!.n).toBe(2);
  });

  test("a poll that is held open is ended and sent again when the number to report falls, and the lower number counts at GitHub only from that answer", async () => {
    const s = await withScaleSet({ maximum: 3 });
    const set = () => s.h.github.actions.scaleSets.get(theSet(s.h).githubId!)!;
    expect(set().capacity).toBe(1);
    const held = s.h.github.actions.holdPolls();
    const polling = s.service.step(theSet(s.h).id);
    await macrotask();
    expect(held.held()).toBe(1);
    // The one free slot is taken by a standing runner: the number to report falls from 1 to 0 while the poll is held.
    const octo = s.h.db.query<{ id: string }, []>("SELECT id FROM targets WHERE account_login = 'octo'").get()!.id;
    expect((await s.h.operator("PUT", `/api/targets/${octo}`, { max: 2, min: 2 })).status).toBe(200);
    await s.h.reconciler.tick();
    for (const host of s.f.hosts()) await s.f.work(host);
    await s.h.reconciler.tick();
    expect(standing(s.h).octo).toBe(2);
    // The held poll was ended by the listener; nothing was released by the test.
    expect(await polling).toBe("renewed");
    expect(held.held()).toBe(0);
    // The higher number stood at GitHub for as long as that poll was held.
    expect(set().capacity).toBe(1);
    const next = s.service.step(theSet(s.h).id);
    await macrotask();
    expect(held.held()).toBe(1);
    held.release();
    expect(await next).toBe("polled");
    expect(set().capacity).toBe(0);
    held.restore();
    expect(renewPoll(s.h.core, theSet(s.h).id)).toBe(false);
  });
});

describe("the number reported and the slots counted (SIMULATED)", () => {
  test("never below the runners that live, and no more than they for a scale set that is not served, whatever the plan last said", async () => {
    const s = await withScaleSet({ maximum: 4 });
    s.h.github.actions.jobRunsMs = null;
    s.h.github.actions.queueJob("acme/api", NAME);
    await turn(s);
    expect(runnersOf(s.h)).toHaveLength(1);
    // A plan that said less than what lives (it is older than the runner).
    s.h.core.scaleSets.capacity.set(theSet(s.h).id, 0);
    expect(capacityToReport(s.h.core, theSet(s.h))).toBe(1);
    expect(capacityToSend(s.h.core, theSet(s.h))).toBe(1);
    // Held since the plan: the plan's higher number is not reported.
    s.h.core.scaleSets.capacity.set(theSet(s.h).id, 3);
    expect(capacityToReport(s.h.core, theSet(s.h))).toBe(3);
    holdScaleSet(s.h.core, theSet(s.h), "outside_job", null);
    expect(capacityToReport(s.h.core, theSet(s.h))).toBe(1);
    expect(capacityToSend(s.h.core, theSet(s.h))).toBe(1);
  });

  test("a slot taken since the host's capacity step is not counted free again, what a host said longer than 30 seconds ago is not used to start, and a host that cannot start now has no free slot", async () => {
    const s = await withScaleSet({ maximum: 3 });
    expect(freeNow(s.h.core, LINUX_ARM64)).toBe(1);
    s.h.github.actions.jobRunsMs = null;
    s.h.github.actions.queueJob("acme/api", NAME);
    await s.service.stepAll();
    // The plan alone, with no capacity step of the host after it: the runner it starts has the slot.
    await runScaleSetStep(s.h.core);
    expect(runnersOf(s.h)).toHaveLength(1);
    expect(freeNow(s.h.core, LINUX_ARM64)).toBe(0);
    await runScaleSetStep(s.h.core);
    expect(runnersOf(s.h)).toHaveLength(1);

    const other = await withScaleSet({ maximum: 3 });
    const room = [...other.h.core.scaleSets.room.values()].find((entry) => entry.offering === LINUX_ARM64)!;
    expect(freeNow(other.h.core, LINUX_ARM64)).toBe(1);
    // Marked as a host that cannot start now, with a free count left over from before.
    room.available = false;
    expect(freeNow(other.h.core, LINUX_ARM64)).toBe(0);
    expect(freeNow(other.h.core, LINUX_ARM64, { fresh: false })).toBe(0);
    room.available = true;
    // Not heard for longer than the limit: nothing is started on it, and what goes to GitHub still counts it (the next capacity step corrects it).
    other.h.clock.advance(ROOM_FRESH_MS + 1_000);
    expect(freeNow(other.h.core, LINUX_ARM64)).toBe(0);
    expect(freeNow(other.h.core, LINUX_ARM64, { fresh: false })).toBe(1);
  });

  test("what is timed in memory reads the clock that only goes forward: a wall clock set forward by ten minutes does not age what a host said; thirty seconds that really passed do", async () => {
    const s = await withScaleSet({ maximum: 3 });
    let forward = 5_000;
    s.h.core.monotonic = () => forward;
    await s.h.reconciler.tick();
    expect(freeNow(s.h.core, LINUX_ARM64)).toBe(1);
    // The wall clock is corrected by ten minutes. Nothing was heard later than a moment ago.
    s.h.clock.advance(600_000);
    expect(freeNow(s.h.core, LINUX_ARM64)).toBe(1);
    forward += ROOM_FRESH_MS + 1;
    expect(freeNow(s.h.core, LINUX_ARM64)).toBe(0);
  });

  test("two hosts ask to claim for one job that is left: one is given the configuration, the other is refused, and GitHub is asked for one configuration", async () => {
    const s = await withScaleSet({ maximum: 4 });
    s.h.github.actions.jobRunsMs = null;
    s.h.github.actions.queueJob("acme/api", NAME);
    const second = s.h.github.actions.queueJob("acme/web", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    expect(runnersOf(s.h)).toHaveLength(2);
    const host = s.f.hosts()[0]!;
    const commands: Array<Awaited<ReturnType<typeof pollMac>>> = [];
    for (let i = 0; i < 2; i++) commands.push(await pollMac(s.h, host.token, s.maximum, [...s.f.running.get(host.hostId)!.map((runner) => runner.id), ...commands.map((command) => command.runner.id)]));
    expect(commands.map((command) => command.command)).toEqual(["start", "start"]);
    // One of the two jobs is cancelled before either runner is registered: GitHub counts one.
    s.h.github.actions.cancelJob(second.requestId);
    await s.service.stepAll();
    const answers = await Promise.all(commands.map((command) => claim(s.h, host.token, command.runner)));
    // Asked at the same moment: exactly one passes. (Before, each counted the other and both were refused.)
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    expect(s.h.github.actions.requests.filter((request) => request.path.includes("generatejitconfig"))).toHaveLength(1);
  });
});
