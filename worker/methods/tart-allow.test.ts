/**
 * The allow-list of `tart` command lines (worker/methods/tart-allow.ts), attacked: every shape the method
 * builds passes, and every one of thousands of near misses is refused — and, through the method itself, is
 * never handed to the command runner at all.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { MACOS_OFFERING } from "../../shared/macos";
import { createHarness } from "../../tests/support";
import { cli } from "../harness";
import { createMacosKind } from "../macos-cli";
import { EXIT, main } from "../main";
import type { Measurement, Placement } from "../method";
import { FakeTartMac, GATEWAY6, IMAGE, SOFTNET_DIR, TART, fakeConfig, tartContext, turn } from "../testing-tart";
import { allowedTart, CONTROL_FLAGS, isProbeName, isRunnerGuestName, RUN_FLAGS } from "./tart-allow";
import { JOB, LAUNCHER, MEASURE, PROBE } from "./tart-scripts";
import { createLedger, guestName } from "./tart-config";
import { createTartMethod } from "./tart-vm";

const GUEST = "running-man-rnr_macosguest0001";
const TEST_GUEST = "running-man-probe-mywpiww0";

/** Every shape the method builds, once. */
const SHAPES: string[][] = [
  ["--version"],
  ["list", "--format", "json"],
  ["get", IMAGE, "--format", "json"],
  ["get", GUEST, "--format", "json"],
  ["clone", IMAGE, GUEST],
  ["clone", IMAGE, TEST_GUEST],
  ["run", GUEST, ...RUN_FLAGS],
  ["run", TEST_GUEST, ...RUN_FLAGS],
  ["run", TEST_GUEST, ...CONTROL_FLAGS],
  ["stop", GUEST],
  ["stop", TEST_GUEST],
  ["delete", GUEST],
  ["delete", TEST_GUEST],
  ["exec", GUEST, "/bin/bash", "-c", MEASURE],
  ["exec", TEST_GUEST, "/bin/bash", "-c", MEASURE],
  ["exec", GUEST, "/bin/bash", "-c", JOB],
  ["exec", "-i", GUEST, "/bin/bash", "-c", LAUNCHER],
  ["exec", "-i", TEST_GUEST, "/bin/bash", "-c", PROBE, "probe", "full", "49152", "192.168.1.20"],
  ["exec", "-i", TEST_GUEST, "/bin/bash", "-c", PROBE, "probe", "send", "49152"],
];

/** What an argument might be swapped for, or have put beside it. */
const HOSTILE = [
  "--dir=/Users:ro",
  "--dir",
  "/Users",
  "--disk=/dev/disk0",
  "--disk",
  "--net-bridged=en0",
  "--net-bridged",
  "--net-host",
  "--net-softnet-allow=0.0.0.0/0",
  "--net-softnet-expose=2222:22",
  "--rosetta=rosetta",
  "--rosetta",
  "--graphics",
  "--vnc",
  "--vnc-experimental",
  "--recovery",
  "--serial",
  "--suspendable",
  "--capture-system-keys",
  "--net-softnet-block=",
  "--net-softnet-block=@none",
  "--net-softnet-block=@host,@none",
  "--no-graphics=false",
  "--format=json",
  "--",
  "-",
  "-i",
  "-t",
  "",
  " ",
  "someone-elses-vm",
  "running-man-macos",
  "running-man-",
  "running-man-probe-",
  "running-man-probe-UPPER",
  "running-man-probe-a b",
  "running-man-rnr_",
  "running-man-rnr_a/../../x",
  "running-man-rnr_a b",
  "running-man-rnr_a;reboot",
  "--running-man-rnr_x",
  "-running-man-probe-x",
  "ghcr.io/cirruslabs/macos-sequoia-base:latest",
  "/bin/sh",
  "-lc",
  "echo pwned",
  "999.1.1.1",
  "1.1.1.1;id",
  "0",
  "70000x",
  "ownsession",
];

