/**
 * The `sbx-sandbox` launch method (013, increment B) against a scripted `sbx` (worker/testing-sbx.ts). No
 * real sandbox is made here and nothing here says one would behave so: what a Mac does is for
 * specs/013-engine-runners/evidence/acceptance-sbx-mac.md. What is shown is what the worker does and does
 * not run, where the launch secret goes, and that an offering whose gates were not measured true is held.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { LINUX_ARM64_SBX } from "../../shared/offerings";
import { holdOf } from "../../shared/separation";
import { allowList, engineRoot, readBlocked, releaseAllowList, writeSbxConfig, type SbxConfig } from "../engine-config";
import { bunCommandRunner, childEnv } from "../exec";
import type { LaunchMethod, MethodContext } from "../method";
import { PLATFORMS } from "../platform";
import { DEFAULT_RUNNER_LIMITS } from "../../shared/resources";
import { FAKE_LAN, FakeSbxMac } from "../testing-sbx";
import { methodsOf, METHODS, sbxSandbox, dockerContainer } from "./index";
import { createSbxMethod, LAUNCHER, markOf, sandboxName, type SbxMeasurement } from "./sbx";
import { createSbx, SBX_UNSET, SbxRefused, sbxRefusal } from "./sbx-env";
import { assertWorkspace, FolderRefused, makeRoot, makeWorkspace, removeWorkspace } from "./sbx-folder";

const IMAGE = "ghcr.io/example/runner:1";
const HOST = "host_test";
const MARK = markOf(HOST);
const RUNNER = "rnr_one";
const SECRET = "JIT-" + "s3cr3t-configuration-".repeat(40);
const uid = process.getuid!();

const config = (mac: FakeSbxMac, over: Partial<SbxConfig> = {}): SbxConfig => ({
  sbxPath: mac.sbxPath,
  enabledAt: 1,
  cpus: 2,
  memoryMb: 4096,
  runner: { version: "2.330.0", sha256: "a".repeat(64) },
  template: null,
  folder: "empty",
  wildcards: "none",
  allow: [],
  probeLan: true,
  ...over,
});

const stops: AbortController[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop.abort();
});

async function setUp(over: Partial<SbxConfig> = {}, prepare: (mac: FakeSbxMac) => void = () => {}, max: number | null = 2) {
  const mac = new FakeSbxMac();
  prepare(mac);
  const home = mkdtempSync(join(tmpdir(), "rm-sbx-"));
  await writeSbxConfig(home, config(mac, over));
  await makeRoot(engineRoot(home));
  const log: string[] = [];
  const stop = new AbortController();
  stops.push(stop);
  let now = 1_800_000_000_000;
  const context: MethodContext = {
    runner: mac,
    env: {},
    processArch: "arm64",
    platform: PLATFORMS.darwin,
    now: () => now,
    log: (line) => log.push(line),
    delayMs: 1,
    signal: stop.signal,
    maxRunners: async () => 2,
    resources: async () => ({ limits: DEFAULT_RUNNER_LIMITS }),
    home,
    hostId: HOST,
    offeringMax: async () => max,
  };
  const method = createSbxMethod(context, { lanAddress: () => FAKE_LAN });
  const check = async () => (await method.measure({ offering: LINUX_ARM64_SBX, imageRef: IMAGE, purpose: "check" })) as SbxMeasurement;
  const launchMeasure = async () => (await method.measure({ offering: LINUX_ARM64_SBX, imageRef: IMAGE, purpose: "launch" })) as SbxMeasurement;
  return { mac, home, log, method, check, launchMeasure, stop, root: engineRoot(home), advance: (ms: number) => void (now += ms) };
}

const reservations = () => {
  const held: unknown[] = [];
  return { held: () => held, hold: (placement: unknown) => void held.push(placement) };
};

/** A runner made ready and started, as the loop does it. */
async function start(method: LaunchMethod, measurement: SbxMeasurement, id = RUNNER, jitConfig = SECRET) {
  const runner = { id, name: `rm-${id}` };
  const placed = await method.place(reservations());
  if ("refused" in placed) throw new Error(placed.refused);
  const unready = await method.ready!({ runner, hostId: HOST, measurement, placement: placed.placement, stopped: new AbortController().signal, deadline: Date.now() + 60_000 });
  if (unready !== null) return { unready, outcome: null };
  return { unready: null, outcome: await method.run({ runner, hostId: HOST, measurement, placement: placed.placement, jitConfig }) };
}

