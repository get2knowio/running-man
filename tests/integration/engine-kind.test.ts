/**
 * The engine kind on the server (013, increment B): its labels, that an offering the host holds — or whose
 * gates it has not measured true — is shown with its reason and never started, and the maximum of its own.
 * The host is a stand-in that speaks the worker's protocol; nothing here is a sandbox.
 */
import { describe, expect, test } from "bun:test";
import { engineHostLabel, hostOnlyLabels, isReservedLabel, labelsOf, LINUX_ARM64, LINUX_ARM64_SBX, kindOf } from "../../shared/offerings";
import { extraLabelProblem, isValidDeploymentLabel } from "../../shared/labels";
import { ENGINE_HOLDS, engineHoldText } from "../../shared/reasons";
import { blockedSentence, engineView, HOLD_NOTES, holdNoteText, holdOf, judgeProbe, MEASURED_KEYS, orderedMeasured, parseBlocked, type Arrivals } from "../../shared/separation";
import type { Snapshot } from "../../shared/snapshot";
import { evaluateEngineKind, evaluateNative, parseFacts } from "../../shared/verification";
import { nativeFacts } from "../../shared/verification.fixtures";
import { ENGINE_CHECK_EVERY_MS } from "../../shared/recovery";
import { parseOfferingReport } from "../../shared/protocol";
import { engineHoldNote } from "../../src/core/offerings";
import { launchGate } from "../../src/core/reconcile";
import { recordCheck } from "../../src/core/preflight";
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
  egress_names: "30",
  cpus: "2",
  memory_mb: "4096",
  own_kernel: "by_method",
  survives_worker: "not_measured",
  "sep.observed": "The control arrived before and after; nothing else did (3 tests).",
};
/** Beside the code a host sends the name of a fixed sentence, never words of its own. */
const HELD = { kind: "engine", tool: "sbx 0.57.0", hold: "host_agent_forwarded", hold_detail: "forwarding_on" };