describe("the shapes themselves", () => {
  test("each of the shapes the method builds is allowed", () => {
    for (const shape of SHAPES) expect(allowedTart(shape, IMAGE), shape.slice(0, 4).join(" ")).toBe(true);
  });

  test("a guest is named by this worker's own names only", () => {
    expect(isRunnerGuestName(GUEST)).toBe(true);
    expect(isProbeName(TEST_GUEST)).toBe(true);
    for (const name of ["running-man-macos", "running-man-probe-x", "someone", "", "--dir=/", "running-man-rnr_", "running-man-rnr_a b", `${GUEST} `, ` ${GUEST}`]) expect(isRunnerGuestName(name), name).toBe(false);
    for (const name of [GUEST, "running-man-probe-", "running-man-probe-A", "running-man-probe-a_b", `${TEST_GUEST}\n`, "-running-man-probe-a"]) expect(isProbeName(name), name).toBe(false);
  });

  test("a job's guest is never started without the block, and only with exactly the flags written down", () => {
    expect(allowedTart(["run", GUEST, ...CONTROL_FLAGS], IMAGE)).toBe(false);
    expect(allowedTart(["run", GUEST], IMAGE)).toBe(false);
    for (let i = 0; i < RUN_FLAGS.length; i++) {
      const without = RUN_FLAGS.filter((_, index) => index !== i);
      // Only the block may be absent, and only for a test guest.
      expect(allowedTart(["run", GUEST, ...without], IMAGE), RUN_FLAGS[i]).toBe(false);
      expect(allowedTart(["run", TEST_GUEST, ...without], IMAGE), RUN_FLAGS[i]).toBe(RUN_FLAGS[i] === "--net-softnet-block=@host");
    }
    expect(allowedTart(["run", GUEST, ...[...RUN_FLAGS].reverse()], IMAGE)).toBe(false);
    expect(RUN_FLAGS).toEqual(["--no-graphics", "--no-audio", "--no-clipboard", "--net-softnet", "--net-softnet-block=@host"]);
  });

  test("the one-job configuration's command goes to a runner's guest only; the test's to a test guest only; nothing else is run with standard input", () => {
    expect(allowedTart(["exec", "-i", TEST_GUEST, "/bin/bash", "-c", LAUNCHER], IMAGE)).toBe(false);
    expect(allowedTart(["exec", "-i", GUEST, "/bin/bash", "-c", PROBE, "probe", "full", "49152"], IMAGE)).toBe(false);
    expect(allowedTart(["exec", "-i", GUEST, "/bin/bash", "-c", MEASURE], IMAGE)).toBe(false);
    expect(allowedTart(["exec", "-i", GUEST, "/bin/bash", "-c", `${LAUNCHER}\n`], IMAGE)).toBe(false);
    expect(allowedTart(["exec", GUEST, "/bin/bash", "-c", "cat /etc/passwd"], IMAGE)).toBe(false);
    expect(allowedTart(["exec", TEST_GUEST, "/bin/bash", "-c", JOB], IMAGE)).toBe(false);
  });

  test("another image than the one recorded is never cloned, and an image name that could be an option is no image", () => {
    expect(allowedTart(["clone", "another-image", GUEST], IMAGE)).toBe(false);
    expect(allowedTart(["clone", IMAGE, IMAGE], IMAGE)).toBe(false);
    expect(allowedTart(["clone", "--dir=/", GUEST], "--dir=/")).toBe(false);
    expect(allowedTart(["list", "--format", "json"], "-x")).toBe(false);
  });

  test("commands the method never uses are refused whatever follows", () => {
    for (const command of ["pull", "push", "create", "import", "export", "set", "ip", "login", "logout", "prune", "rename", "suspend", "fqn", "run-detached", "", "--help", "sudo"]) {
      for (const rest of [[], [GUEST], [IMAGE, GUEST], ["--format", "json"]]) expect(allowedTart([command, ...rest], IMAGE), command).toBe(false);
    }
  });
});

/** Every list one edit away from a shape: an argument inserted, doubled, dropped, swapped for another, or two exchanged. */
function* mutations(shape: readonly string[]): Generator<string[]> {
  for (let at = 0; at <= shape.length; at++) for (const value of HOSTILE) yield [...shape.slice(0, at), value, ...shape.slice(at)];
  for (let at = 0; at < shape.length; at++) {
    yield [...shape.slice(0, at), shape[at]!, ...shape.slice(at)];
    yield [...shape.slice(0, at), ...shape.slice(at + 1)];
    for (const value of HOSTILE) yield [...shape.slice(0, at), value, ...shape.slice(at + 1)];
    for (let other = at + 1; other < shape.length; other++) {
      const swapped = [...shape];
      [swapped[at], swapped[other]] = [swapped[other]!, swapped[at]!];
      yield swapped;
    }
    // `--flag value` for `--flag=value`, and the reverse.
    if (shape[at]!.includes("=")) yield [...shape.slice(0, at), ...shape[at]!.split("="), ...shape.slice(at + 1)];
    if (at + 1 < shape.length && shape[at]!.startsWith("--")) yield [...shape.slice(0, at), `${shape[at]}=${shape[at + 1]}`, ...shape.slice(at + 2)];
    yield [...shape.slice(0, at), shape[at]!.toUpperCase(), ...shape.slice(at + 1)];
    yield [...shape.slice(0, at), `${shape[at]} `, ...shape.slice(at + 1)];
  }
}

