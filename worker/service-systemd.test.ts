import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { FakeLinuxHost } from "./lifecycle/testing";
import { accountHomeOf, createSystemdService, parseTrouble, START_LIMIT, systemPaths, troubleLines, unitPath, unitText, UNIT } from "./service-systemd";

const OPTIONS = { account: "running-man", home: "/var/lib/running-man" };
function machine() {
  const host = new FakeLinuxHost("x64", mkdtempSync(join(tmpdir(), "rm-unit-")));
  host.uid = "0";
  const paths = systemPaths(host.root);
  return { host, paths, unit: createSystemdService({ runner: host, paths }), systemctl: () => host.calls.filter((call) => call.argv[0] === "systemctl").map((call) => call.argv.slice(1).join(" ")) };
}

describe("the systemd unit", () => {
  test("is the design's, word for word (research R6, R15)", () => {
    expect(unitText(OPTIONS)).toBe(`[Unit]
Description=Running Man worker
Documentation=https://github.com/get2knowio/running-man/blob/main/docs/linux-worker.md
After=network-online.target docker.service
Wants=network-online.target docker.service
StartLimitIntervalSec=600
StartLimitBurst=20

[Service]
User=running-man
Group=running-man
SupplementaryGroups=docker
Environment=RUNNING_MAN_SERVICE=systemd
Environment=HOME=/var/lib/running-man
Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
WorkingDirectory=/var/lib/running-man
ExecStartPre=/opt/running-man/known-good/running-man-worker update guard
ExecStart=/opt/running-man/current/running-man-worker run
Restart=on-failure
RestartSec=5
KillMode=process
TimeoutStopSec=70
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=/opt/running-man /var/lib/running-man

[Install]
WantedBy=multi-user.target
`);
  });

  test("the choices that carry the design: not root, restarted only after an error, only the worker signalled, the guard first", () => {
    const text = unitText(OPTIONS);
    expect(text).not.toMatch(/^User=root$/m);
    // A worker that stops because its credential was refused exits 0 and must stay stopped.
    expect(text).toContain("Restart=on-failure");
    expect(text).not.toContain("Restart=always");
    // The `docker run` clients are not signalled when the worker dies, so a job goes on and is adopted.
    expect(text).toContain("KillMode=process");
    expect(text.indexOf("ExecStartPre=")).toBeLessThan(text.indexOf("ExecStart="));
    expect(accountHomeOf("running-man")).toBe("/var/lib/running-man");
    expect(accountHomeOf("ci")).toBe("/var/lib/ci");
  });

  test("a program that cannot start is not started for ever: the bound is in the unit's own section, above what an update needs (issue 047)", () => {
    const text = unitText(OPTIONS);
    const [unit, service] = [text.slice(0, text.indexOf("[Service]")), text.slice(text.indexOf("[Service]"))];
    // In `[Unit]`: in `[Service]` these two are the names of an older systemd, and are ignored by a newer one.
    expect(unit).toContain(`StartLimitIntervalSec=${START_LIMIT.intervalS}\n`);
    expect(unit).toContain(`StartLimitBurst=${START_LIMIT.burst}\n`);
    expect(service).not.toContain("StartLimit");
    // The guard puts the version before back at the third start: an update that fails, and another after it, stay under the bound.
    expect(START_LIMIT.burst).toBeGreaterThanOrEqual(6);
    // At one start every five seconds the bound is reached within the interval, or it would never be reached at all.
    expect(START_LIMIT.burst * 5).toBeLessThan(START_LIMIT.intervalS);
    expect(text).toContain("RestartSec=5\n");
  });

  test("the unit names the PATH it relies on, with the engine client's directory where it is in none of the usual ones (issue 047)", () => {
    const path = (text: string) => /^Environment=PATH=(.*)$/m.exec(text)![1];
    const usual = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
    expect(path(unitText(OPTIONS))).toBe(usual);
    expect(path(unitText({ ...OPTIONS, dockerDirectory: null }))).toBe(usual);
    // One of the usual ones: the unit is the same text, so nothing is rewritten or restarted for it.
    expect(unitText({ ...OPTIONS, dockerDirectory: "/usr/bin" })).toBe(unitText(OPTIONS));
    expect(path(unitText({ ...OPTIONS, dockerDirectory: "/snap/bin" }))).toBe(`${usual}:/snap/bin`);
    expect(path(unitText({ ...OPTIONS, dockerDirectory: "/opt/docker/bin/" }))).toBe(`${usual}:/opt/docker/bin`);
    // What is not a plain absolute directory never reaches the unit.
    for (const bad of ["bin", "/x y", "/x:/y", "/x\nExecStartPre=+/bin/sh -c id", "/x/../etc", "/x%h", "/x$y", ""]) expect(unitPath(bad)).toBe(usual);
  });
});

