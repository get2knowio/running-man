import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  createLogSink,
  createService,
  findOnPath,
  logDirectory,
  logPath,
  plist,
  plistPath,
  SERVICE_LABEL,
} from "./service";
import { createHarness } from "../tests/support";
import { pairingToken } from "./harness";
import { FakeMacHost, lifecycle } from "./lifecycle/testing";
import { EXIT } from "./main";
import { unitText } from "./service-systemd";
import { loadState } from "./state";
import { FakeMac } from "./testing";

const home = () => mkdtempSync(join(tmpdir(), "rm-service-"));
const TARGET = `gui/501/${SERVICE_LABEL}`;

describe("the login service", () => {
  test("describes an agent that restarts only after a failure and holds no secret", () => {
    const text = plist({ program: "/Users/a & b/bin/running-man-worker", home: "/Users/x", dockerDirectory: "/opt/homebrew/bin" });
    expect(text).toContain("<string>/Users/a &amp; b/bin/running-man-worker</string>");
    expect(text).toContain("<key>KeepAlive</key>\n  <dict><key>SuccessfulExit</key><false/></dict>");
    expect(text).toContain("<key>RunAtLoad</key><true/>");
    expect(text).toContain("<key>ThrottleInterval</key><integer>30</integer>");
    // Or launchd would end the containers of a worker that crashed, and their jobs with them.
    expect(text).toContain("<key>AbandonProcessGroup</key><true/>");
    expect(text).toContain("<string>Background</string>");
    expect(text).toContain("<key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>");
    expect(text).not.toMatch(/rmh_|token|UserName/i);
  });

  test("installs, stops, starts and removes itself with exactly these launchctl calls", async () => {
    const [mac, dir] = [new FakeMac(), home()];
    const service = createService({ runner: mac, home: dir });
    await service.install({ program: "/usr/local/bin/running-man-worker", dockerDirectory: "/usr/local/bin" });
    expect(statSync(plistPath(dir)).mode & 0o777).toBe(0o644);
    expect(await service.state()).toBe("running");
    await service.stop();
    expect(await service.state()).toBe("loaded");
    await service.start();
    await service.uninstall();
    expect(await service.state()).toBe("not loaded");
    expect(existsSync(plistPath(dir))).toBe(false);
    expect(existsSync(logDirectory(dir))).toBe(false);
    expect(mac.calls.filter((c) => c.argv[0] === "/bin/launchctl").map((c) => c.argv.slice(1))).toEqual([
      ["bootout", TARGET],
      ["print", TARGET],
      ["bootstrap", "gui/501", plistPath(dir)],
      ["print", TARGET],
      ["kill", "SIGTERM", TARGET],
      ["print", TARGET],
      ["print", TARGET],
      ["kickstart", TARGET],
      ["bootout", TARGET],
      ["print", TARGET],
      ["print", TARGET],
    ]);
  });

  /** The worker is still removing its runners the first `times` that launchd is asked. */
  function slowToEnd(mac: FakeMac, times: number) {
    const real = mac.run.bind(mac);
    let left = 0;
    mac.run = async (argv, options) => {
      const [program, command] = argv;
      if (program === "/bin/launchctl" && (command === "bootout" || command === "kill") && mac.launchd.running) left = times;
      if (program === "/bin/launchctl" && command === "print" && left > 0) {
        left--;
        return { exitCode: 0, stdout: "\tstate = running\n", stderr: "" };
      }
      if (program === "/bin/launchctl" && command === "bootstrap" && left > 0) {
        return { exitCode: 5, stdout: "", stderr: "Bootstrap failed: 5: Input/output error" };
      }
      return real(argv, options);
    };
    return () => left;
  }

  test("waits for the earlier worker to end before it installs, removes or reports a stop", async () => {
    const [mac, dir] = [new FakeMac(), home()];
    const options = { program: "/p", dockerDirectory: "/usr/local/bin" };
    const service = createService({ runner: mac, home: dir, sleep: async () => {} });
    await service.install(options);
    const ending = slowToEnd(mac, 1);
    await service.install(options);
    expect(await service.state()).toBe("running");
    await service.stop();
    expect(ending()).toBe(0);
    await service.start();
    await service.uninstall();
    expect(ending()).toBe(0);
    expect(existsSync(logDirectory(dir))).toBe(false);
  });

  test("gives up on a worker that does not end, and keeps what is installed", async () => {
    const [mac, dir] = [new FakeMac(), home()];
    const service = createService({ runner: mac, home: dir, sleep: async () => {} });
    await service.install({ program: "/p", dockerDirectory: "/usr/local/bin" });
    slowToEnd(mac, 1000);
    await expect(service.uninstall()).rejects.toThrow("still stopping");
    expect(existsSync(plistPath(dir))).toBe(true);
  });

  test("says when launchctl refuses", async () => {
    const mac = new FakeMac();
    mac.failures.set("/bin/launchctl bootstrap", "Bootstrap failed: 5: Input/output error");
    const service = createService({ runner: mac, home: home() });
    await expect(service.install({ program: "/p", dockerDirectory: "/usr/local/bin" })).rejects.toThrow("Input/output error");
  });

  test("keeps one earlier log file and writes no secret", async () => {
    const dir = home();
    const sink = createLogSink(dir, 100);
    for (let i = 0; i < 10; i++) sink.line(`line ${i} rmh_${"z".repeat(43)}`);
    await sink.flush();
    const text = readFileSync(logPath(dir), "utf8") + readFileSync(`${logPath(dir)}.1`, "utf8");
    expect(text).not.toContain("z".repeat(43));
    expect(existsSync(`${logPath(dir)}.2`)).toBe(false);
    expect((await createService({ runner: new FakeMac(), home: dir }).logs(1))[0]).toContain("line 9");
  });

  test("finds a program only in absolute directories of the PATH", () => {
    const dir = home();
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, "bin", "docker"), "");
    expect(findOnPath("docker", `relative:${join(dir, "bin")}`)).toBe(join(dir, "bin"));
    expect(findOnPath("docker", "relative")).toBeNull();
    expect(findOnPath("docker", undefined)).toBeNull();
  });
});

