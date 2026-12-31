/**
 * One scale set for one organization, beside its standing runners (011 slice B1, T029). SIMULATED: everything
 * here runs against the stand-in for GitHub's Actions service and shows what the logic does. It validates
 * nothing live.
 */
import { describe, expect, test } from "bun:test";
import { LINUX_ARM64, LINUX_ARM64_SBX, MACOS_ARM64_TART, registerOfferingForTest } from "../../shared/offerings";
import type { ScaleSetPlace } from "../../src/github/scale-sets";
import { getScaleSet, getScaleSetJob, listScaleSetEvents, listScaleSetJobs, listScaleSets } from "../../src/db/scale-sets";
import { getTarget } from "../../src/db/targets";
import { scaleSetNameOf } from "../../src/core/scale-sets";
import { TAKE_OVER_RETRY_MS } from "../../src/core/scale-set-session";
import { ACME, serve, severalAccounts, standing, targetOf } from "../targets-support";
import { create, exited, finish, mode, NAME, ON, runnersOf, snapshotOf, theSet, turn, viewOf, withScaleSet, type S } from "../scale-set-support";

const MIN = 60_000;
const placeOf = (s: Pick<S, "h" | "acme">): ScaleSetPlace & { groupId: number } => ({ kind: "organization", installationId: ACME, org: "acme", groupId: getTarget(s.h.db, s.acme.id)!.runnerGroupId! });
const actionsCalls = (s: Pick<S, "h">, part: string) => s.h.github.actions.requests.filter((request) => request.host === "actions" && request.path.includes(part)).length;
/** Registrations removed through the scale-set interface. */
const removals = (s: Pick<S, "h">) => s.h.github.actions.requests.filter((request) => request.method === "DELETE" && /\/agents\/\d+/.test(request.path)).length;
const events = (s: Pick<S, "h">) => listScaleSetEvents(s.h.db, theSet(s.h).id).map((event) => event.type);

for (const flow of ["assigned-directly", "available-first"] as const) {
  describe(`a job from assignment to cleanup, ${flow === "assigned-directly" ? "assigned by GitHub" : "announced first"} (SIMULATED)`, () => {
    test("nothing is registered while nothing is assigned; one runner per job; the job is recorded once and its REST record joined", async () => {
      const s = await withScaleSet();
      s.h.github.actions.flow = flow;
      const set = theSet(s.h);
      expect((await viewOf(s.h)).state).toBe("listening");
      const standingBefore = standing(s.h);
      expect(standingBefore).toEqual({ acme: 1, octo: 1 });

      // Time passes with no job: no runner row, no one-job configuration asked for.
      for (let i = 0; i < 6; i++) {
        s.h.clock.advance(30_000);
        await turn(s);
      }
      expect(runnersOf(s.h, false)).toEqual([]);
      expect(actionsCalls(s, "generatejitconfig")).toBe(0);

      const job = s.h.github.actions.queueJob("acme/api", NAME);
      // While it starts, "For" says what it was started for: the organization and the scale set's name.
      await s.service.stepAll();
      if (flow === "available-first") await s.service.stepAll();
      await s.h.reconciler.tick();
      const starting = (await snapshotOf(s.h)).runners.find((entry) => entry.target?.scaleSet !== undefined)!;
      expect(starting.target).toMatchObject({ account: "acme", kind: "organization", scaleSet: NAME });
      expect(starting.jobFrom).toBeNull();
      const lookups = s.h.github.count("findJobForRunner", "findJobsForRunners");
      await turn(s, 2);
      const [runner] = runnersOf(s.h);
      expect(runnersOf(s.h)).toHaveLength(1);
      expect(runner).toMatchObject({ state: "busy" });
      // Its REST job is found with one request: in the run the message named, by the runner's name.
      expect(s.h.github.count("findJobForRunner", "findJobsForRunners") - lookups).toBe(1);
      expect(actionsCalls(s, "generatejitconfig")).toBe(1);
      // An announced job is taken; one that arrives assigned never is.
      expect(actionsCalls(s, "acquirejobs")).toBe(flow === "available-first" ? 1 : 0);

      const row = getScaleSetJob(s.h.db, set.id, job.jobId)!;
      expect(row).toMatchObject({ state: "running", arrived: flow === "available-first" ? "announced" : "assigned", repoFullName: "acme/api", repoId: 21, runnerId: runner!.id, takeBacks: 0 });
      // The REST job was found by the runner's name within the run the message named; its id is not the message's.
      expect(row.restJobId).toBe(runner!.job_id);
      expect(String(row.restJobId)).not.toBe(job.jobId);

      // "For": the repository and workflow of the job, from the message.
      const shown = (await snapshotOf(s.h)).runners.find((entry) => entry.id === runner!.id)!;
      expect(shown.jobFrom).toMatchObject({ repository: "acme/api", workflow: expect.any(String) });
      expect(shown.jobFrom!.url).toStartWith("https://github.com/acme/api/actions/runs/");
      // A standing runner's row carries no such mark.
      expect((await snapshotOf(s.h)).runners.filter((entry) => entry.target?.scaleSet !== undefined)).toHaveLength(1);
      expect(shown.startCause).toBe("job");
      expect(shown.labels).toEqual([NAME]);

      await finish(s, job.requestId);
      expect(runnersOf(s.h)).toEqual([]);
      expect(runnersOf(s.h, false)).toHaveLength(1);
      expect(runnersOf(s.h, false)[0]).toMatchObject({ state: "finished" });
      expect(getScaleSetJob(s.h.db, set.id, job.jobId)).toMatchObject({ state: "completed", result: "succeeded" });
      expect(listScaleSetJobs(s.h.db, set.id)).toHaveLength(1);
      // The registration went through the scale-set interface or by itself: REST removed nothing.
      expect(s.h.github.actions.runners.size).toBe(0);
      // The standing runners are where they were, and none was withdrawn or moved for the job.
      expect(standing(s.h)).toEqual(standingBefore);
      expect(s.h.db.query("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id IS NULL AND retire_requested_at IS NOT NULL").get()).toEqual({ n: 0 });
      expect(s.h.github.actions.violations).toEqual([]);
      expect(s.h.github.actions.leftovers()).toMatchObject({ runners: 0 });
    });

    test("two jobs and one free slot: one runner now, the other when the slot frees; the capacity reported is never below what lives", async () => {
      // Three slots, two of them standing runners: one is left for the scale set.
      const s = await withScaleSet({ maximum: 3 });
      s.h.github.actions.flow = flow;
      const set = theSet(s.h);
      const jobs = s.h.github.actions.queueJobs("acme/api", NAME, 2);
      await turn(s, 3);
      expect(runnersOf(s.h)).toHaveLength(1);
      const view = await viewOf(s.h);
      expect(view.runners).toEqual({ starting: 0, idle: 0, busy: 1 });
      expect(view.capacity.reported).toBeGreaterThanOrEqual(1);
      const samples: Array<[number, number]> = [];
      const sample = () => samples.push([getScaleSet(s.h.db, set.id)!.capacityReported ?? 0, runnersOf(s.h).length]);
      sample();
      const first = [...s.h.github.actions.jobs.values()].find((job) => job.state === "running")!;
      await finish(s, first.requestId);
      sample();
      await turn(s, 2);
      sample();
      expect(runnersOf(s.h)).toHaveLength(1);
      const second = jobs.find((job) => job.requestId !== first.requestId)!;
      expect(s.h.github.actions.jobs.get(second.requestId)!.state).toBe("running");
      await finish(s, second.requestId);
      sample();
      expect(runnersOf(s.h, false).map((runner) => runner.state)).toEqual(["finished", "finished"]);
      for (const [reported, live] of samples) expect(reported).toBeGreaterThanOrEqual(live);
      // One runner per job, never more.
      expect(actionsCalls(s, "generatejitconfig")).toBe(2);
    });
  });
}

