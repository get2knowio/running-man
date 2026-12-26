/**
 * The cloud switch against the fake GitHub and a manual clock. Simulated only:
 * nothing here is evidence of what GitHub, a hosted runner or a provider does.
 */
import { afterAll, describe, expect, test } from "bun:test";
import type { GitHubPort } from "../../src/github/client";
import type { FakeGitHub } from "../../src/github/fake";
import { getCloudSettings } from "../../src/db/cloud";
import { addDestination, choose, cloud, cloudHarness, cloudReady, eventTypes, HOSTED, OWN_LABELS, PROVIDER, refresh, run, takeElsewhere, VARIABLE } from "../cloud-support";
import { bringUp, createHarness, enable, pairHost, pollMac, ready, report, selectRepo, setCapacity, view, type Harness } from "../support";

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Everything this feature may ask of GitHub (contracts/github-port.md), beside what 002–004 already asked. */
const ALLOWED: ReadonlySet<keyof GitHubPort> = new Set([
  // 002–004, unchanged.
  "listPrivateRepos", "getRepo", "checkRunnerAccess", "generateJitConfig", "getRunner", "deleteRunner", "findRunnerId", "findJobForRunner",
  "listRunners", "retireIdleRunner", "findJobsForRunners",
  // 006.
  "variableAccess", "getVariable", "setVariable", "deleteVariable", "listRuns", "listRunJobs", "organizationBillingUsage", "listInstallations", "getApp",
]);
const VARIABLE_METHODS: Array<keyof GitHubPort> = ["getVariable", "setVariable", "deleteVariable"];

/** Every fake GitHub this file used, checked once at the end. */
const used: FakeGitHub[] = [];
const track = <T extends { github: FakeGitHub } | { h: { github: FakeGitHub } }>(context: T): T => {
  used.push("h" in context ? context.h.github : context.github);
  return context;
};

afterAll(() => {
  // (f) Across the whole file: no request outside the allowed list, and no write but to the variable and to our own runners.
  for (const github of used) {
    for (const entry of github.log) expect(ALLOWED.has(entry.method)).toBe(true);
    expect(github.writes().every((entry) => ["setVariable", "deleteVariable", "generateJitConfig", "deleteRunner", "retireIdleRunner"].includes(entry.method))).toBe(true);
  }
});

/** A pool of one runner that takes a job and finishes, drained and resumed: the life of 002–004. */
async function poolLife(h: Harness, token: string) {
  await enable(h, token);
  const [runner] = await bringUp(h, token);
  h.github.takeJob(runner!.name);
  await h.reconciler.tick();
  expect((await view(h)).runners[0]).toMatchObject({ display: "busy" });
  h.github.completeJob(runner!.name);
  await report(h, token, runner!.id, { type: "container_exited", exitCode: 0 });
  await report(h, token, runner!.id, { type: "cleanup", containerRemoved: true });
  await h.reconciler.tick();
  const [replacement] = await bringUp(h, token);
  expect(replacement!.id).not.toBe(runner!.id);

  await setCapacity(h, { enabled: false });
  await h.reconciler.tick();
  expect((await view(h)).capacity!.status).toBe("draining");
  await report(h, token, replacement!.id, { type: "container_exited", exitCode: 137 });
  await report(h, token, replacement!.id, { type: "cleanup", containerRemoved: true });
  h.clock.advance(1000);
  await pollMac(h, token, 1);
  await h.reconciler.tick();
  expect((await view(h)).capacity!.status).toBe("drained");

  await setCapacity(h, { enabled: true });
  await h.reconciler.tick();
  const [resumed] = await bringUp(h, token);
  expect((await view(h)).capacity).toMatchObject({ enabled: true, actual: { idle: 1 } });
  const evidence = await h.operator("GET", `/api/runners/${runner!.id}/evidence`);
  expect(evidence.status).toBe(200);
  return { first: runner!, resumed: resumed! };
}

