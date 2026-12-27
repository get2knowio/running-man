import { describe, expect, test } from "bun:test";
import { nativeFacts } from "../../shared/verification.fixtures";
import { claim, createHarness, enable, pairHost, pollMac, ready, report, selectRepo, setCapacity, bringUp, view, capacityPath, evidencePath, hostPath, singleHostView, soleHost } from "../../tests/support";
import { listCapacityEvents } from "../db/capacity";

async function refusedWith(response: Response | Promise<Response>, status: number, body: object) {
  const res = await response;
  expect(res.status).toBe(status);
  expect(await res.json()).toMatchObject(body);
}

describe("PUT /api/hosts/:hostId/offerings/:os/:arch/:method/capacity", () => {
  test("needs a paired host and, to enable, a repository", async () => {
    const h = createHarness();
    await refusedWith(setCapacity(h, { enabled: true }), 404, { error: "host_not_found" });
    await pairHost(h);
    await refusedWith(setCapacity(h, { enabled: true }), 409, { error: "repo_not_selected" });
    expect((await setCapacity(h, { enabled: false })).status).toBe(200);
    await selectRepo(h);
    expect((await setCapacity(h, { enabled: true })).status).toBe(200);
  });

  test("requires an operator and a JSON body of the right shape", async () => {
    const { h } = await ready();
    const res = await h.app.request(capacityPath(h), { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
    for (const body of [{}, { enabled: "yes" }, { target: "2" }]) {
      await refusedWith(h.operator("PUT", capacityPath(h), body), 400, { error: "invalid_request" });
    }
  });

  test("accepts only 1 to 8, within what the host allows", async () => {
    const { h, token } = await ready();
    for (const target of [0, 9, 2.5, -1]) await refusedWith(setCapacity(h, { target }), 422, { error: "invalid_target" });
    await refusedWith(setCapacity(h, { target: 2 }), 409, {
      error: "over_host_maximum",
      max: 1,
      requested: 2,
      message: expect.stringContaining("running-man-worker limit"),
    });
    await pollMac(h, token, 3);
    expect((await setCapacity(h, { target: 3 })).status).toBe(200);
    // Refused as a whole: nothing was enabled either.
    await refusedWith(setCapacity(h, { enabled: true, target: 4 }), 409, { error: "over_host_maximum", max: 3, requested: 4 });
    expect((await view(h)).capacity).toMatchObject({ enabled: false, target: 3 });
  });

  test("saves a capacity while drained without starting anything", async () => {
    const { h, token } = await ready();
    await pollMac(h, token, 2);
    await setCapacity(h, { target: 2 });
    await h.reconciler.tick();
    expect((await view(h)).runners).toEqual([]);
  });

  test("returns the new state at once, without the runner it leads to", async () => {
    const { h, token } = await ready();
    await pollMac(h, token);
    const body = await h.json(setCapacity(h, { enabled: true }));
    expect(singleHostView(body).capacity).toMatchObject({ enabled: true, target: 1, status: "starting" });
    expect(body.runners).toEqual([]);
    await h.reconciler.tick();
    expect((await view(h)).runners).toHaveLength(1);
  });

  test("answers without waiting for GitHub", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    h.clock.advance(61_000);
    await pollMac(h, token);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const getRepo = h.github.getRepo.bind(h.github);
    h.github.getRepo = async (id) => (await held, getRepo(id));
    const answer = await Promise.race([setCapacity(h, { enabled: false }), Bun.sleep(500)]);
    release();
    expect(answer).toBeInstanceOf(Response);
    expect(singleHostView(await h.json(answer as Response)).capacity).toMatchObject({ enabled: false, status: "draining" });
  });

  test("repeating it changes, records and starts nothing", async () => {
    const { h, token, hostId } = await ready();
    await enable(h, token);
    const events = listCapacityEvents(h.db, hostId);
    for (let i = 0; i < 3; i++) await setCapacity(h, { enabled: true, target: 1 });
    await h.reconciler.tick();
    expect(listCapacityEvents(h.db, hostId)).toEqual(events);
    expect((await view(h)).runners).toHaveLength(1);
  });

  test("offers no route that sets the host's limit or creates a runner", async () => {
    const { h } = await ready();
    await setCapacity(h, { enabled: false, maxRunners: 8, localMax: 8 } as never);
    expect((await view(h)).capacity!.localMax).toBe(1);
    expect((await h.operator("POST", "/api/runners", {})).status).toBe(404);
  });
});

describe("changing settings or the pairing", () => {
  test("is refused while enabled, then while anything occupies a slot", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const [runner] = await bringUp(h, token);
    const hosts = [{ id: soleHost(h.db)!.id, name: "Build Mac" }];
    // What concerns every host names the hosts that are not drained; what concerns this host says it is not.
    const attempts = () =>
      [
        [h.operator("PUT", "/api/settings", { runnerImage: "ghcr.io/actions/actions-runner:2" }), { error: "hosts_not_drained", hosts }],
        [h.operator("PUT", "/api/github/repo", { repoId: 1 }), { error: "hosts_not_drained", hosts }],
        [h.operator("PUT", hostPath(h), { deploymentLabel: "other" }), { error: "host_not_drained" }],
      ] as const;
    const unpair = () => h.operator("DELETE", hostPath(h));
    const refusedAll = async () => {
      for (const [res, body] of attempts()) await refusedWith(res, 409, body);
    };
    await refusedAll();
    await refusedWith(unpair(), 409, { error: "capacity_enabled" });
    // The label of a host is no setting of the installation any more.
    await refusedWith(h.operator("PUT", "/api/settings", { deploymentLabel: "other" }), 400, { error: "invalid_request" });
    await setCapacity(h, { enabled: false });
    await h.reconciler.tick();
    await refusedAll();
    await refusedWith(unpair(), 409, { error: "runner_active" });
    await report(h, token, runner!.id, { type: "container_exited", exitCode: 137 });
    await refusedAll();
    await refusedWith(unpair(), 409, { error: "runner_active" });
    await report(h, token, runner!.id, { type: "cleanup", containerRemoved: true });
    for (const [res] of attempts()) expect((await res).status).toBe(200);
    expect((await view(h)).host).toMatchObject({ deploymentLabel: "other" });
    expect((await view(h)).settings.runnerImage).toBe("ghcr.io/actions/actions-runner:2");
    expect((await unpair()).status).toBe(200);
  });

  test("unpairing waits for every registration to be confirmed removed", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const [runner] = await bringUp(h, token);
    h.github.failing.add("deleteRunner");
    await report(h, token, runner!.id, { type: "container_exited", exitCode: 1 });
    await report(h, token, runner!.id, { type: "cleanup", containerRemoved: true });
    await setCapacity(h, { enabled: false });
    // The pass the change asked for is waited for, so that the replacement it withdraws is gone whatever else a pass does.
    await h.reconciler.tick();
    await refusedWith(h.operator("DELETE", hostPath(h)), 409, {
      error: "runner_active",
      message: expect.stringContaining(`registration of ${runner!.name}`),
    });
    // A Mac that has gone silent changes nothing about GitHub.
    h.clock.advance(61_000);
    await refusedWith(h.operator("DELETE", hostPath(h)), 409, { error: "runner_active" });
    h.github.failing.clear();
    await h.reconciler.tick();
    expect(h.github.runners.size).toBe(0);
    expect((await h.operator("DELETE", hostPath(h))).status).toBe(200);
  });

  test("a lost Mac with nothing left in GitHub can be unpaired, but only while it is silent", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const [runner] = await bringUp(h, token);
    await report(h, token, runner!.id, { type: "container_exited", exitCode: 1 });
    await setCapacity(h, { enabled: false });
    expect(h.github.runners.size).toBe(0);
    await refusedWith(h.operator("DELETE", hostPath(h)), 409, { error: "runner_active" });
    h.clock.advance(61_000);
    expect((await h.operator("DELETE", hostPath(h))).status).toBe(200);
  });

  test("silence excuses only the container: a started pool still blocks unpairing, and settings still wait for the host", async () => {
    const { h, token } = await ready();
    await enable(h, token);
    const [runner] = await bringUp(h, token);
    await report(h, token, runner!.id, { type: "container_exited", exitCode: 1 });
    expect(h.github.runners.size).toBe(0);
    h.clock.advance(61_000);
    await refusedWith(h.operator("DELETE", hostPath(h)), 409, { error: "capacity_enabled" });
    await setCapacity(h, { enabled: false });
    for (const res of [
      h.operator("PUT", "/api/settings", { runnerImage: "ghcr.io/actions/actions-runner:2" }),
      h.operator("PUT", "/api/github/repo", { repoId: 1 }),
    ]) {
      await refusedWith(res, 409, { error: "hosts_not_drained", hosts: [{ id: soleHost(h.db)!.id, name: "Build Mac" }] });
    }
    await refusedWith(h.operator("PUT", hostPath(h), { deploymentLabel: "other" }), 409, { error: "host_not_drained" });
    expect((await h.operator("DELETE", hostPath(h))).status).toBe(200);
  });

  test("a newly paired Mac inherits nothing", async () => {
    const { h, token } = await ready();
    await pollMac(h, token, 3);
    await setCapacity(h, { enabled: true, target: 3 });
    await setCapacity(h, { enabled: false });
    await h.operator("DELETE", hostPath(h));
    await pairHost(h);
    expect((await view(h)).capacity).toMatchObject({ enabled: false, target: 1, everEnabled: false, status: "stopped" });
  });
});

