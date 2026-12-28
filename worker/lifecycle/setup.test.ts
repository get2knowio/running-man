import { describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, readlinkSync, statSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { LIFECYCLE, ROOT_EQUIVALENCE, sentence } from "../../shared/lifecycle";
import { VERSION } from "../../shared/version";
import { createHarness } from "../../tests/support";
import { pairingToken } from "../harness";
import { EXIT } from "../main";
import { unitText } from "../service-systemd";
import { loadState } from "../state";
import { readInstall } from "./layout";
import { parseRecords } from "./report";
import { FakeLinuxHost, FakeMacHost, lifecycle } from "./testing";

const GIB = 1024 ** 3;
const steps = (lines: string[]) => lines.filter((line) => /^\[ ?\d+\/14\]/.test(line)).map((line) => line.replace(/ — .*$/, ""));
const hostsOf = async (h: ReturnType<typeof createHarness>) => (await h.json(h.operator("GET", "/api/state"))).hosts as Array<{ id: string; name: string; state: string }>;

describe("setup on a Linux host, run from the operator's own login (FR-101)", () => {
  test("one command, one question for rights: the account, the program, the pairing as that account, the service", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    const code = await pairingToken(h);
    expect(await l.run(["setup", "--code-stdin"], { code })).toBe(EXIT.ok);

    // Every step, in the contract's order. The script's three are this program's own when it was carried here.
    expect(steps(l.out)).toEqual([
      "[ 1/14] Platform: done",
      "[ 2/14] Engine: done",
      "[ 3/14] Fetch: not applicable",
      "[ 4/14] Checksum: done",
      "[ 5/14] Runs here: done",
      "[ 6/14] Existing install: done",
      "[ 7/14] Administrator rights: done",
      "[ 8/14] Service account: done",
      "[ 9/14] Program: done",
      "[10/14] Offer: done",
      "[11/14] Pair: done",
      "[12/14] Limits: done",
      "[13/14] Service: done",
      "[14/14] Contact: done",
    ]);
    // Rights were asked for once, after saying what for — and what membership of the engine's group means.
    expect(l.escalations).toHaveLength(1);
    const said = l.out.join("\n");
    expect(said.indexOf(ROOT_EQUIVALENCE(LIFECYCLE.account))).toBeGreaterThan(-1);
    expect(said.indexOf(ROOT_EQUIVALENCE(LIFECYCLE.account))).toBeLessThan(said.indexOf("[ 8/14]"));
    expect(l.escalations[0]!.argv.slice(0, 2)).toEqual(["sudo", "--"]);

    // The account: cannot log in, in the engine's group. The operator was not added to anything.
    expect(l.machine.accounts.get("running-man")).toEqual({ groups: new Set(["running-man", "docker"]), home: "/var/lib/running-man" });
    const useradd = l.machine.calls.find((call) => call.argv[0] === "useradd")!.argv;
    expect(useradd).toEqual(["useradd", "--system", "--user-group", "--home-dir", "/var/lib/running-man", "--create-home", "--shell", "/usr/sbin/nologin", "running-man"]);
    expect(l.machine.calls.filter((call) => call.argv[0] === "usermod").map((call) => call.argv)).toEqual([["usermod", "-aG", "docker", "running-man"]]);

    // The layout.
    const root = join(l.root, "opt/running-man");
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${VERSION}`);
    expect(readlinkSync(join(root, "known-good"))).toBe(`versions/${VERSION}`);
    expect(statSync(join(root, "versions", VERSION, "running-man-worker")).mode & 0o777).toBe(0o755);
    expect(readlinkSync(join(l.root, "usr/local/bin/running-man-worker"))).toBe("/opt/running-man/current/running-man-worker");
    expect(await readInstall(root)).toMatchObject({ layout: 1, account: "running-man", createdAccount: true, installedBy: VERSION });

    // The pairing is the service account's, made as that account: the operator's home holds nothing.
    expect(await loadState(l.serviceHome)).toMatchObject({ tokenStore: "file" });
    expect(statSync(join(l.serviceHome, ".config/running-man/worker.json")).mode & 0o777).toBe(0o600);
    expect(existsSync(join(l.userHome, ".config"))).toBe(false);
    const hosts = await hostsOf(h);
    expect(hosts).toHaveLength(1);

    // The unit is the design's, enabled and started.
    expect(readFileSync(join(l.root, "etc/systemd/system/running-man-worker.service"), "utf8")).toBe(unitText({ account: "running-man", home: "/var/lib/running-man" }));
    expect(l.machine.unit).toMatchObject({ enabled: true, active: true, reloads: 1, starts: 1 });
    // Engine commands that needed the engine ran as the account or the administrator, never by adding the operator to the group.
    expect(l.machine.accounts.has("operator")).toBe(false);
  });

  test("the pairing token is never an argument, in an environment, or printed", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    const code = await pairingToken(h);
    await l.run(["setup", "--code-stdin"], { code });
    const secret = code.split(".").at(-1)!;
    const credential = JSON.parse(readFileSync(join(l.serviceHome, ".config/running-man/worker.json"), "utf8")).token as string;
    expect(credential.length).toBeGreaterThan(20);
    for (const call of l.machine.calls) {
      expect(call.argv.join(" ")).not.toContain(code);
      expect(call.argv.join(" ")).not.toContain(secret);
      expect(call.argv.join(" ")).not.toContain(credential);
      expect(JSON.stringify(call.env ?? {})).not.toContain(secret);
    }
    for (const escalation of l.escalations) expect(escalation.argv.join(" ")).not.toContain(secret);
    // It travelled on standard input, to `sudo` and to the part run as the account.
    expect(l.escalations[0]!.stdin).toBe(`${code}\n`);
    expect(l.machine.calls.find((call) => call.argv[0] === "runuser")!.stdin).toBe(`${code}\n`);
    expect(l.everything.join("\n")).not.toContain(secret);
    expect(l.everything.join("\n")).not.toContain(credential);
  });

  test("the part run as the account has none of the caller's environment", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) });
    const runuser = l.machine.calls.find((call) => call.argv[0] === "runuser")!.argv;
    expect(runuser.slice(0, 8)).toEqual(["runuser", "-u", "running-man", "--", "/usr/bin/env", "-i", "HOME=/var/lib/running-man", "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"]);
    expect(runuser.slice(8)).toEqual(["/opt/running-man/current/running-man-worker", "setup", "--host-stage", "host", "--code-stdin"]);
  });

  test("as root it asks for nothing more, and the result is the same", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    l.machine.uid = "0";
    expect(await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) })).toBe(EXIT.ok);
    expect(l.escalations).toEqual([]);
    expect(l.out.join("\n")).toContain("[ 7/14] Administrator rights: already");
    expect(await loadState(l.serviceHome)).not.toBeNull();
    expect(existsSync(join(l.root, "root/.config"))).toBe(false);
  });

  test("run again it changes nothing, needs no code, and pairs nothing twice", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) });
    const before = { unit: { ...l.machine.unit }, hosts: await hostsOf(h), useradds: l.machine.calls.filter((call) => call.argv[0] === "useradd").length };
    expect(await l.run(["setup"], { program: l.installed() })).toBe(EXIT.ok);
    expect(steps(l.out)).toEqual([
      "[ 1/14] Platform: done",
      "[ 2/14] Engine: done",
      "[ 3/14] Fetch: already",
      "[ 4/14] Checksum: already",
      "[ 5/14] Runs here: done",
      "[ 6/14] Existing install: already",
      "[ 7/14] Administrator rights: done",
      "[ 8/14] Service account: already",
      "[ 9/14] Program: already",
      "[10/14] Offer: done",
      "[11/14] Pair: already",
      "[12/14] Limits: already",
      "[13/14] Service: already",
      "[14/14] Contact: done",
    ]);
    expect(l.machine.unit).toEqual(before.unit);
    expect(await hostsOf(h)).toEqual(before.hosts);
    expect(l.machine.calls.filter((call) => call.argv[0] === "useradd")).toHaveLength(before.useradds);
  });

  test("run again it repairs what is missing: the unit, the link, the service that was stopped", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) });
    writeFileSync(join(l.root, "etc/systemd/system/running-man-worker.service"), "[Service]\nExecStart=/bin/false\n");
    l.machine.unit.active = false;
    l.machine.unit.enabled = false;
    expect(await l.run(["setup"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain("[13/14] Service: done");
    expect(readFileSync(join(l.root, "etc/systemd/system/running-man-worker.service"), "utf8")).toBe(unitText({ account: "running-man", home: "/var/lib/running-man" }));
    expect(l.machine.unit).toMatchObject({ enabled: true, active: true });
    expect(await hostsOf(h)).toHaveLength(1);
    // The name people type, when it has gone.
    const name = join(l.root, "usr/local/bin/running-man-worker");
    rmSync(name);
    expect(await l.run(["setup"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain("[ 9/14] Program: done");
    expect(readlinkSync(name)).toBe("/opt/running-man/current/running-man-worker");
  });

  test("an unexpected failure before the pairing undoes what the run made, so that the next run is not told the account is someone else's", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    const code = await pairingToken(h);
    l.machine.failures.set("usermod", "usermod: cannot lock /etc/group; try again later.");
    expect(await l.run(["setup", "--code-stdin"], { code })).toBe(EXIT.error);
    expect(l.output()).toContain("usermod failed: usermod: cannot lock /etc/group; try again later.");
    expect(l.machine.accounts.size).toBe(0);
    expect(existsSync(join(l.root, "opt/running-man"))).toBe(false);
    l.machine.failures.clear();
    expect(await l.run(["setup", "--code-stdin"], { code })).toBe(EXIT.ok);
    expect(await hostsOf(h)).toHaveLength(1);
  });

  test("limits are proposed from what the engine has and never exceed it", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    l.machine.engine = { ...l.machine.engine, NCPU: 8, MemTotal: 16 * GIB };
    await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) });
    const limit = JSON.parse(readFileSync(join(l.serviceHome, ".config/running-man/limits.json"), "utf8"));
    const resources = JSON.parse(readFileSync(join(l.serviceHome, ".config/running-man/resources.json"), "utf8"));
    expect(limit.maxRunners * resources.cpus).toBeLessThanOrEqual(8);
    expect(limit.maxRunners * resources.memoryBytes).toBeLessThanOrEqual(16 * GIB);
    expect(l.out.find((line) => line.startsWith("[12/14]"))).toContain("from the engine's 8 CPUs and 16 GiB");
  });
});

describe("on a managed host, someone who is not the service account", () => {
  test("is told whom to run the command as, instead of 'not paired' — and cannot pair a second time as the wrong user", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) });
    for (const command of [["status"], ["check"], ["limit", "2"], ["update"]]) {
      expect(await l.run(command, { program: l.installed() })).toBe(EXIT.refused);
      expect(l.err.join("\n")).toBe(`This host's worker runs as its own user, \`running-man\`, which holds the pairing. Run: sudo -u running-man running-man-worker ${command.join(" ")}`);
    }
    const code = await pairingToken(h);
    expect(await l.run(["pair"], { program: l.installed(), code })).toBe(EXIT.refused);
    expect(l.err.join("\n")).toContain("Run: sudo -u running-man running-man-worker pair\n");
    expect(l.err.join("\n")).not.toContain(code);
    expect(await hostsOf(h)).toHaveLength(1);
    // With the code as an argument, that is what is refused, and first: it needs to know nothing of the host.
    expect(await l.run(["pair", code], { program: l.installed() })).toBe(EXIT.refused);
    expect(l.err.join("\n")).toBe(sentence("code_as_argument"));
    expect(l.everything.join("\n")).not.toContain(code);
    expect(await hostsOf(h)).toHaveLength(1);
    // The account itself is answered.
    expect(await l.run(["status"], { as: "service" })).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain("Can update itself: yes");
  });
});

