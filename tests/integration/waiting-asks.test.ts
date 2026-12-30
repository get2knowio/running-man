/**
 * Whom each waiting job waits for, in every place that lists or counts waiting jobs: the Availability card's
 * lists, the repositories table, and Activity. One account's repository and an organization's two in one runner
 * group; two hosts; a GitHub-hosted destination and a provider. SIMULATED against the in-memory GitHub.
 */
import { describe, expect, test } from "bun:test";
import { waitingJobs } from "../../src/core/activity";
import { PROVIDER, addDestination, cloud, takeElsewhere } from "../cloud-support";
import { FIRST, MIN, landscape } from "../landscape-support";
import { JOB_LABELS, state } from "../targets-support";

const OTHER_SIZE = ["provider-a-2vcpu-arm64"];

async function mixed() {
  const context = await landscape();
  const { h, hosts } = context;
  const provider = await addDestination(h, PROVIDER);
  const queue = (labels: string[], repoFullName: string, workflowName: string) => h.github.queueJob(labels, { repoFullName, workflowName });
  const jobs = {
    // (b) own runners that no host offers, in a repository of each account.
    x64: queue(["self-hosted", "linux", "X64"], FIRST, "x64 tests"),
    gone: queue(["self-hosted", "linux", "ARM64", "some-host"], "acme/api", "deploy"),
    // (c) cloud runners: a destination's exact labels, the provider's other size, GitHub's own names.
    exact: queue(PROVIDER.labels, FIRST, "build"),
    size: queue(OTHER_SIZE, "acme/web", "validate"),
    size2: queue(OTHER_SIZE, "acme/api", "validate"),
    latest: queue(["ubuntu-latest"], "acme/web", "lint"),
    mac: queue(["macos-15"], FIRST, "ios"),
    // (d) a label nobody knows.
    unknown: queue(["gpu-box"], "acme/web", "train"),
  };
  await hosts.pass(3 * MIN);
  return { ...context, provider, jobs };
}

describe("waiting jobs, by whom they wait for", () => {
  test("a job that names a cloud runner is never listed as unserved; it is counted, by whose runners", async () => {
    const { h, hosted, provider, jobs } = await mixed();
    const view = await cloud(h);
    expect(view.unservedJobs.map((job) => [job.repository, job.workflowName, job.ask, job.noHostOffers])).toEqual([
      [FIRST, "x64 tests", "no_host", true],
      ["acme/api", "deploy", "no_host", true],
      ["acme/web", "train", "unknown", true],
    ]);
    expect(view.unserved).toBe(3);
    expect(view.unservedJobs.every((job) => job.state === "queued")).toBe(true);
    expect(view.waitingForCloud).toEqual({
      jobs: 5,
      oldestSince: h.github.workflowJobs.get(jobs.exact)!.createdAt,
      by: [
        { name: PROVIDER.name, destinationId: provider, jobs: 3 },
        { name: "GitHub-hosted", destinationId: hosted, jobs: 2 },
      ],
    });
    // The summary on the snapshot counts the same.
    const snapshot = await state(h);
    expect(snapshot.cloud!.waitingForCloud).toEqual(view.waitingForCloud);
    expect(snapshot.cloud!.unserved).toBe(3);
  });

  test("the card's count, the repositories table and Activity count the jobs that wait for own runners, and no other", async () => {
    const { h } = await mixed();
    const view = await cloud(h);
    expect(view.waitingByRepository).toEqual([
      { repository: FIRST, waiting: 1 },
      { repository: "acme/api", waiting: 1 },
      { repository: "acme/web", waiting: 0 },
    ]);
    // None of them names labels a host carries.
    expect(view.availability.waiting).toBe(0);
    const snapshot = await state(h);
    expect(snapshot.targets.map((target) => [target.account, target.waiting])).toEqual([["octo", 1], ["acme", 1]]);
    expect(waitingJobs(h.core)).toBe(2);
    // Nothing says the own runners are failing a job that was never meant for them: the one warning is the switch's own,
    // of the first repository's jobs that named labels directly.
    expect(view.warnings).toEqual([{ code: "not_routed", jobs: 2 }]);
  });

  test("a job running on a cloud runner is in no list and no count", async () => {
    const { h, hosts, jobs } = await mixed();
    for (const job of [jobs.exact, jobs.size, jobs.size2, jobs.latest, jobs.mac]) takeElsewhere(h, job);
    await hosts.pass(2 * MIN);
    const view = await cloud(h);
    expect(view.waitingForCloud).toEqual({ jobs: 0, oldestSince: null, by: [] });
    expect(view.unservedJobs.map((job) => job.ask)).toEqual(["no_host", "no_host", "unknown"]);
    expect(view.unservedJobs.map((job) => job.jobId)).not.toContain(jobs.exact);
  });

  test("a job that names labels a host carries, in a repository of the runner group, waits for own runners", async () => {
    const { h, hosts } = await landscape();
    for (const host of hosts.hosts()) expect((await h.operator("PUT", `/api/hosts/${host.hostId}/capacity`, { drain: true })).status).toBe(200);
    await hosts.pass(MIN);
    const job = h.github.queueJob(JOB_LABELS, { repoFullName: "acme/web", workflowName: "deploy" });
    await hosts.pass(3 * MIN);
    const view = await cloud(h);
    expect(view.unservedJobs.map((entry) => [entry.jobId, entry.repository, entry.ask, entry.noHostOffers, entry.eligible.length])).toEqual([[job, "acme/web", "own", false, 2]]);
    expect(view.availability.waiting).toBe(1);
    expect(view.waitingForCloud.jobs).toBe(0);
  });

  test("listing and counting them asks GitHub for nothing", async () => {
    const { h } = await mixed();
    const before = h.github.log.length;
    for (const path of ["/api/state", "/api/cloud"]) expect((await h.operator("GET", path)).status).toBe(200);
    expect(h.github.log.length).toBe(before);
  });
});
