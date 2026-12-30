/**
 * The allow-list of `tart` command lines (worker/methods/tart-allow.ts), attacked: every shape the method
 * builds passes, and every one of thousands of near misses is refused — and, through the method itself, is
 * never handed to the command runner at all.
 */
import { describe, expect, test } from "bun:test";
import { FakeTartMac, IMAGE, TART, fakeConfig, tartContext } from "../testing-tart";
import { allowedTart, CONTROL_FLAGS, isProbeName, isRunnerGuestName, RUN_FLAGS } from "./tart-allow";
import { JOB, LAUNCHER, MEASURE, PROBE } from "./tart-scripts";
import { createLedger } from "./tart-config";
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

describe("fuzzed: near misses of every shape", () => {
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
