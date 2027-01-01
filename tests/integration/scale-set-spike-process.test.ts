/**
 * The spike script as the owner runs it: a process of its own, the server's data directory, the
 * App's key sealed in it, a real `fetch`, a long poll really held open on a socket, a real named
 * pipe, and real signals. GitHub is a stand-in on 127.0.0.1 (011, T014).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync } from "fs";
import { join } from "path";
import { holdsSecret } from "../../shared/scrub";
import { scan } from "../../scripts/scan-evidence";
import { CHECKS } from "../../scripts/scale-set-spike";
import { APP_SECRET, INSIDE, ORG, OUTSIDE, QUICK, ROOT, standIn } from "../spike-process-support";
import { TEST_PRIVATE_KEY } from "../support";

const NOTHING = { scaleSets: 0, sessions: 0, runners: 0, groups: 0 };
let world: ReturnType<typeof standIn>;
afterEach(() => world?.stop());

/** Nothing that must stay on the server or in the pipe is in what was printed or written. */
function expectNoSecret(text: string) {
  for (const secret of world.fake.secrets) expect(text).not.toContain(secret);
  expect(text).not.toContain(APP_SECRET);
  expect(text).not.toContain(TEST_PRIVATE_KEY.slice(40, 100));
  expect(text).not.toContain("fake-installation-");
}

