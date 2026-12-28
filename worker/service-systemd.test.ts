import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { FakeLinuxHost } from "./lifecycle/testing";
import { accountHomeOf, createSystemdService, systemPaths, unitText, UNIT } from "./service-systemd";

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

[Service]
User=running-man
Group=running-man
SupplementaryGroups=docker
Environment=RUNNING_MAN_SERVICE=systemd
Environment=HOME=/var/lib/running-man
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
