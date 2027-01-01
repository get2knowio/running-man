/** The spike script against the in-memory GitHub, with a scripted operator (011, T014). */
import type { ListedJob } from "../src/db/jobs";
import { FakeGitHub } from "../src/github/fake";
import { createScaleSetPort, type Observation } from "../src/github/scale-sets";
import { DEFAULTS, runSpike, type ActionKey, type Created, type Operator, type RunPage, type SideFile, type SpikeDeps, type SpikeOptions, type SpikeRest } from "../scripts/scale-set-spike";

export const ORG = "octo";
export const INSIDE = "private-repo";
export const OUTSIDE = "other-private";
export const NAME = "rm-spike-t35t";

export const OPTIONS: SpikeOptions = { ...DEFAULTS, org: ORG, repo: INSIDE, outsideRepo: OUTSIDE, yes: true };

export function memorySideFile(): SideFile & { value: Created | null } {
  const file = {
    value: null as Created | null,
    read: () => (file.value ? (JSON.parse(JSON.stringify(file.value)) as Created) : null),
    write: (created: Created) => void (file.value = JSON.parse(JSON.stringify(created)) as Created),
    clear: () => void (file.value = null),
  };
  return file;
}

/** The REST calls of the spike, answered by the REST fake and, for what a scale set adds to them, by the stand-in. */
export function restOf(github: FakeGitHub): SpikeRest {
  return {
    installationPermissions: (id) => github.installationPermissions(id),
    listRepos: (id) => github.listRepos(id),
    createRunnerGroup: (id, org, group) => github.createRunnerGroup(id, org, group),
    deleteRunnerGroup: (id, org, groupId) => github.deleteRunnerGroup(id, org, groupId),
    listRunnerGroups: (id, org) => github.listRunnerGroups(id, org),
    listRunners: async (where) => {
      const registered = await github.listRunners(where);
      return typeof where !== "string" && where.kind === "organization" ? [...registered, ...github.actions.restRunners(where.groupId)] : registered;
    },
    listRunJobs: async (_repo, runId) => ({
      ok: true,
      value: github.actions.restJobs(String(runId)).map((job): ListedJob => ({ id: job.id, runId: job.runId, runAttempt: 1, workflowName: null, htmlUrl: null, labels: [], status: "queued", conclusion: null, createdAt: 0, startedAt: null, completedAt: null, runnerId: null, runnerName: null, runnerGroupName: null })),
    }),
    rateOf: (id) => github.rateOf(id),
  };
}

export interface World {
  github: FakeGitHub;
  /** Every action the operator was asked for, in order. */
  acts: ActionKey[];
  said: string[];
  /** Every one-job configuration that was handed over. */
  delivered: string[];
  sideFile: ReturnType<typeof memorySideFile>;
  abort: AbortController;
  observations: Observation[];
  /** What the operator says a run's page shows, by question. */
  pages: Partial<Record<string, RunPage>>;
  /** Runs before the scripted reaction to an action; throwing here is the script crashing there. */
  before: (key: ActionKey | "deliver") => void | Promise<void>;
  deps: SpikeDeps;
  run(options?: Partial<SpikeOptions>, deps?: Partial<SpikeDeps>): ReturnType<typeof runSpike>;
  /** Whether anything the spike made is still at GitHub. */
  remains(): { scaleSets: number; sessions: number; runners: number; groups: number };
}

