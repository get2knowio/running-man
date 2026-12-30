/**
 * Several repositories across several accounts (spec 010), against stand-in workers, a fake GitHub and a
 * manual clock. SIMULATED: nothing here says what GitHub does. Every live check is LIVE VALIDATION PENDING
 * (specs/010-several-repositories/evidence/README.md).
 */
import { describe, expect, test } from "bun:test";
import type { SpendView } from "../../shared/cloud-view";
import { listTargets } from "../../src/db/targets";
import { ACME, ALICE, fleet, JOB_LABELS, serve, severalAccounts, standing, state, targetOf } from "../targets-support";

const MIN = 60_000;
const THREE = [
  { installationId: ACME, repoId: 21 },
  { installationId: ACME, repoId: 22 },
  { installationId: ALICE, repoId: 31 },
];

async function served(maximum = 4) {
  const world = await severalAccounts();
  const { h } = world;
  const added = await serve(h, THREE);
  if (added.status !== 200) throw new Error(`serve failed: ${added.status} ${await added.text()}`);
  const hosts = fleet(h, maximum);
  await hosts.pair(["mac", "linux-arm64"], maximum);
  await hosts.pass(3 * MIN);
  return { ...world, hosts };
}

describe("two organizations and a person's repository, from two hosts", () => {
  test("three served repositories make three targets: the primary repository, one runner group for the organization, the person's repository", async () => {
    const { h } = await severalAccounts();
    const res = await serve(h, THREE);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { added: Array<{ fullName: string; kind: string }> };
    expect(body.added.map((entry) => [entry.fullName, entry.kind])).toEqual([
      ["acme/api", "organization"],
      ["acme/web", "organization"],
      ["alice/dotfiles", "repository"],
    ]);
    expect(listTargets(h.db).map((target) => [target.account, target.kind, target.min, target.max])).toEqual([
      ["octo", "repository", 1, null],
      ["acme", "organization", 1, null],
      ["alice", "repository", 1, null],
    ]);
    // The group: created by Running Man, for the selected repositories only, closed to public ones.
    const group = h.github.groups.get(targetOf(h, "acme").runnerGroupId!)!;
    expect(group).toMatchObject({ org: "acme", visibility: "selected", allowsPublicRepositories: false, restrictedToWorkflows: false, repositoryIds: [21, 22] });
    expect(group.name).toMatch(/^running-man-[0-9a-f]{8}$/);
    // Nothing was written for the organization of the primary repository, or for the person.
    expect([...h.github.groups.values()].map((entry) => entry.org)).toEqual(["acme"]);
  });

  test("every host holds a runner for every target, each registered where it belongs; a job reaches only a runner whose target reaches its repository", async () => {
    const { h, hosts } = await served();
    const [a, b] = hosts.hosts();
    for (const host of [a!, b!]) {
      const here = standing(h, host.hostId);
      expect(Object.keys(here).sort()).toEqual(["acme", "alice", "octo"]);
      expect(Object.values(here).reduce((sum, n) => sum + n, 0)).toBe(4);
    }
    // Where GitHub has them: the organization's in its group, the others in their repositories.
    const where = [...h.github.runners.values()].map((runner) => runner.org ?? runner.repoFullName).sort();
    expect(new Set(where)).toEqual(new Set(["acme", "alice/dotfiles", "octo/private-repo"]));
    expect(h.github.orgJitCalls.every((call) => call.org === "acme" && call.groupId === targetOf(h, "acme").runnerGroupId)).toBe(true);
    // The same labels whatever the target.
    const labels = new Set([...h.github.runners.values()].map((runner) => runner.labels.filter((label) => !label.startsWith("rm-")).join(",")));
    expect(labels.size).toBe(1);

    // A job of each served repository is taken by a runner of its own target, and of no other.
    const jobs = {
      "octo/private-repo": h.github.queueJob(JOB_LABELS, { repoFullName: "octo/private-repo" }),
      "acme/web": h.github.queueJob(JOB_LABELS, { repoFullName: "acme/web" }),
      "alice/dotfiles": h.github.queueJob(JOB_LABELS, { repoFullName: "alice/dotfiles" }),
      // Not served: private but not in the group, and public.
      "acme/tools": h.github.queueJob(JOB_LABELS, { repoFullName: "acme/tools" }),
      "acme/site": h.github.queueJob(JOB_LABELS, { repoFullName: "acme/site" }),
    };
    const assigned = await hosts.runJobs();
    expect(assigned.map((entry) => entry.repoFullName).sort()).toEqual(["acme/web", "alice/dotfiles", "octo/private-repo"]);
    for (const entry of assigned) {
      const runner = h.db.query<{ account: string }, [string]>("SELECT t.account_login AS account FROM runners r JOIN targets t ON t.id = r.target_id WHERE r.name = ?").get(entry.runnerName)!;
      expect(runner.account).toBe(entry.repoFullName.split("/")[0]!);
    }
    expect(h.github.workflowJobs.get(jobs["acme/tools"])!.status).toBe("queued");
    expect(h.github.workflowJobs.get(jobs["acme/site"])!.status).toBe("queued");

    // The organization's runner learns its repository from its job.
    await hosts.pass(2 * MIN);
    const orgRunner = assigned.find((entry) => entry.repoFullName === "acme/web")!;
    expect(h.db.query("SELECT repo_id, job_repo_full_name FROM runners WHERE name = ?").get(orgRunner.runnerName)).toEqual({ repo_id: 0, job_repo_full_name: "acme/web" });
    for (const id of [jobs["octo/private-repo"], jobs["acme/web"], jobs["alice/dotfiles"]]) await hosts.finish(id);
    await hosts.pass(2 * MIN);
    // Each was replaced; no host ever held more than it may.
    expect(hosts.samples.every((sample) => sample.unended <= sample.maximum)).toBe(true);
    for (const host of [a!, b!]) expect(Object.values(standing(h, host.hostId)).reduce((sum, n) => sum + n, 0)).toBe(4);
  });

  test("a burst of jobs on one target pulls idle capacity from another, never a busy runner and never below a minimum, and the capacity returns when the burst is over", async () => {
    const { h, hosts } = await served();
    const before = standing(h);
    // Two hosts of four: a runner for each target on each, and the spare where it first went.
    expect(before).toEqual({ acme: 2, alice: 2, octo: 4 });
    // The three counts of each host are taken over every place its runners are registered in: they agree.
    for (const host of (await state(h)).hosts) {
      expect(host.counts.github).toMatchObject({ owned: 4, unrecognised: 0 });
      expect(host.counts.agree).not.toBe(false);
    }
    for (let n = 0; n < 6; n++) h.github.queueJob(JOB_LABELS, { repoFullName: "acme/api" });
    await hosts.pass(4 * MIN);
    // The spare slots went to the organization; the others kept their minimum on every host.
    expect(standing(h)).toEqual({ acme: 4, alice: 2, octo: 2 });
    const moved = h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM runners WHERE retire_reason = 'moved_to_another_target'").get()!.n;
    expect(moved).toBe(2);
    // The jobs run: four at once, on the organization's runners.
    const first = await hosts.runJobs();
    expect(first).toHaveLength(4);
    await hosts.pass(MIN);
    // No busy runner was ever asked to go.
    expect(h.db.query("SELECT COUNT(*) AS n FROM runners WHERE job_id IS NOT NULL AND retire_requested_at IS NOT NULL").get()).toEqual({ n: 0 });
    for (const entry of first) await hosts.finish(entry.jobId);
    await hosts.pass(2 * MIN);
    const second = await hosts.runJobs();
    expect(second).toHaveLength(2);
    for (const entry of second) await hosts.finish(entry.jobId);
    await hosts.pass(6 * MIN);
    // Over: every target has its minimum again and the pool is full.
    const after = standing(h);
    expect(after.acme).toBeGreaterThanOrEqual(2);
    expect(after.alice).toBeGreaterThanOrEqual(2);
    expect(after.octo).toBeGreaterThanOrEqual(2);
    expect(Object.values(after).reduce((sum, n) => sum + n, 0)).toBe(8);
    expect(hosts.samples.every((sample) => sample.unended <= sample.maximum)).toBe(true);
    // And it settles: nothing moves while nothing waits.
    const movesBefore = h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM runners WHERE retire_reason = 'moved_to_another_target'").get()!.n;
    await hosts.pass(10 * MIN);
    expect(h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM runners WHERE retire_reason = 'moved_to_another_target'").get()!.n).toBe(movesBefore);
  });

  test("jobs are attributed and counted per repository, per account and in total, each repository within its own installation's request budget", async () => {
    const { h, hosts } = await served();
    const queued = ["octo/private-repo", "acme/api", "acme/web", "acme/web", "alice/dotfiles"].map((repoFullName) => h.github.queueJob(JOB_LABELS, { repoFullName }));
    await hosts.pass(3 * MIN);
    const assigned = await hosts.runJobs();
    expect(assigned).toHaveLength(5);
    await hosts.pass(4 * MIN);
    for (const id of queued) await hosts.finish(id);
    await hosts.pass(12 * MIN);
    const spend = (await h.json(h.operator("GET", "/api/cloud/spend"))) as SpendView;
    const all = spend.ownRunners.all!;
    expect(all.repositories.map((entry) => [entry.repository, entry.account, entry.primary, entry.jobs])).toEqual([
      ["octo/private-repo", "octo", true, 1],
      ["acme/api", "acme", false, 1],
      ["acme/web", "acme", false, 2],
      ["alice/dotfiles", "alice", false, 1],
    ]);
    expect(all.accounts.map((entry) => [entry.account, entry.jobs])).toEqual([["octo", 1], ["acme", 3], ["alice", 1]]);
    expect(all.total.jobs).toBe(5);
    expect(all.total.minutes).toBe(all.repositories.reduce((sum, entry) => sum + entry.minutes, 0));
    expect(all.total.minutes).toBeGreaterThan(0);
    // The headline counts every repository (014 increment B): it is the total, not one repository's part.
    expect(spend.ownRunners.jobs).toBe(5);
    expect(spend.ownRunners.minutes).toBe(all.total.minutes);
    expect(spend.ownRunners.byHost.reduce((sum, line) => sum + line.jobs, 0)).toBe(5);
    expect(spend.repository).toBeNull();
    // A job counts as run on own runners only by the runner's identity within its target, never by its labels.
    const byRunner = h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM job_observations WHERE own_runner IS NOT NULL").get()!.n;
    expect(byRunner).toBe(5);
    // Requests of observation: each installation's are its own, and none is over its hour.
    const perInstallation = Map.groupBy(h.github.log.filter((entry) => entry.method === "listRuns" || entry.method === "listRunJobs"), (entry) => entry.installationId ?? 7);
    expect([...perInstallation.keys()].sort((a, b) => a - b)).toEqual([7, ACME, ALICE]);
    for (const requests of perInstallation.values()) expect(requests.length).toBeLessThanOrEqual(600);
    // Two repositories of one installation take turns: each is looked at half as often as a repository alone in its installation.
    const acme = perInstallation.get(ACME)!.filter((entry) => entry.method === "listRuns").length;
    const alice = perInstallation.get(ALICE)!.filter((entry) => entry.method === "listRuns").length;
    expect(acme).toBeLessThanOrEqual(alice * 1.5);
  });
});
