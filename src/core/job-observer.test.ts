import { describe, expect, test } from "bun:test";
import { addDestination, choose, cloud, cloudHarness, cloudReady, HOSTED, OWN_LABELS, PROVIDER, run, spend, takeElsewhere, takeWithOwnRunner, VARIABLE } from "../../tests/cloud-support";
import { bringUp, createHarness, enable, selectRepo } from "../../tests/support";
import { getCloudSettings } from "../db/cloud";
import { getJob, ownRunnerTotals, queuedJobs } from "../db/jobs";
import { heldAt, observeJobs } from "./job-observer";

const MIN = 60_000;
const REPO = 1;

describe("the job observer", () => {
  test("makes no request when no repository is connected", async () => {
    const h = createHarness();
    h.github.queueJob(OWN_LABELS);
    await run(h, 10 * MIN);
    expect(h.github.count("listRuns", "listRunJobs")).toBe(0);
  });

  test("looks once a minute: waiting and running runs, then their jobs", async () => {
    // A job asks for own runners when a runner of a paired host carries every label it names.
    const { h } = await cloudReady();
    const job = h.github.queueJob(OWN_LABELS);
    // Pairing already looked once; the sweep of completed runs is due again five minutes on.
    h.clock.advance(5 * MIN);
    const from = h.github.log.length;
    await run(h, MIN);
    expect(h.github.log.slice(from).filter((entry) => entry.method.startsWith("listRun")).map((entry) => entry.method)).toEqual(["listRuns", "listRuns", "listRuns", "listRunJobs"]);
    expect(getJob(h.db, job)).toMatchObject({ status: "queued", askedFor: "own", routed: true, labels: OWN_LABELS, repoId: REPO, workflowName: "ci" });
    expect(h.github.count("listRunJobs")).toBe(1);
    await run(h, MIN);
    expect(h.github.count("listRunJobs")).toBe(2);
  });

  test("what a job asked for is told by its labels as a set, and never by a name", async () => {
    // A job asks for own runners when a runner of a paired host carries every label it names.
    const { h } = await cloudReady();
    const id = await addDestination(h, { ...PROVIDER, labels: ["Big", "arm"] });
    const jobs = {
      own: h.github.queueJob([...OWN_LABELS].reverse().map((label) => label.toUpperCase())),
      destination: h.github.queueJob(["ARM", "big"]),
      // One named host: every label of it is carried by that host's runners (008 labels.md §3).
      named: h.github.queueJob(["self-hosted", "running-man-mac"]),
      // Look like ours, are not: a label no runner of ours carries, and a name that only resembles the host's.
      other: h.github.queueJob(["self-hosted", "running-man-mac", "gpu"]),
      alike: h.github.queueJob(["self-hosted", "running-man-ma"]),
      // Another architecture than any host offers.
      x64: h.github.queueJob(["self-hosted", "linux", "X64"]),
    };
    // Six runs, four looked at each minute.
    await run(h, 2 * MIN);
    expect(getJob(h.db, jobs.own)!.askedFor).toBe("own");
    expect(getJob(h.db, jobs.destination)!.askedFor).toBe(`dst:${id}`);
    expect(getJob(h.db, jobs.named)!.askedFor).toBe("own");
    expect(getJob(h.db, jobs.other)!.askedFor).toBe("other");
    expect(getJob(h.db, jobs.alike)!.askedFor).toBe("other");
    expect(getJob(h.db, jobs.x64)!.askedFor).toBe("other");
  });

  test("a job is counted as run on our own runners only when its runner's id is one the server has a record of", async () => {
    const { h, token } = await cloudReady();
    await enable(h, token);
    const [runner] = await bringUp(h, token);
    const ours = h.github.queueJob(OWN_LABELS);
    // A runner somebody else registered, with a name of the same shape as ours.
    const foreign = h.github.queueJob(OWN_LABELS);
    await run(h, MIN);
    takeWithOwnRunner(h, ours, runner!.name);
    takeElsewhere(h, foreign, { id: 987_654, name: runner!.name.replace(/.$/, "x") });
    h.clock.advance(3 * MIN + 1);
    h.github.complete(ours);
    h.github.complete(foreign);
    await observeJobs(h.core);
    expect(getJob(h.db, ours)).toMatchObject({ status: "completed", ownRunner: runner!.id, minutes: 4, period: "2023-11" });
    expect(getJob(h.db, foreign)).toMatchObject({ status: "completed", ownRunner: null, minutes: 4 });
    expect(ownRunnerTotals(h.db, REPO, "2023-11")).toEqual({ jobs: 1, minutes: 4 });
  });

  test("whether the switch routed a job is told from what the variable held when it was queued", async () => {
    // A job asks for own runners when a runner of a paired host carries every label it names.
    const { h } = await cloudReady();
    const id = await addDestination(h, HOSTED);
    const before = h.github.queueJob(OWN_LABELS);
    const direct = h.github.queueJob(HOSTED.labels);
    h.clock.advance(MIN);
    await choose(h, id);
    h.clock.advance(MIN);
    const routed = h.github.queueJob(HOSTED.labels);
    const fallback = h.github.queueJob(OWN_LABELS);
    const elsewhere = h.github.queueJob(["macos-99"]);
    await run(h, 2 * MIN);
    expect(getJob(h.db, before)!.routed).toBe(true);
    // Asked for the destination's labels while the switch read own runners: the workflow named them itself.
    expect(getJob(h.db, direct)).toMatchObject({ askedFor: `dst:${id}`, routed: false });
    expect(getJob(h.db, routed)).toMatchObject({ askedFor: `dst:${id}`, routed: true });
    // The workflow's own fallback, as for a pull request from a fork.
    expect(getJob(h.db, fallback)).toMatchObject({ askedFor: "own", routed: true });
    expect(getJob(h.db, elsewhere)).toMatchObject({ askedFor: "other", routed: false });
  });

  test("what the variable held before anything was read is not known, and is said to be so", async () => {
    const h = createHarness();
    await selectRepo(h);
    h.github.grantVariables("write");
    const early = h.github.queueJob(["some-label"]);
    h.clock.advance(10 * MIN);
    await run(h, MIN);
    expect(heldAt(h.core, h.clock.now() - 10 * MIN)).toEqual({ known: false });
    expect(getJob(h.db, early)!.routed).toBeNull();
    expect(heldAt(h.core, h.clock.now())).toEqual({ known: true, held: null });
  });

  test("a value set outside counts from GitHub's own time of the change, not from when it was noticed", async () => {
    const h = await cloudHarness();
    h.clock.advance(10_000);
    h.github.changeOutside(VARIABLE, '["set-outside"]');
    h.clock.advance(5_000);
    const job = h.github.queueJob(["set-outside"]);
    await run(h, 20_000);
    // Seen before the variable was read again: not told yet, rather than told wrongly.
    expect(getJob(h.db, job)).toMatchObject({ askedFor: "other", routed: null });
    await run(h, 2 * MIN);
    expect(getJob(h.db, job)).toMatchObject({ askedFor: "other", routed: true });
  });

  test("at most four runs are looked at each minute, the least recently looked at first", async () => {
    const h = await cloudHarness();
    const jobs = Array.from({ length: 6 }, () => h.github.queueJob(OWN_LABELS));
    await run(h, MIN);
    expect(h.github.count("listRunJobs")).toBe(4);
    expect(queuedJobs(h.db, REPO).map((job) => job.jobId)).toEqual(jobs.slice(0, 4));
    expect(getCloudSettings(h.db).observerBehindSince).not.toBeNull();
    await run(h, MIN);
    expect(queuedJobs(h.db, REPO).map((job) => job.jobId)).toEqual(jobs);
  });

  test("a job that completes is taken once, and a run that is done is not asked about again", async () => {
    const h = await cloudHarness();
    const job = h.github.queueJob(HOSTED.labels);
    await run(h, MIN);
    takeElsewhere(h, job);
    h.clock.advance(90_000);
    h.github.complete(job);
    await run(h, MIN);
    expect(getJob(h.db, job)).toMatchObject({ status: "completed", minutes: 2 });
    const asked = h.github.count("listRunJobs");
    await run(h, 30 * MIN);
    expect(h.github.count("listRunJobs")).toBe(asked);
  });

  test("a job that ran entirely between two looks is found by the sweep of completed runs", async () => {
    const h = await cloudHarness();
    await run(h, 6 * MIN);
    const job = h.github.queueJob(HOSTED.labels);
    takeElsewhere(h, job);
    h.clock.advance(20_000);
    h.github.complete(job);
    expect(getJob(h.db, job)).toBeNull();
    await run(h, 6 * MIN);
    expect(getJob(h.db, job)).toMatchObject({ status: "completed", minutes: 1 });
  });

  test("a job GitHub cancelled while it waited leaves the waiting list", async () => {
    const h = await cloudHarness();
    const job = h.github.queueJob(["label-nobody-serves"]);
    await run(h, MIN);
    expect(queuedJobs(h.db, REPO)).toHaveLength(1);
    h.github.complete(job, "cancelled");
    await run(h, MIN);
    expect(queuedJobs(h.db, REPO)).toEqual([]);
    expect(getJob(h.db, job)).toMatchObject({ status: "completed", conclusion: "cancelled", minutes: null });
  });

  test("jobs of another repository are never asked about or recorded", async () => {
    const h = await cloudHarness();
    const elsewhere = h.github.queueJob(OWN_LABELS, { repoFullName: "octo/public-repo" });
    await run(h, 10 * MIN);
    expect(getJob(h.db, elsewhere)).toBeNull();
  });

  test("figures are complete from the first sweep, and a gap moves that forward", async () => {
    const h = await cloudHarness();
    await run(h, MIN);
    const first = getCloudSettings(h.db).observerCompleteSince!;
    expect(first).toBeGreaterThan(h.clock.now() - MIN);
    await run(h, 30 * MIN);
    expect(getCloudSettings(h.db).observerCompleteSince).toBe(first);
    // GitHub cannot be asked for two hours: what completed meanwhile may have been missed.
    h.github.failing.add("listRuns");
    await run(h, 120 * MIN);
    expect(getCloudSettings(h.db)).toMatchObject({ observerCompleteSince: first });
    expect(getCloudSettings(h.db).observerBehindSince).not.toBeNull();
    h.github.failing.delete("listRuns");
    await run(h, MIN);
    const settings = getCloudSettings(h.db);
    expect(settings.observerCompleteSince).toBeGreaterThan(h.clock.now() - MIN);
    expect(settings.observerBehindSince).toBeNull();
  });

  test("a run with more jobs than one listing holds is not shown as complete: the figures are complete only from then on", async () => {
    const h = await cloudHarness();
    await run(h, 10 * MIN);
    const since = getCloudSettings(h.db).observerCompleteSince!;
    // A matrix of 101 jobs in one run: GitHub hands over one page of 100.
    const first = h.github.queueJob(OWN_LABELS);
    const runId = h.github.workflowJobs.get(first)!.runId;
    const rest = Array.from({ length: 100 }, () => h.github.queueJob(OWN_LABELS, { runId }));
    await run(h, MIN);
    expect(queuedJobs(h.db, REPO)).toHaveLength(100);
    expect(getJob(h.db, rest.at(-1)!)).toBeNull();
    let settings = getCloudSettings(h.db);
    expect(settings.observerCompleteSince).toBeGreaterThan(since);
    expect(settings.observerBehindSince).not.toBeNull();
    const view = await cloud(h);
    expect(view.warnings).toContainEqual({ code: "observation_behind", since: settings.observerBehindSince! });
    expect(view.observation).toMatchObject({ completeSince: settings.observerCompleteSince, behindSince: settings.observerBehindSince });
    expect((await spend(h)).ownRunners).toMatchObject({ completeSince: settings.observerCompleteSince, behindSince: settings.observerBehindSince });

    // Every time the run is looked at while it is cut short, "complete since" moves on.
    const moved = settings.observerCompleteSince!;
    await run(h, MIN);
    expect(getCloudSettings(h.db).observerCompleteSince).toBeGreaterThan(moved);

    // Once the run is over and no listing is cut short any more, observation is no longer behind, and "complete since" stays put.
    for (const id of [first, ...rest]) h.github.complete(id);
    h.github.workflowJobs.delete(rest.at(-1)!);
    await run(h, 2 * MIN);
    settings = getCloudSettings(h.db);
    const settled = settings.observerCompleteSince;
    expect(settings.observerBehindSince).toBeNull();
    await run(h, 10 * MIN);
    expect(getCloudSettings(h.db).observerCompleteSince).toBe(settled);
  });

  test("more waiting runs than one listing holds leaves observation behind", async () => {
    const h = await cloudHarness();
    h.github.runsPage = 3;
    for (let n = 0; n < 4; n++) h.github.queueJob(OWN_LABELS);
    await run(h, MIN);
    expect(getCloudSettings(h.db).observerBehindSince).not.toBeNull();
  });

  test("a restart with nothing missed keeps the figures complete from where they were", async () => {
    const h = await cloudHarness();
    await run(h, 10 * MIN);
    const since = getCloudSettings(h.db).observerCompleteSince;
    const restarted = createHarness({ db: h.db, clock: h.clock, github: h.github, connected: false });
    await run(restarted, 10 * MIN);
    expect(getCloudSettings(h.db).observerCompleteSince).toBe(since);
  });

  test("when the hour's requests run short, looking at jobs stops before reading the variable does", async () => {
    const h = await cloudHarness();
    for (let n = 0; n < 420; n++) h.core.requests.charge("operator");
    h.github.queueJob(OWN_LABELS);
    const [jobs, reads] = [h.github.count("listRunJobs"), h.github.count("getVariable")];
    await run(h, 5 * MIN);
    expect(h.github.count("listRunJobs")).toBe(jobs);
    expect(h.github.count("getVariable") - reads).toBe(5);
    expect(getCloudSettings(h.db).observerBehindSince).not.toBeNull();
  });
});