describe("the permission is absent (US4)", () => {
  test("the pool works exactly as before, and nothing is asked about variables in ten minutes", async () => {
    const { h, token } = track(await ready());
    await poolLife(h, token);
    await run(h, 10 * MIN);
    expect(h.github.count(...VARIABLE_METHODS)).toBe(0);
    expect(h.github.writes().every((entry) => ["generateJitConfig", "deleteRunner", "retireIdleRunner"].includes(entry.method))).toBe(true);
    const snapshot = await view(h);
    expect(snapshot.cloud).toMatchObject({ access: "none", state: { kind: "unknown", reason: "permission" }, pending: null, switchBack: null });
    expect(snapshot.github).toMatchObject({ accessOk: true, missing: [] });
    // Nothing recorded, nothing stored about a variable nobody may read.
    expect(eventTypes(h)).toEqual([]);
    expect(getCloudSettings(h.db)).toMatchObject({ goodAt: null, readingAt: null });
  });

  test("with read access only, the variable is read and never written", async () => {
    const { h, token } = track(await ready());
    h.github.grantVariables("read");
    h.github.changeOutside(VARIABLE, JSON.stringify(PROVIDER.labels));
    await poolLife(h, token);
    await run(h, 10 * MIN);
    expect(h.github.count("getVariable")).toBeGreaterThanOrEqual(10);
    expect(h.github.count("setVariable", "deleteVariable")).toBe(0);
    const state = (await cloud(h)).state;
    expect(state).toMatchObject({ kind: "unrecognised", stale: false });
    // Every route that would write is refused, and writes nothing.
    const id = await addDestination(h, PROVIDER);
    expect((await choose(h, "own")).status).toBe(409);
    expect((await choose(h, id)).status).toBe(409);
    expect(h.github.count("setVariable", "deleteVariable")).toBe(0);
    expect(h.github.variable()).toBe(JSON.stringify(PROVIDER.labels));
  });

  test("granting it later makes the switch available without a restart, within two minutes", async () => {
    const h = track(createHarness());
    await selectRepo(h);
    await run(h, 5 * MIN);
    expect((await cloud(h)).access).toBe("none");
    h.github.grantVariables("write");
    await run(h, 2 * MIN);
    const view = await cloud(h);
    expect(view).toMatchObject({ access: "write", state: { kind: "own", stale: false } });
    const id = await addDestination(h, PROVIDER);
    expect((await choose(h, id)).status).toBe(200);
  });

  test("a refresh picks a new grant up at once", async () => {
    const h = track(createHarness());
    await selectRepo(h);
    await h.reconciler.tick();
    h.github.grantVariables("write");
    expect((await refresh(h)).access).toBe("write");
  });
});

describe("the switch (US1)", () => {
  test("(a) a fresh start writes nothing, and reads only", async () => {
    const h = track(await cloudHarness());
    await run(h, HOUR);
    expect(h.github.writes()).toEqual([]);
    expect(h.github.variable()).toBeNull();
    expect((await cloud(h)).state).toMatchObject({ kind: "own", sinceFrom: "observed", stale: false });
  });

  test("(b) choosing a destination is GET, write, GET, and the view shows it only after the second GET", async () => {
    const h = track(await cloudHarness());
    const id = await addDestination(h, HOSTED);
    const seen: string[] = [];
    const get = h.github.getVariable.bind(h.github);
    const set = h.github.setVariable.bind(h.github);
    // What the view says at each step of the exchange with GitHub.
    const stateNow = async () => (await cloud(h)).state.kind;
    h.github.getVariable = async (repo, name) => {
      seen.push(`before GET: ${await stateNow()}`);
      return get(repo, name);
    };
    h.github.setVariable = async (repo, name, value) => {
      const result = await set(repo, name, value);
      // GitHub has accepted the write. The state is still what was last read.
      seen.push(`after write: ${await stateNow()}`);
      return result;
    };
    const res = await choose(h, id);
    expect(res.status).toBe(200);
    expect(seen).toEqual(["before GET: own", "after write: own", "before GET: own"]);
    expect(((await res.json()) as { state: { kind: string } }).state.kind).toBe("destination");
    expect(h.github.variable()).toBe('["ubuntu-24.04-arm"]');
  });

  test("(c) a failed write, or a read-back that shows something else, leaves the view on the last reading", async () => {
    const h = track(await cloudHarness());
    const id = await addDestination(h, HOSTED);
    h.github.notPermitted.add("setVariable");
    expect((await choose(h, id)).status).toBe(502);
    let view = await cloud(h);
    expect(view.state.kind).toBe("own");
    expect(view.pending).toBeNull();
    expect(view.events.slice(0, 2).map((event) => event.type)).toEqual(["switch_unconfirmed", "switch_requested"]);
    h.github.notPermitted.delete("setVariable");

    // The write is accepted but the read-back cannot be made: requested, not confirmed.
    let reads = 0;
    const get = h.github.getVariable.bind(h.github);
    h.github.getVariable = async (repo, name) => (++reads === 2 ? { ok: false, failure: "unreachable" } : get(repo, name));
    expect((await choose(h, id)).status).toBe(200);
    view = await cloud(h);
    expect(view.state.kind).toBe("own");
    expect(view.pending).toMatchObject({ target: id });
    expect(view.events[0]!.type).toBe("switch_unconfirmed");
  });

  test("(d) own runners is a DELETE and the variable is absent afterwards", async () => {
    const h = track(await cloudHarness());
    const id = await addDestination(h, HOSTED);
    await choose(h, id);
    await choose(h, "own");
    expect(h.github.variable()).toBeNull();
    expect(h.github.writes().map((entry) => entry.method)).toEqual(["setVariable", "deleteVariable"]);
    expect((await cloud(h)).state).toMatchObject({ kind: "own", current: { explicit: false } });
  });

  test("(e) an unrecognised value is byte for byte unchanged after 200 ticks and a server restart", async () => {
    const h = track(await cloudHarness());
    await addDestination(h, HOSTED);
    const value = '  ["some-label" ,"Other"]\n';
    h.github.changeOutside(VARIABLE, value);
    await run(h, 200 * 5_000);
    const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
    await run(restarted, 200 * 5_000);
    expect(h.github.variable()).toBe(value);
    expect(h.github.writes()).toEqual([]);
    expect((await cloud(restarted)).state).toMatchObject({ kind: "unrecognised", current: { usable: true, value } });
  });

  test("an upgrade writes nothing: a variable somebody set before is read, shown and left", async () => {
    const h = track(createHarness());
    await selectRepo(h);
    // The Mac that was paired before the upgrade: its runners carry every label the variable names.
    await pairHost(h);
    h.github.grantVariables("write");
    h.github.changeOutside(VARIABLE, JSON.stringify(OWN_LABELS));
    await run(h, HOUR);
    expect(h.github.writes()).toEqual([]);
    expect((await cloud(h)).state).toMatchObject({ kind: "own", current: { explicit: true, labels: OWN_LABELS } });
  });

  test("no setting change, restart or tick ever writes", async () => {
    const h = track(await cloudHarness());
    const id = await addDestination(h, PROVIDER);
    await h.operator("PUT", `/api/cloud/destinations/${id}`, { name: "Renamed", rateMicrosPerMinute: 1 });
    await h.operator("PUT", "/api/cloud/budget", { totalMicros: 1, action: "switch_back" });
    await h.operator("PUT", "/api/settings", { deploymentLabel: "another-mac" });
    await h.operator("PUT", "/api/cloud/variable-name", { name: "OTHER_NAME" });
    await h.operator("DELETE", `/api/cloud/destinations/${id}`);
    const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
    await run(restarted, HOUR);
    expect(h.github.writes()).toEqual([]);
  });
});

