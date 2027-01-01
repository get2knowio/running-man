/**
 * One simulated hour of an installation at rest, and what it asked of GitHub (011, T018 and slice B1). Written
 * against what the release before 011 already had, so that the same file runs unchanged in a checkout of that
 * release: its numbers there are the ones `tests/integration/scale-set-off.test.ts` holds this code to.
 * SIMULATED: it shows what the logic asks, and nothing about GitHub.
 */
import { createHash } from "node:crypto";
import { createHarness, selectRepo, TEST_PRIVATE_KEY, type Harness } from "./support";
import { fleet, serve } from "./targets-support";

const MIN = 60_000;
const ORG = 20;
const PERMISSIONS = { administration: "write", actions: "read", metadata: "read", actions_variables: "write", organization_self_hosted_runners: "write" };

/** `repositories` served: the first through the first App, the others in one organization through a second. */
export async function installation(repositories: number, env: Record<string, string> = {}) {
  const h: Harness = createHarness({ env });
  await selectRepo(h);
  const app = h.credentials.addApp("43", "running-man-acme", TEST_PRIVATE_KEY, { public: false, owner: "acme" });
  h.github.appsByRef.set(app, { slug: "running-man-acme", owner: "acme", ownerType: "Organization", permissions: { ...PERMISSIONS } });
  h.github.addInstallation(
    { id: ORG, account: "acme", appRef: app, permissions: { ...PERMISSIONS } },
    Array.from({ length: 9 }, (_, index) => ({ id: 21 + index, fullName: `acme/repo-${index + 1}`, private: true }))
  );
  const accepted = await h.operator("POST", `/api/github/installations/${ORG}/accept`, {});
  if (accepted.status !== 200) throw new Error(`accept failed: ${accepted.status}`);
  if (repositories > 1) {
    const served = await serve(h, Array.from({ length: repositories - 1 }, (_, index) => ({ installationId: ORG, repoId: 21 + index })));
    if (served.status !== 200) throw new Error(`serve failed: ${served.status} ${await served.text()}`);
  }
  const hosts = fleet(h, 4);
  await hosts.pair(["linux-arm64"], 4);
  await hosts.pass(5 * MIN);
  return { h, hosts };
}

const ID = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{16,}/g;

/** Ids are random and times of day are the machine's: both are taken out, in order of first appearance. */
export function normalised(text: string): string {
  const seen = new Map<string, string>();
  return text
    .replace(/"time":"[^"]+"/g, '"time":"T"')
    .replace(/"instance_id":"[0-9a-f]+"/g, '"instance_id":"I"')
    .replace(ID, (id) => {
      if (!seen.has(id)) seen.set(id, `#${seen.size + 1}`);
      return seen.get(id)!;
    });
}

export interface Hour {
  /** REST requests in the hour, by method. */
  rest: Record<string, number>;
  total: number;
  /** A digest of every REST request of the hour in order (method, time, installation), and of the tables the release before 011 had. */
  trace: string;
}

/** The tables of the release before 011, row by row, with ids and times of day taken out. */
export function stored(h: Harness): string {
  const tables = h.db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'scale_set%' AND name <> 'schema_migrations' ORDER BY name").all();
  return tables
    .map(({ name }) => {
      const rows = h.db.query<Record<string, unknown>, []>(`SELECT * FROM "${name}"${rowid(h, name) ? " ORDER BY rowid" : ""}`).all();
      // What 011 added to tables that existed carries its default while the switch is off: not compared here.
      for (const row of rows) for (const column of ADDED[name] ?? []) delete row[column];
      // Some tables are kept in the order of a random id: put in an order that does not depend on it.
      const masked = (row: unknown) => JSON.stringify(row).replace(ID, "#");
      return `${name}: ${rows.map((row) => [masked(row), JSON.stringify(row)] as const).sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)).map(([, text]) => text).join(",")}`;
    })
    .join("\n");
}
const rowid = (h: Harness, table: string) => !/WITHOUT ROWID/i.test(h.db.query<{ sql: string }, [string]>("SELECT sql FROM sqlite_master WHERE name = ?").get(table)?.sql ?? "");
const ADDED: Record<string, string[]> = {
  targets: ["mode", "mode_changed_at", "mode_changed_by"],
  github_installations: ["max_runners", "paused_at", "paused_by"],
  runners: ["scale_set_id", "job_workflow", "job_name"],
};

export interface HourOptions {
  /** Before the hour is counted, with everything paired and settled. */
  prepare?: (h: Harness, hosts: ReturnType<typeof fleet>) => Promise<void>;
  /** After each simulated ten seconds. */
  each?: (h: Harness, hosts: ReturnType<typeof fleet>, second: number) => Promise<void>;
}

/** One hour: hosts poll, the server reconciles, and a job is queued in the first repository every twenty minutes and run. */
export async function hour(repositories: number, env: Record<string, string> = {}, options: HourOptions = {}): Promise<Hour & { h: Harness }> {
  const { h, hosts } = await installation(repositories, env);
  await options.prepare?.(h, hosts);
  const from = h.github.log.length;
  for (let minute = 0; minute < 60; minute++) {
    if (minute % 20 === 5) h.github.queueJob(["self-hosted", "linux", "ARM64"], { repoFullName: "octo/private-repo" });
    if (minute % 20 === 7) await hosts.runJobs();
    if (minute % 20 === 10) for (const job of [...h.github.workflowJobs.values()]) if (job.status === "in_progress") await hosts.finish(job.id);
    for (let second = 0; second < 60; second += 10) {
      await hosts.pass(10_000);
      await options.each?.(h, hosts, minute * 60 + second);
    }
  }
  const log = h.github.log.slice(from);
  const rest: Record<string, number> = {};
  for (const entry of log) rest[entry.method] = (rest[entry.method] ?? 0) + 1;
  const start = log[0]?.at ?? 0;
  const requests = log.map((entry) => `${entry.method}@${entry.at - start}/${entry.installationId ?? ""}`).join("\n");
  const trace = createHash("sha256").update(requests).update("\n--\n").update(normalised(stored(h))).digest("hex");
  return { h, rest: Object.fromEntries(Object.entries(rest).sort()), total: log.length, trace };
}
