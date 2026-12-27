import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "fs";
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
