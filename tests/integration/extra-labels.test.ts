/**
 * Extra labels (spec 008, FR-071 to FR-076): labels a host's runners carry besides its own, which
 * several hosts may share, so that a job naming one runs on whichever of them has an idle runner.
 * Against stand-in workers, a fake GitHub and a manual clock: SIMULATED. Which idle runner takes a
 * job is GitHub's choice; here the test makes it, among the registrations that carry every label
 * the job names, exactly as they were sent to GitHub.
 */
import { describe, expect, test } from "bun:test";
import type { CloudView } from "../../shared/cloud-view";
import type { HostView, Snapshot } from "../../shared/snapshot";
import { listHostEvents } from "../../src/db/host-events";
import { getActiveHost } from "../../src/db/hosts";
import { getJob } from "../../src/db/jobs";
import { addDestination, cloud, PROVIDER, refresh, takeWithOwnRunner, VARIABLE } from "../cloud-support";
import {
  bringUp,
  claim,
  createHarness,
  enable,
  evidencePath,
  pairHost,
  pairHosts,
  pollMac,
  record,
  report,
  selectRepo,
  standInOf,
  type Harness,
  type PairedStandIn,
  type StandInKind,
} from "../support";

type Up = { id: string; name: string; launchId: string; imageRef: string };
const MIN = 60_000;
const SHARED = "team-ci";

const snapshot = async (h: Harness): Promise<Snapshot> => (await h.json(h.operator("GET", "/api/state"))) as Snapshot;
const hostView = async (h: Harness, hostId: string): Promise<HostView> => (await snapshot(h)).hosts.find((host) => host.id === hostId)!;
const relabel = (h: Harness, hostId: string, body: unknown) => h.operator("PUT", `/api/hosts/${hostId}`, body);
const refused = async (res: Response | Promise<Response>) => {
  const answer = await res;
  return [answer.status, ((await answer.json()) as { error?: string }).error];
};

/** Hosts paired and drained, as they are until capacity is asked of them: the state in which labels may change. */
async function paired(kinds: StandInKind[]) {
  const h = createHarness();
  await selectRepo(h);
  const hosts = await pairHosts(h, kinds);
  return { h, hosts };
}

/** Each host is given its extra labels and then asked for `target` runners, which come up and go online. */
async function serving(kinds: StandInKind[], extra: string[][], target = 1) {
  const { h, hosts } = await paired(kinds);
  const up = new Map<string, Up[]>();
  for (const [index, host] of hosts.entries()) {
    expect((await relabel(h, host.hostId, { extraLabels: extra[index] ?? [] })).status).toBe(200);
    await enable(h, host.token, target, target, host.hostId);
    up.set(host.hostId, await bringUp(h, host.token, target));
  }
  return { h, hosts, up };
}

/** GitHub's side of a match: the idle registrations that carry every label the job names, in any letter case. */
function idleRunnersFor(h: Harness, jobId: number): string[] {
  const wanted = h.github.workflowJobs.get(jobId)!.labels.map((label) => label.toLowerCase());
  return [...h.github.runners.values()]
    .filter((runner) => runner.status === "online" && !runner.busy)
    .filter((runner) => wanted.every((label) => runner.labels.some((carried) => carried.toLowerCase() === label)))
    .map((runner) => runner.name);
}

