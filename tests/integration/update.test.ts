/**
 * Updating a host's worker from the dashboard (009 increment B), as the server sees it. The hosts are stand-in
 * workers that say what a worker says and do what they are told; nothing here is a real machine, engine or GitHub.
 * What the worker itself does with an instruction is in worker/lifecycle/remote.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { SCRIPT_ASSET, WORKER_ASSETS } from "../../shared/release";
import type { HostView, Snapshot, UpdatePlan } from "../../shared/snapshot";
import { PREPARE_DEADLINE_MS, REMOTE_UPDATE, RETURN_DEADLINE_MS } from "../../shared/update";
import { VERSION } from "../../shared/version";
import { launchGate } from "../../src/core/reconcile";
import { CANCEL_FOR_MS, UPDATE_RESEND_MS } from "../../src/core/update";
import { listHostEvents } from "../../src/db/host-events";
import { getHost } from "../../src/db/hosts";
import { bringUp, createHarness, enable, record, report } from "../support";
import { ASSET, ask, BEHIND, capacityRows, comesBack, contact, fleet, prepared, refusal, rows, say, shown, snapshot, STATED, StandUpdater, sumOf, updateEvents, type Stand } from "./update-support";

describe("a worker that cannot be updated from here", () => {
  test("is never sent the instruction, and the dashboard says why with the one line to run on the machine", async () => {
    const { h, hosts } = await fleet([
      { kind: "linux-x64", version: "0.7.0", install: null },
      { kind: "mac", version: "0.7.0", install: null },
      { kind: "linux-x64", version: "0.8.3", install: { layout: "managed", service: "managed", asset: "running-man-worker-linux-x64", selfUpdate: true } },
      { kind: "linux-arm64", install: { layout: "manual", service: "none", selfUpdate: false, reason: "layout_not_managed" } },
      { kind: "linux-x64", install: { layout: "managed", service: "managed", asset: "running-man-worker-linux-x64", selfUpdate: false, reason: "program_not_writable", ...STATED.linux } },
      // The same, from a worker that says neither where it is nor as whom, and one whose account is not a word a shell would take as one.
      { kind: "linux-x64", install: { layout: "managed", service: "managed", asset: "running-man-worker-linux-x64", selfUpdate: false, reason: "program_not_writable" } },
      { kind: "linux-x64", install: { layout: "managed", service: "managed", asset: "running-man-worker-linux-x64", selfUpdate: false, reason: "program_not_writable", account: "x; rm -rf /", root: "/opt/$(reboot)" } },
      { kind: "mac", install: { layout: "managed", service: "managed", asset: "running-man-worker", selfUpdate: false, reason: "program_not_writable", ...STATED.mac } },
    ]);
    const views = await Promise.all(hosts.map((host) => shown(h, host)));
    expect(views.map((view) => [view.worker.relation, view.worker.selfUpdate.able, view.worker.selfUpdate.able ? null : view.worker.selfUpdate.reason])).toEqual([
      ["behind", false, "worker_too_old"],
      ["behind", false, "worker_too_old"],
      ["behind", false, "not_from_dashboard"],
      ["behind", false, "layout_not_managed"],
      ["behind", false, "program_not_writable"],
      ["behind", false, "program_not_writable"],
      ["behind", false, "program_not_writable"],
      ["behind", false, "program_not_writable"],
    ]);
    const line = (view: HostView) => (view.worker.selfUpdate.able ? null : view.worker.selfUpdate.byHand)!;
    const said = (view: HostView) => (view.worker.selfUpdate as { message: string }).message;
    // A worker before 0.8.0 has no update command at all: the setup line, which keeps the pairing and holds no code.
    expect((views[0]!.worker.selfUpdate as { message: string }).message).toContain("too old to be updated from here");
    expect(line(views[0]!)).toContain(`https://github.com/get2knowio/running-man/releases/download/v${VERSION}/install.sh`);
    expect(line(views[0]!)).toContain("sha256sum -c -");
    expect(line(views[0]!)).not.toContain("RUNNING_MAN_PAIR");
    expect(line(views[1]!)).toContain("shasum -a 256 -c -");
    // One that has the command but does not take it from here: typed once on the machine, as the worker's own user.
    // A worker that does not report `remoteUpdate` (0.8.0 up to the release before this one) does not say which account that is, and none is assumed: the command alone, and the sentence says as whom.
    expect(line(views[2]!)).toBe(`running-man-worker update --to ${VERSION}`);
    expect(said(views[2]!)).toContain("Run it as the account the worker runs as, not as yourself");
    // One that lacks a right is given none: an administrator's one line, and no advice to loosen anything.
    // What a host reports is the host's word, and the line is one an administrator runs with sudo: a directory that is not
    // the one a managed install has is never put into it. The sentence says what to do, and that it was said, not missing.
    expect(views[4]!.worker.selfUpdate).toMatchObject({ byHand: null });
    expect(said(views[4]!)).toContain("given none");
    expect(said(views[4]!)).not.toContain("does not say");
    expect(said(views[4]!)).toContain("reports where it is installed in a form that is not put into a command here");
    expect(said(views[4]!)).toContain("give the directory it is installed in to the account the worker runs as");
    expect(JSON.stringify(views[4]!.worker.selfUpdate)).not.toContain("/srv/runner host");
    // Stated by neither, or stated as something that is not a name and a path: no line is made up, and the sentence says what to do.
    for (const view of [views[5]!, views[6]!]) {
      expect(view.worker.selfUpdate).toMatchObject({ byHand: null });
      expect(said(view)).toContain("give the directory it is installed in to the account the worker runs as");
    }
    expect(line(views[7]!)).toBe(`sudo chown -R "$(id -un)" '/Users/ci/Library/Application Support/running-man'`);
    for (const view of views) expect(JSON.stringify(view.worker.selfUpdate)).not.toMatch(/running-man:|-u running-man|\/opt\/running-man|reboot|rm -rf/);
    for (const host of hosts) {
      const answered = await ask(h, host);
      const body = (await answered.json()) as { error: string; byHand: string; reason: string };
      expect([answered.status, body.error]).toEqual([409, "cannot_update"]);
      expect(body.byHand).toBe(line(views[hosts.indexOf(host)]!));
    }
    expect(rows(h)).toBe(0);
    // Whatever is asked, however long: no poll of any of them is answered with `update`.
    const answers: string[] = [];
    for (let round = 0; round < 5; round++) {
      for (const host of hosts) answers.push((await contact(h, host)).command);
      await h.reconciler.tick();
      h.clock.advance(60_000);
    }
    expect(new Set(answers)).toEqual(new Set(["none"]));
    // "Update all" has nothing it may start, and lists each with its reason.
    const plan = (await h.json(h.operator("GET", "/api/updates/plan"))) as UpdatePlan;
    expect(plan.order).toEqual([]);
    expect(plan.skipped.map((entry) => entry.reason)).toEqual(["worker_too_old", "worker_too_old", "not_from_dashboard", "layout_not_managed", "program_not_writable", "program_not_writable", "program_not_writable", "program_not_writable"]);
    expect(await refusal(h.operator("POST", "/api/updates", { confirm: true }))).toEqual([409, "nothing_to_update"]);
  });

  test("a server that was not built from a release has no checksum to state, so it asks nothing and says what to run", async () => {
    const { h, hosts } = await fleet(["linux-x64"], { manifest: false });
    const view = await shown(h, hosts[0]!);
    expect(view.worker.selfUpdate).toMatchObject({ able: false, reason: "no_checksum", byHand: `sudo -u svc-ci running-man-worker update --to ${VERSION}` });
    expect(await refusal(ask(h, hosts[0]!))).toEqual([409, "cannot_update"]);
    expect((await contact(h, hosts[0]!)).command).toBe("none");
  });

  test("a built-in host moves with the server", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    h.db.run("UPDATE hosts SET kind = 'built_in' WHERE id = ?", [hosts[0]!.hostId]);
    expect(await refusal(ask(h, hosts[0]!))).toEqual([409, "use_deployment"]);
    expect((await shown(h, hosts[0]!)).worker.selfUpdate).toMatchObject({ able: false, reason: "built_in", byHand: null });
  });
});

for (const kind of ["linux-x64", "mac"] as const) {
  describe(`one host (${kind}) updated from the dashboard`, () => {
    test("asked by an operator, it is told a version and its own asset's checksum and nothing else; prepared, told to switch with no runner; back on the new version, done", async () => {
      const { h, hosts } = await fleet([kind]);
      const host = hosts[0]!;
      const capacity = capacityRows(h, host);
      expect((await shown(h, host)).worker).toMatchObject({ version: BEHIND, relation: "behind", selfUpdate: { able: true }, install: { layout: "managed", service: "managed" }, update: null });

      const asked = await ask(h, host);
      expect(asked.status).toBe(202);
      const { updateId, targetVersion, state } = (await asked.json()) as { updateId: string; targetVersion: string; state: string };
      expect([targetVersion, state]).toEqual([VERSION, "requested"]);
      expect((await shown(h, host)).worker.update).toMatchObject({ id: updateId, state: "requested", requestedBy: "alice", fromVersion: BEHIND, targetVersion: VERSION, canCancel: true });

      const sent = await contact(h, host);
      // The whole of what the host is told. No address, no file name, no program, no script.
      expect(sent).toEqual({ command: "update", updateId, action: "prepare", version: VERSION, sha256: sumOf(ASSET[kind]) });
      expect((await shown(h, host)).worker.update).toMatchObject({ state: "preparing", phase: null });
      // Not sent a second time while the host is known to be at it.
      expect(await say(h, host, updateId, { type: "progress", phase: "fetching" })).toBe(200);
      expect((await contact(h, host)).command).toBe("none");
      expect((await shown(h, host)).worker.update).toMatchObject({ state: "preparing", phase: "fetching" });
      expect(await say(h, host, updateId, { type: "progress", phase: "verifying" })).toBe(200);
      expect((await shown(h, host)).worker.update!.phase).toBe("verifying");
      // While it prepares it is not held: it could be given something to start.
      expect(launchGate(h.core, getHost(h.db, host.hostId)!)).toBeNull();
      expect(await say(h, host, updateId, { type: "prepared" })).toBe(200);
      expect((await shown(h, host)).worker.update).toMatchObject({ state: "waiting", runners: 0 });

      // It reports no runner, and the server knows of none: now, and only now, `apply`.
      expect(await contact(h, host)).toEqual({ command: "update", updateId, action: "apply", version: VERSION, sha256: sumOf(ASSET[kind]) });
      expect(launchGate(h.core, getHost(h.db, host.hostId)!)).toBe("updating");
      expect(await say(h, host, updateId, { type: "progress", phase: "installing" })).toBe(200);
      expect(await say(h, host, updateId, { type: "progress", phase: "restarting" })).toBe(200);
      const switching = (await shown(h, host)).worker.update!;
      expect(switching).toMatchObject({ state: "applying", phase: "restarting", canCancel: false, returnBy: switching.since + RETURN_DEADLINE_MS });

      expect((await comesBack(h, host)).command).not.toBe("update");
      expect(await say(h, host, updateId, { type: "confirmed", version: VERSION })).toBe(200);
      const after = await shown(h, host);
      expect(after.worker).toMatchObject({ version: VERSION, relation: "same", match: true, update: { state: "done", canDismiss: true } });
      expect(launchGate(h.core, getHost(h.db, host.hostId)!)).toBeNull();
      // Who asked for which update, and how it went, is kept with the host.
      expect(updateEvents(h, host)).toEqual(["update_requested", "update_prepared", "update_applying", "update_done"]);
      expect(listHostEvents(h.db, host.hostId).find((event) => event.type === "update_requested")!.detail).toMatchObject({ by: "alice", from: BEHIND, to: VERSION, updateId });
      // The operator's desired state was never written.
      expect(capacityRows(h, host)).toBe(capacity);
      // Seen, it goes from the row; the record stays.
      expect((await h.operator("POST", `/api/hosts/${host.hostId}/update/dismiss`)).status).toBe(200);
      expect((await shown(h, host)).worker.update).toBeNull();
      expect(rows(h)).toBe(1);
    });
  });
}

describe("no runner is lost to an update", () => {
  /** One host that keeps two runners: one with a job, one idle. */
  async function busyHost() {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    await enable(h, host.token, 2, 2, host.hostId);
    const up = await bringUp(h, host.token, 2);
    const [busy, idle] = up as [(typeof up)[number], (typeof up)[number]];
    h.github.takeJob(busy.name);
    await h.reconciler.tick();
    expect((await record(h, busy.id)).runner.state).toBe("busy");
    // (The helpers above poll as a plain worker; this contact says again how this one is installed, as every real poll does.)
    await contact(h, host, up.map((runner) => runner.id));
    return { h, host, busy, idle, ids: up.map((runner) => runner.id) };
  }

  test("it waits for the host's runners: prepared, it serves on, nothing is stopped or withdrawn, and it is not told to switch", async () => {
    const { h, host, busy, idle, ids } = await busyHost();
    const capacity = capacityRows(h, host);
    expect((await ask(h, host)).status).toBe(202);
    await prepared(h, host, ids);
    const answers: string[] = [];
    for (let round = 0; round < 6; round++) {
      answers.push((await contact(h, host, ids)).command);
      await h.reconciler.tick();
      h.clock.advance(20_000);
    }
    expect(new Set(answers)).toEqual(new Set(["none"]));
    expect((await record(h, busy.id)).runner.state).toBe("busy");
    expect((await record(h, idle.id)).runner).toMatchObject({ state: "waiting", retireReason: null });
    const update = (await shown(h, host)).worker.update!;
    expect(update).toMatchObject({ state: "waiting", runners: 2, hold: false, canHold: true, canCancel: true });
    expect(update.waitingFor).toEqual([{ runnerName: busy.name, jobUrl: expect.stringContaining("/actions/runs/") }]);
    expect(launchGate(h.core, getHost(h.db, host.hostId)!)).toBeNull();
    expect(capacityRows(h, host)).toBe(capacity);
  });

  test("drain, then update: nothing new starts, the idle runner is withdrawn, the job finishes, then it switches — and what the operator wanted resumes", async () => {
    const { h, host, busy, idle, ids } = await busyHost();
    const capacity = capacityRows(h, host);
    expect((await ask(h, host)).status).toBe(202);
    const { updateId } = await prepared(h, host, ids);
    expect((await h.operator("POST", `/api/hosts/${host.hostId}/update/hold`)).status).toBe(200);
    await h.reconciler.tick();
    expect(launchGate(h.core, getHost(h.db, host.hostId)!)).toBe("updating");
    expect((await shown(h, host)).worker.update).toMatchObject({ state: "waiting", hold: true, canHold: false });
    // The idle one is withdrawn the way a drain withdraws it; the busy one is told nothing.
    expect(await contact(h, host, ids)).toEqual({ command: "retire", runnerId: idle.id });
    expect((await record(h, idle.id)).runner.retireReason).toBe("host_updating");
    await report(h, host.token, idle.id, { type: "container_exited", exitCode: 0 });
    await report(h, host.token, idle.id, { type: "cleanup", containerRemoved: true });
    const jit = h.github.jitCalls.length;
    for (let round = 0; round < 4; round++) {
      // Still a runner with a job: no `apply`, no `stop`, and nothing started in the freed slot.
      expect((await contact(h, host, [busy.id])).command).toBe("none");
      await h.reconciler.tick();
      h.clock.advance(20_000);
    }
    expect((await record(h, busy.id)).runner.state).toBe("busy");
    expect(h.github.jitCalls).toHaveLength(jit);
    expect((await shown(h, host)).offerings[0]!.capacity!.hold!.reason).toContain(`Draining for an update of this host's worker to ${VERSION}`);
    expect((await shown(h, host)).worker.update).toMatchObject({ runners: 1, waitingFor: [{ runnerName: busy.name }] });
    // What the operator asked for is as it was, throughout.
    expect(capacityRows(h, host)).toBe(capacity);

    // The job ends its own way.
    h.github.completeJob(busy.name);
    await report(h, host.token, busy.id, { type: "container_exited", exitCode: 0 });
    await report(h, host.token, busy.id, { type: "cleanup", containerRemoved: true });
    await h.reconciler.tick();
    expect(h.github.jitCalls).toHaveLength(jit);
    expect(await contact(h, host)).toMatchObject({ command: "update", action: "apply", updateId });
    await comesBack(h, host);
    expect((await shown(h, host)).worker.update).toMatchObject({ state: "done" });
    // Released: the two runners the operator wants are started again.
    await h.reconciler.tick();
    expect((await bringUp(h, host.token, 2)).length).toBe(2);
    expect(capacityRows(h, host)).toBe(capacity);
  });

  test("a host that finds a runner the server did not know of refuses, and it waits again", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    await ask(h, host);
    const { updateId } = await prepared(h, host);
    expect(await contact(h, host)).toMatchObject({ action: "apply" });
    expect(await say(h, host, updateId, { type: "apply_refused", code: "busy", runners: 1 })).toBe(200);
    expect((await shown(h, host)).worker.update).toMatchObject({ state: "waiting", notYet: expect.stringContaining("the worker answered that this host holds 1 runner this server does not list") });
    // Asked again after a while, not at every contact: a host that holds something for minutes is not told hundreds of times.
    expect((await contact(h, host)).command).toBe("none");
    h.clock.advance(UPDATE_RESEND_MS - 1);
    expect((await contact(h, host)).command).toBe("none");
    h.clock.advance(1);
    expect(await contact(h, host)).toMatchObject({ action: "apply" });
    expect(updateEvents(h, host).filter((type) => type === "update_applying")).toHaveLength(2);
    // And one that cannot tell what it holds is said as that.
    expect(await say(h, host, updateId, { type: "apply_refused", code: "busy" })).toBe(200);
    expect((await shown(h, host)).worker.update).toMatchObject({ state: "waiting", notYet: expect.stringContaining("cannot tell what this host holds") });
  });
});