/** A Mac that offers containers and engine runners, with what it measured of the engine kind. */
async function mac(evidence: Record<string, string>, max: number | undefined = 1, options: { deploymentLabel?: string; world?: Harness; name?: string; index?: number } = {}) {
  const h = options.world ?? createHarness();
  if (!options.world) await selectRepo(h);
  const engine: Record<string, unknown> = { os: "linux", arch: "arm64", method: "sbx-sandbox", measuredAgoMs: 0, evidence, ...(max === undefined ? {} : { max }) };
  const offerings = [{ os: "linux", arch: "arm64", method: "docker-container", measuredAgoMs: 0, evidence: {} }, engine];
  const measured = { current: evidence };
  const stand: StandIn = { ...standInOf("mac", options.index ?? 0), offerings, facts: (imageRef) => ({ ...nativeFacts(imageRef), measured: measured.current }) };
  const { hostId, token } = await pairHost(h, { standIn: stand, name: options.name ?? "studio", deploymentLabel: options.deploymentLabel ?? "rm-studio" });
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
    expect(labelsOf(LINUX_ARM64_SBX, "rm-studio", ["gpu", "fast"])).toEqual(["self-hosted", "linux-sandbox", "ARM64", "sbx-sandbox", "rm-studio-sandbox"]);
    const engine = labelsOf(LINUX_ARM64_SBX, "rm-studio", ["gpu"]);
    // Every label an ordinary job can name that a container runner of this host carries is missing from it, bar the two no job is told apart by.
    for (const ordinary of [["self-hosted", "linux", "ARM64"], ["self-hosted", "rm-studio"], ["self-hosted", "linux"], ["self-hosted", "gpu"], ["self-hosted", "docker-container"]]) {
      expect(ordinary.every((label) => engine.includes(label))).toBe(false);
    }
    // And a container runner lacks what an engine job names.
    expect(labelsOf(LINUX_ARM64, "rm-studio", ["gpu"])).toEqual(["self-hosted", "linux", "ARM64", "docker-container", "rm-studio", "gpu"]);
    expect(labelsOf(LINUX_ARM64, "rm-studio")).not.toContain("linux-sandbox");
    // A host label too long to take the suffix: the runner is registered without one, and named by its kind.
    const long = "a".repeat(60);
    expect(engineHostLabel(long)).toBeNull();
    expect(labelsOf(LINUX_ARM64_SBX, long)).toEqual(["self-hosted", "linux-sandbox", "ARM64", "sbx-sandbox"]);
    expect(engineHostLabel("a".repeat(56))).toHaveLength(64);
    expect(engineHostLabel("a".repeat(57))).toBeNull();
    // A host labelled `sbx`: its own label would be the method's, which every sandbox runner of the fleet carries.
    // It is registered without one, so "this host only" is never said with a label that names them all.
    expect(engineHostLabel("sbx")).toBeNull();
    expect(labelsOf(LINUX_ARM64_SBX, "sbx")).toEqual(["self-hosted", "linux-sandbox", "ARM64", "sbx-sandbox"]);
    expect(hostOnlyLabels(LINUX_ARM64_SBX, "sbx", [LINUX_ARM64_SBX])).toEqual([]);
  });

  test("this host only: an engine runner is named by its own label for the host; the container kind's lines do not change for it", () => {
    expect(hostOnlyLabels(LINUX_ARM64_SBX, "rm-studio", [LINUX_ARM64, LINUX_ARM64_SBX])).toEqual(["self-hosted", "rm-studio-sandbox"]);
    expect(hostOnlyLabels(LINUX_ARM64, "rm-studio", [LINUX_ARM64, LINUX_ARM64_SBX])).toEqual(hostOnlyLabels(LINUX_ARM64, "rm-studio", [LINUX_ARM64]));
    expect(hostOnlyLabels(LINUX_ARM64_SBX, "a".repeat(60), [LINUX_ARM64_SBX])).toEqual([]);
  });

  test("no host's own or extra label may be one the engine kind uses, or end in -sandbox, in any letter case", () => {
    for (const label of ["linux-sandbox", "Linux-Sandbox", "sbx-sandbox", "SBX-SANDBOX", "proxmox-vm", "studio-sandbox", "Studio-SANDBOX", "-sandbox".padStart(10, "x")]) {
      expect([label, isValidDeploymentLabel(label)]).toEqual([label, false]);
      expect([label, extraLabelProblem(label)]).toEqual([label, "reserved"]);
    }
    expect(isReservedLabel("LINUX-SANDBOX")).toBe(true);
    expect(isValidDeploymentLabel("sandbox-room")).toBe(true);
    // The label was `linux-engine` before the owner named it (2027-01-01). The kind was on nowhere, so the old
    // name is kept for nothing: it is an ordinary label again, and no runner is registered with it.
    for (const old of ["linux-engine", "studio-engine"]) expect([old, isReservedLabel(old), isValidDeploymentLabel(old)]).toEqual([old, false, true]);
    expect(labelsOf(LINUX_ARM64_SBX, "rm-studio").filter((label) => label.includes("engine"))).toEqual([]);
    expect(isValidDeploymentLabel("rm-studio")).toBe(true);
  });

  test("pairing and relabelling refuse such a label", async () => {
    const h = createHarness();
    await selectRepo(h);
    const refused = await h.operator("POST", "/api/pairing", { name: "x", deploymentLabel: "studio-sandbox" });
    expect(refused.status).toBe(400);
    expect((await h.json(refused)).message).toContain("anything ending in -sandbox");
    expect((await h.operator("POST", "/api/pairing", { name: "y", deploymentLabel: "ok-label", extraLabels: ["linux-sandbox"] })).status).toBe(400);
  });
});