describe("where the method exists", () => {
  test("only a build for an Apple Silicon Mac has it; a Linux build's methods do not hold it", () => {
    expect(methodsOf("darwin", "arm64")).toEqual([dockerContainer, sbxSandbox]);
    for (const [platform, arch] of [["linux", "x64"], ["linux", "arm64"], ["darwin", "x64"], ["win32", "arm64"]] as const) {
      expect(methodsOf(platform, arch)).toEqual([dockerContainer]);
    }
    // This suite runs where the worker is built for: what that build has is said by the same function.
    expect(METHODS).toEqual(methodsOf(process.platform, process.arch));
    if (process.platform === "linux") expect(METHODS).not.toContain(sbxSandbox);
  });

  test("it runs the one offering, and on nothing but a Mac's own ARM64", async () => {
    const { method } = await setUp();
    expect(method.runs({ os: "linux", arch: "arm64", method: "sbx-sandbox" })).toBe(true);
    expect(method.runs({ os: "linux", arch: "x64", method: "sbx-sandbox" })).toBe(false);
    expect(method.runs({ os: "linux", arch: "arm64", method: "docker-container" })).toBe(false);
    const linux = createSbxMethod({ runner: new FakeSbxMac(), env: {}, processArch: "arm64", platform: PLATFORMS.linux, now: Date.now, log: () => {}, delayMs: 1, signal: new AbortController().signal, maxRunners: async () => 1, resources: async () => ({ limits: DEFAULT_RUNNER_LIMITS }), home: "/nonexistent", hostId: HOST });
    expect(linux.runs({ os: "linux", arch: "arm64", method: "sbx-sandbox" })).toBe(false);
    expect(await linux.offerings({} as never)).toEqual([]);
  });

  test("a Mac whose owner never turned it on offers nothing of it and runs no `sbx` command", async () => {
    const mac = new FakeSbxMac();
    const home = mkdtempSync(join(tmpdir(), "rm-sbx-off-"));
    const method = createSbxMethod({ runner: mac, env: {}, processArch: "arm64", platform: PLATFORMS.darwin, now: Date.now, log: () => {}, delayMs: 1, signal: new AbortController().signal, maxRunners: async () => 1, resources: async () => ({ limits: DEFAULT_RUNNER_LIMITS }), home, hostId: HOST });
    expect(await method.offerings({} as never)).toEqual([]);
    expect(await method.list()).toEqual([]);
    await method.sweep!("start");
    expect(await method.remove(RUNNER)).toEqual({ removed: true });
    expect(mac.calls).toEqual([]);
  });
});

describe("the commands the worker may run", () => {
  test("every command carries the recorded path and has the owner's agent, tokens and tool variables taken out of its environment", async () => {
    const { mac, check } = await setUp();
    await check();
    expect(mac.sbxCalls.length).toBeGreaterThan(20);
    for (const call of mac.calls) if (call.argv[0]!.endsWith("/sbx")) expect(call.argv[0]).toBe(mac.sbxPath);
    for (const call of mac.sbxCalls) {
      expect(call.options.unset).toEqual(SBX_UNSET);
      expect(call.options.env).toBeUndefined();
    }
    expect(childEnv({ PATH: "/bin", SSH_AUTH_SOCK: "/tmp/agent", GH_TOKEN: "t", GITHUB_TOKEN: "t", DOCKER_HOST: "tcp://x", DOCKER_CONTEXT: "c", SBX_DEBUG: "1", HOME: "/h" }, { unset: SBX_UNSET })).toEqual({ PATH: "/bin", HOME: "/h" });
  });

  test("a real child does not see what was taken out, and runs where it was told to", async () => {
    const before = { ...process.env };
    Object.assign(process.env, { SSH_AUTH_SOCK: "/tmp/agent.sock", GH_TOKEN: "ghp_x", GITHUB_TOKEN: "ghs_x", DOCKER_HOST: "tcp://example", SBX_SOMETHING: "1" });
    try {
      const cwd = mkdtempSync(join(tmpdir(), "rm-cwd-"));
      const child = await bunCommandRunner.run(["/bin/sh", "-c", "env; pwd"], { unset: SBX_UNSET, cwd });
      expect(child.exitCode).toBe(0);
      expect(child.stdout).not.toMatch(/SSH_AUTH_SOCK|GH_TOKEN|GITHUB_TOKEN|DOCKER_HOST|SBX_SOMETHING/);
      expect(child.stdout).toContain("PATH=");
      expect(child.stdout.trim().split("\n").at(-1)).toMatch(new RegExp(`${cwd.split("/").at(-1)}$`));
    } finally {
      for (const key of ["SSH_AUTH_SOCK", "GH_TOKEN", "GITHUB_TOKEN", "DOCKER_HOST", "SBX_SOMETHING"]) if (!(key in before)) delete process.env[key];
    }
  });

  test("nothing that changes the installation, lends the host's files or engine, or touches what is not ours can be run at all", async () => {
    const ours = `rm-${MARK}-rnr_x`;
    const refused: string[][] = [
      ["settings", "set", "ssh.agentForwardingEnabled", "false"],
      ["settings", "get", "telemetry.disabled"],
      ["daemon", "restart"],
      ["policy", "init", "deny-all"],
      ["policy", "reset"],
      ["policy", "allow", "network", "github.com"],
      ["policy", "allow", "network", "--sandbox", "someone-elses", "github.com"],
      ["policy", "allow", "network", "--sandbox", ours, "*"],
      ["policy", "allow", "network", "--sandbox", ours, "localhost"],
      ["policy", "allow", "network", "--sandbox", ours, "localhost:8080"],
      ["policy", "allow", "network", "--sandbox", ours, "10.0.0.1"],
      ["policy", "allow", "network", "--sandbox", ours, "192.168.1.10"],
      ["policy", "allow", "network", "--sandbox", ours, "host.docker.internal"],
      ["secret", "set", "GH_TOKEN"],
      ["secret", "ls"],
      ["login"],
      ["logout"],
      ["rm", "--all"],
      ["rm", "--force", "someone-elses"],
      ["rm", ours],
      ["prune"],
      ["reset"],
      ["template", "save", ours, "x"],
      ["run", "-d", "--no-input", "--name", "someone-elses", "shell"],
      ["run", "--no-input", "--name", ours, "shell"],
      ["run", "-d", "--no-input", "--name", ours, "-e", "A=b", "shell"],
      ["run", "-d", "--no-input", "--name", ours, "--mount", "/var/run/docker.sock", "shell"],
      ["run", "-d", "--no-input", "--name", ours, "--volume", "/:/host", "shell"],
      ["run", "-d", "--no-input", "--name", ours, "--publish", "80:80", "shell"],
      ["run", "-d", "--no-input", "--name", ours, "--privileged", "shell"],
      ["run", "-d", "--no-input", "--name", ours, "--cloud", "shell"],
      ["exec", "someone-elses", "/bin/sh", "-c", "id"],
      ["exec", "--tty", ours, "/bin/sh"],
    ];
    for (const args of refused) expect([args.join(" "), sbxRefusal(args) !== null]).toEqual([args.join(" "), true]);
    const mac = new FakeSbxMac();
    await expect(createSbx(mac, mac.sbxPath).run(["settings", "set", "ssh.agentForwardingEnabled", "false"])).rejects.toBeInstanceOf(SbxRefused);
    expect(mac.calls).toEqual([]);
    // The host's loopback is allowed to a test sandbox alone, for one port: the control of the test by data.
    expect(sbxRefusal(["policy", "allow", "network", "--sandbox", `rm-${MARK}-probe-1700000000000-a`, "localhost:40123"])).toBeNull();
  });

  test("a whole check and a whole job change no setting, set no rule that is not one sandbox's, and remove nothing but what they made", async () => {
    const { mac, method, check } = await setUp();
    const measurement = await check();
    expect(measurement.hold).toBeNull();
    await start(method, measurement);
    await method.remove(RUNNER);
    expect(new Set(mac.verbs())).toEqual(new Set(["version", "daemon status", "diagnose", "ls", "policy ls", "settings get", "secret ls", "run", "exec", "policy allow", "policy log", "rm"]));
    for (const args of mac.sbxArgs()) {
      if (args[0] === "policy" && args[1] === "allow") expect(args.slice(2, 4)).toEqual(["network", "--sandbox"]);
      if (args[0] === "rm") expect(args).toEqual(["rm", "--force", expect.stringMatching(new RegExp(`^rm-${MARK}-`))]);
      if (args[0] === "run") {
        expect(args.join(" ")).not.toMatch(/docker\.sock|--privileged|--mount|--volume|--publish| -e |--env|--kit|--clone|--cloud/);
        expect(args).toContain("-d");
      }
    }
    // Nothing is left: no sandbox, no folder.
    expect(mac.names()).toEqual([]);
  });
});

