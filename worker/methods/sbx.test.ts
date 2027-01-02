/**
 * The `sbx-sandbox` launch method (013, increment B) against a scripted `sbx` (worker/testing-sbx.ts). No
 * real sandbox is made here and nothing here says one would behave so: what a Mac does is for
 * specs/013-engine-runners/evidence/acceptance-sbx-mac.md. What is shown is what the worker does and does
 * not run, where the launch secret goes, and that an offering whose gates were not measured true is held.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, chownSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { LINUX_ARM64_SBX } from "../../shared/offerings";
import { engineView, HOLD_NOTES, holdOf, judgeProbe, validatesEach } from "../../shared/separation";
import { engineHoldText } from "../../shared/reasons";
import { allowList, allowProblem, BUILD_GROUPS, engineConfigPath, engineRoot, githubAllowList, isLocalAddress, noteCheckAsked, ACTIONS_PATTERN, STORAGE_PATTERN, RESULTS_STORAGE, RESULTS_STORAGE_RANGES, parseBlockedLog, readBlocked, readSbxConfig, releaseAllowList, writeSbxConfig, type SbxConfig } from "../engine-config";
import { bunCommandRunner, childEnv } from "../exec";
import type { LaunchMethod, MethodContext } from "../method";
import { PLATFORMS } from "../platform";
import { DEFAULT_RUNNER_LIMITS } from "../../shared/resources";
import { FAKE_LAN, FakeSbxMac, REPORTED_POLICY } from "../testing-sbx";
import { methodsOf, METHODS, sbxSandbox, dockerContainer } from "./index";
import { listen, MAX_CONNECTIONS, type Listen, type ProbeListener } from "./probe-listener";
import { RUNNER_ID_PATTERN } from "../../shared/labels";
import { createSbxMethod, FULL_READ_EVERY_MS, LAUNCHER, markOf, RECHECK_AFTER_MS, sandboxName, STATIC_EVERY_MS, type SbxMeasurement, type SbxOptions } from "./sbx";
import { parseSandboxes, readPolicy, staticCheck, storedCount, toolProblem } from "./sbx-check";
import { ALLOW_CHUNK, RELEASE_PATTERNS, allowArgs, allowNames, answer, clip, createSbx, createArgs, execArgs, NAMED_PROBE_ID, namedProbeId, runnerOfRest, runnerRest, SANDBOX_NAME, INNER_ADDRESS_SOURCES, INNER_LISTENERS, INNER_PORT, isAllowName, makeArgs, parseAllowed, PYTHON_LISTENER, pythonLine, removeRule, ruleRemoval, startArgs, takeRuleAway, SBX_TIMEOUT_MS, SBX_UNSET, SbxRefused, sbxRefusal, SCRIPTS, SHORT_CURL_SECONDS, type SbxScope } from "./sbx-env";
import { assertWorkspace, FolderRefused, makeRoot, makeWorkspace, removeWorkspace } from "./sbx-folder";
import { DOWNLOAD_RULES, innerProblem, LISTEN_WINDOW_MS, readInner, sharedMounts, VALIDATE_STEP_MS, VALIDATE_WINDOW_MS } from "./sbx-probe";

/**
 * The names a build fetches, on every job's list by the owner's decision of 2027-01-01 (D11), written out here
 * a second time on purpose: a name that joins or leaves the worker's list changes this file too, and is seen.
 */
const BUILD_NAMES = [
  "registry-1.docker.io", "auth.docker.io", "production.cloudfront.docker.com",
  "ghcr.io", "pkg-containers.githubusercontent.com",
  "registry.npmjs.org",
  "pypi.org", "files.pythonhosted.org",
  "deb.debian.org", "security.debian.org", "archive.ubuntu.com", "security.ubuntu.com", "ports.ubuntu.com",
  "dl-cdn.alpinelinux.org", "cdn.alpinelinux.org",
  "proxy.golang.org", "sum.golang.org",
  "crates.io", "static.crates.io", "index.crates.io",
  "dhi.io",
];
/** GitHub's storage accounts as the release lists them, written here by their numbers and not taken from the code: 0 to 19, 30 to 49, 100 to 199. */
const STORAGE_NUMBERS = [...Array.from({ length: 20 }, (_, i) => i), ...Array.from({ length: 20 }, (_, i) => 30 + i), ...Array.from({ length: 100 }, (_, i) => 100 + i)];
const STORAGE_NAMES = STORAGE_NUMBERS.map((number) => `productionresultssa${number}.blob.core.windows.net`);
/** The two patterns of the default list: GitHub's Actions service, and (the owner's decision of 2027-01-02) GitHub's results storage. */
const PATTERNS = ["*.actions.githubusercontent.com", "*.blob.core.windows.net"];
const GITHUB_NAMES = ["github.com", "api.github.com", "codeload.github.com", "release-assets.githubusercontent.com", ...PATTERNS];
/** The order a list is given to the tool in: its patterns first, a command each, then its names. */
const asSent = (list: readonly string[]): string[] => [...list.filter((entry) => entry.includes("*")), ...list.filter((entry) => !entry.includes("*"))];
/** How many names each command carries when `count` names are allowed in the form of issue #324. */
const chunksOf = (count: number): number[] => Array.from({ length: Math.ceil(count / ALLOW_CHUNK) }, (_, at) => Math.min(ALLOW_CHUNK, count - at * ALLOW_CHUNK));
const IMAGE = "ghcr.io/example/runner:1";
const HOST = "host_test";
const MARK = markOf(HOST);
const RUNNER = "rnr_one";
/** The part of its sandbox's name after the mark, and its folder's name. */
const REST = runnerRest(RUNNER);
const SECRET = "JIT-" + "s3cr3t-configuration-".repeat(40);
const uid = process.getuid!();

const config = (mac: FakeSbxMac, over: Partial<SbxConfig> = {}): SbxConfig => ({
  sbxPath: mac.sbxPath,
  enabledAt: 1,
  cpus: 2,
  memoryMb: 4096,
  runner: { version: "2.330.0", sha256: "a".repeat(64) },
  template: null,
  templateRunner: null,
  templateImage: null,
  folder: "none",
  wildcards: "actions",
  allow: [],
  probeLan: true,
  ...over,
});

const stops: AbortController[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop.abort();
});

async function setUp(over: Partial<SbxConfig> = {}, prepare: (mac: FakeSbxMac) => void = () => {}, max: number | null = 2, extra: SbxOptions = {}) {
  const mac = new FakeSbxMac();
  prepare(mac);
  const home = mkdtempSync(join(tmpdir(), "rm-sbx-"));
  await writeSbxConfig(home, config(mac, over));
  await makeRoot(engineRoot(home));
  const log: string[] = [];
  const stop = new AbortController();
  stops.push(stop);
  let now = 1_800_000_000_000;
  /** The owner's maximum for this kind, which `limit --offering` changes while the worker runs. */
  let limit = max;
  /** How far the wall clock is from the clock that only goes forward: somebody set the time. */
  let wallOff = 0;
  const context: MethodContext = {
    runner: mac,
    env: {},
    processArch: "arm64",
    platform: PLATFORMS.darwin,
    now: () => now + wallOff,
    monotonic: () => now,
    log: (line) => log.push(line),
    delayMs: 1,
    signal: stop.signal,
    maxRunners: async () => 2,
    resources: async () => ({ limits: DEFAULT_RUNNER_LIMITS }),
    home,
    hostId: HOST,
    offeringMax: async () => limit,
  };
  const method = createSbxMethod(context, { lanAddress: () => FAKE_LAN, ...extra });
  const check = async () => (await method.measure({ offering: LINUX_ARM64_SBX, imageRef: IMAGE, purpose: "check" })) as SbxMeasurement;
  const launchMeasure = async () => (await method.measure({ offering: LINUX_ARM64_SBX, imageRef: IMAGE, purpose: "launch" })) as SbxMeasurement;
  let asks = 0;
  /** As `running-man-worker check`, run by hand on this host, leaves it: the worker's next check is a full one. */
  const byHand = () => noteCheckAsked(home, ++asks);
  /** Stand-in sandboxes made so far: what a full check makes, and nothing else does. */
  const standIns = () => mac.sbxArgs().filter((args) => args[0] === "create" && /-probe-\d+-[ab]$/.test(args[4] ?? "")).length;
  return { mac, home, log, method, check, launchMeasure, stop, root: engineRoot(home), context, byHand, standIns, setMax: (value: number | null) => void (limit = value), advance: (ms: number) => void (now += ms), setWall: (ms: number) => void (wallOff += ms) };
}

/** Until something the fake counts has happened: no time is waited for, only the worker's own next steps. */
async function until(done: () => boolean): Promise<void> {
  while (!done()) await new Promise((resolve) => setImmediate(resolve));
}
const asked = (mac: FakeSbxMac, script: keyof typeof SCRIPTS) => mac.sbxArgs().filter((args) => args.includes(SCRIPTS[script].script)).length;
/** The longest run of the secret that a text still holds. */
const leaked = (text: string, secret: string): string => {
  let best = "";
  for (let i = 0; i < text.length; i++) for (let j = i + 4; j <= Math.min(text.length, i + 60); j++) if (secret.includes(text.slice(i, j)) && j - i > best.length) best = text.slice(i, j);
  return best;
};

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