describe("the request budget over a day (SC-017)", () => {
  test("this feature never asks more than 600 times in any rolling hour, and the pool's own requests are as in 0.4.0", async () => {
    // The same day twice: once as 0.4.0 would see it (no permission), once with the switch in use and jobs queued all day.
    const day = async (withCloud: boolean) => {
      const { h, token } = track(await ready());
      if (withCloud) {
        h.github.grantVariables("write");
        await refresh(h);
      }
      await enable(h, token);
      const [runner] = await bringUp(h, token);
      const id = withCloud ? await addDestination(h, HOSTED) : null;
      if (id) await choose(h, id);
      const start = h.github.log.length;
      for (let minute = 0; minute < 24 * 60; minute++) {
        if (withCloud && minute % 3 === 0) {
          // More runs than can be looked at: a new one every three minutes, each waiting a quarter of an hour.
          const job = h.github.queueJob(minute % 2 ? HOSTED.labels : ["label-nobody-serves"]);
          setTimeoutOnClock.push({ at: h.clock.now() + 15 * MIN, run: () => (takeElsewhere(h, job), h.github.complete(job)) });
        }
        // Two ticks a minute: the feature's own steps are a minute apart, and the host stays in contact.
        for (let step = 0; step < 2; step++) {
          h.clock.advance(30_000);
          for (const due of setTimeoutOnClock.filter((entry) => entry.at <= h.clock.now())) {
            due.run();
            setTimeoutOnClock.splice(setTimeoutOnClock.indexOf(due), 1);
          }
          await pollMac(h, token, 1, [runner!.id]);
          await h.reconciler.tick();
        }
      }
      return h.github.log.slice(start);
    };
    const setTimeoutOnClock: Array<{ at: number; run: () => void }> = [];
    const CLOUD: Array<keyof GitHubPort> = ["getVariable", "setVariable", "deleteVariable", "listRuns", "listRunJobs", "organizationBillingUsage"];
    const POOL: Array<keyof GitHubPort> = ["getRepo", "checkRunnerAccess", "generateJitConfig", "getRunner", "deleteRunner", "findRunnerId", "findJobForRunner", "listRunners", "retireIdleRunner", "findJobsForRunners"];

    const before = await day(false);
    const after = await day(true);
    const times = after.filter((entry) => CLOUD.includes(entry.method)).map((entry) => entry.at);
    expect(times.length).toBeGreaterThan(600);
    let from = 0;
    let most = 0;
    for (let to = 0; to < times.length; to++) {
      while (times[to]! - times[from]! >= HOUR) from++;
      most = Math.max(most, to - from + 1);
    }
    expect(most).toBeLessThanOrEqual(600);
    // The variable was still read every minute of the day, whatever else wanted asking.
    expect(after.filter((entry) => entry.method === "getVariable").length).toBeGreaterThanOrEqual(24 * 60 - 1);

    const count = (log: typeof before, methods: Array<keyof GitHubPort>) => Object.fromEntries(methods.map((method) => [method, log.filter((entry) => entry.method === method).length]));
    expect(count(after, POOL)).toEqual(count(before, POOL));
    // Without the permission nothing is asked about variables; jobs are still watched, which needs only what 0.4.0 already held.
    expect(count(before, ["getVariable", "setVariable", "deleteVariable", "organizationBillingUsage"])).toEqual({ getVariable: 0, setVariable: 0, deleteVariable: 0, organizationBillingUsage: 0 });
    expect(before.filter((entry) => CLOUD.includes(entry.method)).length).toBeLessThanOrEqual(24 * 600);
  }, 60_000);
});