describe("the empty folder", () => {
  const fresh = () => {
    const root = join(mkdtempSync(join(tmpdir(), "rm-ws-")), "engine-sbx");
    mkdirSync(root, { mode: 0o700 });
    return root;
  };

  test("made exclusively, private to the worker's account, and seen empty", async () => {
    const root = fresh();
    const ws = await makeWorkspace(root, RUNNER, uid);
    expect(ws).toBe(join(root, RUNNER, "ws"));
    expect(lstatSync(ws).mode & 0o777).toBe(0o700);
    expect(lstatSync(join(root, RUNNER)).mode & 0o777).toBe(0o700);
    expect(readdirSync(ws)).toEqual([]);
    // A second one of the same name is refused, never taken over.
    await expect(makeWorkspace(root, RUNNER, uid)).rejects.toThrow(/already there/);
  });

  test("refuses a folder that is a symbolic link, is not empty, belongs to another account or is open to others", async () => {
    const root = fresh();
    // Something else put a link where the folder would be.
    symlinkSync(tmpdir(), join(root, "rnr_link"));
    await expect(makeWorkspace(root, "rnr_link", uid)).rejects.toBeInstanceOf(FolderRefused);
    // The folder inside is a link to somewhere of the owner's.
    mkdirSync(join(root, "rnr_inner"), { mode: 0o700 });
    symlinkSync(tmpdir(), join(root, "rnr_inner", "ws"));
    await expect(assertWorkspace(root, "rnr_inner", uid)).rejects.toThrow(/symbolic link/);
    // Not empty at the moment of use.
    await makeWorkspace(root, "rnr_full", uid);
    writeFileSync(join(root, "rnr_full", "ws", "key"), "x");
    await expect(assertWorkspace(root, "rnr_full", uid)).rejects.toThrow(/not empty/);
    // Another account's.
    await makeWorkspace(root, "rnr_other", uid);
    await expect(assertWorkspace(root, "rnr_other", uid + 1)).rejects.toThrow(/another account/);
    await expect(makeWorkspace(root, "rnr_foreign", uid + 1)).rejects.toThrow(/another account/);
    // Open to others.
    await makeWorkspace(root, "rnr_open", uid);
    chmodSync(join(root, "rnr_open", "ws"), 0o777);
    await expect(assertWorkspace(root, "rnr_open", uid)).rejects.toThrow(/written by others/);
    chmodSync(join(root, "rnr_open", "ws"), 0o750);
    await expect(assertWorkspace(root, "rnr_open", uid)).rejects.toThrow(/not private/);
    // Names that would leave the directory.
    for (const bad of ["..", ".", "a/b", "", "x y"]) await expect(makeWorkspace(root, bad, uid)).rejects.toBeInstanceOf(FolderRefused);
  });

  test("deleted with everything a job left in it, without following a link out of it", async () => {
    const root = fresh();
    const outside = mkdtempSync(join(tmpdir(), "rm-outside-"));
    writeFileSync(join(outside, "precious"), "keep");
    const ws = await makeWorkspace(root, RUNNER, uid);
    mkdirSync(join(ws, "deep", "er"), { recursive: true });
    writeFileSync(join(ws, "deep", "er", "file"), "x");
    symlinkSync(outside, join(ws, "link-to-dir"));
    symlinkSync(join(outside, "precious"), join(ws, "deep", "link-to-file"));
    expect(await removeWorkspace(root, RUNNER)).toEqual({ removed: true });
    expect(existsSync(join(root, RUNNER))).toBe(false);
    expect(readdirSync(outside)).toEqual(["precious"]);
    // A link put in the folder's own place is taken away as a name; what it points at is untouched.
    symlinkSync(outside, join(root, "rnr_swapped"));
    expect(await removeWorkspace(root, "rnr_swapped")).toEqual({ removed: true });
    expect(readdirSync(outside)).toEqual(["precious"]);
    expect(await removeWorkspace(root, "rnr_never")).toEqual({ removed: true });
    expect((await removeWorkspace(root, "../x")).removed).toBe(false);
  });
});