describe("extra labels typed in the pairing dialog (#70)", () => {
  const start = (h: Harness, body: unknown) => h.operator("POST", "/api/pairing", body);

  test("a host paired with two extra labels has them from its first runner on: registered with them, and a job naming one lands on it", async () => {
    const h = createHarness();
    await selectRepo(h);
    const stand = standInOf("linux-x64", 0);
    const { hostId, token } = await pairHost(h, { standIn: stand, name: "host-a", deploymentLabel: "rm-host-a", extraLabels: [SHARED, "gpu"] });
    // Never drained again to get them: it has not served yet.
    const shown = await hostView(h, hostId);
    expect(shown).toMatchObject({ deploymentLabel: "rm-host-a", extraLabels: [SHARED, "gpu"] });
    expect(shown.offerings[0]!.labels).toEqual(["self-hosted", "linux", "X64", "docker-container", "rm-host-a", SHARED, "gpu"]);
    // Recorded as the card records it: by whom and how many, never the labels themselves.
    const events = listHostEvents(h.db, hostId).filter((event) => event.type === "extra_labels_changed");
    expect(events).toMatchObject([{ detail: { by: "alice", count: 2 } }]);
    expect(JSON.stringify(events)).not.toContain(SHARED);
    await enable(h, token, 1, 1, hostId);
    const [first] = await bringUp(h, token, 1);
    const registered = [...h.github.runners.values()].find((runner) => runner.name === first!.name)!;
    expect(registered.labels).toEqual(["self-hosted", "linux", "X64", "docker-container", "rm-host-a", SHARED, "gpu"]);
    expect((await record(h, first!.id)).runner.labels).toEqual(registered.labels);
    const jobId = h.github.queueJob(["self-hosted", "gpu"]);
    expect(idleRunnersFor(h, jobId)).toEqual([first!.name]);
  });

  test("the offer says which extra labels the host will have; none unless they were asked for", async () => {
    const h = createHarness();
    expect((await h.json(start(h, { extraLabels: [SHARED] }))).extraLabels).toEqual([SHARED]);
    expect((await h.json(start(h, {}))).extraLabels).toEqual([]);
  });

  test.each([
    [{ extraLabels: "team-ci" }, 400, "invalid_request"],
    [{ extraLabels: [3] }, 400, "invalid_request"],
    [{ extraLabels: ["has space"] }, 400, "extra_labels_invalid"],
    [{ extraLabels: ["self-hosted"] }, 400, "extra_labels_invalid"],
    [{ extraLabels: ["Linux"] }, 400, "extra_labels_invalid"],
    [{ extraLabels: ["ubuntu-latest"] }, 400, "extra_labels_invalid"],
    [{ extraLabels: [SHARED, "TEAM-CI"] }, 400, "extra_labels_invalid"],
    [{ extraLabels: Array.from({ length: 9 }, (_, index) => `extra-${index}`) }, 400, "extra_labels_invalid"],
    [{ extraLabels: ["rm-host-a"] }, 409, "extra_label_taken"],
    [{ deploymentLabel: "studio", extraLabels: ["Studio"] }, 409, "extra_label_taken"],
  ])("%j is refused when the pairing is started, for the reason and in the words the card gives, and no code is issued", async (body, status, error) => {
    const { h, hosts } = await paired(["mac"]);
    const codes = () => h.db.query("SELECT COUNT(*) AS n FROM pairing_codes").get();
    const before = codes();
    const answer = await start(h, body);
    expect([answer.status, ((await answer.json()) as { error?: string }).error]).toEqual([status, error]);
    expect(codes()).toEqual(before);
    expect((await snapshot(h)).hosts.map((host) => host.id)).toEqual([hosts[0]!.hostId]);
  });

  test("the same message as on the card", async () => {
    const { h, hosts } = await paired(["mac"]);
    const message = async (res: Response | Promise<Response>) => ((await (await res).json()) as { message: string }).message;
    for (const extraLabels of [["Linux"], ["two words"], [SHARED, SHARED], ["ubuntu-latest"]]) {
      expect(await message(start(h, { extraLabels }))).toBe(await message(relabel(h, hosts[0]!.hostId, { extraLabels })));
    }
  });

  test("a label that became another host's own between the offer and the pairing is refused then: the code is kept and no host is made", async () => {
    const { h, hosts } = await paired(["mac"]);
    const offer = await h.json(start(h, { name: "host-b", deploymentLabel: "rm-host-b", extraLabels: [SHARED] }));
    const { code } = JSON.parse(Buffer.from(offer.token.split(".")[1], "base64url").toString());
    expect((await relabel(h, hosts[0]!.hostId, { deploymentLabel: SHARED })).status).toBe(200);
    const res = await h.worker("/pair", { code, host: standInOf("linux-x64", 1).description });
    expect([res.status, ((await res.json()) as { error?: string }).error]).toEqual([409, "extra_label_taken"]);
    expect(h.db.query("SELECT used_at, host_id FROM pairing_codes WHERE code_hash IS NOT NULL ORDER BY rowid DESC LIMIT 1").get()).toEqual({ used_at: null, host_id: null });
    expect((await snapshot(h)).hosts).toHaveLength(1);
  });
});

