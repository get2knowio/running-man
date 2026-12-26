import { describe, expect, test } from "bun:test";
import { addDestination, choose, cloudHarness, cloudReady, OWN_LABELS, PROVIDER, run, takeElsewhere, takeWithOwnRunner, VARIABLE } from "../../tests/cloud-support";
import { bringUp, enable, type Harness } from "../../tests/support";
import { VERSION } from "../../shared/version";
import { usageCredentialSealed } from "../db/cloud";

const MIN = 60_000;
const evidence = async (h: Harness, query = ""): Promise<any> => h.json(h.operator("GET", `/api/cloud/evidence${query}`));

/** A day in the life: a destination with a credential, switched on by alice, a job there, a job on our own runner, an outside change. */
async function story() {
  const secret = "usage-credential-evidence-0123456789";
  const context = await cloudReady({ usageFetch: async () => Response.json({ format: "running-man-usage/1", period: "2023-11", as_of: "2023-11-14T22:00:00Z", currency: "USD", minutes: 12, value: 0.5 }) });
  const { h, token } = context;
  const id = await addDestination(h, { ...PROVIDER, name: "Acme Fast Runners", labels: ["acme-arm64-4cpu"], usageSource: "http_json", usageUrl: "https://usage.acme.example.com/running-man", budgetMicros: 1_000_000 });
  expect((await h.operator("PUT", `/api/cloud/destinations/${id}/credential`, { credential: secret })).status).toBe(200);
  await enable(h, token);
  const [runner] = await bringUp(h, token);
  const own = h.github.queueJob(OWN_LABELS);
  await run(h, MIN);
  takeWithOwnRunner(h, own, runner!.name);
  h.clock.advance(2 * MIN);
  h.github.complete(own);
  await choose(h, id, { switchBack: { afterMinutes: 120 } });
  const routed = h.github.queueJob(["acme-arm64-4cpu"]);
  await run(h, MIN);
  takeElsewhere(h, routed);
  h.clock.advance(3 * MIN);
  h.github.complete(routed);
  await run(h, 2 * MIN);
  h.github.changeOutside(VARIABLE, '["set-by-someone","ghp_0123456789abcdefghijklmnopqrstuvwxyzAB"]');
  await run(h, MIN);
  return { h, id, secret, runner: runner! };
}

describe("the evidence export", () => {
  test("gives the state, every change with its cause and time, the figures with their basis, and the jobs with what routed them", async () => {
    const { h } = await story();
    const out = await evidence(h);
    expect(out).toMatchObject({ version: VERSION, period: "2023-11", namesIncluded: false, generatedAt: h.clock.now() });
    expect(out.variable).toMatchObject({ name: VARIABLE, state: { kind: "unrecognised", stale: false, changedOutside: true } });
    expect(out.variable.states.map((entry: any) => [entry.from, entry.to, entry.cause])).toEqual([
      ["own", expect.stringMatching(/^dst:/), "operator"],
      [expect.stringMatching(/^dst:/), "unrecognised", "outside"],
    ]);
    expect(out.access.level).toBe("write");
    const types = out.changes.map((change: any) => change.type);
    expect(types).toEqual(expect.arrayContaining(["destination_created", "credential_saved", "switch_requested", "switch_confirmed", "external_change"]));
    expect(out.changes.every((change: any) => typeof change.at === "number" && (change.by === null || change.by === "operator"))).toBe(true);
    expect(out.destinations).toEqual([
      { id: expect.any(String), name: "destination-1", kind: "provider", labelCount: 1, declaredArch: "arm64", rateSet: true, budgetSet: true, allowanceSet: false, usageSource: "http_json", credentialSet: true, removed: false },
    ]);
    expect(out.spend.destinations[0]).toMatchObject({ name: "destination-1", basis: "reported", source: "http_json", minutes: 12, valueMicros: 500_000, estimate: { jobs: 1, minutes: 3 } });
    expect(out.spend.total).toMatchObject({ valueMicros: 500_000, includesEstimate: false });
    expect(out.ownRunners).toMatchObject({ jobs: 1, minutes: 2, basis: "estimate" });
    expect(out.jobs.map((job: any) => [job.askedFor, job.routed, job.ownRunner, job.minutes, job.status])).toEqual([
      ["own", true, true, 2, "completed"],
      ["destination-1", true, false, 3, "completed"],
    ]);
    expect(out.jobs[0].link).toMatch(/^<owner>\/<repo>\/actions\/runs\/\d+$/);
  });

  test("by default names nobody and nothing: no operator, repository, account, destination name, label, address or credential", async () => {
    const { h, id, secret, runner } = await story();
    const text = JSON.stringify(await evidence(h));
    for (const word of ["alice", "octo", "private-repo", "Acme", "acme", "usage.acme.example.com", secret, "ghp_0123456789", "set-by-someone", "running-man-mac", runner.name]) {
      expect(text).not.toContain(word);
    }
    // The sealed forms are not in it either.
    const sealed = usageCredentialSealed(h.db, id)!;
    expect(sealed.length).toBeGreaterThan(20);
    expect(text).not.toContain(sealed);
  });

  test("with names included: labels, destination names and links, and still no operator identity, address or credential", async () => {
    const { h, secret } = await story();
    const out = await evidence(h, "?includeNames=1");
    const text = JSON.stringify(out);
    expect(out.namesIncluded).toBe(true);
    expect(out.destinations[0]).toMatchObject({ name: "Acme Fast Runners", labels: ["acme-arm64-4cpu"] });
    expect(out.jobs[1]).toMatchObject({ askedFor: "Acme Fast Runners", labels: ["acme-arm64-4cpu"] });
    expect(out.jobs[0].link).toContain("https://github.com/octo/private-repo/actions/runs/");
    for (const word of ["alice", "usage.acme.example.com", secret, "ghp_0123456789"]) expect(text).not.toContain(word);
  });

  test("since limits the changes and the jobs, and a bad value is refused", async () => {
    const { h } = await story();
    const all = await evidence(h);
    const later = await evidence(h, `?since=${h.clock.now() - 90_000}`);
    expect(later.changes.length).toBeLessThan(all.changes.length);
    expect(later.changes.map((change: any) => change.type)).toEqual(["external_change"]);
    expect(later.jobs).toEqual([]);
    expect((await h.operator("GET", "/api/cloud/evidence?since=yesterday")).status).toBe(400);
  });

  test("with nothing set up it is still a document, and says so", async () => {
    const h = await cloudHarness();
    const out = await evidence(h);
    expect(out).toMatchObject({ variable: { state: { kind: "own" } }, destinations: [], jobs: [], changes: [{ type: "access_changed" }], spend: { destinations: [], total: { valueMicros: null } } });
  });
});