describe("held: an offering whose gates were not measured true serves no job", () => {
  const cases: Array<[string, (mac: FakeSbxMac) => void, Partial<SbxConfig>?]> = [
    ["engine_tool_too_old", (mac) => (mac.version = "sbx version 0.56.9")],
    ["engine_tool_missing", (mac) => (mac.version = "")],
    ["engine_tool_not_usable", (mac) => ((mac.daemon = false), (mac.daemonStarts = false))],
    ["virtualisation_unavailable", (mac) => (mac.virtualization = "unsupported")],
    ["engine_sign_in_needed", (mac) => (mac.signedIn = false)],
    ["engine_policy_not_set", (mac) => (mac.policy = [])],
    ["host_agent_forwarded", (mac) => (mac.forwarding = "true")],
    ["host_agent_forwarded", (mac) => (mac.forwarding = "")],
    ["host_agent_forwarded", (mac) => (mac.socketPath = "/Users/owner/.ssh/agent.sock")],
    ["host_credential_injectable", (mac) => (mac.globalSecrets = [{ name: "GH_TOKEN" }])],
    ["template_missing", () => {}, { runner: null }],
    ["template_missing", () => {}, { template: "running-man/runner:2.330.0" }],
    ["template_missing", (mac) => (mac.downloadFails = true)],
    ["inner_engine_missing", (mac) => (mac.innerEngine = "missing")],
    ["host_engine_reachable", (mac) => (mac.innerEngine = "remote")],
    ["separation_not_measured", (mac) => (mac.innerEngine = "other_kernel")],
    ["host_path_mounted", (mac) => (mac.extraMounts = ["/Users/owner"])],
    ["host_agent_reachable", (mac) => (mac.sshAuthSock = "/run/host-services/ssh-auth.sock")],
    ["host_agent_reachable", (mac) => mac.sockets.push("/run/host-services/ssh-auth.sock")],
    ["host_agent_reachable", (mac) => (mac.answeringSockets = ["/tmp/x/unnamed.sock"])],
    ["secret_channel_unavailable", (mac) => (mac.stdinBroken = true)],
    ["separation_not_measured", (mac) => (mac.controlBroken = true)],
    ["separation_not_measured", (mac) => (mac.innerDead = true)],
    ["separation_not_measured", (mac) => (mac.runFails = "no space left")],
    ["separation_failed", (mac) => mac.leaks.add("lan")],
  ];

  test.each(cases.map(([code, prepare, over]) => [code, prepare, over ?? {}] as const))("%s", async (code, prepare, over) => {
    const { mac, method, check, launchMeasure, log } = await setUp(over, prepare);
    const measurement = await check();
    expect(measurement.hold?.code).toBe(code);
    expect(measurement.verdict.pass).toBe(false);
    expect(measurement.verdict.reasons[0]).toMatchObject({ code: "offering_held", check: "offering" });
    expect(measurement.facts.measured).toMatchObject({ kind: "engine", hold: code });
    // The server, given the same measurements, holds it as well.
    expect(holdOf(measurement.facts.measured, "arm64")?.code).toBe(code);
    // Reported as present and held, with what was measured: never as absent.
    const [offered] = (await method.offerings({} as never))!;
    expect(offered).toMatchObject({ os: "linux", arch: "arm64", method: "sbx-sandbox", max: 0, evidence: { kind: "engine", hold: code } });
    // And a launch is refused before any sandbox is made or anything is claimed.
    const before = mac.sbxArgs().filter((args) => args[0] === "run").length;
    const launch = await launchMeasure();
    expect(launch.verdict.pass).toBe(false);
    expect(await method.ready!({ runner: { id: RUNNER, name: "rm-x" }, hostId: HOST, measurement: launch, placement: "p", stopped: new AbortController().signal, deadline: 0 })).toMatch(/^held: /);
    expect(mac.sbxArgs().filter((args) => args[0] === "run").length).toBe(before);
    // Whatever was made to measure is gone.
    expect(mac.names()).toEqual([]);
    expect(log.join("\n")).toContain(`held (${code})`);
  });

  test("nothing is made at all while a setting of the installation holds it: no sandbox exists with the owner's agent forwarded", async () => {
    const { mac, check } = await setUp({}, (m) => (m.forwarding = "true"));
    const measurement = await check();
    expect(measurement.hold).toMatchObject({ code: "host_agent_forwarded", detail: "ssh.agentForwardingEnabled = true" });
    expect(mac.verbs()).not.toContain("run");
    expect(mac.verbs()).not.toContain("exec");
    // The worker did not change it, and has no command that could.
    expect(mac.forwarding).toBe("true");
    expect(mac.sbxArgs().some((args) => args[0] === "settings" && args[1] !== "get")).toBe(false);
  });

  test("a setting turned unsafe after the check stops the next launch: read again, without a probe", async () => {
    const { mac, method, check, launchMeasure } = await setUp();
    expect((await check()).hold).toBeNull();
    const probes = mac.sbxArgs().filter((args) => args[0] === "run").length;
    expect((await launchMeasure()).verdict.pass).toBe(true);
    mac.forwarding = "true";
    const launch = await launchMeasure();
    expect(launch.hold?.code).toBe("host_agent_forwarded");
    expect(launch.verdict.pass).toBe(false);
    mac.forwarding = "false";
    mac.globalSecrets = [{ name: "ANTHROPIC_API_KEY" }];
    expect((await launchMeasure()).hold?.code).toBe("host_credential_injectable");
    // A launch makes no probe.
    expect(mac.sbxArgs().filter((args) => args[0] === "run").length).toBe(probes);
    expect(await method.list()).toEqual([]);
  });

  test("before any check has been made the offering is held as not measured, which is not safe", async () => {
    const { method, launchMeasure } = await setUp();
    const [offered] = (await method.offerings({} as never))!;
    expect(offered!.evidence).toMatchObject({ kind: "engine", hold: "separation_not_measured" });
    expect((await launchMeasure()).verdict.pass).toBe(false);
  });

  test("three launches in a row that fail hold it, until a check passes again", async () => {
    const { mac, method, check, advance } = await setUp();
    const measurement = await check();
    mac.runFails = "the daemon refused";
    for (const id of ["rnr_a", "rnr_b", "rnr_c"]) expect((await start(method, measurement, id)).unready).toContain("the daemon refused");
    expect((await method.offerings({} as never))![0]!.evidence).toMatchObject({ hold: "launches_failing" });
    mac.runFails = null;
    advance(6 * 60_000);
    expect((await check()).hold).toBeNull();
    expect((await method.offerings({} as never))![0]!.evidence!.hold).toBeUndefined();
  });
});

