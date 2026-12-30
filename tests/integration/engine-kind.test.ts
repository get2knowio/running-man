/**
 * The engine kind on the server (013, increment B): its labels, that an offering the host holds — or whose
 * gates it has not measured true — is shown with its reason and never started, and the maximum of its own.
 * The host is a stand-in that speaks the worker's protocol; nothing here is a sandbox.
 */
import { describe, expect, test } from "bun:test";
import { engineHostLabel, hostOnlyLabels, isReservedLabel, labelsOf, LINUX_ARM64, LINUX_ARM64_SBX, kindOf } from "../../shared/offerings";
import { extraLabelProblem, isValidDeploymentLabel } from "../../shared/labels";
import { ENGINE_HOLDS, engineHoldText } from "../../shared/reasons";
import { blockedSentence, engineView, holdOf, judgeProbe, MEASURED_KEYS, orderedMeasured, parseBlocked, type Arrivals } from "../../shared/separation";
import type { Snapshot } from "../../shared/snapshot";
import { evaluateEngineKind, evaluateNative, parseFacts } from "../../shared/verification";
import { nativeFacts } from "../../shared/verification.fixtures";
import { parseOfferingReport } from "../../shared/protocol";
import { launchGate } from "../../src/core/reconcile";
import { getHost } from "../../src/db/hosts";
import { listSlotRunners } from "../../src/db/runners";
import { claim, createHarness, pairHost, pollMac, selectRepo, setCapacity, standInOf, type Harness, type StandIn } from "../support";

const MEASURED: Record<string, string> = {
  kind: "engine",
  tool: "sbx 0.57.0",
  uname: "aarch64",
  runner_elf: "b7 00",
  inner_engine: "ok",
  engine_is_hosts: "no",
  host_mounts: "none",
  host_agent: "not_reachable",
  secret_channel: "ok",
  "sep.how": "by_data",
  "sep.control": "reached",
  "sep.host": "not_reached",
  "sep.peer": "not_reached",
  "sep.lan": "not_measured",
  egress: "limited",
  egress_names: "31",
  cpus: "2",
  memory_mb: "4096",
  own_kernel: "by_method",
  survives_worker: "not_measured",
  "sep.observed": "The control arrived; nothing else did (5 tests).",
};
const HELD = { kind: "engine", tool: "sbx 0.57.0", hold: "host_agent_forwarded", hold_detail: "ssh.agentForwardingEnabled = true" };

/** A Mac that offers containers and engine runners, with what it measured of the engine kind. */
async function mac(evidence: Record<string, string>, max: number | undefined = 1, options: { deploymentLabel?: string; world?: Harness } = {}) {
  const h = options.world ?? createHarness();
  if (!options.world) await selectRepo(h);
  const engine: Record<string, unknown> = { os: "linux", arch: "arm64", method: "sbx-sandbox", measuredAgoMs: 0, evidence, ...(max === undefined ? {} : { max }) };
  const offerings = [{ os: "linux", arch: "arm64", method: "docker-container", measuredAgoMs: 0, evidence: {} }, engine];
  const measured = { current: evidence };
  const stand: StandIn = { ...standInOf("mac", 0), offerings, facts: (imageRef) => ({ ...nativeFacts(imageRef), measured: measured.current }) };
  const { hostId, token } = await pairHost(h, { standIn: stand, name: "studio", deploymentLabel: options.deploymentLabel ?? "rm-studio" });
  const set = (next: Record<string, string>) => {
    engine.evidence = next;
    measured.current = next;
  };
  const poll = (running: string[] = []) => pollMac(h, token, 2, running);
  const view = async () => ((await h.json(h.operator("GET", "/api/state"))) as Snapshot).hosts.find((host) => host.id === hostId)!;
  const engineOffering = async () => (await view()).offerings.find((offering) => offering.offering === LINUX_ARM64_SBX)!;
  const gate = () => launchGate(h.core, getHost(h.db, hostId)!, LINUX_ARM64_SBX);
  return { h, hostId, token, set, poll, view, engineOffering, gate };
}

