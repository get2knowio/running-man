/**
 * The spike script against the in-memory GitHub with a scripted operator: the whole run, every way
 * it can end, and that nothing is left behind however it ends. The real process, a real socket and
 * real signals are in tests/integration/scale-set-spike-process.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { holdsSecret } from "../shared/scrub";
import { INSIDE, NAME, OPTIONS, ORG, OUTSIDE, world, type World } from "../tests/spike-support";
import { scan } from "./scan-evidence";
import { CHECKS, cleanup, DEFAULTS, fileSideFile, parseArgs, pipeDelivery, plan, redact, UsageError, WORKFLOW, type ActionKey, type Created, type SpikeOutcome } from "./scale-set-spike";

const NOTHING = { scaleSets: 0, sessions: 0, runners: 0, groups: 0 };
const status = (outcome: SpikeOutcome, id: string) => outcome.results[id]!.status;
const observed = (outcome: SpikeOutcome, id: string) => outcome.results[id]!.observed.join(" ");

/** What a report must never hold, whatever happened. */
function expectRedacted(w: World, report: string) {
  for (const secret of w.github.actions.secrets) expect(report).not.toContain(secret);
  for (const line of report.split("\n")) expect(holdsSecret(line)).toBe(false);
  for (const name of [ORG, INSIDE, OUTSIDE, NAME, "actions.fake.test", "771234", "771235", "881234", "881235", "661234"]) expect(report).not.toMatch(new RegExp(`(?<![A-Za-z0-9])${name}(?![A-Za-z0-9])`));
  for (const job of w.github.actions.jobs.values()) for (const id of [job.requestId, job.runId, job.jobId]) expect(report).not.toContain(id);
  expect(report).not.toMatch(/https?:\/\//);
  expect(report).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/);
}

const ACTS: ActionKey[] = ["start-outside", "cancel-outside-start-inside", "start-second", "cancel-second", "start-no-listener", "cancel-waiting", "start-deleted", "cancel-deleted"];
const acquireCalls = (w: World) => w.github.actions.requests.filter((request) => request.path.endsWith("/acquirejobs")).length;

/** The ways a job may reach the scale set, each with what the run must then say. */
const FLOWS = [
  {
    title: "assigned directly, request id 0 (the stand-in's default play: what the live runs were reported to show)",
    set: (w: World) => void Object.assign(w.github.actions, { flow: "assigned-directly", directRequestIds: "zero" }),
    flow: "assigned-directly" as const,
    l07: "not applicable" as const,
    acquires: 0,
    counts: "17 of 20 passed, 0 failed, 0 not determined, 1 not applicable in this flow, 2 not run.",
    requestId: "1 digit(s), the value 0, below 2^53",
  },
  {
    title: "assigned directly, the job's own request id",
    set: (w: World) => void Object.assign(w.github.actions, { flow: "assigned-directly", directRequestIds: "own" }),
    flow: "assigned-directly" as const,
    l07: "not applicable" as const,
    // One, on purpose and for the second job only: what an acquire call answers for a job that is already assigned.
    acquires: 1,
    counts: "17 of 20 passed, 0 failed, 0 not determined, 1 not applicable in this flow, 2 not run.",
    requestId: "16 digit(s), ABOVE 2^53",
  },
  {
    title: "announced first, then taken with an acquire call",
    set: (w: World) => void (w.github.actions.flow = "available-first"),
    flow: "available-first" as const,
    l07: "pass" as const,
    // The first job at once; the second late.
    acquires: 2,
    counts: "18 of 20 passed, 0 failed, 0 not determined, 0 not applicable in this flow, 2 not run.",
    requestId: "16 digit(s), ABOVE 2^53",
  },
];