describe("what the scale set does not touch (SIMULATED)", () => {
  test("a standing runner's job and the scale set's job run side by side, each on its own kind of runner", async () => {
    const s = await withScaleSet();
    const ours = s.h.github.actions.queueJob("acme/api", NAME);
    const theirs = s.h.github.queueJob(["self-hosted", "linux", "ARM64"], { repoFullName: "acme/web" });
    await s.h.reconciler.tick();
    s.h.github.matchJobs();
    await turn(s, 2);
    const taken = s.h.github.workflowJobs.get(theirs)!;
    const standingRunner = s.h.db.query<{ scale_set_id: string | null }, [string]>("SELECT scale_set_id FROM runners WHERE name = ?").get(taken.runnerName!)!;
    expect(standingRunner.scale_set_id).toBeNull();
    expect(runnersOf(s.h)).toHaveLength(1);
    expect(runnersOf(s.h)[0]!.name).not.toBe(taken.runnerName);
    await finish(s, ours.requestId);
    expect(getScaleSetJob(s.h.db, theSet(s.h).id, ours.jobId)!.state).toBe("completed");
  });

  test("the pool is full of standing runners: the job waits, and no standing runner is withdrawn or moved to make room", async () => {
    // Two slots and two standing runners.
    const s = await withScaleSet({ maximum: 2 });
    s.h.github.actions.queueJob("acme/api", NAME);
    for (let i = 0; i < 5; i++) {
      s.h.clock.advance(20_000);
      await turn(s);
    }
    expect(runnersOf(s.h, false)).toEqual([]);
    expect(standing(s.h)).toEqual({ acme: 1, octo: 1 });
    expect(s.h.db.query("SELECT COUNT(*) AS n FROM runners WHERE retire_requested_at IS NOT NULL").get()).toEqual({ n: 0 });
    // It reports what it holds, which is nothing, so GitHub is not told there is room and assigns nothing.
    const view = await viewOf(s.h);
    expect(view.capacity).toEqual({ reported: 0, offered: 0 });
    expect(view.totals).toMatchObject({ assigned: 0 });
    expect([...s.h.github.actions.jobs.values()].map((job) => job.state)).toEqual(["waiting"]);
  });

  test("the same, should GitHub assign whatever capacity is reported: the job is shown waiting for a free slot, and still nothing gives way", async () => {
    const s = await withScaleSet({ maximum: 2 });
    s.h.github.actions.capacityHoldsJobs = false;
    s.h.github.actions.queueJob("acme/api", NAME);
    for (let i = 0; i < 5; i++) {
      s.h.clock.advance(20_000);
      await turn(s);
    }
    expect(runnersOf(s.h, false)).toEqual([]);
    expect(standing(s.h)).toEqual({ acme: 1, octo: 1 });
    expect(s.h.db.query("SELECT COUNT(*) AS n FROM runners WHERE retire_requested_at IS NOT NULL").get()).toEqual({ n: 0 });
    const view = await viewOf(s.h);
    expect(view.totals).toMatchObject({ assigned: 1 });
    expect(view.jobs).toMatchObject({ waiting: 1, waitingBecause: "no_free_slot" });
  });
});