describe("an update that does not go through", () => {
  test("a checksum that does not match: nothing was installed, the host was never held, and the row says why until it is dismissed", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    await ask(h, host);
    const sent = await contact(h, host);
    expect(await say(h, host, sent.updateId, { type: "prepare_failed", code: "server_checksum_mismatch", detail: "running-man-worker-linux-x64 of v9 is not the one this server was built with." })).toBe(200);
    const view = (await shown(h, host)).worker;
    expect(view.update).toMatchObject({ state: "failed", code: "server_checksum_mismatch", canDismiss: true, canCancel: false });
    expect(view.update!.message).toContain("not the one this server was built with. Nothing was installed.");
    expect(launchGate(h.core, getHost(h.db, host.hostId)!)).toBeNull();
    expect(updateEvents(h, host)).toEqual(["update_requested", "update_failed"]);
    // It can be asked again at once.
    expect((await ask(h, host)).status).toBe(202);
  });

  test("a host ahead of the server is taken back only when that is asked for as such; a worker that refuses is believed", async () => {
    const { h, hosts } = await fleet([{ kind: "linux-x64", version: "0.99.0" }]);
    const host = hosts[0]!;
    expect((await shown(h, host)).worker.relation).toBe("ahead");
    expect(await refusal(ask(h, host))).toEqual([409, "downgrade_not_confirmed"]);
    expect(rows(h)).toBe(0);
    expect((await ask(h, host, { confirm: true, downgrade: true })).status).toBe(202);
    const sent = await contact(h, host);
    expect(sent).toEqual({ command: "update", updateId: sent.updateId, action: "prepare", version: VERSION, sha256: sumOf(ASSET["linux-x64"]), downgrade: true });
    expect(await say(h, host, sent.updateId, { type: "prepare_failed", code: "downgrade_refused" })).toBe(200);
    expect((await shown(h, host)).worker.update).toMatchObject({ state: "failed", message: expect.stringContaining("older version") });
    // "Update all" never takes a host back.
    const plan = (await h.json(h.operator("GET", "/api/updates/plan"))) as UpdatePlan;
    expect([plan.order, plan.skipped.map((entry) => entry.reason)]).toEqual([[], ["ahead"]]);
  });

  test("a worker that does not come back: shown after fifteen minutes with what to look at, held until it is heard of or given up on", async () => {
    const { h, hosts } = await fleet(["linux-x64", "mac"]);
    for (const host of hosts) {
      await ask(h, host);
      await prepared(h, host);
      expect(await contact(h, host)).toMatchObject({ action: "apply" });
    }
    h.clock.advance(RETURN_DEADLINE_MS - 1);
    await h.reconciler.tick();
    expect((await shown(h, hosts[0]!)).worker.update).toMatchObject({ state: "applying" });
    h.clock.advance(1);
    await h.reconciler.tick();
    const [linux, mac] = [(await shown(h, hosts[0]!)).worker.update!, (await shown(h, hosts[1]!)).worker.update!];
    expect(linux).toMatchObject({ state: "not_returned", canDismiss: true, canCancel: false });
    expect(linux.message).toContain("did not come back within 15 minutes");
    expect(linux.advice).toContain("as the account the worker runs as (`sudo -u svc-ci` before it): `running-man-worker update status`");
    expect(linux.advice).toContain("The previous version is kept on the machine");
    expect(mac.advice).toContain("running-man-worker service status");
    // The previous version came up again on both. Until that is known, nothing is started on either.
    for (const host of hosts) {
      await contact(h, host);
      expect(launchGate(h.core, getHost(h.db, host.hostId)!)).toBe("updating");
    }
    // One says so.
    expect(await say(h, hosts[0]!, linux.id, { type: "rolled_back", cause: "did_not_start", from: VERSION, to: BEHIND })).toBe(200);
    expect((await shown(h, hosts[0]!)).worker.update).toMatchObject({ state: "rolled_back", code: "did_not_start", message: expect.stringContaining("the previous version was put back") });
    expect(launchGate(h.core, getHost(h.db, hosts[0]!.hostId)!)).toBeNull();
    // The other is given up on by the operator: no longer held, and the record says how it ended.
    expect((await h.operator("POST", `/api/hosts/${hosts[1]!.hostId}/update/dismiss`)).status).toBe(200);
    expect((await shown(h, hosts[1]!)).worker.update).toBeNull();
    expect(updateEvents(h, hosts[1]!)).toEqual(["update_requested", "update_prepared", "update_applying", "update_not_returned", "update_failed"]);
    expect(launchGate(h.core, getHost(h.db, hosts[1]!.hostId)!)).toBeNull();
  });

  test("a worker that comes back late on the new version is done all the same", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    await ask(h, host);
    await prepared(h, host);
    await contact(h, host);
    h.clock.advance(RETURN_DEADLINE_MS);
    await h.reconciler.tick();
    expect((await shown(h, host)).worker.update!.state).toBe("not_returned");
    await comesBack(h, host);
    expect((await shown(h, host)).worker.update!.state).toBe("done");
  });

  test("an instruction that never arrives is sent again; a host that never prepares fails after fifteen minutes without ever having been held", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    await ask(h, host);
    expect(await contact(h, host)).toMatchObject({ action: "prepare" });
    expect((await contact(h, host)).command).toBe("none");
    h.clock.advance(UPDATE_RESEND_MS);
    expect(await contact(h, host)).toMatchObject({ action: "prepare" });
    h.clock.advance(PREPARE_DEADLINE_MS);
    await contact(h, host);
    await h.reconciler.tick();
    expect((await shown(h, host)).worker.update).toMatchObject({ state: "failed", code: "prepare_timeout" });
    expect(updateEvents(h, host)).toEqual(["update_requested", "update_failed"]);
  });

  test("a host that had prepared and no longer has it is told to fetch it again, once; without it a second time it fails cleanly, says what is true, and can be asked again", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    const worker = new StandUpdater(h, host);
    await ask(h, host);
    expect(await worker.take(await contact(h, host))).toEqual(["progress:fetching", "progress:verifying", "prepared"]);
    // Something on the machine took what it had staged (a command typed there): the worker finds out when it is told to switch.
    worker.loseStaging();
    expect(await worker.take(await contact(h, host))).toEqual(["apply_refused:not_prepared"]);
    expect((await shown(h, host)).worker.update).toMatchObject({ state: "requested", again: true, message: null });
    expect(await worker.take(await contact(h, host))).toEqual(["progress:fetching", "progress:verifying", "prepared"]);
    expect(worker.fetches).toHaveLength(2);
    // Gone again: it is not told a third time.
    worker.loseStaging();
    expect(await worker.take(await contact(h, host))).toEqual(["apply_refused:not_prepared"]);
    const update = (await shown(h, host)).worker.update!;
    expect(update).toMatchObject({ state: "failed", code: "not_prepared" });
    expect(update.message).toContain("Nothing was switched and nothing was installed");
    expect(update.message).toContain("Ask again");
    // Nothing was switched, and nothing says that anything was put back.
    expect(update.message).not.toContain("put back");
    expect(updateEvents(h, host)).toEqual(["update_requested", "update_prepared", "update_applying", "update_prepare_again", "update_prepared", "update_applying", "update_failed"]);
    expect((await contact(h, host)).command).toBe("none");
    expect((await ask(h, host)).status).toBe(202);
  });

  test("unpairing or revoking the host ends its update", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    await ask(h, host);
    await prepared(h, host);
    expect((await h.operator("POST", `/api/hosts/${host.hostId}/revoke`, { confirm: true })).status).toBe(200);
    await h.reconciler.tick();
    expect(h.db.query("SELECT state, code FROM host_updates").all()).toEqual([{ state: "cancelled", code: "host_removed" }]);
  });
});