describe("the engine kind's labels (FR-005, FR-006)", () => {
  test("not `linux`, not the host's own label, not its extra labels: an ordinary request can never be given an engine runner", () => {
    expect(kindOf(LINUX_ARM64_SBX)).toBe("engine");
    expect(kindOf(LINUX_ARM64)).toBe("container");
    expect(labelsOf(LINUX_ARM64_SBX, "rm-studio", ["gpu", "fast"])).toEqual(["self-hosted", "linux-engine", "ARM64", "sbx-sandbox", "rm-studio-engine"]);
    const engine = labelsOf(LINUX_ARM64_SBX, "rm-studio", ["gpu"]);
    // Every label an ordinary job can name that a container runner of this host carries is missing from it, bar the two no job is told apart by.
    for (const ordinary of [["self-hosted", "linux", "ARM64"], ["self-hosted", "rm-studio"], ["self-hosted", "linux"], ["self-hosted", "gpu"], ["self-hosted", "docker-container"]]) {
      expect(ordinary.every((label) => engine.includes(label))).toBe(false);
    }
    // And a container runner lacks what an engine job names.
    expect(labelsOf(LINUX_ARM64, "rm-studio", ["gpu"])).toEqual(["self-hosted", "linux", "ARM64", "docker-container", "rm-studio", "gpu"]);
    expect(labelsOf(LINUX_ARM64, "rm-studio")).not.toContain("linux-engine");
    // A host label too long to take the suffix: the runner is registered without one, and named by its kind.
    const long = "a".repeat(60);
    expect(engineHostLabel(long)).toBeNull();
    expect(labelsOf(LINUX_ARM64_SBX, long)).toEqual(["self-hosted", "linux-engine", "ARM64", "sbx-sandbox"]);
    expect(engineHostLabel("a".repeat(57))).toHaveLength(64);
  });

  test("this host only: an engine runner is named by its own label for the host; the container kind's lines do not change for it", () => {
    expect(hostOnlyLabels(LINUX_ARM64_SBX, "rm-studio", [LINUX_ARM64, LINUX_ARM64_SBX])).toEqual(["self-hosted", "rm-studio-engine"]);
    expect(hostOnlyLabels(LINUX_ARM64, "rm-studio", [LINUX_ARM64, LINUX_ARM64_SBX])).toEqual(hostOnlyLabels(LINUX_ARM64, "rm-studio", [LINUX_ARM64]));
    expect(hostOnlyLabels(LINUX_ARM64_SBX, "a".repeat(60), [LINUX_ARM64_SBX])).toEqual([]);
  });

  test("no host's own or extra label may be one the engine kind uses, or end in -engine, in any letter case", () => {
    for (const label of ["linux-engine", "Linux-Engine", "sbx-sandbox", "SBX-SANDBOX", "proxmox-vm", "studio-engine", "Studio-ENGINE", "-engine".padStart(10, "x")]) {
      expect([label, isValidDeploymentLabel(label)]).toEqual([label, false]);
      expect([label, extraLabelProblem(label)]).toEqual([label, "reserved"]);
    }
    expect(isReservedLabel("LINUX-ENGINE")).toBe(true);
    expect(isValidDeploymentLabel("engine-room")).toBe(true);
    expect(isValidDeploymentLabel("rm-studio")).toBe(true);
  });

  test("pairing and relabelling refuse such a label", async () => {
    const h = createHarness();
    await selectRepo(h);
    const refused = await h.operator("POST", "/api/pairing", { name: "x", deploymentLabel: "studio-engine" });
    expect(refused.status).toBe(400);
    expect((await h.json(refused)).message).toContain("anything ending in -engine");
    expect((await h.operator("POST", "/api/pairing", { name: "y", deploymentLabel: "ok-label", extraLabels: ["linux-engine"] })).status).toBe(400);
  });
});