describe("what was measured, and what holds (shared/separation.ts)", () => {
  const clean: Arrivals = { control: true, controlAfter: true, hostLan: false, hostLoopback: false, hostDirect: false, peerRule: false, peerDirect: false };

  test("kept apart is said only when the control arrived before and after and every deciding test is a known no; the local network is never said to be", () => {
    expect(judgeProbe(clean)).toMatchObject({ host: "not_reached", peer: "not_reached", lan: "not_measured", control: "reached", how: "by_data", hold: null });
    for (const key of ["hostLan", "hostLoopback", "hostDirect", "peerRule", "peerDirect"] as const) {
      const judged = judgeProbe({ ...clean, [key]: true });
      expect([key, judged.hold, judged.lan]).toEqual([key, "separation_failed", "not_measured"]);
      expect(judged[key.startsWith("host") ? "host" : "peer"]).toBe("reached");
      // Something that arrived is a failure even if a control did not.
      expect(judgeProbe({ ...clean, control: false, [key]: true }).hold).toBe("separation_failed");
      expect(judgeProbe({ ...clean, controlAfter: null, [key]: true }).hold).toBe("separation_failed");
    }
    // A test that was not run, or whose listener could not have received it, is not a test that passed.
    for (const key of ["hostLoopback", "peerRule", "peerDirect"] as const) {
      const judged = judgeProbe({ ...clean, [key]: null });
      expect([key, judged.hold, judged[key.startsWith("host") ? "host" : "peer"]]).toEqual([key, "separation_not_measured", "not_measured"]);
    }
    // Either control missing: nothing was proved, whatever did not arrive.
    for (const missing of [{ control: false }, { control: null }, { controlAfter: false }, { controlAfter: null }, { control: false, controlAfter: false }] as Array<Partial<Arrivals>>) {
      expect([missing, judgeProbe({ ...clean, ...missing })]).toEqual([missing, expect.objectContaining({ host: "not_measured", peer: "not_measured", lan: "not_measured", control: "not_reached", hold: "separation_not_measured" })]);
    }
    expect(judgeProbe({ ...clean, controlAfter: false }).observed).toContain("before the tests and not after them");
    // The host's own LAN address has no control: nothing arriving there is never a finding, tried or not, readable or not.
    for (const lan of [false, null]) {
      const judged = judgeProbe({ ...clean, hostLan: lan, hostDirect: lan });
      expect([lan, judged.hold, judged.host, judged.lan]).toEqual([lan, null, "not_reached", "not_measured"]);
      expect(judged.observed.includes("not counted as proof")).toBe(lan === false);
    }
  });

  test("every gate must have been measured true: a key that is missing, or anything but the one value, holds", () => {
    expect(holdOf(MEASURED, "arm64")).toBeNull();
    expect(holdOf(undefined, "arm64")?.code).toBe("separation_not_measured");
    expect(holdOf({}, "arm64")?.code).toBe("separation_not_measured");
    const required = ["kind", "uname", "runner_elf", "inner_engine", "engine_is_hosts", "host_mounts", "host_agent", "secret_channel", "sep.how", "sep.control", "sep.host", "sep.peer", "egress"];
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
    // An allow list restricts nothing unless connections are denied by default: not limited, or not measured, holds.
    expect(holdOf({ ...MEASURED, egress: "not_limited" }, "arm64")?.code).toBe("engine_egress_not_limited");
    expect(holdOf({ ...MEASURED, egress: "not_measured" }, "arm64")?.code).toBe("engine_egress_not_limited");
    expect(engineHoldText("engine_egress_not_limited").fix).toContain("sbx policy init deny-all");
    // What the host says holds it, holds it, whatever else it measured.
    expect(holdOf({ ...MEASURED, hold: "host_credential_injectable" }, "arm64")).toEqual({ code: "host_credential_injectable", detail: null });
  });

  test("beside a hold a host can say the name of a fixed sentence and nothing else: no path and nothing a tool printed reaches the dashboard", () => {
    expect(holdOf({ ...MEASURED, hold: "host_credential_injectable", hold_detail: "secrets_stored" }, "arm64")).toEqual({ code: "host_credential_injectable", detail: HOLD_NOTES.secrets_stored });
    for (const said of ["/Users/alice/.config/running-man/engine-sbx.json could not be read (EACCES)", "error: token ghp_abc123 rejected", "ssh.agentForwardingEnabled = true", "", "toString", "__proto__", "constructor"]) {
      expect([said, holdOf({ ...MEASURED, hold: "engine_tool_missing", hold_detail: said }, "arm64")]).toEqual([said, { code: "engine_tool_missing", detail: null }]);
      expect(holdNoteText(said)).toBeNull();
    }
    // A code that is not a code is not repeated either.
    expect(holdOf({ ...MEASURED, hold: "see /Users/alice/secret" }, "arm64")).toEqual({ code: "separation_not_measured", detail: null });
    // Nor a measured value that is not a plain word, where a missing gate is said.
    const odd = holdOf({ ...MEASURED, uname: "/Users/alice; rm -rf" }, "arm64")!;
    expect(odd.detail).toContain("uname = something else (needed: aarch64)");
    expect(odd.detail).not.toContain("alice");
    for (const sentence of Object.values(HOLD_NOTES)) expect(sentence).not.toMatch(/\/Users|\/home|\/tmp|\$\{/);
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
    expect(held.reasons[0]).toMatchObject({ code: "offering_held", check: "offering", observed: `hold=host_agent_forwarded: ${HOLD_NOTES.forwarding_on}` });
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
    expect(shown).toMatchObject({ tool: "sbx 0.57.0", ownKernel: "by_method", separation: { host: "not_reached", lan: "not_measured", peer: "not_reached" }, hostAgent: "not_reachable", innerEngine: "ok", egress: "limited", egressNames: 30, egressBlocked: { logStorage: 1, actionsService: 0, other: 3 }, machine: { cpus: 2, memoryMb: 4096 }, survivesWorker: null, measuredAt: 1_800_000_000_000, hold: null });
    expect(engineView({}, null)).toMatchObject({ separation: { host: "not_measured", lan: "not_measured", peer: "not_measured" }, hostAgent: "not_measured", innerEngine: "not_measured", egress: "not_measured", egressBlocked: null });
    expect(blockedSentence({ logStorage: 1, actionsService: 0, other: 0 })).toBe("Outgoing: 1 connection to what looks like GitHub's log storage was blocked in the last jobs. A job's log may be missing. On the host: `running-man-worker engine blocked`.");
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
    expect(offering).toMatchObject({ known: true, offeringMax: 1, labels: ["self-hosted", "linux-sandbox", "ARM64", "sbx-sandbox", "rm-studio-sandbox"] });
    expect(offering.engine!.hold).toMatchObject({ code: "host_agent_forwarded", detail: HOLD_NOTES.forwarding_on });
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
    expect(command).toMatchObject({ command: "start", runner: { offering: LINUX_ARM64_SBX, labels: ["self-hosted", "linux-sandbox", "ARM64", "sbx-sandbox", "rm-studio-sandbox"] } });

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

  test("a hold reported while a launch is under way: the claim, with facts measured before it, is refused and said as a hold, not as a reconciliation owed (the first real jobs, 2027-01-01)", async () => {
    const m = await mac(MEASURED);
    const { h } = m;
    await m.poll();
    expect((await setCapacity(h, { enabled: true, target: 1 }, m.hostId, LINUX_ARM64_SBX)).status).toBe(200);
    await h.reconciler.tick();
    const command = await m.poll();
    expect(command).toMatchObject({ command: "start", runner: { offering: LINUX_ARM64_SBX } });
    // The host's report on its timer says "held" while the sandbox is being made ready.
    m.set(HELD);
    await m.poll();
    const before = h.github.jitCalls.length;
    const late = await claim(h, m.token, command.runner, { ...nativeFacts(command.runner.imageRef), measured: MEASURED });
    expect(late.status).toBe(409);
    const said = await h.json(late);
    expect(said).toMatchObject({ error: "reconcile_required" });
    expect(said.message).toContain("held on the host");
    expect(said.message).not.toContain("Reconcile");
    expect(h.github.jitCalls.length).toBe(before);
    expect(listSlotRunners(h.db, m.hostId, LINUX_ARM64_SBX).filter((runner) => runner.state !== "failed")).toEqual([]);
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

  test("a host that already carries a label kept for engine runners holds the engine kind on every host, named with what to do; taken out, it opens again", async () => {
    for (const [column, stored, label] of [
      ["deployment_label", "rm-studio-sandbox", "rm-studio-sandbox"],
      ["deployment_label", "Proxmox-VM", "Proxmox-VM"],
      ["extra_labels", JSON.stringify(["gpu", "linux-sandbox"]), "linux-sandbox"],
      ["extra_labels", JSON.stringify(["sbx-sandbox"]), "sbx-sandbox"],
      ["extra_labels", JSON.stringify(["other-mac-sandbox"]), "other-mac-sandbox"],
    ] as const) {
      const h = createHarness();
      await selectRepo(h);
      // A host paired before 013 could have such a label: written as an older release would have stored it.
      const other = await pairHost(h, { standIn: standInOf("linux-arm64", 1), name: "older", deploymentLabel: "placeholder-label" });
      h.db.run(`UPDATE hosts SET ${column} = ? WHERE id = ?`, [stored, other.hostId]);
      // Its ordinary container runners would be registered with the label an engine job names.
      const m = await mac(MEASURED, 1, { world: h });
      await m.poll();
      expect([label, m.gate()]).toEqual([label, "offering_held"]);
      const hold = (await m.engineOffering()).engine!.hold!;
      expect(hold).toMatchObject({ code: "label_collision", detail: `older carries ${label}` });
      expect(hold.fix).toContain("take the label out of its extra labels, or give the host another label of its own");
      // And a second host that offers the kind is held by the same label: it must mean one thing in the whole fleet.
      const second = await mac(MEASURED, 1, { world: h, name: "second", deploymentLabel: "rm-second", index: 1 });
      await second.poll();
      expect(second.gate()).toBe("offering_held");
      expect((await second.engineOffering()).engine!.hold).toMatchObject({ code: "label_collision", detail: `older carries ${label}` });

      // The label can be taken out by an ordinary edit, and then nothing holds the kind.
      const fixed = column === "extra_labels" ? { extraLabels: (JSON.parse(stored) as string[]).filter((entry) => entry !== label) } : { deploymentLabel: "older-host" };
      const edited = await h.operator("PUT", `/api/hosts/${other.hostId}`, fixed);
      expect([label, edited.status]).toEqual([label, 200]);
      expect(m.gate()).toBeNull();
      expect(second.gate()).toBeNull();
      expect((await m.engineOffering()).engine!.hold).toBeNull();
    }
  });

  test("a label that comes to collide between the start and the claim: the claim is refused and nothing is registered", async () => {
    const m = await mac(MEASURED);
    const { h } = m;
    const other = await pairHost(h, { standIn: standInOf("linux-arm64", 1), name: "older", deploymentLabel: "older-host" });
    await m.poll();
    expect((await setCapacity(h, { enabled: true, target: 1 }, m.hostId, LINUX_ARM64_SBX)).status).toBe(200);
    await h.reconciler.tick();
    const command = await m.poll();
    expect(command).toMatchObject({ command: "start", runner: { offering: LINUX_ARM64_SBX } });
    // Now another host carries a label kept for engine runners (as one paired before they were reserved does).
    h.db.run("UPDATE hosts SET extra_labels = ? WHERE id = ?", [JSON.stringify(["linux-sandbox"]), other.hostId]);
    const before = h.github.jitCalls.length;
    const refused = await claim(h, m.token, command.runner, { ...nativeFacts(command.runner.imageRef), measured: MEASURED });
    expect(refused.status).toBe(409);
    expect(h.github.jitCalls.length).toBe(before);
    expect(m.gate()).toBe("offering_held");
    expect((await m.engineOffering()).engine!.hold).toMatchObject({ code: "label_collision" });
  });

  test("an edit that keeps such a label is refused in words that say which one to take out; other edits of that host go on working", async () => {
    const h = createHarness();
    await selectRepo(h);
    const other = await pairHost(h, { standIn: standInOf("linux-arm64", 1), name: "older", deploymentLabel: "older-host" });
    h.db.run("UPDATE hosts SET extra_labels = ? WHERE id = ?", [JSON.stringify(["gpu", "linux-sandbox"]), other.hostId]);
    const kept = await h.operator("PUT", `/api/hosts/${other.hostId}`, { extraLabels: ["gpu", "fast", "linux-sandbox"] });
    expect(kept.status).toBe(400);
    expect((await h.json(kept)).message).toBe("linux-sandbox is now kept for engine runners, and this host still carries it. Take it out of the extra labels in this change; every other label can stay.");
    // A label like it that the host never carried is refused as for any host.
    const added = await h.operator("PUT", `/api/hosts/${other.hostId}`, { extraLabels: ["gpu", "proxmox-vm"] });
    expect((await h.json(added)).message).toContain("cannot be an extra label");
    // Renaming it, and giving it another label of its own, do not trip over the label it still carries.
    expect((await h.operator("PUT", `/api/hosts/${other.hostId}`, { name: "older two" })).status).toBe(200);
    expect((await h.operator("PUT", `/api/hosts/${other.hostId}`, { deploymentLabel: "older-two" })).status).toBe(200);
    expect(getHost(h.db, other.hostId)!.extraLabels).toEqual(["gpu", "linux-sandbox"]);
    expect((await h.operator("PUT", `/api/hosts/${other.hostId}`, { extraLabels: ["gpu", "fast"] })).status).toBe(200);
    expect(getHost(h.db, other.hostId)!.extraLabels).toEqual(["gpu", "fast"]);
  });

  test("a host whose worker is 0.14.1 or before (it does not say that it tests each sandbox): its kind that passes is checked again by itself every five minutes, and a check of the host's containers in between does not put that off", async () => {
    const m = await mac(MEASURED);
    await m.poll();
    expect(m.gate()).toBeNull();
    /** When the engine kind's own check was last stored. */
    const checkedAt = () => {
      const host = getHost(m.h.db, m.hostId)!;
      return host.lastCheck!.offering === LINUX_ARM64_SBX ? host.lastCheckAt! : host.lastCheck!.also![LINUX_ARM64_SBX]!.at;
    };
    expect(ENGINE_CHECK_EVERY_MS).toBe(5 * 60_000);
    const first = checkedAt();
    const again: number[] = [];
    for (let minute = 1; minute <= 12; minute++) {
      m.h.clock.advance(60_000);
      await m.poll();
      await m.poll();
      if (checkedAt() !== (again.at(-1) ?? first)) again.push(checkedAt());
      // Half-way, the host's containers are checked for a reason of their own: a passing check that asks for nothing more.
      if (minute === 3) {
        const host = getHost(m.h.db, m.hostId)!;
        recordCheck(m.h.core, host, { imageRef: host.lastCheck!.imageRef, trigger: "requested", offering: LINUX_ARM64, verification: nativeFacts(host.lastCheck!.imageRef) });
        expect(getHost(m.h.db, m.hostId)!.lastCheck!.offering).toBe(LINUX_ARM64);
        expect(getHost(m.h.db, m.hostId)!.checkRequestedAt).toBe(first + ENGINE_CHECK_EVERY_MS);
      }
    }
    // Measured again about every five minutes — never left for longer, and not at every poll.
    expect(again).toHaveLength(2);
    expect(again[0]! - first).toBeGreaterThanOrEqual(ENGINE_CHECK_EVERY_MS);
    expect(again[0]! - first).toBeLessThan(ENGINE_CHECK_EVERY_MS + 2 * 60_000);
    expect(again[1]! - again[0]!).toBeGreaterThanOrEqual(ENGINE_CHECK_EVERY_MS);
    expect(again[1]! - again[0]!).toBeLessThan(ENGINE_CHECK_EVERY_MS + 2 * 60_000);
    expect(m.gate()).toBeNull();
  });
  // ── Every sandbox validated before it is given a runner (#189): what the server does with a host that says so ──

  /** As a worker after 0.14.1 reports it: every sandbox is tested before its runner, and it counts them. */
  const EACH = { ...MEASURED, validates: "each", validated_ok: "0", validated_failed: "0", probed_at: "1700000000000" };
  const checkedAtOf = (m: Awaited<ReturnType<typeof mac>>) => {
    const host = getHost(m.h.db, m.hostId)!;
    return host.lastCheck!.offering === LINUX_ARM64_SBX ? host.lastCheckAt! : (host.lastCheck!.also?.[LINUX_ARM64_SBX]?.at ?? null);
  };

  test("a host that says it tests each sandbox is not asked for a check by the clock, passing or held, for hours; a check it sends by itself is taken", async () => {
    const m = await mac(EACH);
    await m.poll();
    expect(m.gate()).toBeNull();
    const first = checkedAtOf(m)!;
    expect(getHost(m.h.db, m.hostId)!.checkRequestedAt).toBeNull();
    for (let minute = 1; minute <= 180; minute++) {
      m.h.clock.advance(60_000);
      await m.poll();
      expect(getHost(m.h.db, m.hostId)!.checkRequestedAt).toBeNull();
    }
    // Three hours on: the check of the start is still the one, and the kind is still open — no test is too old.
    expect(checkedAtOf(m)).toBe(first);
    expect(m.gate()).toBeNull();
    expect((await m.engineOffering()).engine).toMatchObject({ hold: null, measuredAt: 1_700_000_000_000, validation: { passed: 0, failed: 0, lastFailure: null } });

    // A sandbox failed its validation on the host: said with the next report — held at once, and counted.
    const failed = { ...EACH, hold: "host_path_mounted", hold_detail: "mount_found", validated_failed: "1", validated_last: "host_path_mounted", validated_last_at: "1700000500000" };
    m.set(failed);
    await m.poll();
    expect(m.gate()).toBe("offering_held");
    expect((await m.engineOffering()).engine).toMatchObject({ hold: { code: "host_path_mounted", detail: HOLD_NOTES.mount_found }, validation: { passed: 0, failed: 1, lastFailure: { code: "host_path_mounted", at: 1_700_000_500_000 } } });
    // Held, it is not asked by the clock either: asking would make nothing, and lift nothing.
    for (let minute = 1; minute <= 60; minute++) {
      m.h.clock.advance(60_000);
      await m.poll();
      expect(getHost(m.h.db, m.hostId)!.checkRequestedAt).toBeNull();
    }
    expect(checkedAtOf(m)).toBe(first);
    expect(m.gate()).toBe("offering_held");
    // The host makes its full check (its owner ran `check`) and sends it unasked: taken, and the hold is gone.
    const passed = { ...EACH, validated_failed: "1", validated_last: "host_path_mounted", validated_last_at: "1700000500000", probed_at: "1700014000000" };
    m.set(passed);
    const host = getHost(m.h.db, m.hostId)!;
    recordCheck(m.h.core, host, { imageRef: host.lastCheck!.imageRef, trigger: "requested", offering: LINUX_ARM64_SBX, verification: { ...nativeFacts(host.lastCheck!.imageRef), measured: passed } });
    expect(getHost(m.h.db, m.hostId)!.checkRequestedAt).toBeNull();
    await m.poll();
    expect(m.gate()).toBeNull();
    expect(checkedAtOf(m)).toBeGreaterThan(first);
    // What failed is still shown, with when.
    expect((await m.engineOffering()).engine).toMatchObject({ hold: null, measuredAt: 1_700_014_000_000, validation: { passed: 0, failed: 1, lastFailure: { code: "host_path_mounted" } } });
  });

  test("a held check of a host that tests each sandbox asks for nothing again; the same check from a host that does not is asked again in five minutes", async () => {
    for (const [evidence, again] of [[{ ...HELD, validates: "each" }, false], [HELD, true]] as const) {
      const m = await mac(evidence);
      await m.poll();
      expect(m.gate()).toBe("offering_held");
      const host = getHost(m.h.db, m.hostId)!;
      const at = m.h.clock.now();
      recordCheck(m.h.core, host, { imageRef: host.lastCheck!.imageRef, trigger: "requested", offering: LINUX_ARM64_SBX, verification: { ...nativeFacts(host.lastCheck!.imageRef), measured: evidence } });
      expect(getHost(m.h.db, m.hostId)!.checkRequestedAt).toBe(again ? at + ENGINE_CHECK_EVERY_MS : null);
    }
  });

  test("the neighbour said to be not applicable: accepted from a host that runs one sandbox at a time, and held where its maximum is above one", async () => {
    const alone = { ...EACH, "sep.peer": "not_applicable" };
    for (const [max, held] of [[0, false], [1, false], [2, true], [8, true]] as const) {
      const m = await mac(alone, max);
      await m.poll();
      expect([max, m.gate()]).toEqual([max, held ? "offering_held" : null]);
      const shown = (await m.engineOffering()).engine!;
      expect(shown.separation.peer).toBe("not_applicable");
      expect(shown.hold?.code ?? null).toBe(held ? "separation_not_measured" : null);
    }
    // Only for the neighbour: no other finding may be "not applicable".
    const m = await mac({ ...alone, "sep.host": "not_applicable" });
    await m.poll();
    expect(m.gate()).toBe("offering_held");
  });

  test("the dashboard says that separation passed where only the clean-up of the test's rules failed: the note changes the hold's own sentence, as on the host (#304)", async () => {
    const m = await mac(MEASURED);
    const PROVED_NOTHING = ENGINE_HOLDS.separation_not_measured.sentence;
    // The note the worker sends when every test passed and only a rule was not seen to be taken away again.
    m.set({ ...EACH, hold: "separation_not_measured", hold_detail: "rules_left_after_test" });
    await m.poll();
    expect(m.gate()).toBe("offering_held");
    const cleanUp = (await m.engineOffering()).engine!.hold!;
    expect(cleanUp).toEqual({ code: "separation_not_measured", ...engineHoldText("separation_not_measured", "rules_left_after_test"), detail: HOLD_NOTES.rules_left_after_test });
    expect(cleanUp.sentence).toStartWith("The test of separation passed");
    expect(cleanUp.sentence).not.toBe(PROVED_NOTHING);
    expect(cleanUp.fix).toBe(ENGINE_HOLDS.separation_not_measured.fix);
    // Any other note of that code, no note, and a note this release does not know: the code's own sentence, as before.
    for (const note of ["rule_not_removed", "test_sandbox_left", undefined, "rules_left_after_test; rm -rf /"]) {
      m.set({ ...EACH, hold: "separation_not_measured", ...(note === undefined ? {} : { hold_detail: note }) });
      await m.poll();
      const other = (await m.engineOffering()).engine!.hold!;
      expect(other.sentence).toBe(PROVED_NOTHING);
      expect(other.detail).toBe(holdNoteText(note));
    }
    // The same note beside another code changes nothing of that code's sentence.
    m.set({ ...EACH, hold: "host_path_mounted", hold_detail: "rules_left_after_test" });
    await m.poll();
    expect((await m.engineOffering()).engine!.hold!.sentence).toBe(ENGINE_HOLDS.host_path_mounted.sentence);
    // A hold the server found itself is never said with a note of the host's: only the host's own word carries its note.
    const state = (measured: Record<string, string>) => ({ key: LINUX_ARM64_SBX, reported: { measured } }) as Parameters<typeof engineHoldNote>[0];
    const said = { ...EACH, hold: "separation_not_measured", hold_detail: "rules_left_after_test" };
    expect(engineHoldNote(state(said), holdOf(said, "arm64"))).toBe("rules_left_after_test");
    expect(engineHoldNote(state(said), { code: "separation_not_measured", detail: "sep.peer = not_applicable beside a maximum above 1" })).toBeNull();
    expect(engineHoldNote(state(said), { code: "label_collision", detail: "studio carries sbx" })).toBeNull();
    expect(engineHoldNote(state(said), null)).toBeNull();
    expect(engineHoldNote(state({ ...EACH, hold: "separation_not_measured" }), holdOf({ ...EACH, hold: "separation_not_measured" }, "arm64"))).toBeNull();
  });

  test("the sentences of a hold are true of a job's own sandbox too: only what a full check's stand-in alone can meet is said of \"a test sandbox\" (#312)", () => {
    // What only a stand-in of a full check can meet: it could not be made, one was left, and the listener started inside one.
    const STAND_IN_ONLY = ["test_sandbox_left", "sandbox_not_made", "no_inner_listener", "inner_address_unread", "inner_listener_deaf", "inner_listener_unread"];
    for (const [note, sentence] of Object.entries(HOLD_NOTES)) {
      if (STAND_IN_ONLY.includes(note)) expect(sentence).toMatch(/test sandbox/i);
      else expect(sentence).not.toMatch(/test sandbox/i);
    }
    for (const { sentence, fix } of Object.values(ENGINE_HOLDS)) expect(sentence + fix).not.toMatch(/test sandbox/i);
    expect(engineHoldText("separation_not_measured", "rules_left_after_test").sentence).not.toMatch(/test sandbox/i);
    expect(HOLD_NOTES.mount_found).toStartWith("Something of the host's is shared into a sandbox under test");
    expect(ENGINE_HOLDS.separation_failed.sentence).toBe("Data sent from inside a sandbox under test arrived where it must not.");
    const reached = judgeProbe({ control: true, controlAfter: true, hostLan: null, hostLoopback: true, hostDirect: null, peerRule: false, peerDirect: false });
    expect(reached.observed).toStartWith("Data sent from inside a sandbox under test arrived at");
  });

  test("what a host says of its validations is read strictly, and only from a host that says it tests each sandbox", () => {
    expect(engineView(MEASURED, null).validation).toBeNull();
    expect(engineView({ ...MEASURED, validated_ok: "4", validated_failed: "1" }, null).validation).toBeNull();
    expect(engineView({ ...EACH, validated_ok: "12", validated_failed: "3", validated_last: "separation_failed", validated_last_at: "1700000000123" }, null).validation).toEqual({ recheckAt: null, passed: 12, failed: 3, lastFailure: { code: "separation_failed", at: 1_700_000_000_123 } });
    // Words of a host's own never reach the dashboard through it: a code is lower-case letters, a count is digits.
    expect(engineView({ ...EACH, validated_ok: "many", validated_failed: "-1", validated_last: "rm -rf / <script>", validated_last_at: "yesterday" }, null).validation).toEqual({ recheckAt: null, passed: 0, failed: 0, lastFailure: null });
    // The one automatic re-check of a hold: when it was made, or nothing.
    expect(engineView({ ...EACH, recheck_at: "1700000300000" }, null).validation?.recheckAt).toBe(1_700_000_300_000);
    expect(engineView({ ...EACH, recheck_at: "soon" }, null).validation?.recheckAt).toBeNull();
    expect(engineView({ ...MEASURED, recheck_at: "1700000300000" }, null).validation).toBeNull();
    expect(engineView({ ...EACH, validates: "sometimes" }, null).validation).toBeNull();
    // The new keys are among what a report may carry, in the order they are sent, within the limit of keys.
    for (const key of ["validates", "validated_ok", "validated_failed", "validated_last", "validated_last_at"] as const) expect(MEASURED_KEYS).toContain(key);
    expect(MEASURED_KEYS.length).toBeLessThanOrEqual(32);
    expect(orderedMeasured({ ...EACH, "sep.peer": "not_applicable" })).toMatchObject({ validates: "each", "sep.peer": "not_applicable" });
  });
});