describe("cancelling", () => {
  test("before it starts: the host is never told of it", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    expect((await ask(h, host)).status).toBe(202);
    expect((await h.operator("POST", `/api/hosts/${host.hostId}/update/cancel`)).status).toBe(200);
    expect((await shown(h, host)).worker.update).toMatchObject({ state: "cancelled", canDismiss: true });
    const answers: string[] = [];
    for (let round = 0; round < 4; round++) {
      answers.push((await contact(h, host)).command);
      h.clock.advance(UPDATE_RESEND_MS);
    }
    expect(new Set(answers)).toEqual(new Set(["none"]));
    expect(updateEvents(h, host)).toEqual(["update_requested", "update_cancelled"]);
    expect(listHostEvents(h.db, host.hostId).at(-1)!.detail).toMatchObject({ by: "alice" });
  });

  test("after it prepared: serving resumes at once, the host is told to drop what it fetched, and stops being told once it says so", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    await ask(h, host, { confirm: true, hold: true });
    const { updateId } = await prepared(h, host, ["rnr_unknown"]);
    expect(launchGate(h.core, getHost(h.db, host.hostId)!)).toBe("updating");
    expect((await h.operator("POST", `/api/hosts/${host.hostId}/update/cancel`)).status).toBe(200);
    expect(launchGate(h.core, getHost(h.db, host.hostId)!)).toBeNull();
    expect(await contact(h, host)).toMatchObject({ command: "update", action: "cancel", updateId });
    expect(await say(h, host, updateId, { type: "cancelled" })).toBe(200);
    h.clock.advance(UPDATE_RESEND_MS);
    expect((await contact(h, host)).command).toBe("none");
    expect((await shown(h, host)).worker.update!.state).toBe("cancelled");
  });

  test("a server started again between the cancel and the worker's next contact still tells it: what is owed is in the database", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    await ask(h, host);
    const { updateId } = await prepared(h, host, ["rnr_unknown"]);
    expect((await h.operator("POST", `/api/hosts/${host.hostId}/update/cancel`)).status).toBe(200);
    // Nothing in memory survives this: the same database, another server.
    const again = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false, env: { RELEASE_MANIFEST: h.core.config.releaseManifest } });
    expect(await contact(again, host)).toMatchObject({ command: "update", action: "cancel", updateId });
    // Told again until it answers, at the pace of any instruction.
    expect((await contact(again, host)).command).toBe("none");
    again.clock.advance(UPDATE_RESEND_MS);
    expect(await contact(again, host)).toMatchObject({ action: "cancel", updateId });
    expect(await say(again, host, updateId, { type: "cancelled" })).toBe(200);
    again.clock.advance(UPDATE_RESEND_MS);
    expect((await contact(again, host)).command).toBe("none");
    expect((await shown(again, host)).worker.update!.state).toBe("cancelled");
  });

  test("a new request replaces what is owed: the worker hears the new prepare, and the old cancel is not sent after it", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    await ask(h, host);
    await prepared(h, host, ["rnr_unknown"]);
    await h.operator("POST", `/api/hosts/${host.hostId}/update/cancel`);
    expect((await ask(h, host)).status).toBe(202);
    const sent = await contact(h, host);
    expect(sent).toMatchObject({ action: "prepare" });
    await say(h, host, sent.updateId, { type: "prepare_failed", code: "download_failed" });
    h.clock.advance(UPDATE_RESEND_MS);
    expect((await contact(h, host)).command).toBe("none");
  });

  test("a worker that never says it dropped it is told for ten minutes and then left", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    await ask(h, host);
    await prepared(h, host, ["rnr_unknown"]);
    await h.operator("POST", `/api/hosts/${host.hostId}/update/cancel`);
    h.clock.advance(CANCEL_FOR_MS - 1);
    expect(await contact(h, host)).toMatchObject({ action: "cancel" });
    for (let round = 0; round < 3; round++) {
      h.clock.advance(UPDATE_RESEND_MS);
      expect((await contact(h, host)).command).toBe("none");
    }
  });

  test("once the host was told to switch it is too late: it comes back or puts the previous version back by itself", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    await ask(h, host);
    await prepared(h, host);
    expect(await contact(h, host)).toMatchObject({ action: "apply" });
    expect(await refusal(h.operator("POST", `/api/hosts/${host.hostId}/update/cancel`))).toEqual([409, "too_late"]);
    expect((await shown(h, host)).worker.update!.state).toBe("applying");
  });
});