describe("a runner nobody needs any more (SIMULATED)", () => {
  test("its job is cancelled once it is online: after 120 seconds it is withdrawn through the scale-set interface, never through REST", async () => {
    const s = await withScaleSet();
    s.h.github.actions.jobRunsMs = null;
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    // The runner is claimed and registered, and the job cancelled before it comes online.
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
    expect(runnersOf(s.h)[0]).toMatchObject({ state: "waiting" });
    const rest = s.h.github.count("deleteRunner", "retireIdleRunner");

    s.h.clock.advance(60_000);
    await turn(s);
    s.h.clock.advance(59_000);
    await turn(s);
    expect(runnersOf(s.h)[0]).toMatchObject({ state: "waiting" });
    expect(removals(s)).toBe(0);

    s.h.clock.advance(2_000);
    await turn(s, 2);
    expect(runnersOf(s.h)).toEqual([]);
    expect(s.h.db.query("SELECT retire_reason, registration_retired FROM runners WHERE id = ?").get(runner!.id)).toEqual({ retire_reason: "no_job_assigned", registration_retired: 1 });
    expect(removals(s)).toBe(1);
    expect(s.h.github.count("deleteRunner", "retireIdleRunner")).toBe(rest);
    expect(s.h.github.actions.runners.size).toBe(0);
  });

  test("with the withdrawal switched off (0) an idle one is left alone", async () => {
    const s = await withScaleSet({ env: { SCALE_SET_IDLE_WITHDRAW_SECONDS: "0" } });
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    const online = s.h.github.goOnline;
    s.h.github.goOnline = () => {};
    for (const host of s.f.hosts()) await s.f.work(host);
    s.h.github.goOnline = online;
    s.h.github.actions.cancelJob(job.requestId);
    s.h.github.goOnline(runnersOf(s.h)[0]!.name);
    for (let i = 0; i < 10; i++) {
      s.h.clock.advance(MIN);
      await turn(s);
    }
    expect(runnersOf(s.h)[0]).toMatchObject({ state: "waiting" });
  });
});