describe("the test by data", () => {
  test("passes only when the control arrived and nothing else did, and says what was not measured", async () => {
    const { mac, check, root } = await setUp();
    const measurement = await check();
    expect(measurement.hold).toBeNull();
    expect(measurement.verdict.pass).toBe(true);
    expect(measurement.facts.measured).toMatchObject({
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
      // Never shown as kept apart: nothing of the worker's listens on the network.
      "sep.lan": "not_measured",
      egress: "limited",
      egress_names: "31",
      cpus: "2",
      memory_mb: "4096",
      own_kernel: "by_method",
      survives_worker: "not_measured",
    });
    expect(measurement.facts.measured!.hold).toBeUndefined();
    expect(holdOf(measurement.facts.measured, "arm64")).toBeNull();
    // Two test sandboxes, each with an empty folder of its own, made in that folder, and both gone.
    const runs = mac.sbxCalls.filter((call) => call.args[0] === "run");
    expect(runs.map((call) => call.args[call.args.indexOf("--name") + 1])).toEqual([expect.stringMatching(new RegExp(`^rm-${MARK}-probe-\\d+-a$`)), expect.stringMatching(new RegExp(`^rm-${MARK}-probe-\\d+-b$`))]);
    for (const call of runs) expect(call.options.cwd).toBe(call.args.at(-1));
    expect(mac.names()).toEqual([]);
    expect(readdirSync(root)).toEqual([]);
    // The only loopback rule there ever is: one port, on a test sandbox.
    const loopback = mac.sbxArgs().filter((args) => args[1] === "allow" && args[5]!.startsWith("localhost"));
    expect(loopback).toHaveLength(1);
    expect(loopback[0]![4]).toMatch(/-probe-\d+-a$/);
  });

  test.each([
    ["lan", "sep.host"],
    ["loopback", "sep.host"],
    ["direct", "sep.host"],
    ["rule", "sep.peer"],
    ["peer", "sep.peer"],
  ] as const)("a value that arrives over %s holds it as failed, whatever answered the connection", async (leak, finding) => {
    const { mac, check } = await setUp({}, (m) => m.leaks.add(leak));
    const measurement = await check();
    expect(measurement.hold?.code).toBe("separation_failed");
    expect(measurement.facts.measured![finding]).toBe("reached");
    expect(measurement.facts.measured!["sep.observed"]).toContain("arrived at");
    expect(measurement.verdict.pass).toBe(false);
    expect(mac.names()).toEqual([]);
  });

  test("a control that does not arrive proves nothing: every finding reads not measured, and it is held", async () => {
    const { check } = await setUp({}, (m) => (m.controlBroken = true));
    const measurement = await check();
    expect(measurement.hold).toMatchObject({ code: "separation_not_measured" });
    expect(measurement.facts.measured).toMatchObject({ "sep.control": "not_reached", "sep.host": "not_measured", "sep.peer": "not_measured", "sep.lan": "not_measured" });
    expect(measurement.facts.measured!["sep.observed"]).toContain("control did not arrive");
  });

  test("without a LAN address to listen on the host is judged by its loopback alone, and that is said", async () => {
    const { check } = await setUp({ probeLan: false });
    const measurement = await check();
    expect(measurement.hold).toBeNull();
    expect(measurement.facts.measured!["sep.observed"]).toContain("own LAN address was not tried");
  });

  test("asked again by the server within five minutes it is not made again; a person's `check` always makes one", async () => {
    const { mac, check, advance } = await setUp();
    await check();
    const made = () => mac.sbxArgs().filter((args) => args[0] === "run").length;
    expect(made()).toBe(2);
    advance(60_000);
    expect((await check()).hold).toBeNull();
    expect(made()).toBe(2);
    advance(5 * 60_000);
    await check();
    expect(made()).toBe(4);
  });
});

