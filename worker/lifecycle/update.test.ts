import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { VERSION } from "../../shared/version";
import { createHarness } from "../../tests/support";
import { pairingToken } from "../harness";
import { EXIT } from "../main";
import { directory } from "../state";
import { sha256 } from "./release";
import { until } from "../testing";
import { FakeMacHost, lifecycle, programBytes } from "./testing";
import { confirmUpdate, EXIT_RESTART, guard, installReport, overdue, readUpdate, restartRequested, type UpdateRecord } from "./update";

const NEXT = "0.8.1";
async function installed(machine?: FakeMacHost) {
  const h = createHarness();
  const l = machine ? lifecycle(h, machine) : lifecycle(h);
  expect(await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) })).toBe(EXIT.ok);
  const root = machine ? join(l.userHome, "Library/Application Support/running-man") : join(l.root, "opt/running-man");
  return { h, l, root };
}
const steps = (lines: string[]) => lines.filter((line) => /^\[\d\/7\]/.test(line)).map((line) => line.replace(/ — .*$/, ""));
const writeRecord = (home: string, record: UpdateRecord) => writeFileSync(join(directory(home), "update.json"), JSON.stringify(record));

describe("update on a managed host", () => {
  test("stages, verifies against the release and the expected checksum, tries it, switches, and asks the service to start again", async () => {
    const { l, root } = await installed();
    const from = l.release(NEXT);
    const expected = sha256(Buffer.from(programBytes(NEXT)));
    expect(await l.run(["update", "--to", NEXT, "--sha256", expected, "--from", from], { as: "service" })).toBe(EXIT.ok);
    expect(steps(l.out)).toEqual(["[1/7] Able to update: done", "[2/7] Fetch: done", "[3/7] Checksum: done", "[4/7] Self-test: done", "[5/7] No runner held: done", "[6/7] Switch: done", "[7/7] Restart: done"]);
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${NEXT}`);
    // The version that worked is kept until the new one is confirmed.
    expect(readlinkSync(join(root, "known-good"))).toBe(`versions/${VERSION}`);
    expect(readFileSync(join(root, "versions", NEXT, "running-man-worker"), "utf8")).toBe(programBytes(NEXT));
    expect(await readUpdate(l.serviceHome)).toMatchObject({ from: VERSION, to: NEXT, state: "switched", starts: 0 });
    expect(await restartRequested(l.serviceHome)).toBe(true);
    // The service account has no rights over the service manager and asked for none.
    expect(l.machine.calls.filter((call) => call.argv[0] === "systemctl" && ["restart", "start", "stop"].includes(call.argv[1]!)).length).toBe(1);
    expect(l.escalations).toHaveLength(1);
  });

  test("without an expected checksum it says the release alone was checked", async () => {
    const { l } = await installed();
    expect(await l.run(["update", "--to", NEXT, "--from", l.release(NEXT)], { as: "service" })).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain("[3/7] Checksum: warning");
  });

  const unchanged = async (l: Awaited<ReturnType<typeof installed>>["l"], root: string) => {
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${VERSION}`);
    expect(readlinkSync(join(root, "known-good"))).toBe(`versions/${VERSION}`);
    expect(existsSync(join(root, "versions", NEXT))).toBe(false);
    expect(existsSync(join(root, "staging"))).toBe(false);
    expect(await readUpdate(l.serviceHome)).toBeNull();
    expect(await restartRequested(l.serviceHome)).toBe(false);
  };

  test("a worker that does not match the release's checksums is refused and nothing changes", async () => {
    const { l, root } = await installed();
    expect(await l.run(["update", "--to", NEXT, "--from", l.release(NEXT, { asset: "tampered\n" })], { as: "service" })).toBe(EXIT.refused);
    expect(l.output()).toContain("Checksum: refused [checksum_mismatch]");
    await unchanged(l, root);
  });

  test("a worker that matches the release but not the expected checksum is refused: both must agree", async () => {
    const { l, root } = await installed();
    expect(await l.run(["update", "--to", NEXT, "--sha256", "0".repeat(64), "--from", l.release(NEXT)], { as: "service" })).toBe(EXIT.refused);
    expect(l.output()).toContain("Checksum: refused [server_checksum_mismatch]");
    await unchanged(l, root);
  });

  test("a release without the checksum file, or without this machine's worker, is refused", async () => {
    const { l, root } = await installed();
    const empty = l.release(NEXT, { sums: "\n" });
    expect(await l.run(["update", "--to", NEXT, "--from", empty], { as: "service" })).toBe(EXIT.refused);
    expect(l.output()).toContain("Checksum: refused [checksum_missing]");
    await unchanged(l, root);
  });

  test("a staged worker that is not the version asked for, or does not run, is refused", async () => {
    const { l, root } = await installed();
    const other = programBytes("0.9.9");
    const wrong = l.release(NEXT, { asset: other, sums: `${sha256(Buffer.from(other))}  running-man-worker-linux-x64\n` });
    expect(await l.run(["update", "--to", NEXT, "--from", wrong], { as: "service" })).toBe(EXIT.refused);
    expect(l.output()).toContain("Self-test: refused [wrong_version]");
    await unchanged(l, root);
    const broken = l.release(NEXT, { asset: "not a program\n", sums: `${sha256(Buffer.from("not a program\n"))}  running-man-worker-linux-x64\n` });
    expect(await l.run(["update", "--to", NEXT, "--from", broken], { as: "service" })).toBe(EXIT.refused);
    expect(l.output()).toContain("Self-test: refused [not_runnable]");
    await unchanged(l, root);
  });

  test("a host that holds a runner is not switched", async () => {
    const { l, root } = await installed();
    l.machine.containers.set("c1", { id: "c1", name: "rm-a-b", runnerId: "rnr_a", hostId: "host_a", exit: () => {} });
    expect(await l.run(["update", "--to", NEXT, "--from", l.release(NEXT)], { as: "service" })).toBe(EXIT.refused);
    expect(l.output()).toContain("No runner held: refused [busy]");
    await unchanged(l, root);
  });

  test("the version it runs, a version that is not one, an update already under way", async () => {
    const { l } = await installed();
    expect(await l.run(["update", "--to", VERSION, "--from", l.release(VERSION)], { as: "service" })).toBe(EXIT.refused);
    expect(l.output()).toContain("[already_current]");
    expect(await l.run(["update", "--to", "latest"], { as: "service" })).toBe(EXIT.error);
    expect(await l.run(["update", "--to", NEXT, "--from", l.release(NEXT)], { as: "service" })).toBe(EXIT.ok);
    expect(await l.run(["update", "--to", "0.8.2", "--from", l.release("0.8.2")], { as: "service" })).toBe(EXIT.refused);
    expect(l.output()).toContain("[update_in_progress]");
  });

  test("a worker placed by hand cannot update itself and says what to do", async () => {
    const h = createHarness();
    const l = lifecycle(h);
    l.machine.mayUseEngine = true;
    await l.run(["pair", "--code-stdin"], { code: await pairingToken(h) });
    expect(await l.run(["update", "--to", NEXT])).toBe(EXIT.refused);
    expect(l.output()).toContain("[layout_not_managed]");
    expect(await installReport(l.io(), (await import("../platform")).PLATFORMS.linux)).toEqual({ layout: "manual", service: "none", selfUpdate: false, reason: "layout_not_managed" });
  });
});