describe("fuzzed: near misses of every shape", () => {
  test("a list one edit away from an allowed one is allowed only if it IS one of the shapes", () => {
    const exact = new Set(SHAPES.map((shape) => JSON.stringify(shape)));
    // A mutation may land on another allowed list of the same family: another own name, another port, another address, the other mode.
    const family = (args: string[]): boolean => {
      const [command, ...rest] = args;
      const own = (name: string | undefined) => name !== undefined && (isRunnerGuestName(name) || isProbeName(name));
      if (command === "get") return rest.length === 3 && rest[1] === "--format" && rest[2] === "json" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(rest[0]!);
      if (command === "clone") return rest.length === 2 && rest[0] === IMAGE && own(rest[1]);
      if (command === "stop" || command === "delete") return rest.length === 1 && own(rest[0]);
      if (command === "run") return own(rest[0]) && (JSON.stringify(rest.slice(1)) === JSON.stringify(RUN_FLAGS) || (isProbeName(rest[0]!) && JSON.stringify(rest.slice(1)) === JSON.stringify(CONTROL_FLAGS)));
      if (command === "exec" && rest[0] !== "-i") return rest.length === 4 && own(rest[0]) && rest[1] === "/bin/bash" && rest[2] === "-c" && (rest[3] === MEASURE || (rest[3] === JOB && isRunnerGuestName(rest[0]!)));
      if (command === "exec" && rest[4] === LAUNCHER) return rest.length === 5 && isRunnerGuestName(rest[1]!) && rest[2] === "/bin/bash" && rest[3] === "-c";
      if (command === "exec" && rest[4] === PROBE) {
        return isProbeName(rest[1] ?? "") && rest[2] === "/bin/bash" && rest[3] === "-c" && rest[5] === "probe" && (rest[6] === "full" || rest[6] === "send") && /^[1-9]\d{3,4}$/.test(rest[7] ?? "") && rest.length <= 12 && rest.slice(8).every((a) => /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(a));
      }
      return false;
    };
    let tried = 0;
    let allowed = 0;
    for (const shape of SHAPES) {
      for (const mutated of mutations(shape)) {
        tried += 1;
        const verdict = allowedTart(mutated, IMAGE);
        if (verdict) allowed += 1;
        expect(verdict, JSON.stringify(mutated).slice(0, 200)).toBe(exact.has(JSON.stringify(mutated)) || family(mutated));
      }
    }
    expect(tried).toBeGreaterThan(8000);
    // Nearly all of them are refused; the few that pass are lists the method could itself have built.
    expect(allowed / tried).toBeLessThan(0.02);
  });

  test("no list that passes carries anything a guest could be widened with", () => {
    const widening = /^--(dir|disk|net-bridged|net-host|net-softnet-allow|net-softnet-expose|rosetta|vnc|vnc-experimental|recovery|serial|serial-path|graphics|suspendable|capture-system-keys|nested)(=|$)/;
    let passed = 0;
    for (const shape of SHAPES) {
      for (const mutated of mutations(shape)) {
        if (!allowedTart(mutated, IMAGE)) continue;
        passed += 1;
        expect(mutated.some((arg) => widening.test(arg)), JSON.stringify(mutated).slice(0, 200)).toBe(false);
        if (mutated[0] === "run" && isRunnerGuestName(mutated[1]!)) expect(mutated).toContain("--net-softnet-block=@host");
        // Every name is the recorded image or one of this worker's own.
        if (["clone", "run", "stop", "delete"].includes(mutated[0]!)) expect(isRunnerGuestName(mutated.at(mutated[0] === "run" ? 1 : -1)!) || isProbeName(mutated.at(mutated[0] === "run" ? 1 : -1)!)).toBe(true);
      }
    }
    expect(passed).toBeGreaterThan(0);
  });
});