describe("a launch that is not claimed (SIMULATED)", () => {
  test("after two minutes it has failed, and the next one goes to the other host", async () => {
    const s = await withScaleSet({ hosts: ["linux-arm64", "linux-arm64"] });
    s.h.github.actions.queueJob("acme/api", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    const [first] = runnersOf(s.h);
    expect(first).toMatchObject({ state: "requested" });
    const silent = first!.host_id;
    const other = s.f.hosts().find((host) => host.hostId !== silent)!;
    // Its host does not come for it. Everything else goes on.
    for (let elapsed = 0; elapsed <= 2 * MIN + 10_000; elapsed += 10_000) {
      s.h.clock.advance(10_000);
      await s.service.stepAll();
      await s.h.reconciler.tick();
      await s.f.work(other);
    }
    await turn({ ...s, f: { ...s.f, hosts: () => [other] } as S["f"] }, 2);
    const all = runnersOf(s.h, false);
    expect(all[0]).toMatchObject({ id: first!.id, state: "failed" });
    expect(all[0]!.state_reason).toStartWith("launch_expired:");
    const live = runnersOf(s.h);
    expect(live).toHaveLength(1);
    expect(live[0]!.host_id).toBe(other.hostId);
    expect(live[0]).toMatchObject({ state: "busy" });
  });
});

describe("the name (SIMULATED)", () => {
  test("it follows from the kind alone: the same word in every organization, with the installation's prefix when one is set", () => {
    expect(scaleSetNameOf(LINUX_ARM64)).toBe("running-man-linux-arm64");
    expect(scaleSetNameOf("linux/x64/docker-container")).toBe("running-man-linux-x64");
    // The three names the owner agreed (2026-12-30), and the fourth row of the table.
    expect(scaleSetNameOf("macos/arm64/tart-vm")).toBe("running-man-macos-arm64");
    expect(scaleSetNameOf("linux/arm64/sbx-sandbox")).toBe("running-man-linux-arm64-sbx");
    expect(scaleSetNameOf("linux/x64/sbx-sandbox")).toBe("running-man-linux-x64-sbx");
    expect(scaleSetNameOf("linux/x64/proxmox-vm")).toBe("running-man-linux-x64-vm");
    expect(scaleSetNameOf("LINUX/ARM64/Docker-Container")).toBe("running-man-linux-arm64");
    expect(scaleSetNameOf(LINUX_ARM64, "lab-")).toBe("lab-running-man-linux-arm64");
    expect(scaleSetNameOf("linux/arm64/sbx-sandbox", "lab-")).toBe("lab-running-man-linux-arm64-sbx");
    expect(scaleSetNameOf("nonsense")).toBeNull();
  });

  test("a way of running the table does not hold has no name: nothing is invented from what a host reports", () => {
    // The full method name is never appended, as the first build did.
    for (const kind of ["linux/arm64/test-sandbox", "linux/arm64/sbx", "linux/arm64/docker", "linux/arm64/kvm-vm", `linux/arm64/${"m".repeat(60)}`, "linux/arm64/docker-container-2"]) {
      expect(scaleSetNameOf(kind)).toBeNull();
    }
    // A Tart machine is unsuffixed because it is the only macOS kind: on another system it has no name at all.
    expect(scaleSetNameOf("linux/arm64/tart-vm")).toBeNull();
    // And nothing else is: a container is a Linux container, so macOS has one unsuffixed name and one kind behind it.
    for (const kind of ["macos/arm64/docker-container", "macos/arm64/sbx-sandbox", "windows/x64/docker-container"]) expect(scaleSetNameOf(kind)).toBeNull();
    // No two ways of running share a name on one system and architecture.
    for (const system of ["linux/arm64", "linux/x64", "macos/arm64"]) {
      const names = ["docker-container", "tart-vm", "sbx-sandbox", "proxmox-vm"].flatMap((method) => scaleSetNameOf(`${system}/${method}`) ?? []);
      expect(new Set(names).size).toBe(names.length);
      expect(names.length).toBe(system.startsWith("macos") ? 1 : 3);
    }
  });

  test("a kind this release could start but that has no name in the table is refused at creation: nothing is created at GitHub, nothing is recorded", async () => {
    const s = await withScaleSet({ beside: false });
    const kind = "linux/arm64/kvm-vm";
    const remove = registerOfferingForTest({ key: kind, os: "linux", arch: "arm64", method: "kvm-vm", labels: ["linux", "ARM64", "kvm-vm"], platform: "linux/arm64" });
    try {
      const before = s.h.github.actions.requests.length;
      const refused = await s.h.operator("POST", `/api/targets/${s.acme.id}/scale-sets`, { kind });
      expect(refused.status).toBe(422);
      const body = JSON.stringify(await refused.json());
      expect(body).toContain("no_name_for_kind");
      expect(body).toContain("none is made up");
      expect(listScaleSets(s.h.db)).toEqual([]);
      expect(s.h.db.query("SELECT COUNT(*) AS n FROM scale_sets").get()).toEqual({ n: 0 });
      expect(s.h.github.actions.scaleSets.size).toBe(0);
      expect(s.h.github.actions.requests.length).toBe(before);
    } finally {
      remove();
    }
  });

  test("the prefix setting is one for the whole installation, and is refused when it is not a plain word", async () => {
    const s = await withScaleSet({ env: { SCALE_SET_NAME_PREFIX: "lab-" } });
    expect(theSet(s.h).name).toBe("lab-running-man-linux-arm64");
    expect(s.h.github.actions.scaleSets.get(theSet(s.h).githubId!)!.name).toBe("lab-running-man-linux-arm64");
    expect(() => severalAccounts({ env: { ...ON, SCALE_SET_NAME_PREFIX: "has space" } })).toThrow();
  });

  test("a request cannot choose the name: what is created is the kind's name", async () => {
    const s = await withScaleSet({ beside: false });
    const created = await create(s.h, s.acme.id, LINUX_ARM64, { name: "my-own-name" });
    expect(created.runsOn).toBe(NAME);
  });

  for (const offer of ["all", "one_at_a_time"] as const) test(`two organizations get the same name and two records, each found by its organization and GitHub's own id (SCALE_SET_OFFER=${offer})`, async () => {
    const s = await withScaleSet({ env: { SCALE_SET_OFFER: offer } });
    // A second organization, served through its own App installation and runner group.
    const boltApp = s.h.credentials.addApp("45", "running-man-bolt", (await import("../support")).TEST_PRIVATE_KEY, { public: false, owner: "bolt" });
    const permissions = { administration: "write", actions: "read", metadata: "read", actions_variables: "write", organization_self_hosted_runners: "write" };
    s.h.github.appsByRef.set(boltApp, { slug: "running-man-bolt", owner: "bolt", ownerType: "Organization", permissions: { ...permissions } });
    s.h.github.addInstallation({ id: 50, account: "bolt", appRef: boltApp, permissions: { ...permissions } }, [{ id: 51, fullName: "bolt/core", private: true }]);
    expect((await s.h.operator("POST", "/api/github/installations/50/accept", {})).status).toBe(200);
    expect((await serve(s.h, [{ installationId: 50, repoId: 51 }])).status).toBe(200);
    const bolt = targetOf(s.h, "bolt");
    // One standing runner for it too, so that a slot stays free.
    expect((await s.h.operator("PUT", `/api/targets/${bolt.id}`, { max: 1 })).status).toBe(200);
    // Its standing runner is due a slot that is on offer to acme's scale set at GitHub. By default (`all`) no place
    // is held for a number: the runner is started at once, and the lower number follows. Under `one_at_a_time` the
    // lower number goes out first, and the runner is started on the pass after (slice B2).
    await turn(s);
    expect(standing(s.h)).toEqual(offer === "one_at_a_time" ? { acme: 1, octo: 1 } : { acme: 1, bolt: 1, octo: 1 });
    for (let i = 0; i < 2; i++) {
      s.h.clock.advance(5_000);
      await turn(s);
    }
    expect(standing(s.h)).toEqual({ acme: 1, bolt: 1, octo: 1 });

    // A second organization's scale set of the same kind is created like the first (slice B2): they share the slots.
    const first = theSet(s.h);
    s.h.clock.advance(1_000);
    const made = await s.h.operator("POST", `/api/targets/${bolt.id}/scale-sets`, { kind: LINUX_ARM64 });
    expect(made.status).toBe(201);
    expect(listScaleSets(s.h.db)).toHaveLength(2);
    const second = listScaleSets(s.h.db)[1]!;
    expect(second.name).toBe(first.name);
    expect(second.id).not.toBe(first.id);
    expect(second.githubId).not.toBe(first.githubId);
    expect(second.holdCode).toBeNull();
    expect(listScaleSets(s.h.db).map((set) => [set.targetId, set.name])).toEqual([
      [s.acme.id, NAME],
      [bolt.id, NAME],
    ]);
    // At GitHub each is in its own organization's runner group.
    const [a, b] = [s.h.github.actions.scaleSets.get(first.githubId!)!, s.h.github.actions.scaleSets.get(second.githubId!)!];
    expect([a.name, b.name]).toEqual([NAME, NAME]);
    expect(a.tenant).not.toBe(b.tenant);
    // A job of one organization reaches that organization's scale set and not the other's.
    await mode(s.h, bolt.id, "beside");
    await turn(s);
    const job = s.h.github.actions.queueJob("bolt/core", NAME);
    // One slot is free and two scale sets could use it: it is offered to one at a time, so the other's turn may
    // have to come first (tests/integration/scale-set-sharing.test.ts). Here only where the job lands.
    for (let i = 0; i < 12 && getScaleSetJob(s.h.db, second.id, job.jobId) === null; i++) {
      s.h.clock.advance(5_000);
      await turn(s);
    }
    await turn(s, 2);
    expect(getScaleSetJob(s.h.db, second.id, job.jobId)).not.toBeNull();
    expect(getScaleSetJob(s.h.db, first.id, job.jobId)).toBeNull();
    expect(s.h.db.query<{ scale_set_id: string }, []>("SELECT scale_set_id FROM runners WHERE scale_set_id IS NOT NULL").all()).toEqual([{ scale_set_id: second.id }]);
  });

  test("a scale set of our name that Running Man did not create is neither adopted nor touched: ours is held, with the reason", async () => {
    const s = await withScaleSet({ beside: false });
    const place = placeOf(s);
    const foreign = await s.h.github.createScaleSet(place, { name: NAME, runnerGroupId: place.groupId });
    if (!foreign.ok) throw new Error("the foreign scale set could not be made");
    const requests = s.h.github.actions.requests.length;

    const created = await create(s.h, s.acme.id);
    expect(created).toMatchObject({ state: "held", holdCode: "name_in_use", canRecreate: true });
    expect(created.sentence).toContain("Running Man did not create it");
    const ours = theSet(s.h);
    // No id of GitHub's is recorded: the other one's is not ours.
    expect(ours.githubId).toBeNull();
    // Nothing was written at GitHub: no create, no delete, no change.
    const since = s.h.github.actions.requests.slice(requests).filter((request) => request.host === "actions");
    expect(since.filter((request) => request.method !== "GET" && !request.path.includes("/actions/runner-registration"))).toEqual([]);
    expect([...s.h.github.actions.scaleSets.keys()]).toEqual([foreign.value.id]);

    // Beside, and time passes: no session is opened on the other one, no runner started for its jobs.
    await mode(s.h, s.acme.id, "beside");
    s.h.github.actions.queueJob("acme/api", NAME);
    for (let i = 0; i < 4; i++) {
      s.h.clock.advance(30_000);
      await turn(s);
    }
    expect(s.h.github.actions.sessions.size).toBe(0);
    expect(runnersOf(s.h, false)).toEqual([]);
    expect((await viewOf(s.h)).state).toBe("held");

    // Creating again while the other still exists is refused and touches nothing.
    const again = await s.h.operator("POST", `/api/scale-sets/${ours.id}/recreate`, { confirm: true });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: string }).error).toBe("name_taken");
    expect([...s.h.github.actions.scaleSets.keys()]).toEqual([foreign.value.id]);

    // Somebody removes the other one at GitHub: now ours can be created, under an id of its own.
    await s.h.github.deleteScaleSet(place, foreign.value.id);
    expect((await s.h.operator("POST", `/api/scale-sets/${ours.id}/recreate`, { confirm: true })).status).toBe(200);
    const after = theSet(s.h);
    expect(after.holdCode).toBeNull();
    expect(after.githubId).not.toBeNull();
    expect(after.githubId).not.toBe(foreign.value.id);
    await turn(s, 3);
    expect((await viewOf(s.h)).state).toBe("listening");
  });

  test("the name may not be a label of a host: a job could not be told from one for that host", async () => {
    const s = await withScaleSet({ beside: false });
    const host = s.f.hosts()[0]!;
    s.h.db.run("UPDATE hosts SET extra_labels = ? WHERE id = ?", [JSON.stringify([NAME]), host.hostId]);
    const refused = await s.h.operator("POST", `/api/targets/${s.acme.id}/scale-sets`, { kind: LINUX_ARM64 });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe("name_is_host_label");
  });
});

