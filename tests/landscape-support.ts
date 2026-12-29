/**
 * The run of specs/014-whole-landscape/research.md R1: two accounts, three repositories, two stand-in hosts and one
 * GitHub-hosted destination, against the in-memory GitHub. SIMULATED: it shows what the logic does, and nothing about GitHub.
 */
import { expect } from "bun:test";
import { HOSTED, addDestination, refresh } from "./cloud-support";
import type { Harness, HarnessOptions } from "./support";
import { ACME, JOB_LABELS, fleet, serve, severalAccounts } from "./targets-support";

export const MIN = 60_000;
export const FIRST = "octo/private-repo";
export const X64 = ["self-hosted", "linux", "X64"];

/** The first repository of one account, and two repositories of an organization in one runner group; two hosts. */
export async function landscape(options: HarnessOptions = {}) {
  const { h } = await severalAccounts(options);
  expect((await serve(h, [{ installationId: ACME, repoId: 21 }, { installationId: ACME, repoId: 22 }])).status).toBe(200);
  h.github.grantVariables("write");
  await refresh(h);
  const hosted = await addDestination(h, HOSTED);
  const hosts = fleet(h, 2);
  await hosts.pair(["linux-arm64", "linux-arm64"], 2);
  await hosts.pass(3 * MIN);
  return { h, hosts, hosted };
}

export type Hosts = ReturnType<typeof fleet>;

/** A job that asked for the destination's labels, taken by a runner that is not ours, for so many minutes. */
export async function cloudJob(h: Harness, hosts: Hosts, repoFullName: string, minutes: number, id: number) {
  const job = h.github.queueJob(HOSTED.labels, { repoFullName, workflowName: "build" });
  h.github.assign(job, { id, name: `GitHub Actions ${id}` });
  await hosts.pass(minutes * MIN);
  h.github.complete(job);
  return job;
}

/** One job of a repository run to its end on one of our own runners. */
export async function ownJob(h: Harness, hosts: Hosts, repoFullName: string) {
  const job = h.github.queueJob(JOB_LABELS, { repoFullName });
  await hosts.pass(70_000);
  expect(await hosts.runJobs()).toHaveLength(1);
  await hosts.pass(3 * MIN);
  await hosts.finish(job);
  await hosts.pass(70_000);
}

/** research.md R1: 5 cloud minutes in the first repository and 10 in a second; an own-runner job in two; three waiting. */
export async function auditRun(options: HarnessOptions = {}) {
  const context = await landscape(options);
  const { h, hosts } = context;
  await cloudJob(h, hosts, FIRST, 5, 9001);
  await cloudJob(h, hosts, "acme/web", 10, 9002);
  await ownJob(h, hosts, FIRST);
  await ownJob(h, hosts, "acme/api");
  for (const repoFullName of [FIRST, "acme/api", "acme/web"]) h.github.queueJob(X64, { repoFullName, workflowName: "x64 tests" });
  await hosts.pass(6 * MIN);
  return context;
}