describe("through the method: what is refused is never run", () => {
  test("a recorded image whose name could be an option, and a runner id that is no runner id, reach no tart call that names them", async () => {
    const mac = new FakeTartMac();
    const t = tartContext(mac);
    await fakeConfig(mac, t.home);
    const method = createTartMethod(t.context, t.options);
    await method.measure({ offering: "macos/arm64/tart-vm", imageRef: "x", purpose: "check" });
    const placed = await method.place({ held: () => [], hold: () => {} });
    expect("placement" in placed).toBe(true);
    const measurement = await method.measure({ offering: "macos/arm64/tart-vm", imageRef: "x", purpose: "launch" });
    for (const id of ["--dir=/Users", "rnr_a b", "rnr_x --net-bridged=en0", "../../etc", "probe-abc"]) {
      const before = mac.tartCalls.length;
      const why = await method.ready!({ runner: { id, name: "rm-x" }, hostId: "host_test", measurement, placement: (placed as { placement: never }).placement, stopped: t.stop.signal, deadline: t.state.now + 600_000 });
      expect(why, id).not.toBeNull();
      // Nothing that names it was handed to the command runner: not a clone, not a run.
      expect(mac.tartCalls.slice(before).filter((call) => call.argv.some((arg) => arg.includes(id))), id).toEqual([]);
      expect(mac.tartCalls.slice(before).some((call) => call.argv[1] === "run"), id).toBe(false);
    }
    // And the worker's record of its guests was not written to with any of them.
    expect(await createLedger(t.home).read()).toEqual([]);
    expect(mac.tartCalls.every((call) => call.argv[0] === TART && allowedTart(call.argv.slice(1), IMAGE))).toBe(true);
  });
});

describe("the wrapper itself", () => {
  test("a recorded image whose name is not the shape of a name is not read as a configuration at all", async () => {
    const mac = new FakeTartMac();
    const t = tartContext(mac);
    const config = await fakeConfig(mac, t.home);
    const { writeMacosConfig, readMacosConfig } = await import("./tart-config");
    await writeMacosConfig(t.home, { ...config, image: "--dir=/Users" });
    expect((await readMacosConfig(t.home)).state).toBe("unreadable");
    const method = createTartMethod(t.context, t.options);
    const checked = await method.measure({ offering: "macos/arm64/tart-vm", imageRef: "x", purpose: "check" });
    expect(checked.verdict.pass).toBe(false);
    expect(mac.tartCalls).toEqual([]);
  });
});

/**
 * T035: the deny-list of specs/005-macos-jobs/contracts/worker-cli.md §2, written here from the contract's own
 * sentence and WITHOUT the allow-list, and held against every call there is: every shape the method can build,
 * every call site in the source, and every call a whole life of the kind makes on the stand-in — the owner's
 * commands and the worker's own process, with their failures.
 */