describe("several hosts", () => {
  test("an update asked while another is in progress: refused for the same host, taken for another", async () => {
    const { h, hosts } = await fleet(["linux-x64", "mac"]);
    const [a, b] = hosts as [Stand, Stand];
    expect((await ask(h, a)).status).toBe(202);
    expect(await refusal(ask(h, a))).toEqual([409, "update_in_progress"]);
    await prepared(h, a);
    expect(await refusal(ask(h, a, { confirm: true }, "bob"))).toEqual([409, "update_in_progress"]);
    expect(rows(h)).toBe(1);
    // Another host's update is its own.
    expect((await ask(h, b, { confirm: true }, "bob")).status).toBe(202);
    expect(await contact(h, b)).toMatchObject({ action: "prepare", sha256: sumOf(ASSET.mac) });
    expect(await contact(h, a)).toMatchObject({ action: "apply", sha256: sumOf(ASSET["linux-x64"]) });
    expect((await shown(h, b)).worker.update).toMatchObject({ requestedBy: "bob", state: "preparing" });
    // And while single updates are under way, "update all" leaves those hosts to them.
    const plan = (await h.json(h.operator("GET", "/api/updates/plan"))) as UpdatePlan;
    expect(plan.skipped.map((entry) => entry.reason)).toEqual(["update_in_progress", "update_in_progress"]);
  });

  test("a host cannot speak about another host's update", async () => {
    const { h, hosts } = await fleet(["linux-x64", "mac"]);
    const [a, b] = hosts as [Stand, Stand];
    await ask(h, a);
    const sent = await contact(h, a);
    expect(await say(h, b, sent.updateId, { type: "prepared" })).toBe(404);
    expect(await say(h, a, "upd_doesnotexist", { type: "prepared" })).toBe(404);
    expect(await say(h, a, sent.updateId, { type: "installed", url: "https://elsewhere.example" })).toBe(400);
    expect((await h.worker(`/updates/${sent.updateId}/events`, { type: "prepared" }, "not-a-token")).status).toBe(401);
    expect((await shown(h, a)).worker.update!.state).toBe("preparing");
  });

  test("two hosts updated in turn: the idle one first, one at a time, the next only after the one before is back", async () => {
    const { h, hosts } = await fleet(["linux-x64", "mac", { kind: "linux-arm64", version: "0.7.0", install: null }]);
    const [a, b, old] = hosts as [Stand, Stand, Stand];
    // host-a has a job; host-b is idle.
    await enable(h, a.token, 1, 1, a.hostId);
    const [runner] = await bringUp(h, a.token, 1);
    h.github.takeJob(runner!.name);
    await h.reconciler.tick();
    await contact(h, a, [runner!.id]);

    const plan = (await h.json(h.operator("GET", "/api/updates/plan"))) as UpdatePlan;
    expect(plan.order.map((entry) => [entry.name, entry.busy])).toEqual([["host-b", 0], ["host-a", 1]]);
    expect(plan.skipped.map((entry) => [entry.name, entry.reason])).toEqual([["host-c", "worker_too_old"]]);
    expect(await refusal(h.operator("POST", "/api/updates", {}))).toEqual([400, "confirmation_required"]);
    expect(rows(h)).toBe(0);
    const started = await h.operator("POST", "/api/updates", { confirm: true });
    expect(started.status).toBe(202);
    const { runId, order } = (await started.json()) as { runId: string; order: string[] };
    expect(order).toEqual([b.hostId, a.hostId]);
    expect(await refusal(h.operator("POST", "/api/updates", { confirm: true }))).toEqual([409, "run_in_progress"]);
    expect(await refusal(ask(h, a))).toEqual([409, "run_in_progress"]);
    expect((await snapshot(h)).updateRun).toMatchObject({ id: runId, state: "running", current: { name: "host-b" }, pending: [{ name: "host-a" }], done: [], skipped: [{ name: "host-c", reason: "worker_too_old" }] });

    // Only the host whose turn it is is told anything.
    expect((await contact(h, a, [runner!.id])).command).toBe("none");
    expect((await contact(h, old)).command).toBe("none");
    await prepared(h, b);
    await h.reconciler.tick();
    expect((await contact(h, a, [runner!.id])).command).toBe("none");
    expect(launchGate(h.core, getHost(h.db, a.hostId)!)).toBeNull();
    expect(await contact(h, b)).toMatchObject({ action: "apply" });
    await h.reconciler.tick();
    expect((await contact(h, a, [runner!.id])).command).toBe("none");
    await comesBack(h, b);

    // Now host-a: held in its turn, its job finishes first.
    expect((await snapshot(h)).updateRun).toMatchObject({ current: { name: "host-a" }, done: [{ name: "host-b" }], pending: [] });
    const second = await prepared(h, a, [runner!.id]);
    await h.reconciler.tick();
    expect((await shown(h, a)).worker.update).toMatchObject({ state: "waiting", hold: true, runId, waitingFor: [{ runnerName: runner!.name }] });
    expect((await contact(h, a, [runner!.id])).command).toBe("none");
    h.github.completeJob(runner!.name);
    await report(h, a.token, runner!.id, { type: "container_exited", exitCode: 0 });
    await report(h, a.token, runner!.id, { type: "cleanup", containerRemoved: true });
    await h.reconciler.tick();
    expect(await contact(h, a)).toMatchObject({ action: "apply", updateId: second.updateId });
    await comesBack(h, a);
    await h.reconciler.tick();
    // Back on the new version, and waited for until it has the runner it had (issue #119): only then is the run over.
    expect((await snapshot(h)).updateRun).toMatchObject({ state: "running", current: { name: "host-a", restoring: true }, done: [{ name: "host-b" }] });
    expect((await bringUp(h, a.token, 1)).length).toBe(1);
    await h.reconciler.tick();
    expect((await snapshot(h)).updateRun).toMatchObject({ state: "done", current: null, done: [{ name: "host-b" }, { name: "host-a" }] });
    expect(updateEvents(h, old)).toEqual([]);
  });

  test("a host that fails stops the run: the hosts after it stay on their version, and the banner names it", async () => {
    const { h, hosts } = await fleet(["linux-x64", "mac", "linux-arm64"]);
    const [a, b, c] = hosts as [Stand, Stand, Stand];
    const { runId } = (await h.json(h.operator("POST", "/api/updates", { confirm: true }))) as { runId: string };
    const sent = await contact(h, a);
    expect(await say(h, a, sent.updateId, { type: "prepare_failed", code: "download_failed" })).toBe(200);
    const run = (await snapshot(h)).updateRun!;
    expect(run).toMatchObject({ id: runId, state: "stopped", stoppedBy: { name: "host-a", message: expect.stringContaining("could not download") }, pending: [] });
    expect(run.skipped.map((entry) => [entry.name, entry.reason])).toEqual([["host-b", "run_stopped"], ["host-c", "run_stopped"]]);
    for (const host of [b, c]) expect((await contact(h, host)).command).toBe("none");
    // Another can be begun.
    expect((await h.operator("POST", "/api/updates", { confirm: true })).status).toBe(202);
  });

  test("cancelling the run stops it where it is: the host in hand is cancelled, the rest are not begun", async () => {
    const { h, hosts } = await fleet(["linux-x64", "mac"]);
    const [a, b] = hosts as [Stand, Stand];
    const { runId } = (await h.json(h.operator("POST", "/api/updates", { confirm: true }))) as { runId: string };
    await prepared(h, a);
    expect((await h.operator("POST", `/api/updates/${runId}/cancel`)).status).toBe(200);
    expect((await snapshot(h)).updateRun).toMatchObject({ state: "cancelled", current: null, pending: [] });
    expect((await shown(h, a)).worker.update!.state).toBe("cancelled");
    expect((await contact(h, b)).command).toBe("none");
    expect(launchGate(h.core, getHost(h.db, a.hostId)!)).toBeNull();
  });
});

