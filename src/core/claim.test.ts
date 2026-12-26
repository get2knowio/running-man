import { describe, expect, test } from "bun:test";
import { claim, enable, pollMac, ready, reconcileMac, record, SESSION, setCapacity, startAndDeliver, view, type Harness } from "../../tests/support";
import { nativeFacts } from "../../shared/verification.fixtures";
import { listSecurityEvents } from "../db/events";

const kinds = (h: Harness) => listSecurityEvents(h.db).map((e) => e.kind);
const everythingStored = (h: Harness) =>
  ["runners", "runner_events", "security_events"].map((t) => JSON.stringify(h.db.query(`SELECT * FROM ${t}`).all())).join();

async function started() {
  const { h, token, hostId } = await ready();
  const runner = await startAndDeliver(h, token);
  return { h, token, hostId, runner };
}

describe("claim", () => {
  test("mints the registration once verification passes and never stores it", async () => {
    const { h, token, runner } = await started();
    const res = await claim(h, token, runner);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await h.json(res);
    expect(body).toEqual({
      jitConfig: `fake-jit-config-for-${runner.name}`,
      name: runner.name,
      imageId: "sha256:" + "a".repeat(64),
    });
    expect(h.github.jitCalls).toEqual([
      { repoFullName: "octo/private-repo", name: runner.name, labels: ["self-hosted", "linux", "ARM64", "docker-container", "running-man-mac"] },
    ]);
    expect(everythingStored(h)).not.toContain("fake-jit-config");
    expect(h.logs.join("\n")).not.toContain("fake-jit-config");
    const full = await record(h, runner.id);
    expect(full.runner).toMatchObject({ state: "starting", imageId: "sha256:" + "a".repeat(64) });
    expect(full.verification.verdict.pass).toBe(true);
    expect(full.verification.facts.host.chip).toBe("Apple M2");
    expect(JSON.stringify(full)).not.toContain("fake-jit-config");
    expect(full.events.map((e: any) => e.type)).toEqual(["requested", "verification_passed", "claimed"]);
  });

  test("makes no GitHub call when verification fails, and says why", async () => {
    const { h, token, runner } = await started();
    const facts = nativeFacts(runner.imageRef);
    facts.image.architecture = "amd64";
    const res = await claim(h, token, runner, facts);
    expect(res.status).toBe(422);
    const body = await h.json(res);
    expect(body.error).toBe("verification_failed");
    expect(body.reasons[0]).toMatchObject({ code: "image_not_arm64", check: "image", observed: "linux/amd64" });
    expect(h.github.jitCalls).toHaveLength(0);
    const after = (await record(h, runner.id)).runner;
    expect(after).toMatchObject({ state: "failed", containerRemoved: true, registrationRetired: true });
    expect(after.stateReason).toStartWith("image_not_arm64:");
    // The ticket is used up.
    expect((await claim(h, token, runner)).status).toBe(409);
  });

  test("decides from the facts, not a client verdict", async () => {
    const { h, token, runner } = await started();
    const res = await h.worker(
      `/runners/${runner.id}/claim`,
      { sessionId: SESSION, launchId: runner.launchId, verification: { pass: true, verdict: { pass: true } } },
      token
    );
    expect(res.status).toBe(422);
    expect(h.github.jitCalls).toHaveLength(0);
  });

  test("refuses facts measured for a different image", async () => {
    const { h, token, runner } = await started();
    const res = await claim(h, token, runner, nativeFacts("some/other:image"));
    expect(res.status).toBe(422);
    expect((await h.json(res)).reasons[0].code).toBe("check_incomplete");
    expect(h.github.jitCalls).toHaveLength(0);
  });

  test("refuses a second claim", async () => {
    const { h, token, runner } = await started();
    await claim(h, token, runner);
    const again = await claim(h, token, runner);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "launch_already_claimed" });
    expect(h.github.jitCalls).toHaveLength(1);
    expect(kinds(h)).toEqual(["claim_replayed"]);
  });

  test("only one of two simultaneous claims gets the registration", async () => {
    const { h, token, runner } = await started();
    const results = await Promise.all([claim(h, token, runner), claim(h, token, runner)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(h.github.jitCalls).toHaveLength(1);
  });

  test("refuses after 2 minutes and fails the runner", async () => {
    const { h, token, runner } = await started();
    h.clock.advance(2 * 60 * 1000);
    const res = await claim(h, token, runner);
    expect(res.status).toBe(410);
    expect(await res.json()).toMatchObject({ error: "launch_expired" });
    expect((await record(h, runner.id)).runner.stateReason).toStartWith("launch_expired");
    expect(h.github.jitCalls).toHaveLength(0);
    expect(kinds(h)).toEqual(["claim_expired"]);
  });

  test("refuses a runner that belongs to another host", async () => {
    const { h, token, runner } = await started();
    h.db.run(
      `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, paired_at, paired_by, revoked_at)
       VALUES ('host_other', 'm', 'h', 'm', 'c', 'o', 'arm64', '1', 1, 'op', 2)`
    );
    h.db.run("UPDATE runners SET host_id = 'host_other'");
    const res = await claim(h, token, runner);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "wrong_host" });
    expect(h.github.jitCalls).toHaveLength(0);
    expect(kinds(h)).toEqual(["claim_wrong_host"]);
  });

  test("refuses unknown runners and tickets, recording each", async () => {
    const { h, token, runner } = await started();
    expect((await claim(h, token, { ...runner, id: "rnr_missing" })).status).toBe(404);
    expect((await claim(h, token, { ...runner, launchId: "guess" })).status).toBe(404);
    expect(kinds(h)).toEqual(["claim_wrong_host", "claim_replayed"]);
    expect((await claim(h, token, runner)).status).toBe(200);
  });

  test("fails the runner when GitHub does not issue a registration", async () => {
    const { h, token, runner } = await started();
    h.github.failing.add("generateJitConfig");
    const res = await claim(h, token, runner);
    expect(res.status).toBe(502);
    const { runner: ended } = await record(h, runner.id);
    expect(ended.stateReason).toStartWith("github_unavailable");
    // No configuration was handed out, so there is no container to confirm gone.
    expect(ended.containerRemoved).toBe(true);
  });

  describe("looks at the repository again", () => {
    test("and registers nothing once it is public, which then holds the pool", async () => {
      const { h, token } = await ready();
      await enable(h, token);
      const { runner } = await pollMac(h, token);
      let asked = 0;
      const getRepo = h.github.getRepo.bind(h.github);
      h.github.getRepo = (id) => (asked++, getRepo(id));
      // Within the minute for which the pool relies on its last answer.
      h.github.repos[0]!.private = false;
      const res = await claim(h, token, runner);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: "repo_not_private" });
      expect(asked).toBe(1);
      expect(h.github.jitCalls).toHaveLength(0);
      const { runner: ended } = await record(h, runner.id);
      expect(ended).toMatchObject({ state: "failed", containerRemoved: true, registrationRetired: true });
      expect(ended.stateReason).toStartWith("repo_not_private:");
      expect(ended.whatToDo).toBeTruthy();
      h.clock.advance(15_000);
      await pollMac(h, token);
      await h.reconciler.tick();
      expect((await view(h)).runners).toEqual([]);
      expect((await view(h)).github.accessOk).toBe(false);
    });

    test("and asks once per launch when all is well", async () => {
      const { h, token, runner } = await started();
      let asked = 0;
      const getRepo = h.github.getRepo.bind(h.github);
      h.github.getRepo = (id) => (asked++, getRepo(id));
      expect((await claim(h, token, runner)).status).toBe(200);
      expect(asked).toBe(1);
    });

    test("and never registers with another repository that took the old name", async () => {
      const { h, token } = await ready();
      await enable(h, token);
      const { runner } = await pollMac(h, token);
      h.github.repos[0]!.fullName = "octo/renamed";
      h.github.repos.push({ id: 3, fullName: "octo/private-repo", private: true });
      const res = await claim(h, token, runner);
      expect(await res.json()).toMatchObject({ error: "repo_renamed" });
      expect(h.github.jitCalls).toHaveLength(0);
      h.clock.advance(10_000);
      await pollMac(h, token);
      await h.reconciler.tick();
      const next = await pollMac(h, token);
      expect((await claim(h, token, next.runner)).status).toBe(200);
      expect(h.github.jitCalls.map((call) => call.repoFullName)).toEqual(["octo/renamed"]);
    });

    test("and registers nothing when it is out of reach or GitHub does not answer", async () => {
      const gone = await started();
      gone.h.github.repos = [];
      expect(await (await claim(gone.h, gone.token, gone.runner)).json()).toMatchObject({ error: "runner_access_missing" });
      const silent = await started();
      silent.h.github.failing.add("getRepo");
      expect((await claim(silent.h, silent.token, silent.runner)).status).toBe(502);
      for (const { h, runner } of [gone, silent]) {
        expect(h.github.jitCalls).toHaveLength(0);
        expect((await record(h, runner.id)).runner).toMatchObject({ state: "failed", containerRemoved: true, registrationRetired: true });
      }
    });

    test.each([
      ["stopped", "failed", "stopped_before_start"],
      ["drained", "finished", "retired_before_start"],
    ])("and registers nothing for a runner %s meanwhile", async (how, state, reason) => {
      const { h, token } = await ready();
      await enable(h, token);
      const { runner } = await pollMac(h, token);
      const getRepo = h.github.getRepo.bind(h.github);
      h.github.getRepo = async (id) => {
        h.github.getRepo = getRepo;
        if (how === "stopped") await h.operator("POST", `/api/runners/${runner.id}/stop`, {});
        else {
          await setCapacity(h, { enabled: false });
          await h.reconciler.tick();
        }
        return getRepo(id);
      };
      expect((await claim(h, token, runner)).status).toBe(410);
      expect(h.github.jitCalls).toHaveLength(0);
      const { runner: ended } = await record(h, runner.id);
      expect(ended).toMatchObject({ state, containerRemoved: true, registrationRetired: true });
      expect(ended.stateReason).toStartWith(reason);
    });
  });

  test("retires a registration whose answer never arrived", async () => {
    const { h, token, runner } = await started();
    const generate = h.github.generateJitConfig.bind(h.github);
    h.github.generateJitConfig = async (...args) => {
      await generate(...args);
      throw new Error("socket hang up");
    };
    h.github.failing.add("deleteRunner");
    expect((await claim(h, token, runner)).status).toBe(502);
    expect((await record(h, runner.id)).runner).toMatchObject({ state: "failed", registrationRetired: false });
    h.github.failing.clear();
    await h.operator("POST", `/api/runners/${runner.id}/cleanup`, {});
    expect((await record(h, runner.id)).runner.registrationRetired).toBe(true);
    expect(h.github.runners.size).toBe(0);
  });
});

describe("the launch gate at the claim", () => {
  test("refuses a launch kept across a reconciliation until the preflight has passed again", async () => {
    const { h, token, runner } = await started();
    // The same worker process reconciles with the launch in progress; its facts may be older than that.
    h.clock.advance(1000);
    await reconcileMac(h, token, { launching: [runner.id] });
    expect((await record(h, runner.id)).runner.state).toBe("verifying");
    const res = await claim(h, token, runner);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "reconcile_required" });
    expect(h.github.jitCalls).toHaveLength(0);
    const after = (await record(h, runner.id)).runner;
    expect(after).toMatchObject({ state: "failed", containerRemoved: true, registrationRetired: true });
    expect(after.stateReason).toStartWith("launch_abandoned:");
  });

  test("refuses a worker that is too old to reconcile", async () => {
    const { h, token, runner } = await started();
    await h.worker("/poll", { workerVersion: "0.3.0" }, token);
    expect((await claim(h, token, runner)).status).toBe(409);
    expect(h.github.jitCalls).toHaveLength(0);
  });
});