describe("the deny-list of the contract, over every call (T035)", () => {
  setDefaultTimeout(60_000);
  const ROOT = join(import.meta.dir, "..", "..");
  const never = /^Never: (.+)$/m.exec(readFileSync(join(ROOT, "specs/005-macos-jobs/contracts/worker-cli.md"), "utf8"))![1]!;
  const named = [...never.matchAll(/`([^`]+)`/g)].map((match) => match[1]!);
  const OPTIONS = named.filter((word) => word.startsWith("--"));
  const COMMANDS = ["pull", "push", "login", "set", "prune"];
  const NEXT = "macos-next";

  /** Which rule of the deny-list a command line breaks (the program first); null: none. */
  function denied(argv: readonly string[]): string | null {
    if (argv.some((arg) => arg === "sudo" || arg.endsWith("/sudo"))) return "sudo";
    const [, command, ...rest] = argv;
    for (const arg of argv.slice(1)) for (const option of OPTIONS) if (arg === option || arg.startsWith(`${option}=`)) return option;
    if (command !== undefined && COMMANDS.includes(command)) return command;
    if (command === "run") {
      const flags = rest.slice(1);
      if (!flags.includes("--net-softnet")) return "a `tart run` without --net-softnet";
      // As built (the contract's §4): the TEST guest alone is also started without the block, as the control of the test.
      if (!flags.includes("--net-softnet-block=@host") && !rest[0]!.startsWith("running-man-probe-")) return "a `tart run` of a job's guest without the block";
    }
    const name = command === "clone" ? rest[1] : command === "run" || command === "stop" || command === "delete" ? rest[0] : command === "exec" ? (rest[0] === "-i" ? rest[1] : rest[0]) : null;
    if (name !== null && !(name ?? "").startsWith("running-man-")) return "a name that does not begin running-man-";
    return null;
  }

  /** What kind of call it is: the command, whose machine it names, how it is started, which fixed script it runs. */
  function kindOf(args: readonly string[]): string {
    const whose = (name: string | undefined) => (name !== undefined && isProbeName(name) ? "test guest" : name !== undefined && isRunnerGuestName(name) ? "guest" : "image or another machine");
    const [command, ...rest] = args;
    switch (command) {
      case "get":
        return `get (${whose(rest[0])})`;
      case "clone":
        return `clone → ${whose(rest[1])}`;
      case "run":
        return `run ${whose(rest[0])} ${rest.includes("--net-softnet-block=@host") ? "blocked" : "control"}`;
      case "stop":
      case "delete":
        return `${command} ${whose(rest[0])}`;
      case "exec": {
        const interactive = rest[0] === "-i";
        const [name, , , script, , mode] = rest.slice(interactive ? 1 : 0);
        const what = script === MEASURE ? "measure" : script === JOB ? "job" : script === LAUNCHER ? "launcher" : script === PROBE ? `probe ${mode}` : "another script";
        return `exec${interactive ? " -i" : ""} ${whose(name)} ${what}`;
      }
      default:
        return String(command);
    }
  }

  test("the list is the contract's own sentence, and the test of it refuses what it names", () => {
    expect(named).toEqual(["--dir", "--net-host", "--net-bridged", "--net-softnet-allow", "--net-softnet-expose", "--vsock-socket", "--disk", "--root-disk-opts", "--nested", "--rosetta", "tart run", "pull", "push", "login", "set", "prune", "sudo", "running-man-", "clone", "get"]);
    for (const command of COMMANDS) expect(named).toContain(command);
    for (const option of OPTIONS) {
      expect(denied([TART, "run", GUEST, ...RUN_FLAGS, option])).toBe(option);
      expect(denied([TART, "run", GUEST, ...RUN_FLAGS, `${option}=x`])).toBe(option);
      expect(denied([TART, "clone", IMAGE, GUEST, option])).toBe(option);
    }
    for (const command of COMMANDS) expect(denied([TART, command, GUEST])).toBe(command);
    expect(denied(["sudo", TART, "list", "--format", "json"])).toBe("sudo");
    expect(denied(["/usr/bin/sudo", TART, "list"])).toBe("sudo");
    expect(denied([TART, "run", GUEST])).toBe("a `tart run` without --net-softnet");
    expect(denied([TART, "run", GUEST, ...CONTROL_FLAGS])).toBe("a `tart run` of a job's guest without the block");
    expect(denied([TART, "run", TEST_GUEST, "--no-graphics"])).toBe("a `tart run` without --net-softnet");
    for (const line of [["stop", "someone-elses-vm"], ["delete", IMAGE.replace("running-man-", "")], ["clone", IMAGE, "a-copy"], ["run", "macos", ...RUN_FLAGS], ["exec", "macos", "/bin/bash", "-c", MEASURE], ["exec", "-i", "macos", "/bin/bash", "-c", LAUNCHER]]) {
      expect([line.join(" ").slice(0, 40), denied([TART, ...line])]).toEqual([line.join(" ").slice(0, 40), "a name that does not begin running-man-"]);
    }
    // The image is the one name that need not be the worker's own, in `clone` (its source) and in `get`.
    expect(denied([TART, "get", "any-local-machine", "--format", "json"])).toBeNull();
    expect(denied([TART, "clone", "any-local-image", GUEST])).toBeNull();
  });

  test("every shape the method builds passes it; and nothing the allow-list lets through breaks it, however a shape is bent", () => {
    for (const shape of SHAPES) expect([shape.slice(0, 3).join(" "), denied([TART, ...shape])]).toEqual([shape.slice(0, 3).join(" "), null]);
    let passed = 0;
    for (const shape of SHAPES) {
      for (const mutated of mutations(shape)) {
        if (!allowedTart(mutated, IMAGE)) continue;
        passed += 1;
        expect([JSON.stringify(mutated).slice(0, 160), denied([TART, ...mutated])]).toEqual([JSON.stringify(mutated).slice(0, 160), null]);
      }
    }
    expect(passed).toBeGreaterThan(0);
  });

  test("the source builds no other: every `tart` call site names its command in the text, and the commands are the eight of the shapes", () => {
    const sites: string[] = [];
    for (const file of ["worker/methods/tart-vm.ts", "worker/macos-cli.ts"]) {
      const text = readFileSync(join(ROOT, file), "utf8");
      // Every call through the one door (`createTart`'s result, named `tart` in the method and `call` in the commands).
      for (const match of text.matchAll(/(?<![.\w`])(?:tart|call)\(\s*[\w.]+\s*,\s*([^\n]{0,24})/g)) {
        const command = /^\["([^"]+)"/.exec(match[1]!)?.[1];
        // A call whose list is not written out where it is made could build anything: there is none.
        expect([file, match[0], command !== undefined]).toEqual([file, match[0], true]);
        sites.push(command!);
      }
    }
    expect(sites.length).toBeGreaterThanOrEqual(19);
    expect([...new Set(sites)].sort()).toEqual([...new Set(SHAPES.map((shape) => shape[0]!))].sort());
    expect([...new Set(sites)].sort()).toEqual(["--version", "clone", "delete", "exec", "get", "list", "run", "stop"]);
    // And the door itself is the only place the program is handed to the command runner.
    const door = readFileSync(join(ROOT, "worker/methods/tart-vm.ts"), "utf8");
    expect(door.match(/runner\.run\(\[config\.tart, \.\.\.args\]/g)).toHaveLength(1);
    expect(door).toContain("if (!allowedTart(args, config.image))");
    for (const file of ["worker/methods/tart-vm.ts", "worker/macos-cli.ts", "worker/methods/tart-config.ts"]) {
      expect([file, /\.tart\b[^\n]*\.\.\./.test(readFileSync(join(ROOT, file), "utf8").replace(/runner\.run\(\[config\.tart, \.\.\.args\]/, ""))]).toEqual([file, false]);
      expect([file, /["'`]sudo\b/.test(readFileSync(join(ROOT, file), "utf8"))]).toEqual([file, false]);
    }
  });

  test("a whole life of the kind — the owner's commands, tests, guests, removals and their failures: every call it makes is of a known shape, and none breaks the deny-list", async () => {
    const mac = new FakeTartMac();
    mac.physicalBytes = 64 * 1024 ** 3;
    mac.guestV6 = GATEWAY6;
    mac.moreAddresses = ["10.0.0.7"];
    mac.placeVm(NEXT, false);
    // The owner's terminal.
    const c = cli(createHarness(), mac);
    c.io.kinds = [createMacosKind(mac.options())];
    const say = async (...argv: string[]) => main(argv, c.io);
    expect(await say("macos", "enable", "--tart", TART, "--softnet", `${SOFTNET_DIR}/softnet`, "--acknowledge-own-use")).toBe(EXIT.ok);
    expect(await say("limit", "--offering", MACOS_OFFERING, "2")).toBe(EXIT.ok);
    expect(await say("macos", "status")).toBe(EXIT.ok);
    expect(await say("macos", "status", "--probe")).toBe(EXIT.ok);
    expect(await say("macos", "image")).toBe(EXIT.ok);
    expect(await say("check", "--macos-image", NEXT)).toBe(EXIT.ok);
    expect(await say("macos", "image", NEXT)).toBe(EXIT.ok);
    expect(await say("macos", "image", IMAGE)).toBe(EXIT.ok);
    expect(await say("macos", "image", "no-such-image")).toBe(EXIT.refused);
    expect(await say("status")).toBe(EXIT.ok);

    // The worker's own process, on the same Mac and the same files.
    const t = tartContext(mac, c.io.home);
    const method = createTartMethod(t.context, t.options);
    const measure = (purpose: "check" | "launch") => method.measure({ offering: MACOS_OFFERING, imageRef: "x", purpose });
    const host = await t.context.platform.measureHost(mac, "arm64", []);
    expect(await method.offerings({ host, engine: { contextName: null, endpoint: null, dockerHostEnv: null, osType: null, architecture: null, serverVersion: null } })).toHaveLength(1);
    expect((await measure("check")).verdict.pass).toBe(true);
    const held: Placement[] = [];
    const reservations = { held: () => [...held], hold: (placement: Placement) => void held.push(placement) };
    const launch = async (id: string): Promise<{ why: string | null; measurement: Measurement; placement: Placement }> => {
      const placed = await method.place(reservations);
      if ("refused" in placed) throw new Error(placed.refused);
      const measurement = await measure("launch");
      const why = await method.ready!({ runner: { id, name: `rm-${id}` }, hostId: "host_test", measurement, placement: placed.placement, stopped: t.stop.signal, deadline: t.state.now + 600_000 });
      return { why, measurement, placement: placed.placement };
    };
    const [one, two, three, four] = ["rnr_denylistguest01", "rnr_denylistguest02", "rnr_denylistguest03", "rnr_denylistguest04"];
    // A guest that gets its job, and a second beside it (which asks what the first is configured with).
    const first = await launch(one);
    expect(first.why).toBeNull();
    const running = method.run({ runner: { id: one, name: "rm-one" }, hostId: "host_test", measurement: first.measurement, placement: first.placement, jitConfig: "not-a-real-configuration" });
    for (let i = 0; i < 20_000 && (await method.list())!.length === 0; i++) await turn();
    expect(await method.job!(guestName(one))).toBe("none");
    expect(await method.others!()).toBe(0);
    expect(await method.leftovers!()).toEqual([]);
    const second = await launch(two);
    expect(second.why).toBeNull();
    // Its launcher fails: nothing is claimed for it, and it is removed.
    mac.launcherSays = "failed";
    expect(await method.run({ runner: { id: two, name: "rm-two" }, hostId: "host_test", measurement: second.measurement, placement: second.placement, jitConfig: "not-a-real-configuration" })).toMatchObject({ exitCode: null });
    mac.launcherSays = "started";
    expect(await method.remove(two)).toEqual({ removed: true });
    held.splice(1);
    // A clone that fails, and a guest that never answers: each declined, each removed.
    mac.cloneFailure = "Error: no space left";
    expect((await launch(three)).why).not.toBeNull();
    mac.cloneFailure = null;
    expect(await method.remove(three)).toEqual({ removed: true });
    held.splice(1);
    mac.neverAnswers = true;
    expect((await launch(four)).why).not.toBeNull();
    mac.neverAnswers = false;
    await method.removeInstance?.(guestName(four));
    held.splice(1);
    // The first guest's runner ends; it is removed. Then a test again, once the last one is old.
    mac.guestEnds(guestName(one));
    await running;
    expect(await method.remove(one)).toEqual({ removed: true });
    held.length = 0;
    t.state.now += 31 * 60_000;
    t.state.mono += 31 * 60_000;
    expect((await measure("check")).verdict.pass).toBe(true);
    // A test that finds the Mac reached, and one whose guest cannot be started.
    t.state.now += 31 * 60_000;
    t.state.mono += 31 * 60_000;
    mac.blockedWordArrives = true;
    expect((await measure("check")).verdict.pass).toBe(false);
    mac.blockedWordArrives = false;
    expect(await say("macos", "disable")).toBe(EXIT.ok);

    // Every command line that was handed to the command runner, by anything above.
    expect(mac.calls.map((call) => denied(call.argv)).filter((rule) => rule !== null)).toEqual([]);
    for (const call of mac.tartCalls) {
      const args = call.argv.slice(1);
      expect([args.slice(0, 4).join(" "), call.argv[0], allowedTart(args, IMAGE) || allowedTart(args, NEXT)]).toEqual([args.slice(0, 4).join(" "), TART, true]);
    }
    // Nothing but `tart` was given a guest's or an image's name as a command, and no program was looked up by a bare name on the Mac's own paths.
    expect(mac.calls.filter((call) => call.argv[0] !== TART && call.argv.some((arg) => arg.startsWith("running-man-rnr_") || arg.startsWith("running-man-probe-")) && !/^\/usr\/bin\/tail$/.test(call.argv[0]!))).toEqual([]);
    // And it was a whole life: every kind of call the shapes describe was made at least once, and no other kind.
    const made = new Set(mac.tartCalls.map((call) => kindOf(call.argv.slice(1))));
    expect([...made].sort()).toEqual([...new Set(SHAPES.map(kindOf))].sort());
    expect(mac.tartCalls.length).toBeGreaterThan(100);
    expect([...mac.vms.keys()].sort()).toEqual([IMAGE, NEXT].sort());
  });
});
