import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { belowFloor, highestFloor, isReleaseVersion, UPDATE_FLOOR } from "../../shared/release";
import { compareVersions, VERSION } from "../../shared/version";
import { createHarness, selectRepo, setCapacity, view } from "../../tests/support";
import { pairingToken } from "../harness";
import { EXIT } from "../main";
import { loadCredential } from "../credential";
import { directory, heldPath } from "../state";
import { sha256 } from "./release";
import { until } from "../testing";
import { FakeMacHost, lifecycle, programBytes } from "./testing";
import { confirmUpdate, EXIT_RESTART, guard, installReport, overdue, readUpdate, restartRequested, WAIT_UNANSWERED_MAX, type UpdateRecord } from "./update";

// A release later than this one, worked out from this one so that no release has to raise it by hand.
// The same holds for tests/integration/host-lifecycle.test.ts.
const [MAJOR, MINOR] = VERSION.split(".").map(Number) as [number, number];
const NEXT = `${MAJOR}.${MINOR + 1}.0`;
const LATER = `${MAJOR}.${MINOR + 1}.1`;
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
    expect(readdirSync(join(root, "versions")).filter((name) => name.endsWith(".staging"))).toEqual([]);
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
    const other = programBytes(`${MAJOR}.${MINOR + 1}.9`);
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

  describe("--drain: the server is asked to drain the host, update it and resume it", () => {
    const expected = sha256(Buffer.from(programBytes(NEXT)));
    const status = (state: string, extra: Record<string, unknown> = {}) =>
      Response.json({ updateId: "upd_test0001", version: NEXT, state, draining: state === "waiting", waitsItsTurn: false, runners: 0, busy: 0, message: null, ...extra }, { status: 202 });
    /** A server of the next release, in front of the one of this suite: it records what it is asked and answers as told. */
    const server = (l: Awaited<ReturnType<typeof installed>>["l"], answers: Response[]) => {
      const asked: Array<{ method: string; path: string; body: unknown; authorized: boolean }> = [];
      l.between.answer = (path, init) => {
        if (!path.startsWith("/worker/v1/updates")) return null;
        asked.push({ method: init.method ?? "GET", path, body: init.body ? JSON.parse(String(init.body)) : undefined, authorized: /^Bearer \S+/.test(new Headers(init.headers).get("authorization") ?? "") });
        return answers.shift() ?? status("done");
      };
      return asked;
    };

    /**
     * `update --to <next> --drain` on a host that fetches the release itself: the next version is published at the
     * project's release address. (`--from` is refused with `--drain`: the service would not have the carried files.)
     */
    const drain = (l: Awaited<ReturnType<typeof installed>>["l"], more: string[] = [], change: { asset?: string; sums?: string } = {}) => {
      l.publish(NEXT, change);
      return l.run(["update", "--to", NEXT, "--drain", ...more], { as: "service" });
    };

    test("it fetches, verifies and tries the version first, then asks with that version and the checksum of what it verified; it changes nothing on the machine itself, runner or no runner", async () => {
      const { l, root } = await installed();
      // A runner here would make the plain command refuse or wait. With --drain the server is the one that waits for it.
      l.machine.containers.set("c1", { id: "c1", name: "rm-a-b", runnerId: "rnr_a", hostId: "host_a", exit: () => {} });
      const asked = server(l, [status("requested")]);
      expect(await drain(l)).toBe(EXIT.ok);
      expect(steps(l.out)).toEqual(["[1/7] Able to update: done", "[2/7] Fetch: done", "[3/7] Checksum: warning", "[4/7] Self-test: done", "[5/7] No runner held: not applicable"]);
      expect(asked).toEqual([{ method: "POST", path: "/worker/v1/updates", body: { version: NEXT, sha256: expected }, authorized: true }]);
      expect(l.output()).toContain("the server was asked to drain this host, update it to " + NEXT + " and resume it (upd_test0001); this command changed nothing");
      expect(l.output()).toContain("a job in progress finishes first and none is ended");
      await unchanged(l, root);
      expect(l.machine.containers.has("c1")).toBe(true);
    });

    test("nothing is asked of the server when what was fetched does not verify", async () => {
      const { l, root } = await installed();
      const asked = server(l, []);
      expect(await drain(l, [], { asset: "tampered\n" })).toBe(EXIT.refused);
      expect(l.output()).toContain("Checksum: refused [checksum_mismatch]");
      expect(asked).toEqual([]);
      await unchanged(l, root);
    });

    test("a server too old to do it: refused with what to do instead, and nothing changed", async () => {
      const { l, root } = await installed();
      const asked = server(l, [new Response("Not Found", { status: 404 })]);
      expect(await drain(l)).toBe(EXIT.refused);
      expect(l.output()).toContain("No runner held: refused [drain_unsupported] — This server is older and cannot drain a host for an update. Nothing was changed.");
      expect(l.output()).toContain("drain it in the dashboard first and resume it afterwards");
      expect(asked).toHaveLength(1);
      await unchanged(l, root);
    });

    test("the server of this suite, which is this release, drains a host only for its own version, and says so", async () => {
      const { l, root } = await installed();
      expect(await drain(l)).toBe(EXIT.refused);
      expect(l.output()).toContain(`No runner held: refused [drain_refused] — The server did not take the update: This server is ${VERSION} and drains a host only for an update to its own version, not to ${NEXT}.`);
      await unchanged(l, root);
    });

    test("--wait follows it to the end and says what it waits for; the way it ended is the exit code", async () => {
      const { l, root } = await installed();
      const asked = server(l, [
        status("requested"),
        status("waiting", { waitsItsTurn: true, draining: false }),
        status("waiting", { runners: 2, busy: 1 }),
        status("waiting", { runners: 2, busy: 1 }),
        // The service starting again is not this command's affair: an answer that does not come is asked for again.
        new Response("Bad Gateway", { status: 502 }),
        status("applying"),
        status("done"),
      ]);
      expect(await drain(l, ["--wait"])).toBe(EXIT.ok);
      expect(asked.map((request) => `${request.method} ${request.path}`)).toEqual(["POST /worker/v1/updates", ...Array(6).fill("GET /worker/v1/updates/upd_test0001")]);
      expect(l.out.filter((line) => /^Waiting|^Switching|^Updated/.test(line))).toEqual([
        "Waiting: another host is being updated first.",
        "Waiting: this host holds 2 runner(s), 1 with a job.",
        "Switching to the new version.",
        `Updated to ${NEXT}. The server serves this host again as before.`,
      ]);
      // This command switched nothing: the service did, by the server's instruction.
      await unchanged(l, root);

      const failing = server(l, [status("requested"), status("cancelled", { message: "The update was cancelled in the dashboard." })]);
      expect(await drain(l, ["--wait"])).toBe(EXIT.error);
      expect(l.err.join("\n")).toContain("The update was cancelled in the dashboard.");
      expect(failing).toHaveLength(2);
    });

    test("--wait ends when the host did not come back: not zero, with what to look at, and nothing asked of the server but how it goes", async () => {
      const { l, root } = await installed();
      const asked = server(l, [status("requested"), status("applying"), status("not_returned"), status("not_returned")]);
      expect(await drain(l, ["--wait"])).toBe(EXIT.error);
      expect(l.err.join("\n")).toContain(`The service was told to switch to ${NEXT} and the server has not heard of it on that version in time.`);
      expect(l.err.join("\n")).toContain("`running-man-worker update status`");
      // It stopped at the first answer that said so, and asked for nothing to be changed.
      expect(asked.map((request) => `${request.method} ${request.path}`)).toEqual(["POST /worker/v1/updates", "GET /worker/v1/updates/upd_test0001", "GET /worker/v1/updates/upd_test0001"]);
      await unchanged(l, root);
    });

    test("--wait ends on every way an update fails, with the server's sentence", async () => {
      for (const state of ["failed", "rolled_back", "cancelled", "skipped"]) {
        const { l } = await installed();
        const asked = server(l, [status("requested"), status(state, { message: `It ended as ${state}, said the server.` })]);
        expect(await drain(l, ["--wait"])).toBe(EXIT.error);
        expect(l.err.join("\n")).toContain(`It ended as ${state}, said the server.`);
        expect(asked).toHaveLength(2);
      }
    });

    test("--wait gives up after a bounded run of answers that did not come, shows the last one, and changes nothing on the server", async () => {
      const { l, root } = await installed();
      const unreachable = (n: number) => Array.from({ length: n }, (_, index) => new Response(`Bad Gateway ${index + 1}`, { status: 502 }));
      // One short of the bound, then an answer: the count is of answers in a row, and starts again.
      const asked = server(l, [status("requested"), ...unreachable(WAIT_UNANSWERED_MAX - 1), status("waiting", { runners: 1, busy: 1 }), ...unreachable(WAIT_UNANSWERED_MAX), status("done")]);
      expect(await drain(l, ["--wait"])).toBe(EXIT.error);
      expect(l.err.join("\n")).toContain(`The server did not say how the update goes ${WAIT_UNANSWERED_MAX} times in a row, over 2 minutes (last: `);
      expect(l.err.join("\n")).toContain("502");
      expect(l.err.join("\n")).toContain("asked the server to change nothing");
      // Every request after the first only asked; the answer that would have said "done" was never fetched.
      expect(asked.map((request) => request.method)).toEqual(["POST", ...Array(2 * WAIT_UNANSWERED_MAX).fill("GET")]);
      expect(new Set(asked.slice(1).map((request) => request.path))).toEqual(new Set(["/worker/v1/updates/upd_test0001"]));
      await unchanged(l, root);
    });

    /** A server that answers `hello` as one from before it said what it supports (or before it had the route), in front of the suite's own. */
    const olderServer = (l: Awaited<ReturnType<typeof installed>>["l"], hello: () => Response) => {
      const asked: string[] = [];
      l.between.answer = (path, init) => {
        asked.push(`${init.method ?? "GET"} ${path}`);
        if (path === "/worker/v1/hello") return hello();
        return path.startsWith("/worker/v1/updates") ? new Response("Not Found", { status: 404 }) : null;
      };
      return asked;
    };

    for (const [what, hello] of [
      ["is of a version from before the route, and says nothing of what it supports", () => Response.json({ serverVersion: "0.11.1", hostId: "host_a", name: "rack-01", deploymentLabel: "rm-rack-01" })],
      ["says it supports something else, and not this", () => Response.json({ serverVersion: VERSION, hostId: "host_a", name: "rack-01", deploymentLabel: "rm-rack-01", supports: ["something_else"] })],
      ["has no `hello` at all", () => new Response("Not Found", { status: 404 })],
    ] as const) {
      test(`a server that ${what} is older: refused before anything is fetched, staged or asked of it (issue 043)`, async () => {
        const { l, root } = await installed();
        l.publish(NEXT);
        const asked = olderServer(l, hello);
        expect(await l.run(["update", "--to", NEXT, "--drain"], { as: "service" })).toBe(EXIT.refused);
        expect(steps(l.out)).toEqual(["[1/7] Able to update: refused [drain_unsupported]"]);
        expect(l.output()).toContain("Able to update: refused [drain_unsupported] — This server is older and cannot drain a host for an update. Nothing was changed.");
        // It was asked what it supports, and nothing more: no update was asked for, and nothing was fetched from the release.
        expect(asked).toEqual(["GET /worker/v1/hello"]);
        expect(l.fetched).toEqual([]);
        await unchanged(l, root);
      });
    }

    test("0.12.0, the one release that drains and does not say so in `hello`, is asked as it always was (issue 043)", async () => {
      const { l } = await installed();
      const asked: string[] = [];
      l.between.answer = (path, init) => {
        asked.push(`${init.method ?? "GET"} ${path}`);
        if (path === "/worker/v1/hello") return Response.json({ serverVersion: "0.12.0", hostId: "host_a", name: "rack-01", deploymentLabel: "rm-rack-01" });
        return path === "/worker/v1/updates" ? status("requested") : null;
      };
      expect(await drain(l)).toBe(EXIT.ok);
      expect(steps(l.out)).toEqual(["[1/7] Able to update: done", "[2/7] Fetch: done", "[3/7] Checksum: warning", "[4/7] Self-test: done", "[5/7] No runner held: not applicable"]);
      expect(asked.at(-1)).toBe("POST /worker/v1/updates");
    });

    test("a server that says it can drain is asked to, after the version was fetched and verified (issue 043)", async () => {
      const { l } = await installed();
      const order: string[] = [];
      l.between.answer = (path, init) => {
        order.push(`${init.method ?? "GET"} ${path}`);
        return path === "/worker/v1/updates" ? status("requested") : null;
      };
      expect(await drain(l)).toBe(EXIT.ok);
      // `hello` first; the staged worker's self-test asks it again; the request for the update comes last.
      expect(order[0]).toBe("GET /worker/v1/hello");
      expect(order.at(-1)).toBe("POST /worker/v1/updates");
      expect(l.fetched.length).toBeGreaterThan(0);
    });

    test("`--drain` with `--from` is refused before anything is read, asked or staged, and says what to do instead (issue 042)", async () => {
      const { l, root } = await installed();
      const before = l.requests.length;
      expect(await l.run(["update", "--to", NEXT, "--from", l.release(NEXT), "--drain"], { as: "service" })).toBe(EXIT.refused);
      expect(steps(l.out)).toEqual(["[1/7] Able to update: refused [drain_with_from]"]);
      expect(l.output()).toContain("`--drain` and `--from` cannot be used together: with `--drain` the running service fetches the version from the release itself");
      expect(l.output()).toContain("drain it in the dashboard, run `update --from <directory> --wait`, and resume it afterwards");
      expect(l.requests.slice(before)).toEqual([]);
      await unchanged(l, root);
      // With `--wait` as well, and whatever the order of the options.
      expect(await l.run(["update", "--drain", "--wait", "--from", l.release(NEXT)], { as: "service" })).toBe(EXIT.refused);
      expect(l.requests.slice(before)).toEqual([]);
      await unchanged(l, root);
    });

    test("without the flag nothing is asked of the server about an update, and the command does what it did", async () => {
      const { l, root } = await installed();
      const asked = server(l, []);
      expect(await l.run(["update", "--to", NEXT, "--from", l.release(NEXT)], { as: "service" })).toBe(EXIT.ok);
      expect(steps(l.out)).toEqual(["[1/7] Able to update: done", "[2/7] Fetch: done", "[3/7] Checksum: warning", "[4/7] Self-test: done", "[5/7] No runner held: done", "[6/7] Switch: done", "[7/7] Restart: done"]);
      expect(asked).toEqual([]);
      expect(readlinkSync(join(root, "current"))).toBe(`versions/${NEXT}`);
    });
  });

  test("the version it runs, a version that is not one, an update already under way", async () => {
    const { l } = await installed();
    expect(await l.run(["update", "--to", VERSION, "--from", l.release(VERSION)], { as: "service" })).toBe(EXIT.refused);
    expect(l.output()).toContain("[already_current]");
    expect(await l.run(["update", "--to", "latest"], { as: "service" })).toBe(EXIT.error);
    expect(await l.run(["update", "--to", NEXT, "--from", l.release(NEXT)], { as: "service" })).toBe(EXIT.ok);
    expect(await l.run(["update", "--to", LATER, "--from", l.release(LATER)], { as: "service" })).toBe(EXIT.refused);
    expect(l.output()).toContain("[update_in_progress]");
  });

  test("a target that is not a version is refused, and nothing outside the versions is touched for it", async () => {
    const { l, root } = await installed();
    // What `versions/<target>.staging` would be, were the words of `--to` taken as part of a path.
    const outside = join(root, "..", "victim.staging");
    mkdirSync(outside);
    writeFileSync(join(outside, "kept"), "kept\n");
    expect(await l.run(["update", "--to", "../../victim"], { as: "service" })).toBe(EXIT.error);
    expect(l.output()).toContain("A version is MAJOR.MINOR.PATCH");
    expect(readFileSync(join(outside, "kept"), "utf8")).toBe("kept\n");
    await unchanged(l, root);
  });

  test("another release base is only what the person who runs the command sets, and is said; nothing in the install record names one", async () => {
    const { l, root } = await installed();
    const asked: string[] = [];
    const io = (env: Record<string, string>) => ({
      ...l.io(l.installed()),
      home: l.serviceHome,
      env,
      fetch: async (url: string | URL | Request) => {
        asked.push(String(url));
        return new Response("Not Found", { status: 404 });
      },
    });
    const { main } = await import("../main");
    Object.assign(l.machine, { uid: "999", asAccount: true });
    // A record that names a base, as one written by something other than setup might: it is not read.
    const record = join(root, "install.json");
    writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, "utf8")), releaseBase: "https://elsewhere.example/releases" }));
    // The server is asked what it says of itself (the floor its release sets) and nothing else; then the release, at the project's address.
    const hello = `${(await loadCredential(l.serviceHome, l.machine))!.url}/worker/v1/hello`;
    expect(await main(["update", "--to", NEXT], io({}))).toBe(EXIT.refused);
    expect(asked).toEqual([hello, `https://github.com/get2knowio/running-man/releases/download/v${NEXT}/SHA256SUMS`]);
    asked.length = 0;
    l.out.length = 0;
    expect(await main(["update", "--to", NEXT], io({ RUNNING_MAN_RELEASE_BASE: "https://mirror.example/releases" }))).toBe(EXIT.refused);
    expect(asked).toEqual([hello, `https://mirror.example/releases/v${NEXT}/SHA256SUMS`]);
    expect(l.out.join("\n")).toContain("Fetching from https://mirror.example/releases, as RUNNING_MAN_RELEASE_BASE says, not from the project's release.");
    // Plain http anywhere but this machine is refused before anything is asked.
    asked.length = 0;
    expect(await main(["update", "--to", NEXT], io({ RUNNING_MAN_RELEASE_BASE: "http://mirror.example/releases" }))).toBe(EXIT.error);
    expect(asked).toEqual([]);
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

  test("the machine stopped after the update was recorded and before the switch: the first start settles it, and the next update is not held off", async () => {
    const { l, root } = await installed();
    // What `update` writes just before it repoints `current`; the links were never touched.
    writeRecord(l.serviceHome, switched(Date.now()));
    expect(await l.run(["update", "guard"], { as: "service" })).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain(`The update to ${NEXT} was cut short before the switch; ${VERSION} runs as before.`);
    // Not a roll-back: the new version was never switched in, and the record says so (issue 041).
    expect(await readUpdate(l.serviceHome)).toMatchObject({ state: "rolled_back", cause: "never_switched", from: VERSION, to: NEXT });
    expect(await l.run(["update", "status"], { as: "service" })).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain(`Update: to ${NEXT} was never switched in`);
    expect(l.out.join("\n")).toContain(`${VERSION} runs as before; nothing was put back`);
    expect(l.out.join("\n")).not.toContain("rolled back");
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${VERSION}`);
    expect(await l.run(["update", "--to", NEXT, "--from", l.release(NEXT)], { as: "service" })).toBe(EXIT.ok);
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${NEXT}`);
  });

  test("the machine stopped after known-good moved and before the update was recorded as confirmed: it is confirmed, not put back", async () => {
    const { l, root } = await installed();
    const { place, point } = await import("./layout");
    await place(root, NEXT, l.program);
    await point(root, "current", NEXT);
    await point(root, "known-good", NEXT);
    // Long after the switch, and on a third start: neither puts back a version that had its accepted contact.
    writeRecord(l.serviceHome, switched(Date.now() - 60 * 60_000, 2));
    expect(await l.run(["update", "guard"], { as: "service" })).toBe(EXIT.ok);
    expect(await readUpdate(l.serviceHome)).toMatchObject({ state: "confirmed", from: VERSION, to: NEXT });
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${NEXT}`);
    expect(l.out.join("\n")).not.toContain("put back");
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

  /** The managed host with this program switched in from 0.7.9 and not yet confirmed, `ago` milliseconds after the switch. */
  const switchedIn = async (ago = 0) => {
    const { h, l, root } = await installed();
    const { place, point } = await import("./layout");
    await place(root, "0.7.9", l.program);
    await point(root, "known-good", "0.7.9");
    writeRecord(l.serviceHome, { id: "u1", from: "0.7.9", to: VERSION, state: "switched", switchedAt: (l.machine.clocks?.wall ?? Date.now)() - ago, starts: 1 });
    return { h, l, root };
  };
  /** The service, started as its service manager starts it: the guard by the known-good program, then the current one. */
  const start = async (l: Awaited<ReturnType<typeof installed>>["l"], io: Partial<import("../main").Io> = {}) => {
    const { main } = await import("../main");
    Object.assign(l.machine, { uid: "999", asAccount: true });
    const as = { ...l.io(l.installed()), home: l.serviceHome, ...io };
    expect(await main(["update", "guard"], as)).toBe(EXIT.ok);
    return main(["run"], as);
  };

  test("a new worker that cannot reach the server for three minutes puts the previous version back; the next start runs it and stays", async () => {
    const { l, root } = await switchedIn(3 * 60_000);
    const asked: string[] = [];
    const unreachable = async (url: string | URL | Request) => {
      asked.push(new URL(String(url)).pathname);
      throw new Error("connect ECONNREFUSED 203.0.113.1:443");
    };
    expect(await start(l, { fetch: unreachable })).toBe(EXIT_RESTART);
    expect(asked.length).toBeGreaterThan(0);
    expect(readlinkSync(join(root, "current"))).toBe("versions/0.7.9");
    expect(readlinkSync(join(root, "known-good"))).toBe("versions/0.7.9");
    expect(await readUpdate(l.serviceHome)).toMatchObject({ state: "rolled_back", cause: "no_contact", from: "0.7.9", to: VERSION });
    expect(l.out.join("\n")).toContain(`The update to ${VERSION} is put back: 0.7.9 runs again (no contact).`);
    // What the service manager does next: the guard finds nothing to do, and nothing asks for a further start.
    expect(await (await import("../main")).main(["update", "guard"], { ...l.io(l.installed()), home: l.serviceHome })).toBe(EXIT.ok);
    expect(await readUpdate(l.serviceHome)).toMatchObject({ state: "rolled_back", cause: "no_contact" });
    expect(await restartRequested(l.serviceHome)).toBe(false);
    expect(await l.run(["update", "status"], { as: "service" })).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain(`Update: to ${VERSION} was rolled back to 0.7.9`);
    expect(l.out.join("\n")).toContain("the new worker had no accepted contact with the server in time");
  });

  test("a new worker that cannot reach the server is given its three minutes first: before them it goes on trying and nothing is put back", async () => {
    const { l, root } = await switchedIn(60_000);
    let asked = 0;
    const run = start(l, {
      fetch: async () => {
        asked++;
        throw new Error("connect ECONNREFUSED 203.0.113.1:443");
      },
    });
    await until(() => asked >= 3);
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${VERSION}`);
    expect(await readUpdate(l.serviceHome)).toMatchObject({ state: "switched" });
    l.stop.abort();
    expect(await run).toBe(EXIT.ok);
  });

  test("a new worker that cannot read its credential puts the previous version back at once, without asking the server anything", async () => {
    const { l, root } = await switchedIn();
    // The pairing is there and the credential it names is not: what a new version that reads it another way would find.
    const file = join(directory(l.serviceHome), "worker.json");
    const { token: _, ...state } = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify(state));
    const asked: string[] = [];
    expect(await start(l, { fetch: async (url) => (asked.push(String(url)), new Response("{}")) })).toBe(EXIT_RESTART);
    expect(asked).toEqual([]);
    expect(readlinkSync(join(root, "current"))).toBe("versions/0.7.9");
    expect(await readUpdate(l.serviceHome)).toMatchObject({ state: "rolled_back", cause: "credential_unreadable", from: "0.7.9", to: VERSION });
    expect(l.err.join("\n")).toContain(`The update to ${VERSION} is put back: 0.7.9 runs again (credential unreadable).`);
    // Started again with the update settled, the same trouble is no longer a reason to start again: it ends as an error, once.
    expect(await start(l)).toBe(EXIT.error);
    expect(await restartRequested(l.serviceHome)).toBe(false);
  });

  test("a new worker that cannot read the pairing file at all puts the previous version back the same way, and says why instead of ending with a trace", async () => {
    const { l, root } = await switchedIn();
    // Not the bytes of a pairing: what reading it would be to a version that keeps it another way, or with the file's rights lost.
    const file = join(directory(l.serviceHome), "worker.json");
    const pairing = readFileSync(file, "utf8");
    rmSync(file);
    mkdirSync(file);
    const asked: string[] = [];
    expect(await start(l, { fetch: async (url) => (asked.push(String(url)), new Response("{}")) })).toBe(EXIT_RESTART);
    expect(asked).toEqual([]);
    expect(readlinkSync(join(root, "current"))).toBe("versions/0.7.9");
    expect(await readUpdate(l.serviceHome)).toMatchObject({ state: "rolled_back", cause: "credential_unreadable", from: "0.7.9", to: VERSION });
    expect(l.err.join("\n")).toContain(`The update to ${VERSION} is put back: 0.7.9 runs again (credential unreadable).`);
    // With no update to put back it is an error with its reason, once, and the next start with the file back runs.
    expect(await start(l)).toBe(EXIT.error);
    expect(l.err.join("\n")).toContain(`Could not read ${file}`);
    rmSync(file, { recursive: true });
    writeFileSync(file, pairing, { mode: 0o600 });
    const run = start(l);
    await until(() => l.out.some((line) => line.includes("Reconciled with the server.")));
    l.stop.abort();
    expect(await run).toBe(EXIT.ok);
  });

  test("asked to start again while it holds a runner, it waits: no runner is ended for an update, and the update's time runs from the restart", async () => {
    const h = createHarness();
    await selectRepo(h);
    const l = lifecycle(h);
    expect(await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) })).toBe(EXIT.ok);
    const run = l.run(["run"], { as: "service" });
    await until(async () => (await view(h)).hosts[0]?.offerings.length === 1);
    expect((await setCapacity(h, { enabled: true })).status).toBe(200);
    await until(async () => (await h.reconciler.tick(), l.machine.containers.size === 1));
    // `update` switched to another version four minutes ago and asked for the restart; this worker is the earlier one.
    const typed = (l.machine.clocks?.wall ?? Date.now)() - 4 * 60_000;
    writeRecord(l.serviceHome, { id: "u1", from: VERSION, to: NEXT, state: "switched", switchedAt: typed, starts: 0 });
    const { requestRestart } = await import("./update");
    await requestRestart(l.serviceHome, typed);
    await until(() => l.out.some((line) => line.includes("Waiting until this host holds no runner (1 now)")));
    expect(l.machine.containers.size).toBe(1);
    expect(await restartRequested(l.serviceHome)).toBe(true);
    // The runner goes the ordinary way — here the operator disables the host — and only then does the worker end.
    expect((await setCapacity(h, { enabled: false })).status).toBe(200);
    await until(async () => (await h.reconciler.tick(), l.machine.containers.size === 0));
    expect(await run).toBe(EXIT_RESTART);
    // It ended only after the runner had gone its own way.
    expect(l.out.findIndex((line) => line.endsWith("Cleanup complete."))).toBeGreaterThan(l.out.findIndex((line) => line.includes("Waiting until this host holds no runner")));
    expect(l.out.at(-1)).toBe("Starting again on the version that was switched in.");
    expect(await restartRequested(l.serviceHome)).toBe(false);
    // Judged from the moment it restarts: the guard does not put the new version back for the time spent waiting.
    expect((await readUpdate(l.serviceHome))!.switchedAt).toBeGreaterThan(typed + 3 * 60_000);
  });

  test("asked to start again while what runs its runner cannot be listed, it waits: “cannot be listed” is never “holds none”, and the busy runner is not ended", async () => {
    const h = createHarness();
    await selectRepo(h);
    const l = lifecycle(h);
    expect(await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) })).toBe(EXIT.ok);
    const run = l.run(["run"], { as: "service" });
    await until(async () => (await view(h)).hosts[0]?.offerings.length === 1);
    expect((await setCapacity(h, { enabled: true })).status).toBe(200);
    await until(async () => (await h.reconciler.tick(), l.machine.containers.size === 1));
    // The engine stops answering while the runner is there, and then the restart is asked for.
    l.machine.failures.set("docker", "Cannot connect to the Docker daemon. Is the docker daemon running?");
    const typed = (l.machine.clocks?.wall ?? Date.now)() - 4 * 60_000;
    writeRecord(l.serviceHome, { id: "u1", from: VERSION, to: NEXT, state: "switched", switchedAt: typed, starts: 0 });
    const { requestRestart } = await import("./update");
    await requestRestart(l.serviceHome, typed);
    // Counted as it was last seen: one.
    await until(() => l.out.some((line) => line.includes("Waiting until this host holds no runner (1 now)")));
    expect(l.machine.containers.size).toBe(1);
    expect(await restartRequested(l.serviceHome)).toBe(true);
    // It answers again, the runner goes its ordinary way, and only then does the worker end.
    l.machine.failures.delete("docker");
    expect((await setCapacity(h, { enabled: false })).status).toBe(200);
    await until(async () => (await h.reconciler.tick(), l.machine.containers.size === 0));
    expect(await run).toBe(EXIT_RESTART);
    expect(l.out.findIndex((line) => line.endsWith("Cleanup complete."))).toBeGreaterThan(l.out.findIndex((line) => line.includes("Waiting until this host holds no runner")));
  });

  test("asked to start again when it cannot be told what the host holds, it says so and waits, and starts again once that can be told", async () => {
    const h = createHarness();
    await selectRepo(h);
    const l = lifecycle(h);
    expect(await l.run(["setup", "--code-stdin"], { code: await pairingToken(h) })).toBe(EXIT.ok);
    // What an earlier process kept of its runners cannot be read, and the engine does not answer.
    writeFileSync(heldPath(l.serviceHome), "{ not json", { mode: 0o600 });
    l.machine.failures.set("docker", "Cannot connect to the Docker daemon. Is the docker daemon running?");
    const run = l.run(["run"], { as: "service" });
    await until(() => l.out.some((line) => line.includes("Waiting for work.")));
    const typed = (l.machine.clocks?.wall ?? Date.now)() - 4 * 60_000;
    writeRecord(l.serviceHome, { id: "u1", from: VERSION, to: NEXT, state: "switched", switchedAt: typed, starts: 0 });
    const { requestRestart } = await import("./update");
    await requestRestart(l.serviceHome, typed);
    await until(() => l.out.some((line) => line.includes("Waiting until it can be told whether this host holds a runner")));
    expect(l.out.filter((line) => line.includes("Waiting until it can be told")).join(" ")).toContain("service stop");
    expect(await restartRequested(l.serviceHome)).toBe(true);
    // Said once, not at every contact.
    await until(() => l.out.filter((line) => line.includes("Cannot connect") || line.includes("Waiting until it can be told")).length >= 1);
    l.machine.failures.delete("docker");
    expect(await run).toBe(EXIT_RESTART);
    expect(l.out.filter((line) => line.includes("Waiting until it can be told"))).toHaveLength(1);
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

describe("a version floor for updates (issue 044)", () => {
  const unmoved = async (l: Awaited<ReturnType<typeof installed>>["l"], root: string) => {
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${VERSION}`);
    expect(readdirSync(join(root, "versions"))).toEqual([VERSION]);
    expect(await readUpdate(l.serviceHome)).toBeNull();
  };

  test("this release sets none, and a floor is never above the release that sets it", () => {
    expect(UPDATE_FLOOR === null || (isReleaseVersion(UPDATE_FLOOR) && compareVersions(UPDATE_FLOOR, VERSION)! <= 0)).toBe(true);
    expect(highestFloor(null, undefined, "latest", "0.9.0", "0.10.0", "0.9.9")).toBe("0.10.0");
    expect(highestFloor(null, undefined)).toBeNull();
    expect([belowFloor("0.9.9", "0.10.0"), belowFloor("0.10.0", "0.10.0"), belowFloor("0.10.1", "0.10.0"), belowFloor("0.1.0", null), belowFloor("0.1.0", "latest")]).toEqual([true, false, false, false, false]);
  });

  test("`update --to` a version below the floor this worker's release sets is refused, naming both; the floor itself is not", async () => {
    const { l, root } = await installed();
    l.settings.updateFloor = LATER;
    expect(await l.run(["update", "--to", NEXT, "--from", l.release(NEXT)], { as: "service" })).toBe(EXIT.refused);
    expect(steps(l.out)).toEqual(["[1/7] Able to update: refused [below_floor]"]);
    expect(l.output()).toContain(`${NEXT} is below ${LATER}, the lowest version a host may be moved to: a release that fixes a vulnerability in the worker set that floor. Update to ${LATER} or later.`);
    await unmoved(l, root);
    expect(await l.run(["update", "--to", LATER, "--from", l.release(LATER)], { as: "service" })).toBe(EXIT.ok);
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${LATER}`);
  });

  test("the floor the server's release states in `hello` holds as well, for a worker whose own release sets none", async () => {
    const { l, root } = await installed();
    const forward = l.between;
    forward.answer = (path) => (path === "/worker/v1/hello" ? Response.json({ serverVersion: LATER, hostId: "host_a", name: "rack-01", deploymentLabel: "rm-rack-01", updateFloor: LATER }) : null);
    expect(await l.run(["update", "--to", NEXT, "--from", l.release(NEXT)], { as: "service" })).toBe(EXIT.refused);
    expect(l.output()).toContain(`Able to update: refused [below_floor] — ${NEXT} is below ${LATER}`);
    await unmoved(l, root);
    // A server that cannot be asked now states no floor: the command goes on, held to its own release's floor only.
    let hellos = 0;
    forward.answer = (path) => (path === "/worker/v1/hello" && ++hellos === 1 ? new Response("Bad Gateway", { status: 502 }) : null);
    expect(await l.run(["update", "--to", NEXT, "--from", l.release(NEXT)], { as: "service" })).toBe(EXIT.ok);
  });

  test("a worker says the floor of its release at each contact, and nothing of one where it sets none", async () => {
    const { l } = await installed();
    const { PLATFORMS } = await import("../platform");
    const io = { ...l.io(l.installed()), home: l.serviceHome };
    Object.assign(l.machine, { uid: "999", asAccount: true });
    expect(await installReport(io, PLATFORMS.linux)).not.toHaveProperty("updateFloor");
    expect(await installReport({ ...io, updateFloor: LATER }, PLATFORMS.linux)).toMatchObject({ selfUpdate: true, updateFloor: LATER });
  });

  test("`update rollback` to a version below the floor is refused and says what to do instead; without a floor it goes back", async () => {
    const { l, root } = await installed();
    expect(await l.run(["update", "--to", NEXT, "--from", l.release(NEXT)], { as: "service" })).toBe(EXIT.ok);
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${NEXT}`);
    // The release that now runs is the one that sets the floor: the version before it is below.
    l.settings.updateFloor = NEXT;
    expect(await l.run(["update", "rollback"], { as: "service" })).toBe(EXIT.refused);
    expect(l.err.join("\n")).toContain(`Not put back: ${VERSION} is below ${NEXT}, the lowest version a host may be moved to`);
    expect(l.err.join("\n")).toContain(`update forward instead: \`running-man-worker update --to <a version from ${NEXT} on>\``);
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${NEXT}`);
    expect(await readUpdate(l.serviceHome)).toMatchObject({ state: "switched", to: NEXT });
    l.settings.updateFloor = null;
    expect(await l.run(["update", "rollback"], { as: "service" })).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain(`Put back: ${VERSION} runs again`);
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${VERSION}`);
  });

  test("`update rollback` when the switch never took place says that nothing is put back, and asks for no restart (issue 041)", async () => {
    const { l, root } = await installed();
    writeRecord(l.serviceHome, { id: "u1", from: VERSION, to: NEXT, state: "switched", switchedAt: Date.now(), starts: 0 });
    expect(await l.run(["update", "rollback"], { as: "service" })).toBe(EXIT.ok);
    expect(l.out.join("\n")).toContain(`Nothing to put back: the update to ${NEXT} was never switched in, and ${VERSION} runs as before.`);
    expect(await restartRequested(l.serviceHome)).toBe(false);
    expect(await readUpdate(l.serviceHome)).toMatchObject({ state: "rolled_back", cause: "never_switched" });
    expect(readlinkSync(join(root, "current"))).toBe(`versions/${VERSION}`);
  });
});