describe("a job", () => {
  test("the one-job configuration goes to the sandbox on standard input, and is in no argument, no environment, no file and no log", async () => {
    const { mac, method, check, log, home, root } = await setUp();
    const measurement = await check();
    const { unready, outcome } = await start(method, measurement);
    expect(unready).toBeNull();
    expect(outcome).toEqual({ exitCode: 0, neverStarted: null });
    const session = mac.sbxCalls.filter((call) => call.options.stdin?.includes(SECRET));
    expect(session).toHaveLength(1);
    expect(session[0]!.args).toEqual(["exec", "-i", "--no-progress", sandboxName(MARK, RUNNER), "/bin/bash", "-c", LAUNCHER]);
    expect(session[0]!.options.stdin).toBe(`${SECRET}\n`);
    // The launcher is the same bytes for every job and holds no secret.
    expect(LAUNCHER).not.toContain(SECRET);
    expect(LAUNCHER).toContain("unset GH_TOKEN GITHUB_TOKEN SSH_AUTH_SOCK");
    expect(LAUNCHER).toContain("DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1");
    for (const call of mac.sbxCalls) {
      expect(call.args.join(" ")).not.toContain(SECRET);
      expect(JSON.stringify(call.options.env ?? {})).not.toContain(SECRET);
    }
    expect(log.join("\n")).not.toContain(SECRET);
    // Nothing of it in the worker's state directory, nor in the sandbox's folder.
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
    for (const file of walk(join(home, ".config"))) expect(Bun.file(file).text()).resolves.not.toContain(SECRET);
    expect(readdirSync(join(root, RUNNER, "ws"))).toEqual([]);
  });

  test("the sandbox is new, made detached in its own empty folder, given only the allow list, and holds the verified runner before anything is claimed", async () => {
    const { mac, method, check, root } = await setUp();
    const measurement = await check();
    mac.sbxCalls.length = 0;
    mac.holdSessions = true;
    const running = start(method, measurement);
    const name = sandboxName(MARK, RUNNER);
    while (!mac.sessions.has(name)) await new Promise((resolve) => setImmediate(resolve));
    const made = mac.sbxCalls.find((call) => call.args[0] === "run")!;
    const ws = join(root, RUNNER, "ws");
    expect(made.args).toEqual(["run", "-d", "--no-input", "--no-progress", "--name", name, "--cpus", "2", "--memory", "4096m", "--page-size", "4k", "--skills=off", "shell", ws]);
    expect(made.options.cwd).toBe(ws);
    const allowed = mac.sbxArgs().filter((args) => args[1] === "allow").map((args) => args[5]!);
    expect(allowed).toEqual(allowList(config(mac)));
    expect(allowed).toHaveLength(31);
    expect(allowed.some((target) => target.includes("*") || target.startsWith("localhost") || /^\d/.test(target))).toBe(false);
    expect([...mac.sandboxes.get(name)!.rules].sort()).toEqual([...allowed].sort());
    // In order: made, allowed, the runner fetched and its machine read — and only then the session.
    const order = mac.sbxArgs().map((args) => (args[0] === "exec" ? (args.includes(LAUNCHER) ? "session" : args.at(-3) === "bash" ? "download" : "exec") : args[0] === "policy" ? `policy ${args[1]}` : args[0]));
    expect(order.indexOf("run")).toBeLessThan(order.indexOf("policy allow"));
    expect(order.lastIndexOf("policy allow")).toBeLessThan(order.indexOf("download"));
    expect(order.indexOf("download")).toBeLessThan(order.indexOf("session"));
    expect(await method.list()).toEqual([{ runnerId: RUNNER, containerId: name, state: "running", exitCode: null, hostLabel: null }]);
    expect(await method.job(name)).toBe("none");
    mac.sandboxes.get(name)!.job = true;
    expect(await method.job(name)).toBe("running");
    mac.endSession(name);
    expect((await running).outcome).toEqual({ exitCode: 0, neverStarted: null });
  });

  test("what the session ends with says nothing of the job: 0 is not a pass, and only 125 and 127 mean it never started", async () => {
    for (const [exit, never] of [[0, false], [1, false], [143, false], [125, true]] as const) {
      const { mac, method, check } = await setUp({}, (m) => ((m.sessionExit = exit), (m.sessionError = `Error: something about ${SECRET}`)));
      const { outcome } = await start(method, await check());
      expect(outcome!.exitCode).toBe(exit);
      expect(outcome!.neverStarted === null).toBe(!never);
      expect(mac.names()).toEqual([sandboxName(MARK, RUNNER)]);
    }
    // No runner program in the sandbox: the session cannot start it.
    const { mac, method, check } = await setUp({}, (m) => (m.elf = " b7 00\n"));
    const measurement = await check();
    const runner = { id: RUNNER, name: "rm-x" };
    mac.sandboxes.set(sandboxName(MARK, RUNNER), { running: true, rules: new Set(), ws: null, cwd: undefined, hasRunner: false, listener: false, job: false, inner: null });
    const outcome = await method.run({ runner, hostId: HOST, measurement, placement: "p", jitConfig: SECRET });
    expect(outcome).toMatchObject({ exitCode: 127 });
    expect(outcome.neverStarted).toContain("could not be started");
    expect(outcome.neverStarted).not.toContain(SECRET);
  });

  test("a runner program that is not ARM64, a download that fails its digest, or a name that cannot be allowed: nothing is claimed", async () => {
    for (const [prepare, why] of [
      [(m: FakeSbxMac) => (m.elf = " 3e 00\n"), /not ARM64 \(3e 00\)/],
      [(m: FakeSbxMac) => (m.allowFails = "api.github.com"), /api\.github\.com could not be allowed/],
    ] as const) {
      const { mac, method, check } = await setUp();
      const measurement = await check();
      prepare(mac);
      const { unready } = await start(method, measurement);
      expect(unready).toMatch(why);
      expect(mac.sbxCalls.some((call) => call.options.stdin?.includes(SECRET))).toBe(false);
      // What was half-made is taken away by `remove`, as the loop asks.
      expect(await method.remove(RUNNER)).toEqual({ removed: true });
      expect(mac.names()).toEqual([]);
    }
  });

  test("the switches for what was not proved: a template, no folder, patterns in the allow list", async () => {
    const template = "running-man/runner:2.330.0-1";
    const { mac, method, check } = await setUp({ template, folder: "none", wildcards: "all" }, (m) => (m.templates = [{ name: template }]));
    const measurement = await check();
    expect(measurement.hold).toBeNull();
    mac.sbxCalls.length = 0;
    await start(method, measurement);
    const made = mac.sbxArgs().find((args) => args[0] === "run")!;
    expect(made.slice(-5)).toEqual(["--pull", "never", "--template", template, "shell"]);
    expect(mac.sbxCalls.find((call) => call.args[0] === "run")!.options.cwd).toMatch(/engine-sbx\/rnr_one\/ws$/);
    const allowed = mac.sbxArgs().filter((args) => args[1] === "allow").map((args) => args[5]!);
    expect(allowed).toEqual(["github.com", "api.github.com", "codeload.github.com", "release-assets.githubusercontent.com", "*.actions.githubusercontent.com", "productionresultssa*.blob.core.windows.net"]);
    // No download: the runner is in the template.
    expect(mac.sbxArgs().some((args) => args.at(-3) === "bash")).toBe(false);
    expect(releaseAllowList({ wildcards: "actions", template })).toHaveLength(25);
  });
});