describe("creating and removing (SIMULATED)", () => {
  test("only an organization served through a runner group; one per organization and kind; a kind no host offers needs confirming", async () => {
    const s = await withScaleSet({ beside: false });
    const octo = targetOf(s.h, "octo");
    const repository = await s.h.operator("POST", `/api/targets/${octo.id}/scale-sets`, { kind: LINUX_ARM64 });
    expect([repository.status, ((await repository.json()) as { error: string }).error]).toEqual([409, "not_an_organization"]);
    const unknown = await s.h.operator("POST", `/api/targets/${s.acme.id}/scale-sets`, { kind: "linux/x64/docker-container" });
    expect([unknown.status, ((await unknown.json()) as { error: string }).error]).toEqual([409, "kind_unknown"]);
    const nonsense = await s.h.operator("POST", `/api/targets/${s.acme.id}/scale-sets`, { kind: "windows" });
    expect([nonsense.status, ((await nonsense.json()) as { error: string }).error]).toEqual([422, "kind_unsupported"]);
    // A macOS guest and a sandboxed runner are kinds this release starts, with holds and a count of their own that no
    // scale set has been run with: refused by name, with the name that is kept for it, and nothing asked of GitHub.
    const asked = s.h.github.actions.requests.length;
    for (const [kind, kept] of [[MACOS_ARM64_TART, "running-man-macos-arm64"], [LINUX_ARM64_SBX, "running-man-linux-arm64-sbx"]] as const) {
      for (const confirm of [false, true]) {
        const refused = await s.h.operator("POST", `/api/targets/${s.acme.id}/scale-sets`, { kind, confirm });
        const body = (await refused.json()) as { error: string; message: string };
        expect([kind, refused.status, body.error]).toEqual([kind, 422, "kind_not_yet"]);
        expect(body.message).toContain("Linux containers only");
        expect(body.message).toContain(kept);
      }
    }
    expect(s.h.github.actions.requests.length).toBe(asked);
    expect(listScaleSets(s.h.db)).toEqual([]);
    await create(s.h, s.acme.id);
    const twice = await s.h.operator("POST", `/api/targets/${s.acme.id}/scale-sets`, { kind: LINUX_ARM64 });
    expect([twice.status, ((await twice.json()) as { error: string }).error]).toEqual([409, "exists"]);
    // Creating starts nothing: the organization is still served by registration, and nothing listens.
    await turn(s, 2);
    expect((await viewOf(s.h)).state).toBe("not_listening");
    expect(s.h.github.actions.sessions.size).toBe(0);
  });

  test("beside needs a scale set; going back closes the session, starts nothing new and lets a running job finish", async () => {
    const s = await withScaleSet({ beside: false });
    const none = await s.h.operator("POST", `/api/targets/${s.acme.id}/mode`, { mode: "beside", confirm: true });
    expect([none.status, ((await none.json()) as { error: string }).error]).toEqual([409, "no_scale_set"]);
    await create(s.h, s.acme.id);
    // Without `confirm` nothing changes, and the answer says what would.
    const asked = (await s.h.json(s.h.operator("POST", `/api/targets/${s.acme.id}/mode`, { mode: "beside" }))) as { changed: boolean; mode: string; change: Record<string, string[]> };
    expect(asked).toMatchObject({ changed: false, mode: "registration" });
    expect(asked.change.beside!.join(" ")).toContain(NAME);
    await mode(s.h, s.acme.id, "beside");
    await turn(s);
    expect(s.h.github.actions.sessions.size).toBe(1);

    const running = s.h.github.actions.queueJob("acme/api", NAME);
    await turn(s, 2);
    expect(runnersOf(s.h)).toHaveLength(1);
    await mode(s.h, s.acme.id, "registration");
    await turn(s);
    expect(s.h.github.actions.sessions.size).toBe(0);
    expect((await viewOf(s.h)).state).toBe("not_listening");
    // A job queued now waits at GitHub: nobody listens, and nothing is started for it.
    s.h.github.actions.queueJob("acme/api", NAME);
    for (let i = 0; i < 3; i++) {
      s.h.clock.advance(30_000);
      await turn(s);
    }
    expect(runnersOf(s.h)).toHaveLength(1);
    expect(runnersOf(s.h)[0]).toMatchObject({ state: "busy" });
    // The running job finishes on its runner.
    s.h.github.actions.finishJob(running.requestId);
    await exited(s, runnersOf(s.h)[0]!.name);
    await turn(s);
    expect(runnersOf(s.h, false).map((runner) => runner.state)).toEqual(["finished"]);
    expect(standing(s.h)).toEqual({ acme: 1, octo: 1 });
    // "Scale set only" is not built in this release, and says so.
    const only = await s.h.operator("POST", `/api/targets/${s.acme.id}/mode`, { mode: "scale_set", confirm: true });
    expect([only.status, ((await only.json()) as { error: string }).error]).toEqual([409, "not_in_this_release"]);
  });

  test("removal is refused while GitHub counts jobs for it unless forced; then the session is closed and the scale set deleted at GitHub", async () => {
    const s = await withScaleSet();
    const set = theSet(s.h);
    const job = s.h.github.actions.queueJob("acme/api", NAME);
    await turn(s, 2);
    const refused = await s.h.operator("DELETE", `/api/scale-sets/${set.id}`);
    expect(refused.status).toBe(409);
    expect((await refused.json()) as { error: string; assigned: number }).toMatchObject({ error: "jobs_assigned" });
    expect((await s.h.operator("DELETE", `/api/scale-sets/${set.id}`, { force: true })).status).toBe(200);
    await turn(s);
    // The running job is not interrupted, and the scale set stays at GitHub until it is over.
    expect(runnersOf(s.h)[0]).toMatchObject({ state: "busy" });
    expect(s.h.github.actions.scaleSets.has(set.githubId!)).toBe(true);
    await finish(s, job.requestId);
    await turn(s, 2);
    expect(listScaleSets(s.h.db)).toEqual([]);
    expect(getScaleSet(s.h.db, set.id)!.removedAt).not.toBeNull();
    expect(s.h.github.actions.leftovers()).toEqual({ scaleSets: 0, sessions: 0, runners: 0 });
    // One can be created again afterwards.
    await create(s.h, s.acme.id);
    expect(theSet(s.h).id).not.toBe(set.id);
  });
});