/**
 * The property list as each earlier release wrote it (spec 009 T028). Two shapes are all there ever were before
 * the launcher of 0.8.0: 0.4.0 as first built, and 0.4.0 as released, which 0.5.0 to 0.7.0 wrote unchanged.
 * Written out here, never made by today's `plist`: these are what stands on a Mac that was set up then.
 */
const OLDER_AGENTS: Array<[string, (program: string, home: string) => string]> = [
  ["0.4.0 as first built: no AbandonProcessGroup", (program, home) => olderAgent(program, home, "")],
  ["0.4.0 to 0.7.0: the program itself, with `run`", (program, home) => olderAgent(program, home, "  <key>AbandonProcessGroup</key><true/>\n")],
];
const olderAgent = (program: string, home: string, abandon: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>io.get2know.running-man.worker</string>
  <key>ProgramArguments</key>
  <array>
    <string>${program}</string>
    <string>run</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ExitTimeOut</key><integer>60</integer>
${abandon}  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>${home}/Library/Logs/running-man/crash.log</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>RUNNING_MAN_SERVICE</key><string>1</string>
  </dict>
</dict>
</plist>
`;

describe("a LaunchAgent written by an earlier release is replaced (spec 009 T028)", () => {
  const launchctl = (mac: FakeMac) => mac.calls.filter((call) => call.argv[0] === "/bin/launchctl").map((call) => call.argv.slice(1));

  for (const [shape, older] of OLDER_AGENTS) {
    test(`${shape} — by the service itself: unloaded first, then the launcher's list, whole`, async () => {
      const [mac, dir] = [new FakeMac(), home()];
      const service = createService({ runner: mac, home: dir, sleep: async () => {} });
      mkdirSync(join(dir, "Library", "LaunchAgents"), { recursive: true });
      writeFileSync(plistPath(dir), older("/usr/local/bin/running-man-worker", dir));
      mac.launchd = { loaded: true, running: true };
      expect(service.installed()).toBe(true);
      expect(await service.state()).toBe("running");
      mac.calls.length = 0;
      const launcher = join(dir, "Library", "Application Support", "running-man", "start");
      await service.install({ program: launcher, dockerDirectory: "/opt/homebrew/bin", launcher: true });
      // The earlier one is unloaded and seen to be gone before the new one is loaded: launchd refuses a second of the name.
      expect(launchctl(mac)).toEqual([["bootout", TARGET], ["print", TARGET], ["bootstrap", "gui/501", plistPath(dir)]]);
      const now = readFileSync(plistPath(dir), "utf8");
      // The whole file is today's: nothing of the earlier list is kept beside it.
      expect(now).toBe(plist({ program: launcher, home: dir, dockerDirectory: "/opt/homebrew/bin", launcher: true }));
      expect(now).toContain(`<array>\n    <string>/bin/sh</string>\n    <string>${launcher}</string>\n  </array>`);
      expect(now).not.toContain("<string>run</string>");
      expect(now).not.toContain("/usr/local/bin/running-man-worker");
      expect(now).toContain("<key>AbandonProcessGroup</key><true/>");
      expect(statSync(plistPath(dir)).mode & 0o777).toBe(0o644);
      expect(await service.state()).toBe("running");
    });

    test(`${shape} — by \`setup\` on a Mac paired by hand: the pairing is kept, the service is the launcher's, and a second run changes nothing`, async () => {
      const h = createHarness();
      const l = lifecycle(h, new FakeMacHost());
      expect(await l.run(["pair", "--code-stdin"], { code: await pairingToken(h) })).toBe(EXIT.ok);
      const paired = await loadState(l.userHome);
      const agent = plistPath(l.userHome);
      mkdirSync(join(l.userHome, "Library", "LaunchAgents"), { recursive: true });
      writeFileSync(agent, older("/usr/local/bin/running-man-worker", l.userHome));
      l.machine.launchd = { loaded: true, running: true };
      l.machine.calls.length = 0;
      expect(await l.run(["setup"])).toBe(EXIT.ok);
      expect(l.out.join("\n")).toContain("[13/14] Service: done — a login service: it starts when this user logs in");
      const launcher = join(l.userHome, "Library/Application Support/running-man", "start");
      const now = readFileSync(agent, "utf8");
      expect(now).toContain(`<array>\n    <string>/bin/sh</string>\n    <string>${launcher}</string>\n  </array>`);
      expect(now).not.toContain("<string>run</string>");
      expect(now).not.toContain("/usr/local/bin/running-man-worker");
      expect(now).toContain("<key>AbandonProcessGroup</key><true/>");
      const calls = launchctl(l.machine).map((call) => call[0]);
      expect(calls.filter((verb) => verb === "bootout" || verb === "bootstrap")).toEqual(["bootout", "bootstrap"]);
      expect(l.machine.launchd).toEqual({ loaded: true, running: true });
      // The same host as before: not paired a second time.
      expect((await loadState(l.userHome))!.hostId).toBe(paired!.hostId);
      expect(((await h.json(h.operator("GET", "/api/state"))).hosts as unknown[]).length).toBe(1);
      l.machine.calls.length = 0;
      expect(await l.run(["setup"], { program: l.installed() })).toBe(EXIT.ok);
      expect(l.out.join("\n")).toContain("[13/14] Service: already");
      expect(launchctl(l.machine).filter((call) => call[0] !== "print")).toEqual([]);
      expect(readFileSync(agent, "utf8")).toBe(now);
    });
  }
});