describe("setup refuses, and leaves nothing half-installed", () => {
  const nothingLeft = (l: ReturnType<typeof lifecycle>) => {
    expect(existsSync(join(l.root, "opt/running-man"))).toBe(false);
    expect(existsSync(join(l.root, "etc/systemd/system/running-man-worker.service"))).toBe(false);
    expect(existsSync(join(l.root, "usr/local/bin/running-man-worker"))).toBe(false);
    expect((l.machine as FakeLinuxHost).accounts.size).toBe(0);
    expect((l.machine as FakeLinuxHost).unit).toMatchObject({ enabled: false, active: false });
  };

  test("no code: refused before rights are asked for", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    expect(await l.run(["setup"])).toBe(EXIT.refused);
    expect(l.output()).toContain("Pair: refused");
    nothingLeft(l);
    expect(await hostsOf(h)).toEqual([]);
  });

  test("a code that was already used: what was created is removed again", async () => {
    const h = createHarness();
    const code = await pairingToken(h);
    await lifecycle(h).run(["setup", "--code-stdin"], { code });
    const l = lifecycle(h);
    expect(await l.run(["setup", "--code-stdin"], { code })).toBe(EXIT.refused);
    expect(l.output()).toMatch(/\[11\/14\] Pair: refused/);
    expect(l.output()).toContain("Nothing was left installed");
    nothingLeft(l);
    expect(await hostsOf(h)).toHaveLength(1);
  });

  test("rights declined: nothing changed, and it says so", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    l.machine.sudo = "declines";
    expect(await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) })).toBe(EXIT.refused);
    expect(l.output()).toContain("Administrator rights: refused");
    nothingLeft(l);
    expect(await hostsOf(h)).toEqual([]);
  });

  test("no sudo: it names the command to run as the administrator", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    l.machine.sudo = "missing";
    expect(await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) })).toBe(EXIT.refused);
    // The whole procedure again, as root, which then asks for nothing: not a part of it, which would skip what comes before.
    expect(l.output()).toContain(`As root, run: \`${l.program} setup\``);
    expect(l.output()).not.toContain("--system");
    expect(l.escalations).toEqual([]);
    nothingLeft(l);
  });

  test("no sudo, started by the script: it does not name a program in the download, which is deleted when it ends", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    l.machine.sudo = "missing";
    const staged = mkdtempSync(join(tmpdir(), "running-man."));
    copyFileSync(l.program, join(staged, LIFECYCLE.program));
    expect(await l.run(["setup", "--staged", staged, "--code-stdin"], { code: await pairingToken(h), program: join(staged, LIFECYCLE.program) })).toBe(EXIT.refused);
    expect(l.output()).toContain("[privileges_unavailable]");
    expect(existsSync(staged)).toBe(false);
    expect(l.output()).not.toContain(staged);
    expect(l.output()).toContain("the same line again");
  });

  test("rights are one step with one result: given, or refused — never both", async () => {
    const h = createHarness();
    const given = lifecycle(h);
    expect(await given.run(["setup", "--code-stdin", "--json"], { code: await pairingToken(h) })).toBe(EXIT.ok);
    expect(parseRecords(given.out.join("\n")).records.filter((record) => record.step === "privileges").map((record) => record.result)).toEqual(["done"]);
    const declined = lifecycle(createHarness());
    declined.machine.sudo = "declines";
    expect(await declined.run(["setup", "--code-stdin", "--json"], { code: "x" })).toBe(EXIT.refused);
    expect(parseRecords(declined.out.join("\n")).records.filter((record) => record.step === "privileges").map((record) => record.result)).toEqual(["refused"]);
  });

  test("the file that says rights were given is created, never written through: a path that exists, or a link, is left as it is", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    const kept = join(l.userHome, "kept.txt");
    writeFileSync(kept, "not to be emptied\n");
    const link = join(l.userHome, "link");
    symlinkSync(kept, link);
    l.machine.uid = "0";
    for (const marker of [kept, link]) {
      for (const command of ["setup", "remove"]) {
        await l.run([command, "--system", "--marker", marker]);
        expect(readFileSync(kept, "utf8")).toBe("not to be emptied\n");
      }
    }
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
  });

  test("a release base in the environment is not written down by setup, as root or through sudo", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    l.machine.uid = "0";
    const { main } = await import("../main");
    expect(await main(["setup", "--code-stdin"], { ...l.io(l.program, await pairingToken(h)), env: { RUNNING_MAN_RELEASE_BASE: "https://mirror.example/releases" } })).toBe(EXIT.ok);
    expect(readFileSync(join(l.root, "opt/running-man/install.json"), "utf8")).not.toContain("mirror.example");
    expect(Object.keys((await readInstall(join(l.root, "opt/running-man")))!).sort()).toEqual(["account", "createdAccount", "installedAt", "installedBy", "layout", "service"]);
  });

  test("no engine group, an account of that name that setup did not make, no systemd, a CPU too old", async () => {
    const h = createHarness();
    const noGroup = lifecycle(h);
    noGroup.machine.groups.clear();
    expect(await noGroup.run(["setup", "--code-stdin"], { code: "x" })).toBe(EXIT.refused);
    expect(noGroup.output()).toContain("Service account: refused");
    nothingLeft(noGroup);

    const taken = lifecycle(h);
    taken.machine.accounts.set("running-man", { groups: new Set(["running-man"]), home: "/home/running-man" });
    expect(await taken.run(["setup", "--code-stdin"], { code: "x" })).toBe(EXIT.refused);
    expect(taken.output()).toContain("Service account: refused");
    expect(taken.machine.accounts.get("running-man")!.groups.has("docker")).toBe(false);
    expect(existsSync(join(taken.root, "opt/running-man"))).toBe(false);

    const bare = lifecycle(h, new FakeLinuxHost("x64"));
    const { rmSync } = await import("fs");
    rmSync(join(bare.root, "run/systemd/system"), { recursive: true });
    expect(await bare.run(["setup", "--code-stdin"], { code: "x" })).toBe(EXIT.refused);
    expect(bare.output()).toContain("Platform: refused");
    expect(bare.escalations).toEqual([]);

    const old = lifecycle(h);
    old.machine.files["/proc/cpuinfo"] = "model name\t: Old CPU\nflags\t\t: fpu sse sse2\n";
    expect(await old.run(["setup", "--code-stdin"], { code: "x" })).toBe(EXIT.refused);
    expect(old.output()).toContain("Platform: refused");
    expect(old.escalations).toEqual([]);
  });

  test("limits that exceed the machine are refused before the code is spent", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    const code = await pairingToken(h);
    expect(await l.run(["setup", "--code-stdin", "--max", "4", "--cpus", "64"], { code })).toBe(EXIT.refused);
    expect(l.output()).toContain("Limits: refused");
    nothingLeft(l);
    expect(await hostsOf(h)).toEqual([]);
    // The code is still good.
    const again = lifecycle(h);
    expect(await again.run(["setup", "--code-stdin"], { code })).toBe(EXIT.ok);
  });

  test("the checksum beside a carried program must match it", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    writeFileSync(join(l.download, "SHA256SUMS"), l.sums("9.9.9"));
    expect(await l.run(["setup", "--code-stdin"], { code: "x" })).toBe(EXIT.refused);
    expect(l.output()).toContain("Checksum: refused");
    expect(l.escalations).toEqual([]);
  });
});