describe("what was measured, and what holds (shared/separation.ts)", () => {
  const clean: Arrivals = { control: true, hostLan: false, hostLoopback: false, hostDirect: false, peerRule: false, peerDirect: false };

  test("kept apart is said only when the control arrived and nothing else did; the local network is never said to be", () => {
    expect(judgeProbe(clean)).toMatchObject({ host: "not_reached", peer: "not_reached", lan: "not_measured", control: "reached", how: "by_data", hold: null });
    for (const key of ["hostLan", "hostLoopback", "hostDirect", "peerRule", "peerDirect"] as const) {
      const judged = judgeProbe({ ...clean, [key]: true });
      expect([key, judged.hold, judged.lan]).toEqual([key, "separation_failed", "not_measured"]);
      expect(judged[key.startsWith("host") ? "host" : "peer"]).toBe("reached");
      // Something that arrived is a failure even if the control did not.
      expect(judgeProbe({ ...clean, control: false, [key]: true }).hold).toBe("separation_failed");
      // A test that was not run is not a test that passed.
      expect(judgeProbe({ ...clean, [key]: null }).hold).toBe("separation_not_measured");
    }
    for (const control of [false, null]) {
      expect(judgeProbe({ ...clean, control })).toMatchObject({ host: "not_measured", peer: "not_measured", lan: "not_measured", control: "not_reached", hold: "separation_not_measured" });
    }
    // Without a LAN address to listen on: judged by the loopback, and said.
    expect(judgeProbe({ ...clean, hostLan: null, hostDirect: null }, false)).toMatchObject({ host: "not_reached", hold: null });
    expect(judgeProbe({ ...clean, hostLan: null, hostDirect: null }, false).observed).toContain("was not tried");
  });

  test("every gate must have been measured true: a key that is missing, or anything but the one value, holds", () => {
    expect(holdOf(MEASURED, "arm64")).toBeNull();
    expect(holdOf(undefined, "arm64")?.code).toBe("separation_not_measured");
    expect(holdOf({}, "arm64")?.code).toBe("separation_not_measured");
    const required = ["kind", "uname", "runner_elf", "inner_engine", "engine_is_hosts", "host_mounts", "host_agent", "secret_channel", "sep.how", "sep.control", "sep.host", "sep.peer"];
    for (const key of required) {
      const { [key]: _gone, ...without } = MEASURED;
      expect([key, holdOf(without, "arm64") !== null]).toEqual([key, true]);
      expect([key, holdOf({ ...MEASURED, [key]: "not_measured" }, "arm64") !== null]).toEqual([key, true]);
      expect([key, holdOf({ ...MEASURED, [key]: "" }, "arm64") !== null]).toEqual([key, true]);
    }
    expect(holdOf({ ...MEASURED, engine_is_hosts: "yes" }, "arm64")?.code).toBe("host_engine_reachable");
    expect(holdOf({ ...MEASURED, host_mounts: "found" }, "arm64")?.code).toBe("host_path_mounted");
    expect(holdOf({ ...MEASURED, host_agent: "reachable" }, "arm64")?.code).toBe("host_agent_reachable");
    expect(holdOf({ ...MEASURED, "sep.host": "reached" }, "arm64")?.code).toBe("separation_failed");
    expect(holdOf({ ...MEASURED, "sep.peer": "reached" }, "arm64")?.code).toBe("separation_failed");
    expect(holdOf({ ...MEASURED, uname: "x86_64" }, "arm64")).not.toBeNull();
    expect(holdOf({ ...MEASURED, runner_elf: "3e 00" }, "arm64")).not.toBeNull();
    // What the host says holds it, holds it, whatever else it measured.
    expect(holdOf({ ...MEASURED, hold: "host_credential_injectable" }, "arm64")).toEqual({ code: "host_credential_injectable", detail: null });
  });

  test("the verdict of a check or a claim is that same rule, and never the container's", () => {
    const passing = { ...nativeFacts("ghcr.io/x/y:1"), measured: MEASURED };
    expect(evaluateEngineKind("arm64", passing).pass).toBe(true);
    expect(evaluateEngineKind("arm64", passing).checks.map((entry) => entry.check)).toEqual(["host", "worker", "offering"]);
    // The host's container engine and the runner image are no part of it: an engine runner uses neither.
    const noEngine = parseFacts({ host: passing.host, image: { ref: "ghcr.io/x/y:1", present: true, id: "sbx:stock:1" }, measured: MEASURED });
    expect(evaluateNative("arm64", noEngine).pass).toBe(false);
    expect(evaluateEngineKind("arm64", noEngine).pass).toBe(true);
    const held = evaluateEngineKind("arm64", { ...passing, measured: HELD });
    expect(held.pass).toBe(false);
    expect(held.reasons[0]).toMatchObject({ code: "offering_held", check: "offering", observed: "hold=host_agent_forwarded: ssh.agentForwardingEnabled = true" });
    expect(held.reasons[0]!.message).toContain("sbx settings set ssh.agentForwardingEnabled false");
    expect(evaluateEngineKind("arm64", { ...passing, measured: undefined }).pass).toBe(false);
    expect(evaluateEngineKind("arm64", { ...passing, errors: [{ check: "offering", message: "could not run" }] }).reasons[0]!.code).toBe("check_incomplete");
    // A machine that is not a Mac's own ARM64 fails as it does for a container.
    expect(evaluateEngineKind("arm64", { ...passing, host: { ...passing.host, procTranslated: "1" } }).pass).toBe(false);
    // A container's facts carry no such measurements, and are parsed and judged as they always were.
    expect(parseFacts(nativeFacts("a/b:1")).measured).toBeUndefined();
    expect(JSON.stringify(parseFacts(nativeFacts("a/b:1")))).toBe(JSON.stringify(nativeFacts("a/b:1")));
  });

  test("every hold has a sentence and a fix; the fix for a setting names the exact command and says the worker does not run it", () => {
    for (const [code, text] of Object.entries(ENGINE_HOLDS)) {
      expect([code, text.sentence.length > 20 && text.fix.length > 20]).toEqual([code, true]);
      expect(`${text.sentence} ${text.fix}`).not.toMatch(/sudo|disable (SIP|Gatekeeper)|csrutil|spctl/i);
    }
    expect(ENGINE_HOLDS.host_agent_forwarded.fix).toContain("`sbx settings set ssh.agentForwardingEnabled false`, then `sbx daemon restart`");
    expect(ENGINE_HOLDS.host_agent_forwarded.fix).toContain("Running Man does not change this setting for you");
    expect(ENGINE_HOLDS.host_credential_injectable.fix).toContain("`sbx secret ls --global`");
    expect(ENGINE_HOLDS.engine_policy_not_set.fix).toContain("`sbx policy init deny-all`");
    expect(ENGINE_HOLDS.engine_sign_in_needed.fix).toContain("`sbx login`");
    expect(engineHoldText("something_new").fix).toContain("running-man-worker check");
  });

  test("the measurements fit the report: what decides is first, so that it is the last to be cut", () => {
    expect(MEASURED_KEYS.slice(0, 3)).toEqual(["kind", "hold", "hold_detail"]);
    expect(MEASURED_KEYS.at(-1)).toBe("sep.observed");
    const all = Object.fromEntries(MEASURED_KEYS.map((key) => [key, "x".repeat(300)]));
    const parsed = parseOfferingReport({ os: "linux", arch: "arm64", method: "sbx-sandbox", measuredAgoMs: 0, max: 0, evidence: orderedMeasured(all) });
    expect(Object.keys(parsed!.evidence)).toEqual([...MEASURED_KEYS]);
    expect(parsed!.max).toBe(0);
  });

  test("what is shown: findings in three values, and blocked connections by kind and count with what it costs", () => {
    const shown = engineView({ ...MEASURED, egress_blocked: "log_storage:1,other:3", probed_at: "1800000000000" }, null);
    expect(shown).toMatchObject({ tool: "sbx 0.57.0", ownKernel: "by_method", separation: { host: "not_reached", lan: "not_measured", peer: "not_reached" }, hostAgent: "not_reachable", innerEngine: "ok", egress: "limited", egressNames: 31, egressBlocked: { logStorage: 1, actionsService: 0, other: 3 }, machine: { cpus: 2, memoryMb: 4096 }, survivesWorker: null, measuredAt: 1_800_000_000_000, hold: null });
    expect(engineView({}, null)).toMatchObject({ separation: { host: "not_measured", lan: "not_measured", peer: "not_measured" }, hostAgent: "not_measured", innerEngine: "not_measured", egress: "not_measured", egressBlocked: null });
    expect(blockedSentence({ logStorage: 1, actionsService: 0, other: 0 })).toBe("Outgoing: 1 connection to GitHub's log storage was blocked in the last jobs. A job's log may be missing. On the host: `running-man-worker engine blocked`.");
    expect(blockedSentence({ logStorage: 0, actionsService: 2, other: 1 })).toBe("Outgoing: 2 connections to GitHub's Actions service, 1 connection to other names were blocked in the last jobs. On the host: `running-man-worker engine blocked`.");
    expect(blockedSentence({ logStorage: 0, actionsService: 0, other: 0 })).toBeNull();
    // Only kinds and counts: free text a job could choose is not read.
    expect(parseBlocked("log_storage:1,evil.example.com:3")).toBeNull();
  });
});