describe("the spike script as a process", () => {
  test.each(["assigned-directly", "available-first"] as const)("a whole run, jobs %s: GO, a report that passes the scan, nothing left, nothing secret printed", async (flow) => {
    world = standIn();
    world.fake.flow = flow;
    const acts: string[] = [];
    const { child, out } = await world.run([...world.base, ...QUICK], (key) => void (key === "step" || acts.push(key)));
    expect(await child.exited).toBe(0);

    // The job and its runner first; what only tunes the next increment afterwards.
    expect(acts).toEqual(["start-outside", "cancel-outside-start-inside", "run-runner", "start-second", "second", "cancel-second", "start-no-listener", "no-listener", "cancel-waiting", "start-deleted", "deleted", "cancel-deleted"]);
    // An acquire call only where a job was announced: the first job at once, the second late.
    expect(world.fake.requests.filter((request) => request.path.endsWith("/acquirejobs")).length).toBe(flow === "available-first" ? 2 : 0);
    expect(world.remains()).toEqual(NOTHING);
    expect(world.fake.violations).toEqual([]);
    expect(readdirSync(world.privateDir)).toEqual([]);

    const report = readFileSync(world.reportPath, "utf8");
    const first = report.split("\n")[0]!;
    expect(first).toStartWith("VERDICT (AGAINST A LOCAL STAND-IN — NOT AN OBSERVATION OF GITHUB): GO — the four deciding checks passed (L-01, L-05, L-13, L-18).");
    for (const check of CHECKS) expect(report).toMatch(new RegExp(`### ${check.id}${check.decides ? " \\*\\*\\[GO/NO-GO\\]\\*\\*" : ""} — (PASS|NOT DETERMINED|NOT APPLICABLE|NOT RUN)`));
    expect(report).toContain(flow === "available-first" ? "### L-07 — PASS" : "### L-07 — NOT APPLICABLE");
    expect(report).toContain(`- How the first job reached the scale set: it was ${flow === "available-first" ? "ANNOUNCED FIRST (JobAvailable, to be taken with an acquire call); it was taken at once with an acquire call" : "ASSIGNED DIRECTLY (JobAssigned with no JobAvailable before it); no acquire call was made for it"}.`);
    const listed = report.slice(report.indexOf("## Messages"), report.indexOf("## Steps")).split("\n").filter((line) => line.startsWith("- +"));
    expect(listed.filter((line) => !line.includes("acquire call")).length).toBe(world.fake.requests.filter((request) => request.method === "GET" && request.path.startsWith("/q/") && request.status === 200).length);
    expect(listed[0]).toMatch(flow === "available-first" ? /step 9, capacity 1 reported \| message id of 1 digit\(s\) \| JobAvailable, job #1, request id of 16 digit\(s\), ABOVE 2\^53 \|/ : /step 9, capacity 1 reported \| message id of 1 digit\(s\) \| JobAssigned, job #1, request id of 1 digit\(s\), the value 0, below 2\^53 \|/);
    expect(scan([world.reportPath])).toEqual({ files: 1, findings: [] });
    expectNoSecret(report);
    for (const line of report.split("\n")) expect(holdsSecret(line)).toBe(false);
    for (const name of [ORG, INSIDE, OUTSIDE, "127.0.0.1", "rm-spike-", "http"]) expect(report).not.toContain(name);

    // The terminal names the organization and what is made (the operator must see it); never a credential.
    expect(out()).toContain(`Organization: ${ORG}`);
    expect(out()).toContain(first);
    expect(out()).toContain("Everything the run created was removed.");
    // Each message is printed as it comes, and the run's last lines repeat how the jobs came and how many messages there were.
    for (const line of listed) expect(out()).toContain(line.slice(2));
    expect(out()).toContain("The deciding checks are settled: L-01 pass, L-05 pass, L-13 pass, L-18 pass. That is a GO so far.");
    expect(out().slice(out().lastIndexOf(first))).toContain("- How the first job reached the scale set:");
    expect(out().slice(out().lastIndexOf(first))).toContain("- Messages: ");
    expectNoSecret(out());

    // What reached the stand-in: the App's key signed a request for an installation token, the registration
    // token went in the RemoteAuth scheme, and every poll and call on the Actions service carried a Bearer token.
    const requests = world.fake.requests;
    expect(requests.find((request) => request.path === "/app/installations/7/access_tokens")).toMatchObject({ method: "POST", scheme: "Bearer", status: 201 });
    expect(requests.find((request) => request.path === "/actions/runner-registration")).toMatchObject({ scheme: "RemoteAuth", status: 200 });
    expect(requests.filter((request) => request.host === "actions").every((request) => request.scheme === "Bearer")).toBe(true);
    expect(requests.filter((request) => request.method === "GET" && request.path.startsWith("/q/") && request.status === 202).length).toBeGreaterThanOrEqual(5);
  });

  test("--deciding-only: one job, one runner, GO, and the run is over; Enter comes through a pipe", async () => {
    world = standIn();
    const acts: string[] = [];
    const { child, out } = await world.run([...world.base, ...QUICK, "--deciding-only"], (key) => void (key === "step" || acts.push(key)));
    expect(await child.exited).toBe(0);
    expect(acts).toEqual(["start-outside", "cancel-outside-start-inside", "run-runner"]);
    expect(world.remains()).toEqual(NOTHING);
    const report = readFileSync(world.reportPath, "utf8");
    expect(report.split("\n")[0]).toContain("GO — the four deciding checks passed");
    expect(report).toContain("Not made: the run was asked for the deciding checks only (--deciding-only).");
    expect(report).not.toContain("Stopped early");
    expect(scan([world.reportPath])).toEqual({ files: 1, findings: [] });
    expectNoSecret(out());
  });

  test("a stop never hides what arrived: a job is assigned, nobody starts the runner, and the terminal and the report both list the message", async () => {
    world = standIn();
    // The pipe is never read: the wait for the runner runs out after a second.
    const { child, out } = await world.run([...world.base, ...QUICK, "--wait-operator", "0.02"], (key) => (key === "run-runner" ? "stop" : undefined));
    expect(await child.exited).toBe(3);
    const report = readFileSync(world.reportPath, "utf8");
    expect(report.split("\n")[0]).toContain("NOT DETERMINED — L-18 not determined");
    expect(report).toContain("- **Stopped early:** No runner was started; the job was not run.");
    expect(report).toContain("- Messages: 1 job message(s) delivered (JobAssigned × 1); 0 acquire call(s) made;");
    expect(report).toMatch(/## Messages\n\n[^\n]+\n\n- \+\d+ s, step 9, capacity 1 reported \| message id of 1 digit\(s\) \| JobAssigned, job #1, request id of 1 digit\(s\), the value 0, below 2\^53 \| totals: available 0, acquired 0, assigned 1,/);
    expect(world.remains()).toEqual(NOTHING);
    expect(readdirSync(world.privateDir)).toEqual([]);
    expect(scan([world.reportPath])).toEqual({ files: 1, findings: [] });
    void out;
  });

  test("nothing reaches the scale set: the stop says that neither kind of message came, and what the totals were", async () => {
    world = standIn();
    const { child, out } = await world.run([...world.base, ...QUICK, "--wait-operator", "0.02"], () => {}, ["cancel-outside-start-inside"]);
    expect(await child.exited).toBe(3);
    expect(out()).toContain("STOPPING: No job reached the scale set within 0.02 minutes of asking: neither JobAvailable nor JobAssigned arrived, and the totals never showed an assigned job.");
    expect(out()).toContain("Seen until now: 0 job message(s) delivered so far; 0 acquire call(s) made; latest totals: available 0, acquired 0, assigned 0,");
    expect(out().slice(out().lastIndexOf("VERDICT"))).toContain("- **Stopped early:** No job reached the scale set");
    expect(world.remains()).toEqual(NOTHING);
  });

  test("--dry-run: prints the plan and the workflow, opens nothing, contacts nobody", async () => {
    world = standIn();
    const child = Bun.spawn(["bun", join(ROOT, "tests/spike-against-stand-in.ts"), "--org", ORG, "--repo", INSIDE, "--outside-repo", OUTSIDE, "--dry-run"], {
      stdout: "pipe",
      // No APP_SECRET, no data directory: a dry run needs neither.
      env: { PATH: process.env.PATH ?? "", SPIKE_STAND_IN: world.fake.origin },
    });
    const out = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    expect(out).toStartWith("DRY RUN — nothing is created, nobody is contacted");
    expect(out).toContain(`1 runner group in ${ORG}, for selected repositories only`);
    expect(out).toContain("workflow_dispatch");
    expect(world.fake.requests).toEqual([]);
  });

  test("without --yes it asks, naming the organization; anything but yes creates nothing", async () => {
    world = standIn();
    const child = Bun.spawn(["bun", join(ROOT, "tests/spike-against-stand-in.ts"), ...world.base.filter((arg) => arg !== "--yes")], {
      cwd: world.dir,
      stdin: new Response("no\n"),
      stdout: "pipe",
      env: { PATH: process.env.PATH ?? "", APP_SECRET, SPIKE_STAND_IN: world.fake.origin },
    });
    const out = await new Response(child.stdout).text();
    expect(await child.exited).toBe(2);
    expect(out).toContain(`This creates the things listed above in the organization ${ORG} and removes them again.`);
    expect(out).toContain("Nothing was created.");
    expect(world.fake.requests).toEqual([]);
    expect(existsSync(world.reportPath)).toBe(false);
  });

  test("Ctrl-C while it waits for the operator: everything is removed, the report is written and says so", async () => {
    world = standIn();
    const { child, out } = await world.run([...world.base, ...QUICK], (key, _detail, process) => {
      if (key !== "cancel-outside-start-inside") return;
      expect(world.remains()).toEqual({ scaleSets: 1, sessions: 1, runners: 0, groups: 1 });
      process.kill("SIGINT");
      return "stop";
    });
    expect(await child.exited).toBe(3);
    expect(world.remains()).toEqual(NOTHING);
    expect(readdirSync(world.privateDir)).toEqual([]);
    const report = readFileSync(world.reportPath, "utf8");
    expect(report.split("\n")[0]).toContain("NOT DETERMINED — L-18 not determined; the run was interrupted");
    expect(report).toContain("### L-13 **[GO/NO-GO]** — PASS");
    expect(report).toContain("everything the run created was removed");
    expect(scan([world.reportPath])).toEqual({ files: 1, findings: [] });
    void out;
  });

  test("a termination signal while a poll is held open: the poll is given up at once and everything is removed", async () => {
    world = standIn();
    // Longer than the test may take: only giving the poll up lets the script end.
    world.fake.holdMs = 120_000;
    const { child } = await world.run([...world.base, ...QUICK], async (key, detail, process) => {
      if (key !== "step" || detail !== "7") return;
      await until(() => world.fake.sessions.size === 1 && world.fake.requests.some((request) => request.path.endsWith("/sessions") && request.status === 409));
      await until(() => world.fake.polling() === 1);
      process.kill("SIGTERM");
      return "stop";
    });
    expect(await child.exited).toBe(3);
    expect(world.remains()).toEqual(NOTHING);
    expect(readFileSync(world.reportPath, "utf8")).toContain("**Interrupted** before the end");
  });

  test("killed outright: what it made stays, its record names no one, and --cleanup removes all of it", async () => {
    world = standIn();
    const { child } = await world.run([...world.base, ...QUICK], (key, _detail, process) => {
      if (key !== "cancel-outside-start-inside") return;
      process.kill("SIGKILL");
      return "stop";
    });
    expect(await child.exited).not.toBe(0);
    expect(world.remains()).toEqual({ scaleSets: 1, sessions: 1, runners: 0, groups: 1 });
    expect(existsSync(world.reportPath)).toBe(false);
    const record = readFileSync(join(world.privateDir, "created.json"), "utf8");
    expect(Object.keys(JSON.parse(record)).sort()).toEqual(["groupId", "installationId", "names", "runners", "scaleSets", "sessions"]);
    for (const name of [ORG, INSIDE, OUTSIDE]) expect(record).not.toContain(name);
    expectNoSecret(record);

    const again = await world.run(["--cleanup", "--data-dir", world.dataDir, "--private-dir", world.privateDir]);
    expect(await again.child.exited).toBe(0);
    expect(again.out()).toContain("Nothing of the earlier run is left.");
    expect(world.remains()).toEqual(NOTHING);
    expect(readdirSync(world.privateDir)).toEqual([]);
    // And once more: nothing to do, nothing asked of GitHub.
    const asked = world.fake.requests.length;
    const third = await world.run(["--cleanup", "--data-dir", world.dataDir, "--private-dir", world.privateDir]);
    expect(await third.child.exited).toBe(0);
    expect(third.out()).toContain("there is nothing to remove");
    expect(world.fake.requests.length).toBe(asked);
  });

  test("killed outright and its record lost: --cleanup --org finds the throwaway names and removes what carries them, and nothing else", async () => {
    world = standIn();
    // A runner group of somebody else, with a name that only resembles one of the script's.
    const other = await world.github.createRunnerGroup(7, ORG, { name: "rm-spike-notours", repositoryIds: [1] });
    expect(other.ok).toBe(true);
    const { child } = await world.run([...world.base, ...QUICK], (key, _detail, process) => {
      if (key !== "cancel-outside-start-inside") return;
      process.kill("SIGKILL");
      return "stop";
    });
    await child.exited;
    rmSync(world.privateDir, { recursive: true });
    expect(world.remains()).toEqual({ scaleSets: 1, sessions: 1, runners: 0, groups: 2 });

    const again = await world.run(["--cleanup", "--org", ORG, "--data-dir", world.dataDir, "--private-dir", world.privateDir]);
    expect(await again.child.exited).toBe(0);
    expect(again.out()).toContain("1 runner group(s) with a throwaway name of this script were found; nothing of them is left.");
    expect(world.remains()).toEqual({ scaleSets: 0, sessions: 0, runners: 0, groups: 1 });
    expect([...world.github.groups.values()].some((group) => group.name === "rm-spike-notours")).toBe(true);
  });

  test("what it needs and does not have is said plainly, and nothing is contacted", async () => {
    world = standIn();
    const run = async (args: string[], env: Record<string, string>) => {
      const child = Bun.spawn(["bun", join(ROOT, "tests/spike-against-stand-in.ts"), ...args], { cwd: world.dir, stdin: "ignore", stdout: "pipe", env: { PATH: process.env.PATH ?? "", SPIKE_STAND_IN: world.fake.origin, ...env } });
      return { out: await new Response(child.stdout).text(), code: await child.exited };
    };
    expect(await run(world.base, {})).toMatchObject({ code: 2, out: expect.stringContaining("APP_SECRET is not set") });
    expect(await run(["--org", ORG, "--repo", INSIDE, "--yes"], { APP_SECRET })).toMatchObject({ code: 2, out: expect.stringContaining("Neither --data-dir nor DATA_DIR") });
    expect(await run(["--org", ORG, "--repo", INSIDE, "--data-dir", join(world.dir, "nowhere")], { APP_SECRET })).toMatchObject({ code: 2, out: expect.stringContaining("There is no Running Man database") });
    expect(await run(["--org", "another", "--repo", INSIDE, "--data-dir", world.dataDir], { APP_SECRET })).toMatchObject({ code: 2, out: expect.stringContaining("knows no installation of its App on an organization named another") });
    // A wrong APP_SECRET cannot open the key: it stops before any request, and says nothing of the key.
    const wrong = await run([...world.base, "--yes"], { APP_SECRET: "not-the-servers-secret" });
    expect(wrong.code).not.toBe(0);
    expect(wrong.out).not.toContain("BEGIN");
    expect(world.fake.requests).toEqual([]);
  });
});

/** Until the stand-in has seen what is waited for. It is in this process: each turn of the loop lets it serve. */
async function until(seen: () => boolean): Promise<void> {
  while (!seen()) await new Promise<void>((resolve) => setImmediate(resolve));
}