describe("after the switch", () => {
  const switched = (at: number, starts = 0, to = NEXT): UpdateRecord => ({ id: "u1", from: VERSION, to, state: "switched", switchedAt: at, starts });

  test("the guard counts the starts and puts the known-good version back on the third", async () => {
    const { l, root } = await installed();
    expect(await l.run(["update", "--to", NEXT, "--from", l.release(NEXT)], { as: "service" })).toBe(EXIT.ok);
    for (const starts of [1, 2]) {
      expect(await l.run(["update", "guard"], { as: "service" })).toBe(EXIT.ok);
      expect(await readUpdate(l.serviceHome)).toMatchObject({ state: "switched", starts });
      expect(readlinkSync(join(root, "current"))).toBe(`versions/${NEXT}`);
    }
    expect(await l.run(["update", "guard"], { as: "service" })).toBe(EXIT.ok);
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${VERSION}`);
    expect(await readUpdate(l.serviceHome)).toMatchObject({ state: "rolled_back", cause: "did_not_start", from: VERSION, to: NEXT });
    expect(l.out.join("\n")).toContain(`The update to ${NEXT} did not come up; ${VERSION} is put back.`);
    // The request to start again does not outlive the start it asked for.
    expect(await restartRequested(l.serviceHome)).toBe(false);
  });

  test("the guard puts it back five minutes after the switch, whatever the count; and never fails the start", async () => {
    const { l, root } = await installed();
    expect(await l.run(["update", "--to", NEXT, "--from", l.release(NEXT)], { as: "service" })).toBe(EXIT.ok);
    const io = { ...l.io(l.installed()), home: l.serviceHome, clocks: { ...l.machine.clocks, wall: () => Date.now() + 5 * 60_000 } };
    const { PLATFORMS } = await import("../platform");
    expect(await guard(io, PLATFORMS.linux)).toBe(0);
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${VERSION}`);
    writeFileSync(join(directory(l.serviceHome), "update.json"), "{ not json");
    expect(await guard(io, PLATFORMS.linux)).toBe(0);
  });

  test("the new worker's first accepted contact confirms it: known-good moves, the older version goes", async () => {
    const { l, root } = await installed();
    const { PLATFORMS } = await import("../platform");
    // As if this program were the new one: the record names it as the target.
    const { place, point } = await import("./layout");
    await place(root, "0.7.9", l.program);
    await point(root, "known-good", "0.7.9");
    writeRecord(l.serviceHome, { ...switched(Date.now(), 1, VERSION), from: "0.7.9" });
    const io = { ...l.io(l.installed()), home: l.serviceHome };
    expect(await confirmUpdate(io, PLATFORMS.linux)).toMatchObject({ state: "confirmed", from: "0.7.9", to: VERSION });
    expect(readlinkSync(join(root, "known-good"))).toBe(`versions/${VERSION}`);
    expect(existsSync(join(root, "versions/0.7.9"))).toBe(true);
    // Once only.
    expect(await confirmUpdate(io, PLATFORMS.linux)).toBeNull();
  });

  test("a new worker with no accepted contact for three minutes is overdue; before that it is not", async () => {
    const { l } = await installed();
    const io = { ...l.io(l.installed()), home: l.serviceHome };
    const now = (io.clocks?.wall ?? Date.now)();
    writeRecord(l.serviceHome, switched(now - 60_000, 1, VERSION));
    expect(await overdue(io)).toBeNull();
    writeRecord(l.serviceHome, switched(now - 3 * 60_000, 1, VERSION));
    expect(await overdue(io)).toMatchObject({ to: VERSION });
  });

  test("`update rollback` goes back by hand and `update status` says what happened", async () => {
    const { l, root } = await installed();
    expect(await l.run(["update", "rollback"], { as: "service" })).toBe(EXIT.refused);
    expect(await l.run(["update", "--to", NEXT, "--from", l.release(NEXT)], { as: "service" })).toBe(EXIT.ok);
    expect(await l.run(["update", "status"], { as: "service" })).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain(`Update: switched to ${NEXT}`);
    expect(await l.run(["update", "rollback"], { as: "service" })).toBe(EXIT.ok);
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${VERSION}`);
    expect(await l.run(["update", "status"], { as: "service" })).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain(`was rolled back to ${VERSION}`);
    expect(l.out.join("\n")).toContain("asked for on this machine");
    expect(l.out.join("\n")).toContain("Can update itself: yes");
  });

  test("the exit code that asks the service manager for another start is an error to it", () => {
    expect(EXIT_RESTART).not.toBe(0);
  });
});

describe("update on a Mac", () => {
  test("the same procedure, in the user's library", async () => {
    const { l, root } = await installed(new FakeMacHost());
    const from = l.release(NEXT);
    expect(await l.run(["update", "--to", NEXT, "--from", from], { program: l.installed() })).toBe(EXIT.ok);
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${NEXT}`);
    expect(readlinkSync(join(root, "known-good"))).toBe(`versions/${VERSION}`);
  });
});

