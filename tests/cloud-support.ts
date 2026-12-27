/** Helpers for the cloud-switch suites: a connected installation that may write variables, and a few destinations. */
import type { CloudView, SpendView } from "../shared/cloud-view";
import { createHarness, ready, selectRepo, type Harness, type HarnessOptions } from "./support";

export const VARIABLE = "RUNNING_MAN_RUNS_ON";
/** What a 0.5.0 workflow names for own runners: four labels, all of which the paired Mac's runners still carry. */
export const OWN_LABELS = ["self-hosted", "linux", "ARM64", "running-man-mac"];
/** What a runner of the paired Mac is registered with since 0.6.0. */
export const OWN_RUNNER_LABELS = ["self-hosted", "linux", "ARM64", "docker-container", "running-man-mac"];

/** A GitHub-hosted destination. The label is an example of the shape, declared by the operator. */
export const HOSTED = {
  name: "GitHub-hosted",
  kind: "github_hosted",
  labels: ["ubuntu-24.04-arm"],
  declaredArch: "arm64",
  rateMicrosPerMinute: 5_000,
};

/** A provider destination: nothing about it is known to the product. */
export const PROVIDER = {
  name: "Provider A",
  kind: "provider",
  labels: ["provider-a-4vcpu-arm64"],
  declaredArch: "arm64",
  rateMicrosPerMinute: 2_500,
};

export const cloud = async (h: Harness): Promise<CloudView> => h.json(h.operator("GET", "/api/cloud"));
export const spend = async (h: Harness, period?: string): Promise<SpendView> => h.json(h.operator("GET", `/api/cloud/spend${period ? `?period=${period}` : ""}`));
export const refresh = async (h: Harness): Promise<CloudView> => h.json(h.operator("POST", "/api/cloud/refresh", {}));

/** A connected repository whose installation may read and write variables, read once. No Mac. */
export async function cloudHarness(options: HarnessOptions = {}): Promise<Harness> {
  const h = createHarness(options);
  await selectRepo(h);
  h.github.grantVariables("write");
  await refresh(h);
  return h;
}

/** The same with a paired Mac. */
export async function cloudReady(options: HarnessOptions = {}) {
  const context = await ready(options);
  context.h.github.grantVariables("write");
  await refresh(context.h);
  return context;
}

export async function addDestination(h: Harness, body: Record<string, unknown> = PROVIDER): Promise<string> {
  const res = await h.operator("POST", "/api/cloud/destinations", body);
  if (res.status !== 201) throw new Error(`destination refused: ${res.status} ${await res.text()}`);
  const view = (await res.json()) as CloudView;
  return view.destinations.find((destination) => destination.name === body.name)!.id;
}

export interface ChooseOptions {
  switchBack?: unknown;
  confirm?: string[];
  shownReadingAt?: number | null;
  user?: string;
}

/** Chooses a destination or `own` as an operator looking at the current view would. */
export async function choose(h: Harness, target: string, options: ChooseOptions = {}): Promise<Response> {
  const shown = options.shownReadingAt === undefined ? (await cloud(h)).state.readingAt : options.shownReadingAt;
  return h.operator(
    "PUT",
    "/api/cloud/switch",
    { target, shownReadingAt: shown, ...(target === "own" ? {} : { switchBack: options.switchBack === undefined ? null : options.switchBack }), confirm: options.confirm ?? [] },
    options.user
  );
}

/** Ticks the reconciler every five seconds of the clock for a stretch of time. */
export async function run(h: Harness, ms: number, stepMs = 5_000): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += stepMs) {
    h.clock.advance(stepMs);
    await h.reconciler.tick();
  }
}

export const events = (h: Harness) =>
  h.db
    .query<{ type: string; cause: string; by: string | null; detail: string }, []>("SELECT type, cause, by, detail FROM cloud_events ORDER BY id")
    .all()
    .map((row) => ({ ...row, detail: JSON.parse(row.detail) as Record<string, any> }));

export const eventTypes = (h: Harness) => events(h).map((event) => event.type);

/** The GitHub id of a registered runner, by its name. */
export function githubRunnerId(h: Harness, name: string): number {
  const found = [...h.github.runners.values()].find((runner) => runner.name === name);
  if (!found) throw new Error(`no registration named ${name}`);
  return found.id;
}

/** A queued job is picked up by one of our own runners, as GitHub would show it both to the pool and to the observer. */
export function takeWithOwnRunner(h: Harness, jobId: number, runnerName: string): void {
  const job = h.github.workflowJobs.get(jobId)!;
  h.github.assign(jobId, { id: githubRunnerId(h, runnerName), name: runnerName });
  h.github.takeJob(runnerName, { runId: job.runId, jobId, url: job.htmlUrl ?? "", conclusion: null });
}

/** A job picked up by a runner that is not ours: a hosted or a provider's runner. */
export function takeElsewhere(h: Harness, jobId: number, runner: { id: number; name: string; group?: string } = { id: 900_001, name: "hosted-runner-1", group: "GitHub Actions" }): void {
  h.github.assign(jobId, runner);
}