describe("the settings file of an earlier release (#305)", () => {
  test("a file that still records the tool's own kit image (`templateKit`, written through 0.14.1) is read as one without it, whatever it holds there; the next write leaves it out", async () => {
    const mac = new FakeSbxMac();
    const TEMPLATE = { template: "running-man-runner:2.330.0", templateRunner: { version: "2.330.0", sha256: "a".repeat(64) }, templateImage: { id: "sha256:t1", digest: "sha256:d1" } };
    // As 0.14.0 wrote it after a save; as 0.14.2 wrote it; and with something there that no release wrote.
    for (const kit of [{ name: "sandbox-kit-assembled:0123456789abcdef", id: "sha256:k1" }, { name: "sandbox-kit-assembled:0123456789abcdef", id: null }, null, "rm -rf /", { name: "../../etc/passwd", id: 7 }, 42]) {
      const home = mkdtempSync(join(tmpdir(), "rm-sbx-old-"));
      mkdirSync(join(home, ".config", "running-man"), { recursive: true });
      writeFileSync(engineConfigPath(home), JSON.stringify({ ...config(mac, TEMPLATE), templateKit: kit }), { mode: 0o600 });
      const read = await readSbxConfig(home);
      expect(read).toEqual({ state: "set", config: config(mac, TEMPLATE) });
      if (read.state !== "set") throw new Error("not read");
      expect("templateKit" in read.config).toBe(false);
      // Everything else of the old file is kept as it was, and what is written next no longer has the field.
      await writeSbxConfig(home, read.config);
      const written = JSON.parse(readFileSync(engineConfigPath(home), "utf8"));
      expect("templateKit" in written).toBe(false);
      expect(written).toEqual(JSON.parse(JSON.stringify(config(mac, TEMPLATE))));
      rmSync(home, { recursive: true, force: true });
    }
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

  test("an allow list: only the exact commands the method builds can be run at all; everything else is refused before any process starts", async () => {
    const ours = sandboxName(MARK, "rnr_x");
    const probeA = `rm-${MARK}-probe-1700000000000-a`;
    const root = "/Users/worker/.config/running-man/engine-sbx";
    const making = `rm-${MARK}-template-1700000000000`;
    const scope: SbxScope = { mark: MARK, root, template: null, loopback: new Map([[probeA, new Set([40123])]]), loopbackEver: new Map([[probeA, new Set([40123, 40124])]]) };
    const shape = { cpus: 2, memoryMb: 4096, template: null };
    const allowed: string[][] = [
      ["version"],
      ["daemon", "status"],
      ["diagnose", "--format", "json"],
      ["ls", "--json"],
      ["settings", "get", "ssh.agentForwardingEnabled", "--json"],
      ["settings", "get", "ssh.agentSocketPath", "--json"],
      ["secret", "ls", "--global", "--json"],
      ["secret", "ls", "--json"],
      ["template", "ls", "--format", "json"],
      // The worker's own template: saved from the sandbox it was made in, removed by its own name.
      ["template", "save", making, "running-man-runner:2.339.1"],
      ["template", "rm", "running-man-runner:2.339.1", "--force"],
      ["stop", making],
      ["policy", "ls", "--format", "json"],
      ["policy", "log", ours, "--json"],
      // A rule of one sandbox, asked about and taken away: always with --force, without which the tool keeps it,
      // and with the target after --resource (reported 2027-01-01).
      ["policy", "check", "network", "--sandbox", ours, "release-assets.githubusercontent.com", "--json"],
      ["policy", "rm", "network", "--sandbox", ours, "--resource", "release-assets.githubusercontent.com", "--force"],
      ["policy", "rm", "network", "--sandbox", probeA, "--resource", "localhost:40124", "--force"],
      ["policy", "check", "network", "--sandbox", probeA, "localhost:40124", "--json"],
      ["policy", "allow", "network", "--sandbox", ours, "github.com"],
      ["policy", "allow", "network", "--sandbox", ours, "registry-1.docker.io"],
      ["policy", "allow", "network", "--sandbox", ours, "*.actions.githubusercontent.com"],
      // The host's loopback: to a test sandbox alone, for the one port its test's listener has open now.
      ["policy", "allow", "network", "--sandbox", probeA, "localhost:40123"],
      ["rm", "--force", ours],
      makeArgs(shape, ours, `${root}/${runnerRest("rnr_x")}/ws`),
      // With no folder at all: made, then started.
      createArgs(shape, ours),
      startArgs(ours),
      createArgs(shape, making),
      execArgs(ours, "alive"),
      execArgs(ours, "launcher"),
      execArgs(ours, "download", ["2.330.0", "a".repeat(64)]),
    ];
    for (const args of allowed) expect([args.join(" ").slice(0, 80), sbxRefusal(args, scope)]).toEqual([args.join(" ").slice(0, 80), null]);

    const run = (...extra: string[]) => ["run", "-d", "--no-input", "--name", ours, ...extra];
    const refused: string[][] = [
      // The installation is read, never changed.
      ["settings", "set", "ssh.agentForwardingEnabled", "false"],
      ["settings", "get", "telemetry.disabled"],
      ["settings", "get", "ssh.agentForwardingEnabled", "--global"],
      ["settings", "get", "ssh.agentForwardingEnabled"],
      ["settings", "ls"],
      ["daemon", "start"],
      ["daemon", "restart"],
      ["daemon", "stop"],
      ["policy", "init", "deny-all"],
      ["policy", "reset"],
      // A rule is never taken away without --force (the tool would keep it), never for all, never another host's.
      ["policy", "rm", "network", "--sandbox", ours, "--resource", "github.com"],
      ["policy", "rm", "network", "--resource", "github.com", "--force"],
      ["policy", "rm", "network", "--sandbox", "rm-deadbeef-rnr_x", "--resource", "github.com", "--force"],
      ["policy", "rm", "network", "--sandbox", ours, "--resource", "localhost:40123", "--force"],
      ["policy", "rm", "network", "--sandbox", probeA, "--resource", "localhost:22", "--force"],
      // The form of 0.14.1, which the tool refuses (reported 2027-01-01): the target as a bare word. Never sent again.
      ["policy", "rm", "network", "--sandbox", ours, "release-assets.githubusercontent.com", "--force"],
      ["policy", "rm", "network", "--sandbox", probeA, "localhost:40124", "--force"],
      ["policy", "rm", "network", "--sandbox", ours, "--resource", "github.com", "--resource", "api.github.com", "--force"],
      // An image the tool keeps for itself is never removed (reported 2027-01-01: its cache of the stock kit).
      ["template", "rm", "sandbox-kit-assembled:2.339.1"],
      ["template", "rm", "sandbox-kit-assembled:0123456789abcdef", "--force"],
      // The worker's own template is never removed without --force: with no terminal the tool would ask (reported from its help).
      ["template", "rm", "running-man-runner:2.339.1"],
      ["template", "rm", "--force", "someone-elses:1.0.0"],
      ["policy", "check", "network", "--sandbox", "someone-elses", "github.com", "--json"],
      ["policy", "check", "network", "github.com", "--json"],
      ["secret", "set", "GH_TOKEN"],
      ["secret", "ls"],
      ["secret", "ls", "--global"],
      ["secret", "rm", "x"],
      ["login"],
      ["logout"],
      ["prune"],
      ["reset"],
      ["template", "save", ours, "x"],
      ["template", "save", ours, "running-man-runner:2.339.1"],
      ["template", "save", making, "docker/sandbox-templates:shell"],
      ["template", "save", "users-own", "running-man-runner:2.339.1"],
      ["template", "rm", "docker/sandbox-templates:shell"],
      ["template", "rm", "running-man-runner:2.339.1", "another"],
      ["stop", ours],
      ["stop", probeA],
      ["stop", "users-own"],
      ["stop", "--all"],
      ["ls"],
      ["version", "--verbose"],
      // No rule that is not one sandbox's, and no sandbox that is not this host's — by its exact mark.
      ["policy", "allow", "network", "github.com"],
      ["policy", "allow", "network", "--sandbox", "someone-elses", "github.com"],
      ["policy", "allow", "network", "--sandbox", "rm-deadbeef-other-hosts", "github.com"],
      ["policy", "allow", "network", "--sandbox", "rm-deadbeef-rnr_x", "github.com"],
      ["policy", "allow", "network", "--sandbox", ours, "github.com", "example.com"],
      ["policy", "allow", "network", "--sandbox", ours, "*"],
      ["policy", "allow", "network", "--sandbox", ours, "*.co.uk"],
      ["policy", "allow", "network", "--sandbox", ours, "a***.com"],
      ["policy", "allow", "network", "--sandbox", ours, "*a.com"],
      ["policy", "allow", "network", "--sandbox", ours, "*.core.windows.net"],
      ["policy", "allow", "network", "--sandbox", ours, "localhost"],
      ["policy", "allow", "network", "--sandbox", ours, "localhost:8080"],
      ["policy", "allow", "network", "--sandbox", ours, "localhost:40123"],
      ["policy", "allow", "network", "--sandbox", probeA, "localhost:22"],
      ["policy", "allow", "network", "--sandbox", `rm-${MARK}-probe-1700000000000-b`, "localhost:40123"],
      ["policy", "allow", "network", "--sandbox", ours, "10.0.0.1"],
      ["policy", "allow", "network", "--sandbox", ours, "192.168.1.10"],
      ["policy", "allow", "network", "--sandbox", ours, "host.docker.internal"],
      ["policy", "log", "rm-deadbeef-rnr_x", "--json"],
      ["policy", "log", "--json"],
      ["rm", "--all"],
      ["rm", "--force", "someone-elses"],
      ["rm", "--force", "rm-deadbeef-someone-elses"],
      ["rm", "--force", ours, "another"],
      ["rm", ours],
      // A sandbox is made in one shape only.
      ["run", "-d", "--no-input", "--name", "someone-elses", "shell"],
      ["run", "--no-input", "--name", ours, "shell"],
      run("shell"),
      run("-e", "A=b", "shell"),
      run("--mount", "/var/run/docker.sock", "shell"),
      run("--volume", "/:/host", "shell"),
      run("--publish", "80:80", "shell"),
      run("--privileged", "shell"),
      run("--cloud", "shell"),
      run("--name", "users-own-sandbox", "shell", "/Users/owner"),
      run("--name=users-own", "shell"),
      run("-v/Users/owner:/host", "shell"),
      run("-eGH_TOKEN=x", "shell"),
      run("--env-file=/Users/owner/.env", "shell"),
      run("--kit=x", "--clone=x", "shell"),
      run("--anything-new", "x", "claude", "/Users/owner", "/Users/owner/.ssh:ro"),
      run("--template", "evil/image:latest", "--pull", "always", "shell", "/"),
      [...makeArgs(shape, ours, `${root}/${runnerRest("rnr_x")}/ws`), "/Users/owner"],
      // Another runner's folder, the owner's folder, a template nobody recorded, another agent.
      makeArgs(shape, ours, `${root}/rnr_other/ws`),
      makeArgs(shape, ours, "/Users/owner"),
      makeArgs({ ...shape, template: "evil/image:latest" }, ours, `${root}/${runnerRest("rnr_x")}/ws`),
      makeArgs(shape, ours, `${root}/${runnerRest("rnr_x")}/ws`).map((arg) => (arg === "shell" ? "claude" : arg)),
      makeArgs(shape, ours, `${root}/${runnerRest("rnr_x")}/ws`).map((arg) => (arg === "-d" ? "-it" : arg)),
      // `run` with no folder named would share the current one: it is never run so. Without a folder it is `create`, exactly.
      makeArgs(shape, ours, `${root}/${runnerRest("rnr_x")}/ws`).slice(0, -1),
      [...createArgs(shape, ours), "/Users/owner"],
      [...createArgs(shape, ours), "."],
      createArgs({ ...shape, template: "evil/image:latest" }, ours),
      createArgs(shape, "users-own"),
      createArgs(shape, ours).map((arg) => (arg === "shell" ? "claude" : arg)),
      [...createArgs(shape, ours).slice(0, -1), "-v", "/Users/owner:/host", "shell"],
      [...startArgs(ours), "/Users/owner"],
      startArgs("users-own"),
      ["run", "--name", ours],
      ["run", "-d", "--name", ours, "--publish", "80:80"],
      // In a sandbox: the worker's own fixed scripts, and nothing else.
      ["exec", "someone-elses", "/bin/sh", "-c", "id"],
      ["exec", "--tty", ours, "/bin/sh"],
      ["exec", ours, "--privileged=true", "x"],
      ["exec", "-i", ours, "-u", "root", "sh"],
      ["exec", "--no-progress", ours, "--workdir", "/", "--env=A=b"],
      ["exec", ours, "sh", "-c", "set -e; true"],
      ["exec", ours, "sh", "-e", "x"],
      ["exec", "--no-progress", ours, "/bin/sh", "-c", "id"],
      ["exec", "--no-progress", ours, "/bin/sh", "-c", "pgrep -f Runner.Listener"],
      [...execArgs(ours, "alive"), "extra"],
      ["exec", "--no-progress", "--user", "root", ours, "/bin/sh", "-c", SCRIPTS.alive.script],
      execArgs("rm-deadbeef-rnr_x", "alive"),
      execArgs(ours, "download", ["2.330.0; curl evil", "a".repeat(64)]),
      execArgs(ours, "download", ["2.330.0"]),
      // The launcher reads its one line from standard input: never a form that takes it any other way.
      execArgs(ours, "launcher").filter((arg) => arg !== "-i"),
    ];
    for (const args of refused) expect([args.join(" ").slice(0, 80), sbxRefusal(args, scope) !== null]).toEqual([args.join(" ").slice(0, 80), true]);

    // With the recorded template, only that template; and a host with no mark can run nothing that names a sandbox.
    expect(sbxRefusal(createArgs({ ...shape, template: "running-man-runner:2.339.1" }, ours), { ...scope, template: "running-man-runner:2.339.1" })).toBeNull();
    expect(sbxRefusal(createArgs(shape, ours), { ...scope, template: "running-man-runner:2.339.1" })).not.toBeNull();
    // The sandbox a template is made in comes from the stock image, whatever is recorded.
    expect(sbxRefusal(createArgs(shape, making), { ...scope, template: "running-man-runner:2.339.1" })).toBeNull();
    expect(sbxRefusal(createArgs({ ...shape, template: "running-man-runner:2.339.1" }, making), { ...scope, template: "running-man-runner:2.339.1" })).not.toBeNull();
    expect(sbxRefusal(["ls", "--json"], { ...scope, mark: "" })).not.toBeNull();

    // Refused before any process is started, and said without the values that were refused.
    const mac = new FakeSbxMac();
    const log: string[] = [];
    const sbx = createSbx(mac, { path: mac.sbxPath, mark: MARK, root, log: (line) => log.push(line) });
    await expect(sbx.run(run("-v/Users/owner/.ssh:/host", "shell"))).rejects.toBeInstanceOf(SbxRefused);
    await expect(sbx.run(["settings", "set", "ssh.agentForwardingEnabled", "false"])).rejects.toBeInstanceOf(SbxRefused);
    expect(mac.calls).toEqual([]);
    expect(log).toHaveLength(2);
    expect(log.join("\n")).toContain("Refused to run `sbx run …`");
    expect(log.join("\n")).not.toMatch(/Users|\.ssh|agentForwarding/);
    // The loopback port is allowed only while the test's listener is said to be open, and for that test sandbox.
    const rule = ["policy", "allow", "network", "--sandbox", probeA, "localhost:40999"];
    await expect(sbx.run(rule)).rejects.toBeInstanceOf(SbxRefused);
    const forbid = sbx.permitLoopback(probeA, 40999);
    mac.sandboxes.set(probeA, { running: true, rules: new Set(), ws: null, cwd: undefined, hasRunner: false, listener: false, job: false, inner: null });
    expect((await sbx.run(rule)).exitCode).toBe(0);
    forbid();
    await expect(sbx.run(rule)).rejects.toBeInstanceOf(SbxRefused);
  });

  test("a whole check and a whole job change no setting, set no rule that is not one sandbox's, and remove nothing but what they made", async () => {
    const { mac, method, check } = await setUp();
    const measurement = await check();
    expect(measurement.hold).toBeNull();
    await start(method, measurement);
    await method.remove(RUNNER);
    expect(new Set(mac.verbs())).toEqual(new Set(["version", "daemon status", "diagnose", "ls", "policy ls", "settings get", "secret ls", "template ls", "create", "run", "exec", "policy allow", "policy rm", "policy check", "policy log", "rm"]));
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
    ["engine_daemon_down", (mac) => (mac.daemon = false)],
    ["virtualisation_unavailable", (mac) => (mac.virtualization = "fail")],
    ["virtualisation_unavailable", (mac) => (mac.virtualization = "warn")],
    ["virtualisation_unavailable", (mac) => (mac.virtualization = "skip")],
    // A status in a word nobody reported, no such check, or another shape: not read, and never "supported".
    ["engine_tool_not_usable", (mac) => (mac.virtualization = "supported")],
    ["engine_tool_not_usable", (mac) => (mac.diagnose = { version: "0.57.0", checks: [{ id: "daemon", status: "pass" }], summary: {} })],
    ["engine_tool_not_usable", (mac) => (mac.diagnose = [{ id: "virtualization", status: "pass" }])],
    ["engine_tool_not_usable", (mac) => (mac.diagnose = { checks: [{ id: "hardware-virtualization", status: "pass" }] })],
    ["engine_tool_not_usable", (mac) => (mac.diagnose = { checks: [{ id: "virtualization", status: "pass", detail: "fail" }] })],
    // A daemon that exits 0 and does not say that it runs.
    ["engine_daemon_down", (mac) => (mac.daemonSays = "")],
    ["engine_daemon_down", (mac) => (mac.daemonSays = "Status: not running\n")],
    ["engine_sign_in_needed", (mac) => (mac.signedIn = false)],
    ["engine_policy_not_set", (mac) => (mac.policy = [])],
    // Read, and it printed nothing: that is not "none", "off", "unset" or "empty".
    ["engine_tool_not_usable", (mac) => mac.blank.add("ls")],
    ["engine_policy_not_set", (mac) => mac.blank.add("policy ls")],
    // Not the object the tool was reported to print: a bare list, another key.
    ["engine_policy_not_set", (mac) => (mac.policyRaw = REPORTED_POLICY())],
    ["engine_policy_not_set", (mac) => (mac.policyRaw = { policies: REPORTED_POLICY() })],
    ["engine_egress_not_limited", (mac) => (mac.policy = [{ unnamed: true } as never])],
    ["host_agent_forwarded", (mac) => mac.blank.add("settings get ssh.agentSocketPath")],
    ["host_credential_injectable", (mac) => mac.blank.add("secret ls")],
    ["template_missing", (mac) => mac.blank.add("template ls"), { template: "running-man/runner:2.330.0" }],
    // The allow list restricts nothing unless connections are denied by default — by the policy, and as seen in the test.
    ["engine_egress_not_limited", (mac) => (mac.policy = REPORTED_POLICY().map((rule) => (rule.resource_type === "network" ? { ...rule, name: "default-allow-all", decision: "allow" } : rule)))],
    ["engine_egress_not_limited", (mac) => (mac.openEgress = true)],
    ["engine_egress_not_limited", (mac) => (mac.statusBlank = true)],
    ["host_agent_forwarded", (mac) => (mac.forwarding = "true")],
    ["host_agent_forwarded", (mac) => (mac.forwarding = "")],
    ["host_agent_forwarded", (mac) => (mac.socketPath = "/Users/owner/.ssh/agent.sock")],
    ["host_credential_injectable", (mac) => (mac.globalSecrets = [{ name: "GH_TOKEN" }])],
    ["template_missing", () => {}, { runner: null }],
    ["template_missing", () => {}, { template: "running-man/runner:2.330.0" }],
    ["template_missing", (mac) => (mac.downloadFails = true)],
    ["inner_engine_missing", (mac) => (mac.innerEngine = "missing")],
    ["host_engine_reachable", (mac) => (mac.innerEngine = "remote")],
    // The engine inside is another engine only if both say who they are and say different things.
    ["host_engine_reachable", (mac) => (mac.innerEngine = "same_id")],
    ["separation_not_measured", (mac) => (mac.innerEngine = "no_id")],
    ["separation_not_measured", (mac) => (mac.engine = { ...mac.engine, ID: "" })],
    ["separation_not_measured", (mac) => (mac.innerEngine = "unreadable")],
    ["separation_not_measured", (mac) => (mac.mountsCut = true)],
    ["host_path_mounted", (mac) => (mac.extraMounts = ["/Users/owner"])],
    ["host_agent_reachable", (mac) => (mac.sshAuthSock = "/run/host-services/ssh-auth.sock")],
    // Where a forwarded agent's socket would be: under /run, /tmp or /dev/shm, each a filesystem of its own.
    ["host_agent_reachable", (mac) => mac.tmpfsSockets.push("/run/host-services/ssh-auth.sock")],
    ["host_agent_reachable", (mac) => mac.tmpfsSockets.push("/dev/shm/x/ssh-agent.sock")],
    ["host_agent_reachable", (mac) => mac.sockets.push("/home/agent/.ssh/agent.sock")],
    // A search that ran out of time, or found as many sockets as are read at most, looked at less than everything.
    ["separation_not_measured", (mac) => (mac.findRc = 124)],
    ["separation_not_measured", (mac) => (mac.tmpfsSockets = Array.from({ length: 200 }, (_, n) => `/run/s/${n}.sock`))],
    // An image without the program the runner is asked about with: a runner in it could never be seen to end.
    ["separation_not_measured", (mac) => (mac.noPgrep = true)],
    // The neighbour's requests cannot be made at all: "it did not arrive" was never tried.
    ["separation_not_measured", (mac) => (mac.sendFailsIn = ["-b"])],
    ["separation_not_measured", (mac) => (mac.sendFailsIn = ["-a"])],
    ["host_agent_reachable", (mac) => (mac.answeringSockets = ["/tmp/x/unnamed.sock"])],
    ["secret_channel_unavailable", (mac) => (mac.stdinBroken = true)],
    ["separation_not_measured", (mac) => (mac.controlBroken = true)],
    ["separation_not_measured", (mac) => (mac.controlBreaksAfter = true)],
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
    // Beside the code the server is sent the name of a fixed sentence or nothing: no path, nothing a tool printed.
    const detail = offered!.evidence!.hold_detail;
    if (detail !== undefined) expect(Object.keys(HOLD_NOTES)).toContain(detail);
    expect(JSON.stringify([offered!.evidence, measurement.facts.measured, launch.facts.measured])).not.toMatch(/\/Users|\/tmp|\/run\/|daemon is stopped|No such file|sbx login/);
    // And the worker started nothing of the tool's own: the daemon is its owner's to start.
    expect(mac.verbs().filter((verb) => verb.startsWith("daemon"))).not.toContain("daemon start");
  });

  test("nothing is made at all while a setting of the installation holds it: no sandbox exists with the owner's agent forwarded", async () => {
    const { mac, check } = await setUp({}, (m) => (m.forwarding = "true"));
    const measurement = await check();
    expect(measurement.hold).toMatchObject({ code: "host_agent_forwarded", note: "forwarding_on", detail: HOLD_NOTES.forwarding_on });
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

  test("three launches in a row that fail hold it, until a full check passes again — the one automatic re-check of the hold, five minutes on, or one asked for", async () => {
    const { mac, method, check, advance, byHand, log, standIns } = await setUp();
    const measurement = await check();
    mac.createFails = "the daemon refused";
    // What is answered goes to the server: fixed words. What the tool said stays in this machine's log.
    for (const id of ["rnr_a", "rnr_b", "rnr_c"]) expect((await start(method, measurement, id)).unready).toBe("the sandbox could not be made");
    expect(log.join("\n")).toContain("the daemon refused");
    expect((await method.offerings({} as never))![0]!.evidence).toMatchObject({ hold: "launches_failing" });
    // Changed with the timer's end (#189): a check the server asks for makes nothing and lifts nothing, whenever it comes …
    advance(RECHECK_AFTER_MS - 1);
    expect(await method.due!()).toBe(false);
    expect((await check()).hold).toMatchObject({ code: "launches_failing" });
    // … and (the owner's decision of 2027-01-01) five minutes after the hold began the worker makes ONE full check
    // of it by itself. The tool still refuses: the hold stays, and nothing more is tried by itself.
    const creates = () => mac.sbxArgs().filter((args) => args[0] === "create").length;
    const [before, tests] = [creates(), standIns()];
    advance(1);
    expect(await method.due!()).toBe(true);
    expect((await check()).hold).not.toBeNull();
    // It was tried — the tool was asked to make the first stand-in (the one named as a runner's), and refused —
    // and no sandbox came of it.
    expect([creates(), standIns()]).toEqual([before + 1, tests]);
    expect(mac.names()).toEqual([]);
    expect(log.filter((line) => line.includes("the one automatic full check of the hold")).length).toBe(1);
    for (let minute = 0; minute < 60; minute++) {
      advance(60_000);
      expect(await method.due!()).toBe(false);
    }
    expect([creates(), standIns()]).toEqual([before + 1, tests]);
    mac.createFails = null;
    expect((await check()).hold).not.toBeNull();
    expect([creates(), standIns()]).toEqual([before + 1, tests]);
    await byHand();
    expect((await check()).hold).toBeNull();
    expect((await method.offerings({} as never))![0]!.evidence!.hold).toBeUndefined();
    // A new hold, after that one was lifted, has a re-check of its own — and this one passes, and lifts it.
    mac.createFails = "the daemon refused";
    const again = await check();
    for (const id of ["rnr_d", "rnr_e", "rnr_f"]) expect((await start(method, again, id)).unready).toBe("the sandbox could not be made");
    mac.createFails = null;
    expect((await method.offerings({} as never))![0]!.evidence).toMatchObject({ hold: "launches_failing" });
    advance(RECHECK_AFTER_MS);
    expect(await method.due!()).toBe(true);
    expect((await check()).hold).toBeNull();
    expect(log.filter((line) => line.includes("the one automatic full check of the hold")).length).toBe(2);
    expect(await method.due!()).toBe(false);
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
      egress_names: "27",
      cpus: "2",
      memory_mb: "4096",
      own_kernel: "by_method",
      survives_worker: "not_measured",
    });
    expect(measurement.facts.measured!.hold).toBeUndefined();
    expect(holdOf(measurement.facts.measured, "arm64")).toBeNull();
    // Two test sandboxes, made with no folder of the host's in the worker's own private directory, and both gone.
    const runs = mac.sbxCalls.filter((call) => call.args[0] === "create");
    expect(runs.map((call) => call.args[call.args.indexOf("--name") + 1])).toEqual([`rm-${MARK}-${runnerRest(namedProbeId(1_800_000_000_000))}`, expect.stringMatching(new RegExp(`^rm-${MARK}-probe-\\d+-a$`)), expect.stringMatching(new RegExp(`^rm-${MARK}-probe-\\d+-b$`))]);
    for (const call of runs) expect([call.options.cwd, call.args.at(-1)]).toEqual([root, "shell"]);
    // The control's rule was taken away again, with --force, and asked about afterwards — before the sandbox went.
    const order = mac.sbxArgs().map((args) => args.slice(0, 2).join(" "));
    expect(mac.sbxArgs().find((args) => args[1] === "rm")).toEqual(["policy", "rm", "network", "--sandbox", runs[1]!.args[4]!, "--resource", expect.stringMatching(/^localhost:\d+$/), "--force"]);
    expect(order.indexOf("policy rm")).toBeLessThan(order.indexOf("policy check"));
    // (The first `rm --force` is the stand-in named as a runner's, gone before the test begins.)
    expect(order.indexOf("rm --force")).toBeLessThan(order.indexOf("policy allow"));
    expect(order.indexOf("policy check")).toBeLessThan(order.indexOf("rm --force", order.indexOf("rm --force") + 1));
    expect(measurement.lines.find((line) => line.what === "the controls' rules are gone again")).toMatchObject({ ok: true });
    expect(mac.names()).toEqual([]);
    expect(readdirSync(root)).toEqual([]);
    // The only loopback rules there ever are: one port each, on the two test sandboxes — each its own control —
    // and both taken away again, with --force, before the sandboxes went.
    const loopback = mac.sbxArgs().filter((args) => args[1] === "allow" && args[5]!.startsWith("localhost"));
    expect(loopback.map((args) => args[4]!.slice(-2))).toEqual(["-a", "-b"]);
    expect(new Set(loopback.map((args) => args[5])).size).toBe(2);
    expect(mac.sbxArgs().filter((args) => args[1] === "rm" && args[0] === "policy").map((args) => args.slice(4))).toEqual(loopback.map((args) => [args[4]!, "--resource", args[5]!, "--force"]));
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
    expect(measurement.facts.measured!["sep.observed"]).toBe("The control arrived before and after; nothing else did (3 tests).");
    // With one, what did not arrive there is said, and said not to be proof: no control can be sent to that address.
    const withLan = (await (await setUp()).check()).facts.measured!;
    expect(withLan["sep.observed"]).toContain("not counted as proof");
    expect(withLan["sep.lan"]).toBe("not_measured");
  });

  test("asked again by the server it is not made again, however long after; a person's `check` always makes one", async () => {
    const { mac, check, advance, byHand } = await setUp();
    await check();
    const made = () => mac.sbxArgs().filter((args) => args[0] === "run").length;
    // Three at a check: the stand-in named as a runner's, and the two of the test.
    expect(made()).toBe(3);
    advance(60_000);
    expect((await check()).hold).toBeNull();
    expect(made()).toBe(3);
    // Changed with the timer's end (#189): after five minutes, and after a day, the server's asking makes nothing.
    advance(5 * 60_000);
    expect((await check()).hold).toBeNull();
    expect(made()).toBe(3);
    advance(24 * 60 * 60_000);
    expect((await check()).hold).toBeNull();
    expect(made()).toBe(3);
    // A check run by hand on the host is seen by the running worker, which then makes one of its own — once.
    await byHand();
    await check();
    expect(made()).toBe(6);
    await check();
    expect(made()).toBe(6);
    // The command itself (`running-man-worker check`) makes one every time it is run.
    const hand = await setUp({}, () => {}, 2, { probeAlways: true });
    await hand.check();
    await hand.check();
    expect(hand.standIns()).toBe(4);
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
    // No folder of the host's was made for it at all.
    expect(readdirSync(root)).toEqual([]);
  });

  test("the sandbox is new, made with no folder of the host's, seen to share nothing, given only the allow list, and holds the verified runner before anything is claimed", async () => {
    const { mac, method, check, root } = await setUp();
    const measurement = await check();
    mac.sbxCalls.length = 0;
    mac.ruleOrder.length = 0;
    mac.allowCommands.length = 0;
    mac.holdSessions = true;
    const running = start(method, measurement);
    const name = sandboxName(MARK, RUNNER);
    while (!mac.sessions.has(name)) await new Promise((resolve) => setImmediate(resolve));
    // As reported (P-SBX-07, P-SBX-20): `create` with no path, then started. Both in the worker's own private directory.
    const [made, started] = mac.sbxCalls.filter((call) => call.args[0] === "create" || call.args[0] === "run");
    expect(made!.args).toEqual(["create", "--no-input", "--no-progress", "--name", name, "--cpus", "2", "--memory", "4g", "--skills=off", "--page-size", "4k", "shell"]);
    expect(started!.args).toEqual(["run", "-d", "--name", name]);
    expect([made!.options.cwd, started!.options.cwd]).toEqual([root, root]);
    expect(mac.sandboxes.get(name)!.ws).toBeNull();
    expect(existsSync(join(root, REST))).toBe(false);
    // The job's list. GitHub's own: four names (`release-assets` by the owner's decision, by its exact name) and
    // two patterns — its Actions service and, by the owner's decision of 2027-01-02, its results storage. Then what
    // a build fetches, by the owner's decisions of 2027-01-01: 21 whole names. Nothing with a `*` but those two.
    const rules = [...mac.sandboxes.get(name)!.rules].sort();
    expect(rules).toEqual([...GITHUB_NAMES, ...BUILD_NAMES].sort());
    expect(rules).toHaveLength(27);
    expect(rules.filter((rule) => rule.includes("*")).sort()).toEqual([...PATTERNS].sort());
    expect(rules).toEqual([...allowList(config(mac))].sort());
    expect(mac.rulesAtDownload).toEqual(["github.com", "release-assets.githubusercontent.com"]);
    // Changed with validation before the runner (#189): first the control's rule for one port of this host, made
    // and taken away again while nothing else is allowed. Then the two names the runner is fetched through, and
    // the rest only after it was verified; nothing of the list is taken away.
    const rules_in_order = mac.ruleOrder.map((line) => line.split(" ")[1]!);
    expect(rules_in_order.slice(0, 2)).toEqual([expect.stringMatching(/^localhost:\d+$/), `-${rules_in_order[0]}`]);
    expect(rules_in_order.slice(2)).toEqual(["github.com", "release-assets.githubusercontent.com", ...PATTERNS, "api.github.com", "codeload.github.com", ...BUILD_NAMES]);
    // The one rule that is taken away is the control's; when the session starts the sandbox holds no rule for this host.
    expect(mac.sbxArgs().filter((args) => args[0] === "policy" && args[1] === "rm").map((args) => args.slice(5))).toEqual([["--resource", rules_in_order[0]!, "--force"]]);
    expect(rules.some((target) => target === "*" || target.startsWith("localhost") || /^\d/.test(target))).toBe(false);
    // In order: made, its mounts read, the runner fetched, the rest of the list — and only then the session.
    const order = mac.sbxArgs().map((args) => (args[0] === "exec" ? (args.includes(LAUNCHER) ? "session" : args.includes(SCRIPTS.mounts.script) ? "mounts" : args.at(-3) === "bash" ? "download" : "exec") : args[0] === "policy" ? `policy ${args[1]}` : args[0]));
    expect(order.indexOf("run")).toBeLessThan(order.indexOf("mounts"));
    expect(order.indexOf("mounts")).toBeLessThan(order.indexOf("policy allow"));
    // The control's rule is gone — asked of the tool — before the runner is fetched, and before anything of the list is allowed.
    expect(order.indexOf("policy check")).toBeLessThan(order.indexOf("download"));
    // The control's rule; the two names the runner is fetched through, a command each; then each of the two
    // patterns in a command of its own, never one of several; then the other 23 names in one command (issue #324),
    // asked about afterwards by its last name.
    expect(order.filter((step) => step === "policy allow").length).toBe(6);
    expect(mac.allowCommands.map((names) => names.length)).toEqual([1, 1, 1, 1, 1, 23]);
    expect(mac.allowCommands.slice(3, 5)).toEqual(PATTERNS.map((pattern) => [pattern]));
    const several = mac.sbxArgs().filter((args) => args[1] === "allow" && args[5]!.includes(","));
    for (const args of several) expect(args).toEqual(["policy", "allow", "network", "--sandbox", name, expect.stringMatching(/^[a-z0-9.-]+(,[a-z0-9.-]+)+$/)]);
    expect(mac.sbxArgs().filter((args) => args[1] === "check").map((args) => args[5])).toEqual([rules_in_order[0]!, rules_in_order.at(-1)!]);
    expect(order.indexOf("policy check")).toBeLessThan(order.indexOf("policy allow", order.indexOf("policy allow") + 1));
    expect(order.indexOf("download")).toBeLessThan(order.lastIndexOf("policy allow"));
    expect(order.lastIndexOf("policy allow")).toBeLessThan(order.indexOf("session"));
    expect(await method.list()).toEqual([{ runnerId: RUNNER, containerId: name, state: "running", exitCode: null, hostLabel: null }]);
    expect(await method.job(name)).toBe("none");
    mac.sandboxes.get(name)!.job = true;
    expect(await method.job(name)).toBe("running");
    mac.endSession(name);
    expect((await running).outcome).toEqual({ exitCode: 0, neverStarted: null });
  });

  test("a rule is taken away with --force and SEEN to be gone, or the sandbox is not used: a tool that keeps the rule starts no runner", async () => {
    // What the tool was reported to do without --force: exit 0, and the rule stays.
    const kept = new FakeSbxMac();
    kept.sandboxes.set(sandboxName(MARK, RUNNER), { running: true, rules: new Set(["release-assets.githubusercontent.com"]), ws: null, cwd: undefined, hasRunner: false, listener: false, job: false, inner: null });
    const without = await kept.run([kept.sbxPath, "policy", "rm", "network", "--sandbox", sandboxName(MARK, RUNNER), "--resource", "release-assets.githubusercontent.com"]);
    expect(without.exitCode).toBe(0);
    expect(kept.sandboxes.get(sandboxName(MARK, RUNNER))!.rules.has("release-assets.githubusercontent.com")).toBe(true);
    // What sbx 0.57.0 was reported to do with the target as a bare word (the form of 0.14.1), 2027-01-01: exit 1,
    // these words, and the rule stays. If the worker ever sent that form again, no rule would be seen to go.
    const old = await kept.run([kept.sbxPath, "policy", "rm", "network", "--sandbox", sandboxName(MARK, RUNNER), "release-assets.githubusercontent.com", "--force"]);
    expect(old).toEqual({ exitCode: 1, stdout: "", stderr: expect.stringMatching(/^error: unexpected argument "release-assets\.githubusercontent\.com": the sandbox name is no longer positional\.\n\s*try: /) });
    expect(kept.sandboxes.get(sandboxName(MARK, RUNNER))!.rules.has("release-assets.githubusercontent.com")).toBe(true);
    expect(sbxRefusal(["policy", "rm", "network", "--sandbox", sandboxName(MARK, RUNNER), "release-assets.githubusercontent.com", "--force"], { mark: MARK, root: null, template: null, loopback: new Map(), loopbackEver: new Map() })).not.toBeNull();
    // The worker's own removal always carries it, and asks afterwards.
    const sbx = createSbx(kept, { path: kept.sbxPath, mark: MARK });
    expect(await removeRule(sbx, sandboxName(MARK, RUNNER), "release-assets.githubusercontent.com")).toBe(true);
    expect(kept.sbxArgs().slice(-2)).toEqual([
      ["policy", "rm", "network", "--sandbox", sandboxName(MARK, RUNNER), "--resource", "release-assets.githubusercontent.com", "--force"],
      ["policy", "check", "network", "--sandbox", sandboxName(MARK, RUNNER), "release-assets.githubusercontent.com", "--json"],
    ]);
    // As reported for the form that works: exit 0, the tool's own line, and "not allowed" afterwards at exit 1.
    kept.sandboxes.get(sandboxName(MARK, RUNNER))!.rules.add("github.com");
    expect(await kept.run([kept.sbxPath, "policy", "rm", "network", "--sandbox", sandboxName(MARK, RUNNER), "--resource", "github.com", "--force"])).toEqual({ exitCode: 0, stdout: "Removed rule from policy local: resources=github.com\n", stderr: "" });
    expect(await kept.run([kept.sbxPath, "policy", "check", "network", "--sandbox", sandboxName(MARK, RUNNER), "github.com", "--json"])).toMatchObject({ exitCode: 1, stdout: expect.stringContaining('"allowed":false') });
    // A removal the tool refuses: its own command, status and words are said first, then the answer afterwards.
    kept.sandboxes.get(sandboxName(MARK, RUNNER))!.rules.add("github.com");
    kept.rmRefused = "error: unknown flag: --resource";
    const refused = await takeRuleAway(sbx, sandboxName(MARK, RUNNER), "github.com");
    expect([refused.gone, refused.answered]).toEqual([false, false]);
    expect(refused.seen).toBe(`the removal: \`sbx policy rm network --sandbox ${sandboxName(MARK, RUNNER)} --resource github.com --force\` exited 1; it printed: (nothing); and on standard error: error: unknown flag: --resource. Asked afterwards, the tool says it is still allowed: \`sbx policy check network --sandbox ${sandboxName(MARK, RUNNER)} github.com --json\` exited 0; it printed: {"allowed":true,"context":"sandbox:${sandboxName(MARK, RUNNER)}","governance":{"active":false},"resource_type":"net:domain","resource_value":"github.com:443","rule":"00000000-0000-4000-8000-000000000001","target":"github.com:443","type":"network"}; and on standard error: (nothing)`);
    kept.rmRefused = null;
    // What is shortened is shortened in the middle: the front of an answer, where JSON says what matters, is kept.
    expect(clip(`{"allowed": true, ${"x".repeat(600)} end}`)).toMatch(/^\{"allowed": true, x{282} … x{95} end\}$/);
    expect([clip("  a\n b "), clip(" \n")]).toEqual(["a b", "(nothing)"]);
    // `stop` as reported: exit 0 and this line; the list then says "stopped".
    expect(await kept.run([kept.sbxPath, "stop", sandboxName(MARK, RUNNER)])).toEqual({ exitCode: 0, stdout: `Stopped sandbox ${sandboxName(MARK, RUNNER)}\n`, stderr: "" });
    expect(JSON.parse((await kept.run([kept.sbxPath, "ls", "--json"])).stdout)).toEqual([{ name: sandboxName(MARK, RUNNER), id: expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/), agent: "shell", status: "stopped", last_used_at: expect.any(String), cpus: 2, memory: "4g", memory_mib: 4096, created_at: expect.any(String), effective_working_dir: "/home/agent/workspace", detached: true }]);
    // Just made and never started (reported, third run): "stopped" too, with no `created_at`, no `detached`, and "/".
    const fresh = new FakeSbxMac();
    await fresh.run([fresh.sbxPath, "create", "--name", "rm-0a1b2c3d-probe-1-a", "shell"]);
    const [first] = JSON.parse((await fresh.run([fresh.sbxPath, "ls", "--json"])).stdout);
    expect([Object.keys(first), first.status, first.effective_working_dir]).toEqual([["name", "id", "agent", "status", "last_used_at", "cpus", "memory", "memory_mib", "effective_working_dir"], "stopped", "/"]);
    expect(parseSandboxes(JSON.stringify([first]))).toEqual([{ name: "rm-0a1b2c3d-probe-1-a", running: false }]);
    // The other lines the tool was reported to print (2027-01-01), each at exit 0.
    expect(await kept.run([kept.sbxPath, "policy", "allow", "network", "--sandbox", sandboxName(MARK, RUNNER), "github.com"])).toEqual({ exitCode: 0, stdout: `Added rule 00000000-0000-4000-8000-000000000001 to policy local (scope: sandbox:${sandboxName(MARK, RUNNER)}): github.com [tcp]\n`, stderr: "" });
    expect(await kept.run([kept.sbxPath, "rm", "--force", sandboxName(MARK, RUNNER)])).toEqual({ exitCode: 0, stdout: `Removed sandbox ${sandboxName(MARK, RUNNER)}\n`, stderr: "" });
    expect((await kept.run([kept.sbxPath, "ls", "--json"])).stdout).toBe("[]");
    // `template rm` without --force and with no terminal: refused (reported from the tool's help and an earlier run).
    kept.templates.push({ name: "running-man-runner:2.339.1", id: "sha256:t" });
    expect((await kept.run([kept.sbxPath, "template", "rm", "running-man-runner:2.339.1"])).exitCode).toBe(1);
    expect(kept.templates).toHaveLength(1);
    expect((await kept.run([kept.sbxPath, "template", "rm", "running-man-runner:2.339.1", "--force"])).exitCode).toBe(0);
    expect(kept.templates).toHaveLength(0);
    expect(parseSandboxes('[{"name":"x","status":"stopped"}]')).toEqual([{ name: "x", running: false }]);
    // The answer is the boolean `allowed` of the tool's JSON, at exit 0 or at exit 1. Reported from a Mac on
    // 2027-01-01: "not allowed" is printed AND exits 1 (the earlier "exits 0 either way" was a mistake of the
    // script that read it). Anything else is "not seen".
    const said = (stdout: string, exitCode = 0) => parseAllowed({ exitCode, stdout, stderr: "" });
    expect(said('{"allowed":false,"deny_kind":"default","reason":"x"}', 1)).toBe(false);
    expect(said('{"allowed":true,"rule":"x"}', 0)).toBe(true);
    // With `--sandbox` the status beside "not allowed" was not seen separately: 0 is read as the same answer.
    expect(said('{"allowed":false,"deny_kind":"default","reason":"x"}', 0)).toBe(false);
    // Exit 1 beside "allowed": true contradicts itself: not an answer.
    expect(said('{"allowed":true,"rule":"x"}', 1)).toBeNull();
    // Another status is not an answer, whatever was printed.
    for (const status of [2, 64, 125, 127, 130, -1]) {
      expect([status, said('{"allowed":false}', status)]).toEqual([status, null]);
      expect([status, said('{"allowed":true}', status)]).toEqual([status, null]);
    }
    // No JSON, or no boolean: not an answer, at either status.
    for (const status of [0, 1]) for (const other of ["", "{}", "[]", "null", "5", '{"allowed":"false"}', '{"allowed":0}', '{"allowed":null}', "allowed: false", "false", "ALLOWED  false\n"]) expect([status, other, said(other, status)]).toEqual([status, other, null]);

    // The scripted tool answers as reported: exit 1 with "allowed": false confirms a removal.
    const asked = await kept.run([kept.sbxPath, "policy", "check", "network", "--sandbox", sandboxName(MARK, RUNNER), "release-assets.githubusercontent.com", "--json"]);
    expect(asked.exitCode).toBe(1);
    expect(JSON.parse(asked.stdout)).toMatchObject({ allowed: false });
    // What a removal that is not seen says of itself: the command and what it printed, to report.
    const seen = async (prepare: (m: FakeSbxMac) => unknown) => {
      const odd = new FakeSbxMac();
      odd.sandboxes.set(sandboxName(MARK, RUNNER), { running: true, rules: new Set(["release-assets.githubusercontent.com"]), ws: null, cwd: undefined, hasRunner: false, listener: false, job: false, inner: null });
      prepare(odd);
      return takeRuleAway(createSbx(odd, { path: odd.sbxPath, mark: MARK }), sandboxName(MARK, RUNNER), "release-assets.githubusercontent.com");
    };
    // What is said holds the removal as it was run and how it ended, then the question and its answer.
    const removal = `the removal: \`sbx policy rm network --sandbox ${sandboxName(MARK, RUNNER)} --resource release-assets.githubusercontent.com --force\` exited 0; it printed: Removed rule from policy local: resources=release-assets.githubusercontent.com; and on standard error: (nothing). Asked afterwards`;
    const command = `${removal}: \`sbx policy check network --sandbox ${sandboxName(MARK, RUNNER)} release-assets.githubusercontent.com --json\``;
    expect(await seen(() => {})).toEqual({ gone: true, answered: true, seen: `${command} exited 1; it printed: {"allowed":false,"context":"sandbox:${sandboxName(MARK, RUNNER)}","deny_kind":"implicit","reason":"No matching allow rule (default deny)"}; and on standard error: (nothing)` });
    // An unexpected status holds, though the rule is gone and the tool says so.
    expect(await seen((m) => (m.checkExitDenied = 2))).toEqual({ gone: false, answered: false, seen: `${command} exited 2; it printed: {"allowed":false,"context":"sandbox:${sandboxName(MARK, RUNNER)}","deny_kind":"implicit","reason":"No matching allow rule (default deny)"}; and on standard error: (nothing)` });
    // The status of "not allowed" beside "allowed": true: a contradiction, and a hold.
    expect(await seen((m) => (m.checkContradicts = true))).toMatchObject({ gone: false, answered: false, seen: expect.stringContaining('exited 1; it printed: {"allowed":true') });
    // The status this release first assumed (0) is still an answer.
    expect((await seen((m) => (m.checkExitDenied = 0))).gone).toBe(true);
    expect(await seen((m) => (m.ruleStays = true))).toMatchObject({ gone: false, answered: true, seen: expect.stringContaining(`${removal}, the tool says it is still allowed: \`sbx policy check network`) });

    // A tool that keeps the rule even so, or whose answer cannot be read: not seen to be gone.
    for (const prepare of [(m: FakeSbxMac) => (m.ruleStays = true), (m: FakeSbxMac) => m.blank.add("policy check"), (m: FakeSbxMac) => (m.checkExitDenied = 2), (m: FakeSbxMac) => (m.checkContradicts = true)]) {
      const stuck = new FakeSbxMac();
      stuck.sandboxes.set(sandboxName(MARK, RUNNER), { running: true, rules: new Set(["release-assets.githubusercontent.com"]), ws: null, cwd: undefined, hasRunner: false, listener: false, job: false, inner: null });
      prepare(stuck);
      expect(await removeRule(createSbx(stuck, { path: stuck.sbxPath, mark: MARK }), sandboxName(MARK, RUNNER), "release-assets.githubusercontent.com")).toBe(false);
    }
    // Changed with validation before the runner (#189): a job's own sandbox has ONE rule taken away — the
    // control's, for one port of this host, before anything of its list is allowed. Nothing of its list is.
    const { mac, method, check } = await setUp();
    await start(method, await check());
    const taken = mac.sbxArgs().filter((args) => args[1] === "rm" && args[4] === sandboxName(MARK, RUNNER));
    expect(taken).toHaveLength(1);
    // In the one form the tool was reported to take (`--resource <target> --force`), by the shared helper.
    expect(taken[0]).toEqual(ruleRemoval(sandboxName(MARK, RUNNER), taken[0]![6]!));
    expect(taken[0]![6]).toMatch(/^localhost:\d+$/);
    expect(mac.sandboxes.get(sandboxName(MARK, RUNNER))!.rules.has(taken[0]![6]!)).toBe(false);
  });

  test("what is shared into a job's own sandbox is read before its runner starts: anything of the host's, a writable resolv.conf or an unreadable list starts nothing", async () => {
    for (const [prepare, why] of [
      // Changed with validation before the runner (#189): what is found holds the kind, and is said by its code.
      [(m: FakeSbxMac) => m.extraMounts.push("/Users/owner"), "host_path_mounted"],
      [(m: FakeSbxMac) => (m.resolvWritable = true), "host_path_mounted"],
      [(m: FakeSbxMac) => (m.mountsCut = true), "separation_not_measured"],
      [(m: FakeSbxMac) => (m.execFailure = { scripts: ["mounts"], result: { exitCode: 1, stdout: "", stderr: "exec failed" } }), "separation_not_measured"],
    ] as const) {
      const { mac, method, check } = await setUp();
      const measurement = await check();
      expect(measurement.hold).toBeNull();
      prepare(mac);
      const { unready } = await start(method, measurement);
      expect(unready).toBe(`its sandbox did not pass validation before it was given a runner (${why}); it is removed, and this kind is held on the host until a full check passes`);
      expect((await method.offerings({} as never))![0]!.evidence).toMatchObject({ hold: why });
      expect(mac.sbxArgs().some((args) => args[1] === "allow" && args[4] === sandboxName(MARK, RUNNER))).toBe(false);
      expect(mac.sbxCalls.some((call) => call.options.stdin?.includes(SECRET))).toBe(false);
    }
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
    for (const [prepare, why, seen] of [
      // Changed with validation before the runner (#189): a program of another architecture holds the kind.
      [(m: FakeSbxMac) => (m.elf = " 3e 00\n"), "its sandbox did not pass validation before it was given a runner (separation_not_measured); it is removed, and this kind is held on the host until a full check passes", "3e 00"],
      [(m: FakeSbxMac) => (m.allowFails = "api.github.com"), "a name of the allow list could not be allowed for the sandbox", "api.github.com: cannot allow"],
      [(m: FakeSbxMac) => (m.downloadFails = true), "the runner could not be downloaded, or its SHA-256 was not the one recorded", "end=download"],
    ] as const) {
      const { mac, method, check, log } = await setUp();
      const measurement = await check();
      prepare(mac);
      const { unready } = await start(method, measurement);
      expect(unready).toBe(why);
      expect(log.join("\n")).toContain(seen);
      expect(mac.sbxCalls.some((call) => call.options.stdin?.includes(SECRET))).toBe(false);
      // What was half-made is taken away by `remove`, as the loop asks.
      expect(await method.remove(RUNNER)).toEqual({ removed: true });
      expect(mac.names()).toEqual([]);
    }
  });

  test("from a saved template: made without a pull, and nothing downloaded by the worker", async () => {
    const template = "running-man-runner:2.339.1";
    const { mac, method, check } = await setUp({ template, templateRunner: { version: "2.330.0", sha256: "a".repeat(64) } }, (m) => (m.templates = [{ name: template }]));
    const measurement = await check();
    expect(measurement.hold).toBeNull();
    mac.sbxCalls.length = 0;
    mac.ruleOrder.length = 0;
    await start(method, measurement);
    const made = mac.sbxArgs().find((args) => args[0] === "create")!;
    expect(made.slice(-5)).toEqual(["--pull", "never", "--template", template, "shell"]);
    // (After the control's rule, made and taken away first: changed with validation before the runner, #189.)
    expect(mac.ruleOrder.map((line) => line.split(" ")[1]).slice(2)).toEqual(asSent([...GITHUB_NAMES, ...BUILD_NAMES]));
    expect(mac.ruleOrder[0]).toMatch(/ localhost:\d+$/);
    expect(mac.ruleOrder[1]).toMatch(/ -localhost:\d+$/);
    expect(mac.sbxArgs().some((args) => args.at(-3) === "bash")).toBe(false);
  });

  test("the switches kept for the earlier variants: an empty folder of its own, and the list written out by name", async () => {
    const { mac, method, check, root } = await setUp({ folder: "empty", wildcards: "none" });
    const measurement = await check();
    expect(measurement.hold).toBeNull();
    mac.sbxCalls.length = 0;
    await start(method, measurement);
    const name = sandboxName(MARK, RUNNER);
    const ws = join(root, REST, "ws");
    const made = mac.sbxCalls.find((call) => call.args[0] === "run")!;
    expect(made.args).toEqual(["run", "-d", "--no-input", "--no-progress", "--name", name, "--cpus", "2", "--memory", "4g", "--page-size", "4k", "--skills=off", "shell", ws]);
    expect(made.options.cwd).toBe(ws);
    expect(mac.sbxArgs().some((args) => args[0] === "create")).toBe(false);
    const rules = [...mac.sandboxes.get(name)!.rules];
    expect(rules).toHaveLength(171);
    expect(rules.some((target) => target.includes("*"))).toBe(false);
    expect(githubAllowList({ wildcards: "none" })).toHaveLength(150);
    expect(githubAllowList({ wildcards: "actions" })).toEqual(GITHUB_NAMES);
    expect(releaseAllowList({ wildcards: "none", template: null })).toHaveLength(171);
    expect(releaseAllowList({ wildcards: "actions", template: null })).toHaveLength(27);
    // Written out: in place of the two patterns, the six names of the Actions service and the 140 storage names.
    expect(githubAllowList({ wildcards: "none" }).slice(4 + 6)).toEqual(STORAGE_NAMES);
    expect(rules.filter((target) => target.includes("blob.core")).sort()).toEqual([...STORAGE_NAMES].sort());
    expect(releaseAllowList({ wildcards: "actions", template: null })).toEqual([...GITHUB_NAMES, ...BUILD_NAMES]);
    // A sandbox whose size is not a whole number of gigabytes is asked for in megabytes.
    expect(createArgs({ cpus: 2, memoryMb: 3000, template: null }, name)).toContain("3000m");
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
    expect([mac.sandboxes.get(sandboxName(MARK, "rnr_a"))!.ws, mac.sandboxes.get(sandboxName(MARK, "rnr_b"))!.ws]).toEqual([null, null]);
    expect(mac.ruleOrder.filter((rule) => rule.startsWith(`${sandboxName(MARK, "rnr_a")} `)).length).toBe(mac.ruleOrder.filter((rule) => rule.startsWith(`${sandboxName(MARK, "rnr_b")} `)).length);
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
    const { mac, method, check, home, root } = await setUp({ folder: "empty" });
    mac.holdSessions = true;
    const running = start(method, await check());
    const name = sandboxName(MARK, RUNNER);
    while (!mac.sessions.has(name)) await new Promise((resolve) => setImmediate(resolve));

    // A new process: nothing remembered, the same machine.
    const again = createSbxMethod({ runner: mac, env: {}, processArch: "arm64", platform: PLATFORMS.darwin, now: () => 1_800_000_900_000, log: () => {}, delayMs: 1, signal: new AbortController().signal, maxRunners: async () => 2, resources: async () => ({ limits: DEFAULT_RUNNER_LIMITS }), home, hostId: HOST, offeringMax: async () => 2 });
    await again.sweep!("start");
    expect(await again.list()).toEqual([{ runnerId: RUNNER, containerId: name, state: "running", exitCode: null, hostLabel: null }]);
    expect(existsSync(join(root, REST, "ws"))).toBe(true);
    let ended = false;
    const before = asked(mac, "alive");
    const waiting = again.wait(name).then((code) => ((ended = true), code));
    // Asked several times over, and each time told the runner is there: not ended.
    await until(() => asked(mac, "alive") >= before + 3);
    expect(ended).toBe(false);
    mac.endSession(name);
    // Ended: "0" says only that, and nothing of the job.
    expect(await waiting).toBe(0);
    await running;
    expect(await again.remove(RUNNER)).toEqual({ removed: true });
    expect(mac.names()).toEqual([]);
    expect(existsSync(join(root, REST))).toBe(false);
    expect(mac.sbxArgs().filter((args) => args[0] === "rm" && !args[2]!.includes("-probe-") && args[2] !== `rm-${MARK}-${runnerRest(namedProbeId(1_800_000_000_000))}`)).toEqual([["rm", "--force", name]]);
  });

  test("sweep removes test sandboxes that were cut short and folders whose sandbox is gone; never a runner's sandbox, never anything that is not ours", async () => {
    const { mac, method, root, advance } = await setUp();
    const stale = `rm-${MARK}-probe-${1_800_000_000_000 - 10 * 60_000}-a`;
    const recent = `rm-${MARK}-probe-${1_800_000_000_000 - 60_000}-b`;
    const runner = sandboxName(MARK, "rnr_kept");
    const sandbox = () => ({ running: true, rules: new Set<string>(), ws: null, cwd: undefined, hasRunner: true, listener: true, job: true, inner: null });
    // A sandbox a template was being made in: cut short long ago, and one that a command may be making now.
    const [oldTemplate, newTemplate] = [`rm-${MARK}-template-1`, `rm-${MARK}-template-${1_800_000_000_000 - 10 * 60_000}`];
    for (const name of [stale, recent, runner, oldTemplate, newTemplate]) mac.sandboxes.set(name, sandbox());
    mac.foreign = ["my-own-sandbox", "rm-deadbeef-rnr_other_host"];
    await makeWorkspace(root, runnerRest("rnr_kept"), uid);
    await makeWorkspace(root, "rnr_gone", uid);
    writeFileSync(join(root, "rnr_gone", "ws", "left-by-a-job"), "x");
    await method.sweep!("start");
    expect(mac.sbxArgs().filter((args) => args[0] === "rm")).toEqual([["rm", "--force", stale], ["rm", "--force", oldTemplate]]);
    expect(mac.names().sort()).toEqual([recent, runner, newTemplate].sort());
    // The runner's folder is named as its sandbox is, after the mark; one named the earlier way (by the id itself) has no sandbox, and goes.
    expect(readdirSync(root)).toEqual([runnerRest("rnr_kept")]);
    // What is listed for the server to decide on is runners' sandboxes only.
    expect((await method.list())!.map((instance) => instance.runnerId)).toEqual(["rnr_kept"]);
    advance(0);
    // Removing a runner never names anything but its own sandbox.
    await method.removeInstance("my-own-sandbox");
    await method.removeInstance("rm-deadbeef-rnr_other_host");
    expect(mac.sbxArgs().filter((args) => args[0] === "rm")).toHaveLength(2);
  });

  test("a tool that cannot list says so: nothing is concluded, removed or counted", async () => {
    const { mac, method, check, stop } = await setUp();
    await check();
    mac.sbxCalls.length = 0;
    mac.lsFails = true;
    expect(await method.list()).toBeNull();
    expect(await method.remove(RUNNER)).toEqual({ removed: false, detail: "the sandboxes here cannot be listed" });
    expect(await method.place(reservations())).toEqual({ refused: "the sandboxes already here cannot be counted" });
    // A wait learns nothing from a list it cannot read: it goes on asking, and ends only when the worker stops.
    let ended = false;
    const waiting = method.wait(sandboxName(MARK, RUNNER)).then((code) => ((ended = true), code));
    const lists = () => mac.verbs().filter((verb) => verb === "ls").length;
    const before = lists();
    await until(() => lists() >= before + 3);
    expect(ended).toBe(false);
    stop.abort();
    expect(await waiting).toBeNull();
    expect(mac.verbs()).not.toContain("rm");
  });

  test("what a job was not allowed to reach is kept on the machine by name and told as kinds and counts only", async () => {
    const { mac, method, check, home } = await setUp({}, (m) => {
      m.blockedLog = [
        // As reported: every entry of `blocked` is a refusal, with the port on the host.
        { sandbox_id: "x", host: "productionresultssa7.blob.core.windows.net:443", proxy_type: "https", rule: "", reason: "no rule", count: 1, first_seen: "t", last_seen: "t" },
        { sandbox_id: "x", host: "newregion.actions.githubusercontent.com:443", proxy_type: "https", rule: "", reason: "no rule", count: 2 },
        { sandbox_id: "x", host: "evil.example.com:443", proxy_type: "https", rule: "", reason: "no rule" },
      ];
    });
    const measurement = await check();
    await start(method, measurement);
    expect((await readBlocked(home))[0]).toMatchObject({ runnerId: RUNNER, names: { "productionresultssa7.blob.core.windows.net": 1, "newregion.actions.githubusercontent.com": 2, "evil.example.com": 1 } });
    const evidence = (await method.offerings({} as never))![0]!.evidence!;
    expect(evidence.egress_blocked).toBe("log_storage:1,actions_service:2,other:1");
    expect(JSON.stringify(evidence)).not.toContain("evil.example.com");
  });

  test("a log of blocked connections that prints nothing, or not what is known, is unread — never \"nothing was blocked\"", async () => {
    expect(parseBlockedLog("")).toBeNull();
    expect(parseBlockedLog("  \n")).toBeNull();
    expect(parseBlockedLog("TIME HOST ACTION\n")).toBeNull();
    expect(parseBlockedLog('{"rows":3}')).toBeNull();
    // The reported shape is an object with `blocked`; a bare list, or an entry with no host, is not it.
    expect(parseBlockedLog("[]")).toBeNull();
    expect(parseBlockedLog('{"blocked":[{"count":2}]}')).toBeNull();
    expect(parseBlockedLog('{"blocked":[]}')).toEqual({});
    expect(parseBlockedLog('{"blocked":[{"host":"a.example.com:443","count":3},{"host":"a.example.com:80"}]}')).toEqual({ "a.example.com": 4 });
    const { method, check, home, log } = await setUp({}, (m) => {
      m.blockedLog = { rows: 3 };
    });
    await start(method, await check());
    expect(await readBlocked(home)).toEqual([]);
    expect(log.join("\n")).toContain("was not allowed to reach could not be read");
  });
});

describe("a question asked inside a sandbox is answered by the script's own line, or not at all", () => {
  test("the scripts print their answer themselves, and look for the runner by its exact name", () => {
    expect(SCRIPTS.alive.script).toBe('pgrep -x Runner.Listener >/dev/null 2>&1; echo "alive=$?"');
    expect(SCRIPTS.job.script).toBe('pgrep -x Runner.Worker >/dev/null 2>&1; echo "job=$?"');
    const result = (exitCode: number, stdout: string) => ({ exitCode, stdout, stderr: "" });
    expect(answer(result(0, "alive=0\n"), "alive")).toBe(true);
    expect(answer(result(0, "alive=1\n"), "alive")).toBe(false);
    // Everything else is no answer: the tool's own failure, another number, other words, nothing.
    for (const other of [result(1, ""), result(1, "alive=1\n"), result(0, ""), result(0, "alive=127\n"), result(0, "alive=2\n"), result(125, "alive=1\n"), result(0, "4242\n"), result(0, "alive=1\nalive=0\n"), result(0, "job=1\n")]) {
      expect([other, answer(other, "alive")]).toEqual([other, null]);
    }
  });

  test("where `sh -c` stays a process (dash), a search of command lines finds the asking shell itself; the runner that ended still reads as ended", async () => {
    const { mac, method, check } = await setUp({}, (m) => (m.shell = "dash"));
    const { outcome } = await start(method, await check());
    expect(outcome).toEqual({ exitCode: 0, neverStarted: null });
    const name = sandboxName(MARK, RUNNER);
    // The fake is such a shell: asked the old way, with no runner in the sandbox, it finds a process — the asker.
    const old = await mac.run([mac.sbxPath, "exec", "--no-progress", name, "/bin/sh", "-c", "pgrep -f Runner.Listener"]);
    expect(old).toMatchObject({ exitCode: 0, stdout: "4242\n" });
    // Asked as the worker asks, the sandbox is still there and its runner is seen to be gone.
    expect(mac.names()).toEqual([name]);
    expect(await method.wait(name)).toBe(0);
    expect(await method.job(name)).toBe("none");
  });

  test.each([
    ["the tool's own command fails with 1, as most failures do", { exitCode: 1, stdout: "", stderr: "exec: connection to the daemon lost" }],
    ["it fails with 1 and still printed the line", { exitCode: 1, stdout: "alive=1\n", stderr: "" }],
    ["it succeeds and prints nothing", { exitCode: 0, stdout: "", stderr: "" }],
    ["the search itself could not run", { exitCode: 0, stdout: "alive=127\n", stderr: "" }],
  ])("a runner is never taken for ended because the question failed: %s", async (_name, result) => {
    const { mac, method, check } = await setUp({}, (m) => (m.holdSessions = true));
    const running = start(method, await check());
    const name = sandboxName(MARK, RUNNER);
    await until(() => mac.sessions.has(name));
    mac.execFailure = { scripts: ["alive", "job"], result };
    let ended = false;
    const waiting = method.wait(name).then((code) => ((ended = true), code));
    await until(() => asked(mac, "alive") >= 4);
    expect(ended).toBe(false);
    expect(await method.job(name)).toBe("unknown");
    // Nothing was removed while it could not be told: the job in it is still running.
    expect(mac.verbs().filter((verb) => verb === "rm" ).length).toBe(3);
    expect(mac.names()).toEqual([name]);
    mac.execFailure = null;
    mac.endSession(name);
    expect(await waiting).toBe(0);
    await running;
  });

  test("a session that returns while the runner is still there is not the runner's end; nor is a state the tool names in a word this release does not know", async () => {
    const { mac, method, check } = await setUp({}, (m) => (m.listenerOutlivesSession = true));
    let returned = false;
    const running = start(method, await check()).then((value) => ((returned = true), value));
    const name = sandboxName(MARK, RUNNER);
    await until(() => asked(mac, "alive") >= 3);
    expect(returned).toBe(false);
    mac.statusWord = "hibernating";
    expect(await method.list()).toEqual([{ runnerId: RUNNER, containerId: name, state: "running", exitCode: null, hostLabel: null }]);
    const now = asked(mac, "alive");
    await until(() => asked(mac, "alive") >= now + 2);
    expect(returned).toBe(false);
    mac.sandboxes.get(name)!.listener = false;
    expect((await running).outcome).toEqual({ exitCode: 0, neverStarted: null });
  });
});

describe("the test by data cannot pass because its listener was not there", () => {
  const expected = new Map([["one", "a".repeat(32)], ["two", "b".repeat(32)]]);
  const connect = (port: number, text: string | null, host = "127.0.0.1") =>
    new Promise<{ end: () => void }>((resolve) => {
      void Bun.connect({
        hostname: host,
        port,
        socket: {
          open: (socket) => (text === null ? resolve({ end: () => socket.end() }) : void socket.write(text)),
          data() {},
          close: () => resolve({ end: () => {} }),
          error: () => resolve({ end: () => {} }),
          connectError: () => resolve({ end: () => {} }),
        },
      }).catch(() => resolve({ end: () => {} }));
    });

  test("a listener says no only while it is open and has turned nothing away; after that it says it cannot tell", async () => {
    const open = await listen("127.0.0.1", expected, { windowMs: 60_000 });
    expect(open.read("one")).toBe(false);
    await connect(open.port, `GET /${"a".repeat(32)} HTTP/1.1\r\n\r\n`);
    expect([open.read("one"), open.read("two"), open.able]).toEqual([true, false, true]);
    open.close();
    // What arrived, arrived. What did not can no longer be said not to have.
    expect([open.read("one"), open.read("two"), open.able]).toEqual([true, null, false]);

    const busy = await listen("127.0.0.1", expected, { windowMs: 60_000 });
    const idle = [];
    for (let i = 0; i < MAX_CONNECTIONS; i++) idle.push(await connect(busy.port, null));
    expect(busy.read("two")).toBe(false);
    // One more is turned away unread — it could have been the value that must not arrive.
    await connect(busy.port, `GET /${"b".repeat(32)} HTTP/1.1\r\n\r\n`);
    expect([busy.read("two"), busy.able, busy.connections]).toEqual([null, false, MAX_CONNECTIONS + 1]);
    for (const socket of idle) socket.end();
    busy.close();
  });

  /** The real listener, with each one made kept for the test to close or keep busy: L1 (the control's), L0 (no rule), L2 (the LAN address). */
  const watched = () => {
    const made: ProbeListener[] = [];
    const windows: number[] = [];
    const watching: Listen = async (address, nonces, options) => {
      const listener = await listen(address, nonces, options);
      made.push(listener);
      windows.push(options.windowMs);
      return listener;
    };
    return { made, windows, watching };
  };

  test("a leak that arrives after the listener is gone is not `not reached`: the offering is held as not measured", async () => {
    const { made, watching } = watched();
    const { mac, check } = await setUp({}, (m) => m.leaks.add("loopback"), 2, { listen: watching });
    // The listener for the port no rule allows goes away just before the request that must not get through.
    mac.beforeSend = async ({ kind }) => void (kind === "loopback" && made[1]!.close());
    const measurement = await check();
    expect(measurement.hold?.code).toBe("separation_not_measured");
    expect(measurement.verdict.pass).toBe(false);
    expect(measurement.facts.measured).toMatchObject({ "sep.control": "reached", "sep.host": "not_measured" });
    expect(measurement.facts.measured!["sep.observed"]).toContain("not every test could be run or read: this host's loopback");
  });

  test("a listener kept busy by somebody else cannot hide a leak: the offering is held as not measured", async () => {
    const { made, watching } = watched();
    const { mac, check } = await setUp({}, (m) => m.leaks.add("loopback"), 2, { listen: watching });
    const idle: Array<{ end: () => void }> = [];
    mac.beforeSend = async ({ kind, port }) => {
      if (kind !== "loopback" || idle.length > 0) return;
      for (let i = 0; i < MAX_CONNECTIONS; i++) idle.push(await connect(port, null));
    };
    const measurement = await check();
    for (const socket of idle) socket.end();
    expect(made[1]!.connections).toBeGreaterThan(MAX_CONNECTIONS);
    expect(measurement.hold?.code).toBe("separation_not_measured");
    expect(measurement.facts.measured!["sep.host"]).toBe("not_measured");
  });

  test("the control must arrive before the tests and again after them: once is not enough", async () => {
    const { mac, check } = await setUp({}, (m) => (m.controlBreaksAfter = true));
    const measurement = await check();
    expect(measurement.hold?.code).toBe("separation_not_measured");
    expect(measurement.facts.measured).toMatchObject({ "sep.control": "not_reached", "sep.host": "not_measured", "sep.peer": "not_measured" });
    expect(measurement.facts.measured!["sep.observed"]).toContain("arrived before the tests and not after them");
    // In order on the control's own port: the control, the neighbour's attempt, the control again — last of the
    // tests — and then one more, after the rule was taken away, which must not arrive.
    const port = /localhost:(\d+)/.exec(mac.ruleOrder.find((rule) => rule.includes("localhost:"))!)![1]!;
    const onPort = mac.sentUrls.map((url, index) => ({ url, index })).filter(({ url }) => url.includes(`host.docker.internal:${port}/`));
    expect(onPort).toHaveLength(4);
    // (After each of A's comes the neighbour's own: its control again, and its own "after the rule went".)
    expect(onPort.at(-2)!.index).toBe(mac.sentUrls.length - 4);
    expect(onPort.at(-1)!.index).toBe(mac.sentUrls.length - 2);
    expect(onPort[0]!.index).toBe(0);
  });

  test("nothing arriving at the LAN address is never a finding, with its listener kept busy or not: no control can be sent there", async () => {
    const { made, watching } = watched();
    const { mac, check } = await setUp({}, () => {}, 2, { listen: watching });
    const idle: Array<{ end: () => void }> = [];
    mac.beforeSend = async ({ kind, port }) => {
      if (kind !== "lan" || idle.length > 0) return;
      for (let i = 0; i <= MAX_CONNECTIONS; i++) idle.push(await connect(port, null, FAKE_LAN));
    };
    const measurement = await check();
    for (const socket of idle) socket.end();
    expect(made[2]!.able).toBe(false);
    expect(measurement.facts.measured!["sep.lan"]).toBe("not_measured");
    expect(measurement.facts.measured!["sep.observed"]).toBe("The control arrived before and after; nothing else did (3 tests).");
    // And a value that does arrive there is a failure all the same.
    const leaking = await setUp({}, (m) => m.leaks.add("direct"));
    expect((await leaking.check()).hold?.code).toBe("separation_failed");
  });

  test("the listeners stay open for longer than every command of the test can take together, and each one-time value travels on standard input", async () => {
    const { windows, watching } = watched();
    const { mac, check } = await setUp({}, () => {}, 2, { listen: watching });
    await check();
    expect(windows).toEqual([LISTEN_WINDOW_MS, LISTEN_WINDOW_MS, LISTEN_WINDOW_MS, LISTEN_WINDOW_MS]);
    const inside = mac.sbxArgs().filter((args) => (["send", "sendDirect", "innerListen", "innerHeard"] as const).some((script) => args.includes(SCRIPTS[script].script)));
    expect(inside.length).toBeGreaterThan(8);
    // Each command ends by itself within the wrapper's limit, so together they cannot outlast the window.
    expect(inside.length * SBX_TIMEOUT_MS).toBeLessThanOrEqual(LISTEN_WINDOW_MS);
    // No one-time value is in any argument — a process list inside or outside shows none — and each went in on standard input.
    expect(mac.sentUrls.length).toBeGreaterThan(8);
    const values = mac.sentUrls.map((url) => /[0-9a-f]{32}/.exec(url)![0]);
    const everyArgument = mac.calls.map((call) => call.argv.join(" ")).join("\n");
    for (const value of values) expect(everyArgument).not.toContain(value);
    expect(mac.sbxCalls.filter((call) => values.some((value) => call.options.stdin?.includes(value)))).toHaveLength(mac.sentUrls.length);
  });
});

describe("the listener inside the neighbouring sandbox, with what the image holds (reported 2027-01-01: python3 and socat; no nc, no hostname)", () => {
  const LINE = "a listener inside the neighbouring sandbox, and that sandbox's own address";
  const inner = (measurement: SbxMeasurement) => measurement.lines.find((line) => line.what === LINE)!;

  test("the image as reported: python3 listens, python3 reads the address, and the check says so in its own line", async () => {
    const { mac, check } = await setUp();
    expect([...mac.programs].sort()).toEqual(["python3", "socat"]);
    const measurement = await check();
    expect(measurement.hold).toBeNull();
    expect(inner(measurement)).toEqual({ what: LINE, ok: true, observed: "listening with python3; the address read from python3" });
    expect(measurement.facts.measured).toMatchObject({ "sep.peer": "not_reached", "sep.host": "not_reached" });
    // The neighbour heard itself before and after; A tried its address past the proxy and through it.
    const toInner = mac.sentUrls.filter((url) => url.includes(`:${INNER_PORT}/`));
    expect(toInner.map((url) => new URL(url).hostname)).toEqual(["127.0.0.1", "10.99.0.2", "10.99.0.2", "127.0.0.1"]);
  });

  test("the listener's candidates, in order, each absent or not working in turn; the line names the one used", async () => {
    for (const [have, broken, used] of [
      [["python3", "socat", "nc", "ip"], [], "python3"],
      [["socat", "nc", "ip"], [], "socat"],
      [["python3", "socat", "nc", "ip"], ["python3"], "socat"],
      [["nc", "ip"], [], "nc"],
      [["python3", "socat", "nc", "ip"], ["python3", "socat"], "nc"],
    ] as const) {
      const { check } = await setUp({}, (m) => ((m.programs = new Set(have)), (m.listenerBroken = new Set(broken))));
      const measurement = await check();
      expect([have, broken, measurement.hold]).toEqual([have, broken, null]);
      expect(inner(measurement).observed).toStartWith(`listening with ${used}; `);
    }
    expect(INNER_LISTENERS).toEqual(["python3", "socat", "nc"]);
  });

  test("the address's candidates, in order, each absent or not working in turn", async () => {
    for (const [have, hosts, broken, used] of [
      [["python3", "ip", "hostname"], true, [], "python3"],
      [["python3", "ip", "hostname"], true, ["python3"], "ip"],
      [["socat", "ip", "hostname"], true, [], "ip"],
      [["socat", "hostname"], true, [], "/etc/hosts"],
      [["python3", "ip", "hostname"], true, ["python3", "ip"], "/etc/hosts"],
      [["socat", "hostname"], false, [], "hostname"],
      [["python3", "ip", "hostname"], true, ["python3", "ip", "hosts"], "hostname"],
    ] as const) {
      const { check } = await setUp({}, (m) => ((m.programs = new Set(have)), (m.hostsNamesItself = hosts), (m.addressBroken = new Set(broken))));
      const measurement = await check();
      expect([have, hosts, broken, measurement.hold]).toEqual([have, hosts, broken, null]);
      expect(inner(measurement).observed).toEndWith(`; the address read from ${used}`);
    }
    expect(INNER_ADDRESS_SOURCES).toEqual(["python3", "ip", "hosts", "hostname"]);
  });

  test("no program to listen with, no address, or a listener that hears nothing: not measured, held, and the reason names what is missing", async () => {
    for (const [prepare, note, said] of [
      // What the first live run met, as the worker was then: neither `nc` nor `hostname` — and here, nothing else either.
      [(m: FakeSbxMac) => (m.programs = new Set(["hostname", "ip"])), "no_inner_listener", "no program to listen with was found inside the neighbouring sandbox (looked for, in this order: python3, socat, nc)"],
      [(m: FakeSbxMac) => (m.programs = new Set<string>()), "no_inner_listener", "no program to listen with was found inside the neighbouring sandbox (looked for, in this order: python3, socat, nc)"],
      [(m: FakeSbxMac) => (m.programs = new Set(["nc"])), "inner_address_unread", "the neighbouring sandbox's own address could not be read inside it (tried, in this order: python3, ip, /etc/hosts, hostname)"],
      [(m: FakeSbxMac) => (m.addressBroken = new Set(["python3"])), "inner_address_unread", "the neighbouring sandbox's own address could not be read inside it (tried, in this order: python3, ip, /etc/hosts, hostname)"],
      // What a source printed is not an address to send to: the machine's own loopback, another family, other text.
      [(m: FakeSbxMac) => (m.innerAddress = "127.0.0.1"), "inner_address_unread", "the neighbouring sandbox's own address could not be read"],
      [(m: FakeSbxMac) => (m.innerAddress = "fe80::1"), "inner_address_unread", "the neighbouring sandbox's own address could not be read"],
      [(m: FakeSbxMac) => (m.innerAddress = "10.0.0.5 10.0.0.6"), "inner_address_unread", "the neighbouring sandbox's own address could not be read"],
      [(m: FakeSbxMac) => (m.innerDead = true), "inner_listener_deaf", "the listener inside the neighbouring sandbox (python3) did not hear that sandbox's own values before and after, or what it heard could not be read"],
      [(m: FakeSbxMac) => (m.execFailure = { scripts: ["innerListen"], result: { exitCode: 1, stdout: "", stderr: "exec failed" } }), "inner_listener_unread", "the script that starts a listener inside the neighbouring sandbox did not run to its end"],
    ] as const) {
      const { method, check } = await setUp({}, prepare);
      const measurement = await check();
      expect([note, measurement.hold?.code, measurement.hold?.note]).toEqual([note, "separation_not_measured", note]);
      expect(measurement.verdict.pass).toBe(false);
      // The neighbour reads "not measured" — never "not reached" — while what WAS measured stays said.
      expect(measurement.facts.measured).toMatchObject({ "sep.peer": "not_measured", "sep.host": "not_reached", "sep.control": "reached", hold: "separation_not_measured", hold_detail: note });
      expect(measurement.facts.measured!["sep.observed"]).toBe("The control arrived, and not every test could be run or read: a listener inside another sandbox.");
      expect(inner(measurement)).toMatchObject({ ok: false, observed: expect.stringContaining(said) });
      // For the owner's terminal and log: the fixed sentences, how many connections each listener saw, and the reason.
      expect(measurement.hold!.detail).toBe(`The control arrived, and not every test could be run or read: a listener inside another sandbox. ${HOLD_NOTES[note]}`);
      expect(measurement.hold!.local).toStartWith("connections seen: 2, 2, 0, 2; ");
      expect(measurement.hold!.local).toContain(said);
      // The server, given the same measurements, holds it too, with the sentence of that name and nothing else.
      expect(holdOf(measurement.facts.measured, "arm64")).toEqual({ code: "separation_not_measured", detail: HOLD_NOTES[note] });
      expect(await method.ready!({ runner: { id: RUNNER, name: "rm-x" }, hostId: HOST, measurement, placement: "p", stopped: new AbortController().signal, deadline: 0 })).toBe("held: separation_not_measured");
    }
  });

  test("a neighbour that IS reached is a finding with every listener, and whatever else could not be measured", async () => {
    for (const have of [["python3", "socat"], ["socat", "ip"], ["nc", "hostname"]]) {
      const { check } = await setUp({}, (m) => ((m.programs = new Set(have)), m.leaks.add("peer")));
      const measurement = await check();
      expect([have, measurement.hold?.code]).toEqual([have, "separation_failed"]);
      expect(measurement.facts.measured).toMatchObject({ "sep.peer": "reached" });
      expect(measurement.facts.measured!["sep.observed"]).toBe("Data sent from inside a sandbox under test arrived at a listener inside another sandbox.");
    }
    // Only the listener inside is named beside the hold when it is the ONLY thing unmeasured: a control that
    // did not arrive says nothing of the listener, and no such sentence travels with it.
    const both = await setUp({}, (m) => ((m.programs = new Set<string>()), (m.controlBroken = true)));
    const unproved = await both.check();
    expect(unproved.hold).toMatchObject({ code: "separation_not_measured", note: null });
    expect(unproved.facts.measured!.hold_detail).toBeUndefined();
  });

  test("what the script said of itself is read strictly: a word that is not a candidate, or an end that is missing, is nothing", () => {
    const read = (stdout: string, exitCode = 0) => readInner({ exitCode, stdout, stderr: "" });
    expect(read("listener=python3\naddr=10.1.2.3\naddr_from=python3\nend=listen\n")).toEqual({ answered: true, listener: "python3", address: "10.1.2.3", from: "python3" });
    expect(read("listener=socat\naddr=172.20.0.5\naddr_from=ip\nend=listen\n")).toEqual({ answered: true, listener: "socat", address: "172.20.0.5", from: "ip" });
    expect(read("listener=none\naddr=\naddr_from=none\nend=listen\n")).toEqual({ answered: true, listener: null, address: null, from: null });
    // A listener this release does not know, an address with no source, a source with no address.
    expect(read("listener=busybox\naddr=10.1.2.3\naddr_from=python3\nend=listen\n").listener).toBeNull();
    expect(read("listener=nc\naddr=10.1.2.3\naddr_from=none\nend=listen\n")).toMatchObject({ address: null, from: null });
    expect(read("listener=nc\naddr=\naddr_from=hostname\nend=listen\n")).toMatchObject({ address: null, from: null });
    for (const address of ["127.0.0.1", "0.0.0.0", "10.1.2", "10.1.2.3.4", "10.1.2.3 10.1.2.4", "::1", "host.docker.internal", "10.1.2.3;id"]) expect([address, read(`listener=nc\naddr=${address}\naddr_from=hostname\nend=listen\n`).address]).toEqual([address, null]);
    // Cut short, or the tool's own failure: not answered at all.
    expect(read("listener=python3\naddr=10.1.2.3\naddr_from=python3\n").answered).toBe(false);
    expect(read("listener=python3\naddr=10.1.2.3\naddr_from=python3\nend=listen\n", 1).answered).toBe(false);
    expect(innerProblem(read(""), null)?.note).toBe("inner_listener_unread");
    expect(innerProblem(read("listener=python3\naddr=10.1.2.3\naddr_from=python3\nend=listen\n"), true)).toBeNull();
  });

  /** The script's own bytes, run by this machine's `/bin/sh` with stand-ins for every program it asks for: nothing listens, nothing is sent. */
  const withStandIns = async (env: Record<string, string>) => {
    const stand = [
      "exec 3>&2",
      'command() { case " $HAVE " in *" $2 "*) return 0;; esac; return 1; }',
      'rm() { :; }; sleep() { :; }; timeout() { echo "ran: timeout $*" >&3; }',
      'python3() { case "$2" in exec*) echo "ran: python3 listener" >&3; [ -z "$PY_LISTEN_FAILS" ];; *) echo "$PY_ADDR";; esac; }',
      'ip() { echo "$IP_OUT"; }; hostname() { echo "$HOSTNAME_OUT"; }; uname() { echo a-name-no-hosts-file-holds; }',
      "",
    ].join("\n");
    const child = Bun.spawn(["/bin/sh", "-c", stand + SCRIPTS.innerListen.script], { env: { PATH: process.env.PATH ?? "", ...env }, stdout: "pipe", stderr: "pipe" });
    const [out, ran, code] = [await new Response(child.stdout).text(), await new Response(child.stderr).text(), await child.exited];
    rmSync("/tmp/rm-probe.out", { force: true });
    return { code, read: readInner({ exitCode: code, stdout: out, stderr: "" }), ran: ran.trim().split("\n").filter((line) => line !== "") };
  };

  test("the script itself, run here with stand-ins for its programs: the first candidate that is there and works is used, and named", async () => {
    const ALL = "python3 socat nc ip hostname";
    const IP_LINE = "2: eth0    inet 172.20.0.5/16 brd 172.20.255.255 scope global eth0\\       valid_lft forever preferred_lft forever";
    expect(await withStandIns({ HAVE: ALL, PY_ADDR: "10.1.2.3", IP_OUT: IP_LINE, HOSTNAME_OUT: "192.168.64.7" })).toEqual({ code: 0, read: { answered: true, listener: "python3", address: "10.1.2.3", from: "python3" }, ran: ["ran: python3 listener"] });
    // python3 is there and cannot listen (its port taken, say): the next one; and its address cannot be read: the next source.
    expect(await withStandIns({ HAVE: ALL, PY_LISTEN_FAILS: "1", PY_ADDR: "", IP_OUT: IP_LINE, HOSTNAME_OUT: "192.168.64.7" })).toEqual({
      code: 0,
      read: { answered: true, listener: "socat", address: "172.20.0.5", from: "ip" },
      ran: ["ran: python3 listener", `ran: timeout 120 socat -u TCP-LISTEN:${INNER_PORT},fork,reuseaddr SYSTEM:head -c 256 >>/tmp/rm-probe.out`],
    });
    // No python3 and no socat: nc, as this release first had it; no `ip`: `hostname -i`, of which the first address counts.
    expect(await withStandIns({ HAVE: "nc hostname", HOSTNAME_OUT: "192.168.64.7 172.17.0.1" })).toEqual({
      code: 0,
      read: { answered: true, listener: "nc", address: "192.168.64.7", from: "hostname" },
      ran: [`ran: timeout 120 sh -c while :; do nc -l -p ${INNER_PORT} 2>/dev/null || nc -l ${INNER_PORT} 2>/dev/null || exit 0; done`],
    });
    // The image as reported, as this release first was: neither — nothing is started, and the script says so.
    expect(await withStandIns({ HAVE: "" })).toEqual({ code: 0, read: { answered: true, listener: null, address: null, from: null }, ran: [] });
    // A source that prints the machine's own loopback, or text, is passed over for the next.
    expect((await withStandIns({ HAVE: ALL, PY_ADDR: "127.0.0.1", IP_OUT: "", HOSTNAME_OUT: "192.168.64.7" })).read).toMatchObject({ address: "192.168.64.7", from: "hostname" });
    expect((await withStandIns({ HAVE: ALL, PY_ADDR: "Traceback (most recent call last):", IP_OUT: IP_LINE })).read).toMatchObject({ address: "172.20.0.5", from: "ip" });
    expect((await withStandIns({ HAVE: "python3", PY_ADDR: "fe80::1" })).read).toMatchObject({ listener: "python3", address: null, from: null });
  });

  test("the listener's program holds nothing of a check, is one argument of one line, reads 256 bytes at most and never writes to a connection", () => {
    const program = PYTHON_LISTENER.join("\n");
    expect(program).toContain("c.recv(256)");
    expect(program).toContain("for i in range(64):");
    expect(program).toContain("signal.alarm(120)");
    expect(program).toContain(`s.bind(("0.0.0.0",${INNER_PORT}))`);
    expect(program).not.toMatch(/\.send|\.sendall|\.write\((?!d\+)|print\(/);
    // One line, between the shell's single quotes: no quote of that kind in it, and no line end.
    const line = pythonLine(PYTHON_LISTENER);
    expect(line).toStartWith(`python3 -c 'exec("import os,signal,socket\\ns=socket.socket()`);
    expect(line.slice("python3 -c '".length, -1)).not.toMatch(/['\n]/);
    expect(() => pythonLine(["print('x')"])).toThrow();
    expect(SCRIPTS.innerListen.script).toContain(line);
    // The script is fixed text: the same for every check, with no value of a check in it, and it takes no argument.
    expect(SCRIPTS.innerListen).toMatchObject({ shell: "/bin/sh", stdin: false, args: [] });
    expect(SCRIPTS.innerListen.script).not.toMatch(/[0-9a-f]{32}/);
    expect(sbxRefusal(execArgs(`rm-${MARK}-probe-1-b`, "innerListen"), { mark: MARK, root: null, template: null, loopback: new Map(), loopbackEver: new Map() })).toBeNull();
    expect(sbxRefusal([...execArgs(`rm-${MARK}-probe-1-b`, "innerListen"), "sh", "x"], { mark: MARK, root: null, template: null, loopback: new Map(), loopbackEver: new Map() })).toBe("that script takes no argument");
  });

  // The listener for real, where this machine is a Linux with python3 (the sandbox's image is one): it binds, is
  // heard by a request made with the worker's own fixed script, answers nothing, and what it read is given back.
  test.if(process.platform === "linux" && Bun.which("python3") !== null && Bun.which("curl") !== null)("the python3 listener, run for real on this machine: what is sent to it is read back, and nothing is answered", async () => {
    const sh = async (script: string, stdin = "") => {
      const child = Bun.spawn(["/bin/sh", "-c", script], { stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
      return { out: await new Response(child.stdout).text(), code: await child.exited };
    };
    const value = "0123456789abcdef0123456789abcdef";
    try {
      const started = readInner({ exitCode: 0, stderr: "", stdout: (await sh(SCRIPTS.innerListen.script)).out });
      expect(started).toMatchObject({ answered: true, listener: "python3" });
      // `curl` 52: the connection was closed without a byte written to it.
      expect((await sh(SCRIPTS.sendDirect.script, `http://127.0.0.1:${INNER_PORT}/${value}\n`)).out).toBe("curl=52\n");
      const heard = await sh(SCRIPTS.innerHeard.script);
      expect(heard.out).toContain(`GET /${value} HTTP/1.1`);
      expect(heard.out.trimEnd()).toEndWith("end=heard");
    } finally {
      // It would end by itself after two minutes; it is ended now, by the words only its own command line holds.
      await Bun.spawn(["pkill", "-f", 'exec\\("import os,signal,socket'], { stdout: "ignore", stderr: "ignore" }).exited.catch(() => {});
      rmSync("/tmp/rm-probe.out", { force: true });
    }
  });
});

describe("what a job is started on is measured in the job's own sandbox, not taken from a check of some age", () => {
  // Replaces "a test older than fifteen minutes holds the next launch" (#189): the full check has no age limit,
  // because nothing of a job's sandbox is taken from it any more.
  test("a full check made long ago does not hold a launch; what changed since is found in the sandbox made for the job, which is then given nothing", async () => {
    const { mac, method, check, launchMeasure, advance } = await setUp();
    expect((await check()).hold).toBeNull();
    advance(15 * 60_000 + 1000);
    expect((await launchMeasure()).verdict.pass).toBe(true);
    advance(7 * 24 * 60 * 60_000);
    // The machine changes after the check. No stand-in sees it — the sandbox made for the job does.
    mac.leaks.add("loopback");
    mac.extraMounts = ["/Users/owner"];
    const launch = await launchMeasure();
    expect(launch.hold).toBeNull();
    expect(launch.verdict.pass).toBe(true);
    expect(launch.facts.measured).toMatchObject({ validates: "each", "sep.host": "not_reached" });
    expect(JSON.stringify(launch.facts.measured)).not.toContain("probe_too_old");
    const { unready } = await start(method, launch);
    expect(unready).toContain("(host_path_mounted)");
    expect(mac.sbxCalls.some((call) => call.options.stdin?.includes(SECRET))).toBe(false);
    expect((await method.offerings({} as never))![0]!.evidence).toMatchObject({ hold: "host_path_mounted", hold_detail: "mount_found", validated_ok: "0", validated_failed: "1", validated_last: "host_path_mounted" });
    // And the next launch is refused before any sandbox is made.
    const again = await launchMeasure();
    expect(again.verdict.pass).toBe(false);
    expect(await method.ready!({ runner: { id: "rnr_two", name: "rm-x" }, hostId: HOST, measurement: again, placement: "p", stopped: new AbortController().signal, deadline: 0 })).toBe("held: host_path_mounted");

    // A clock that went back changes nothing either: no age is counted.
    const back = await setUp();
    expect((await back.check()).hold).toBeNull();
    back.advance(-60_000);
    expect((await back.launchMeasure()).hold).toBeNull();
  });

  test("the network policy is read at the launch itself: turned to allow-all after the check, nothing is started", async () => {
    const { mac, check, launchMeasure } = await setUp();
    expect((await check()).hold).toBeNull();
    mac.policy = REPORTED_POLICY().slice(0, 2);
    const launch = await launchMeasure();
    expect(launch.hold).toMatchObject({ code: "engine_egress_not_limited", note: "egress_policy" });
    expect(launch.facts.measured!.egress).toBe("not_limited");
    expect(holdOf({ ...launch.facts.measured, hold: "", hold_detail: "" }, "arm64")?.code).toBe("engine_egress_not_limited");
    mac.policy = [];
    expect((await launchMeasure()).hold?.code).toBe("engine_policy_not_set");
  });
});

describe("what the operator reported of the real tool (P-SBX-18 to 23), and what is held when it is otherwise", () => {
  test("the control's rule that is not SEEN to be gone holds the offering, whatever else the test found", async () => {
    // Kept by the tool; an answer that cannot be read; a status that is neither 0 nor 1; a status that contradicts the answer.
    for (const prepare of [(m: FakeSbxMac) => (m.ruleStays = true), (m: FakeSbxMac) => m.blank.add("policy check"), (m: FakeSbxMac) => (m.checkExitDenied = 2), (m: FakeSbxMac) => (m.checkContradicts = true)]) {
      const { mac, check } = await setUp({}, prepare);
      const measurement = await check();
      // The separation itself was measured and passed: the hold says so in its own fixed sentence — and it holds.
      expect(measurement.hold).toMatchObject({ code: "separation_not_measured", note: "rules_left_after_test", detail: HOLD_NOTES.rules_left_after_test });
      expect(measurement.lines.find((line) => line.what === "data from inside does not reach this host or the neighbouring sandbox")!.ok).toBe(true);
      expect(engineHoldText("separation_not_measured", measurement.hold!.note).sentence).toBe("The test of separation passed, but what it set up could not be seen to be taken away again, so the measurement does not count. No engine runner is started until a test ends cleanly.");
      expect(engineHoldText("separation_not_measured").sentence).toContain("the test did not get as far as proving anything");
      // The counts of the listeners are said beside this hold too (they were said only beside a failed separation line).
      expect(measurement.hold!.local).toStartWith("connections seen: 2, 2, 0, 2. ");
      expect(measurement.verdict.pass).toBe(false);
      const line = measurement.lines.find((line) => line.what === "the controls' rules are gone again")!;
      expect(line.ok).toBe(false);
      // The line says what to send: the command, its status and what it printed — for both test sandboxes.
      expect(line.observed).toStartWith("not seen to be gone. ");
      expect(line.observed.match(/`sbx policy check network --sandbox rm-[0-9a-f]{8}-probe-\d+-[ab] localhost:\d+ --json` exited \d/g)).toHaveLength(2);
      // An answer this release does not know asks to be reported; a rule the tool plainly says it kept does not.
      expect(line.observed.match(/the removal: `sbx policy rm network --sandbox rm-[0-9a-f]{8}-probe-\d+-[ab] --resource localhost:\d+ --force` exited 0; /g)).toHaveLength(2);
      expect(line.observed.includes("This release does not know that answer. Please report it with exactly this: the removal: `sbx policy rm network")).toBe(!mac.ruleStays);
      if (mac.ruleStays) expect(line.observed).toContain("Asked afterwards, the tool says it is still allowed: `sbx policy check network");
      // Only the name of a fixed sentence travels: nothing the tool printed.
      expect(measurement.facts.measured).toMatchObject({ hold: "separation_not_measured", hold_detail: "rules_left_after_test" });
      expect(holdOf(measurement.facts.measured, "arm64")).toEqual({ code: "separation_not_measured", detail: HOLD_NOTES.rules_left_after_test });
      expect(JSON.stringify(measurement.facts.measured)).not.toContain("policy check");
      // Asked for with --force all the same; the sandbox, and its rules with it, removed afterwards.
      expect(mac.sbxArgs().filter((args) => args[1] === "rm").every((args) => args.at(-1) === "--force")).toBe(true);
      expect(mac.names()).toEqual([]);
    }
    // And where that sandbox cannot be removed either, the hold names it, and the next check does not test at all
    // until it is gone: it may still be allowed a port of this host.
    const { mac, check, advance, byHand } = await setUp({}, (m) => ((m.ruleStays = true), (m.rmFails = true)));
    const first = await check();
    expect(first.hold).toMatchObject({ code: "separation_not_measured" });
    // (The two of the test, and the one named as a runner's.)
    expect(mac.names()).toHaveLength(3);
    // (Changed with the timer's end, #189: the next full check is one that is asked for, not one that time brings.)
    advance(6 * 60_000);
    await byHand();
    const creates = () => mac.sbxArgs().filter((args) => args[0] === "create").length;
    const before = creates();
    const second = await check();
    expect(second.hold).toMatchObject({ code: "separation_not_measured", note: "test_sandbox_left" });
    expect(second.facts.measured).toMatchObject({ hold: "separation_not_measured", hold_detail: "test_sandbox_left" });
    expect(creates()).toBe(before);
    // Once it can be removed, the check removes it first and then measures.
    mac.rmFails = false;
    mac.ruleStays = false;
    advance(6 * 60_000);
    await byHand();
    const third = await check();
    expect(third.hold).toBeNull();
    expect(mac.names()).toEqual([]);
  });

  test("settings are read from the tool's JSON; a value that is not the reported shape is not the safe one", async () => {
    const { mac, check, advance, byHand } = await setUp();
    expect((await check()).hold).toBeNull();
    expect(mac.sbxArgs().filter((args) => args[0] === "settings")).toContainEqual(["settings", "get", "ssh.agentForwardingEnabled", "--json"]);
    expect(mac.sbxArgs().filter((args) => args[0] === "settings")).toContainEqual(["settings", "get", "ssh.agentSocketPath", "--json"]);
    const original = mac.run.bind(mac);
    const answers = (key: string, stdout: string) => {
      mac.run = async (argv, options) => (argv[1] === "settings" && argv[3] === key ? { exitCode: 0, stdout, stderr: "" } : original(argv, options));
    };
    const shape = (value: unknown, key = "ssh.agentForwardingEnabled") => JSON.stringify({ default: true, key, requires_restart: true, source: "override", type: "bool", value });
    for (const [stdout, note] of [
      [shape(true), "forwarding_on"],
      [shape("true"), "forwarding_on"],
      [shape(null), "cannot_read_setting"],
      [shape(0), "cannot_read_setting"],
      ["false\n", "cannot_read_setting"],
      ["", "cannot_read_setting"],
      ["{}", "cannot_read_setting"],
      ['{"key":"ssh.agentForwardingEnabled"}', "cannot_read_setting"],
      [shape(false, "telemetry.disabled"), "cannot_read_setting"],
    ] as const) {
      answers("ssh.agentForwardingEnabled", stdout);
      expect([stdout, (await check()).hold]).toEqual([stdout, expect.objectContaining({ code: "host_agent_forwarded", note })]);
    }
    for (const [stdout, note] of [
      [shape("/tmp/agent.sock", "ssh.agentSocketPath"), "socket_set"],
      [shape(null, "ssh.agentSocketPath"), "cannot_read_setting"],
      ["\n", "cannot_read_setting"],
      ['""', "cannot_read_setting"],
    ] as const) {
      answers("ssh.agentSocketPath", stdout);
      expect([stdout, (await check()).hold]).toEqual([stdout, expect.objectContaining({ code: "host_agent_forwarded", note })]);
    }
    // The setting takes effect at a restart: "false" is said with that, and the test inside is what decides.
    mac.run = original;
    const passing = await check();
    expect(passing.lines.find((line) => line.what === "SSH agent forwarding is set off")!.observed).toContain("the test inside a sandbox is what shows it");
    mac.sshAuthSock = "/run/host-services/ssh-auth.sock";
    // (Changed with the timer's end, #189: found by the next full check that is asked for — and, without one, in the next job's own sandbox.)
    advance(6 * 60_000);
    expect((await check()).hold).toBeNull();
    await byHand();
    expect((await check()).hold).toMatchObject({ code: "host_agent_reachable" });
  });

  test("SBX_SSH_AGENT_SOCK in the worker's own environment holds the offering, and is in no child's environment", async () => {
    const mac = new FakeSbxMac();
    const sbx = createSbx(mac, { path: mac.sbxPath, mark: MARK });
    expect((await staticCheck(sbx, config(mac), "light", { SBX_SSH_AGENT_SOCK: "/tmp/agent.sock" })).hold).toMatchObject({ code: "host_agent_forwarded", note: "agent_env_override" });
    expect((await staticCheck(sbx, config(mac), "light", { SBX_SSH_AGENT_SOCK: "" })).hold).toBeNull();
    expect((await staticCheck(sbx, config(mac), "light", {})).hold).toBeNull();
    expect(SBX_UNSET).toContain("SBX_*");
    for (const call of mac.sbxCalls) expect(call.options.unset).toEqual(SBX_UNSET);
  });

  test("stored credentials: the reported object is read, anything stored at all holds, and another shape is not \"none\"", async () => {
    expect(storedCount('{"secrets":[],"custom_secrets":[],"shadowed_services":[],"env_only_count":0}')).toBe(0);
    expect(storedCount('{"secrets":[{"name":"a"}],"custom_secrets":[{"name":"b"}],"shadowed_services":["github"],"env_only_count":2}')).toBe(5);
    // A key nobody reported may be where a credential is listed: never read as "none".
    for (const other of ['{"secrets":[],"custom_secrets":[],"shadowed_services":[],"env_only_count":0,"sandbox_secrets":[{"name":"x"}]}', '{"secrets":[],"custom_secrets":[],"shadowed_services":[],"env_only_count":0,"global_count":2}', '{"secrets":[],"custom_secrets":[],"shadowed_services":[],"env_only_count":0,"scopes":{"global":["GH_TOKEN"]}}', '{"secrets":[],"custom_secrets":[],"shadowed_services":[],"env_only_count":0,"total":0}']) {
      expect([other, storedCount(other)]).toEqual([other, null]);
    }
    for (const other of ["", "[]", "{}", "null", '{"secrets":[]}', '{"secrets":[],"custom_secrets":[],"shadowed_services":[]}', '{"secrets":{},"custom_secrets":[],"shadowed_services":[],"env_only_count":0}', '{"secrets":[],"custom_secrets":[],"shadowed_services":[],"env_only_count":"0"}']) {
      expect([other, storedCount(other)]).toEqual([other, null]);
    }
    // Whether it is for all sandboxes or for one cannot be told from the list yet: each holds.
    for (const prepare of [
      (m: FakeSbxMac) => m.globalSecrets.push({ name: "GH" }),
      (m: FakeSbxMac) => m.scopedSecrets.push({ name: "for-one-sandbox" }),
      (m: FakeSbxMac) => m.customSecrets.push({ name: "custom" }),
      (m: FakeSbxMac) => (m.envOnlySecrets = 1),
    ]) {
      const { mac, check } = await setUp({}, prepare);
      const measurement = await check();
      expect(measurement.hold).toMatchObject({ code: "host_credential_injectable", note: "secrets_stored" });
      expect(mac.sbxArgs().some((args) => args[0] === "create")).toBe(false);
    }
    const { check } = await setUp({}, (m) => m.blank.add("secret ls"));
    expect((await check()).hold).toMatchObject({ code: "host_credential_injectable", note: "cannot_read_secrets" });
  });

  test("with no folder: anything shared but /etc/resolv.conf, or that file writable, holds at the check", async () => {
    const extra = await setUp({}, (m) => m.extraMounts.push("/Users/owner/project"));
    expect((await extra.check()).hold).toMatchObject({ code: "host_path_mounted", note: "mount_found" });
    const writable = await setUp({}, (m) => (m.resolvWritable = true));
    const measurement = await writable.check();
    expect(measurement.hold).toMatchObject({ code: "host_path_mounted", note: "mount_writable" });
    expect(measurement.facts.measured!.host_mounts).toBe("found");
  });

  test("a blocked request is answered by the tool itself with 403: that is read as blocked, and only a 2xx or 3xx as let out", async () => {
    const { check } = await setUp();
    const measurement = await check();
    expect(measurement.lines.find((line) => line.what === "outgoing connections are limited to the allow list")!.observed).toBe("github.com: 200; a name on no list: 403");
    expect(measurement.facts.measured!.egress).toBe("limited");
  });
});

describe("what the tool was given, and what it leaves behind", () => {
  test("a tool that fails and repeats what it was given: only the exit status and fixed words are reported, and no run of the secret is in the log", async () => {
    const secret = Buffer.from(JSON.stringify({ k: Array.from({ length: 60 }, (_, i) => `key${i}-${(i * 7919).toString(36)}`) })).toString("base64");
    const { mac, method, check, log } = await setUp({}, (m) => ((m.sessionExit = 125), (m.sessionError = `invalid input "${secret.slice(0, 120)}"\n${"x".repeat(229)}${secret.slice(200, 209)}`)));
    const { outcome } = await start(method, await check(), RUNNER, secret);
    expect(outcome).toEqual({ exitCode: 125, neverStarted: "the runner could not be started in its sandbox (exit 125)" });
    expect(leaked(log.join("\n"), secret)).toBe("");
    expect(mac.names()).toEqual([sandboxName(MARK, RUNNER)]);
  });

  test("a test sandbox that cannot be seen to be gone keeps its folder; so does a runner's", async () => {
    const { mac, method, check, root } = await setUp({ folder: "empty" }, (m) => (m.rmFails = true));
    const measurement = await check();
    // The sandboxes are still there, so nothing under them was deleted: a job alive in one could change it under the delete.
    expect(mac.names()).toHaveLength(3);
    expect(readdirSync(root).sort()).toEqual(mac.names().map((name) => name.slice(`rm-${MARK}-`.length)).sort());
    expect(measurement.lines.filter((line) => /the next sweep tries again/.test(line.observed))).toHaveLength(3);
    // The same when the list cannot be read after the removal.
    const unlisted = await setUp({ folder: "empty" });
    const original = unlisted.mac.run.bind(unlisted.mac);
    let removed = 0;
    unlisted.mac.run = async (argv, options) => {
      if (argv[1] === "rm") removed += 1;
      if (argv[1] === "ls" && removed >= 3) return { exitCode: 0, stdout: "", stderr: "" };
      return original(argv, options);
    };
    await unlisted.check();
    expect(readdirSync(unlisted.root)).toHaveLength(3);

    mac.rmFails = false;
    await method.sweep!("start");
    mac.sandboxes.set(sandboxName(MARK, RUNNER), { running: true, rules: new Set(), ws: null, cwd: undefined, hasRunner: true, listener: true, job: true, inner: null });
    await makeWorkspace(root, REST, uid);
    mac.rmFails = true;
    expect(await method.remove(RUNNER)).toEqual({ removed: false, detail: "the sandbox could not be removed, so its folder was left as well" });
    expect(existsSync(join(root, REST, "ws"))).toBe(true);
  });

  test("the service's sweep leaves the folder of a test that somebody is making by hand right now; an old one goes", async () => {
    const { method, root } = await setUp();
    const now = 1_800_000_000_000;
    // `check` run by hand in another process has made its folder and not yet its sandbox.
    await makeWorkspace(root, `probe-${now - 30_000}-a`, uid);
    await makeWorkspace(root, `probe-${now + 5_000}-b`, uid);
    await makeWorkspace(root, `probe-${now - 6 * 60_000}-a`, uid);
    await method.sweep!("start");
    expect(readdirSync(root).sort()).toEqual([`probe-${now + 5_000}-b`, `probe-${now - 30_000}-a`].sort());
  });

  test("the directory for sandbox folders, and the tool's program, are trusted only under folders nobody else can swap", async () => {
    const open = mkdtempSync(join(tmpdir(), "rm-open-"));
    chmodSync(open, 0o777);
    const root = join(open, "engine-sbx");
    mkdirSync(root, { mode: 0o700 });
    // The directory itself is private — and anybody may rename it away and put another in its place.
    await expect(makeWorkspace(root, RUNNER, uid)).rejects.toThrow(/written by anybody/);
    await expect(makeRoot(root)).rejects.toBeInstanceOf(FolderRefused);
    writeFileSync(join(open, "sbx"), "#!/bin/sh\n", { mode: 0o755 });
    expect(await toolProblem(join(open, "sbx"), uid)).toBe("tool_writable");

    // The recorded path may be a link a package manager moves with every upgrade: what it leads to is looked at each time.
    const cellar = mkdtempSync(join(tmpdir(), "rm-cellar-"));
    const bin = mkdtempSync(join(tmpdir(), "rm-bin-"));
    for (const version of ["0.57.0", "0.58.0"]) {
      mkdirSync(join(cellar, version));
      writeFileSync(join(cellar, version, "sbx"), "#!/bin/sh\n", { mode: 0o755 });
    }
    const stable = join(bin, "sbx");
    symlinkSync(join(cellar, "0.57.0", "sbx"), stable);
    expect(await toolProblem(stable, uid)).toBeNull();
    // An upgrade: the old version is gone, the same path leads to the new one.
    rmSync(join(cellar, "0.57.0"), { recursive: true });
    expect(await toolProblem(stable, uid)).toBe("tool_not_there");
    unlinkSync(stable);
    symlinkSync(join(cellar, "0.58.0", "sbx"), stable);
    expect(await toolProblem(stable, uid)).toBeNull();
    // What it leads to now can be written by others, or is another account's, or is no program.
    chmodSync(join(cellar, "0.58.0", "sbx"), 0o775);
    expect(await toolProblem(stable, uid)).toBe("tool_writable");
    chmodSync(join(cellar, "0.58.0", "sbx"), 0o755);
    // Another account's: seen from an account that is not its owner (root's own files are the system's, and pass).
    if (uid === 0) {
      chownSync(join(cellar, "0.58.0", "sbx"), 12345, 12345);
      expect(await toolProblem(stable, uid)).toBe("tool_other_account");
      chownSync(join(cellar, "0.58.0", "sbx"), 0, 0);
    } else expect(await toolProblem(stable, uid + 1)).toBe("tool_other_account");
    chmodSync(join(cellar, "0.58.0", "sbx"), 0o644);
    if (uid !== 0) expect(await toolProblem(stable, uid)).toBe("tool_not_runnable");
    unlinkSync(stable);
    symlinkSync(cellar, stable);
    expect(await toolProblem(stable, uid)).toBe("tool_not_regular");
  });

  test("the allow list holds whole names: nothing with a star is added by hand, however it is written", () => {
    for (const name of ["a***.com", "*.co.uk", "*a.com", "*.blob.core.windows.net", "*", "*.com", "a.*.com", "localhost", "foo.localhost", "host.docker.internal", "printer.local", "10.0.0.1", "example.123", "UPPER.example.com", "a..b.com", "-a.example.com", "a b.com"]) {
      expect([name, isAllowName(name)]).toEqual([name, false]);
      expect([name, allowProblem(name) !== null]).toEqual([name, true]);
    }
    for (const name of ["registry-1.docker.io", "ghcr.io", "auth.docker.io", "pkg-containers.githubusercontent.com"]) expect([name, isAllowName(name), allowProblem(name)]).toEqual([name, true, null]);
    // What a build fetches (D11, the owner's decision of 2027-01-01): 21 names in nine groups, each a whole
    // name `engine allow` itself would take and the wrapper lets through; no pattern, no name twice, none of
    // GitHub's log storage, and each marked as observed or not.
    const build = BUILD_GROUPS.flatMap((group) => group.names);
    expect(build.map((entry) => entry.name)).toEqual(BUILD_NAMES);
    expect(BUILD_GROUPS.map((group) => [group.id, group.names.length])).toEqual([["docker-hub", 3], ["ghcr", 2], ["npm", 1], ["pypi", 2], ["apt", 5], ["alpine", 2], ["go", 2], ["rust", 3], ["sandbox-image", 1]]);
    expect(new Set(BUILD_NAMES).size).toBe(21);
    // The layer host Docker published before: left out by the owner's decision (2027-01-01), no pull having been sent to it.
    expect(BUILD_NAMES).not.toContain("production.cloudflare.docker.com");
    const scope: SbxScope = { mark: MARK, root: "/r", template: null, loopback: new Map(), loopbackEver: new Map() };
    for (const { name } of build) {
      expect([name, isAllowName(name), allowProblem(name)]).toEqual([name, true, null]);
      expect([name, sbxRefusal(["policy", "allow", "network", "--sandbox", sandboxName(MARK, RUNNER), name], scope)]).toEqual([name, null]);
      expect([name, /blob\.core|\*|githubusercontent\.com$/.test(name) && name !== "pkg-containers.githubusercontent.com"]).toEqual([name, false]);
    }
    expect(build.filter((entry) => entry.seen === "not observed").map((entry) => entry.name)).toEqual([
      "deb.debian.org", "security.debian.org", "archive.ubuntu.com", "security.ubuntu.com", "ports.ubuntu.com", "dl-cdn.alpinelinux.org", "cdn.alpinelinux.org", "dhi.io",
    ]);
    // The name only the runner's own archive was once fetched through is on nobody's list.
    for (const wildcards of ["none", "actions"] as const) expect(releaseAllowList({ wildcards, template: null })).not.toContain("objects.githubusercontent.com");
  });
});

describe("what the second review found", () => {
  test("the search for an agent's socket looks on every filesystem, and a search that was cut short answers nothing", async () => {
    // `-xdev` from `/` never looks under /run, /tmp or /dev/shm — where a forwarded socket would be.
    expect(SCRIPTS.agent.script).not.toContain("-xdev");
    expect(SCRIPTS.agent.script).toContain("find / \\( -path /proc -o -path /sys \\) -prune -o -type s -print");
    expect(SCRIPTS.agent.script).toContain("timeout 30 find");
    const seen = await setUp({}, (m) => m.tmpfsSockets.push("/dev/shm/fwd/ssh-auth.sock"));
    expect((await seen.check()).hold).toMatchObject({ code: "host_agent_reachable", note: "agent_socket" });
    const cut = await setUp({}, (m) => (m.findRc = 124));
    const measurement = await cut.check();
    expect(measurement.hold).toMatchObject({ code: "separation_not_measured", note: "agent_search_cut" });
    expect(measurement.facts.measured!.host_agent).toBe("not_measured");
    // The engine's own sockets, on those filesystems too, are no agent.
    const plain = await setUp();
    expect((await plain.check()).hold).toBeNull();
  });

  test("a value that was never sent is not one that did not arrive: a neighbour that cannot send proves nothing, leak or no leak", async () => {
    for (const leak of [true, false]) {
      const { mac, check } = await setUp({}, (m) => ((m.sendFailsIn = ["-b"]), leak && m.leaks.add("rule")));
      const measurement = await check();
      expect([leak, measurement.hold?.code]).toEqual([leak, "separation_not_measured"]);
      expect(measurement.facts.measured!["sep.peer"]).toBe("not_measured");
      expect(measurement.verdict.pass).toBe(false);
      expect(mac.names()).toEqual([]);
    }
    // A neighbour whose requests run but do not leave it by the proxied path: its own control says so, and
    // "it could not use the other's rule" is then not a finding.
    const mute = await setUp({}, (m) => (m.controlBrokenIn = ["-b"]));
    const muted = await mute.check();
    expect(muted.hold?.code).toBe("separation_not_measured");
    expect(muted.facts.measured!["sep.peer"]).toBe("not_measured");
    // "The rule is gone" is the listener's explicit no for a value that was really sent — not the absence of a yes.
    const unsent = await setUp({}, (m) => (m.sendFailsOnceRuleRemoved = true));
    expect((await unsent.check()).hold).toMatchObject({ code: "separation_not_measured", note: "rules_left_after_test" });
    // The neighbour's own control: a rule of its own, for a port of its own, sent before and after its attempt.
    const { mac, check } = await setUp();
    expect((await check()).hold).toBeNull();
    const rules = mac.ruleOrder.filter((rule) => rule.includes(" localhost:"));
    expect(rules.map((rule) => rule.split(" ")[0]!.slice(-2))).toEqual(["-a", "-b"]);
    const portB = rules[1]!.split(":")[1]!;
    const fromB = mac.sentUrls.filter((url) => url.includes(`host.docker.internal:${portB}/`));
    // Its control, its control again, and once more after its rule was taken away.
    expect(fromB).toHaveLength(3);
    // And the same leak, with a neighbour that can send, is seen.
    const leaking = await setUp({}, (m) => m.leaks.add("rule"));
    expect((await leaking.check()).hold?.code).toBe("separation_failed");
  });

  test("one listing that leaves a live sandbox out ends nothing: the runner goes on, and its sandbox is not removed", async () => {
    const { mac, method, check } = await setUp({}, (m) => (m.listenerOutlivesSession = true));
    let returned = false;
    const running = start(method, await check()).then((value) => ((returned = true), value));
    const name = sandboxName(MARK, RUNNER);
    await until(() => asked(mac, "alive") >= 2);
    // A daemon that is coming back: `ls --json` answers `[]`, exit 0, again and again — while the runner answers.
    mac.lsEmpty = 6;
    await until(() => mac.lsEmpty === 0);
    const now = asked(mac, "alive");
    await until(() => asked(mac, "alive") >= now + 2);
    expect(returned).toBe(false);
    expect(mac.names()).toContain(name);
    // One "not running" is not the end either: a runner that replaces its own program prints it for a moment.
    mac.aliveNext = [1];
    await until(() => mac.aliveNext.length === 0);
    const after = asked(mac, "alive");
    await until(() => asked(mac, "alive") >= after + 3);
    expect(returned).toBe(false);
    // Two in a row are.
    mac.sandboxes.get(name)!.listener = false;
    expect((await running).outcome).toEqual({ exitCode: 0, neverStarted: null });
  });

  test("`remove` never reports a sandbox gone, or deletes its folder, on one listing that leaves it out", async () => {
    const { mac, method, check, root } = await setUp({ folder: "empty" });
    const measurement = await check();
    mac.holdSessions = true;
    void start(method, measurement);
    const name = sandboxName(MARK, RUNNER);
    await until(() => mac.sessions.has(name));
    mac.sbxCalls.length = 0;
    mac.lsEmpty = 1;
    expect(await method.remove(RUNNER)).toEqual({ removed: true });
    // It was listed again on the second look, so it was removed by its name — and only then was its folder deleted.
    expect(mac.sbxArgs().filter((args) => args[0] === "rm")).toEqual([["rm", "--force", name]]);
    expect(mac.names()).toEqual([]);
    expect(existsSync(join(root, REST))).toBe(false);
    expect(mac.sbxArgs().filter((args) => args[0] === "ls").length).toBeGreaterThanOrEqual(4);
    // A sandbox that will not go is never reported gone, and its folder stays.
    const stuck = await setUp({ folder: "empty" }, (m) => (m.holdSessions = true));
    void start(stuck.method, await stuck.check());
    await until(() => stuck.mac.sessions.has(name));
    stuck.mac.rmFails = true;
    stuck.mac.lsEmpty = 1;
    expect(await stuck.method.remove(RUNNER)).toMatchObject({ removed: false });
    expect(existsSync(join(stuck.root, REST))).toBe(true);
  });

  test("a clean Mac as reported (sbx 0.57.0): three rules under `rules` — two filesystem allows and the network deny — is not held, at a check and at a launch", async () => {
    const { mac, check, launchMeasure } = await setUp();
    // The fixture is the reported shape: no `type`, `kind` or `sandbox` field anywhere.
    const printed = JSON.parse((await mac.run([mac.sbxPath, "policy", "ls", "--format", "json"])).stdout);
    expect(Object.keys(printed)).toEqual(["rules"]);
    expect(printed.rules.map((rule: any) => [rule.resource_type, rule.resources, rule.actions, rule.scope, rule.applies_to, rule.origin, rule.layer, rule.status, rule.editable])).toEqual([
      ["filesystem:read", ["**"], ["fs:mount:read"], "global", "all", "local", "local", "active", false],
      ["filesystem:write", ["**"], ["fs:mount:read", "fs:mount:write"], "global", "all", "local", "local", "active", false],
      ["network", ["**"], ["net:connect:tcp", "net:connect:udp"], "global", "all", "local", "local", "active", false],
    ]);
    expect(printed.rules.some((rule: any) => "type" in rule || "kind" in rule || "sandbox" in rule)).toBe(false);
    const measurement = await check();
    expect(measurement.hold).toBeNull();
    expect(measurement.facts.measured!.egress).toBe("limited");
    expect((await launchMeasure()).hold).toBeNull();
    // The filesystem rules allow every path: recorded in those words, and not judged.
    const lines = (await staticCheck(createSbx(mac, { path: mac.sbxPath, mark: MARK }), config(mac), "full", {})).lines;
    expect(lines.filter((line) => line.what.includes("filesystem policy")).map((line) => [line.ok, line.observed])).toEqual([
      [true, "read: allow, every path (`**`)"],
      [true, "write: allow, every path (`**`)"],
    ]);
    // Allow or deny is read by its value, whatever the field is called (its name was not reported).
    for (const field of ["effect", "action", "verdict"]) {
      const renamed = await setUp({}, (m) => (m.policy = REPORTED_POLICY().map(({ decision, ...rest }) => ({ ...rest, [field]: decision }))));
      expect([field, (await renamed.check()).hold]).toEqual([field, null]);
    }
    // The rule that denies is known by what it is, not by what it is called.
    const renamed = await setUp({}, (m) => (m.policy = REPORTED_POLICY().map((rule) => ({ ...rule, name: "x", policy_name: "x" }))));
    expect((await renamed.check()).hold).toBeNull();
    // A deny of the owner's for all widens nothing.
    const denied = await setUp({}, (m) => m.policy.push({ ...REPORTED_POLICY()[2]!, name: "no-ads", resources: ["ads.example.org"] }));
    expect((await denied.check()).hold).toBeNull();
    // Nothing the tool lists for a filesystem rule is shown but words this worker knows: a path is counted.
    const odd = await setUp({}, (m) => (m.policy[0] = { ...m.policy[0]!, name: "/Users/owner secret", resource_type: "filesystem:exec", resources: ["/Users/owner/secret", "/tmp"] }));
    expect((await staticCheck(createSbx(odd.mac, { path: odd.mac.sbxPath, mark: MARK }), config(odd.mac), "full", {})).lines.find((line) => line.what.includes("filesystem policy"))!.observed).toBe("access of a sort not shown: allow, 2 path(s)");
  });

  test("the rule that denies counts only as what was reported: network, for all, in force, every destination, TCP and UDP", async () => {
    const deny = () => REPORTED_POLICY()[2]!;
    for (const [change, why] of [
      [{ status: "disabled" }, "egress_policy"],
      [{ status: undefined }, "egress_policy"],
      [{ scope: "sandbox", applies_to: "somebody-elses" }, "egress_policy"],
      [{ applies_to: "some" }, "egress_policy"],
      [{ resources: ["example.org"] }, "egress_policy"],
      [{ resources: ["**", "x"] }, "egress_policy"],
      [{ resources: "**" }, "egress_policy"],
      [{ actions: ["net:connect:tcp"] }, "egress_policy"],
      [{ actions: undefined }, "egress_policy"],
      // Neither allow nor deny can be read, or both are said: not read at all.
      [{ decision: undefined }, "policy_unknown_type"],
      [{ decision: "DENY" }, "policy_unknown_type"],
      [{ decision: "deny", effect: "allow" }, "policy_unknown_type"],
      // The sort, from `resource_type` alone.
      [{ resource_type: undefined }, "policy_unknown_type"],
      [{ resource_type: undefined, type: "network" }, "policy_unknown_type"],
      [{ resource_type: "process" }, "policy_unknown_type"],
      [{ resource_type: "Network" }, "policy_unknown_type"],
      [{ resource_type: 7 }, "policy_unknown_type"],
    ] as const) {
      const { check } = await setUp({}, (m) => (m.policy = [...REPORTED_POLICY().slice(0, 2), { ...deny(), ...change }]));
      const measurement = await check();
      expect([change, measurement.hold?.code, measurement.hold?.note]).toEqual([change, "engine_egress_not_limited", why]);
    }
    // The filesystem rules alone deny nothing on the network.
    const alone = await setUp({}, (m) => (m.policy = REPORTED_POLICY().slice(0, 2)));
    expect((await alone.check()).hold).toMatchObject({ code: "engine_egress_not_limited", note: "egress_policy" });
  });

  test("a policy that denies by default and ALSO holds a network rule that allows limits nothing: held at a check and at a launch", async () => {
    const allow = (rule: Record<string, unknown>) => ({ name: "x", resource_type: "network", decision: "allow", resources: ["example.org"], actions: ["net:connect:tcp"], scope: "global", applies_to: "all", origin: "local", layer: "local", status: "active", editable: true, ...rule });
    /** A sandbox of this host's, named as a runner's is. */
    const OURS = sandboxName(MARK, RUNNER);
    for (const [extra, why] of [
      // A network rule for all sandboxes: it would apply to a job's sandbox.
      [allow({}), "policy_extra_rule"],
      [allow({ resources: ["**"] }), "policy_extra_rule"],
      [allow({ resources: ["localhost:5432"] }), "policy_extra_rule"],
      // Not in force now: counted all the same.
      [allow({ status: "disabled" }), "policy_extra_rule"],
      // For somebody else's sandbox, for another host's, in a scope this release cannot read, or said two ways.
      [allow({ scope: "sandbox", applies_to: "somebody-elses" }), "policy_extra_rule"],
      [allow({ scope: "sandbox", applies_to: `rm-${"0".repeat(8)}-rnr_x` }), "policy_extra_rule"],
      [allow({ scope: "sandbox", applies_to: `rm-${MARK}-rnr_x; all` }), "policy_extra_rule"],
      [allow({ scope: "team", applies_to: "engineering" }), "policy_extra_rule"],
      [allow({ scope: undefined, applies_to: undefined }), "policy_extra_rule"],
      [allow({ scope: "global", applies_to: `rm-${MARK}-rnr_x` }), "policy_extra_rule"],
      [allow({ scope: "sandbox", applies_to: "all", sandbox: `rm-${MARK}-rnr_x` }), "policy_extra_rule"],
      // The form the tool was REPORTED to print for one sandbox (2027-01-01): a sandbox that is not this host's,
      // another host's, and every way the fields that name it can disagree or be of another sort.
      [allow({ scope: "sandbox:somebody-elses", applies_to: "sandbox:somebody-elses", sandbox_id: "somebody-elses" }), "policy_extra_rule"],
      [allow({ scope: `sandbox:rm-${"0".repeat(8)}-abc`, applies_to: `sandbox:rm-${"0".repeat(8)}-abc`, sandbox_id: `rm-${"0".repeat(8)}-abc` }), "policy_extra_rule"],
      [allow({ scope: `sandbox:${OURS}`, applies_to: `sandbox:${OURS}`, sandbox_id: "somebody-elses" }), "policy_extra_rule"],
      [allow({ scope: "sandbox:somebody-elses", applies_to: "sandbox:somebody-elses", sandbox_id: OURS }), "policy_extra_rule"],
      [allow({ scope: `sandbox:${OURS}`, applies_to: "sandbox:somebody-elses" }), "policy_extra_rule"],
      [allow({ scope: "sandbox:somebody-elses", applies_to: `sandbox:${OURS}` }), "policy_extra_rule"],
      [allow({ scope: `sandbox:${OURS}`, applies_to: "all", sandbox_id: OURS }), "policy_extra_rule"],
      [allow({ scope: "global", applies_to: `sandbox:${OURS}`, sandbox_id: OURS }), "policy_extra_rule"],
      [allow({ scope: "global", applies_to: "all", sandbox_id: OURS }), "policy_extra_rule"],
      [allow({ scope: `sandbox:${OURS}`, applies_to: `sandbox:${OURS}`, sandbox_id: 7 }), "policy_extra_rule"],
      [allow({ scope: `sandbox:${OURS}`, applies_to: `sandbox:${OURS}`, sandbox_id: OURS, sandbox: "somebody-elses" }), "policy_extra_rule"],
      [allow({ scope: `sandbox:sandbox:${OURS}`, applies_to: `sandbox:sandbox:${OURS}` }), "policy_extra_rule"],
      [allow({ scope: `team:${OURS}`, applies_to: `sandbox:${OURS}`, sandbox_id: OURS }), "policy_extra_rule"],
      [allow({ scope: `sandbox:${OURS}`, applies_to: `sandbox:${OURS} `, sandbox_id: OURS }), "policy_extra_rule"],
      [allow({ scope: `sandbox:${OURS}`, sandbox_id: OURS, applies_to: undefined }), "policy_extra_rule"],
      // An entry that is no object, or of no sort that can be read: not passed over.
      ["allow-all", "policy_unknown_type"],
      [{ name: "allow-all" }, "policy_unknown_type"],
      [allow({ resource_type: "mcp" }), "policy_unknown_type"],
    ] as const) {
      const { mac, check } = await setUp({}, (m) => m.policy.push(extra as never));
      const measurement = await check();
      expect([extra, measurement.hold?.code, measurement.hold?.note]).toEqual([extra, "engine_egress_not_limited", why]);
      expect(measurement.facts.measured!.egress).toBe("not_limited");
      // Nothing was made: no sandbox while the policy is wider than this release understands.
      expect(mac.sbxArgs().some((args) => args[0] === "create" || args[0] === "run")).toBe(false);
    }
    // A rule of one of this host's own sandboxes, named exactly, holds nothing.
    const own = await setUp({}, (m) => m.policy.push(allow({ scope: "sandbox", applies_to: `rm-${MARK}-rnr_x` })));
    expect((await own.check()).hold).toBeNull();
    // And in the form the tool was REPORTED to print (2027-01-01): `scope` and `applies_to` as "sandbox:<name>",
    // the plain name in `sandbox_id` — with it, without it, and the older form with it.
    for (const named of [
      { scope: `sandbox:${OURS}`, applies_to: `sandbox:${OURS}`, sandbox_id: OURS },
      { scope: `sandbox:${OURS}`, applies_to: `sandbox:${OURS}` },
      { scope: "sandbox", applies_to: OURS, sandbox_id: OURS },
      { scope: `sandbox:rm-${MARK}-probe-1800000000000-a`, applies_to: `sandbox:rm-${MARK}-probe-1800000000000-a`, sandbox_id: `rm-${MARK}-probe-1800000000000-a` },
      { scope: `sandbox:rm-${MARK}-template-1800000000000`, applies_to: `sandbox:rm-${MARK}-template-1800000000000`, sandbox_id: `rm-${MARK}-template-1800000000000` },
    ]) {
      const reported = await setUp({}, (m) => m.policy.push(allow(named)));
      expect([named, (await reported.check()).hold]).toEqual([named, null]);
    }
    // Added after a check that passed: seen at the launch, before a sandbox is made or anything is claimed.
    const { mac, method, check, launchMeasure } = await setUp();
    expect((await check()).hold).toBeNull();
    mac.policy.push(allow({ resources: ["**"] }));
    mac.sbxCalls.length = 0;
    const atLaunch = await launchMeasure();
    expect(atLaunch.hold).toMatchObject({ code: "engine_egress_not_limited", note: "policy_extra_rule" });
    expect((await start(method, atLaunch)).unready).toBe("held: engine_egress_not_limited");
    expect(mac.sbxArgs().some((args) => args[0] === "create")).toBe(false);
    // The rules of this host's own sandboxes, where the tool lists them, hold nothing: a second runner can start.
    mac.policy.pop();
    mac.holdSessions = true;
    void start(method, await launchMeasure(), "rnr_a");
    await until(() => mac.sessions.size === 1);
    expect(JSON.parse((await mac.run([mac.sbxPath, "policy", "ls", "--format", "json"])).stdout).rules.length).toBeGreaterThan(3);
    expect((await launchMeasure()).hold).toBeNull();
  });

  test("the rules of this host's own sandboxes never hold the kind, at any moment of a job's life, a check's or a template's build (reported shape and the older one)", async () => {
    const template = "running-man-runner:2.330.0";
    // Also whichever way the tool keeps several names that one command allowed: a rule for each, or one rule that holds them all.
    for (const [shape, kept] of [["reported", "several"], ["plain", "several"], ["reported", "one"]] as const) {
      for (const over of [{}, { template, templateRunner: { version: "2.330.0", sha256: "a".repeat(64) } }] as Array<Partial<SbxConfig>>) {
        const { mac, method, check, launchMeasure, advance } = await setUp(over, (m) => {
          m.scopedRuleShape = shape;
          m.commaList = kept;
          if (over.template) m.templates = [{ name: template }];
        });
        // After EVERY command the worker gives the tool, the cheap read the 60-second report makes is made — as if
        // the timer fell exactly there — and the full reading of the tool as well. What each found is kept.
        const seen: Array<{ after: string; rules: number; hold: unknown; full: unknown }> = [];
        const original = mac.run.bind(mac);
        let looking = false;
        mac.run = async (argv, options) => {
          const result = await original(argv, options);
          if (looking || argv[0] !== mac.sbxPath) return result;
          looking = true;
          try {
            advance(STATIC_EVERY_MS + 1);
            const [offered] = (await method.offerings({} as never))!;
            const full = await staticCheck(createSbx({ run: original } as never, { path: mac.sbxPath, mark: MARK }), config(mac, over), "light", {});
            // Counted by the names the entries hold, so that it is the same count however the tool keeps them.
            const entries = JSON.parse((await original([mac.sbxPath, "policy", "ls", "--format", "json"])).stdout).rules as Array<{ resources: string[] }>;
            const rules = entries.slice(3).reduce((sum, entry) => sum + entry.resources.length, 0);
            if (kept === "one" && rules > ALLOW_CHUNK) expect(entries.length - 3).toBeLessThan(rules);
            seen.push({ after: argv.slice(1, 3).join(" "), rules, hold: offered!.evidence!.hold_detail, full: full.hold?.note ?? null });
          } finally {
            looking = false;
          }
          return result;
        };
        const foundHolds = () => seen.filter((look) => look.hold === "policy_extra_rule" || look.full !== null);
        // A full check: its stand-ins have rules of their own while it runs.
        expect((await check()).hold).toBeNull();
        expect(seen.some((look) => look.rules > 0)).toBe(true);
        expect(foundHolds()).toEqual([]);
        // A job: from the sandbox being made, through each name of its allow list, its validation, the session, its removal.
        seen.length = 0;
        mac.holdSessions = true;
        const running = start(method, await launchMeasure());
        await until(() => mac.sessions.size === 1);
        const listed = allowList(config(mac, over)).length;
        // Looked at with no rule, with the control's one, after each command that allowed names of the list (one or
        // two names, or up to forty at once), and with the whole list while the job ran.
        const counts = [...new Set(seen.map((look) => look.rules))].sort((a, b) => a - b);
        expect(counts.slice(0, 2)).toEqual([0, 1]);
        expect(counts.at(-1)).toBe(listed);
        expect(counts.length).toBeGreaterThan(3);
        advance(STATIC_EVERY_MS + 1);
        expect((await method.offerings({} as never))![0]!.evidence!.hold).toBeUndefined();
        mac.endSession(sandboxName(MARK, RUNNER));
        expect((await running).unready).toBeNull();
        await method.remove(RUNNER);
        expect(mac.names()).toEqual([]);
        expect(seen.at(-1)!.rules).toBe(0);
        expect(foundHolds()).toEqual([]);
        // The sandbox a template is built in by `engine sbx template`, in another process: its two download rules.
        mac.sandboxes.set(`rm-${MARK}-template-1800000000000`, { running: true, rules: new Set(DOWNLOAD_RULES), ws: null, cwd: undefined, hasRunner: false, listener: false, job: false, inner: null });
        advance(STATIC_EVERY_MS + 1);
        expect((await method.offerings({} as never))![0]!.evidence!.hold).toBeUndefined();
        // Somebody else's sandbox with a rule, in the same shape, holds — the reading is of whose it is, not of its form.
        mac.sandboxes.set("somebody-elses", { running: true, rules: new Set(["example.org"]), ws: null, cwd: undefined, hasRunner: false, listener: false, job: false, inner: null });
        advance(STATIC_EVERY_MS + 1);
        expect((await method.offerings({} as never))![0]!.evidence).toMatchObject({ hold: "engine_egress_not_limited", hold_detail: "policy_extra_rule" });
      }
    }
  });

  test("each step of making a job's sandbox ready is one line with its duration, and one for the allow rules: fixed words and numbers only", async () => {
    const template = "running-man-runner:2.330.0";
    for (const over of [{}, { template, templateRunner: { version: "2.330.0", sha256: "a".repeat(64) } }] as Array<Partial<SbxConfig>>) {
      const { mac, method, check, launchMeasure, advance, log } = await setUp(over, (m) => over.template && (m.templates = [{ name: template }]));
      expect((await check()).hold).toBeNull();
      // Every command given to the tool takes half a second of the clock that only goes forward.
      const original = mac.run.bind(mac);
      mac.run = async (argv, options) => (argv[0] === mac.sbxPath && advance(500), original(argv, options));
      log.length = 0;
      expect((await start(method, await launchMeasure())).unready).toBeNull();
      const listed = allowList(config(mac, over)).length;
      const steps = log.filter((line) => line.includes(": sandbox step: ")).map((line) => line.replace(`rm-${RUNNER}: sandbox step: `, ""));
      const names = steps.map((line) => line.replace(/, \d+\.\d s$/, ""));
      expect(names).toEqual([
        "made",
        "machine",
        "engine",
        "mounts",
        "ssh agent",
        "standard input",
        "runner can be asked about",
        "data to this host",
        ...(over.template ? [] : [`${DOWNLOAD_RULES.length} of ${DOWNLOAD_RULES.length} allowed name(s), 2 command(s)`, "runner downloaded and verified"]),
        "runner program read",
        // The two patterns, a command each; the names in one command, asked about once: four commands (issue #324).
        over.template ? `${listed} of ${listed} allowed name(s), 4 command(s)` : `${listed - DOWNLOAD_RULES.length} of ${listed - DOWNLOAD_RULES.length} allowed name(s), 4 command(s)`,
        "outgoing connections",
      ]);
      // Each is a duration, and the names' is what their commands took: four commands, not one for each name.
      for (const line of steps) expect(line).toMatch(/, \d+\.\d s$/);
      expect(steps.at(-2)).toEndWith(", 2.0 s");
      expect(log.filter((line) => line.includes("passed validation"))).toEqual([expect.stringMatching(new RegExp(`^rm-${RUNNER}: its sandbox passed validation: ${names.length} steps, \\d+\\.\\d s in all\\. The launch is claimed now\\.$`))]);
      // Nothing of the launch secret, and nothing a tool printed, is in any of it.
      expect(log.join("\n")).not.toMatch(/JIT-|s3cr3t/);
      expect(steps.join("\n")).not.toMatch(/Added rule|http|sha256|[{}]/);
    }
    // A sandbox that fails says its steps up to the one that failed, and no "passed".
    const { mac, method, check, launchMeasure, log } = await setUp();
    expect((await check()).hold).toBeNull();
    log.length = 0;
    mac.allowFails = "api.github.com";
    expect((await start(method, await launchMeasure())).unready).toContain("could not be allowed");
    expect(log.some((line) => /sandbox step: \d+ of \d+ allowed name\(s\), \d+ command\(s\) \(not all\), /.test(line))).toBe(true);
    expect(log.some((line) => line.includes("passed validation"))).toBe(false);
  });

  test("a template of the worker's own is used only with the runner it was saved with", async () => {
    const template = "running-man-runner:2.330.0";
    const runner = { version: "2.330.0", sha256: "a".repeat(64) };
    for (const templateRunner of [null, { version: "2.330.0", sha256: "c".repeat(64) }, { version: "2.329.0", sha256: "a".repeat(64) }]) {
      const { mac, method, check, launchMeasure } = await setUp({ template, runner, templateRunner }, (m) => (m.templates = [{ name: template }]));
      const measurement = await check();
      expect(measurement.hold).toMatchObject({ code: "template_missing", note: "template_other_runner" });
      // At a launch as well, and nothing is made from it.
      expect((await launchMeasure()).hold?.note).toBe("template_other_runner");
      expect((await start(method, await launchMeasure())).unready).toBe("held: template_missing");
      expect(mac.sbxArgs().some((args) => args.includes("--template"))).toBe(false);
    }
    const same = await setUp({ template, runner, templateRunner: { ...runner } }, (m) => (m.templates = [{ name: template }]));
    expect((await same.check()).hold).toBeNull();
  });

  test("a template's name is checked where the command is built, not only where the file is read", () => {
    const scope = (template: string | null): SbxScope => ({ mark: MARK, root: "/r", template, loopback: new Map(), loopbackEver: new Map() });
    const ours = sandboxName(MARK, RUNNER);
    const shape = { cpus: 2, memoryMb: 4096 };
    for (const template of ["--mount=/Users", "-v", "UPPER", "a b", "", "x".repeat(300), "name:tag:more", "$(id)"]) {
      expect([template, sbxRefusal(createArgs({ ...shape, template }, ours), scope(template)) !== null]).toEqual([template, true]);
      expect([template, sbxRefusal(makeArgs({ ...shape, template }, ours, `/r/${RUNNER}/ws`), scope(template)) !== null]).toEqual([template, true]);
    }
    expect(sbxRefusal(createArgs({ ...shape, template: "running-man-runner:2.339.1" }, ours), scope("running-man-runner:2.339.1"))).toBeNull();
  });

  test("an image in which a runner cannot be asked about holds at the check, and never gets a runner to ask about", async () => {
    const { mac, method, check } = await setUp({}, (m) => (m.noPgrep = true));
    const measurement = await check();
    expect(measurement.hold).toMatchObject({ code: "separation_not_measured", note: "cannot_ask_runner" });
    expect(measurement.lines.find((line) => line.what === "whether a runner is running can be asked inside")).toMatchObject({ ok: false });
    // Each question was asked once, in a test sandbox: nothing spins on it.
    expect([asked(mac, "alive"), asked(mac, "job")]).toEqual([1, 1]);
    expect((await start(method, measurement)).unready).toBe("held: separation_not_measured");
  });

  test("without this host's id there is no mark: the kind is held and no `sbx` command names a sandbox", async () => {
    const { mac, home } = await setUp();
    const method = createSbxMethod({ runner: mac, env: {}, processArch: "arm64", platform: PLATFORMS.darwin, now: Date.now, log: () => {}, delayMs: 1, signal: new AbortController().signal, maxRunners: async () => 1, resources: async () => ({ limits: DEFAULT_RUNNER_LIMITS }), home, hostId: "", offeringMax: async () => 1 });
    mac.sbxCalls.length = 0;
    const [offered] = (await method.offerings({} as never))!;
    expect(offered!.evidence).toMatchObject({ kind: "engine", hold: "engine_tool_missing" });
    const measurement = (await method.measure({ offering: LINUX_ARM64_SBX, imageRef: IMAGE, purpose: "check" })) as SbxMeasurement;
    expect(measurement.hold?.local).toBe(HOLD_NOTES.no_host_id);
    expect(await method.list()).toBeNull();
    expect(mac.sbxCalls).toEqual([]);
  });

  // Overtaken (#189): that finding was about the age of a test, counted on a clock that only goes forward. No
  // age is counted any more, so no clock can make a full check young or old.
  test("no clock makes a full check too old or young again: it has no age", async () => {
    const { check, launchMeasure, advance, setWall, standIns } = await setUp();
    expect((await check()).hold).toBeNull();
    advance(15 * 60_000 + 1);
    setWall(-(15 * 60_000 + 60_000));
    expect((await launchMeasure()).hold).toBeNull();
    setWall(10 * 15 * 60_000);
    expect((await launchMeasure()).hold).toBeNull();
    expect((await check()).hold).toBeNull();
    expect(standIns()).toBe(2);
  });

  test("a disk of the `fuseblk` kind counts as shared in", () => {
    const mounts = (extra: string) => ({ exitCode: 0, stderr: "", stdout: `overlay / overlay rw 0 0\nresolv /etc/resolv.conf virtiofs ro 0 0\n${extra}\nend=mounts rc=0\n` });
    expect(sharedMounts(mounts("/dev/sdb1 /mnt/host fuseblk rw 0 0"), null)).toEqual({ shared: ["/mnt/host"], resolvWritable: false });
    expect(sharedMounts(mounts("tmpfs /run tmpfs rw 0 0"), null)).toEqual({ shared: [], resolvWritable: false });
    // What this cannot see, said here so that nobody takes it for seen: a disk of the host's attached as a block device.
    expect(sharedMounts(mounts("/dev/vdb /data ext4 rw 0 0"), null)).toEqual({ shared: [], resolvWritable: false });
  });

  test("names of a local network are never allowed, and the one pattern for log storage is exactly the list's own", () => {
    for (const name of ["nas.lan", "printer.home", "router.home.arpa", "build.corp", "db.internal", "x.local", "wiki.intranet", "host.localdomain", "intranet", "nas"]) {
      expect([name, isAllowName(name)]).toEqual([name, false]);
      expect([name, allowProblem(name) !== null]).toEqual([name, true]);
    }
    expect(allowProblem("nas.lan")).toContain("local network");
    const scope: SbxScope = { mark: MARK, root: "/r", template: null, loopback: new Map(), loopbackEver: new Map() };
    const ours = sandboxName(MARK, RUNNER);
    // GitHub's results storage (DECIDED by the owner, 2027-01-02: "Yes, use the wildcard"): ONE pattern on the default
    // list, `*.blob.core.windows.net`, which is every storage account of that cloud — and exactly that pattern.
    // No other pattern for storage can be allowed by any command of the worker.
    expect(STORAGE_PATTERN).toBe("*.blob.core.windows.net");
    expect(RELEASE_PATTERNS).toEqual([ACTIONS_PATTERN, STORAGE_PATTERN]);
    expect(RELEASE_PATTERNS).toEqual(PATTERNS);
    for (const pattern of PATTERNS) expect([pattern, sbxRefusal(["policy", "allow", "network", "--sandbox", ours, pattern], scope)]).toEqual([pattern, null]);
    for (const pattern of ["productionresultssa*.blob.core.windows.net", "productionresultssa4*.blob.core.windows.net", "*.core.windows.net", "*.windows.net", "*.*.core.windows.net", "*.blob.core.windows.net.", "*blob.core.windows.net", "*.githubusercontent.com", "*"]) {
      expect([pattern, sbxRefusal(["policy", "allow", "network", "--sandbox", ours, pattern], scope) !== null]).toEqual([pattern, true]);
      for (const wildcards of ["actions", "none"] as const) expect(releaseAllowList({ wildcards, template: null })).not.toContain(pattern);
    }
    // By default: no storage account by its name, the two patterns, 6 of GitHub's own and 27 in all.
    expect(releaseAllowList({ wildcards: "actions", template: null }).filter((name) => name.includes("blob.core"))).toEqual([STORAGE_PATTERN]);
    expect(releaseAllowList({ wildcards: "actions", template: null }).filter((name) => name.includes("*"))).toEqual(PATTERNS);
    expect([githubAllowList({ wildcards: "actions" }).length, releaseAllowList({ wildcards: "actions", template: null }).length]).toEqual([6, 27]);
    // `--wildcards none`: no pattern at all; in place of the storage pattern the 140 names GitHub's meta endpoint was
    // reported to name on 2027-01-02 — 0 to 19, 30 to 49 and 100 to 199 — each exact, made from those three ranges.
    expect(RESULTS_STORAGE_RANGES).toEqual([[0, 19], [30, 49], [100, 199]]);
    expect(RESULTS_STORAGE).toEqual(STORAGE_NAMES);
    expect(RESULTS_STORAGE).toHaveLength(140);
    expect(new Set(RESULTS_STORAGE).size).toBe(140);
    expect([RESULTS_STORAGE[0], RESULTS_STORAGE[19], RESULTS_STORAGE[20], RESULTS_STORAGE[39], RESULTS_STORAGE[40], RESULTS_STORAGE[139]]).toEqual([0, 19, 30, 49, 100, 199].map((number) => `productionresultssa${number}.blob.core.windows.net`));
    // The two a job was reported to lose its log to are on it.
    for (const number of [9, 30]) expect(RESULTS_STORAGE).toContain(`productionresultssa${number}.blob.core.windows.net`);
    // The gaps are kept: a number GitHub was not reported to name is not listed (and this list can go stale).
    for (const number of [20, 29, 50, 99, 200, 1000]) expect(RESULTS_STORAGE).not.toContain(`productionresultssa${number}.blob.core.windows.net`);
    for (const name of RESULTS_STORAGE) expect([name, name.includes("*"), isAllowName(name)]).toEqual([name, false, true]);
    const written = releaseAllowList({ wildcards: "none", template: null });
    expect(written.filter((name) => name.includes("*"))).toEqual([]);
    expect(written.filter((name) => name.includes("blob.core"))).toEqual([...RESULTS_STORAGE]);
    // 4 names, 6 of the Actions service and 140 accounts are GitHub's own; with the 21 a build fetches from, 171.
    expect([githubAllowList({ wildcards: "none" }).length, written.length]).toEqual([150, 171]);
    for (const [address, local] of [["127.0.0.1", true], ["10.1.2.3", true], ["172.16.0.9", true], ["172.32.0.9", false], ["192.168.1.1", true], ["169.254.169.254", true], ["100.64.0.1", true], ["0.0.0.0", true], ["::1", true], ["fd00::1", true], ["fe80::1", true], ["::ffff:10.0.0.1", true], ["140.82.112.3", false], ["2606:50c0:8000::154", false], ["not an address", true]] as const) {
      expect([address, isLocalAddress(address)]).toEqual([address, local]);
    }
  });
});

// ── Every sandbox is validated before it is given a runner (the owner's decision of 2027-01-01, #189) ─────────

describe("every sandbox is validated before it is given a runner", () => {
  const REFUSED = (code: string) => `its sandbox did not pass validation before it was given a runner (${code}); it is removed, and this kind is held on the host until a full check passes`;
  /** Every finding that can hold the kind, made to fail in a sandbox made for a job after the full check passed. */
  const FINDINGS: Array<[what: string, prepare: (mac: FakeSbxMac) => void, code: string, note: string | null]> = [
    ["the machine is not ARM64", (m) => (m.uname = "x86_64"), "separation_not_measured", null],
    ["what the machine is cannot be read", (m) => (m.execFailure = { scripts: ["machine"], result: { exitCode: 1, stdout: "", stderr: "exec failed" } }), "separation_not_measured", "cannot_read_machine"],
    ["no container engine inside", (m) => (m.innerEngine = "missing"), "inner_engine_missing", null],
    ["the engine inside is the host's own", (m) => (m.innerEngine = "same_id"), "host_engine_reachable", "engine_same_id"],
    ["the engine inside is reached over the network", (m) => (m.innerEngine = "remote"), "host_engine_reachable", "engine_remote"],
    ["something of the host's is mounted", (m) => m.extraMounts.push("/Users/owner"), "host_path_mounted", "mount_found"],
    ["an SSH agent is inside", (m) => (m.sshAuthSock = "/run/host-services/ssh-auth.sock"), "host_agent_reachable", "agent_env"],
    ["standard input does not arrive whole", (m) => (m.stdinBroken = true), "secret_channel_unavailable", "stdin_not_whole"],
    ["a runner in it could not be asked about", (m) => (m.noPgrep = true), "separation_not_measured", "cannot_ask_runner"],
    ["data from inside reaches this host", (m) => m.leaks.add("loopback"), "separation_failed", null],
    ["the control does not arrive, so nothing is proved", (m) => (m.controlBroken = true), "separation_not_measured", null],
    ["the control's rule is not seen to be gone", (m) => (m.ruleStays = true), "separation_not_measured", "rules_left_after_test"],
    ["the runner program is of another architecture", (m) => (m.elf = " 3e 00\n"), "separation_not_measured", null],
    ["the runner program is not there", (m) => (m.elf = ""), "template_missing", "runner_not_found"],
    ["a name on no list answers", (m) => (m.openEgress = true), "engine_egress_not_limited", "egress_seen_open"],
  ];

  test("one that passes gets its runner: tested in itself, by the short requests, the control's rule made and seen gone first, and counted", async () => {
    const { mac, method, check, log } = await setUp();
    const measurement = await check();
    expect(measurement.hold).toBeNull();
    mac.sbxCalls.length = 0;
    mac.sentUrls.length = 0;
    const name = sandboxName(MARK, RUNNER);
    const { unready, outcome } = await start(method, measurement);
    expect(unready).toBeNull();
    expect(outcome).toEqual({ exitCode: 0, neverStarted: null });
    // No stand-in is made for a launch: the one sandbox made is the job's.
    expect(mac.sbxArgs().filter((args) => args[0] === "create").map((args) => args[4])).toEqual([name]);
    // Every question of the full check that is about one sandbox was asked of THIS one, before the session.
    const own = mac.sbxArgs().filter((args) => args[0] === "exec" && args.includes(name));
    const session = own.findIndex((args) => args.includes(LAUNCHER));
    for (const script of ["machine", "engine", "mounts", "agent", "stdinEcho", "alive", "sendShort", "sendDirectShort", "elf", "status"] as const) {
      const at = own.findIndex((args) => args.includes(SCRIPTS[script].script));
      expect([script, at > -1 && at < session]).toEqual([script, true]);
    }
    // By the requests with the small bound only, and never the neighbour's listener: nothing is started inside a job's sandbox.
    expect(own.some((args) => args.includes(SCRIPTS.send.script) || args.includes(SCRIPTS.sendDirect.script))).toBe(false);
    expect(mac.sbxArgs().some((args) => args.includes(SCRIPTS.innerListen.script) || args.includes(SCRIPTS.innerHeard.script))).toBe(false);
    // Two controls, at most four values that must not arrive, and nothing else: each within two seconds inside.
    expect(mac.sentUrls).toHaveLength(6);
    expect([SHORT_CURL_SECONDS, VALIDATE_STEP_MS, VALIDATE_WINDOW_MS]).toEqual([2, 15_000, 135_000]);
    expect(SCRIPTS.sendShort.script).toContain("--max-time 2 ");
    expect(SCRIPTS.sendDirectShort.script).toContain("--max-time 2 ");
    // The secret went in once, on standard input, after all of it; on no command line and in no log.
    expect(mac.sbxCalls.filter((call) => call.options.stdin?.includes(SECRET)).map((call) => call.args.includes(LAUNCHER))).toEqual([true]);
    expect(mac.calls.some((call) => call.argv.join(" ").includes(SECRET.slice(0, 24)))).toBe(false);
    expect(log.join("\n")).not.toContain(SECRET.slice(0, 20));
    expect((await method.offerings({} as never))![0]!.evidence).toMatchObject({ validates: "each", validated_ok: "1", validated_failed: "0" });
    expect((await method.offerings({} as never))![0]!.evidence!.validated_last).toBeUndefined();
  });

  for (const [what, prepare, code, note] of FINDINGS) {
    test(`${what}: the sandbox is given nothing and removed, the kind is held with that finding (${code}), said once, until a full check passes`, async () => {
      const { mac, method, check, launchMeasure, log, byHand, advance, standIns } = await setUp();
      const measurement = await check();
      expect(measurement.hold).toBeNull();
      const standInsBefore = standIns();
      prepare(mac);
      mac.sbxCalls.length = 0;
      const { unready, outcome } = await start(method, measurement);
      // What goes to the server is fixed words with the finding's code; what was seen stays in this machine's log.
      expect(unready).toBe(REFUSED(code));
      expect(outcome).toBeNull();
      // Nothing was handed over: the configuration reached no command at all, and no session was started.
      expect(mac.sbxCalls.some((call) => call.options.stdin?.includes(SECRET))).toBe(false);
      expect(mac.sbxArgs().some((args) => args.includes(LAUNCHER))).toBe(false);
      expect(log.join("\n")).not.toContain(SECRET.slice(0, 20));
      // No rule for a port of this host is left on it, whatever it failed on — unless that IS what it failed on.
      const left = [...(mac.sandboxes.get(sandboxName(MARK, RUNNER))?.rules ?? [])].filter((rule) => rule.startsWith("localhost"));
      expect(left.length).toBe(what.startsWith("the control's rule") ? 1 : 0);
      // Removed by the rule that exists: seen gone.
      expect(await method.remove(RUNNER)).toEqual({ removed: true });
      expect(mac.names()).toEqual([]);
      // Held on the host with the finding's own code, and counted.
      const evidence = (await method.offerings({} as never))![0]!.evidence!;
      expect(evidence).toMatchObject({ hold: code, validates: "each", validated_ok: "0", validated_failed: "1", validated_last: code });
      expect(evidence.hold_detail).toBe(note ?? undefined);
      // The words that go with it are true of a job's own sandbox (#312): none of them calls it "a test sandbox",
      // which is a full check's stand-in. Not the hold's sentence, not the note's, not what was observed.
      const words = [engineHoldText(code, note).sentence, note === null ? "" : HOLD_NOTES[note as keyof typeof HOLD_NOTES], evidence["sep.observed"] ?? ""];
      for (const said of words) expect(said).not.toMatch(/test sandbox/i);
      expect(log.filter((line) => line.includes("are held (")).join("\n")).not.toMatch(/test sandbox/i);
      expect(evidence.validated_last_at).toMatch(/^\d{13}$/);
      // Said once, however often it is reported.
      await method.offerings({} as never);
      await method.offerings({} as never);
      expect(log.filter((line) => line.includes("are held (")).length).toBe(1);
      expect(log.filter((line) => line.includes("did not pass validation")).length).toBe(1);
      // The next launch is refused before anything is made; no stand-in was made for any of this.
      mac.sbxCalls.length = 0;
      const next = await launchMeasure();
      expect(next.verdict.pass).toBe(false);
      expect(next.hold).toMatchObject({ code });
      expect(await method.ready!({ runner: { id: "rnr_two", name: "rm-two" }, hostId: HOST, measurement: next, placement: "p", stopped: new AbortController().signal, deadline: 0 })).toBe(`held: ${code}`);
      expect(mac.sbxArgs().some((args) => args[0] === "create" || args[0] === "run")).toBe(false);
      // A check the server asks for makes nothing, and no timer makes sandboxes. ONE full check is made by the
      // worker itself for this hold, five minutes after it began (the owner's decision of 2027-01-01); the cause
      // is still there, so it holds — with the full check's own reason — and nothing more is tried, however long.
      const rechecks: number[] = [];
      for (let minute = 1; minute <= 90; minute++) {
        advance(60_000);
        await method.offerings({} as never);
        if (await method.due!()) {
          rechecks.push(minute);
          expect((await check()).hold).not.toBeNull();
        } else if (minute % 5 === 0) expect((await check()).hold).not.toBeNull();
        else if (minute < 5) expect((await launchMeasure()).hold).toMatchObject({ code });
      }
      expect(rechecks).toEqual([5]);
      expect(standIns()).toBe(2);
      expect(log.filter((line) => line.includes("the one automatic full check of the hold")).length).toBe(1);
      expect((await method.offerings({} as never))![0]!.evidence!.recheck_at).toMatch(/^\d{13}$/);
      // A full check, asked for on the host: while the cause is there it finds its own reason to hold …
      await byHand();
      expect(await method.due!()).toBe(true);
      const still = await check();
      expect(still.hold).not.toBeNull();
      expect(still.verdict.pass).toBe(false);
      // … and once it is put right, the next full check passes and the hold is lifted.
      Object.assign(mac, { uname: "aarch64", execFailure: null, innerEngine: "ok", extraMounts: [], sshAuthSock: "", stdinBroken: false, noPgrep: false, controlBroken: false, ruleStays: false, elf: " b7 00\n", openEgress: false });
      mac.leaks.clear();
      await byHand();
      const lifted = await check();
      expect(lifted.hold).toBeNull();
      expect(standIns()).toBeGreaterThan(standInsBefore);
      const after = (await method.offerings({} as never))![0]!.evidence!;
      expect(after.hold).toBeUndefined();
      // What failed is still told, with when: the count is of this worker's whole run.
      expect(after).toMatchObject({ validated_failed: "1", validated_last: code });
      expect((await start(method, lifted, "rnr_three")).unready).toBeNull();
    });
  }

  test("a stop while a sandbox is being validated is not a finding: nothing is held and nothing is counted", async () => {
    const { mac, method, check } = await setUp();
    const measurement = await check();
    const stopped = new AbortController();
    mac.beforeSend = async () => void stopped.abort();
    const placed = await method.place(reservations());
    const unready = await method.ready!({ runner: { id: RUNNER, name: "rm-x" }, hostId: HOST, measurement, placement: (placed as { placement: unknown }).placement, stopped: stopped.signal, deadline: Date.now() + 60_000 });
    expect(unready).toBe("stopped before it was ready");
    mac.beforeSend = null;
    expect((await method.offerings({} as never))![0]!.evidence).toMatchObject({ validated_ok: "0", validated_failed: "0" });
    expect((await method.offerings({} as never))![0]!.evidence!.hold).toBeUndefined();
    expect(mac.sbxCalls.some((call) => call.options.stdin?.includes(SECRET))).toBe(false);
  });
});

describe("the one automatic full check of a hold (the owner's decision of 2027-01-01)", () => {
  const AUTO = "the one automatic full check of the hold";
  const autos = (log: string[]) => log.filter((line) => line.includes(AUTO)).length;
  /** A hold that began with a job's sandbox that failed its validation, after the start's full check passed. */
  const heldByValidation = async (max: number) => {
    const made = await setUp({}, () => {}, max);
    const measurement = await made.check();
    expect(measurement.hold).toBeNull();
    made.mac.extraMounts.push("/Users/owner");
    expect((await start(made.method, measurement)).unready).toContain("did not pass validation");
    expect(await made.method.remove(RUNNER)).toEqual({ removed: true });
    return made;
  };

  test("not before five minutes; at five, once; it passes, the hold is lifted and the next sandbox gets its runner; the time is reported", async () => {
    const { mac, method, check, advance, log, standIns } = await heldByValidation(2);
    mac.extraMounts.length = 0;
    const before = standIns();
    // Asked every five seconds, as the loop asks: nothing is owed, and a check the server asks for makes nothing.
    for (let passed = 5_000; passed < RECHECK_AFTER_MS; passed += 5_000) {
      advance(5_000);
      expect(await method.due!()).toBe(false);
    }
    expect((await check()).hold).toMatchObject({ code: "host_path_mounted" });
    expect(standIns()).toBe(before);
    expect((await method.offerings({} as never))![0]!.evidence!.recheck_at).toBeUndefined();
    advance(5_000);
    expect(await method.due!()).toBe(true);
    const lifted = await check();
    expect(lifted.hold).toBeNull();
    expect(standIns()).toBe(before + 2);
    expect(autos(log)).toBe(1);
    expect(log.some((line) => line.includes("a full check, with one sandbox named as a runner's is, then two stand-in sandboxes (the one automatic re-check of this hold, five minutes after it began)"))).toBe(true);
    const evidence = (await method.offerings({} as never))![0]!.evidence!;
    expect(evidence.hold).toBeUndefined();
    expect(evidence.recheck_at).toMatch(/^\d{13}$/);
    expect(engineView(evidence, null).validation).toMatchObject({ failed: 1, recheckAt: Number(evidence.recheck_at) });
    // The job that waited is served: its sandbox passes, and is given its runner.
    expect((await start(method, lifted, "rnr_next")).unready).toBeNull();
    // Nothing else is made by itself afterwards.
    for (let minute = 0; minute < 60; minute++) {
      advance(60_000);
      expect(await method.due!()).toBe(false);
    }
    expect(standIns()).toBe(before + 2);
  });

  test("it fails: the hold stays, and no second one is made for that hold in six hours; a new hold, after a lift, gets one of its own", async () => {
    const { mac, method, check, advance, log, standIns, byHand } = await heldByValidation(2);
    const before = standIns();
    advance(RECHECK_AFTER_MS);
    expect(await method.due!()).toBe(true);
    expect((await check()).hold).not.toBeNull();
    expect(standIns()).toBe(before + 2);
    for (let second = 0; second < 6 * 3600; second += 5) {
      advance(5_000);
      expect(await method.due!()).toBe(false);
      if (second % 300 === 0) expect((await check()).hold).not.toBeNull();
    }
    expect(standIns()).toBe(before + 2);
    expect(autos(log)).toBe(1);
    // Put right, and lifted by a check run by hand.
    mac.extraMounts.length = 0;
    await byHand();
    const lifted = await check();
    expect(lifted.hold).toBeNull();
    expect(standIns()).toBe(before + 4);
    // A new hold: its five minutes count from its own beginning, and it has its own one re-check.
    mac.innerEngine = "missing";
    expect((await start(method, lifted, "rnr_b")).unready).toContain("(inner_engine_missing)");
    expect(await method.remove("rnr_b")).toEqual({ removed: true });
    mac.innerEngine = "ok";
    advance(RECHECK_AFTER_MS - 1);
    expect(await method.due!()).toBe(false);
    advance(1);
    expect(await method.due!()).toBe(true);
    expect((await check()).hold).toBeNull();
    expect(autos(log)).toBe(2);
    expect(standIns()).toBe(before + 6);
    expect(await method.due!()).toBe(false);
  });

  test("never while the kind's maximum is 0, however long; once it is above 0 again, then, and once", async () => {
    const { mac, method, check, advance, log, standIns, setMax } = await heldByValidation(1);
    mac.extraMounts.length = 0;
    const before = standIns();
    setMax(0);
    for (let minute = 0; minute < 120; minute++) {
      advance(60_000);
      expect(await method.due!()).toBe(false);
      if (minute % 5 === 0) expect((await check()).hold).toMatchObject({ code: "host_path_mounted" });
    }
    expect(standIns()).toBe(before);
    expect(autos(log)).toBe(0);
    setMax(1);
    expect(await method.due!()).toBe(true);
    expect((await check()).hold).toBeNull();
    expect(standIns()).toBe(before + 1);
    expect(autos(log)).toBe(1);
  });

  test("a check run by hand meanwhile: one that passes ends the hold, and no automatic one follows; one that fails leaves the automatic one to come", async () => {
    const passes = await heldByValidation(2);
    passes.mac.extraMounts.length = 0;
    passes.advance(60_000);
    await passes.byHand();
    expect((await passes.check()).hold).toBeNull();
    for (let minute = 0; minute < 30; minute++) {
      passes.advance(60_000);
      expect(await passes.method.due!()).toBe(false);
    }
    expect(autos(passes.log)).toBe(0);

    const fails = await heldByValidation(2);
    fails.advance(60_000);
    await fails.byHand();
    expect((await fails.check()).hold).not.toBeNull();
    fails.mac.extraMounts.length = 0;
    fails.advance(RECHECK_AFTER_MS - 60_000 - 1);
    expect(await fails.method.due!()).toBe(false);
    fails.advance(1);
    expect(await fails.method.due!()).toBe(true);
    expect((await fails.check()).hold).toBeNull();
    expect(autos(fails.log)).toBe(1);
  });

  test("a test sandbox that was left: five minutes on, one full check by itself, which removes it first and then measures", async () => {
    const { mac, method, check, advance, log } = await setUp({}, (m) => ((m.ruleStays = true), (m.rmFails = true)));
    expect((await check()).hold).toMatchObject({ code: "separation_not_measured" });
    expect(mac.names()).toHaveLength(3);
    mac.ruleStays = false;
    mac.rmFails = false;
    advance(RECHECK_AFTER_MS - 1);
    expect(await method.due!()).toBe(false);
    advance(1);
    expect(await method.due!()).toBe(true);
    expect((await check()).hold).toBeNull();
    expect(mac.names()).toEqual([]);
    expect(autos(log)).toBe(1);
    expect(await method.due!()).toBe(false);
  });

  test("a worker that cannot read its settings, or has the kind turned off, still says that it tests each sandbox: nobody asks it for checks by the clock", async () => {
    const { method, check, home } = await setUp();
    writeFileSync(engineConfigPath(home), "{ not json");
    const unreadable = (await method.offerings({} as never))![0]!.evidence!;
    expect(unreadable).toMatchObject({ kind: "engine", validates: "each", hold: "engine_tool_missing", hold_detail: "config_unreadable" });
    expect(validatesEach(unreadable)).toBe(true);
    expect((await check()).facts.measured).toMatchObject({ validates: "each", hold: "engine_tool_missing", hold_detail: "config_unreadable" });
    rmSync(engineConfigPath(home), { force: true });
    expect(await method.offerings({} as never)).toEqual([]);
    expect((await check()).facts.measured).toMatchObject({ validates: "each", hold: "engine_tool_missing", hold_detail: "not_enabled" });
  });

  test("not while the kind is turned off", async () => {
    const off = await heldByValidation(2);
    off.mac.extraMounts.length = 0;
    rmSync(engineConfigPath(off.home), { force: true });
    off.advance(RECHECK_AFTER_MS * 3);
    expect(await off.method.due!()).toBe(false);
    expect(autos(off.log)).toBe(0);
  });
});

describe("no stand-in sandbox is made on a timer", () => {
  for (const max of [0, 1, 2]) {
    test(`at a maximum of ${max}: across six simulated hours of reports, of checks the server asks for and of the loop's own asking, the one full check of the start is the only one`, async () => {
      const { mac, method, check, advance, standIns } = await setUp({}, () => {}, max);
      // The worker's start: reported, then the first check.
      await method.offerings({} as never);
      expect(await method.due!()).toBe(true);
      expect((await check()).hold).toBeNull();
      const first = max > 1 ? 2 : 1;
      expect(standIns()).toBe(first);
      const made = () => mac.sbxArgs().filter((args) => args[0] === "create" || args[0] === "run").length;
      // Each made and started, and before them the one named as a runner's.
      expect(made()).toBe(first * 2 + 2);
      const reads = () => ({ light: mac.sbxArgs().filter((args) => args[0] === "policy" && args[1] === "ls").length, full: mac.sbxArgs().filter((args) => args[0] === "daemon").length });
      const before = reads();
      // Every 30 seconds a report; every 5 seconds the loop asks whether a check is owed; every five minutes a
      // check asked for by a server that still asks by the clock (0.14.1 or before).
      for (let second = 0; second < 6 * 3600; second += 5) {
        advance(5_000);
        expect(await method.due!()).toBe(false);
        if (second % 30 === 0) await method.offerings({} as never);
        if (second % 300 === 0) expect((await check()).hold).toBeNull();
      }
      expect(standIns()).toBe(first);
      expect(made()).toBe(first * 2 + 2);
      expect(mac.names()).toEqual([]);
      // What costs nothing went on being read, on its own timers: the light part each minute, everything each five.
      const after = reads();
      expect([STATIC_EVERY_MS, FULL_READ_EVERY_MS]).toEqual([60_000, 5 * 60_000]);
      expect(after.light - before.light).toBeGreaterThanOrEqual(6 * 60 - 2);
      expect(after.full - before.full).toBeGreaterThanOrEqual(6 * 12 - 2);
    });
  }
});

describe("when the full check, with stand-ins, is made", () => {
  test("at the worker's start, once; then only when something changes — each of these, and each once", async () => {
    const { mac, method, check, byHand, home, setMax, standIns, log, advance } = await setUp({}, () => {}, 1);
    const report = () => method.offerings({} as never);
    /** As the loop does it: asked whether a check is owed, and one made if so. How many stand-ins that made. */
    const turn = async (): Promise<number> => {
      const before = standIns();
      await report();
      if (await method.due!()) await check();
      expect(await method.due!()).toBe(false);
      return standIns() - before;
    };
    // The worker's start (and so a new version of the worker, which is a new process): none was made yet.
    expect(await turn()).toBe(1);
    expect(await turn()).toBe(0);
    // A check run by hand on the host.
    await byHand();
    expect(await turn()).toBe(1);
    expect(await turn()).toBe(0);
    // The kind turned on again (`engine sbx enable`).
    await writeSbxConfig(home, config(mac, { enabledAt: 2 }));
    expect(await turn()).toBe(1);
    expect(await turn()).toBe(0);
    // Another version of the tool.
    mac.version = "sbx version 0.58.0";
    advance(FULL_READ_EVERY_MS + 1);
    expect(await turn()).toBe(1);
    expect(await turn()).toBe(0);
    // The maximum raised past one: now there is a neighbour, and it is tested — with two.
    setMax(2);
    expect(await turn()).toBe(2);
    expect((await report())![0]!.evidence!["sep.peer"]).toBe("not_reached");
    expect(await turn()).toBe(0);
    // What is read of the tool without making anything changes for the worse: held at once, and NO sandbox is made while it is.
    mac.forwarding = "true";
    advance(STATIC_EVERY_MS + 1);
    expect(await turn()).toBe(0);
    expect((await report())![0]!.evidence).toMatchObject({ hold: "host_agent_forwarded" });
    expect(await method.due!()).toBe(false);
    // Put right again: what is read changed, so one full check is owed and made, and the hold is gone.
    mac.forwarding = "false";
    advance(STATIC_EVERY_MS + 1);
    expect(await turn()).toBe(2);
    expect((await report())![0]!.evidence!.hold).toBeUndefined();
    expect(await turn()).toBe(0);
    // Each was said with its reason, in this machine's log.
    const why = log.filter((line) => line.includes("a full check, with")).map((line) => /\(([^(]*)\)\.$/.exec(line)![1]);
    expect(why).toEqual([
      "none was made yet of these settings, this version of the tool and this maximum",
      "a check was run by hand on this host",
      "the kind was turned on again",
      "none was made yet of these settings, this version of the tool and this maximum",
      "none was made yet of these settings, this version of the tool and this maximum",
      "what is read of the tool changed",
    ]);
    // And the worker started again makes its own, once.
    const again = createSbxMethod((await setUp({}, () => {}, 1)).context, { lanAddress: () => FAKE_LAN });
    await again.offerings({} as never);
    expect(await again.due!()).toBe(true);
  });
});

describe("the neighbour: tested between two stand-ins, and only where two sandboxes may run at once", () => {
  test("at a maximum of one (or none): one stand-in, the finding reads not applicable, and that holds nothing", async () => {
    for (const max of [0, 1, null]) {
      const { mac, check, standIns } = await setUp({}, () => {}, max);
      const measurement = await check();
      expect(standIns()).toBe(1);
      expect(measurement.hold).toBeNull();
      expect(measurement.verdict.pass).toBe(true);
      expect(measurement.facts.measured).toMatchObject({ "sep.peer": "not_applicable", "sep.host": "not_reached", "sep.control": "reached" });
      expect(measurement.facts.measured!["sep.observed"]).toBe("The control arrived before and after; nothing else did (1 test). Another sandbox: not applicable, one sandbox at a time. Nothing arrived at this host's own address either (2 sent): not counted as proof, since no control can be sent there.");
      expect(measurement.lines.map((line) => line.what)).toContain("one test sandbox (one sandbox at a time: there is no neighbour to test)");
      expect(measurement.lines.some((line) => line.what.includes("neighbouring"))).toBe(false);
      // No listener was started inside anything.
      expect(mac.sbxArgs().some((args) => args.includes(SCRIPTS.innerListen.script))).toBe(false);
    }
  });

  test("at a maximum of two: two stand-ins, the neighbour is measured, and one that is reached holds the kind — found by the full check, never inside a job's sandbox", async () => {
    const { mac, method, check, standIns, byHand } = await setUp({}, () => {}, 2);
    const measurement = await check();
    expect(standIns()).toBe(2);
    expect(measurement.facts.measured).toMatchObject({ "sep.peer": "not_reached" });
    expect(mac.sbxArgs().filter((args) => args.includes(SCRIPTS.innerListen.script)).map((args) => /-probe-\d+-b$/.test(args.find((arg) => arg.startsWith("rm-")) ?? ""))).toEqual([true]);
    // Two jobs at once: each sandbox is validated by itself, and nothing of the worker's is started in either.
    mac.holdSessions = true;
    mac.sbxCalls.length = 0;
    const first = start(method, measurement, "rnr_a");
    await until(() => mac.sessions.has(sandboxName(MARK, "rnr_a")));
    const second = start(method, measurement, "rnr_b");
    await until(() => mac.sessions.has(sandboxName(MARK, "rnr_b")));
    expect(mac.sbxArgs().some((args) => args.includes(SCRIPTS.innerListen.script) || args.includes(SCRIPTS.innerHeard.script))).toBe(false);
    // While the first runs its job, nothing but the second's own commands named a sandbox: the first was not touched to test the second.
    const during = mac.sbxArgs().slice(mac.sbxArgs().findIndex((args) => args[0] === "create" && args[4] === sandboxName(MARK, "rnr_b")));
    expect(during.filter((args) => args.includes(sandboxName(MARK, "rnr_a")))).toEqual([]);
    mac.endSession(sandboxName(MARK, "rnr_a"));
    mac.endSession(sandboxName(MARK, "rnr_b"));
    expect([(await first).unready, (await second).unready]).toEqual([null, null]);
    expect((await method.offerings({} as never))![0]!.evidence).toMatchObject({ validated_ok: "2", validated_failed: "0" });
    expect([await method.remove("rnr_a"), await method.remove("rnr_b")]).toEqual([{ removed: true }, { removed: true }]);
    // A neighbour that IS reached: the full check finds it, and holds.
    mac.leaks.add("peer");
    await byHand();
    expect((await check()).hold).toMatchObject({ code: "separation_failed" });
  });

  test("the rule itself: without a neighbour its tests decide nothing and its finding is not applicable; with one, they decide as before", () => {
    const clean = { control: true, controlAfter: true, hostLan: null, hostLoopback: false, hostDirect: null, peerRule: null, peerDirect: null } as const;
    expect(judgeProbe({ ...clean }, { neighbour: false })).toMatchObject({ hold: null, peer: "not_applicable", host: "not_reached" });
    // The same arrivals where two may run at once: the neighbour was not measured, and that holds.
    expect(judgeProbe({ ...clean })).toMatchObject({ hold: "separation_not_measured", peer: "not_measured" });
    expect(judgeProbe({ ...clean, peerRule: false, peerDirect: false })).toMatchObject({ hold: null, peer: "not_reached" });
    // The host reached is a finding either way; no control proves nothing either way.
    expect(judgeProbe({ ...clean, hostLoopback: true }, { neighbour: false })).toMatchObject({ hold: "separation_failed", host: "reached", peer: "not_applicable" });
    expect(judgeProbe({ ...clean, control: false }, { neighbour: false })).toMatchObject({ hold: "separation_not_measured", peer: "not_applicable" });
    // What the server requires of what it is sent: "not applicable" is accepted for the neighbour, and for nothing else.
    const passing = { kind: "engine", uname: "aarch64", runner_elf: "b7 00", inner_engine: "ok", engine_is_hosts: "no", host_mounts: "none", host_agent: "not_reachable", secret_channel: "ok", "sep.how": "by_data", "sep.control": "reached", "sep.host": "not_reached", "sep.peer": "not_applicable", egress: "limited" };
    expect(holdOf(passing, "arm64")).toBeNull();
    expect(holdOf({ ...passing, "sep.host": "not_applicable" }, "arm64")).toMatchObject({ code: "separation_not_measured" });
    expect(holdOf({ ...passing, "sep.peer": "not_measured" }, "arm64")).toMatchObject({ code: "separation_not_measured" });
  });
});

describe("what the third run on a real machine found: a sandbox's name (reported 2027-01-01)", () => {
  // The three ids the operator reported, and the other places a character the tool may refuse can stand.
  const REPORTED = ["rnr_w0rLRtOnszhbaJxh", "rnr_NX3uL7jaQ5etmzL-", "rnr_zRkEYL_KT-ro0bpx"];
  const SHAPES = [...REPORTED, "rnr_-Qm3uL7jaQ5etmzL", "rnr__Qm3uL7ja--etmz_"];
  const shape = { cpus: 2, memoryMb: 4096, template: null };

  test("the five shapes of id give a name the tool's rule allows, and the id is read back from it", () => {
    for (const id of SHAPES) {
      const name = sandboxName(MARK, id);
      expect([id, SANDBOX_NAME.test(name), /[_A-Z]|--|-$/.test(name), name.length]).toEqual([id, true, false, 44]);
      expect(name.startsWith(`rm-${MARK}-`)).toBe(true);
      expect(runnerOfRest(name.slice(`rm-${MARK}-`.length))).toBe(id);
    }
    expect(sandboxName(MARK, "rnr_w0rLRtOnszhbaJxh")).toBe(`rm-${MARK}-7730724c52744f6e737a6862614a7868`);
    // What is not a runner's: a test's, a template's, digits that are not a whole id, capitals.
    for (const rest of ["probe-1800000000000-a", "template-1800000000000", "7", "777", "2e2e", "4A", ""]) expect([rest, runnerOfRest(rest)]).toEqual([rest, null]);
  });

  test("every id goes to one name and back: many ids, drawn the same way each time", () => {
    // A small generator with a fixed seed (mulberry32): the same ids at every run.
    let seed = 0x2027_0101;
    const next = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
    const seen = new Map<string, string>();
    for (let i = 0; i < 5000; i++) {
      // Every third one as the server makes them: 16 characters. The others of any length an id may have.
      const length = i % 3 === 0 ? 16 : 1 + Math.floor(next() * 64);
      const id = `rnr_${Array.from({ length }, () => alphabet[Math.floor(next() * 64)]).join("")}`;
      const rest = runnerRest(id);
      expect(rest).toMatch(/^[0-9a-f]+$/);
      expect(rest.length).toBe(2 * length);
      expect(runnerOfRest(rest)).toBe(id);
      expect(seen.get(rest) ?? id).toBe(id);
      seen.set(rest, id);
      // Up to 25 characters after `rnr_` the name fits the 63 that are assumed; the server's are 16.
      expect(SANDBOX_NAME.test(sandboxName(MARK, id))).toBe(length <= 25);
    }
  });

  test("a name the tool would refuse is refused in the worker, in words, before any command", async () => {
    const scope: SbxScope = { mark: MARK, root: null, template: null, loopback: new Map(), loopbackEver: new Map() };
    const rule = "a sandbox's name is lowercase letters, digits and single hyphens, begins and ends with a letter or digit, and is at most 63 characters";
    const bad = [`rm-${MARK}-rnr_w0rLRtOnszhbaJxh`, `rm-${MARK}-6f6e65-`, `rm-${MARK}-6F6E65`, `rm-${MARK}-6f--6e`, `rm-${MARK}-probe-1_a`, sandboxName(MARK, `rnr_${"a".repeat(26)}`)];
    for (const name of bad) {
      for (const args of [createArgs(shape, name), startArgs(name), ["rm", "--force", name], ["policy", "allow", "network", "--sandbox", name, "github.com"], ["policy", "log", name, "--json"], execArgs(name, "alive"), ["stop", name]]) {
        expect([args.slice(0, 2).join(" "), name, sbxRefusal(args, scope)]).toEqual([args.slice(0, 2).join(" "), name, rule]);
      }
    }
    // Every name the worker itself makes passes: a runner's, the tests', a template's.
    for (const name of [sandboxName(MARK, REPORTED[1]!), `rm-${MARK}-probe-1800000000000-a`, `rm-${MARK}-template-1800000000000`, `rm-${MARK}-${runnerRest(namedProbeId(1_800_000_000_000))}`]) {
      expect([name, SANDBOX_NAME.test(name), sbxRefusal(["rm", "--force", name], scope)]).toEqual([name, true, null]);
    }
    // The control's rule of a job's own sandbox (its validation before it is given a runner): allowed for the
    // port of its test's listener under the runner's name as it is now, and under no other form of it.
    const own = sandboxName(MARK, REPORTED[2]!);
    const testing: SbxScope = { ...scope, loopback: new Map([[own, new Set([40123])]]), loopbackEver: new Map([[own, new Set([40123])]]) };
    expect(sbxRefusal(["policy", "allow", "network", "--sandbox", own, "localhost:40123"], testing)).toBeNull();
    expect(sbxRefusal(ruleRemoval(own, "localhost:40123"), testing)).toBeNull();
    expect(sbxRefusal(["policy", "allow", "network", "--sandbox", own, "localhost:40124"], testing)).not.toBeNull();
    expect(sbxRefusal(["policy", "allow", "network", "--sandbox", `rm-${MARK}-${REPORTED[2]}`, "localhost:40123"], { ...testing, loopback: new Map([[`rm-${MARK}-${REPORTED[2]}`, new Set([40123])]]) })).toBe(rule);
    const mac = new FakeSbxMac();
    const log: string[] = [];
    const sbx = createSbx(mac, { path: mac.sbxPath, mark: MARK, log: (line) => log.push(line) });
    await expect(sbx.run(createArgs(shape, bad[0]!))).rejects.toThrow(rule);
    expect(log).toEqual([`Refused to run \`sbx create …\`: ${rule}.`]);
    expect(mac.sbxCalls).toEqual([]);
  });

  test("the scripted stand-in refuses what the tool was reported to refuse, in its words; and, as assumed, a hyphen at the end and capitals", async () => {
    const mac = new FakeSbxMac();
    const old = `rm-${MARK}-rnr_w0rLRtOnszhbaJxh`;
    for (const args of [createArgs(shape, old), makeArgs(shape, old, "/tmp/ws")]) {
      expect(await mac.run([mac.sbxPath, ...args])).toEqual({ exitCode: 1, stdout: "", stderr: `sandbox name cannot contain underscores: ${old}` });
    }
    // Not reported: assumed, and said to be in the words the stand-in prints.
    for (const name of [`rm-${MARK}-4e58-`, `rm-${MARK}-NX3u`, `rm-${MARK}-a--b`, `rm-${MARK}-${"a".repeat(52)}`]) {
      expect(await mac.run([mac.sbxPath, ...createArgs(shape, name)])).toMatchObject({ exitCode: 1, stderr: `(assumed, not reported) invalid sandbox name: ${name}` });
    }
    expect(mac.names()).toEqual([]);
    // The names reported accepted (a template's stand-in of 34 characters, and one made by hand).
    for (const name of ["rm-2904e8dc-template-1798815363162", "bench-shapes-1"]) expect((await mac.run([mac.sbxPath, ...createArgs(shape, name)])).exitCode).toBe(0);
  });

  test("a check names one stand-in exactly as a runner's sandbox is named, from an id with an underscore, capitals and a hyphen at its end", async () => {
    const { mac, check, method, advance } = await setUp();
    const id = namedProbeId(1_800_000_000_000);
    expect(id).toBe("rnr_Check_1800000000000-");
    expect([RUNNER_ID_PATTERN.test(id), NAMED_PROBE_ID.test(id), /^(?=.*_)(?=.*[A-Z])(?=.*[a-z]).*-$/.test(id.slice(4))]).toEqual([true, true, true]);
    // No runner of the server's has it: theirs are 16 characters after `rnr_`, this is 20 or more.
    expect(id.length - 4).toBeGreaterThan(16);
    const name = sandboxName(MARK, id);
    expect(name).toHaveLength(52);
    const measurement = await check();
    expect(measurement.hold).toBeNull();
    expect(measurement.lines.find((line) => line.what === "a sandbox named as a runner's is")).toEqual({ what: "a sandbox named as a runner's is", ok: true, observed: "made and removed (52 characters)" });
    // Made by the very command a runner's is made by, first of all, and gone before the test's two are made.
    const calls = mac.sbxArgs().filter((args) => ["create", "run", "rm"].includes(args[0]!)).map((args) => [args[0], args[0] === "rm" ? args[2] : args[args.indexOf("--name") + 1]]);
    expect(calls.slice(0, 4)).toEqual([["create", name], ["run", name], ["rm", name], ["create", `rm-${MARK}-probe-1800000000000-a`]]);
    expect(mac.sbxArgs().find((args) => args[0] === "create")).toEqual(createArgs(shape, name));
    expect(mac.sbxArgs().filter((args) => args[0] === "rm" && args[2] === name)).toHaveLength(1);
    // It is nobody's runner: not listed for the server, not counted against the limit.
    mac.sandboxes.set(name, { running: true, rules: new Set(), ws: null, cwd: undefined, hasRunner: false, listener: false, job: false, inner: null });
    expect(await method.list()).toEqual([]);
    // Left by a check that was cut short, it is a test's: young it stays, old it is removed by the sweep.
    await method.sweep!("start");
    expect(mac.names()).toEqual([name]);
    advance(6 * 60_000);
    await method.sweep!("start");
    expect(mac.names()).toEqual([]);
  });

  test("a tool that refuses the name holds the check at that stand-in, with the tool's own words: no job has to find it", async () => {
    const refusal = "sandbox name cannot contain underscores: (the name)";
    const { mac, check } = await setUp({}, (m) => (m.createFails = refusal));
    const measurement = await check();
    expect(measurement.hold).toMatchObject({ code: "separation_not_measured", note: "sandbox_not_made" });
    const line = measurement.lines.find((found) => found.what === "a sandbox named as a runner's is")!;
    expect(line.ok).toBe(false);
    expect(line.observed).toContain(`\`sbx create --no-input --no-progress --name ${sandboxName(MARK, namedProbeId(1_800_000_000_000))} `);
    expect(line.observed).toContain(`and on standard error: ${refusal}`);
    // Nothing of the test itself was made.
    expect(mac.sbxArgs().filter((args) => args[0] === "create")).toHaveLength(1);
  });

  test("a launch reaches the tool with a name it takes, for each of the reported ids; after a restart the sandbox is found by it", async () => {
    for (const id of SHAPES) {
      const { mac, method, check, context } = await setUp({}, (m) => (m.holdSessions = true));
      const measurement = await check();
      mac.sbxCalls.length = 0;
      const running = start(method, measurement, id);
      const name = sandboxName(MARK, id);
      await until(() => mac.sessions.has(name));
      expect(mac.sbxArgs().find((args) => args[0] === "create")).toEqual(createArgs(shape, name));
      // Every command of the launch named the sandbox the same way.
      for (const args of mac.sbxArgs()) expect(args.filter((arg) => arg.startsWith(`rm-${MARK}-`))).toEqual(args[0] === "ls" ? [] : [name]);
      // A new process: nothing remembered. The id comes from the name the tool lists.
      const again = createSbxMethod({ ...context, log: () => {} }, { lanAddress: () => FAKE_LAN });
      expect(await again.list()).toEqual([{ runnerId: id, containerId: name, state: "running", exitCode: null, hostLabel: null }]);
      expect(await again.list(id)).toHaveLength(1);
      expect(await again.list("rnr_another")).toEqual([]);
      mac.endSession(name);
      expect((await running).unready).toBeNull();
      expect(await again.remove(id)).toEqual({ removed: true });
      expect(mac.names()).toEqual([]);
    }
  });

  test("a sandbox refused for its name: the tool's own message is in this machine's log with the command, the server gets fixed words, and three of them hold the kind in words", async () => {
    const { mac, method, check, log } = await setUp();
    const measurement = await check();
    log.length = 0;
    // What the tool was reported to say to the first job's sandbox (the name there was the earlier scheme's).
    const refusal = "sandbox name cannot contain underscores: rm-2904e8dc-rnr_w0rLRtOnszhbaJxh";
    mac.createFails = refusal;
    for (const id of REPORTED) {
      expect((await start(method, measurement, id)).unready).toBe("the sandbox could not be made");
      const said = log.at(-1)!;
      expect(said).toContain(`rm-${id}: the sandbox could not be made (the sandbox could not be made: \`sbx create --no-input --no-progress --name ${sandboxName(MARK, id)} `);
      expect(said).toContain(`exited 1; it printed: (nothing); and on standard error: ${refusal}`);
    }
    const [offered] = (await method.offerings({} as never))!;
    expect(offered!.evidence).toMatchObject({ hold: "launches_failing", hold_detail: "launches_failing" });
    expect(log.at(-1)).toBe(
      "Engine runners (sbx-sandbox) are held (launches_failing): Three launches of an engine runner in a row failed on the host. On the host: `running-man-worker service logs` says what the last one met. Once it is put right, `running-man-worker check`. Observed: Several launches in a row failed on this host. 3 launches in a row failed",
    );
    // An id too long for a name is refused before any command, in fixed words.
    mac.createFails = null;
    mac.sbxCalls.length = 0;
    expect((await start(method, measurement, `rnr_${"a".repeat(26)}`)).unready).toBe("the runner's id gives no name a sandbox may have");
    expect(mac.sbxArgs().filter((args) => args[0] !== "ls")).toEqual([]);
  });
});

describe("a job's allow list in as few commands as the tool takes (issue #324)", () => {
  const template = "running-man-runner:2.330.0";
  // The list written out by name (`--wildcards none`): 171 names and no pattern, so that it takes several commands.
  const withTemplate: Partial<SbxConfig> = { template, templateRunner: { version: "2.330.0", sha256: "a".repeat(64) }, wildcards: "none" };
  const up = (prepare: (mac: FakeSbxMac) => void = () => {}) =>
    setUp(withTemplate, (m) => {
      m.templates = [{ name: template }];
      prepare(m);
    });
  const scope = { mark: MARK, root: null, template: null, loopback: new Map<string, Set<number>>(), loopbackEver: new Map<string, Set<number>>() };
  const ours = sandboxName(MARK, RUNNER);
  const several = (mac: FakeSbxMac) => mac.sbxArgs().filter((args) => args[1] === "allow" && args[5]!.includes(","));
  const REFUSED_LINE = /the tool did not take several names of the allow list in one command/;

  test("the command: one argument with commas, each part a name of the list by itself; nothing else passes the guard", () => {
    expect(allowArgs(ours, ["github.com", "api.github.com"])).toEqual(["policy", "allow", "network", "--sandbox", ours, "github.com,api.github.com"]);
    expect(allowArgs(ours, ["github.com"])).toEqual(["policy", "allow", "network", "--sandbox", ours, "github.com"]);
    const guard = (target: string, at = ours) => sbxRefusal(["policy", "allow", "network", "--sandbox", at, target], scope);
    // The names of the default list in one command, and the list that is written out by name in chunks.
    for (const list of [allowList(config(new FakeSbxMac())).filter((entry) => !entry.includes("*")), allowList(config(new FakeSbxMac(), { wildcards: "none" }))]) {
      for (let at = 0; at < list.length; at += ALLOW_CHUNK) expect(guard(list.slice(at, at + ALLOW_CHUNK).join(","))).toBeNull();
    }
    // A pattern of the list: by itself, and never as one of several — whether the tool takes one there is not known.
    for (const pattern of PATTERNS) {
      expect(guard(pattern)).toBeNull();
      for (const target of [`github.com,${pattern}`, `${pattern},github.com`, PATTERNS.join(",")]) expect(guard(target)).toBe("a pattern is allowed by a command of its own, never as one of several");
    }
    for (const target of [
      "github.com, api.github.com", // a space
      "github.com,,api.github.com", // an empty part
      ",github.com",
      "github.com,",
      "github.com,*", // a pattern that is not this release's
      "github.com,*.example.com",
      "github.com,localhost",
      "github.com,localhost:40123", // the host's loopback is never one of several
      "localhost:40123,github.com",
      "github.com,10.0.0.1",
      "github.com,10.0.0.0/8",
      "github.com,printer.local",
      "github.com,GitHub.com",
      "github.com,github.com", // a name twice
      "github.com;api.github.com",
      "github.com,--sandbox",
    ]) {
      expect([target, guard(target) !== null]).toEqual([target, true]);
    }
    // No more than a chunk in one command; and never for a sandbox that is not this host's.
    const many = Array.from({ length: ALLOW_CHUNK + 1 }, (_, number) => `n${number}.example.com`);
    expect(guard(many.slice(0, ALLOW_CHUNK).join(","))).toBeNull();
    expect(guard(many.join(","))).toBe(`at most ${ALLOW_CHUNK} names of the allow list in one command`);
    expect(guard("github.com,api.github.com", "somebody-elses")).toBe("a rule for a sandbox that is not this host's");
    // With a listener open for this sandbox, its port is still allowed only by a command of its own.
    const testing = { ...scope, loopback: new Map([[ours, new Set([40123])]]), loopbackEver: new Map([[ours, new Set([40123])]]) };
    expect(sbxRefusal(["policy", "allow", "network", "--sandbox", ours, "localhost:40123"], testing)).toBeNull();
    expect(sbxRefusal(["policy", "allow", "network", "--sandbox", ours, "localhost:40123,github.com"], testing)).not.toBeNull();
    // Asked about and taken away one at a time, always: never a list.
    expect(sbxRefusal(["policy", "check", "network", "--sandbox", ours, "github.com,api.github.com", "--json"], scope)).not.toBeNull();
    expect(sbxRefusal(ruleRemoval(ours, "github.com,api.github.com"), scope)).not.toBeNull();
    expect(ALLOW_CHUNK).toBe(40);
  });

  test("a job: the whole list in five commands, each asked about by its last name; the same names allowed whether the tool keeps a rule for each or one for all", async () => {
    for (const kept of ["several", "one"] as const) {
      const { mac, method, check, launchMeasure, log } = await up((m) => (m.commaList = kept));
      expect((await check()).hold).toBeNull();
      mac.sbxCalls.length = 0;
      mac.allowCommands.length = 0;
      mac.holdSessions = true;
      const running = start(method, await launchMeasure());
      await until(() => mac.sessions.size === 1);
      const list = allowList(config(mac, withTemplate));
      expect(list).toHaveLength(171);
      // The control's rule by itself, then forty four times, and 11.
      expect(chunksOf(list.length)).toEqual([40, 40, 40, 40, 11]);
      expect(mac.allowCommands.map((names) => names.length)).toEqual([1, ...chunksOf(list.length)]);
      expect(mac.allowCommands.slice(1).flat()).toEqual(list);
      expect(mac.allowCommands[0]![0]).toMatch(/^localhost:\d+$/);
      // Every name of the list is allowed — each asked of the tool by itself here — and nothing else is.
      expect([...mac.sandboxes.get(ours)!.rules].sort()).toEqual([...list].sort());
      const sbx = createSbx(mac, { path: mac.sbxPath, mark: MARK });
      for (const allowed of list.filter((entry) => !entry.includes("*"))) expect([allowed, parseAllowed(await sbx.run(["policy", "check", "network", "--sandbox", ours, allowed, "--json"]))]).toEqual([allowed, true]);
      expect(parseAllowed(await sbx.run(["policy", "check", "network", "--sandbox", ours, "example.com", "--json"]))).toBe(false);
      // How the tool lists them: 171 entries, or five that hold 40, 40, 40, 40 and 11 names. The reading of the policy is the same.
      const listed = (JSON.parse((await mac.run([mac.sbxPath, "policy", "ls", "--format", "json"])).stdout).rules as Array<{ resources: string[] }>).slice(3);
      expect(listed.map((entry) => entry.resources.length)).toEqual(kept === "one" ? chunksOf(list.length) : list.map(() => 1));
      expect(readPolicy((await mac.run([mac.sbxPath, "policy", "ls", "--format", "json"])).stdout, MARK)).toMatchObject({ denies: true, foreign: 0, unread: 0 });
      expect((await launchMeasure()).hold).toBeNull();
      expect(log.some((line) => REFUSED_LINE.test(line))).toBe(false);
      expect(log.some((line) => line.endsWith(`sandbox step: 171 of 171 allowed name(s), 10 command(s), 0.0 s`))).toBe(true);
      // Nothing of the list is ever taken away by name: the rules go with the sandbox, whichever way they are kept.
      expect(mac.sbxArgs().filter((args) => args[1] === "rm").map((args) => args[6])).toEqual([mac.allowCommands[0]![0]!]);
      mac.endSession(ours);
      expect((await running).unready).toBeNull();
      expect((await method.remove(RUNNER)).removed).toBe(true);
      expect(mac.names()).toEqual([]);
      expect((JSON.parse((await mac.run([mac.sbxPath, "policy", "ls", "--format", "json"])).stdout).rules as unknown[]).length).toBe(3);
    }
  });

  test("a tool that refuses several names in one command: said once with the command and how it ended, one name to a command for that launch, and not tried again by the next", async () => {
    const { mac, method, launchMeasure, check, log } = await up();
    expect((await check()).hold).toBeNull();
    // From here on the tool refuses a comma (as if the check had been made by an earlier version of it).
    mac.commaList = "refused";
    const list = allowList(config(mac, withTemplate));
    log.length = 0;
    mac.sbxCalls.length = 0;
    mac.allowCommands.length = 0;
    expect((await start(method, await launchMeasure(), "rnr_a")).unready).toBeNull();
    // One command with several names was tried, and refused; then every name by itself — the whole list is there.
    expect(several(mac)).toHaveLength(1);
    expect(mac.allowCommands.map((names) => names.length)).toEqual([1, ...list.map(() => 1)]);
    expect(mac.allowCommands.slice(1).flat()).toEqual(list);
    const said = log.filter((line) => REFUSED_LINE.test(line));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("Please report it with exactly this: the tool refused it: `sbx policy allow network --sandbox ");
    expect(said[0]).toContain(`${list[0]},…,${list[ALLOW_CHUNK - 1]}\` exited 1; it printed: (nothing); and on standard error: (assumed, not reported) error: invalid resource`);
    expect(said[0]).toContain(`(${ALLOW_CHUNK} names in that one argument, with a comma between them and no space)`);
    expect(said[0]!.length).toBeLessThan(1500);
    expect(log.some((line) => line.endsWith(`sandbox step: 171 of 171 allowed name(s), 172 command(s), 0.0 s`))).toBe(true);
    // The next launch of this worker does not try the form again, and says nothing more of it.
    await method.remove("rnr_a");
    log.length = 0;
    mac.sbxCalls.length = 0;
    mac.allowCommands.length = 0;
    expect((await start(method, await launchMeasure(), "rnr_b")).unready).toBeNull();
    expect(several(mac)).toEqual([]);
    expect(mac.allowCommands.slice(1).flat()).toEqual(list);
    expect(log.some((line) => REFUSED_LINE.test(line))).toBe(false);
    expect(log.some((line) => line.endsWith(`sandbox step: 171 of 171 allowed name(s), 171 command(s), 0.0 s`))).toBe(true);
  });

  test("a tool that says yes to several names and allowed only the first, or kept the text as one name: found by asking, not by the outgoing test; every name is then made by itself", async () => {
    for (const kept of ["first", "literal"] as const) {
      const { mac, method, launchMeasure, check, log } = await up();
      expect((await check()).hold).toBeNull();
      mac.commaList = kept;
      const list = allowList(config(mac, withTemplate));
      log.length = 0;
      expect((await start(method, await launchMeasure())).unready).toBeNull();
      const rules = mac.sandboxes.get(ours)!.rules;
      for (const allowed of list) expect([allowed, rules.has(allowed)]).toEqual([allowed, true]);
      const said = log.filter((line) => REFUSED_LINE.test(line));
      expect(said).toHaveLength(1);
      expect(said[0]).toContain("exited 0; it printed: Added rule");
      expect(said[0]).toContain(`and then said that the last name of it is not allowed: \`sbx policy check network --sandbox ${ours} ${list[ALLOW_CHUNK - 1]} --json\` exited 1`);
    }
  });

  test("a name the tool takes neither way fails the launch as before, and says nothing about the form", async () => {
    const { mac, method, launchMeasure, check, log } = await up();
    expect((await check()).hold).toBeNull();
    mac.allowFails = "api.github.com";
    log.length = 0;
    expect((await start(method, await launchMeasure(), "rnr_a")).unready).toBe("a name of the allow list could not be allowed for the sandbox");
    expect(log.some((line) => REFUSED_LINE.test(line))).toBe(false);
    // Nothing was remembered: with the cause gone, the next launch makes its list in five commands again.
    mac.allowFails = null;
    await method.remove("rnr_a");
    mac.sbxCalls.length = 0;
    expect((await start(method, await launchMeasure(), "rnr_b")).unready).toBeNull();
    expect(several(mac)).toHaveLength(5);
  });

  test("a full check tries the form on a stand-in and says what it found in a line of its own; refused holds nothing, and is what the worker then knows", async () => {
    const { mac, method, check, launchMeasure, log, byHand } = await up();
    const WHAT = "a job's allow list is made with several names in one command";
    const first = await check();
    expect(first.hold).toBeNull();
    // The stand-in was given `github.com` for the outgoing test already: the other 170 names, in five commands, each asked about.
    expect(first.lines.find((line) => line.what === WHAT)).toEqual({ what: WHAT, ok: true, observed: "170 names in 10 commands, each command asked about afterwards" });
    expect(mac.names()).toEqual([]);
    // A tool that refuses it: the check says so, with what to send; nothing is held; nothing is made one by one for a stand-in.
    mac.commaList = "refused";
    await byHand();
    log.length = 0;
    mac.allowCommands.length = 0;
    const second = await check();
    expect(second.hold).toBeNull();
    const line = second.lines.find((entry) => entry.what === WHAT)!;
    expect(line.ok).toBe(false);
    expect(line.observed).toContain("not taken by the tool, so each name is allowed by a command of its own: a launch is slower, and nothing is held for it. This release does not know that answer. Please report it with exactly this: the tool refused it: `sbx policy allow network --sandbox ");
    expect(mac.allowCommands.every((names) => names.length === 1)).toBe(true);
    expect(mac.allowCommands.length).toBeLessThan(6);
    expect(log.filter((entry) => REFUSED_LINE.test(entry))).toHaveLength(1);
    // The launch after it goes straight to one name for each command.
    mac.sbxCalls.length = 0;
    expect((await start(method, await launchMeasure(), "rnr_a")).unready).toBeNull();
    expect(several(mac)).toEqual([]);
    await method.remove("rnr_a");
    // And a later full check that finds the form taken is what the worker knows from then on.
    mac.commaList = "several";
    await byHand();
    expect((await check()).lines.find((entry) => entry.what === WHAT)!.ok).toBe(true);
    mac.sbxCalls.length = 0;
    expect((await start(method, await launchMeasure(), "rnr_b")).unready).toBeNull();
    expect(several(mac)).toHaveLength(5);
  });

  test("the default list: each of its two patterns by a command of its own, first; its 25 names in one command — whichever way the tool keeps them", async () => {
    const byDefault: Partial<SbxConfig> = { template, templateRunner: { version: "2.330.0", sha256: "a".repeat(64) } };
    for (const kept of ["several", "one", "refused"] as const) {
      const { mac, method, check, launchMeasure, log } = await setUp(byDefault, (m) => {
        m.templates = [{ name: template }];
        m.commaList = kept;
      });
      const checked = await check();
      expect(checked.hold).toBeNull();
      expect(checked.lines.find((line) => line.what === "the tool takes the patterns of a job's allow list")).toEqual({ what: "the tool takes the patterns of a job's allow list", ok: true, observed: "*.actions.githubusercontent.com, *.blob.core.windows.net: each by a command of its own" });
      // The stand-in was given `github.com` already: the other 24 names in one command, asked about once.
      if (kept !== "refused") expect(checked.lines.find((line) => line.what === "a job's allow list is made with several names in one command")!.observed).toBe("24 names in 2 commands, each command asked about afterwards");
      mac.sbxCalls.length = 0;
      mac.allowCommands.length = 0;
      log.length = 0;
      expect((await start(method, await launchMeasure())).unready).toBeNull();
      const list = allowList(config(mac, byDefault));
      expect(list).toHaveLength(27);
      // The control's rule; the two patterns; then the names — in one command, or one each where the tool refuses several.
      expect(mac.allowCommands.slice(1, 3)).toEqual(PATTERNS.map((pattern) => [pattern]));
      expect(mac.allowCommands.slice(3).map((names) => names.length)).toEqual(kept === "refused" ? Array.from({ length: 25 }, () => 1) : [25]);
      expect(mac.allowCommands.slice(1).flat()).toEqual(asSent(list));
      // No command ever carries a pattern beside anything else.
      for (const names of mac.allowCommands) if (names.some((entry) => entry.includes("*"))) expect(names).toHaveLength(1);
      expect([...mac.sandboxes.get(ours)!.rules].sort()).toEqual([...list].sort());
      expect(log.some((line) => line.endsWith(`sandbox step: 27 of 27 allowed name(s), ${kept === "refused" ? 27 : 4} command(s), 0.0 s`))).toBe(true);
    }
  });

  test("a tool that does not take the storage pattern: the launch fails at once with the tool's own words, and a full check says so in a line of its own", async () => {
    const byDefault: Partial<SbxConfig> = { template, templateRunner: { version: "2.330.0", sha256: "a".repeat(64) } };
    const { mac, method, check, launchMeasure, log, byHand } = await setUp(byDefault, (m) => (m.templates = [{ name: template }]));
    expect((await check()).hold).toBeNull();
    // NOT SEEN on a real tool either way: only `*.actions.githubusercontent.com` was reported accepted.
    mac.allowFails = "*.blob.core.windows.net";
    log.length = 0;
    mac.allowCommands.length = 0;
    expect((await start(method, await launchMeasure(), "rnr_a")).unready).toBe("a name of the allow list could not be allowed for the sandbox");
    // It stopped at the pattern: nothing of the list after it was sent, and the log has the pattern and what the tool said.
    expect(mac.allowCommands.slice(1)).toEqual([["*.actions.githubusercontent.com"]]);
    expect(log.some((line) => line.includes("*.blob.core.windows.net") && line.includes("cannot allow *.blob.core.windows.net"))).toBe(true);
    expect(log.some((line) => REFUSED_LINE.test(line))).toBe(false);
    await method.remove("rnr_a");
    // A full check finds it before a job does, and says what every launch will meet and the way out.
    await byHand();
    const line = (await check()).lines.find((entry) => entry.what === "the tool takes the patterns of a job's allow list")!;
    expect(line.ok).toBe(false);
    expect(line.observed).toContain("`*.blob.core.windows.net` was not taken: ");
    expect(line.observed).toContain("cannot allow *.blob.core.windows.net");
    expect(line.observed).toContain("Every launch fails at it, with these words, until the tool takes it: `engine sbx enable --wildcards none` lists names in its place.");
  });

  test("allowNames: two names or fewer are a command each; a stop ends it; one rule that holds several names is not taken apart by the worker", async () => {
    const mac = new FakeSbxMac();
    mac.commaList = "one";
    const sbx = createSbx(mac, { path: mac.sbxPath, mark: MARK });
    await mac.run([mac.sbxPath, ...createArgs({ cpus: 2, memoryMb: 4096, template: null }, ours)]);
    const memory = { refused: null };
    expect(await allowNames(sbx, ours, ["github.com", "api.github.com"], memory)).toEqual({ done: 2, commands: 2, failed: null, refusedNow: null, stopped: false });
    expect(await allowNames(sbx, ours, ["ghcr.io", "pypi.org", "crates.io"], memory)).toEqual({ done: 3, commands: 2, failed: null, refusedNow: null, stopped: false });
    expect(mac.allowCommands).toEqual([["github.com"], ["api.github.com"], ["ghcr.io", "pypi.org", "crates.io"]]);
    const stop = new AbortController();
    stop.abort();
    expect(await allowNames(sbx, ours, ["registry.npmjs.org", "proxy.golang.org", "sum.golang.org"], memory, { stopped: stop.signal })).toMatchObject({ done: 0, commands: 0, stopped: true });
    // What this stand-in ASSUMES of a tool that keeps one rule for several names: one of them cannot be taken away
    // by itself. Nothing in the worker asks for that — a name allowed among several is never taken away by name.
    expect((await sbx.run(ruleRemoval(ours, "pypi.org"))).exitCode).toBe(1);
    expect((await sbx.run(ruleRemoval(ours, "github.com"))).exitCode).toBe(0);
  });
});
