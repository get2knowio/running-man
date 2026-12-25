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
    expect(mac.calls.filter((c) => c.argv[0] === "launchctl").map((c) => c.argv.slice(1))).toEqual([
      ["bootout", TARGET],
      ["bootstrap", "gui/501", plistPath(dir)],
      ["print", TARGET],
      ["kill", "SIGTERM", TARGET],
      ["print", TARGET],
      ["kickstart", TARGET],
      ["bootout", TARGET],
      ["print", TARGET],
    ]);
  });

  test("says when launchctl refuses", async () => {
    const mac = new FakeMac();
    mac.failures.set("launchctl bootstrap", "Bootstrap failed: 5: Input/output error");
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