describe("what is not as Running Man left it (SIMULATED)", () => {
  test("the scale set was deleted at GitHub: held, nothing started, and Create again makes a new one under a new id", async () => {
    const s = await withScaleSet();
    const set = theSet(s.h);
    await s.h.github.deleteScaleSet(placeOf(s), set.githubId!);
    s.h.clock.advance(61_000);
    await turn(s, 2);
    expect(await viewOf(s.h)).toMatchObject({ state: "held", holdCode: "scale_set_gone", canRecreate: true });
    expect((await s.h.operator("POST", `/api/scale-sets/${set.id}/recreate`, {})).status).toBe(409);
    expect((await s.h.operator("POST", `/api/scale-sets/${set.id}/recreate`, { confirm: true })).status).toBe(200);
    await turn(s, 2);
    expect(theSet(s.h).githubId).not.toBe(set.githubId);
    expect((await viewOf(s.h)).state).toBe("listening");
  });

  test("its name or its labels were changed at GitHub: held at the next check, and at the claim before anything is asked for", async () => {
    const s = await withScaleSet();
    const set = theSet(s.h);
    s.h.github.actions.queueJob("acme/api", NAME);
    await s.service.stepAll();
    await s.h.reconciler.tick();
    expect(runnersOf(s.h)[0]).toMatchObject({ state: "requested" });
    // Changed between the start and the claim.
    s.h.github.actions.scaleSets.get(set.githubId!)!.name = "renamed-by-somebody";
    for (const host of s.f.hosts()) await s.f.work(host);
    expect(runnersOf(s.h, false)[0]).toMatchObject({ state: "failed", github_runner_id: null });
    expect(runnersOf(s.h, false)[0]!.state_reason).toStartWith("scale_set_held:");
    expect(actionsCalls(s, "generatejitconfig")).toBe(0);
    expect(await viewOf(s.h)).toMatchObject({ state: "held", holdCode: "scale_set_changed" });
    // Held: nothing more is started, whatever GitHub counts.
    for (let i = 0; i < 4; i++) {
      s.h.clock.advance(30_000);
      await turn(s);
    }
    expect(runnersOf(s.h)).toEqual([]);
    expect(runnersOf(s.h, false)).toHaveLength(1);
  });

  test("a job from a repository that is not served reaches the scale set: recorded, held, and no runner for it", async () => {
    const s = await withScaleSet();
    s.h.github.actions.boundaryLeaks = true;
    // acme/tools is private and in the organization, and not among the repositories served.
    const outside = s.h.github.actions.queueJob("acme/tools", NAME);
    await turn(s, 3);
    expect(getScaleSetJob(s.h.db, theSet(s.h).id, outside.jobId)).toMatchObject({ state: "outside", repoFullName: "acme/tools", repoId: null });
    expect(runnersOf(s.h, false)).toEqual([]);
    expect(actionsCalls(s, "generatejitconfig")).toBe(0);
    const view = await viewOf(s.h);
    expect(view).toMatchObject({ state: "held", holdCode: "outside_job", canClear: true });
    // A served repository's job does not get a runner either while it is held.
    s.h.github.actions.queueJob("acme/api", NAME);
    await turn(s, 3);
    expect(runnersOf(s.h, false)).toEqual([]);
  });

  test("the Actions service knows the runner group under another id than REST: creating is refused, and nothing is created", async () => {
    const s = await withScaleSet({ beside: false });
    s.h.github.actions.groupIdOffset = 1000;
    const refused = await s.h.operator("POST", `/api/targets/${s.acme.id}/scale-sets`, { kind: LINUX_ARM64 });
    expect([refused.status, ((await refused.json()) as { error: string }).error]).toEqual([409, "group_identity"]);
    expect(s.h.github.actions.scaleSets.size).toBe(0);
    expect(listScaleSets(s.h.db)).toEqual([]);
  });

  test("an answer this release cannot read holds this scale set, with the reason, and nothing of the answer is logged or stored", async () => {
    const s = await withScaleSet();
    const BODY = "<html>not what was expected, with ghs_abcdefghijklmnopqrstuvwxyz0123456789 in it</html>";
    s.h.github.actions.inject.push({ when: (request, url) => request.method === "GET" && url.pathname.startsWith("/q/"), respond: new Response(BODY, { status: 200, headers: { "Content-Type": "application/json" } }) });
    await turn(s);
    const view = await viewOf(s.h);
    expect(view).toMatchObject({ state: "held", holdCode: "not_understood", canClear: true });
    expect(view.session.lastError).toBe("unexpected");
    const everywhere = [s.h.logs.join("\n"), JSON.stringify(listScaleSetEvents(s.h.db, view.id)), JSON.stringify(getScaleSet(s.h.db, view.id)), JSON.stringify(view)].join("\n");
    expect(everywhere).not.toContain("ghs_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(everywhere).not.toContain("not what was expected");
    // Held: a job gets no runner until a person has looked and cleared it.
    s.h.github.actions.queueJob("acme/api", NAME);
    await turn(s, 2);
    expect(runnersOf(s.h, false)).toEqual([]);
    expect((await s.h.operator("POST", `/api/scale-sets/${view.id}/clear`, {})).status).toBe(200);
    s.h.clock.advance(5_000);
    await turn(s, 3);
    expect((await viewOf(s.h)).state).toBe("listening");
    expect(runnersOf(s.h)).toHaveLength(1);
  });
});

describe("the session (SIMULATED)", () => {
  test("somebody else holds it: taking over is tried every 30 seconds and shown, and nothing is started meanwhile", async () => {
    const s = await withScaleSet({ beside: false });
    await create(s.h, s.acme.id);
    const set = theSet(s.h);
    const other = await s.h.github.openSession(placeOf(s), set.githubId!, "somebody-else");
    if (!other.ok) throw new Error("the other session could not be opened");
    await mode(s.h, s.acme.id, "beside");
    await turn(s);
    expect((await viewOf(s.h)).state).toBe("taking_over");
    const opens = () => s.h.github.actions.requests.filter((request) => request.method === "POST" && request.path.endsWith("/sessions")).length;
    const before = opens();
    s.h.clock.advance(TAKE_OVER_RETRY_MS - 1_000);
    await turn(s);
    expect(opens()).toBe(before);
    s.h.clock.advance(1_000);
    await turn(s);
    expect(opens()).toBe(before + 1);
    expect((await viewOf(s.h)).state).toBe("taking_over");
    // The other one lets go.
    await s.h.github.closeSession(placeOf(s), set.githubId!, other.value.sessionId);
    s.h.clock.advance(TAKE_OVER_RETRY_MS);
    await turn(s);
    expect((await viewOf(s.h)).state).toBe("listening");
    expect(events(s).filter((type) => type === "taking_over")).toHaveLength(1);
  });

  test("the capacity changed while a poll was held: the poll is ended and a new one carries the new number at once", async () => {
    const s = await withScaleSet({ maximum: 4 });
    const set = theSet(s.h);
    // Polls are held now, as GitHub holds them.
    let release: Array<() => void> = [];
    s.h.github.actions.wait = (_ms, signal) =>
      new Promise<void>((resolve, reject) => {
        release.push(resolve);
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    const capacities = () => s.h.github.actions.scaleSets.get(set.githubId!)!.capacity;
    const held = s.service.step(set.id);
    await Bun.sleep(0);
    expect(s.h.github.actions.polling()).toBe(1);
    const before = capacities();
    // A standing runner's slot is given up by the operator: more is free, so more is offered.
    await s.h.operator("PUT", `/api/targets/${targetOf(s.h, "octo").id}`, { max: 1, paused: true });
    for (let i = 0; i < 3; i++) {
      await s.h.reconciler.tick();
      for (const host of s.f.hosts()) await s.f.work(host);
    }
    expect(await held).toBe("renewed");
    const next = s.service.step(set.id);
    await Bun.sleep(0);
    expect(capacities()).toBeGreaterThan(before!);
    for (const resolve of release) resolve();
    release = [];
    await next;
  });

  test("with renewal switched off the held poll is left to run out", async () => {
    const s = await withScaleSet({ maximum: 4, env: { SCALE_SET_RENEW_POLL: "false" } });
    const set = theSet(s.h);
    const release: Array<() => void> = [];
    s.h.github.actions.wait = () => new Promise<void>((resolve) => void release.push(resolve));
    const held = s.service.step(set.id);
    await Bun.sleep(0);
    await s.h.operator("PUT", `/api/targets/${targetOf(s.h, "octo").id}`, { max: 1, paused: true });
    for (let i = 0; i < 3; i++) {
      await s.h.reconciler.tick();
      for (const host of s.f.hosts()) await s.f.work(host);
    }
    expect(s.h.github.actions.polling()).toBe(1);
    for (const resolve of release) resolve();
    expect(await held).toBe("polled");
  });
});

describe("with the switch off (SIMULATED)", () => {
  test("no route of the feature exists, nothing of it is in the snapshot, and nothing is asked of the Actions service", async () => {
    const { h } = await severalAccounts();
    await serve(h, [{ installationId: ACME, repoId: 21 }]);
    await h.reconciler.tick();
    const acme = targetOf(h, "acme");
    const unknown = await h.operator("GET", "/api/no-such-route");
    for (const [method, path] of [
      ["GET", "/api/scale-sets"],
      ["GET", `/api/targets/${acme.id}/mode`],
      ["POST", `/api/targets/${acme.id}/mode`],
      ["POST", `/api/targets/${acme.id}/scale-sets`],
      ["DELETE", "/api/scale-sets/ss_x"],
      ["POST", "/api/scale-sets/ss_x/recreate"],
      ["POST", "/api/scale-sets/ss_x/clear"],
      ["GET", "/api/scale-sets/ss_x/jobs"],
    ] as const) {
      const response = await h.operator(method, path, method === "GET" ? undefined : { kind: LINUX_ARM64, mode: "beside", confirm: true });
      expect([path, response.status, await response.text()]).toEqual([path, unknown.status, await unknown.clone().text()]);
    }
    const snapshot = await snapshotOf(h);
    expect("scaleSets" in snapshot).toBe(false);
    expect(snapshot.targets.every((target) => !("mode" in target))).toBe(true);
    expect(h.core.scaleSetPort).toBeNull();
    expect(h.scaleSets.start()).toBeUndefined();
    for (let i = 0; i < 5; i++) {
      h.clock.advance(30_000);
      await h.reconciler.tick();
    }
    expect(h.github.actions.requests).toEqual([]);
    expect(listScaleSets(h.db)).toEqual([]);
  });
});