describe("extra labels on the host's own route", () => {
  test("a drained host is given extra labels: they are shown, its offerings carry them after the five, and the change is recorded without them", async () => {
    const { h, hosts } = await paired(["mac", "linux-x64"]);
    const [a, b] = hosts as [PairedStandIn, PairedStandIn];
    const res = await relabel(h, a.hostId, { extraLabels: [SHARED, "gpu"] });
    expect(res.status).toBe(200);
    const shown = (await res.json()) as Snapshot;
    expect(shown.hosts.map((host) => [host.name, host.deploymentLabel, host.extraLabels])).toEqual([
      ["host-a", "rm-host-a", [SHARED, "gpu"]],
      ["host-b", "rm-host-b", []],
    ]);
    expect(shown.hosts[0]!.offerings[0]!.labels).toEqual(["self-hosted", "linux", "ARM64", "docker-container", "rm-host-a", SHARED, "gpu"]);
    expect(shown.hosts[1]!.offerings[0]!.labels).toEqual(["self-hosted", "linux", "X64", "docker-container", "rm-host-b"]);
    const events = listHostEvents(h.db, a.hostId).filter((event) => event.type === "extra_labels_changed");
    expect(events.map((event) => event.detail)).toEqual([{ by: "alice", count: 2 }]);
    expect(listHostEvents(h.db, b.hostId).filter((event) => event.type === "extra_labels_changed")).toEqual([]);
    // The whole list is sent each time: an empty one takes them all away.
    expect((await relabel(h, a.hostId, { extraLabels: [] })).status).toBe(200);
    expect((await hostView(h, a.hostId)).extraLabels).toEqual([]);
  });

  test("another host may have the same extra label, in any letter case: that is what they are for", async () => {
    const { h, hosts } = await paired(["mac", "linux-x64"]);
    expect((await relabel(h, hosts[0]!.hostId, { extraLabels: [SHARED] })).status).toBe(200);
    expect((await relabel(h, hosts[1]!.hostId, { extraLabels: ["Team-CI"] })).status).toBe(200);
    expect((await snapshot(h)).hosts.map((host) => host.extraLabels)).toEqual([[SHARED], ["Team-CI"]]);
  });

  test.each([
    [{ extraLabels: "team-ci" }, 400, "invalid_request"],
    [{ extraLabels: [3] }, 400, "invalid_request"],
    [{ extraLabels: ["has space"] }, 400, "extra_labels_invalid"],
    [{ extraLabels: [""] }, 400, "extra_labels_invalid"],
    [{ extraLabels: ["x".repeat(65)] }, 400, "extra_labels_invalid"],
    [{ extraLabels: ["self-hosted"] }, 400, "extra_labels_invalid"],
    [{ extraLabels: ["Linux"] }, 400, "extra_labels_invalid"],
    [{ extraLabels: ["arm64"] }, 400, "extra_labels_invalid"],
    [{ extraLabels: ["X64"] }, 400, "extra_labels_invalid"],
    [{ extraLabels: ["docker-container"] }, 400, "extra_labels_invalid"],
    [{ extraLabels: ["ubuntu-latest"] }, 400, "extra_labels_invalid"],
    [{ extraLabels: ["macos-15"] }, 400, "extra_labels_invalid"],
    [{ extraLabels: ["Windows-2022"] }, 400, "extra_labels_invalid"],
    [{ extraLabels: [SHARED, "TEAM-CI"] }, 400, "extra_labels_invalid"],
    [{ extraLabels: Array.from({ length: 9 }, (_, index) => `extra-${index}`) }, 400, "extra_labels_invalid"],
    // "This host only" stays exact: no extra label is any host's own label.
    [{ extraLabels: ["rm-host-b"] }, 409, "extra_label_taken"],
    [{ extraLabels: ["RM-HOST-A"] }, 409, "extra_label_taken"],
    [{ deploymentLabel: "studio", extraLabels: ["Studio"] }, 409, "extra_label_taken"],
  ])("%j is refused, and nothing changes", async (body, status, error) => {
    const { h, hosts } = await paired(["mac", "linux-x64"]);
    expect((await relabel(h, hosts[0]!.hostId, { extraLabels: ["kept"] })).status).toBe(200);
    expect(await refused(relabel(h, hosts[0]!.hostId, body))).toEqual([status, error]);
    expect(getActiveHost(h.db, hosts[0]!.hostId)).toMatchObject({ deploymentLabel: "rm-host-a", extraLabels: ["kept"] });
  });

  test("eight are accepted, and its runners would be registered with thirteen labels", async () => {
    const { h, hosts } = await paired(["mac"]);
    const eight = Array.from({ length: 8 }, (_, index) => `extra-${index}`);
    expect((await relabel(h, hosts[0]!.hostId, { extraLabels: eight })).status).toBe(200);
    expect((await hostView(h, hosts[0]!.hostId)).offerings[0]!.labels).toHaveLength(13);
  });

  test("a host's own label may not be what another host has as an extra label: on a change, and when a pairing is asked for", async () => {
    const { h, hosts } = await paired(["mac", "linux-x64"]);
    const [a, b] = hosts as [PairedStandIn, PairedStandIn];
    expect((await relabel(h, a.hostId, { extraLabels: [SHARED] })).status).toBe(200);
    expect(await refused(relabel(h, b.hostId, { deploymentLabel: "Team-CI" }))).toEqual([409, "label_taken"]);
    expect(await refused(h.operator("POST", "/api/pairing", { deploymentLabel: SHARED }))).toEqual([409, "label_taken"]);
    // Nor its own extra label, unless that is taken out in the same change.
    expect(await refused(relabel(h, a.hostId, { deploymentLabel: SHARED }))).toEqual([409, "extra_label_taken"]);
    expect((await relabel(h, a.hostId, { deploymentLabel: SHARED, extraLabels: [] })).status).toBe(200);
    expect(getActiveHost(h.db, a.hostId)).toMatchObject({ deploymentLabel: SHARED, extraLabels: [] });
  });

  test("the label a host gives up may become its extra label in the same change, so workflows that named it still reach it", async () => {
    const { h, hosts } = await paired(["mac"]);
    const res = await relabel(h, hosts[0]!.hostId, { deploymentLabel: "studio", extraLabels: ["rm-host-a"] });
    expect(res.status).toBe(200);
    expect((await hostView(h, hosts[0]!.hostId)).offerings[0]!.labels).toEqual(["self-hosted", "linux", "ARM64", "docker-container", "studio", "rm-host-a"]);
  });

  test("the label a pairing still open has promised is not free as an extra label", async () => {
    const { h, hosts } = await paired(["mac"]);
    expect((await h.operator("POST", "/api/pairing", { deploymentLabel: "rack" })).status).toBe(201);
    expect(await refused(relabel(h, hosts[0]!.hostId, { extraLabels: ["rack"] }))).toEqual([409, "extra_label_taken"]);
  });

  test("a label of a cloud destination cannot be an extra label, and a destination an extra label would serve whole is refused", async () => {
    const { h, hosts } = await paired(["mac"]);
    h.github.grantVariables("write");
    await refresh(h);
    await addDestination(h, { ...PROVIDER, labels: ["provider-pool", "big"] });
    expect(await refused(relabel(h, hosts[0]!.hostId, { extraLabels: ["Provider-Pool"] }))).toEqual([400, "extra_labels_invalid"]);
    expect((await relabel(h, hosts[0]!.hostId, { extraLabels: [SHARED] })).status).toBe(200);
    // Every label of the destination would be carried by one of the host's runners: it could take the destination's jobs.
    for (const labels of [[SHARED], ["self-hosted", "TEAM-CI"], ["linux", SHARED, "ARM64"]]) {
      const res = await h.operator("POST", "/api/cloud/destinations", { ...PROVIDER, name: `d-${labels.join("-")}`, labels });
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ error: "invalid_destination", field: "labels", reason: "not_distinct" });
    }
  });

  test("only while the host is drained: refused while it is enabled and while a runner of it is left, then accepted; another host's state does not matter", async () => {
    const { h, hosts } = await paired(["mac", "linux-x64"]);
    const [a, b] = hosts as [PairedStandIn, PairedStandIn];
    await enable(h, a.token, 1, 1, a.hostId);
    const [runner] = await bringUp(h, a.token);
    expect(await refused(relabel(h, a.hostId, { extraLabels: [SHARED] }))).toEqual([409, "host_not_drained"]);
    // What cannot be used is said to be so whatever the host is doing.
    expect(await refused(relabel(h, a.hostId, { extraLabels: ["linux"] }))).toEqual([400, "extra_labels_invalid"]);
    // The other host is drained, and may be changed while this one serves.
    expect((await relabel(h, b.hostId, { extraLabels: [SHARED] })).status).toBe(200);
    // The same list as it has is no change, and is not refused.
    expect((await relabel(h, a.hostId, { extraLabels: [] })).status).toBe(200);
    expect((await h.operator("PUT", `/api/hosts/${a.hostId}/capacity`, { drain: true })).status).toBe(200);
    await h.reconciler.tick();
    expect(await refused(relabel(h, a.hostId, { extraLabels: [SHARED] }))).toEqual([409, "host_not_drained"]);
    expect(await pollMac(h, a.token, 1, [runner!.id])).toMatchObject({ command: "retire" });
    await report(h, a.token, runner!.id, { type: "container_exited", exitCode: 0 });
    await report(h, a.token, runner!.id, { type: "cleanup", containerRemoved: true });
    await h.reconciler.tick();
    expect((await relabel(h, a.hostId, { extraLabels: [SHARED] })).status).toBe(200);
    expect(getActiveHost(h.db, a.hostId)!.extraLabels).toEqual([SHARED]);
    // The runner that was registered before keeps the labels it was registered with.
    expect((await record(h, runner!.id)).runner.labels).toEqual(["self-hosted", "linux", "ARM64", "docker-container", "rm-host-a"]);
  });

  test("a rename alone needs no drain and leaves the extra labels as they are", async () => {
    const { h, hosts } = await serving(["mac"], [[SHARED]]);
    expect((await relabel(h, hosts[0]!.hostId, { name: "studio" })).status).toBe(200);
    expect(await hostView(h, hosts[0]!.hostId)).toMatchObject({ name: "studio", extraLabels: [SHARED] });
  });
});