describe("only an operator starts an update", () => {
  test("a server newer than its hosts asks nothing of them by itself, however long it runs", async () => {
    const { h, hosts } = await fleet(["linux-x64", "mac"]);
    const answers = new Set<string>();
    // A week: a contact of each host and a control pass every two hours.
    for (let round = 0; round < 7 * 12; round++) {
      for (const host of hosts) answers.add((await contact(h, host)).command);
      await h.reconciler.tick();
      h.clock.advance(2 * 60 * 60_000);
    }
    expect([...answers]).toEqual(["none"]);
    expect(rows(h)).toBe(0);
    expect((await snapshot(h)).updateRun).toBeNull();
  }, 30_000);

  test("a request that is not signed in, or not confirmed, is refused; the target, the checksum and the place cannot be named", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    const anonymous = await h.app.request(`/api/hosts/${host.hostId}/update`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirm: true }) });
    expect(anonymous.status).toBe(401);
    // A host's own credential is not an operator's.
    const asHost = await h.app.request(`/api/hosts/${host.hostId}/update`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${host.token}` }, body: JSON.stringify({ confirm: true }) });
    expect(asHost.status).toBe(401);
    expect(await refusal(ask(h, host, {}))).toEqual([400, "confirmation_required"]);
    expect(await refusal(ask(h, host, { confirm: "yes" }))).toEqual([400, "confirmation_required"]);
    expect(rows(h)).toBe(0);
    expect((await ask(h, host, { confirm: true, version: "9.9.9", targetVersion: "9.9.9", sha256: "f".repeat(64), url: "https://elsewhere.example/worker", asset: "other" })).status).toBe(202);
    expect(await contact(h, host)).toEqual({ command: "update", updateId: expect.stringMatching(/^upd_/), action: "prepare", version: VERSION, sha256: sumOf(ASSET["linux-x64"]) });
  });

  test("a worker that stops saying it takes the instruction is no longer sent it", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    await ask(h, host);
    // Replaced by hand with an older worker between the request and its next contact.
    host.install = undefined;
    expect((await contact(h, host)).command).toBe("none");
    expect((await shown(h, host)).worker.selfUpdate).toMatchObject({ able: false, reason: "worker_too_old" });
  });
});

describe("the record of who asked for which update", () => {
  test("is in the host's redacted evidence, with the operator replaced", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    await ask(h, host, { confirm: true }, "carol-the-operator");
    await prepared(h, host);
    await contact(h, host);
    await comesBack(h, host);
    for (const path of [`/api/hosts/${host.hostId}/evidence?since=0`, "/api/evidence/qualification?since=0"]) {
      const res = await h.operator("GET", path);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain("carol-the-operator");
      expect(text).not.toContain(host.token);
      const evidence = JSON.parse(text);
      const updates = (evidence.workerUpdates ?? evidence.hosts[0].workerUpdates) as Array<Record<string, unknown>>;
      expect(updates).toHaveLength(1);
      expect(updates[0]).toMatchObject({ from: BEHIND, to: VERSION, state: "done", cause: null, heldTheHost: false, downgrade: false, partOfUpdateAll: false });
      expect(updates[0]!.requestedBy).toBe("operator");
    }
  });
});

describe("a switch that was recorded and never made (issue 041)", () => {
  const applying = async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const host = hosts[0]!;
    await ask(h, host);
    const sent = await prepared(h, host);
    expect(await contact(h, host)).toMatchObject({ action: "apply" });
    return { h, host, id: sent.updateId };
  };
  const NEVER = { type: "rolled_back", cause: "did_not_start", from: VERSION, to: BEHIND, switched: false };

  test("the worker says the new program was never started: the update ends as failed, never switched, not as put back; the host is served on its old version", async () => {
    const { h, host, id } = await applying();
    expect(launchGate(h.core, getHost(h.db, host.hostId)!)).toBe("updating");
    expect(await say(h, host, id, NEVER)).toBe(200);
    const update = (await shown(h, host)).worker.update!;
    expect(update).toMatchObject({ state: "failed", code: "never_switched" });
    expect(update.message).toContain("Nothing was switched and nothing was put back; the host serves on the version it had.");
    expect(update.message).not.toContain("was put back.");
    // Its end is recorded as a failure, and nowhere as a roll-back.
    expect(updateEvents(h, host)).toEqual(["update_requested", "update_prepared", "update_applying", "update_failed"]);
    expect(listHostEvents(h.db, host.hostId).find((event) => event.type === "update_failed")!.detail).toMatchObject({ code: "never_switched" });
    expect(launchGate(h.core, getHost(h.db, host.hostId)!)).toBeNull();
    // Said twice, it changes nothing the second time; and it can be asked again at once.
    expect(await say(h, host, id, NEVER)).toBe(200);
    expect(updateEvents(h, host)).toHaveLength(4);
    expect((await ask(h, host)).status).toBe(202);
  });

  test("the answer of a worker from before this is read as it always was: a roll-back, with its cause", async () => {
    const { h, host, id } = await applying();
    expect(await say(h, host, id, { type: "rolled_back", cause: "did_not_start", from: VERSION, to: BEHIND })).toBe(200);
    expect((await shown(h, host)).worker.update).toMatchObject({ state: "rolled_back", code: "did_not_start", message: expect.stringContaining("the previous version was put back") });
    expect(updateEvents(h, host).at(-1)).toBe("update_rolled_back");
  });

  test("anything but `false` in that field is not the new answer, and a cause this server does not know is still refused", async () => {
    const { h, host, id } = await applying();
    expect(await say(h, host, id, { type: "rolled_back", cause: "never_switched", from: VERSION, to: BEHIND })).toBe(400);
    expect(await say(h, host, id, { ...NEVER, switched: "no" })).toBe(200);
    expect((await shown(h, host)).worker.update).toMatchObject({ state: "rolled_back", code: "did_not_start" });
  });

  test("said after the host was written down as back on the version it had with no word of why: the reason replaces that", async () => {
    const { h, host, id } = await applying();
    h.clock.advance(RETURN_DEADLINE_MS);
    await h.reconciler.tick();
    await contact(h, host);
    h.clock.advance(60_000);
    await contact(h, host);
    expect((await shown(h, host)).worker.update).toMatchObject({ state: "failed", code: "back_on_previous" });
    expect(await say(h, host, id, NEVER)).toBe(200);
    expect((await shown(h, host)).worker.update).toMatchObject({ state: "failed", code: "never_switched" });
  });

  test("an update typed on the machine that was never switched in is recorded as a failure of that kind, not as a roll-back", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    expect(await say(h, hosts[0]!, "local_abc123", NEVER)).toBe(200);
    const events = listHostEvents(h.db, hosts[0]!.hostId).filter((event) => event.type.startsWith("update_"));
    expect(events.map((event) => [event.type, event.detail.code, event.detail.local])).toEqual([["update_failed", "never_switched", true]]);
  });
});

describe("what the server says of itself in `hello` (issues 043, 044)", () => {
  const hello = async (h: Awaited<ReturnType<typeof fleet>>["h"], host: Stand) =>
    (await (await h.app.request("/worker/v1/hello", { headers: { Authorization: `Bearer ${host.token}` } })).json()) as Record<string, unknown>;

  test("it can drain a host for an update, said by name; and no floor where its release sets none", async () => {
    const { h, hosts } = await fleet(["linux-x64"]);
    const said = await hello(h, hosts[0]!);
    expect(said.supports).toEqual(["update_drain"]);
    expect(said).not.toHaveProperty("updateFloor");
    // What it says it supports is there: the route answers the host's own request.
    expect((await h.worker("/updates", { version: VERSION, sha256: sumOf(ASSET["linux-x64"]) }, hosts[0]!.token)).status).toBe(202);
  });

  test("the floor its release sets, where it sets one", async () => {
    const { h, hosts } = await fleet(["linux-x64"], { updateFloor: "0.9.1" });
    expect((await hello(h, hosts[0]!)).updateFloor).toBe("0.9.1");
  });
});

describe("a version floor for updates (issue 044)", () => {
  const AHEAD = "0.99.0";
  const install = (extra: Record<string, unknown>) => ({ layout: "managed", service: "managed", asset: ASSET["linux-x64"], selfUpdate: true, remoteUpdate: REMOTE_UPDATE, ...STATED.linux, ...extra });

  test("a host whose worker says its release sets a floor above this server is not taken back below it: refused with the floor named, and nothing is asked of the host", async () => {
    const { h, hosts } = await fleet([{ kind: "linux-x64", version: AHEAD, install: install({ updateFloor: "0.98.0" }) }]);
    const host = hosts[0]!;
    const response = await ask(h, host, { confirm: true, downgrade: true });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; message: string; floor: string };
    expect([body.error, body.floor]).toEqual(["below_floor", "0.98.0"]);
    expect(body.message).toContain(`0.98.0 is the lowest version a host may be moved to`);
    expect(body.message).toContain(`Update this server to 0.98.0 or later instead.`);
    expect(rows(h)).toBe(0);
    expect(await contact(h, host)).toMatchObject({ command: "none" });
  });

  test("a floor at or below this server's version, none, or one that is not a version, holds nothing back", async () => {
    for (const updateFloor of [VERSION, "0.1.0", undefined, "latest"]) {
      const { h, hosts } = await fleet([{ kind: "linux-x64", version: AHEAD, install: install(updateFloor === undefined ? {} : { updateFloor }) }]);
      expect({ [String(updateFloor)]: (await ask(h, hosts[0]!, { confirm: true, downgrade: true })).status }).toEqual({ [String(updateFloor)]: 202 });
    }
  });

  test("a worker that refuses for its floor is believed, and the card says why", async () => {
    const { h, hosts } = await fleet([{ kind: "linux-x64", version: AHEAD }]);
    const host = hosts[0]!;
    expect((await ask(h, host, { confirm: true, downgrade: true })).status).toBe(202);
    const sent = await contact(h, host);
    expect(await say(h, host, sent.updateId, { type: "prepare_failed", code: "below_floor" })).toBe(200);
    expect((await shown(h, host)).worker.update).toMatchObject({ state: "failed", code: "below_floor", message: expect.stringContaining("below the lowest one its release lets a host be moved to") });
  });
});
