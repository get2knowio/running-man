/**
 * The scale set port against a local HTTP stand-in: a real `fetch`, a socket, polls really held open.
 * The stand-in refuses and records any request that is not what GitHub's Go client sends, so "no
 * violations" at the end of a test is the wire table holding for every call the test made.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { exceedsSafeInteger } from "../../shared/bigids";
import { holdsSecret } from "../../shared/scrub";
import { FakeGitHub } from "./fake";
import { createScaleSetPort, type Observation, type ScaleSetDeps, type ScaleSetLogEntry, type ScaleSetPlace, type ScaleSetRefusal, type ScaleSetSession } from "./scale-sets";

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

async function setup(options: Partial<ScaleSetDeps> = {}) {
  let now = 1_800_000_000_000;
  const clock = { now: () => now, advance: (ms: number) => void (now += ms) };
  const github = new FakeGitHub();
  github.now = clock.now;
  github.grantOrgRunners();
  const group = await github.createRunnerGroup(7, "octo", { name: "Running Man", repositoryIds: [1] });
  if (!group.ok) throw new Error("no group");
  const fake = github.actions;
  fake.holdMs = 30;
  const server = fake.listen();
  stops.push(server.stop);
  const sleeps: number[] = [];
  const logs: ScaleSetLogEntry[] = [];
  const seen: Observation[] = [];
  const fetched: Array<{ url: string; init?: RequestInit }> = [];
  const port = createScaleSetPort({
    version: "0.8.3",
    clock,
    apiBase: server.origin,
    sleep: async (ms) => void sleeps.push(ms),
    random: () => 0,
    fetch: (url, init) => (fetched.push({ url, init }), fetch(url, init)),
    // The stand-in listens on a local socket, in plain http: only its own address is taken, in place of GitHub's hosts.
    serviceAddressRefusal: (address) => (address.startsWith(`${server.origin}/`) ? null : "it is not the stand-in's"),
    credentials: { installationToken: async (id) => ({ token: fake.issueInstallationToken(id!), expiresAt: now + 3_600_000, permissions: {} }) },
    log: (entry) => logs.push(entry),
    observe: (observation) => seen.push(observation),
    ...options,
  });
  const place: ScaleSetPlace = { kind: "organization", installationId: 7, org: "octo", groupId: group.value.id };
  const count = (method: string, path: RegExp) => fake.requests.filter((request) => request.method === method && path.test(request.path)).length;
  return { clock, github, fake, port, place, groupId: group.value.id, sleeps, logs, seen, fetched, count, server };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const value = <T>(result: { ok: true; value: T } | ScaleSetRefusal): T => {
  if (!result.ok) throw new Error(`refused: ${result.failure} (${result.status})`);
  return result.value;
};
const refused = <T>(result: { ok: true; value: T } | ScaleSetRefusal): ScaleSetRefusal => {
  if (result.ok) throw new Error("expected a refusal");
  return result;
};
async function withSession(s: Setup, name = "arm"): Promise<{ id: number; session: ScaleSetSession }> {
  const set = value(await s.port.createScaleSet(s.place, { name, runnerGroupId: s.groupId }));
  return { id: set.id, session: value(await s.port.openSession(s.place, set.id, "running-man-test")) };
}
const poll = (s: Setup, session: ScaleSetSession, lastMessageId = 0, maxCapacity = 1) => s.port.nextMessage(session, { lastMessageId, maxCapacity });

describe("a job from announcement to completion", () => {
  test("every call of the contract, in order, with nothing the Go client would not send", async () => {
    const s = await setup();
    // The flow the acquire call exists for: the job is announced and stays unassigned until it is taken.
    s.fake.flow = "available-first";
    expect(value(await s.port.connect(s.place)).expiresAt).toBe(s.clock.now() + 3_600_000);
    expect(value(await s.port.findRunnerGroupId(s.place, "Running Man"))).toBe(s.groupId);
    expect(value(await s.port.findRunnerGroupId(s.place, "No such group"))).toBeNull();
    expect(value(await s.port.findScaleSet(s.place, s.groupId, "arm"))).toBeNull();

    const set = value(await s.port.createScaleSet(s.place, { name: "arm", runnerGroupId: s.groupId }));
    expect(set).toMatchObject({ name: "arm", runnerGroupId: s.groupId, runnerGroupName: "Running Man", labels: ["arm"], disableUpdate: true });
    expect(value(await s.port.getScaleSet(s.place, set.id))).toEqual(set);
    expect(value(await s.port.findScaleSet(s.place, s.groupId, "arm"))).toEqual(set);
    expect(value(await s.port.getScaleSet(s.place, 999_999))).toBeNull();

    const session = value(await s.port.openSession(s.place, set.id, "running-man-test"));
    expect(session.statistics).toEqual({ available: 0, acquired: 0, assigned: 0, running: 0, registered: 0, busy: 0, idle: 0 });
    // Nothing waits: the poll is held, then answered 202.
    expect(value(await poll(s, session))).toBeNull();

    const job = s.fake.queueJob("octo/private-repo", "arm");
    expect(exceedsSafeInteger(job.requestId)).toBe(true);
    const available = value(await poll(s, session))!;
    expect(available.jobs).toHaveLength(1);
    expect(available.jobs[0]).toMatchObject({ type: "available", requestId: job.requestId, runId: job.runId, ownerName: "octo", repositoryName: "private-repo", jobId: job.jobId, requestLabels: ["arm"], assignedAt: null });
    expect(available.statistics).toMatchObject({ available: 1, assigned: 0 });
    value(await s.port.acknowledge(session, available.messageId));

    // The id goes back to GitHub digit for digit.
    expect(value(await s.port.acquireJobs(session, [job.requestId]))).toEqual([job.requestId]);
    expect(s.fake.jobs.get(job.requestId)!.state).toBe("assigned");
    const assigned = value(await poll(s, session, available.messageId))!;
    expect(assigned.jobs[0]).toMatchObject({ type: "assigned", requestId: job.requestId });
    expect(assigned.statistics).toMatchObject({ available: 0, acquired: 1, assigned: 1 });
    value(await s.port.acknowledge(session, assigned.messageId));

    const registration = value(await s.port.generateScaleSetJitConfig(s.place, set.id, { name: "rm-spike-a" }));
    expect(value(await s.port.getScaleSetRunner(s.place, registration.runnerId))).toEqual({ id: registration.runnerId, name: "rm-spike-a", scaleSetId: set.id });
    s.fake.runnerOnline(registration.jitConfig);
    const started = value(await poll(s, session, assigned.messageId))!;
    expect(started.jobs[0]).toMatchObject({ type: "started", requestId: job.requestId, runnerId: registration.runnerId, runnerName: "rm-spike-a" });
    value(await s.port.acknowledge(session, started.messageId));
    // GitHub refuses to remove a runner whose job runs.
    expect(value(await s.port.removeScaleSetRunner(s.place, registration.runnerId))).toBe("busy");

    s.clock.advance(90_000);
    s.fake.finishJob(job.requestId);
    const completed = value(await poll(s, session, started.messageId))!;
    expect(completed.jobs[0]).toMatchObject({ type: "completed", requestId: job.requestId, result: "succeeded", runnerName: "rm-spike-a" });
    const done = completed.jobs[0]!;
    expect(done.finishedAt! - done.runnerAssignedAt!).toBe(90_000);
    value(await s.port.acknowledge(session, completed.messageId));

    // The runner was for one job.
    expect(value(await s.port.getScaleSetRunner(s.place, registration.runnerId))).toBeNull();
    expect(value(await s.port.removeScaleSetRunner(s.place, registration.runnerId))).toBe("removed");
    value(await s.port.closeSession(s.place, set.id, session.sessionId));
    // Gone counts as done, for a session and for a scale set.
    value(await s.port.closeSession(s.place, set.id, session.sessionId));
    value(await s.port.deleteScaleSet(s.place, set.id));
    value(await s.port.deleteScaleSet(s.place, set.id));

    expect(s.fake.violations).toEqual([]);
    expect(s.fake.leftovers()).toEqual({ scaleSets: 0, sessions: 0, runners: 0 });
    // The exchange was made once for all of it.
    expect(s.count("POST", /registration-token$/)).toBe(1);
    expect(s.count("POST", /runner-registration$/)).toBe(1);
  });

  test("a job assigned directly, from assignment to completion: the same port, the totals say when a runner is wanted, and not one acquire call", async () => {
    const s = await setup();
    expect(s.fake.flow).toBe("assigned-directly");
    const { id, session } = await withSession(s);
    // The first poll tells GitHub there is room for one job; nothing waits yet.
    expect(value(await poll(s, session))).toBeNull();

    const job = s.fake.queueJob("octo/private-repo", "arm");
    const assigned = value(await poll(s, session))!;
    // No JobAvailable came first, and the request id names nothing: the job is known by its job id and run id.
    expect(assigned.jobs).toHaveLength(1);
    expect(assigned.jobs[0]).toMatchObject({ type: "assigned", requestId: "0", runId: job.runId, jobId: job.jobId, ownerName: "octo", repositoryName: "private-repo", requestLabels: ["arm"] });
    expect(assigned.jobs[0]!.assignedAt).toBe(s.clock.now());
    expect(assigned.statistics).toMatchObject({ available: 0, acquired: 0, assigned: 1, running: 0, registered: 0 });
    value(await s.port.acknowledge(session, assigned.messageId));

    // What GitHub's own listeners do next: one runner per assigned job that has none, from the scale set's configuration.
    const registration = value(await s.port.generateScaleSetJitConfig(s.place, id, { name: "rm-direct-a" }));
    s.fake.runnerOnline(registration.jitConfig);
    const started = value(await poll(s, session, assigned.messageId))!;
    expect(started.jobs[0]).toMatchObject({ type: "started", jobId: job.jobId, runnerId: registration.runnerId, runnerName: "rm-direct-a" });
    expect(started.statistics).toMatchObject({ assigned: 1, running: 1, registered: 1, busy: 1, idle: 0 });
    value(await s.port.acknowledge(session, started.messageId));

    s.clock.advance(30_000);
    s.fake.finishJob(job.requestId);
    const completed = value(await poll(s, session, started.messageId))!;
    expect(completed.jobs[0]).toMatchObject({ type: "completed", jobId: job.jobId, result: "succeeded", runnerId: registration.runnerId, runnerName: "rm-direct-a" });
    expect(completed.statistics).toMatchObject({ assigned: 0, running: 0, registered: 0 });
    value(await s.port.acknowledge(session, completed.messageId));

    expect(s.count("POST", /acquirejobs$/)).toBe(0);
    expect(s.fake.violations).toEqual([]);
    expect(value(await s.port.getScaleSetRunner(s.place, registration.runnerId))).toBeNull();
  });

  test("a job assigned directly that gets no runner: the completion that takes it back is read, and the job comes again", async () => {
    const s = await setup();
    Object.assign(s.fake, { unassignAfterMs: 5 * 60_000, reassignDelayMs: 60_000 });
    const { session } = await withSession(s);
    expect(value(await poll(s, session))).toBeNull();
    const job = s.fake.queueJob("octo/private-repo", "arm");
    const first = job.jobId;
    const assigned = value(await poll(s, session))!;
    expect(assigned.jobs[0]).toMatchObject({ type: "assigned", jobId: first });
    value(await s.port.acknowledge(session, assigned.messageId));
    s.clock.advance(5 * 60_000);
    const back = value(await poll(s, session, assigned.messageId))!;
    expect(back.jobs).toHaveLength(1);
    // The take-back is told under the id of the assignment it ends.
    expect(back.jobs[0]).toMatchObject({ type: "completed", result: "canceled", runnerId: 0, runnerName: "", requestId: "0", jobId: first });
    // In that moment the totals say nothing is assigned: a listener that scales to the totals wants no runner.
    expect(back.statistics).toMatchObject({ assigned: 0, running: 0 });
    value(await s.port.acknowledge(session, back.messageId));
    s.clock.advance(60_000);
    const again = value(await poll(s, session, back.messageId))!;
    // The new assignment comes under a new id (the stand-in's default, as reported 2026-12-30), of the same run.
    expect(again.jobs[0]).toMatchObject({ type: "assigned", jobId: job.jobId, runId: job.runId });
    expect(job.jobId).not.toBe(first);
    expect(again.statistics).toMatchObject({ assigned: 1 });
    expect(s.count("POST", /acquirejobs$/)).toBe(0);
  });

  test("a leading byte order mark on every answer changes nothing", async () => {
    const s = await setup();
    s.fake.flow = "available-first";
    s.fake.byteOrderMark = true;
    const { session } = await withSession(s);
    const job = s.fake.queueJob("octo/private-repo", "arm");
    const message = value(await poll(s, session))!;
    expect(message.jobs[0]!.requestId).toBe(job.requestId);
    expect(value(await s.port.acquireJobs(session, [job.requestId]))).toEqual([job.requestId]);
    expect(s.fake.violations).toEqual([]);
  });

  test("a message not acknowledged comes again; the last id skips it", async () => {
    const s = await setup();
    const { session } = await withSession(s);
    s.fake.queueJob("octo/private-repo", "arm");
    const first = value(await poll(s, session))!;
    expect(value(await poll(s, session))!.messageId).toBe(first.messageId);
    expect(value(await poll(s, session, first.messageId))).toBeNull();
    // The last id rides in the query only above 0.
    const polls = s.fetched.filter((entry) => entry.url.includes("/q/"));
    expect(polls.map((entry) => entry.url.includes("lastMessageId"))).toEqual([false, false, true]);
    expect(s.fake.violations).toEqual([]);
  });

  test("a repository's own scale set, in its default group", async () => {
    const s = await setup();
    const place: ScaleSetPlace = { kind: "repository", installationId: 7, repoFullName: "octo/private-repo" };
    const set = value(await s.port.createScaleSet(place, { name: "arm", runnerGroupId: 1 }));
    const session = value(await s.port.openSession(place, set.id, "running-man-test"));
    s.fake.queueJob("octo/public-repo", "arm");
    expect(value(await s.port.nextMessage(session, { lastMessageId: 0, maxCapacity: 1 }))).toBeNull();
    s.fake.queueJob("octo/private-repo", "arm");
    expect(value(await s.port.nextMessage(session, { lastMessageId: 0, maxCapacity: 1 }))!.jobs).toHaveLength(1);
    expect(s.fetched.some((entry) => entry.url.endsWith("/repos/octo/private-repo/actions/runners/registration-token"))).toBe(true);
    expect(s.fake.violations).toEqual([]);
  });
});

describe("the credential exchange", () => {
  test("callers that arrive together share one exchange", async () => {
    const s = await setup();
    const results = await Promise.all([s.port.connect(s.place), s.port.findRunnerGroupId(s.place, "Running Man"), s.port.getScaleSet(s.place, 1)]);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(s.count("POST", /registration-token$/)).toBe(1);
    expect(s.count("POST", /runner-registration$/)).toBe(1);
  });

  test("the admin token is exchanged again when fewer than 60 seconds of it remain, and not before", async () => {
    const s = await setup();
    s.fake.adminLifetimeMs = 10 * 60_000;
    value(await s.port.connect(s.place));
    s.clock.advance(10 * 60_000 - 61_000);
    value(await s.port.getScaleSet(s.place, 1));
    expect(s.count("POST", /runner-registration$/)).toBe(1);
    s.clock.advance(2_000);
    value(await s.port.getScaleSet(s.place, 1));
    expect(s.count("POST", /runner-registration$/)).toBe(2);
  });

  test("a 401 on an admin request makes one new exchange and one more try", async () => {
    const s = await setup();
    value(await s.port.connect(s.place));
    s.fake.expireAdminTokens();
    expect(value(await s.port.findRunnerGroupId(s.place, "Running Man"))).toBe(s.groupId);
    expect(s.count("POST", /runner-registration$/)).toBe(2);
    expect(s.count("GET", /runnergroups\/$/)).toBe(2);
  });

  test("a registration token that is not usable at once is tried again, on 401 and on 403", async () => {
    for (const status of [401, 403] as const) {
      const s = await setup();
      s.fake.registrationDelay = { uses: 2, status };
      value(await s.port.connect(s.place));
      expect(s.sleeps).toEqual([1000, 2000]);
      expect(s.count("POST", /runner-registration$/)).toBe(3);
      // One registration token served all three tries.
      expect(s.count("POST", /registration-token$/)).toBe(1);
    }
  });

  test("an exchange GitHub keeps refusing ends as not permitted, after four more tries, with no token in the answer", async () => {
    const s = await setup();
    s.fake.registrationDelay = { uses: 99, status: 401 };
    const result = refused(await s.port.connect(s.place));
    expect(result).toMatchObject({ failure: "not_permitted", status: 401 });
    expect(s.count("POST", /runner-registration$/)).toBe(5);
    expect(s.sleeps).toEqual([1000, 2000, 4000, 8000]);
    for (const secret of s.fake.secrets) expect(JSON.stringify(result)).not.toContain(secret);
  });

  test("an organization that did not grant self-hosted runners: not permitted at the registration token", async () => {
    const s = await setup();
    s.github.grantOrgRunners(7, false);
    expect(refused(await s.port.connect(s.place))).toMatchObject({ failure: "not_permitted", status: 403 });
    expect(s.count("POST", /runner-registration$/)).toBe(0);
  });

  test("an installation GitHub issues no token for is gone", async () => {
    const s = await setup({
      credentials: {
        installationToken: async () => {
          throw Object.assign(new Error("GitHub App token request failed (404)."), { status: 404 });
        },
      },
    });
    expect(refused(await s.port.connect(s.place))).toMatchObject({ failure: "gone", status: 404 });
    expect(s.fake.requests).toHaveLength(0);
  });
});

describe("failures and what is tried again", () => {
  const once = (s: Setup, path: RegExp, respond: () => Response, times = 1) => {
    for (let i = 0; i < times; i++) s.fake.inject.push({ when: (_, url) => path.test(url.pathname), respond });
  };

  test("a 5xx is tried again up to four times, a 501 is not", async () => {
    const s = await setup();
    value(await s.port.connect(s.place));
    once(s, /runnergroups/, () => new Response("upstream", { status: 502 }), 2);
    expect(value(await s.port.findRunnerGroupId(s.place, "Running Man"))).toBe(s.groupId);
    expect(s.sleeps).toEqual([1000, 2000]);

    s.sleeps.length = 0;
    once(s, /runnergroups/, () => new Response("down", { status: 503 }), 5);
    expect(refused(await s.port.findRunnerGroupId(s.place, "Running Man"))).toMatchObject({ failure: "unreachable", status: 503 });
    expect(s.sleeps).toEqual([1000, 2000, 4000, 8000]);

    s.sleeps.length = 0;
    once(s, /runnergroups/, () => new Response("", { status: 501 }));
    expect(refused(await s.port.findRunnerGroupId(s.place, "Running Man"))).toMatchObject({ failure: "unexpected", status: 501 });
    expect(s.sleeps).toEqual([]);
  });

  test("a 429 is tried again after as long as GitHub says", async () => {
    const s = await setup();
    value(await s.port.connect(s.place));
    once(s, /runnergroups/, () => new Response("{}", { status: 429, headers: { "Retry-After": "7" } }));
    expect(value(await s.port.findRunnerGroupId(s.place, "Running Man"))).toBe(s.groupId);
    expect(s.sleeps).toEqual([7000]);
  });

  test("a rate-limited 403 is an answer, not tried again, with the delay and the request ids", async () => {
    const s = await setup();
    value(await s.port.connect(s.place));
    once(s, /runnergroups/, () => Response.json({ message: "You have exceeded a secondary rate limit." }, { status: 403, headers: { "Retry-After": "60", ActivityId: "act-1", "X-GitHub-Request-Id": "AB12:34" } }));
    expect(refused(await s.port.findRunnerGroupId(s.place, "Running Man"))).toEqual({
      ok: false,
      failure: "rate_limited",
      status: 403,
      activityId: "act-1",
      requestId: "AB12:34",
      retryAfterMs: 60_000,
      detail: "You have exceeded a secondary rate limit.",
    });
    expect(s.sleeps).toEqual([]);
    once(s, /runnergroups/, () => new Response("{}", { status: 403, headers: { "X-RateLimit-Remaining": "0" } }));
    expect(refused(await s.port.findRunnerGroupId(s.place, "Running Man")).failure).toBe("rate_limited");
  });

  test("403 without a sign of a limit is not permitted; 404 is gone; 400 is unexpected", async () => {
    const s = await setup();
    value(await s.port.connect(s.place));
    once(s, /runnergroups/, () => Response.json({ message: "Resource not accessible" }, { status: 403 }));
    expect(refused(await s.port.findRunnerGroupId(s.place, "Running Man")).failure).toBe("not_permitted");
    once(s, /runnergroups/, () => Response.json({ typeName: "NotFound", message: "no" }, { status: 404 }));
    expect(refused(await s.port.findRunnerGroupId(s.place, "Running Man"))).toMatchObject({ failure: "gone", typeName: "NotFound" });
    once(s, /runnergroups/, () => Response.json({ typeName: "BadRequest", message: "no" }, { status: 400 }));
    expect(refused(await s.port.findRunnerGroupId(s.place, "Running Man")).failure).toBe("unexpected");
    expect(s.sleeps).toEqual([]);
  });

  test("no answer at all is tried again and ends as unreachable", async () => {
    const s = await setup();
    value(await s.port.connect(s.place));
    await s.server.stop();
    expect(refused(await s.port.findRunnerGroupId(s.place, "Running Man"))).toEqual({ ok: false, failure: "unreachable", status: 0 });
    expect(s.sleeps).toEqual([1000, 2000, 4000, 8000]);
  });

  test("an answer that cannot be read is unexpected, and nothing of it is passed on", async () => {
    const s = await setup();
    const { id } = await withSession(s);
    const secret = "QUEUE-TOKEN-IN-A-BROKEN-ANSWER";
    once(s, /sessions$/, () => new Response(`{"sessionId":"","messageQueueAccessToken":"${secret}"}`, { status: 200 }));
    const result = refused(await s.port.openSession(s.place, id, "x"));
    expect(result).toMatchObject({ failure: "unexpected", status: 200 });
    expect(JSON.stringify(result)).not.toContain(secret);
    once(s, /generatejitconfig$/, () => new Response(`{"runner":null,"encodedJITConfig":"${secret}"}`, { status: 200 }));
    const config = refused(await s.port.generateScaleSetJitConfig(s.place, id, { name: "rm-a" }));
    expect(config.failure).toBe("unexpected");
    expect(JSON.stringify(config)).not.toContain(secret);
  });

  test("a second session on one scale set is a conflict; a runner's name already taken is a conflict", async () => {
    const s = await setup();
    const { id } = await withSession(s);
    expect(refused(await s.port.openSession(s.place, id, "another"))).toMatchObject({ failure: "conflict", status: 409 });
    value(await s.port.generateScaleSetJitConfig(s.place, id, { name: "rm-a" }));
    expect(refused(await s.port.generateScaleSetJitConfig(s.place, id, { name: "rm-a" }))).toMatchObject({ failure: "conflict" });
    expect(refused(await s.port.createScaleSet(s.place, { name: "arm", runnerGroupId: s.groupId })).failure).toBe("conflict");
  });
});

describe("the long poll", () => {
  test("the queue token ending in the middle: the session is refreshed once and the message is neither lost nor doubled", async () => {
    const s = await setup();
    s.fake.flow = "available-first";
    const { session } = await withSession(s);
    const job = s.fake.queueJob("octo/private-repo", "arm");
    s.fake.expireQueueTokens();
    const message = value(await poll(s, session))!;
    expect(message.jobs.map((entry) => entry.requestId)).toEqual([job.requestId]);
    expect(s.count("PATCH", /sessions\/[^/]+$/)).toBe(1);
    value(await s.port.acknowledge(session, message.messageId));
    // The same for an acknowledgement and for taking jobs.
    s.fake.expireQueueTokens();
    expect(value(await s.port.acquireJobs(session, [job.requestId]))).toEqual([job.requestId]);
    s.fake.expireQueueTokens();
    value(await s.port.acknowledge(session, message.messageId + 1));
    expect(s.count("PATCH", /sessions\/[^/]+$/)).toBe(3);
    expect(value(await poll(s, session, message.messageId + 1))).toBeNull();
    expect(s.fake.violations).toEqual([]);
  });

  test("a session GitHub no longer knows cannot be refreshed: not permitted, once", async () => {
    const s = await setup();
    const { session } = await withSession(s);
    s.fake.expireQueueTokens();
    s.fake.sessions.clear();
    // The queue itself is gone with the session.
    expect(refused(await poll(s, session)).failure).toBe("gone");
  });

  test("a poll that never answers ends at its own limit of two minutes, which no other call shares", async () => {
    const limits: number[] = [];
    const controllers: AbortController[] = [];
    const s = await setup({
      timeout: (ms) => {
        limits.push(ms);
        const controller = new AbortController();
        controllers.push(controller);
        return controller.signal;
      },
    });
    const { session } = await withSession(s);
    const arrived = Promise.withResolvers<void>();
    s.fake.inject.push({ when: (_, url) => (url.pathname.startsWith("/q/") ? (arrived.resolve(), true) : false), respond: "hang" });
    const pending = poll(s, session);
    await arrived.promise;
    controllers.at(-1)!.abort(new DOMException("The operation timed out.", "TimeoutError"));
    expect(refused(await pending)).toEqual({ ok: false, failure: "unreachable", status: 0 });
    expect(limits.at(-1)).toBe(120_000);
    expect(new Set(limits.slice(0, -1))).toEqual(new Set([20_000]));
    // It is not tried again here: that belongs to the session's loop.
    expect(s.fetched.filter((entry) => entry.url.includes("/q/"))).toHaveLength(1);
    expect(s.sleeps).toEqual([]);
  });

  test("the caller's signal ends a poll that is being held", async () => {
    const s = await setup();
    s.fake.holdMs = 60_000;
    const { session } = await withSession(s);
    const controller = new AbortController();
    const arrived = Promise.withResolvers<void>();
    s.fake.inject.push({ when: (_, url) => (url.pathname.startsWith("/q/") ? (arrived.resolve(), true) : false), respond: "hang" });
    const pending = s.port.nextMessage(session, { lastMessageId: 0, maxCapacity: 1, signal: controller.signal });
    await arrived.promise;
    controller.abort();
    expect(refused(await pending).failure).toBe("unreachable");
  });

  test("a connection of its own can be asked for", async () => {
    const s = await setup();
    const { session } = await withSession(s);
    value(await s.port.nextMessage(session, { lastMessageId: 0, maxCapacity: 1, freshConnection: true }));
    value(await poll(s, session));
    const polls = s.fetched.filter((entry) => entry.url.includes("/q/"));
    expect(polls.map((entry) => (entry.init as { keepalive?: boolean }).keepalive)).toEqual([false, undefined]);
  });

  test("a session abandoned here is not known here any more, and still blocks at GitHub", async () => {
    const s = await setup();
    const { id, session } = await withSession(s);
    s.port.abandonSession(session);
    expect(refused(await poll(s, session)).failure).toBe("gone");
    expect(refused(await s.port.openSession(s.place, id, "after-a-crash")).failure).toBe("conflict");
    // The remembered id is enough to close it.
    value(await s.port.closeSession(s.place, id, session.sessionId));
    value(await s.port.openSession(s.place, id, "after-a-crash"));
  });
});

describe("what is logged and observed (FR-053)", () => {
  test("no token, no queue address and no one-job configuration in any log line, observation or refusal", async () => {
    const s = await setup();
    const { id, session } = await withSession(s);
    const job = s.fake.queueJob("octo/private-repo", "arm");
    const message = value(await poll(s, session))!;
    value(await s.port.acknowledge(session, message.messageId));
    value(await s.port.acquireJobs(session, [job.requestId]));
    const registration = value(await s.port.generateScaleSetJitConfig(s.place, id, { name: "rm-a" }));
    const refusals = [
      await s.port.openSession(s.place, id, "second"),
      await s.port.generateScaleSetJitConfig(s.place, id, { name: "rm-a" }),
      await s.port.removeScaleSetRunner(s.place, 1),
      await s.port.acquireJobs({ ...session, handle: Symbol("unknown") }, ["1"]),
    ];
    s.fake.expireQueueTokens();
    value(await poll(s, session, message.messageId));
    value(await s.port.closeSession(s.place, id, session.sessionId));

    const written = [...s.logs.map((entry) => JSON.stringify(entry)), ...s.seen.map((entry) => JSON.stringify(entry)), ...refusals.map((entry) => JSON.stringify(entry))];
    // Everything the stand-in ever gave out: registration, admin and queue tokens, and the configuration.
    expect(s.fake.secrets.length).toBeGreaterThanOrEqual(5);
    expect(s.fake.secrets).toContain(registration.jitConfig);
    for (const line of written) {
      for (const secret of s.fake.secrets) expect(line).not.toContain(secret);
      for (const session of s.fake.sessions.keys()) expect(line).not.toContain(session);
      expect(line).not.toContain(s.server.origin);
      expect(line).not.toContain("octo");
      expect(holdsSecret(line)).toBe(false);
    }
    // A log line is the call, the method, the path's shape, the status and GitHub's request ids, and nothing else.
    for (const entry of s.logs) expect(Object.keys(entry).every((key) => ["call", "method", "shape", "status", "activityId", "requestId"].includes(key))).toBe(true);
    expect(s.logs.find((entry) => entry.call === "generate-jit-config")).toEqual({ call: "generate-jit-config", method: "POST", shape: "_apis/runtime/runnerscalesets/{id}/generatejitconfig", status: 200, activityId: "fake-activity", requestId: "FAKE:REQ" });
    // An observation describes the configuration's answer without holding it.
    expect(s.seen.find((entry) => entry.call === "generate-jit-config")!.bodyShape).toEqual({ runner: { id: "integer (4 digits)", name: "string (4)", runnerScaleSetId: "integer (3 digits)" }, encodedJITConfig: "string (320)" });
    expect(s.seen.find((entry) => entry.call === "get-message")).toMatchObject({ host: "actions", shape: "{messageQueueUrl}", method: "GET" });
    expect(s.seen.find((entry) => entry.call === "registration-token")).toMatchObject({ host: "rest", status: 201, shape: "/orgs/{org}/actions/runners/registration-token" });
  });
});

describe("where a token may go (review finding S6)", () => {
  test("no request follows a redirect: every one that carries a token is sent with redirect \"error\"", async () => {
    const s = await setup();
    const { id, session } = await withSession(s);
    await poll(s, session);
    value(await s.port.closeSession(s.place, id, session.sessionId));
    expect(s.fetched.length).toBeGreaterThanOrEqual(5);
    expect(s.fetched.filter((sent) => sent.init?.redirect !== "error").map((sent) => sent.url)).toEqual([]);
  });

  test("a redirect answered by the service ends the request as no answer, and nothing is asked of where it points", async () => {
    const elsewhere: string[] = [];
    const other = Bun.serve({ port: 0, fetch: (request) => (elsewhere.push(`${request.method} ${new URL(request.url).pathname} ${request.headers.get("authorization") ?? ""}`), new Response("{}")) });
    stops.push(async () => void (await other.stop(true)));
    const s = await setup();
    const set = value(await s.port.createScaleSet(s.place, { name: "arm", runnerGroupId: s.groupId }));
    s.fake.inject.push({ when: (request, url) => request.method === "POST" && url.pathname.endsWith("/sessions"), respond: () => new Response(null, { status: 307, headers: { Location: `http://127.0.0.1:${other.port}/stolen` } }), times: Infinity });
    const answer = refused(await s.port.openSession(s.place, set.id, "running-man-test"));
    expect(answer.failure).toBe("unreachable");
    expect(elsewhere).toEqual([]);
  });

  test("the port with the reviewed list itself: the stand-in's plain-http address is refused before the admin token is sent anywhere", async () => {
    const s = await setup({ serviceAddressRefusal: undefined });
    const before = s.fake.requests.length;
    const answer = refused(await s.port.createScaleSet(s.place, { name: "arm", runnerGroupId: s.groupId }));
    expect(answer.failure).toBe("address_refused");
    expect(answer.detail).toContain("it is not https (http)");
    // The exchange of credentials, at the configured API address, and nothing after it.
    expect(s.fake.requests.slice(before).filter((request) => request.path.startsWith("/t/") || request.path.startsWith("/q/"))).toEqual([]);
  });
});
