import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { createHarness, selectRepo } from "../../tests/support";
import { pairingToken } from "../harness";
import { EXIT } from "../main";
import { directory } from "../state";
import { REMOVE_NOW_PHRASE } from "./remove";
import { FakeMacHost, lifecycle } from "./testing";

const steps = (lines: string[]) => lines.filter((line) => /^\[\d\/9\]/.test(line)).map((line) => line.replace(/ — .*$/, ""));
const hostsOf = async (h: ReturnType<typeof createHarness>) => (await h.json(h.operator("GET", "/api/state"))).hosts as Array<{ id: string }>;

async function installed() {
  const h = createHarness();
  await selectRepo(h);
  const l = lifecycle(h);
  expect(await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) })).toBe(EXIT.ok);
  return { h, l };
}

describe("remove on a Linux host", () => {
  test("drains and unpairs at the server, stops the service, and takes away what setup made — and nothing else", async () => {
    const { h, l } = await installed();
    const image = `sha256:${"c".repeat(64)}`;
    writeFileSync(join(directory(l.serviceHome), "pulled-images.json"), JSON.stringify({ images: [image, "not-an-id; rm -rf /"] }));
    l.machine.calls.length = 0;
    // As the operator: rights once.
    l.escalations.length = 0;
    expect(await l.run(["remove"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.escalations).toHaveLength(1);
    expect(steps(l.out)).toEqual([
      "[1/9] Drain: done",
      "[2/9] Unpair: done",
      "[3/9] Stop the service: done",
      "[4/9] Containers: done",
      "[5/9] Service: done",
      "[6/9] Credential: done",
      "[7/9] Files: done",
      "[8/9] Service account: done",
      "[9/9] Report: done",
    ]);
    expect(await hostsOf(h)).toEqual([]);
    expect(existsSync(join(l.root, "opt/running-man"))).toBe(false);
    expect(existsSync(join(l.root, "etc/systemd/system/running-man-worker.service"))).toBe(false);
    expect(existsSync(join(l.root, "usr/local/bin/running-man-worker"))).toBe(false);
    expect(existsSync(l.serviceHome)).toBe(false);
    expect(l.machine.accounts.size).toBe(0);
    expect(l.machine.unit).toMatchObject({ active: false, enabled: false });
    // The engine, its group and everything else on the machine are left.
    expect(l.machine.groups.has("docker")).toBe(true);
    const ran = l.machine.calls.map((call) => call.argv.join(" "));
    expect(ran).toContain(`docker image rm ${image}`);
    expect(ran.filter((line) => line.startsWith("docker image rm"))).toHaveLength(1);
    expect(ran.some((line) => /groupdel|apt|docker system prune|docker rmi/.test(line))).toBe(false);
    // The host credential was asked of the server as the account that holds it, and was never an argument.
    expect(ran.filter((line) => line.startsWith("runuser -u running-man")).length).toBeGreaterThanOrEqual(2);
  });

  test("run again there is nothing to do, and it says so", async () => {
    const { l } = await installed();
    l.machine.uid = "0";
    expect(await l.run(["remove"], { program: l.installed() })).toBe(EXIT.ok);
    expect(await l.run(["remove"])).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain("there is nothing of Running Man's to remove on this machine");
    expect(steps(l.out).filter((line) => line.endsWith(": done"))).toEqual(["[9/9] Report: done"]);
  });

  test("cleans the machine when the server cannot be asked, and says the server was not told", async () => {
    const { h, l } = await installed();
    const [host] = await hostsOf(h);
    await h.operator("POST", `/api/hosts/${host!.id}/revoke`, { confirm: true });
    l.machine.uid = "0";
    expect(await l.run(["remove"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain("[1/9] Drain: not applicable");
    expect(l.out.join("\n")).toContain("[9/9] Report: warning");
    expect(existsSync(join(l.root, "opt/running-man"))).toBe(false);
    expect(l.machine.accounts.size).toBe(0);
  });

  const aRunner = (l: Awaited<ReturnType<typeof installed>>["l"]) =>
    l.machine.containers.set("c1", { id: "c1", name: "rm-rack-01-abc123", runnerId: "rnr_abc123", hostId: "host_a", exit: () => {} });
  const untouched = (l: Awaited<ReturnType<typeof installed>>["l"]) => {
    expect(existsSync(join(l.root, "opt/running-man/install.json"))).toBe(true);
    expect(existsSync(join(l.root, "etc/systemd/system/running-man-worker.service"))).toBe(true);
    expect(existsSync(join(directory(l.serviceHome), "worker.json"))).toBe(true);
    expect(l.machine.unit).toMatchObject({ active: true, enabled: true });
    expect(l.machine.accounts.has("running-man")).toBe(true);
    expect(l.machine.containers.size).toBe(1);
    expect(l.machine.calls.some((call) => call.argv[0] === "systemctl" && ["stop", "disable"].includes(call.argv[1]!))).toBe(false);
    expect(l.machine.calls.some((call) => call.argv[0] === "docker" && call.argv[1] === "rm")).toBe(false);
  };

  test("when the server cannot be asked and a runner is running on the machine, nothing is ended without `--now` and the typed confirmation", async () => {
    const { h, l } = await installed();
    const [host] = await hostsOf(h);
    await h.operator("POST", `/api/hosts/${host!.id}/revoke`, { confirm: true });
    aRunner(l);
    l.machine.uid = "0";
    l.machine.calls.length = 0;
    // Without `--now`: named, refused, nothing changed.
    expect(await l.run(["remove"], { program: l.installed() })).toBe(EXIT.refused);
    expect(l.out.join("\n")).toContain("1 runner(s) are running on this machine and may be in the middle of a job: rnr_abc123");
    expect(l.out.join("\n")).toContain("[1/9] Drain: refused [busy_declined]");
    expect(steps(l.out)).toEqual(["[1/9] Drain: refused [busy_declined]"]);
    untouched(l);
    // With `--now` and anything but the phrase: the same.
    for (const typed of ["", "yes", "END THESE JOBS"]) {
      l.answers.push(typed);
      expect(await l.run(["remove", "--now", "--yes"], { program: l.installed() })).toBe(EXIT.refused);
      expect(steps(l.out)).toEqual(["[1/9] Drain: refused [busy_declined]"]);
      untouched(l);
    }
    // With `--now` and the phrase: it goes on, and says what it did not wait for.
    l.answers.push(REMOVE_NOW_PHRASE);
    expect(await l.run(["remove", "--now"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out.join("\n")).toMatch(/\[1\/9\] Drain: warning — .*not waiting, as confirmed: rnr_abc123/);
    expect(existsSync(join(l.root, "opt/running-man"))).toBe(false);
    expect(l.machine.accounts.size).toBe(0);
  });

  test("`--now` with a job running, as the server says: the job is named, and only the typed phrase ends it", async () => {
    const real = createHarness();
    await selectRepo(real);
    // The server as it is, except that it says of this host what it would say while a job runs on it.
    const job = "https://github.com/octo/repo/actions/runs/7/job/9";
    const asked: Array<Record<string, unknown>> = [];
    const h = {
      ...real,
      app: {
        request: async (path: string, init?: RequestInit) => {
          if (path !== "/worker/v1/leave") return real.app.request(path, init);
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          asked.push(body);
          if (body.action === "drain") return Response.json({ runners: 1, busy: [{ runnerName: "rm-rack-01-abc123", jobUrl: job }] });
          return real.app.request(path, init);
        },
      },
    } as typeof real;
    const l = lifecycle(h);
    expect(await l.run(["setup", "--code-stdin"], { code: await pairingToken(real) })).toBe(EXIT.ok);
    l.machine.uid = "0";
    l.machine.calls.length = 0;
    // Declined: the server was asked to drain and nothing else; the host is still paired and the machine as it was.
    l.answers.push("no");
    expect(await l.run(["remove", "--now"], { program: l.installed() })).toBe(EXIT.refused);
    expect(l.out.join("\n")).toContain(`Running now, and ended if you go on: ${job}`);
    expect(steps(l.out)).toEqual(["[1/9] Drain: refused [busy_declined]"]);
    expect(asked).toEqual([{ action: "drain" }]);
    expect(await hostsOf(real)).toHaveLength(1);
    expect(existsSync(join(l.root, "opt/running-man/install.json"))).toBe(true);
    expect(l.machine.unit.active).toBe(true);
    expect(l.machine.calls.some((call) => call.argv[0] === "systemctl" && call.argv[1] === "stop")).toBe(false);
    // Confirmed: the server is told that the jobs may end, and only then.
    asked.length = 0;
    l.answers.push(REMOVE_NOW_PHRASE);
    expect(await l.run(["remove", "--now"], { program: l.installed() })).toBe(EXIT.ok);
    expect(asked).toEqual([{ action: "drain" }, { action: "unpair", force: true }]);
    expect(l.out.join("\n")).toContain(`[1/9] Drain: warning — not waiting, as confirmed: ${job}`);
    expect(await hostsOf(real)).toEqual([]);
    expect(existsSync(join(l.root, "opt/running-man"))).toBe(false);
  });

  test("without `--now` it waits for the job the server names, and unpairs without the confirmation once the host is empty", async () => {
    const real = createHarness();
    await selectRepo(real);
    const job = "https://github.com/octo/repo/actions/runs/7/job/9";
    const asked: Array<Record<string, unknown>> = [];
    let drains = 0;
    const h = {
      ...real,
      app: {
        request: async (path: string, init?: RequestInit) => {
          if (path !== "/worker/v1/leave") return real.app.request(path, init);
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          asked.push(body);
          // Busy for the first two questions, then finished.
          if (body.action === "drain" && ++drains <= 2) return Response.json({ runners: 1, busy: [{ runnerName: "rm-rack-01-abc123", jobUrl: job }] });
          return real.app.request(path, init);
        },
      },
    } as typeof real;
    const l = lifecycle(h);
    expect(await l.run(["setup", "--code-stdin"], { code: await pairingToken(real) })).toBe(EXIT.ok);
    l.machine.uid = "0";
    expect(await l.run(["remove"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out.filter((line) => line === `Waiting for: ${job}`)).toHaveLength(1);
    expect(asked).toEqual([{ action: "drain" }, { action: "drain" }, { action: "drain" }, { action: "unpair", force: false }]);
    expect(l.out.join("\n")).toContain("[1/9] Drain: done");
  });

  test("the install record is the service account's to write: a name in it that is not a user name, or names someone's account, deletes nothing", async () => {
    const { l } = await installed();
    const record = join(l.root, "opt/running-man/install.json");
    const original = JSON.parse(await Bun.file(record).text());
    // A person's account, as the system knows it: a home of its own and a shell.
    l.machine.accounts.set("alice", { groups: new Set(["alice", "sudo"]), home: "/home/alice" });
    const getent = l.machine.run.bind(l.machine);
    l.machine.run = async (argv, options) => (argv.join(" ") === "getent passwd alice" ? { exitCode: 0, stdout: "alice:x:1000:1000:Alice:/home/alice:/bin/bash\n", stderr: "" } : getent(argv, options));
    mkdirSync(join(l.root, "home/alice/.config/running-man"), { recursive: true });
    writeFileSync(join(l.root, "home/alice/.config/running-man/kept"), "kept\n");
    l.machine.uid = "0";
    for (const account of ["alice", "../../home/alice", "running-man\nExecStartPre=+/bin/sh"]) {
      writeFileSync(record, JSON.stringify({ ...original, account, createdAccount: true }));
      l.machine.calls.length = 0;
      await l.run(["remove", "--keep-images"], { program: l.installed() });
      expect(l.machine.calls.filter((call) => call.argv[0] === "userdel").map((call) => call.argv.at(-1))).not.toContain(account);
      expect(l.machine.accounts.has("alice")).toBe(true);
      expect(existsSync(join(l.root, "home/alice/.config/running-man/kept"))).toBe(true);
      // Put back for the next name: the program root went with the removal.
      mkdirSync(join(l.root, "opt/running-man"), { recursive: true });
    }
  });

  test("an account setup did not make is left", async () => {
    const { l } = await installed();
    const record = join(l.root, "opt/running-man/install.json");
    writeFileSync(record, JSON.stringify({ ...JSON.parse(await Bun.file(record).text()), createdAccount: false }));
    l.machine.uid = "0";
    expect(await l.run(["remove"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain("[8/9] Service account: already — running-man was not created by setup and is left");
    expect(l.machine.accounts.has("running-man")).toBe(true);
  });

  test("--keep-images leaves the runner images", async () => {
    const { l } = await installed();
    writeFileSync(join(directory(l.serviceHome), "pulled-images.json"), JSON.stringify({ images: [`sha256:${"c".repeat(64)}`] }));
    l.machine.uid = "0";
    expect(await l.run(["remove", "--keep-images"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.machine.calls.some((call) => call.argv.join(" ").startsWith("docker image rm"))).toBe(false);
  });

  test("rights declined: nothing is removed", async () => {
    const { h, l } = await installed();
    l.machine.sudo = "declines";
    expect(await l.run(["remove"], { program: l.installed() })).toBe(EXIT.refused);
    expect(l.output()).toContain("[privileges_declined]");
    expect(existsSync(join(l.root, "opt/running-man"))).toBe(true);
    expect(await hostsOf(h)).toHaveLength(1);
  });
});

describe("the stand-in service of these tests", () => {
  // The cause of a failure seen once in a full run ("--keep-images leaves the runner images": ENOENT writing
  // last-contact.json.<pid>.tmp). Starting the service set its first report going and did not wait for it, so a removal
  // that followed could delete the directory between the report's mkdir and its write.
  test("starting it answers only when its first report is written, so nothing of it is still in flight when the next command runs", async () => {
    const { l } = await installed();
    const contact = join(directory(l.serviceHome), "last-contact.json");
    rmSync(contact, { force: true });
    l.machine.uid = "0";
    expect((await l.machine.run(["systemctl", "restart", "running-man-worker"])).exitCode).toBe(0);
    expect(existsSync(contact)).toBe(true);
    // And a removal straight after finds nothing being written under what it deletes.
    expect(await l.run(["remove"], { program: l.installed() })).toBe(EXIT.ok);
    expect(existsSync(l.serviceHome)).toBe(false);
  });
});

describe("the server's side of a removal", () => {
  test("a host can drain and unpair itself only; a host that holds runners is not unpaired without the confirmation", async () => {
    const { h, l } = await installed();
    const token = JSON.parse(await Bun.file(join(directory(l.serviceHome), "worker.json")).text()).token as string;
    const call = (body: unknown) => h.app.request("/worker/v1/leave", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await call({ action: "nonsense" })).status).toBe(400);
    expect((await h.app.request("/worker/v1/leave", { method: "POST", body: "{}" })).status).toBe(401);
    expect(await (await call({ action: "drain" })).json()).toEqual({ runners: 0, busy: [] });
    expect(await (await call({ action: "unpair" })).json()).toEqual({ unpaired: true });
    // The credential is gone with the pairing.
    expect((await call({ action: "drain" })).status).toBe(401);
    expect(REMOVE_NOW_PHRASE).toBe("end these jobs");
  });
});

describe("remove on a Mac", () => {
  test("no rights: the login service, the Keychain item, the program and the logs go", async () => {
    const h = createHarness();
    const l = lifecycle(h, new FakeMacHost());
    await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) });
    mkdirSync(join(l.userHome, "Library/Logs/running-man"), { recursive: true });
    expect(l.machine.keychain.size).toBe(1);
    expect(await l.run(["remove"], { program: l.installed() })).toBe(EXIT.ok);
    expect(l.escalations).toEqual([]);
    expect(l.out.join("\n")).toContain("[8/9] Service account: not applicable");
    expect(l.machine.keychain.size).toBe(0);
    expect(existsSync(join(l.userHome, "Library/Application Support/running-man"))).toBe(false);
    expect(existsSync(join(l.userHome, "Library/LaunchAgents/io.get2know.running-man.worker.plist"))).toBe(false);
    expect(existsSync(join(l.userHome, "Library/Logs/running-man"))).toBe(false);
    expect(await hostsOf(h)).toEqual([]);
  });
});
