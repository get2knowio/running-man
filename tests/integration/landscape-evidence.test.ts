/**
 * Records for sharing, with a runner of an organization's group (specs/014-whole-landscape, research E2): such a
 * runner has no repository of its own, and a run's link is built from the repository its job was found in.
 */
import { describe, expect, test } from "bun:test";
import { buildEvidence, buildQualificationEvidence } from "../../src/core/evidence";
import { FIRST, auditRun } from "../landscape-support";

describe("records for sharing", () => {
  const RUN_LINK = /^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+$/;

  test("a run's link is built from the repository its job was found in: a runner of an organization's group has no repository of its own", async () => {
    const { h } = await auditRun();
    const group = h.db
      .query<{ id: string; name: string; repo_full_name: string; job_repo_full_name: string; job_run_id: number }, []>(
        "SELECT id, name, repo_full_name, job_repo_full_name, job_run_id FROM runners WHERE repo_id = 0 AND job_run_id IS NOT NULL"
      )
      .get()!;
    expect(group).toMatchObject({ repo_full_name: "", job_repo_full_name: "acme/api" });

    const named = buildQualificationEvidence(h.core, 0, true);
    const links = (record: Record<string, any>) => record.hosts.flatMap((host: any) => host.runners.flatMap((runner: any) => (runner.job ? [{ name: runner.name, url: runner.job.url }] : [])));
    expect(links(named).length).toBe(2);
    for (const link of links(named)) expect(link.url).toMatch(RUN_LINK);
    expect(links(named).find((link: { name: string }) => link.name === group.name)!.url).toBe(`https://github.com/acme/api/actions/runs/${group.job_run_id}`);

    // Redacted: the same link with the name withheld, and no served name anywhere in the record.
    const redacted = buildQualificationEvidence(h.core, 0, false);
    for (const link of links(redacted)) expect(link.url).toMatch(/^https:\/\/github\.com\/<owner>\/<repo>\/actions\/runs\/\d+$/);
    const text = JSON.stringify(redacted);
    for (const name of [FIRST, "acme/api", "acme/web"]) expect(text).not.toContain(name);
    expect(text).not.toContain("github.com//");

    // The single runner's record: its repository is the one its job was found in, or withheld with every served name.
    expect(buildEvidence(h.core, group.id, true).runner.repository).toBe("acme/api");
    const one = JSON.stringify(buildEvidence(h.core, group.id, false));
    expect(one).not.toContain("acme/api");
    expect(JSON.parse(one).runner.repository).toBe("<owner>/<repo>");
  });

  test("a run whose repository is not known has no link, rather than one with no repository in it", async () => {
    const { h } = await auditRun();
    const group = h.db.query<{ id: string; name: string }, []>("SELECT id, name FROM runners WHERE repo_id = 0 AND job_run_id IS NOT NULL").get()!;
    // As a record of a release before the job's repository was written down.
    h.db.run("UPDATE runners SET job_repo_id = NULL, job_repo_full_name = NULL WHERE id = ?", [group.id]);
    const record = buildQualificationEvidence(h.core, 0, true);
    const runner = record.hosts.flatMap((host: any) => host.runners).find((entry: any) => entry.name === group.name);
    expect(runner.job).toMatchObject({ url: null });
    expect(JSON.stringify(record)).not.toContain("github.com//");
  });
});