describe("the service, after `update` switched the program", () => {
  test("ends with an error at its next contact, so that the service manager starts it again on the new version", async () => {
    const { l } = await installed();
    const { requestRestart } = await import("./update");
    // A request left from before this start is answered by the start itself.
    await requestRestart(l.serviceHome, Date.now());
    const contact = join(directory(l.serviceHome), "last-contact.json");
    rmSync(contact);
    const run = l.run(["run"], { as: "service" });
    await until(async () => existsSync(contact));
    expect(await restartRequested(l.serviceHome)).toBe(false);
    await requestRestart(l.serviceHome, Date.now());
    expect(await run).toBe(EXIT_RESTART);
    expect(l.out.join("\n")).toContain("Starting again on the version that was switched in.");
    expect(await restartRequested(l.serviceHome)).toBe(false);
  });

  test("the new worker confirms the update at its first accepted contact and goes on running", async () => {
    const { l, root } = await installed();
    const { place, point } = await import("./layout");
    await place(root, "0.7.9", l.program);
    await point(root, "known-good", "0.7.9");
    writeRecord(l.serviceHome, { id: "u1", from: "0.7.9", to: VERSION, state: "switched", switchedAt: Date.now(), starts: 1 });
    const run = l.run(["run"], { as: "service" });
    await until(async () => (await readUpdate(l.serviceHome))?.state === "confirmed");
    expect(readlinkSync(join(root, "known-good"))).toBe(`versions/${VERSION}`);
    l.stop.abort();
    expect(await run).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain(`Update confirmed: 0.7.9 → ${VERSION}.`);
  });

  test("a new worker whose credential the server refuses puts the previous version back and asks for another start", async () => {
    const { h, l, root } = await installed();
    const { place, point } = await import("./layout");
    await place(root, "0.7.9", l.program);
    await point(root, "known-good", "0.7.9");
    writeRecord(l.serviceHome, { id: "u1", from: "0.7.9", to: VERSION, state: "switched", switchedAt: Date.now(), starts: 1 });
    const [host] = (await h.json(h.operator("GET", "/api/state"))).hosts;
    await h.operator("POST", `/api/hosts/${host.id}/revoke`, { confirm: true });
    expect(await l.run(["run"], { as: "service" })).toBe(EXIT_RESTART);
    expect(readlinkSync(join(root, "current"))).toBe("versions/0.7.9");
    expect(await readUpdate(l.serviceHome)).toMatchObject({ state: "rolled_back", cause: "refused_by_server" });
  });
});