describe("what a runner is registered with", () => {
  test("the five labels and then the host's extra labels, as sent to GitHub, as kept on the record, and as told to the worker", async () => {
    const { h, hosts } = await paired(["mac", "linux-x64"]);
    const [a, b] = hosts as [PairedStandIn, PairedStandIn];
    expect((await relabel(h, a.hostId, { extraLabels: [SHARED, "gpu"] })).status).toBe(200);
    expect((await relabel(h, b.hostId, { extraLabels: [SHARED] })).status).toBe(200);
    await enable(h, a.token, 1, 1, a.hostId);
    const start = await pollMac(h, a.token, 1);
    expect(start.command).toBe("start");
    const onA = ["self-hosted", "linux", "ARM64", "docker-container", "rm-host-a", SHARED, "gpu"];
    expect(start.runner.labels).toEqual(onA);
    expect((await claim(h, a.token, start.runner)).status).toBe(200);
    await enable(h, b.token, 1, 1, b.hostId);
    const [onBRunner] = await bringUp(h, b.token);
    expect(h.github.jitCalls.map((call) => call.labels)).toEqual([onA, ["self-hosted", "linux", "X64", "docker-container", "rm-host-b", SHARED]]);
    expect((await record(h, start.runner.id)).runner.labels).toEqual(onA);
    expect((await record(h, onBRunner!.id)).runner).toMatchObject({ hostId: b.hostId, runnerArch: "x64" });
  });

  test("a worker older than 0.6.0 is told the longer list in the field it always had, claims as it always did, and its runner is registered with the extra labels", async () => {
    const h = createHarness();
    await selectRepo(h);
    // Paired as 0.5.x did: no name, no label, a worker that reports no offerings and reads none.
    const { hostId, token } = await pairHost(h);
    expect((await relabel(h, hostId, { extraLabels: [SHARED] })).status).toBe(200);
    await enable(h, token);
    const start = await pollMac(h, token, 1);
    // Exactly the fields a 0.5.x worker is sent: nothing new stands beside `labels`.
    expect(Object.keys(start.runner).sort()).toEqual(["id", "imageRef", "labels", "launchExpiresAt", "launchId", "name"]);
    expect(start.runner.labels).toEqual(["self-hosted", "linux", "ARM64", "docker-container", "running-man-mac", SHARED]);
    expect((await claim(h, token, start.runner)).status).toBe(200);
    expect(h.github.jitCalls[0]!.labels).toEqual(["self-hosted", "linux", "ARM64", "docker-container", "running-man-mac", SHARED]);
    // The four labels a 0.5.0 workflow names are still among them.
    for (const label of ["self-hosted", "linux", "ARM64", "running-man-mac"]) expect(h.github.jitCalls[0]!.labels).toContain(label);
  });
});