describe("a host that offers the engine kind", () => {
  test("held by the host: shown with the reason and the command, and nothing is ever started for it; the host's containers go on", async () => {
    const m = await mac(HELD);
    const { h } = m;
    await m.poll();
    expect(m.gate()).toBe("offering_held");
    const offering = await m.engineOffering();
    expect(offering).toMatchObject({ known: true, offeringMax: 1, labels: ["self-hosted", "linux-engine", "ARM64", "sbx-sandbox", "rm-studio-engine"] });
    expect(offering.engine!.hold).toMatchObject({ code: "host_agent_forwarded", detail: "ssh.agentForwardingEnabled = true" });
    expect(offering.engine!.hold!.fix).toContain("sbx settings set ssh.agentForwardingEnabled false");
    expect(offering.engine!.separation).toEqual({ host: "not_measured", lan: "not_measured", peer: "not_measured" });
    // The container offering of the same host has no such block, and is not held by it.
    const container = (await m.view()).offerings.find((entry) => entry.offering === LINUX_ARM64)!;
    expect("engine" in container).toBe(false);
    expect(launchGate(h.core, getHost(h.db, m.hostId)!, LINUX_ARM64)).toBeNull();
    expect((await m.view()).reconcile).toMatchObject({ state: "complete", reason: null });

    expect((await setCapacity(h, { enabled: true, target: 1 }, m.hostId, LINUX_ARM64_SBX)).status).toBe(200);
    expect((await setCapacity(h, { enabled: true, target: 1 }, m.hostId, LINUX_ARM64)).status).toBe(200);
    await h.reconciler.tick();
    const command = await m.poll();
    // The one start is the container's.
    expect(command).toMatchObject({ command: "start", runner: { offering: LINUX_ARM64 } });
    expect(listSlotRunners(h.db, m.hostId, LINUX_ARM64_SBX)).toEqual([]);
    const asked = await m.engineOffering();
    expect(asked.capacity).toMatchObject({ status: "needs_action", hold: { code: "host_agent_forwarded" } });
    expect(asked.capacity!.sentence).toContain("No engine runner is started while it would");
  });

  test("measured true and checked: started with the engine labels; a hold reported later closes it at once, and a claim made then is refused", async () => {
    const m = await mac(MEASURED);
    const { h } = m;
    await m.poll();
    expect(m.gate()).toBeNull();
    expect((await m.engineOffering()).engine).toMatchObject({ hold: null, separation: { host: "not_reached", peer: "not_reached", lan: "not_measured" } });
    expect((await setCapacity(h, { enabled: true, target: 1 }, m.hostId, LINUX_ARM64_SBX)).status).toBe(200);
    await h.reconciler.tick();
    const command = await m.poll();
    expect(command).toMatchObject({ command: "start", runner: { offering: LINUX_ARM64_SBX, labels: ["self-hosted", "linux-engine", "ARM64", "sbx-sandbox", "rm-studio-engine"] } });

    // Between the start and the claim the owner's agent is forwarded again: the host says so, and nothing is registered.
    m.set(HELD);
    const before = h.github.jitCalls.length;
    const refused = await claim(h, m.token, command.runner, { ...nativeFacts(command.runner.imageRef), measured: HELD });
    expect(refused.status).toBe(422);
    expect((await h.json(refused)).reasons[0]).toMatchObject({ code: "offering_held", check: "offering" });
    expect(h.github.jitCalls.length).toBe(before);
    await m.poll();
    expect(m.gate()).toBe("offering_held");
    await h.reconciler.tick();
    expect((await m.poll()).command).not.toBe("start");

    // A claim that brings a container's facts for an engine runner is refused too: nothing was measured of its machine.
    m.set(MEASURED);
    await m.poll();
    h.clock.advance(120_000);
    await h.reconciler.tick();
    const next = await m.poll();
    if (next.command === "start") {
      const plain = await claim(h, m.token, next.runner, nativeFacts(next.runner.imageRef));
      expect(plain.status).toBe(422);
    }
  });

  test("the machine's own last check stays its containers': the engine kind's check, made again while it is held, does not replace it", async () => {
    const m = await mac(HELD);
    await m.poll();
    const { lastCheck } = await m.view();
    expect(lastCheck).toMatchObject({ pass: true, reasons: [] });
    expect(lastCheck!.imageId).toBe(nativeFacts(lastCheck!.imageRef).image.id);
    // And the engine kind's own check is what holds that kind, shown with it.
    expect(getHost(m.h.db, m.hostId)!.lastCheck!.offering).toBe(LINUX_ARM64_SBX);
    expect((await m.engineOffering()).engine!.hold!.code).toBe("host_agent_forwarded");
  });

  test("not yet measured is held as not measured; and the maximum of its own bounds what can be asked", async () => {
    const m = await mac({ kind: "engine", tool: "sbx 0.57.0" }, 0);
    await m.poll();
    expect(m.gate()).toBe("offering_held");
    expect((await m.engineOffering()).engine!.hold).toMatchObject({ code: "separation_not_measured" });
    const refused = await setCapacity(m.h, { enabled: true, target: 1 }, m.hostId, LINUX_ARM64_SBX);
    expect(refused.status).toBe(409);
    expect(await m.h.json(refused)).toMatchObject({ error: "over_offering_maximum", max: 0 });
  });

  test("another host that already carries `<this host's label>-engine` holds it, with what to do", async () => {
    const h = createHarness();
    await selectRepo(h);
    // A host paired before 013 could have such a label: written as an older release would have stored it.
    const other = await pairHost(h, { standIn: standInOf("linux-arm64", 1), name: "older", deploymentLabel: "placeholder-label" });
    h.db.run("UPDATE hosts SET deployment_label = 'rm-studio-engine' WHERE id = ?", [other.hostId]);
    const m = await mac(MEASURED, 1, { world: h });
    await m.poll();
    expect(m.gate()).toBe("offering_held");
    expect((await m.engineOffering()).engine!.hold).toMatchObject({ code: "label_collision", detail: "older carries rm-studio-engine" });
    expect((await m.engineOffering()).engine!.hold!.fix).toContain("Rename one of them");
  });
});
