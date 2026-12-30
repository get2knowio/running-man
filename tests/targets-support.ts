/**
 * Several Apps, an organization, a second organization and a person's account, served from stand-in
 * hosts against the fake GitHub (010). SIMULATED: it shows what the logic does, and nothing about GitHub.
 */
import type { Snapshot } from "../shared/snapshot";
import { listTargets, type Target } from "../src/db/targets";
import { bringUp, claim, createHarness, enable, pairHosts, pollMac, report, selectRepo, TEST_PRIVATE_KEY, type Harness, type HarnessOptions, type PairedStandIn } from "./support";

export const ORG_PERMISSIONS = { administration: "write", actions: "read", metadata: "read", actions_variables: "write", organization_self_hosted_runners: "write" };
export const ACME = 20;
export const ALICE = 30;
/** What any job of ours asks for: every host here is Linux on arm64. */
export const JOB_LABELS = ["self-hosted", "linux", "ARM64"];

export type Up = { id: string; name: string; launchId: string; imageRef: string };

/**
 * The primary repository `octo/private-repo` through the first App; a second App installed on the organization
 * `acme` (three private repositories and a public one); a third App on the person `alice` (one private repository).
 */
export async function severalAccounts(options: HarnessOptions = {}) {
  const h: Harness = createHarness(options);
  await selectRepo(h);
  const acmeApp = h.credentials.addApp("43", "running-man-acme", TEST_PRIVATE_KEY, { public: false, owner: "acme" });
  const aliceApp = h.credentials.addApp("44", "running-man-alice", TEST_PRIVATE_KEY, { public: false, owner: "" });
  h.github.appsByRef.set(acmeApp, { slug: "running-man-acme", owner: "acme", ownerType: "Organization", permissions: { ...ORG_PERMISSIONS } });
  h.github.appsByRef.set(aliceApp, { slug: "running-man-alice", owner: "alice", ownerType: "User", permissions: { administration: "write", actions: "read", metadata: "read" } });
  h.github.addInstallation({ id: ACME, account: "acme", appRef: acmeApp, permissions: { ...ORG_PERMISSIONS } }, [
    { id: 21, fullName: "acme/api", private: true },
    { id: 22, fullName: "acme/web", private: true },
    { id: 23, fullName: "acme/site", private: false },
    { id: 24, fullName: "acme/tools", private: true },
  ]);
  h.github.addInstallation({ id: ALICE, account: "alice", accountType: "User", appRef: aliceApp, repositorySelection: "all" }, [{ id: 31, fullName: "alice/dotfiles", private: true }]);
  for (const id of [ACME, ALICE]) {
    const accepted = await h.operator("POST", `/api/github/installations/${id}/accept`, {});
    if (accepted.status !== 200) throw new Error(`accept failed: ${accepted.status} ${await accepted.text()}`);
  }
  return { h, acmeApp, aliceApp };
}

export const serve = (h: Harness, add: Array<{ installationId: number; repoId: number }>, remove: number[] = []) => h.operator("PUT", "/api/served-repositories", { add, remove });

export const targetOf = (h: Harness, account: string): Target => {
  const found = listTargets(h.db).find((target) => target.account === account);
  if (!found) throw new Error(`no target for ${account}`);
  return found;
};

export const state = async (h: Harness): Promise<Snapshot> => h.json(h.operator("GET", "/api/state"));

/** Hosts that do what they are told, and remember what each is running. */
export function fleet(first: Harness, maximum: number) {
  let h = first;
  const running = new Map<string, Up[]>();
  let hosts: PairedStandIn[] = [];
  /** Every capacity sample taken: runners that have not ended on each host against what the host may hold. */
  const samples: Array<{ host: string; unended: number; maximum: number }> = [];
  const unended = (hostId: string) => (h.db.query("SELECT COUNT(*) AS n FROM runners WHERE host_id = ? AND ended_at IS NULL").get(hostId) as { n: number }).n;
  const sample = () => {
    for (const host of hosts) samples.push({ host: host.name, unended: unended(host.hostId), maximum });
  };
  const work = async (host: PairedStandIn) => {
    const mine = running.get(host.hostId)!;
    for (let step = 0; step < 40; step++) {
      const command = await pollMac(h, host.token, maximum, mine.map((runner) => runner.id));
      if (command.command === "start") {
        const claimed = await claim(h, host.token, command.runner);
        if (claimed.status === 200) {
          await report(h, host.token, command.runner.id, { type: "container_started", containerId: `c-${command.runner.id}` });
          h.github.goOnline(command.runner.name);
          mine.push(command.runner);
        }
      } else if (command.command === "retire" || command.command === "stop" || command.command === "cleanup") {
        const index = mine.findIndex((runner) => runner.id === command.runnerId);
        if (index >= 0) mine.splice(index, 1);
        await report(h, host.token, command.runnerId, { type: "container_exited", exitCode: 0 });
        await report(h, host.token, command.runnerId, { type: "cleanup", containerRemoved: true });
      } else break;
      await h.reconciler.tick();
    }
  };
  return {
    running,
    samples,
    hosts: () => hosts,
    /** The server was stopped and started: the same hosts go on, against the process that runs now. */
    onto(next: Harness) {
      h = next;
    },
    async pair(kinds: Parameters<typeof pairHosts>[1], target: number) {
      hosts = await pairHosts(h, kinds);
      for (const host of hosts) {
        await enable(h, host.token, target, maximum, host.hostId);
        running.set(host.hostId, await bringUp(h, host.token, maximum));
      }
      return hosts;
    },
    work,
    /** Time passes; every host not named keeps working. */
    async pass(ms: number, silent: string[] = []) {
      for (let elapsed = 0; elapsed < ms; elapsed += 10_000) {
        h.clock.advance(10_000);
        for (const host of hosts) if (!silent.includes(host.hostId)) await work(host);
        await h.reconciler.tick();
        sample();
      }
    },
    /** GitHub hands waiting jobs to runners that can reach them; each runs and ends, and its host says so. */
    async runJobs() {
      const assigned = h.github.matchJobs();
      await h.reconciler.tick();
      return assigned;
    },
    async finish(jobId: number) {
      const job = h.github.workflowJobs.get(jobId)!;
      const name = job.runnerName!;
      h.github.finishJob(jobId);
      for (const host of hosts) {
        const mine = running.get(host.hostId)!;
        const index = mine.findIndex((runner) => runner.name === name);
        if (index < 0) continue;
        const [runner] = mine.splice(index, 1);
        await report(h, host.token, runner!.id, { type: "container_exited", exitCode: 0 });
        await report(h, host.token, runner!.id, { type: "cleanup", containerRemoved: true });
      }
      await h.reconciler.tick();
    },
  };
}

/** Standing (not ended, not busy, not leaving) runners per target account on one host; all hosts when none is named. */
export function standing(h: Harness, hostId?: string): Record<string, number> {
  const rows = h.db
    .query<{ account: string; n: number }, [string | null]>(
      `SELECT t.account_login AS account, COUNT(*) AS n FROM runners r JOIN targets t ON t.id = r.target_id
       WHERE r.ended_at IS NULL AND r.state <> 'busy' AND r.retire_requested_at IS NULL AND (?1 IS NULL OR r.host_id = ?1) GROUP BY t.account_login ORDER BY t.account_login`
    )
    .all(hostId ?? null);
  return Object.fromEntries(rows.map((row) => [row.account, row.n]));
}