describe("a Mac and a Linux x64 server share an extra label", () => {
  /** Both hosts serving, with a worker each that does what it is told and a clock that passes for both. */
  async function shared(target = 1) {
    const { h, hosts, up } = await serving(["mac", "linux-x64"], [[SHARED], [SHARED]], target);
    const [mac, linux] = hosts as [PairedStandIn, PairedStandIn];
    h.github.grantVariables("read");
    const work = async (host: PairedStandIn) => {
      const mine = up.get(host.hostId)!;
      for (;;) {
        const command = await pollMac(h, host.token, target, mine.map((runner) => runner.id));
        if (command.command === "start") {
          expect((await claim(h, host.token, command.runner)).status).toBe(200);
          await report(h, host.token, command.runner.id, { type: "container_started", containerId: `c-${command.runner.id}` });
          h.github.goOnline(command.runner.name);
          mine.push(command.runner);
        } else if (command.command === "retire") {
          const [gone] = mine.splice(mine.findIndex((runner) => runner.id === command.runnerId), 1);
          await report(h, host.token, gone!.id, { type: "container_exited", exitCode: 0 });
          await report(h, host.token, gone!.id, { type: "cleanup", containerRemoved: true });
        } else break;
        await h.reconciler.tick();
      }
    };
    const pass = async (ms: number) => {
      for (let elapsed = 0; elapsed < ms; elapsed += 10_000) {
        h.clock.advance(10_000);
        for (const host of hosts) await work(host);
        await h.reconciler.tick();
      }
    };
    const hostOf = (runnerName: string) => hosts.find((host) => up.get(host.hostId)!.some((runner) => runner.name === runnerName))!;
    /** The job is taken by the named runner, runs, and ends; the runner's container goes with it. */
    const finish = async (jobId: number, runnerName: string) => {
      const host = hostOf(runnerName);
      const runner = up.get(host.hostId)!.find((candidate) => candidate.name === runnerName)!;
      h.github.complete(jobId);
      h.github.completeJob(runnerName);
      await report(h, host.token, runner.id, { type: "container_exited", exitCode: 0 });
      await report(h, host.token, runner.id, { type: "cleanup", containerRemoved: true });
      up.set(host.hostId, up.get(host.hostId)!.filter((candidate) => candidate.id !== runner.id));
      await h.reconciler.tick();
    };
    return { h, hosts, up, mac, linux, pass, hostOf, finish };
  }

  test("two jobs that ask for it at once are served one on each host; with one drained, the other goes on serving that label", async () => {
    const { h, up, mac, linux, pass, hostOf, finish } = await shared();
    const runnerOn = (host: PairedStandIn) => up.get(host.hostId)![0]!;

    // ── Two jobs at once: one idle runner on each host carries the label, so each takes one ──
    const first = h.github.queueJob(["self-hosted", SHARED]);
    const second = h.github.queueJob(["self-hosted", SHARED]);
    await pass(MIN);
    expect([first, second].map((id) => getJob(h.db, id)!.askedFor)).toEqual(["own", "own"]);
    expect(idleRunnersFor(h, first).sort()).toEqual([runnerOn(mac).name, runnerOn(linux).name].sort());
    const firstRunner = idleRunnersFor(h, first)[0]!;
    takeWithOwnRunner(h, first, firstRunner);
    // The runner that took the first is busy: the second has exactly one left, on the other host.
    const [secondRunner, ...none] = idleRunnersFor(h, second);
    expect(none).toEqual([]);
    expect(hostOf(secondRunner!).hostId).not.toBe(hostOf(firstRunner).hostId);
    takeWithOwnRunner(h, second, secondRunner!);
    await pass(2 * MIN);
    const busy = (await snapshot(h)).runners.filter((runner) => runner.state === "busy").map((runner) => [runner.hostName, runner.runnerArch]);
    expect(busy.sort()).toEqual([["host-a", "arm64"], ["host-b", "x64"]]);
    expect((await snapshot(h)).pool.runners).toMatchObject({ busy: 2 });
    await finish(first, firstRunner);
    await finish(second, secondRunner!);
    await pass(MIN);
    // Each is attributed to the host whose runner ran it: by the runner record, never by the label.
    expect([getJob(h.db, first)!.ownHostId, getJob(h.db, second)!.ownHostId].sort()).toEqual([mac.hostId, linux.hostId].sort());
    expect([up.get(mac.hostId)!.length, up.get(linux.hostId)!.length]).toEqual([1, 1]);

    // ── The Mac is drained: the Linux server goes on serving the label ──
    expect((await h.operator("PUT", `/api/hosts/${mac.hostId}/capacity`, { drain: true })).status).toBe(200);
    await pass(MIN);
    expect(up.get(mac.hostId)).toEqual([]);
    const whileMacDrained = h.github.queueJob(["self-hosted", SHARED]);
    await pass(MIN);
    expect(idleRunnersFor(h, whileMacDrained)).toEqual([runnerOn(linux).name]);
    const shown = (await cloud(h)) as CloudView;
    expect(shown.availability).toMatchObject({ ownCanTakeWork: true, idle: 1 });
    const onLinux = runnerOn(linux).name;
    takeWithOwnRunner(h, whileMacDrained, onLinux);
    await pass(MIN);
    await finish(whileMacDrained, onLinux);
    await pass(MIN);
    expect(getJob(h.db, whileMacDrained)).toMatchObject({ askedFor: "own", ownHostId: linux.hostId, status: "completed" });

    // ── And the other way round: the Linux server drained, the Mac resumed ──
    expect((await h.operator("PUT", `/api/hosts/${mac.hostId}/capacity`, { drain: false })).status).toBe(200);
    expect((await h.operator("PUT", `/api/hosts/${linux.hostId}/capacity`, { drain: true })).status).toBe(200);
    await pass(MIN);
    expect([up.get(mac.hostId)!.length, up.get(linux.hostId)!.length]).toEqual([1, 0]);
    const whileLinuxDrained = h.github.queueJob(["self-hosted", SHARED]);
    await pass(MIN);
    expect(idleRunnersFor(h, whileLinuxDrained)).toEqual([runnerOn(mac).name]);
    const onMac = runnerOn(mac).name;
    takeWithOwnRunner(h, whileLinuxDrained, onMac);
    await pass(MIN);
    await finish(whileLinuxDrained, onMac);
    await pass(MIN);
    expect(getJob(h.db, whileLinuxDrained)).toMatchObject({ askedFor: "own", ownHostId: mac.hostId, status: "completed" });
    // Nothing was ever re-run or moved by Running Man.
    expect(h.github.log.map((entry) => entry.method).filter((method) => /rerun|dispatch|requeue|createJob/i.test(method))).toEqual([]);
  });

  test("each host's own label still reaches that host alone, and the architecture named beside the shared label narrows it", async () => {
    const { h, up, mac, linux, pass } = await shared();
    const macOnly = h.github.queueJob(["self-hosted", mac.deploymentLabel]);
    const x64Only = h.github.queueJob(["self-hosted", SHARED, "X64"]);
    const armOnly = h.github.queueJob(["self-hosted", SHARED, "ARM64"]);
    await pass(MIN);
    expect(idleRunnersFor(h, macOnly)).toEqual([up.get(mac.hostId)![0]!.name]);
    expect(idleRunnersFor(h, x64Only)).toEqual([up.get(linux.hostId)![0]!.name]);
    expect(idleRunnersFor(h, armOnly)).toEqual([up.get(mac.hostId)![0]!.name]);
    expect([macOnly, x64Only, armOnly].map((id) => getJob(h.db, id)!.askedFor)).toEqual(["own", "own", "own"]);
  });

  test("the card of each says that the label is carried by both architectures; a host that shares with its own kind, or with nobody, is not warned", async () => {
    const { h, hosts } = await paired(["mac", "linux-x64", "linux-arm64"]);
    const [mac, x64, arm] = hosts as [PairedStandIn, PairedStandIn, PairedStandIn];
    expect((await relabel(h, mac.hostId, { extraLabels: [SHARED, "arm-pool", "alone"] })).status).toBe(200);
    expect((await relabel(h, x64.hostId, { extraLabels: ["TEAM-CI"] })).status).toBe(200);
    expect((await relabel(h, arm.hostId, { extraLabels: ["arm-pool"] })).status).toBe(200);
    const shown = await snapshot(h);
    expect(shown.hosts.map((host) => host.sharedLabels)).toEqual([
      [
        { label: SHARED, others: [{ hostId: x64.hostId, name: "host-b" }], architectures: ["arm64", "x64"], mixedArchitectures: true },
        { label: "arm-pool", others: [{ hostId: arm.hostId, name: "host-c" }], architectures: ["arm64"], mixedArchitectures: false },
        { label: "alone", others: [], architectures: ["arm64"], mixedArchitectures: false },
      ],
      [{ label: "TEAM-CI", others: [{ hostId: mac.hostId, name: "host-a" }], architectures: ["arm64", "x64"], mixedArchitectures: true }],
      [{ label: "arm-pool", others: [{ hostId: mac.hostId, name: "host-a" }], architectures: ["arm64"], mixedArchitectures: false }],
    ]);
    // A revoked host no longer shares anything.
    expect((await h.operator("POST", `/api/hosts/${x64.hostId}/revoke`, { confirm: true, confirmBusy: true })).status).toBe(200);
    expect((await hostView(h, mac.hostId)).sharedLabels[0]).toEqual({ label: SHARED, others: [], architectures: ["arm64"], mixedArchitectures: false });
  });

  test("a name that suggests an architecture decides nothing: the warning follows what each host measured", async () => {
    const h = createHarness();
    await selectRepo(h);
    const one = await pairHost(h, { standIn: standInOf("linux-x64", 0), name: "arm64-mac-mini", deploymentLabel: "apple-silicon" });
    const two = await pairHost(h, { standIn: standInOf("linux-x64", 1), name: "x64-rack", deploymentLabel: "rack" });
    for (const host of [one, two]) expect((await relabel(h, host.hostId, { extraLabels: ["arm64-builds"] })).status).toBe(200);
    expect((await hostView(h, one.hostId)).sharedLabels).toEqual([
      { label: "arm64-builds", others: [{ hostId: two.hostId, name: "x64-rack" }], architectures: ["x64"], mixedArchitectures: false },
    ]);
  });
});