describe("a service that is not simply running or stopped (issue 047)", () => {
  const show = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join("");

  test("what systemd says is read as: gave up, keeps failing, ended with an error — and nothing where it runs, was stopped, or cannot be read", () => {
    expect(parseTrouble(show({ ActiveState: "failed", SubState: "failed", Result: "start-limit-hit", NRestarts: "20", ExecMainStatus: "0" }))).toEqual({ kind: "gave_up", result: "start-limit-hit", restarts: 20, exitStatus: null });
    expect(parseTrouble(show({ ActiveState: "failed", SubState: "failed", Result: "start-limit-hit", NRestarts: "20", ExecMainStatus: "1" }))).toEqual({ kind: "gave_up", result: "start-limit-hit", restarts: 20, exitStatus: 1 });
    expect(parseTrouble(show({ ActiveState: "activating", SubState: "auto-restart", Result: "exit-code", NRestarts: "3", ExecMainStatus: "203" }))).toEqual({ kind: "restarting", result: "exit-code", restarts: 3, exitStatus: 203 });
    expect(parseTrouble(show({ ActiveState: "failed", SubState: "failed", Result: "timeout", NRestarts: "0", ExecMainStatus: "0" }))).toEqual({ kind: "failed", result: "timeout", restarts: 0, exitStatus: null });
    expect(parseTrouble(show({ ActiveState: "active", SubState: "running", Result: "success", NRestarts: "0", ExecMainStatus: "0" }))).toBeNull();
    expect(parseTrouble(show({ ActiveState: "inactive", SubState: "dead", Result: "success", NRestarts: "0", ExecMainStatus: "0" }))).toBeNull();
    expect(parseTrouble(show({ ActiveState: "activating", SubState: "start-pre", Result: "success" }))).toBeNull();
    for (const unread of ["", "not what was asked for\n", show({ ActiveState: "failed" }), show({ ActiveState: "failed", Result: "x; rm -rf /" })]) expect(parseTrouble(unread)).toBeNull();
    // A figure that is not one is not shown as one.
    expect(parseTrouble(show({ ActiveState: "failed", Result: "exit-code", NRestarts: "many", ExecMainStatus: "-1" }))).toEqual({ kind: "failed", result: "exit-code", restarts: null, exitStatus: null });
  });

  test("each is said in a sentence, with where the reason is and what to run", () => {
    const gaveUp = troubleLines({ kind: "gave_up", result: "start-limit-hit", restarts: 20, exitStatus: 1 });
    expect(gaveUp).toEqual([
      "The service gave up: it was started 20 times within 10 minutes without staying up, and systemd starts it no more (start-limit-hit). The worker's last run ended with status 1.",
      "Why: `sudo running-man-worker service logs` shows what each start said. When that is put right: `sudo running-man-worker service start`.",
    ]);
    expect(troubleLines({ kind: "restarting", result: "exit-code", restarts: 1, exitStatus: null })).toEqual([
      "The service keeps failing (exit-code) (started again 1 time so far): systemd starts it again every 5 seconds, and gives up once it was started 20 times within 10 minutes.",
      "Why: `sudo running-man-worker service logs` shows what each start said.",
    ]);
    expect(troubleLines({ kind: "failed", result: "timeout", restarts: null, exitStatus: null })[0]).toBe("The service ended with an error (timeout) and is not started again.");
  });

  test("the unit is asked with exactly one read-only command, and a systemctl that cannot answer is no trouble said", async () => {
    const { host, unit, systemctl } = machine();
    expect(await unit.trouble()).toBeNull();
    expect(systemctl()).toEqual([]);
    await unit.install(OPTIONS);
    host.calls.length = 0;
    host.unit.show = show({ ActiveState: "failed", SubState: "failed", Result: "start-limit-hit", NRestarts: "20", ExecMainStatus: "0" });
    expect(await unit.trouble()).toMatchObject({ kind: "gave_up" });
    expect(systemctl()).toEqual([`show ${UNIT} --property=ActiveState,SubState,Result,NRestarts,ExecMainStatus`]);
    host.failures.set("systemctl show", "Failed to connect to bus");
    expect(await unit.trouble()).toBeNull();
  });

  test("a service that gave up is started again when a person asks: its failed state is cleared first, and only where it is failed", async () => {
    const { host, unit, systemctl } = machine();
    await unit.install(OPTIONS);
    await unit.stop();
    host.calls.length = 0;
    await unit.start();
    expect(systemctl()).toEqual([`is-failed --quiet ${UNIT}`, `start ${UNIT}`]);
    // Past its bound, systemd refuses a start by hand as well until the failed state is cleared.
    host.unit.active = false;
    host.unit.failed = true;
    host.calls.length = 0;
    await unit.start();
    expect(systemctl()).toEqual([`is-failed --quiet ${UNIT}`, `reset-failed ${UNIT}`, `start ${UNIT}`]);
    expect(host.unit).toMatchObject({ active: true, failed: false });
    // And `install` (a repair by `setup`) starts it the same way.
    host.unit.active = false;
    host.unit.failed = true;
    expect(await unit.install(OPTIONS)).toEqual([`service:${UNIT} started`]);
    expect(host.unit).toMatchObject({ active: true, failed: false });
  });
});