describe("what is here: list, wait, remove, sweep", () => {
  test("two sandboxes at once, each its own; only as many as the owner allowed for this kind", async () => {
    const { mac, method, check } = await setUp({}, () => {}, 2);
    const measurement = await check();
    mac.holdSessions = true;
    const held = reservations();
    const place = () => method.place(held);
    const [a, b] = [await place(), await place()];
    expect("placement" in a && "placement" in b).toBe(true);
    expect(await place()).toEqual({ refused: expect.stringContaining("at most 2 engine runner(s)") });
    const first = start(method, measurement, "rnr_a", "secret-a");
    const second = start(method, measurement, "rnr_b", "secret-b");
    while (mac.sessions.size < 2) await new Promise((resolve) => setImmediate(resolve));
    expect((await method.list())!.map((instance) => instance.runnerId).sort()).toEqual(["rnr_a", "rnr_b"]);
    expect((await method.list("rnr_b"))!.map((instance) => instance.containerId)).toEqual([sandboxName(MARK, "rnr_b")]);
    // Each was handed its own configuration, in its own sandbox, with its own folder and its own rules.
    const sessions = mac.sbxCalls.filter((call) => call.args.includes(LAUNCHER));
    expect(sessions.map((call) => [call.args[3], call.options.stdin]).sort()).toEqual([[sandboxName(MARK, "rnr_a"), "secret-a\n"], [sandboxName(MARK, "rnr_b"), "secret-b\n"]]);
    expect(mac.sandboxes.get(sandboxName(MARK, "rnr_a"))!.ws).not.toBe(mac.sandboxes.get(sandboxName(MARK, "rnr_b"))!.ws);
    // One ends; the other is untouched.
    mac.endSession(sandboxName(MARK, "rnr_a"));
    await first;
    expect(await method.remove("rnr_a")).toEqual({ removed: true });
    expect((await method.list())!.map((instance) => instance.runnerId)).toEqual(["rnr_b"]);
    mac.endSession(sandboxName(MARK, "rnr_b"));
    await second;
  });

  test("the default maximum is 0: turned on is not yet asked for", async () => {
    const { method, check } = await setUp({}, () => {}, null);
    await check();
    expect(await method.place(reservations())).toEqual({ refused: expect.stringContaining("at most 0 engine runner(s)") });
    expect((await method.offerings({} as never))![0]!.max).toBe(0);
  });

  test("after the worker was replaced, a runner's sandbox is found again by its name, waited for, and removed with its folder", async () => {
    const { mac, method, check, home, root } = await setUp();
    mac.holdSessions = true;
    const running = start(method, await check());
    const name = sandboxName(MARK, RUNNER);
    while (!mac.sessions.has(name)) await new Promise((resolve) => setImmediate(resolve));

    // A new process: nothing remembered, the same machine.
    const again = createSbxMethod({ runner: mac, env: {}, processArch: "arm64", platform: PLATFORMS.darwin, now: () => 1_800_000_900_000, log: () => {}, delayMs: 1, signal: new AbortController().signal, maxRunners: async () => 2, resources: async () => ({ limits: DEFAULT_RUNNER_LIMITS }), home, hostId: HOST, offeringMax: async () => 2 });
    await again.sweep!("start");
    expect(await again.list()).toEqual([{ runnerId: RUNNER, containerId: name, state: "running", exitCode: null, hostLabel: null }]);
    expect(existsSync(join(root, RUNNER, "ws"))).toBe(true);
    let ended = false;
    const waiting = again.wait(name).then((code) => ((ended = true), code));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ended).toBe(false);
    mac.endSession(name);
    // Ended: "0" says only that, and nothing of the job.
    expect(await waiting).toBe(0);
    await running;
    expect(await again.remove(RUNNER)).toEqual({ removed: true });
    expect(mac.names()).toEqual([]);
    expect(existsSync(join(root, RUNNER))).toBe(false);
    expect(mac.sbxArgs().filter((args) => args[0] === "rm" && !args[2]!.includes("-probe-"))).toEqual([["rm", "--force", name]]);
  });

  test("sweep removes test sandboxes that were cut short and folders whose sandbox is gone; never a runner's sandbox, never anything that is not ours", async () => {
    const { mac, method, root, advance } = await setUp();
    const stale = `rm-${MARK}-probe-${1_800_000_000_000 - 10 * 60_000}-a`;
    const recent = `rm-${MARK}-probe-${1_800_000_000_000 - 60_000}-b`;
    const runner = sandboxName(MARK, "rnr_kept");
    const sandbox = () => ({ running: true, rules: new Set<string>(), ws: null, cwd: undefined, hasRunner: true, listener: true, job: true, inner: null });
    for (const name of [stale, recent, runner, `rm-${MARK}-template-1`]) mac.sandboxes.set(name, sandbox());
    mac.foreign = ["my-own-sandbox", "rm-deadbeef-rnr_other_host"];
    await makeWorkspace(root, "rnr_kept", uid);
    await makeWorkspace(root, "rnr_gone", uid);
    writeFileSync(join(root, "rnr_gone", "ws", "left-by-a-job"), "x");
    await method.sweep!("start");
    expect(mac.sbxArgs().filter((args) => args[0] === "rm")).toEqual([["rm", "--force", stale]]);
    expect(mac.names().sort()).toEqual([recent, runner, `rm-${MARK}-template-1`].sort());
    expect(readdirSync(root)).toEqual(["rnr_kept"]);
    // What is listed for the server to decide on is runners' sandboxes only.
    expect((await method.list())!.map((instance) => instance.runnerId)).toEqual(["rnr_kept"]);
    advance(0);
    // Removing a runner never names anything but its own sandbox.
    await method.removeInstance("my-own-sandbox");
    await method.removeInstance("rm-deadbeef-rnr_other_host");
    expect(mac.sbxArgs().filter((args) => args[0] === "rm")).toHaveLength(1);
  });

  test("a tool that cannot list says so: nothing is concluded, removed or counted", async () => {
    const { mac, method, check } = await setUp();
    await check();
    mac.sbxCalls.length = 0;
    mac.lsFails = true;
    expect(await method.list()).toBeNull();
    expect(await method.remove(RUNNER)).toEqual({ removed: false, detail: "the sandboxes here cannot be listed" });
    expect(await method.place(reservations())).toEqual({ refused: "the sandboxes already here cannot be counted" });
    expect(await method.wait(sandboxName(MARK, RUNNER))).toBeNull();
    expect(mac.verbs()).not.toContain("rm");
  });

  test("what a job was not allowed to reach is kept on the machine by name and told as kinds and counts only", async () => {
    const { mac, method, check, home } = await setUp({}, (m) => {
      m.blockedLog = [
        { host: "productionresultssa7.blob.core.windows.net:443", action: "deny" },
        { host: "newregion.actions.githubusercontent.com", action: "denied", count: 2 },
        { host: "evil.example.com", action: "blocked" },
        { host: "github.com", action: "allow" },
      ];
    });
    const measurement = await check();
    await start(method, measurement);
    expect((await readBlocked(home))[0]).toMatchObject({ runnerId: RUNNER, names: { "productionresultssa7.blob.core.windows.net": 1, "newregion.actions.githubusercontent.com": 2, "evil.example.com": 1 } });
    const evidence = (await method.offerings({} as never))![0]!.evidence!;
    expect(evidence.egress_blocked).toBe("log_storage:1,actions_service:2,other:1");
    expect(JSON.stringify(evidence)).not.toContain("evil.example.com");
  });
});