describe("jobs, the cloud switch and availability with extra labels", () => {
  test("a job that names a label no host has is listed as offered by nobody; once hosts carry it as an extra label it is not, and both are named as eligible", async () => {
    const { h, hosts } = await paired(["mac", "linux-x64"]);
    const [mac, linux] = hosts as [PairedStandIn, PairedStandIn];
    h.github.grantVariables("read");
    const pass = async (ms: number) => {
      for (let elapsed = 0; elapsed < ms; elapsed += 10_000) {
        h.clock.advance(10_000);
        for (const host of hosts) await pollMac(h, host.token, 1);
        await h.reconciler.tick();
      }
    };
    const before = h.github.queueJob(["self-hosted", SHARED], { workflowName: "ci" });
    await pass(3 * MIN);
    expect(getJob(h.db, before)!.askedFor).toBe("other");
    expect((await cloud(h)).unservedJobs).toMatchObject([{ jobId: before, labels: ["self-hosted", SHARED], eligible: [], noHostOffers: true }]);

    for (const host of hosts) expect((await relabel(h, host.hostId, { extraLabels: [SHARED] })).status).toBe(200);
    const after = h.github.queueJob(["self-hosted", "TEAM-CI"], { workflowName: "ci" });
    await pass(3 * MIN);
    // What a job asked for is set once, at first sight; which hosts could take it is as things stand now.
    expect([getJob(h.db, before)!.askedFor, getJob(h.db, after)!.askedFor]).toEqual(["other", "own"]);
    const listed = (await cloud(h)).unservedJobs;
    expect(listed.map((job) => [job.jobId, job.noHostOffers, job.eligible.map((host) => host.name)])).toEqual(
      expect.arrayContaining([
        [before, false, ["host-a", "host-b"]],
        [after, false, ["host-a", "host-b"]],
      ])
    );
    expect(listed).toHaveLength(2);
    // Only the Mac has it now: only the Mac is eligible.
    expect((await relabel(h, linux.hostId, { extraLabels: [] })).status).toBe(200);
    expect((await cloud(h)).unservedJobs.map((job) => job.eligible.map((host) => host.hostId))).toEqual([[mac.hostId], [mac.hostId]]);
  });

  test("the variable, or a workflow's fallback, naming an extra label means own runners, and says which hosts it reaches", async () => {
    const { h, hosts } = await serving(["mac", "linux-x64"], [[SHARED], [SHARED, "gpu"]]);
    const [mac, linux] = hosts as [PairedStandIn, PairedStandIn];
    h.github.grantVariables("write");
    h.github.changeOutside(VARIABLE, JSON.stringify(["self-hosted", SHARED]));
    let shown = await refresh(h);
    expect(shown.state.current).toMatchObject({ kind: "own", explicit: true, reaches: [{ hostId: mac.hostId, name: "host-a" }, { hostId: linux.hostId, name: "host-b" }] });
    expect(shown.ownLabelSets.map((set) => set.labels)).toEqual([
      ["self-hosted", "linux", "ARM64", "docker-container", "rm-host-a", SHARED],
      ["self-hosted", "linux", "X64", "docker-container", "rm-host-b", SHARED, "gpu"],
    ]);
    h.github.changeOutside(VARIABLE, JSON.stringify(["self-hosted", "GPU"]));
    shown = await refresh(h);
    expect(shown.state.current).toMatchObject({ kind: "own", explicit: true, reaches: [{ hostId: linux.hostId, name: "host-b" }] });
    // A label nobody carries is not ours.
    h.github.changeOutside(VARIABLE, JSON.stringify(["self-hosted", "other-team"]));
    expect((await refresh(h)).state.current).toMatchObject({ kind: "unrecognised", usable: true });
    // A job that names the shared label was routed by nobody's mistake: it is not listed as not routed.
    h.github.changeOutside(VARIABLE, null);
    await refresh(h);
    const job = h.github.queueJob(["self-hosted", SHARED]);
    h.clock.advance(MIN);
    for (const host of hosts) await pollMac(h, host.token, 1, []);
    await h.reconciler.tick();
    expect(getJob(h.db, job)).toMatchObject({ askedFor: "own", routed: true });
    expect((await cloud(h)).notRouted).toEqual([]);
  });

  test("what the stored value means is worked out again when extra labels change, with no request to GitHub", async () => {
    const { h, hosts } = await paired(["mac"]);
    h.github.grantVariables("write");
    h.github.changeOutside(VARIABLE, JSON.stringify(["self-hosted", SHARED]));
    expect((await refresh(h)).state.current).toMatchObject({ kind: "unrecognised", usable: true });
    const requests = h.github.log.length;
    expect((await relabel(h, hosts[0]!.hostId, { extraLabels: [SHARED] })).status).toBe(200);
    expect((await cloud(h)).state.current).toMatchObject({ kind: "own", explicit: true });
    expect(h.github.log.length).toBe(requests);
  });
});