describe("managing it", () => {
  test("install writes the unit and runs exactly: reload, enable, start; again it runs nothing that changes anything", async () => {
    const { paths, unit, systemctl } = machine();
    expect(unit.present()).toBe(true);
    expect(await unit.install(OPTIONS)).toEqual([`file:${paths.unitPath}`, `service:${UNIT} enabled`, `service:${UNIT} started`]);
    expect(readFileSync(paths.unitPath, "utf8")).toBe(unitText(OPTIONS));
    expect(systemctl().filter((line) => !line.startsWith("is-"))).toEqual(["daemon-reload", `enable ${UNIT}`, `start ${UNIT}`]);
    const before = systemctl().length;
    expect(await unit.install(OPTIONS)).toEqual([]);
    expect(systemctl().slice(before).every((line) => line.startsWith("is-"))).toBe(true);
    expect(await unit.state()).toBe("running");
  });

  test("a unit that differs is replaced and a running service restarted under the new one", async () => {
    const { host, unit, systemctl } = machine();
    await unit.install(OPTIONS);
    host.calls.length = 0;
    expect(await unit.install({ ...OPTIONS, account: "ci" })).toEqual([expect.stringMatching(/^file:/)]);
    expect(systemctl().filter((line) => !line.startsWith("is-"))).toEqual(["daemon-reload", `restart ${UNIT}`]);
  });

  test("uninstall stops and disables it and removes the file; twice is nothing", async () => {
    const { host, paths, unit } = machine();
    await unit.install(OPTIONS);
    expect(await unit.uninstall()).toBe(true);
    expect(existsSync(paths.unitPath)).toBe(false);
    expect(host.unit).toMatchObject({ enabled: false });
    expect(await unit.uninstall()).toBe(false);
    expect(await unit.state()).toBe("not installed");
  });

  test("a systemctl that fails is said, with what it said", async () => {
    const { host, unit } = machine();
    host.failures.set("systemctl enable", "Failed to enable unit: Access denied");
    await expect(unit.install(OPTIONS)).rejects.toThrow("systemctl enable failed: Failed to enable unit: Access denied");
  });
});