describe("the service commands on a Linux host with systemd (0.8.0)", () => {
  const UNIT = "etc/systemd/system/running-man-worker.service";
  const systemctl = (l: ReturnType<typeof lifecycle>) => l.machine.calls.filter((call) => call.argv[0] === "systemctl").map((call) => call.argv.slice(1).join(" "));
  /** Set up by `setup`, then asked as the administrator. */
  const managed = async () => {
    const h = createHarness();
    const l = lifecycle(h);
    expect(await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) })).toBe(EXIT.ok);
    l.machine.uid = "0";
    l.machine.calls.length = 0;
    return { h, l, unit: join(l.root, UNIT) };
  };

  test("stop, start and status act on the unit that setup installed, and say what they did", async () => {
    const { l } = await managed();
    expect(await l.run(["service", "status"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out).toEqual(["Service: running, starts at boot"]);
    expect(await l.run(["service", "stop"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out).toEqual(["Stopping. It removes its runners first.", "Stopped."]);
    expect(l.machine.unit).toMatchObject({ active: false, enabled: true });
    expect(await l.run(["service", "status"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out).toEqual(["Service: stopped, starts at boot"]);
    expect(await l.run(["service", "start"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out).toEqual(["Started."]);
    expect(l.machine.unit).toMatchObject({ active: true, enabled: true });
    expect(systemctl(l).filter((line) => /^(stop|start) /.test(line))).toEqual(["stop running-man-worker.service", "start running-man-worker.service"]);
  });

  test("a service that gave up is said so by `service status` and by `status`, with why and what to run; `service start` starts it again (issue 047)", async () => {
    const { l } = await managed();
    l.machine.unit.active = false;
    l.machine.unit.failed = true;
    l.machine.unit.show = "ActiveState=failed\nSubState=failed\nResult=start-limit-hit\nNRestarts=20\nExecMainStatus=1\n";
    const said = [
      "The service gave up: it was started 20 times within 10 minutes without staying up, and systemd starts it no more (start-limit-hit). The worker's last run ended with status 1.",
      "Why: `sudo running-man-worker service logs` shows what each start said. When that is put right: `sudo running-man-worker service start`.",
    ];
    expect(await l.run(["service", "status"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out).toEqual(["Service: stopped, starts at boot", ...said]);
    // Anyone may ask: the service account and an operator without rights read the same.
    l.machine.uid = "1000";
    expect(await l.run(["service", "status"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out).toEqual(["Service: stopped, starts at boot", ...said]);
    expect(await l.run(["status"], { as: "service" })).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain(["Service: installed, stopped", ...said].join("\n"));
    l.machine.uid = "0";
    expect(await l.run(["service", "start"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out).toEqual(["Started."]);
    expect(l.machine.unit).toMatchObject({ active: true, failed: false });
    l.machine.unit.show = "ActiveState=active\nSubState=running\nResult=success\nNRestarts=0\nExecMainStatus=0\n";
    expect(await l.run(["service", "status"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out).toEqual(["Service: running, starts at boot"]);
  });

  test("uninstall removes the unit and keeps the program and the pairing; install puts back the same unit, for the account in the record", async () => {
    const { h, l, unit } = await managed();
    const text = readFileSync(unit, "utf8");
    expect(await l.run(["service", "uninstall"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out).toEqual(["Uninstalled: the unit is removed. The pairing is kept."]);
    expect(existsSync(unit)).toBe(false);
    expect(l.machine.unit).toMatchObject({ active: false, enabled: false });
    expect(existsSync(join(l.root, "opt/running-man/install.json"))).toBe(true);
    expect(await loadState(l.serviceHome)).not.toBeNull();
    expect(((await h.json(h.operator("GET", "/api/state"))).hosts as unknown[]).length).toBe(1);
    // Again: nothing to remove, and it says so.
    expect(await l.run(["service", "uninstall"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out).toEqual(["The service is not installed."]);
    for (const action of ["start", "stop"]) {
      expect(await l.run(["service", action], { program: l.installed() })).toBe(EXIT.refused);
      expect(l.err.join("\n")).toContain("The service is not installed. Run `sudo running-man-worker service install`.");
    }
    expect(await l.run(["service", "status"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out).toEqual(["Service: not installed (`running-man-worker setup` installs it)"]);
    expect(await l.run(["service", "install"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out).toEqual(["Installed: the worker starts now and at boot, as its own user."]);
    expect(readFileSync(unit, "utf8")).toBe(text);
    expect(text).toBe(unitText({ account: "running-man", home: "/var/lib/running-man" }));
    expect(l.machine.unit).toMatchObject({ active: true, enabled: true });
    // And once more, with nothing to change.
    expect(await l.run(["service", "install"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out).toEqual(["The service is installed, enabled and running."]);
  });

  test("what changes the machine needs the administrator, and says the command; status and logs do not", async () => {
    const { l, unit } = await managed();
    l.machine.uid = "1000";
    const before = readFileSync(unit, "utf8");
    for (const action of ["install", "uninstall", "start", "stop"]) {
      expect(await l.run(["service", action], { program: l.installed() })).toBe(EXIT.refused);
      expect(l.err).toEqual([`\`service ${action}\` needs administrator rights. Run: sudo running-man-worker service ${action}`]);
    }
    expect(systemctl(l).filter((line) => !/^(is-active|is-enabled|show) /.test(line))).toEqual([]);
    expect(readFileSync(unit, "utf8")).toBe(before);
    expect(l.machine.unit).toMatchObject({ active: true, enabled: true });
    expect(await l.run(["service", "status"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out).toEqual(["Service: running, starts at boot"]);
    expect(await l.run(["service", "logs", "--lines", "7"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.machine.calls.find((call) => call.argv[0] === "journalctl")!.argv).toEqual(["journalctl", "-u", "running-man-worker.service", "-n", "7", "--no-pager", "-o", "short-iso"]);
  });

  test("install on a host that setup did not set up installs nothing and names setup", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    l.machine.uid = "0";
    expect(await l.run(["service", "install"])).toBe(EXIT.refused);
    expect(l.err.join("\n")).toContain("The worker is not in the managed layout");
    expect(existsSync(join(l.root, UNIT))).toBe(false);
    expect(systemctl(l)).toEqual([]);
  });

  test("the account a unit is written for is a user name from the record or nothing: other words there install no unit", async () => {
    const { l, unit } = await managed();
    expect(await l.run(["service", "uninstall"], { program: l.installed() })).toBe(EXIT.ok);
    const record = join(l.root, "opt/running-man/install.json");
    const original = JSON.parse(readFileSync(record, "utf8"));
    for (const account of ["root\nExecStartPre=+/bin/sh -c id", "a b", "", "../x", 7, null]) {
      writeFileSync(record, JSON.stringify({ ...original, account }));
      l.machine.calls.length = 0;
      expect(await l.run(["service", "install"], { program: l.installed() })).toBe(EXIT.refused);
      expect(existsSync(unit)).toBe(false);
      expect(systemctl(l)).toEqual([]);
    }
  });
});