describe("exports", () => {
  test("extra labels are withheld like the host's own label, on the host and on its runners, unless they are asked for", async () => {
    const { h, hosts, up } = await serving(["mac", "linux-x64"], [[SHARED, "gpu-pool"], [SHARED]]);
    const [mac] = hosts as [PairedStandIn, PairedStandIn];
    const runner = up.get(mac.hostId)![0]!;
    const exports = async (query: string) =>
      [
        await h.json(h.operator("GET", `/api/evidence/qualification${query}`)),
        await h.json(h.operator("GET", `${evidencePath(h, mac.hostId)}${query}`)),
        await h.json(h.operator("GET", `/api/runners/${runner.id}/evidence${query}`)),
      ] as Array<Record<string, any>>;
    const [qualification, pool, one] = await exports("");
    for (const exported of [qualification, pool, one]) {
      const text = JSON.stringify(exported);
      for (const label of [SHARED, "gpu-pool", "rm-host-a", "rm-host-b"]) expect(text).not.toContain(`"${label}"`);
    }
    expect(qualification!.hosts.map((host: { extraLabels: string[] }) => host.extraLabels)).toEqual([["<extra-label>", "<extra-label>"], ["<extra-label>"]]);
    expect(pool!.host).toMatchObject({ deploymentLabel: "<deployment-label>", extraLabels: ["<extra-label>", "<extra-label>"] });
    expect(one!.runner.labels).toEqual(["self-hosted", "linux", "ARM64", "docker-container", "<deployment-label>", "<extra-label>", "<extra-label>"]);
    const [named, namedPool, namedOne] = await exports("?includeLabels=1");
    expect(named!.hosts[0]).toMatchObject({ deploymentLabel: "rm-host-a", extraLabels: [SHARED, "gpu-pool"] });
    expect(namedPool!.host).toMatchObject({ deploymentLabel: "rm-host-a", extraLabels: [SHARED, "gpu-pool"] });
    expect(namedOne!.runner.labels).toEqual(["self-hosted", "linux", "ARM64", "docker-container", "rm-host-a", SHARED, "gpu-pool"]);
  });
});