export function world(): World {
  const github = new FakeGitHub();
  let now = 1_800_000_000_000;
  github.now = () => now;
  github.grantOrgRunners();
  github.repos.push({ id: 3, fullName: `${ORG}/${OUTSIDE}`, private: true });
  github.rates.set(7, { limit: 5000, remaining: 4990, resetAt: now + 3_600_000, readAt: now });
  const fake = github.actions;
  // Ids no timing or count in a report could be mistaken for.
  Object.assign(fake as unknown as Record<string, number>, { nextScaleSetId: 771_234, nextRunnerId: 881_234 });
  Object.assign(github as unknown as Record<string, number>, { nextGroupId: 661_234 });

  const observations: Observation[] = [];
  const make = (style: "go" | "plain") =>
    createScaleSetPort({
      version: "0.0.0-test",
      clock: { now: fake.now },
      sleep: async () => {},
      random: () => 0,
      // Looked up at each call, so that a test can put something in the way.
      fetch: (url, init) => fake.fetch(url, init),
      serviceAddressRefusal: (address) => github.serviceAddressRefusal(address),
      style,
      credentials: { installationToken: async (id) => ({ token: fake.issueInstallationToken(id!), expiresAt: fake.now() + 3_600_000, permissions: {} }) },
      observe: (observation) => void observations.push(observation),
    });

  const acts: ActionKey[] = [];
  const said: string[] = [];
  const delivered: string[] = [];
  const abort = new AbortController();
  const queued: string[] = [];
  const queue = (repo: string, runsOn: string | string[]) => void queued.push(fake.queueJob(`${ORG}/${repo}`, runsOn).requestId);
  const cancelLast = () => fake.cancelJob(queued.at(-1)!);
  const reactions: Record<ActionKey, () => void> = {
    "start-outside": () => queue(OUTSIDE, NAME),
    "cancel-outside-start-inside": () => (queued.length && cancelLast(), queue(INSIDE, NAME)),
    "run-runner": () => {},
    "start-second": () => queue(INSIDE, NAME),
    "cancel-second": cancelLast,
    "start-no-listener": () => queue(INSIDE, NAME),
    "cancel-waiting": cancelLast,
    "start-deleted": () => queue(INSIDE, NAME),
    "cancel-deleted": cancelLast,
    "start-labels-name": () => queue(INSIDE, `${NAME}-l`),
    "start-labels-self-hosted": () => queue(INSIDE, ["self-hosted", `${NAME}-l`]),
    "start-labels-both": () => queue(INSIDE, [`${NAME}-l`, "linux"]),
    "cancel-labels": () => queued.slice(-3).forEach((id) => fake.cancelJob(id)),
  };
  const w: World = {
    github,
    acts,
    said,
    delivered,
    sideFile: memorySideFile(),
    abort,
    observations,
    pages: {},
    before: () => {},
    deps: undefined as unknown as SpikeDeps,
    run: (options = {}, deps = {}) => runSpike({ ...OPTIONS, ...options }, { ...w.deps, ...deps }),
    remains: () => ({ ...fake.leftovers(), groups: [...github.groups.values()].filter((group) => group.name.startsWith("rm-spike-")).length }),
  };
  const operator: Operator = {
    say: (text) => void said.push(text),
    async act(key, _text, signal) {
      acts.push(key);
      await w.before(key);
      signal.throwIfAborted();
      reactions[key]();
    },
    runPage: async (key, _question, signal) => (signal.throwIfAborted(), w.pages[key] ?? "q"),
    confirm: async () => true,
  };
  w.deps = {
    rest: restOf(github),
    port: make("go"),
    plainPort: make("plain"),
    observations,
    operator,
    // Whoever starts the runner: it comes online with the configuration, takes the job, and the job ends.
    deliver: async (jitConfig, { signal }) => {
      await w.before("deliver");
      signal.throwIfAborted();
      delivered.push(jitConfig);
      const runner = fake.runnerOnline(jitConfig);
      now += 45_000;
      if (runner.job) fake.finishJob(runner.job);
      return true;
    },
    sideFile: w.sideFile,
    clock: { now: fake.now },
    // Waiting is the stand-in's time passing; none of ours.
    sleep: async (ms, signal) => (signal.throwIfAborted(), void (fake.skew += ms)),
    signal: abort.signal,
    installationId: 7,
    personalInstallationId: null,
    target: "the in-memory stand-in",
    random: () => "t35t",
  };
  return w;
}