describe("the whole run", () => {
  test.each(FLOWS)("jobs $title: twenty checks in order, a GO, a redacted report, and nothing left at GitHub", async (flow) => {
    const w = world();
    flow.set(w);
    const outcome = await w.run();
    expect(outcome.verdict).toBe("GO");
    expect(outcome.left).toEqual([]);
    expect(w.remains()).toEqual(NOTHING);
    expect(w.sideFile.value).toBeNull();
    expect(w.github.actions.violations).toEqual([]);

    // What the operator was asked for, in order: the job and its runner first, everything that only tunes afterwards.
    expect(w.acts).toEqual(ACTS);
    expect(w.delivered).toHaveLength(1);
    expect(outcome.flows).toEqual({ first: flow.flow, second: flow.flow });
    // An acquire call is made for a job that was announced, and for no other (but the one question, where it can be put).
    expect(acquireCalls(w)).toBe(flow.acquires);

    // Every check has an outcome and says what was seen; the four that decide passed.
    expect(Object.keys(outcome.results)).toEqual(CHECKS.map((check) => check.id));
    expect(CHECKS.filter((check) => check.decides).map((check) => check.id)).toEqual(["L-01", "L-05", "L-13", "L-18"]);
    for (const check of CHECKS) expect(outcome.results[check.id]!.observed.length).toBeGreaterThan(0);
    expect(Object.fromEntries(CHECKS.map((check) => [check.id, status(outcome, check.id)]))).toEqual({
      "L-01": "pass", "L-02": "pass", "L-03": "pass", "L-04": "pass", "L-05": "pass", "L-06": "pass", "L-07": flow.l07, "L-08": "pass", "L-09": "pass", "L-10": "not run",
      "L-11": "not run", "L-12": "pass", "L-13": "pass", "L-14": "pass", "L-15": "pass", "L-16": "pass", "L-17": "pass", "L-18": "pass", "L-19": "pass", "L-20": "pass",
    });
    expect(observed(outcome, "L-02")).toContain("ends 60 minutes after");
    expect(observed(outcome, "L-04")).toContain(`Request id: ${flow.requestId}.`);
    expect(observed(outcome, "L-05")).toContain('3 polls answered "nothing" after 50, 50, 50 s');
    expect(observed(outcome, "L-12")).toContain("equal");
    expect(observed(outcome, "L-14")).toContain("conflict (status 409");
    expect(observed(outcome, "L-18")).toContain("on the runner the configuration registered");
    expect(observed(outcome, "L-18")).toContain("result succeeded, 45 s from runner assignment to finish");
    expect(observed(outcome, "L-19")).toContain("NONE has that id");
    expect(observed(outcome, "L-20")).toContain("IN it");
    // The second job, with no runner, in the stand-in's default play (as the run of 2026-12-30 was reported): taken back
    // after 300 seconds, twice, each time given again at once, and the third assignment left standing.
    expect(observed(outcome, "L-08")).toContain(
      flow.flow === "assigned-directly"
        ? "with no runner: JobAssigned at 0 s, JobCompleted(canceled) at 300 s, JobAssigned at 300 s, JobCompleted(canceled) at 600 s, JobAssigned at 600 s; assignment taken back 2 time(s)"
        : "JobCompleted(canceled) at 300 s"
    );

    if (flow.flow === "assigned-directly") {
      expect(observed(outcome, "L-07")).toContain("The first job was ASSIGNED DIRECTLY (JobAssigned with no JobAvailable before it)");
      expect(observed(outcome, "L-07")).toContain("No acquire call was made for it");
      expect(observed(outcome, "L-07")).toContain("NOT APPLICABLE IN THIS FLOW");
      expect(observed(outcome, "L-07")).toContain(flow.acquires ? "An acquire call naming the job that was already assigned answered: 1 id(s) returned, all of those asked for." : "Its request id is 0: an acquire call would have nothing to name, and none was made.");
      // With capacity 0 the job is not there at all; it comes when capacity is reported.
      expect(observed(outcome, "L-06")).toContain("With capacity 0 for 5 minutes: no job message; totals available 0, acquired 0, assigned 0");
      expect(observed(outcome, "L-06")).toContain("it came once capacity 1 was reported (JobAssigned)");
      expect(outcome.report).toContain("- How the first job reached the scale set: it was ASSIGNED DIRECTLY (JobAssigned with no JobAvailable before it); no acquire call was made for it.");
    } else {
      expect(observed(outcome, "L-07")).toContain("The first job was ANNOUNCED FIRST (JobAvailable, to be taken with an acquire call)");
      expect(observed(outcome, "L-07")).toContain("It was taken at once with an acquire call: GitHub returned its id.");
      expect(observed(outcome, "L-07")).toContain("announced again 0 time(s); assigned by itself meanwhile: no");
      expect(observed(outcome, "L-07")).toContain("Taken about 10 minutes after it was announced: GitHub returned its id; then JobAssigned at 0 s");
      expect(observed(outcome, "L-06")).toContain("The job reached the scale set WHILE capacity 0 was reported (JobAvailable).");
      expect(outcome.report).toContain("- How the first job reached the scale set: it was ANNOUNCED FIRST (JobAvailable, to be taken with an acquire call); it was taken at once with an acquire call.");
    }

    // The report: the verdict first, the stand-in named on the same line, each deciding check marked.
    const lines = outcome.report.split("\n");
    expect(lines[0]).toBe(`VERDICT (AGAINST THE IN-MEMORY STAND-IN — NOT AN OBSERVATION OF GITHUB): GO — the four deciding checks passed (L-01, L-05, L-13, L-18). ${flow.counts}`);
    expect(outcome.report).toContain("It observes nothing about GitHub.");
    for (const check of CHECKS) expect(outcome.report).toContain(`### ${check.id}${check.decides ? " **[GO/NO-GO]**" : ""} — ${status(outcome, check.id).toUpperCase()}`);
    expect(outcome.report).toContain("everything the run created was removed");
    expect(outcome.report).toContain("`POST _apis/runtime/runnerscalesets/{id}/generatejitconfig` on the Actions service");
    expect(outcome.report).toContain('"encodedJITConfig":"string (320)"');
    expect(outcome.report).toContain('"ownerName":"string","jobId":"string (36)"');
    expect(outcome.report).not.toMatch(/"(name|ownerName|repositoryName|runnerName|messageQueueUrl|url)":"string \(/);
    expectRedacted(w, outcome.report);

    // Every message that was delivered has its line, in the report and on the terminal as it came.
    const delivered = w.observations.filter((entry) => entry.call === "get-message" && entry.status === 200).length;
    const messageLines = outcome.messages.filter((line) => !line.includes("acquire call"));
    // One line for each job entry: where jobs are announced, a take-back and the new announcement come in one message.
    expect(messageLines).toHaveLength(delivered + (flow.flow === "assigned-directly" ? 0 : 1));
    expect(outcome.messages.filter((line) => line.includes("acquire call"))).toHaveLength(flow.acquires);
    for (const line of outcome.messages) {
      expect(outcome.report).toContain(`- ${line}`);
      expect(w.said.some((said) => said.includes(line))).toBe(true);
    }
    for (const line of messageLines) {
      expect(line).toMatch(/^\+\d+ s, step \d+, capacity \d+ reported \| message id of \d+ digit\(s\) \| Job(Available|Assigned|Started|Completed)(\([a-z]+\))?, job #\d+, request id of \d+ digit\(s\)(, the value 0)?, (below|ABOVE) 2\^53(, runner: (none|the spike's|another))? \| totals: available \d+, acquired \d+, assigned \d+, running \d+, registered \d+, busy \d+, idle \d+$/);
    }
    const types = messageLines.map((line) => /\| (Job[A-Za-z]+(?:\([a-z]+\))?),/.exec(line)![1]);
    expect(types).toEqual(
      flow.flow === "assigned-directly"
        ? // As the full live run of 2026-12-30 was reported, message for message: the second job is given three times, the third assignment ends when its run is cancelled.
          ["JobAssigned", "JobStarted", "JobCompleted(succeeded)", "JobAssigned", "JobCompleted(canceled)", "JobAssigned", "JobCompleted(canceled)", "JobAssigned", "JobCompleted(canceled)", "JobAssigned", "JobCompleted(canceled)"]
        : ["JobAvailable", "JobAssigned", "JobStarted", "JobCompleted(succeeded)", "JobAvailable", "JobAssigned", "JobCompleted(canceled)", "JobAvailable", "JobCompleted(canceled)", "JobAvailable", "JobCompleted(canceled)"]
    );
    // Which job id each line carries, by the order the ids first appeared. The script numbers ids, not jobs: the second
    // job comes under a new id with each assignment (#2, #3, #4, as reported), and the one nobody listened for is the last.
    expect(messageLines.map((line) => Number(/, job #(\d+),/.exec(line)![1]))).toEqual(flow.flow === "assigned-directly" ? [1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5] : [1, 1, 1, 1, 2, 2, 2, 3, 3, 4, 4]);
    expect(outcome.report).toContain(`; ${flow.flow === "assigned-directly" ? 5 : 4} different job id(s) among them.`);
    expect(messageLines.find((line) => line.includes("JobStarted"))).toContain("runner: the spike's");
    expect(messageLines.find((line) => line.includes("JobCompleted(canceled)"))).toContain("runner: none");
    expect(outcome.report).toContain(`- Messages: ${messageLines.length} job message(s) delivered (`);

    // The same judgement by the repository's own scan.
    const dir = mkdtempSync(join(tmpdir(), "spike-report-"));
    writeFileSync(join(dir, "report.md"), outcome.report);
    expect(scan([dir])).toEqual({ files: 1, findings: [] });
    rmSync(dir, { recursive: true });

    // The one-job configuration went to the runner and nowhere else.
    expect(w.said.join("\n")).not.toContain(w.delivered[0]!);
    for (const secret of w.github.actions.secrets) expect(w.said.join("\n")).not.toContain(secret);
    // The server's own group and registrations were never part of it: every group written was the spike's.
    expect(w.github.writes().map((entry) => entry.method)).toEqual(["createRunnerGroup", "deleteRunnerGroup"]);
  });

  test("the optional checks: two labels, and a personal account's repository", async () => {
    const w = world();
    w.github.addInstallation({ id: 9, account: "mona", accountType: "User" }, [{ id: 40, fullName: "mona/tools", private: true }]);
    const outcome = await w.run({ labels: true, personalRepo: "mona/tools" }, { personalInstallationId: 9 });
    expect(outcome.verdict).toBe("GO");
    expect(status(outcome, "L-10")).toBe("pass");
    // What the stand-in assumes of matching; GitHub's answer is what the live run is for.
    expect(observed(outcome, "L-10")).toContain("the name alone: REACHED THE SCALE SET (JobAssigned); self-hosted and the name: nothing reached it in 3 minutes; both labels: REACHED THE SCALE SET (JobAssigned)");
    expect(status(outcome, "L-11")).toBe("pass");
    expect(w.acts.slice(-4)).toEqual(["start-labels-name", "start-labels-self-hosted", "start-labels-both", "cancel-labels"]);
    expect(w.remains()).toEqual(NOTHING);
    expectRedacted(w, outcome.report);
    expect(outcome.report).not.toContain("mona");
  });

  test("without a repository outside, the boundary is not checked and the verdict cannot be GO", async () => {
    const w = world();
    const outcome = await w.run({ outsideRepo: "" });
    expect(outcome.verdict).toBe("NOT DETERMINED");
    expect(outcome.report.split("\n")[0]).toContain("NOT DETERMINED — L-13 not determined");
    expect(w.acts[0]).toBe("cancel-outside-start-inside");
    expect(w.remains()).toEqual(NOTHING);
  });
});

describe("what GitHub may answer otherwise", () => {
  test("THE BOUNDARY FAILS: the run stops there, the first line says so, nothing is left", async () => {
    const w = world();
    w.github.actions.boundaryLeaks = true;
    const outcome = await w.run();
    expect(outcome.verdict).toBe("NO-GO");
    expect(outcome.report.split("\n")[0]).toContain("NO-GO — L-13 failed");
    expect(outcome.report).toContain("**Stopped early:** L-13 FAILED: a job from a repository outside the runner group reached the scale set.");
    expect(observed(outcome, "L-13")).toContain("1 of them naming the repository outside the group");
    // Nothing after the boundary was attempted: no job was taken, no runner registered.
    expect(w.acts).toEqual(["start-outside"]);
    expect(w.delivered).toEqual([]);
    expect(w.github.actions.requests.some((request) => /acquirejobs|generatejitconfig/.test(request.path))).toBe(false);
    expect(status(outcome, "L-18")).toBe("not determined");
    // The stop says what did arrive: the message that broke the boundary is listed, by type and magnitude alone.
    expect(outcome.messages).toHaveLength(1);
    expect(outcome.messages[0]).toContain("step 8, capacity 1 reported | message id of 1 digit(s) | JobAssigned, job #1, request id of 1 digit(s), the value 0, below 2^53 |");
    expect(w.said.join("\n")).toMatch(/STOPPING: L-13 FAILED[^\n]*\n  Seen until now: 1 job message\(s\) delivered so far \(JobAssigned × 1\); 0 acquire call\(s\) made; latest totals: available 0, acquired 0, assigned 1,/);
    expect(w.remains()).toEqual(NOTHING);
    expectRedacted(w, outcome.report);
  });

  test("the organization did not grant the permission: NO-GO before anything is created", async () => {
    const w = world();
    w.github.grantOrgRunners(7, false);
    const outcome = await w.run();
    expect(outcome.verdict).toBe("NO-GO");
    expect(outcome.report.split("\n")[0]).toContain("L-01 failed");
    expect(observed(outcome, "L-01")).toContain('"Self-hosted runners": none');
    expect(w.github.actions.requests).toEqual([]);
    expect(w.github.writes()).toEqual([]);
  });

  test("the plan refuses runner groups: NO-GO, nothing created", async () => {
    const w = world();
    w.github.groupsRefused.add(ORG);
    const outcome = await w.run();
    expect(outcome.verdict).toBe("NO-GO");
    expect(observed(outcome, "L-01")).toContain("refused to create a runner group");
    expect(w.remains()).toEqual(NOTHING);
    expect(w.sideFile.value).toBeNull();
  });

  test("a repository that is public, or that the installation cannot see: nothing is created", async () => {
    for (const change of [(w: World) => void (w.github.repos.find((repo) => repo.id === 3)!.private = false), (w: World) => void w.github.repos.splice(0, 1)]) {
      const w = world();
      change(w);
      const outcome = await w.run();
      expect(outcome.verdict).toBe("NOT DETERMINED");
      expect(outcome.report).toContain("Nothing was created.");
      expect(w.github.writes()).toEqual([]);
      expect(w.github.actions.requests).toEqual([]);
    }
  });

  test("the long poll does not work either way: NO-GO, and the report says the owner's decision is to be revisited", async () => {
    const w = world();
    for (let i = 0; i < 12; i++) w.github.actions.inject.push({ when: (request, url) => request.method === "GET" && url.pathname.startsWith("/q/"), respond: () => new Response("", { status: 502 }) });
    const outcome = await w.run();
    expect(outcome.verdict).toBe("NO-GO");
    expect(outcome.report.split("\n")[0]).toContain("L-05 failed");
    expect(outcome.report).toContain("The owner's decision to make the calls from the server is to be revisited.");
    expect(w.acts).toEqual([]);
    expect(w.remains()).toEqual(NOTHING);
  });

  test("the long poll works only on a connection of its own: it passes, and says what the server must do", async () => {
    const w = world();
    for (let i = 0; i < 1; i++) w.github.actions.inject.push({ when: (request, url) => request.method === "GET" && url.pathname.startsWith("/q/"), respond: () => new Response("", { status: 502 }) });
    const outcome = await w.run();
    expect(status(outcome, "L-05")).toBe("pass");
    expect(observed(outcome, "L-05")).toContain("Works on a connection per poll only");
    expect(outcome.verdict).toBe("GO");
  });

  test("the service minds the plain forms: L-03 fails, the run goes on with the Go client's shapes", async () => {
    const w = world();
    w.github.actions.requireGoShapes = true;
    const outcome = await w.run();
    expect(status(outcome, "L-03")).toBe("fail");
    expect(observed(outcome, "L-03")).toContain("keep sending the Go client's shapes");
    expect(outcome.verdict).toBe("GO");
    expect(w.remains()).toEqual(NOTHING);
  });

  test("an admin token that says it has already ended: L-02 fails", async () => {
    const w = world();
    w.github.actions.adminLifetimeMs = 60_000;
    const outcome = await w.run();
    expect(status(outcome, "L-02")).toBe("fail");
    expect(observed(outcome, "L-02")).toContain("ends 1 minutes after it is issued: its stated end cannot be planned with");
    expect(w.remains()).toEqual(NOTHING);
  });

  test("the group ids differ: L-12 fails, and the scale set is placed by the Actions service's id", async () => {
    const w = world();
    w.github.actions.groupIdOffset = 5000;
    const outcome = await w.run();
    expect(status(outcome, "L-12")).toBe("fail");
    expect(observed(outcome, "L-12")).toContain("DIFFER");
    expect(outcome.verdict).toBe("GO");
    expect(w.remains()).toEqual(NOTHING);
  });

  test("WHAT THE FIRST LIVE RUN WAS REPORTED TO SHOW: assigned directly, request id 0, taken back while no runner is there — the runner is started at once and the job still runs", async () => {
    const w = world();
    const fake = w.github.actions;
    // Another play than the default: a growing delay before each new assignment, the job under one id throughout, and no end to it.
    Object.assign(fake, { flow: "assigned-directly", directRequestIds: "zero", unassignAfterMs: 3 * 60_000, reassignDelayMs: 2 * 60_000, jobRunsMs: 45_000, stableJobIdAcrossTakeBack: true, afterThirdAssignment: "assigned-again" });
    // Whoever starts the runner needs four minutes (an image to pull): by then GitHub has taken the assignment back.
    w.deps.deliver = async (jitConfig) => {
      w.delivered.push(jitConfig);
      fake.skew += 4 * 60_000;
      expect(fake.runnerOnline(jitConfig).job).toBeNull();
      return true;
    };
    const outcome = await w.run();
    expect(outcome.verdict).toBe("GO");
    expect(status(outcome, "L-18")).toBe("pass");
    expect(observed(outcome, "L-18")).toContain("taken back before it started: 1 time(s)");
    expect(observed(outcome, "L-18")).toContain("One-job configuration received 0 s after the job reached the scale set");
    expect(observed(outcome, "L-08")).toContain("The first job, while its runner was being started: assignment taken back 1 time(s) before the runner took it (JobCompleted(canceled) at 0 s, JobAssigned at ");
    // The second job gets no runner at all: taken back and assigned again, each time written down from its assignment.
    expect(status(outcome, "L-08")).toBe("pass");
    expect(observed(outcome, "L-08")).toMatch(/Counted from its assignment and watched for \d+ minutes with no runner: JobAssigned at 0 s, JobCompleted\(canceled\) at \d+ s, JobAssigned at \d+ s, JobCompleted\(canceled\) at \d+ s, JobAssigned at \d+ s, JobCompleted\(canceled\) at \d+ s/);
    expect(observed(outcome, "L-08")).toContain("assignment taken back 3 time(s)");
    expect(status(outcome, "L-07")).toBe("not applicable");
    // Not one acquire call, start to end.
    expect(acquireCalls(w)).toBe(0);
    expect(outcome.messages.filter((line) => line.includes("JobCompleted(canceled)")).every((line) => line.includes("the value 0") && line.includes("runner: none"))).toBe(true);
    // A job that is taken back and assigned again is the same job: its lines carry the same number.
    expect(outcome.messages.filter((line) => line.includes("step 11")).every((line) => line.includes(", job #1,"))).toBe(true);
    expect(outcome.messages.filter((line) => line.includes("step 13")).every((line) => line.includes(", job #2,"))).toBe(true);
    expect(w.remains()).toEqual(NOTHING);
    expectRedacted(w, outcome.report);
  });

  test("jobs announced first: one taken and given no runner is taken back and announced again; it is left alone, as asked", async () => {
    const w = world();
    Object.assign(w.github.actions, { flow: "available-first", unassignAfterMs: 8 * 60_000 });
    const outcome = await w.run();
    expect(status(outcome, "L-08")).toBe("pass");
    expect(observed(outcome, "L-08")).toMatch(/JobAssigned at 0 s, JobCompleted\(canceled\) at \d+ s, JobAvailable at \d+ s/);
    expect(observed(outcome, "L-08")).toContain("assignment taken back 1 time(s)");
    expect(status(outcome, "L-07")).toBe("pass");
    expect(status(outcome, "L-18")).toBe("pass");
    // The first job at once, the second late; the one announced again after the take-back is not taken.
    expect(acquireCalls(w)).toBe(2);
    expect(w.remains()).toEqual(NOTHING);
  });

  test("jobs announced first: the first is taken back before its runner is up and announced again — it is taken again, and runs", async () => {
    const w = world();
    const fake = w.github.actions;
    Object.assign(fake, { flow: "available-first", unassignAfterMs: 3 * 60_000, jobRunsMs: 45_000 });
    w.deps.deliver = async (jitConfig) => {
      w.delivered.push(jitConfig);
      fake.skew += 4 * 60_000;
      expect(fake.runnerOnline(jitConfig).job).toBeNull();
      return true;
    };
    const outcome = await w.run({ decidingOnly: true });
    expect(outcome.verdict).toBe("GO");
    expect(observed(outcome, "L-18")).toContain("taken back before it started: 1 time(s)");
    expect(acquireCalls(w)).toBe(2);
    expect(outcome.messages.filter((line) => line.includes("acquire call")).every((line) => line.includes("1 id(s) returned, all of those asked for"))).toBe(true);
    expect(w.remains()).toEqual(NOTHING);
  });

  test("jobs announced first, and the acquire call is refused: no runner is started, the verdict stays open, the refusal is on record", async () => {
    const w = world();
    w.github.actions.flow = "available-first";
    w.github.actions.inject.push({ when: (request, url) => request.method === "POST" && url.pathname.endsWith("/acquirejobs"), respond: () => new Response(JSON.stringify({ typeName: "X", message: "no" }), { status: 400, headers: { "Content-Type": "application/json" } }) });
    const outcome = await w.run();
    expect(outcome.verdict).toBe("NOT DETERMINED");
    expect(outcome.report).toContain("**Stopped early:** The job was announced, but the acquire call did not take it.");
    expect(observed(outcome, "L-07")).toContain("NOT taken (");
    expect(outcome.messages.some((line) => /acquire call naming 1 request id\(s\) \| [a-z_ ]+ \(status 400/.test(line))).toBe(true);
    expect(w.delivered).toEqual([]);
    expect(w.github.actions.requests.some((request) => request.path.endsWith("/generatejitconfig"))).toBe(false);
    expect(w.remains()).toEqual(NOTHING);
    expectRedacted(w, outcome.report);
  });

  test("the totals show an assigned job though no job message was delivered: a runner is started all the same, as the reference does", async () => {
    const w = world();
    const totals = { totalAvailableJobs: 0, totalAcquiredJobs: 0, totalAssignedJobs: 1, totalRunningJobs: 0, totalRegisteredRunners: 0, totalBusyRunners: 0, totalIdleRunners: 0 };
    w.before = (key) => {
      // The next poll after the job is asked for answers with totals alone.
      if (key === "cancel-outside-start-inside") {
        w.github.actions.inject.push({ when: (request, url) => request.method === "GET" && url.pathname.startsWith("/q/"), respond: () => new Response(JSON.stringify({ messageId: 0, messageType: "RunnerScaleSetJobMessages", body: "", statistics: totals }), { status: 200 }) });
      }
    };
    const outcome = await w.run({ decidingOnly: true });
    expect(observed(outcome, "L-07")).toContain("seen in the totals only: no JobAssigned message was among those delivered");
    expect(status(outcome, "L-04")).toBe("not determined");
    expect(status(outcome, "L-19")).toBe("not determined");
    expect(outcome.messages[0]).toContain("| no job entry | totals: available 0, acquired 0, assigned 1,");
    expect(w.delivered).toHaveLength(1);
    expect(status(outcome, "L-18")).toBe("pass");
    expect(outcome.verdict).toBe("GO");
    expect(w.remains()).toEqual(NOTHING);
  });

  test("--deciding-only: the run ends once the four are settled; the rest is said not to have been made", async () => {
    const w = world();
    const outcome = await w.run({ decidingOnly: true });
    expect(outcome.verdict).toBe("GO");
    expect(w.acts).toEqual(["start-outside", "cancel-outside-start-inside"]);
    expect(outcome.report).not.toContain("Stopped early");
    expect(outcome.report).not.toContain("Ended on an error");
    for (const id of ["L-06", "L-08", "L-17"]) {
      expect(status(outcome, id)).toBe("not run");
      expect(observed(outcome, id)).toContain("--deciding-only");
    }
    // What had something observed keeps it, undetermined.
    expect(status(outcome, "L-09")).toBe("not determined");
    expect(outcome.flows).toEqual({ first: "assigned-directly", second: null });
    expect(w.said.join("\n")).toContain("The deciding checks are settled: L-01 pass, L-05 pass, L-13 pass, L-18 pass. That is a GO so far.");
    expect(w.remains()).toEqual(NOTHING);
  });

  test("jobs announced first: an untaken job announced again; an abandoned session that stops blocking; a runner REST does not list; a job that fails with no listener", async () => {
    const w = world();
    Object.assign(w.github.actions, { flow: "available-first", reannounceAfterMs: 4 * 60_000, sessionIdleMs: 30_000, runnersInRestList: false });
    w.pages["no-listener"] = "f";
    const outcome = await w.run();
    expect(observed(outcome, "L-07")).toMatch(/announced again [1-9]\d* time\(s\)/);
    expect(observed(outcome, "L-14")).toContain("a new one was accepted without closing the old");
    expect(observed(outcome, "L-20")).toContain("NOT in it");
    expect(status(outcome, "L-16")).toBe("fail");
    expect(observed(outcome, "L-16")).toContain("does NOT simply wait");
    // None of these decides: the four did pass.
    expect(outcome.verdict).toBe("GO");
    expect(w.remains()).toEqual(NOTHING);
  });

  test.each(FLOWS)("jobs $title: nothing reaches the scale set, or nobody starts the runner — the run ends undetermined and clean, and says what it saw", async (flow) => {
    const quiet = world();
    flow.set(quiet);
    quiet.before = (key) => {
      // The operator presses Enter without having started anything.
      if (key === "cancel-outside-start-inside") throw Object.assign(new Error("skip"), { skip: true });
    };
    const original = quiet.deps.operator.act;
    quiet.deps.operator.act = async (key, text, signal) => original(key, text, signal).catch((error) => (error.skip ? undefined : Promise.reject(error)));
    const none = await quiet.run();
    expect(none.verdict).toBe("NOT DETERMINED");
    expect(none.report).toContain("**Stopped early:** No job reached the scale set within 10 minutes of asking: neither JobAvailable nor JobAssigned arrived, and the totals never showed an assigned job. In that time: no job message; totals available 0,");
    expect(none.report).toContain("- Messages: 0 job message(s) delivered; 0 acquire call(s) made;");
    expect(none.report).toContain("- No message was delivered and no acquire call was made.");
    expect(none.flows).toEqual({ first: null, second: null });
    expect(quiet.remains()).toEqual(NOTHING);

    // A job did come and nobody started the runner: the stop cannot hide the messages that were delivered.
    const w = world();
    flow.set(w);
    const outcome = await w.run({}, { deliver: async () => false });
    expect(outcome.verdict).toBe("NOT DETERMINED");
    expect(observed(outcome, "L-18")).toContain("Nobody read the one-job configuration in time");
    expect(outcome.report).toContain("**Stopped early:** No runner was started; the job was not run.");
    const first = flow.flow === "assigned-directly" ? "JobAssigned" : "JobAvailable";
    expect(outcome.messages[0]).toContain(`| ${first}, job #1, request id of `);
    expect(outcome.report).toContain(`- ${outcome.messages[0]}`);
    expect(w.said.join("\n")).toMatch(new RegExp(`STOPPING: No runner was started[^\\n]*\\n  Seen until now: [12] job message\\(s\\) delivered so far \\(${first} × 1`));
    expect(outcome.flows.first).toBe(flow.flow);
    // The registration nobody used is removed.
    expect(w.remains()).toEqual(NOTHING);
  });
});

describe("however it ends, nothing is left", () => {
  const STEPS = 18;

  test("interrupted as each step begins", async () => {
    let reached = 0;
    for (let at = 1; at <= STEPS; at++) {
      const w = world();
      const outcome = await w.run({}, { onStep: (step) => (reached = Math.max(reached, step), step === at ? w.abort.abort(new Error("interrupted")) : undefined) });
      expect({ at, ...w.remains() }).toEqual({ at, ...NOTHING });
      expect(outcome.left).toEqual([]);
      expect(w.sideFile.value).toBeNull();
      expect(outcome.report).toContain("**Interrupted** before the end");
      expect(outcome.report).toContain("everything the run created was removed");
      // The verdict is only ever GO when the four deciding checks had passed before the interruption.
      if (outcome.verdict === "GO") expect(["L-01", "L-05", "L-13", "L-18"].every((id) => status(outcome, id) === "pass")).toBe(true);
      else expect(outcome.report.split("\n")[0]).toContain("the run was interrupted");
      expectRedacted(w, outcome.report);
    }
    // Every step there is was interrupted once.
    expect(reached).toBe(STEPS);
  });

  const MOMENTS: Array<ActionKey | "deliver"> = ["start-outside", "cancel-outside-start-inside", "deliver", "start-second", "cancel-second", "start-no-listener", "cancel-waiting", "start-deleted", "cancel-deleted"];

  test.each(MOMENTS)("interrupted while waiting for the operator at %s", async (moment) => {
    const w = world();
    w.before = (key) => (key === moment ? w.abort.abort(new Error("interrupted")) : undefined);
    const outcome = await w.run();
    expect(w.remains()).toEqual(NOTHING);
    expect(w.sideFile.value).toBeNull();
    expect(outcome.report).toContain("**Interrupted** before the end");
  });

  test.each(MOMENTS)("a crash at %s", async (moment) => {
    const w = world();
    w.before = (key) => {
      if (key === moment) throw new Error(`boom with ${w.github.actions.secrets.at(-1)}`);
    };
    const outcome = await w.run();
    expect(w.remains()).toEqual(NOTHING);
    expect(outcome.left).toEqual([]);
    // A step that may fail without ending the run notes it; any other ends the run on the error. Neither repeats a secret.
    expect(outcome.report).toMatch(/Ended on an error|did not finish: an unexpected Error/);
    expectRedacted(w, outcome.report);
  });

  test("GitHub stops answering in the middle: what cannot be removed is said, kept on record, and removed by a later cleanup", async () => {
    const w = world();
    w.before = (key) => {
      if (key === "cancel-outside-start-inside") w.github.unreachable = true;
    };
    w.deps.port = { ...w.deps.port };
    // Every scale set call from here on gets no answer.
    const failing = w.github.actions.fetch;
    w.github.actions.fetch = async (url, init) => {
      if (w.github.unreachable) throw new TypeError("fetch failed");
      return failing(url, init);
    };
    const outcome = await w.run();
    expect(outcome.left.length).toBeGreaterThan(0);
    expect(outcome.report).toContain("**NOT COMPLETE**");
    expect(outcome.report).toContain("--cleanup");
    expect(w.remains()).toMatchObject({ scaleSets: 1, groups: 1 });
    // Ids and throwaway names only: no account, no repository.
    const recorded = JSON.stringify(w.sideFile.value);
    expect(Object.keys(w.sideFile.value!).sort()).toEqual(["groupId", "installationId", "names", "runners", "scaleSets", "sessions"]);
    for (const name of [ORG, INSIDE, OUTSIDE]) expect(recorded).not.toContain(name);
    for (const secret of w.github.actions.secrets) expect(recorded).not.toContain(secret);

    w.github.unreachable = false;
    const created = w.sideFile.read()!;
    expect(await cleanup(created, { ...w.deps, org: ORG })).toEqual([]);
    expect(w.remains()).toEqual(NOTHING);
  });

  test("killed between creating a thing and recording its id: the throwaway names are enough to find and remove it", async () => {
    const w = world();
    const { port, rest } = w.deps;
    const group = await rest.createRunnerGroup(7, ORG, { name: NAME, repositoryIds: [1] });
    if (!group.ok) throw new Error("no group");
    const place = { kind: "organization", installationId: 7, org: ORG, groupId: group.value.id } as const;
    const set = await port.createScaleSet(place, { name: NAME, runnerGroupId: group.value.id });
    if (!set.ok) throw new Error("no scale set");
    await port.openSession(place, set.value.id, NAME);
    await port.generateScaleSetJitConfig(place, set.value.id, { name: `${NAME}-1` });
    expect(w.remains()).toEqual({ scaleSets: 1, sessions: 1, runners: 1, groups: 1 });
    // All that a run killed at that moment had written: the names it was about to use.
    const recorded: Created = { installationId: 7, names: [NAME, `${NAME}-1`], groupId: null, scaleSets: [], sessions: [], runners: [] };
    expect(await cleanup(recorded, { ...w.deps, org: ORG })).toEqual([]);
    expect(w.remains()).toEqual(NOTHING);
    // A second cleanup finds nothing and breaks nothing.
    expect(await cleanup(recorded, { ...w.deps, org: ORG })).toEqual([]);
  });

  test("a runner that is running a job is left to finish, and said so", async () => {
    const w = world();
    const { port, rest } = w.deps;
    const group = await rest.createRunnerGroup(7, ORG, { name: NAME, repositoryIds: [1] });
    if (!group.ok) throw new Error("no group");
    const place = { kind: "organization", installationId: 7, org: ORG, groupId: group.value.id } as const;
    const set = await port.createScaleSet(place, { name: NAME, runnerGroupId: group.value.id });
    if (!set.ok) throw new Error("no scale set");
    const session = await port.openSession(place, set.value.id, NAME);
    const registration = await port.generateScaleSetJitConfig(place, set.value.id, { name: `${NAME}-1` });
    if (!session.ok || !registration.ok) throw new Error("setup");
    // Assigned directly once a poll has reported capacity; the runner takes it as it comes online.
    await port.nextMessage(session.value, { lastMessageId: 0, maxCapacity: 1 });
    const job = w.github.actions.queueJob(`${ORG}/${INSIDE}`, NAME);
    w.github.actions.runnerOnline(registration.value.jitConfig);
    const recorded: Created = { installationId: 7, names: [NAME, `${NAME}-1`], groupId: group.value.id, scaleSets: [], sessions: [], runners: [] };
    const left = await cleanup(recorded, { ...w.deps, org: ORG });
    expect(left.join(" ")).toContain("a runner is running a job and was left to finish it");
    // The job was not touched.
    expect(w.github.actions.jobs.get(job.requestId)!.state).toBe("running");
  });

  test("a second run begins from what the first left on record", async () => {
    const w = world();
    w.github.unreachable = false;
    // The first run was killed after creating its group and scale set.
    const first = await w.run({}, { onStep: (step) => (step === 6 ? Promise.reject(Object.assign(new Error("killed"), {})) : undefined), sideFile: { ...w.sideFile, clear: () => {} } });
    expect(first.report).toContain("Ended on an error");
    // (Its own cleanup ran; the record was kept on purpose here, as a kill would leave it.)
    expect(w.sideFile.value).not.toBeNull();
    const second = await world().run();
    expect(second.verdict).toBe("GO");
  });
});

describe("the arguments, the plan and the pieces around the run", () => {
  test("what is needed, what is optional, and that no secret can be passed", () => {
    expect(parseArgs(["--org", "octo", "--repo", "octo/tools", "--outside-repo", "other"], { DATA_DIR: "/data" })).toMatchObject({ org: "octo", repo: "tools", outsideRepo: "other", dataDir: "/data", dryRun: false, yes: false, waitAssigned: 20 });
    expect(parseArgs(["--org", "octo", "--repo", "tools", "--dry-run", "--yes", "--labels", "--wait-assigned", "90", "--wait-boundary", "0.5", "--personal-repo", "mona/x", "--data-dir", "/d"])).toMatchObject({ dryRun: true, yes: true, labels: true, waitAssigned: 90, waitBoundary: 0.5, personalRepo: "mona/x", dataDir: "/d", outsideRepo: "" });
    expect(parseArgs(["--cleanup"])).toMatchObject({ cleanupOnly: true });
    expect(parseArgs(["--org", "octo", "--repo", "tools", "--deciding-only"])).toMatchObject({ decidingOnly: true });
    expect(DEFAULTS.decidingOnly).toBe(false);
    for (const bad of [[], ["--org", "octo"], ["--org", "octo", "--repo", "a", "--outside-repo", "a"], ["--org", "o", "--repo", "a b"], ["--org", "o", "--repo", "r", "--wait-assigned", "soon"], ["--org", "o", "--repo", "r", "--personal-repo", "x"], ["--org", "o", "--repo", "r", "--image", "x; rm -rf /"], ["--org"]]) {
      expect(() => parseArgs(bad)).toThrow(UsageError);
    }
    // There is no way to hand it a key, a token or a configuration.
    for (const flag of ["--token", "--key", "--app-secret", "--jit-config", "--private-key"]) expect(() => parseArgs(["--org", "o", "--repo", "r", flag, "x"])).toThrow(UsageError);
    expect(() => parseArgs(["--help"])).toThrow(/APP_SECRET/);
  });

  test("the plan names the organization, what is created, the permissions used and what is not touched", () => {
    const text = plan({ ...OPTIONS });
    expect(text).toContain("Organization: octo");
    expect(text).toContain("1 runner group in octo, for selected repositories only, public repositories not allowed, holding octo/private-repo alone");
    expect(text).toContain("rm-spike-<random>");
    expect(text).toContain('Organization "Self-hosted runners: Read and write" — needed');
    expect(text).toContain("It would NOT touch: the runner group Running Man uses");
    expect(text).toContain("A running server can stay up");
    expect(text).toContain("Order: the deciding checks first. As soon as a job reaches the scale set, announced or assigned directly, one runner is started for it.");
    expect(text).toContain("about 8 minutes until the first job is asked for");
    expect(text).toContain("then about 44 minutes more for a second job that is left without a runner");
    expect(text).toContain("You start the workflow five times and start one runner.");
    expect(text).toContain("an acquire call only for a job that is announced as available");
    expect(plan({ ...OPTIONS, decidingOnly: true })).toContain("with --deciding-only the run ends there.\nYou start the workflow twice and start one runner.");
    expect(plan({ ...OPTIONS, outsideRepo: "" })).toContain("the verdict cannot be GO");
    expect(WORKFLOW).toContain("workflow_dispatch");
    expect(WORKFLOW).toContain("runs-on: ${{ startsWith(inputs.runs_on, '[') && fromJSON(inputs.runs_on) || inputs.runs_on }}");
  });

  test("redaction: names become placeholders whole words only, credentials are masked, a line that still looks like one is withheld", () => {
    const names: Array<[string, string]> = [["octo/tools", "<org>/<repo>"], ["tools", "<repo>"], ["octo", "<org>"]];
    expect(redact("octo/tools and Octo and tools; octopus and toolshed stay", names)).toBe("<org>/<repo> and <org> and <repo>; octopus and toolshed stay");
    expect(redact(`a Bearer ${"x".repeat(30)} b`, [])).toBe("a [redacted] b");
    expect(redact(`fine\n${"A1b2".repeat(40)}\nfine`, [])).toBe("fine\n[redacted]\nfine");
    expect(redact("x", [["", "<never>"], ["a", "<too-short>"]])).toBe("x");
  });

  test("the named pipe: the configuration is read once from a pipe only its owner can reach, and from nowhere else", async () => {
    const dir = mkdtempSync(join(tmpdir(), "spike-pipe-"));
    const said: string[] = [];
    const config = Buffer.from("c".repeat(600)).toString("base64");
    const delivery = pipeDelivery(join(dir, "private"))(config, {
      image: DEFAULTS.image,
      operator: { say: (text: string) => void said.push(text) } as never,
      signal: new AbortController().signal,
      waitMs: 20_000,
    });
    // The operator's side: the command that was printed names the pipe; reading it gives the configuration.
    const shown = await waitFor(() => said.join("\n"));
    const pipe = /\$\(cat (\S+)\)/.exec(shown)![1]!;
    expect(shown).toContain(`ACTIONS_RUNNER_INPUT_JITCONFIG="$(cat ${pipe})" docker run --rm -e ACTIONS_RUNNER_INPUT_JITCONFIG ghcr.io/actions/actions-runner:latest /home/runner/run.sh`);
    expect(shown).not.toContain(config);
    expect(statSync(pipe).isFIFO()).toBe(true);
    expect(statSync(pipe).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "private")).mode & 0o777).toBe(0o700);
    const read = Bun.spawnSync(["cat", pipe]);
    expect(read.stdout.toString()).toBe(config);
    expect(await delivery).toBe(true);
    // Nothing of it stays on disk.
    expect(readdirSync(join(dir, "private"))).toEqual([]);
    rmSync(dir, { recursive: true });
  });

  test("the named pipe: nobody reads it — it is taken away when the wait ends or the run is interrupted", async () => {
    const dir = mkdtempSync(join(tmpdir(), "spike-pipe-"));
    const abort = new AbortController();
    const said: string[] = [];
    const delivery = pipeDelivery(dir)("configuration", { image: DEFAULTS.image, operator: { say: (text: string) => void said.push(text) } as never, signal: abort.signal, waitMs: 60_000 });
    await waitFor(() => said.join(""));
    abort.abort();
    expect(await delivery).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
    rmSync(dir, { recursive: true });
  });

  test("the record of what was created: a file only its owner can read, ids and throwaway names", () => {
    const dir = mkdtempSync(join(tmpdir(), "spike-side-"));
    const file = fileSideFile(join(dir, "private"));
    expect(file.read()).toBeNull();
    const created: Created = { installationId: 7, names: [NAME], groupId: 4, scaleSets: [{ id: 5, runnerGroupId: 4 }], sessions: [], runners: [] };
    file.write(created);
    expect(file.read()).toEqual(created);
    expect(statSync(join(dir, "private", "created.json")).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "private")).mode & 0o777).toBe(0o700);
    file.clear();
    expect(file.read()).toBeNull();
    rmSync(dir, { recursive: true });
  });
});

/** Until something was said. The pipe is made by a child process: this yields to it, without a clock. */
async function waitFor(read: () => string): Promise<string> {
  for (;;) {
    const value = read();
    if (value) return value;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