describe("setup on a machine paired by hand", () => {
  test("keeps the pairing, moves it to the service account, and asks for no code", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    l.machine.mayUseEngine = true;
    expect(await l.run(["pair", "--code-stdin"], { code: await pairingToken(h) })).toBe(EXIT.ok);
    const before = await loadState(l.userHome);
    expect(await l.run(["setup"])).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain("[ 6/14] Existing install: done — found a pairing made by hand");
    expect(l.out.join("\n")).toContain("[11/14] Pair: already");
    expect(await loadState(l.serviceHome)).toEqual(before!);
    expect(existsSync(join(l.userHome, ".config/running-man/worker.json"))).toBe(false);
    expect(await hostsOf(h)).toHaveLength(1);
    expect(l.machine.unit.active).toBe(true);
  });

  test("the program a by-hand install left under the name people type is not deleted, and setup says that it is what the name starts", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    l.machine.mayUseEngine = true;
    expect(await l.run(["pair", "--code-stdin"], { code: await pairingToken(h) })).toBe(EXIT.ok);
    const name = join(l.root, "usr/local/bin/running-man-worker");
    mkdirSync(join(l.root, "usr/local/bin"), { recursive: true });
    writeFileSync(name, "running-man-worker 0.6.2\n", { mode: 0o755 });
    expect(await l.run(["setup"])).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain("[ 9/14] Program: warning");
    expect(l.out.join("\n")).toContain("/usr/local/bin/running-man-worker is an earlier program that setup did not put there");
    expect(readFileSync(name, "utf8")).toBe("running-man-worker 0.6.2\n");
    // Removed by the operator, the next run puts the link there; removal of the host then takes only that link.
    rmSync(name);
    expect(await l.run(["setup"], { program: l.installed() })).toBe(EXIT.ok);
    expect(lstatSync(name).isSymbolicLink()).toBe(true);
  });

  test("a unit written by hand whose pairing is another account's is not replaced: setup refuses before it asks for rights or uses the code", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    // As the steps by hand of earlier releases leave a host: a unit of the service's name, run as a user of its own.
    const unit = join(l.root, "etc/systemd/system/running-man-worker.service");
    mkdirSync(join(l.root, "etc/systemd/system"), { recursive: true });
    const byHand = "[Service]\nUser=runningman\nExecStart=/usr/local/bin/running-man-worker run\nRestart=always\n";
    writeFileSync(unit, byHand);
    l.machine.unit.active = true;
    const code = await pairingToken(h);
    expect(await l.run(["setup", "--code-stdin"], { code })).toBe(EXIT.refused);
    expect(l.output()).toContain("[ 6/14] Existing install: refused [other_worker_running]");
    expect(l.output()).toContain("/etc/systemd/system/running-man-worker.service, whose pairing is not in this account's home");
    expect(l.escalations).toEqual([]);
    expect(readFileSync(unit, "utf8")).toBe(byHand);
    expect(l.machine.unit.active).toBe(true);
    expect(l.machine.calls.filter((call) => call.argv[0] === "systemctl")).toEqual([]);
    expect(l.machine.accounts.size).toBe(0);
    // The code was not used: no second host beside the one that unit runs.
    expect(await hostsOf(h)).toEqual([]);
    // As the administrator it is the same.
    l.machine.uid = "0";
    expect(await l.run(["setup", "--code-stdin"], { code })).toBe(EXIT.refused);
    expect(readFileSync(unit, "utf8")).toBe(byHand);
    expect(await hostsOf(h)).toEqual([]);
  });

  test("is refused while a runner is running there: the worker would be stopped, and its runner with it", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    l.machine.mayUseEngine = true;
    expect(await l.run(["pair", "--code-stdin"], { code: await pairingToken(h) })).toBe(EXIT.ok);
    const before = await loadState(l.userHome);
    l.machine.containers.set("c1", { id: "c1", name: "rm-a-b", runnerId: "rnr_a", hostId: "host_a", exit: () => {} });
    expect(await l.run(["setup"])).toBe(EXIT.refused);
    expect(l.output()).toContain("[ 9/14] Program: refused [busy]");
    // Nothing was moved or started, and the runner is still there.
    expect(await loadState(l.userHome)).toEqual(before!);
    expect(existsSync(join(l.root, "etc/systemd/system/running-man-worker.service"))).toBe(false);
    expect(l.machine.unit.active).toBe(false);
    expect(l.machine.containers.size).toBe(1);
    expect(l.machine.accounts.size).toBe(0);
    expect(existsSync(join(l.root, "opt/running-man"))).toBe(false);
    // Once it has ended, the same command goes through.
    l.machine.containers.clear();
    expect(await l.run(["setup"])).toBe(EXIT.ok);
  });
});