describe("GET /api/hosts/:hostId/evidence", () => {
  test("needs a paired host and an operator", async () => {
    const h = createHarness();
    await refusedWith(h.operator("GET", evidencePath(h)), 404, { error: "host_not_found" });
    expect((await h.app.request(evidencePath(h))).status).toBe(401);
  });

  test("is a redacted download of the pool, with the most containers present at once", async () => {
    const { h, token } = await ready();
    await enable(h, token, 2);
    const [a, b] = await bringUp(h, token, 2);
    h.clock.advance(1000);
    h.github.takeJob(a!.name);
    h.github.completeJob(a!.name);
    await report(h, token, a!.id, { type: "container_exited", exitCode: 0 });
    await report(h, token, a!.id, { type: "cleanup", containerRemoved: true });
    await h.reconciler.tick();
    await bringUp(h, token, 2);

    const res = await h.operator("GET", evidencePath(h));
    expect(res.headers.get("content-disposition")).toContain("attachment");
    const text = await res.text();
    const evidence = JSON.parse(text);
    expect(evidence.peakConcurrent).toBe(2);
    expect(evidence.runners.map((r: any) => r.name)).toContain(b!.name);
    expect(evidence.runners[0]).toMatchObject({ startCause: "fill", processExitCode: 0, job: { known: true, runId: 11, conclusion: "success" } });
    expect(evidence.capacityEvents.find((e: any) => e.type === "started").by).toBe("operator");
    for (const secret of ["alice", "octo/private-repo", token, "fake-jit-config", "/Users/someone", "c".repeat(64)]) {
      expect(text).not.toContain(secret);
    }
    const later = await h.json(h.operator("GET", `${evidencePath(h)}?since=${h.clock.time + 1}`));
    expect(later).toMatchObject({ peakConcurrent: 0, runners: [], capacityEvents: [] });
  });

  test("masks the repository in a failure of a runner that is older than the export", async () => {
    const { h, token } = await ready();
    await h.operator("PUT", "/api/settings", { runnerImage: "ghcr.io/octo/private-repo/runner:1" });
    await enable(h, token);
    const { runner } = await pollMac(h, token);
    h.clock.advance(1000);
    const since = h.clock.time;
    const facts = nativeFacts(runner.imageRef);
    facts.image = { ...facts.image, present: false, pullError: "no matching manifest" };
    await claim(h, token, runner, facts);
    const text = await (await h.operator("GET", `${evidencePath(h)}?since=${since}`)).text();
    expect(JSON.parse(text)).toMatchObject({ runners: [], capacityEvents: [{ type: "launch_backoff" }] });
    expect(text).toContain("ghcr.io/<owner>/<repo>/runner:1");
    expect(text).not.toContain("octo/private-repo");
  });
});
