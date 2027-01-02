import { describe, expect, test } from "bun:test";
import { MIN_ACTIVITY_WORKER } from "./activity";
import { UPDATE_FLOOR } from "./release";
import { compareVersions, MIN_DRAINING_SERVER, MIN_RECONCILING_WORKER, MIN_SELF_UPDATING_WORKER, supportsReconcile, VERSION } from "./version";

describe("versions", () => {
  test("this release reconciles", () => {
    expect(VERSION).toBe("0.15.2");
    expect(supportsReconcile(VERSION)).toBe(true);
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
  });

  test("0.5.0 asks nothing new of the worker: a 0.4.0 worker is still given runners to start", () => {
    // Cloud runners (006) are server-side only; the worker and its protocol are unchanged.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(supportsReconcile("0.4.0")).toBe(true);
  });

  test("0.5.1 asks nothing new of the server or the worker: either may be upgraded first", () => {
    // What each runner is given travels as an optional part of the engine report (shared/protocol.test.ts).
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(supportsReconcile("0.5.0")).toBe(true);
  });

  test("0.6.0 asks nothing new of the worker either: a 0.4.0, 0.5.0 or 0.5.1 worker, which reports no offerings, is still given runners to start", () => {
    // The pool of hosts (008) adds only optional fields to the protocol; the least worker that is served does not move.
    expect(supportsReconcile("0.5.1")).toBe(true);
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(supportsReconcile("0.5.0")).toBe(true);
  });

  test("the availability heartbeat, which also arrives in 0.6.0, asks nothing of the worker: it is the server's alone", () => {
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(supportsReconcile("0.5.1")).toBe(true);
  });

  test("0.6.1 is a patch: the least worker that is served does not move, and server and workers may be upgraded in either order", () => {
    // What it adds to the wire is optional (the image's user among the facts); the reason `engine_not_permitted` is never sent.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(supportsReconcile("0.6.0")).toBe(true);
  });

  test("0.7.0 asks nothing of the worker: which repository or organization a runner serves is the server's alone, and a 0.6.x worker is given runners as before", () => {
    // Several repositories (010) change no message of the worker interface; the registration is still handed over once, on the claim.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(supportsReconcile("0.6.1")).toBe(true);
  });

  test("0.8.0 asks nothing of the workers that are there: no migration, the least worker served does not move, and server and workers go in either order", () => {
    // One-command host setup (009) adds two requests to the worker interface and one optional part to a poll; an older worker sends neither.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(supportsReconcile("0.7.0")).toBe(true);
  });

  test("0.8.1 is a patch: no migration, nothing on the wire, the least worker served does not move, and server and workers go in either order", () => {
    // A target is shown under its repository's owner, and the image gets a build attestation: neither reaches a worker.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_SELF_UPDATING_WORKER).toBe("0.8.0");
    expect(supportsReconcile("0.8.0")).toBe(true);
  });

  test("0.9.0 adds to the poll and asks nothing new: a worker that sends no activity is served as before, and shows as not reporting", () => {
    // What a host measures of itself (012) is an optional block of the poll. No worker is refused for leaving it out.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_SELF_UPDATING_WORKER).toBe("0.8.0");
    expect(MIN_ACTIVITY_WORKER).toBe("0.9.0");
    expect(supportsReconcile("0.8.2")).toBe(true);
    expect(compareVersions(VERSION, MIN_ACTIVITY_WORKER)).toBeGreaterThanOrEqual(0);
  });

  test("0.15.2 follows the sandbox kind's first passing jobs: log storage by one pattern, the allow list in few commands; no stored-data change, no worker refused", () => {
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_DRAINING_SERVER).toBe("0.12.0");
    expect(UPDATE_FLOOR).toBeNull();
    expect(compareVersions("0.15.2", "0.15.1")).toBe(1);
  });

  test("0.15.1 corrects the sandbox kind after its first real jobs: the worker knows its own sandbox's rules, a wider default allow list, the template kept across a disable; no stored-data change, no worker refused", () => {
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_DRAINING_SERVER).toBe("0.12.0");
    expect(UPDATE_FLOOR).toBeNull();
    expect(compareVersions("0.15.1", "0.15.0")).toBe(1);
  });

  test("0.15.0 validates every sandbox before it is given a runner, names it as the tool accepts, and corrects scale sets after their first live run: no stored-data change, no worker refused", () => {
    // A worker of 0.14.2 or before keeps testing stand-ins on the server's timer and is served as before; its sandbox kind
    // cannot start a runner (the tool refuses the name), which is what updating the worker puts right.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_DRAINING_SERVER).toBe("0.12.0");
    expect(UPDATE_FLOOR).toBeNull();
    expect(compareVersions("0.15.0", "0.14.2")).toBe(1);
  });

  test("0.14.2 corrects the sandbox kind after its second run on a real machine: a worker change, no stored-data change, no worker refused", () => {
    // The worker takes a rule away in the form the tool accepts, removes a template without a prompt, and leaves the tool's own
    // cached image alone. A host that never turned the kind on is served as by 0.14.1.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_DRAINING_SERVER).toBe("0.12.0");
    expect(UPDATE_FLOOR).toBeNull();
    expect(compareVersions("0.14.2", "0.14.1")).toBe(1);
  });

  test("0.14.1 corrects the sandbox kind after its first run on a real machine: a worker change, no stored-data change, no worker refused", () => {
    // The worker reads the tool's answer at exit 0 or 1, listens inside a sandbox without nc or hostname, and cleans up after a
    // template that failed. A host that never turned the kind on is served as by 0.14.0.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_DRAINING_SERVER).toBe("0.12.0");
    expect(UPDATE_FLOOR).toBeNull();
    expect(compareVersions("0.14.1", "0.14.0")).toBe(1);
  });

  test("0.14.0 renames the sandbox kind's label and widens its default allow list: no stored-data change, and no worker is refused", () => {
    // The kind is off unless a host turned it on. A host that has it on needs server and worker on this release together:
    // the server registers and reserves `linux-sandbox`, and an older worker still prints the old `runs-on` line.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_SELF_UPDATING_WORKER).toBe("0.8.0");
    expect(MIN_DRAINING_SERVER).toBe("0.12.0");
    expect(UPDATE_FLOOR).toBeNull();
    expect(compareVersions("0.14.0", "0.13.1")).toBe(1);
  });

  test("0.13.1 changes how the dashboard looks and nothing else: no stored-data change, and nothing new is asked of a worker", () => {
    // The dashboard takes the project's colours, dark first. The server's behaviour, the protocol and the worker are those of 0.13.0.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_SELF_UPDATING_WORKER).toBe("0.8.0");
    expect(MIN_DRAINING_SERVER).toBe("0.12.0");
    expect(UPDATE_FLOOR).toBeNull();
    expect(compareVersions("0.13.1", "0.13.0")).toBe(1);
  });

  test("0.13.0 adds scale sets, switched off, with one stored-data change: server first, and no worker is refused or needs updating for them", () => {
    // A worker of 0.12.0 keeps serving and takes the update from the dashboard. What it lacks until it is updated: it reports no
    // `engine.reserved`, gives a runner no `PYTHON_CPU_COUNT`, knows no version floor (this release sets none), and reads no `supports` in `hello`.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_SELF_UPDATING_WORKER).toBe("0.8.0");
    expect(MIN_ACTIVITY_WORKER).toBe("0.9.0");
    expect(MIN_DRAINING_SERVER).toBe("0.12.0");
    expect(UPDATE_FLOOR).toBeNull();
    expect(supportsReconcile("0.12.0")).toBe(true);
    expect(compareVersions("0.13.0", "0.12.0")).toBe(1);
  });

  test("0.12.0 is the update from the dashboard, with one stored-data change: server first, and no worker is refused", () => {
    // A worker before this release has the update command and is not sent the instruction; nothing it is answered changes.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_SELF_UPDATING_WORKER).toBe("0.8.0");
    expect(MIN_ACTIVITY_WORKER).toBe("0.9.0");
    expect(compareVersions("0.12.0", "0.11.1")).toBe(1);
  });

  test("0.11.1 adds CPU hints in the worker: no migration, one optional field a peer may ignore, either order", () => {
    // A runner with a CPU limit is told how many CPUs it has; an older server drops the report's optional field, an older worker sends none.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_SELF_UPDATING_WORKER).toBe("0.8.0");
    expect(MIN_ACTIVITY_WORKER).toBe("0.9.0");
    expect(compareVersions("0.11.1", "0.11.0")).toBe(1);
  });

  test("0.11.0 changes the image every host starts runners from: no migration, nothing new on the worker interface, either order", () => {
    // The server's upgrade is what moves hosts to Running Man's runner image; a worker of 0.9.0 or later needs no update for it.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_SELF_UPDATING_WORKER).toBe("0.8.0");
    expect(MIN_ACTIVITY_WORKER).toBe("0.9.0");
    expect(compareVersions("0.11.0", "0.10.1")).toBe(1);
  });

  test("0.10.1 is fixes in the worker and the web app: no migration, nothing new on the worker interface, either order", () => {
    // The worker closes the runner's home directory to group and others before the runner starts; the dashboard notices a lapsed sign-in.
    // A worker older than 0.10.1 still serves; its runners keep the image's own mode on the home directory.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_SELF_UPDATING_WORKER).toBe("0.8.0");
    expect(MIN_ACTIVITY_WORKER).toBe("0.9.0");
    expect(compareVersions("0.10.1", "0.10.0")).toBe(1);
  });

  test("0.10.0 adds a kind of runner a worker may offer: no migration, the least worker served does not move, server and workers go in either order", () => {
    // A worker of 0.10.0 on an Apple Silicon Mac may offer engine runners (one sbx sandbox per job), held until its owner enables them.
    // An older worker offers what it always did; a server older than 0.10.0 does not know the offering and gives it nothing.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_SELF_UPDATING_WORKER).toBe("0.8.0");
    expect(MIN_ACTIVITY_WORKER).toBe("0.9.0");
    expect(supportsReconcile("0.9.0")).toBe(true);
    expect(compareVersions("0.10.0", "0.9.2")).toBe(1);
  });

  test("0.9.2 changes the server and the web app only: no migration, nothing on the worker interface", () => {
    // The home page is the whole landscape, waiting jobs are told by whom they wait for, and the live runner list says how an ended runner ended.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_SELF_UPDATING_WORKER).toBe("0.8.0");
    expect(MIN_ACTIVITY_WORKER).toBe("0.9.0");
    expect(supportsReconcile("0.9.0")).toBe(true);
  });

  test("0.9.1 changes the server and the web app only: no migration, and one optional word more on the poll", () => {
    // Counts cover every served repository, a host may offer several kinds of runner, and the graphs keep late samples.
    // A worker names what it could not list (`unable`) only when it has more than one kind, which no released worker has.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_SELF_UPDATING_WORKER).toBe("0.8.0");
    expect(MIN_ACTIVITY_WORKER).toBe("0.9.0");
    expect(supportsReconcile("0.9.0")).toBe(true);
  });

  test("0.8.2 is a patch: no migration, nothing on the wire, the least worker served does not move, and server and workers go in either order", () => {
    // Moving an organization's repositories into one runner group, the primary repository among them, is the server's business with GitHub alone.
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_SELF_UPDATING_WORKER).toBe("0.8.0");
    expect(supportsReconcile("0.8.1")).toBe(true);
  });

  test("0.8.3 changes one line of the web app and nothing else: nothing on the wire, no migration", () => {
    // The host row says what the host's runners are (Linux ARM64 Docker) before what the machine is (on macOS).
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(MIN_SELF_UPDATING_WORKER).toBe("0.8.0");
    expect(supportsReconcile("0.8.2")).toBe(true);
  });

  test("0.6.2 changes how the web app looks and nothing else: nothing on the wire, no migration", () => {
    expect(MIN_RECONCILING_WORKER).toBe("0.4.0");
    expect(supportsReconcile("0.6.1")).toBe(true);
  });

  test.each([
    ["0.4.0", true],
    ["0.4.1", true],
    ["0.10.0", true],
    ["1.0.0", true],
    ["0.3.9", false],
    ["0.2.0", false],
    ["", false],
    ["next", false],
  ])("%s reconciles: %p", (version, expected) => {
    expect(supportsReconcile(version)).toBe(expected);
  });
});