describe("setup on a Mac", () => {
  test("needs no rights: the program in the user's library, signed, paired into the Keychain, a login service", async () => {
    const h = createHarness();
    const l = lifecycle(h, new FakeMacHost());
    expect(await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) })).toBe(EXIT.ok);
    const said = l.out.join("\n");
    expect(said).toContain("[ 7/14] Administrator rights: not applicable");
    expect(said).toContain("[ 8/14] Service account: not applicable");
    expect(said).toContain("[13/14] Service: done — a login service: it starts when this user logs in");
    expect(l.escalations).toEqual([]);
    const root = join(l.userHome, "Library/Application Support/running-man");
    expect(lstatSync(join(root, "current")).isSymbolicLink()).toBe(true);
    expect((l.machine as FakeMacHost).signed.has(join(root, "versions", VERSION, "running-man-worker"))).toBe(true);
    const plist = readFileSync(join(l.userHome, "Library/LaunchAgents/io.get2know.running-man.worker.plist"), "utf8");
    expect(plist).toContain("<string>/bin/sh</string>");
    expect(plist).toContain(`<string>${join(root, "start")}</string>`);
    expect(readFileSync(join(root, "start"), "utf8")).toContain('exec "$root/current/running-man-worker" run');
    expect((await loadState(l.userHome))!.tokenStore).toBe("keychain");
    // Again: nothing changes.
    expect(await l.run(["setup"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain("[13/14] Service: already");
    expect(await hostsOf(h)).toHaveLength(1);
  });

  test("a program that cannot be signed is refused and nothing is left", async () => {
    const h = createHarness();
    const mac = new FakeMacHost();
    mac.codesign = "fails";
    const l = lifecycle(h, mac);
    expect(await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) })).toBe(EXIT.refused);
    expect(l.output()).toContain("Program: refused");
    expect(existsSync(join(l.userHome, "Library/Application Support/running-man"))).toBe(false);
    expect(await hostsOf(h)).toEqual([]);
  });
});

describe("--json", () => {
  test("one record a step, and nothing else on standard output", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    await l.run(["setup", "--code-stdin", "--json"], { code: await pairingToken(h) });
    const { records, other } = parseRecords(l.out.join("\n"));
    expect(other.filter((line) => line.trim() !== "")).toEqual([]);
    expect(records.map((record) => record.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    expect(records.every((record) => record.procedure === "setup" && record.of === 14)).toBe(true);
  });
});
