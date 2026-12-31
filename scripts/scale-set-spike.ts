/**
 * The live spike of runner scale sets (011, increment A): the ordered checks L-01 to L-20 of
 * specs/011-scale-sets/evidence/README.md, made from this stack against one organization, with a
 * redacted report. How to run it, step by step: specs/011-scale-sets/evidence/spike-runbook.md.
 *
 *   bun scripts/scale-set-spike.ts --org <organization> --repo <repository> --outside-repo <repository> [--dry-run]
 *   bun scripts/scale-set-spike.ts --cleanup
 *
 * What it promises:
 * - It reads the GitHub App's key as the server does: sealed, from the server's data directory
 *   (`--data-dir` or DATA_DIR), opened with APP_SECRET from the environment. The database is opened
 *   read-only. No key, token or one-job configuration is accepted as an argument, printed, or
 *   written to a file. The one-job configuration goes once into a named pipe.
 * - It creates one runner group and scale sets with throwaway names of their own. It never touches
 *   a runner group, a runner or a registration that a running server uses.
 * - Whatever it created is removed when it ends, however it ends. If it is killed outright,
 *   `--cleanup` removes what the earlier run recorded.
 */
import { Database } from "bun:sqlite";
import { randomBytes } from "crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join, resolve } from "path";
import { createInterface } from "readline";
import { exceedsSafeInteger } from "../shared/bigids";
// GitHub's own runner image, as the runbook names it and as every reported run used: the spike asks about GitHub's
// service, and does not depend on the server's runner image setting or on a release having published one.
import { UNSET_RUNNER_IMAGE as SPIKE_RUNNER_IMAGE } from "../shared/runner-image";
import { holdsSecret, scrubText } from "../shared/scrub";
import { systemClock, type Clock } from "../src/clock";
import { createOctokitGitHub, ORG_RUNNERS_PERMISSION, type GitHubPort } from "../src/github/client";
import { createCredentialStore } from "../src/github/credentials";
import { createScaleSetPort, type JobMessage, type Observation, type ScaleSetMessage, type ScaleSetPlace, type ScaleSetPort, type ScaleSetRefusal, type ScaleSetResult, type ScaleSetSession, type ScaleSetStatistics } from "../src/github/scale-sets";
import { databasePath } from "../src/db/schema";

// ── What is asked of the operator, and how long each wait is ──────────────────

export interface SpikeOptions {
  org: string;
  /** A private repository that goes into the spike's runner group. Name only, or owner/name. */
  repo: string;
  /** A private repository of the same organization that stays out of it. Empty: the boundary is not checked. */
  outsideRepo: string;
  /** Optional (L-11): owner/name of a private repository of a personal account with its own App installation. */
  personalRepo: string;
  /** Optional (L-10): also try several labels. */
  labels: boolean;
  dryRun: boolean;
  yes: boolean;
  cleanupOnly: boolean;
  /** End once the four deciding checks are settled: one job, one runner, about a quarter of an hour. */
  decidingOnly: boolean;
  reportPath: string;
  dataDir: string;
  privateDir: string;
  image: string;
  /** Minutes. */
  waitBoundary: number;
  waitUnclaimed: number;
  waitAssigned: number;
  waitNoListener: number;
  waitDeleted: number;
  waitDeadSession: number;
  /** How long to wait for something the operator starts: a job to be announced, a runner to take it, a job to end. */
  waitOperator: number;
}

export const DEFAULTS: SpikeOptions = {
  org: "",
  repo: "",
  outsideRepo: "",
  personalRepo: "",
  labels: false,
  dryRun: false,
  yes: false,
  cleanupOnly: false,
  decidingOnly: false,
  reportPath: "specs/011-scale-sets/evidence/spike-report.md",
  dataDir: "",
  privateDir: ".scale-set-spike",
  image: SPIKE_RUNNER_IMAGE,
  waitBoundary: 3,
  waitUnclaimed: 5,
  waitAssigned: 20,
  waitNoListener: 3,
  waitDeleted: 3,
  waitDeadSession: 1,
  waitOperator: 10,
};

export const USAGE = `Usage:
  bun scripts/scale-set-spike.ts --org <organization> --repo <repository> --outside-repo <repository> [options]
  bun scripts/scale-set-spike.ts --cleanup [--org <organization>] [--data-dir <dir>]

Needs in the environment, as the server has them: APP_SECRET, and DATA_DIR unless --data-dir is given.

  --org <login>            the organization to try scale sets on (the server's App must be installed there)
  --repo <name>            a private scratch repository of it, which goes into the spike's own runner group
  --outside-repo <name>    a second private repository of it, which stays out: the boundary check (L-13)
  --dry-run                print what would be created and called; touch nothing, contact nobody
  --deciding-only          end once the four deciding checks are settled (one job, one runner; the waits below are not made)
  --yes                    do not ask for confirmation
  --report <path>          where the redacted report goes (default ${DEFAULTS.reportPath})
  --data-dir <dir>         the server's data directory (default: DATA_DIR)
  --private-dir <dir>      where the named pipe and the record of what was created go (default ${DEFAULTS.privateDir}, mode 0700)
  --image <ref>            the runner image named in the printed command (default ${DEFAULTS.image})
  --labels                 optional check L-10: a second scale set with two labels
  --personal-repo <o/n>    optional check L-11: a private repository of a personal account
  --wait-boundary <min>    ${DEFAULTS.waitBoundary}   how long nothing must be announced for the repository outside
  --wait-unclaimed <min>   ${DEFAULTS.waitUnclaimed}   how long the second job is left alone, twice (capacity 0, then 1)
  --wait-assigned <min>    ${DEFAULTS.waitAssigned}  how long the second job is then left without a runner (90 for the full picture)
  --wait-no-listener <min> ${DEFAULTS.waitNoListener}
  --wait-deleted <min>     ${DEFAULTS.waitDeleted}
  --wait-dead-session <min> ${DEFAULTS.waitDeadSession}
  --wait-operator <min>    ${DEFAULTS.waitOperator}  how long to wait for something you start
  --cleanup                remove what an earlier run recorded and did not remove, then stop;
                           with --org and no record, look for runner groups named rm-spike-<random> and remove them
`;

export class UsageError extends Error {}

export function parseArgs(argv: string[], env: Record<string, string | undefined> = {}): SpikeOptions {
  const options: SpikeOptions = { ...DEFAULTS, dataDir: env.DATA_DIR?.trim() ?? "" };
  const flags: Record<string, keyof SpikeOptions> = { "--dry-run": "dryRun", "--yes": "yes", "--cleanup": "cleanupOnly", "--labels": "labels", "--deciding-only": "decidingOnly" };
  const texts: Record<string, keyof SpikeOptions> = { "--org": "org", "--repo": "repo", "--outside-repo": "outsideRepo", "--personal-repo": "personalRepo", "--report": "reportPath", "--data-dir": "dataDir", "--private-dir": "privateDir", "--image": "image" };
  const minutes: Record<string, keyof SpikeOptions> = { "--wait-boundary": "waitBoundary", "--wait-unclaimed": "waitUnclaimed", "--wait-assigned": "waitAssigned", "--wait-no-listener": "waitNoListener", "--wait-deleted": "waitDeleted", "--wait-dead-session": "waitDeadSession", "--wait-operator": "waitOperator" };
  const set = (key: keyof SpikeOptions, value: unknown) => void ((options as unknown as Record<string, unknown>)[key] = value);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") throw new UsageError(USAGE);
    if (flags[arg]) {
      set(flags[arg], true);
      continue;
    }
    const value = argv[++i];
    if (value === undefined || !(texts[arg] || minutes[arg])) throw new UsageError(`Unknown or incomplete option ${JSON.stringify(arg)}.\n\n${USAGE}`);
    if (texts[arg]) set(texts[arg], value);
    else {
      const number = Number(value);
      if (!Number.isFinite(number) || number < 0 || number > 24 * 60) throw new UsageError(`${arg} takes a number of minutes.`);
      set(minutes[arg]!, number);
    }
  }
  if (options.cleanupOnly) return options;
  const name = /^[A-Za-z0-9._-]+$/;
  const bare = (value: string) => (value.startsWith(`${options.org}/`) ? value.slice(options.org.length + 1) : value);
  options.repo = bare(options.repo);
  options.outsideRepo = bare(options.outsideRepo);
  if (!name.test(options.org) || !name.test(options.repo)) throw new UsageError(`--org and --repo are needed.\n\n${USAGE}`);
  if (options.outsideRepo && (!name.test(options.outsideRepo) || options.outsideRepo === options.repo)) throw new UsageError("--outside-repo is another repository of the same organization.");
  if (options.personalRepo && !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(options.personalRepo)) throw new UsageError("--personal-repo is owner/name.");
  if (!/^[A-Za-z0-9._\/:@-]+$/.test(options.image)) throw new UsageError("--image is an image reference.");
  return options;
}

// ── The checks ────────────────────────────────────────────────────────────────

/** `not applicable`: the question cannot be put in the flow GitHub used. It is never a pass. */
export type CheckStatus = "pass" | "fail" | "not determined" | "not applicable" | "not run";

export const CHECKS: ReadonlyArray<{ id: string; decides: boolean; title: string }> = [
  { id: "L-01", decides: true, title: "Permissions and plan: this App obtains an admin connection and creates a scale set in a runner group of its own" },
  { id: "L-02", decides: false, title: "The admin token's lifetime, and that the exchange can be repeated" },
  { id: "L-03", decides: false, title: "Whether the service accepts a plain User-Agent and bodies without the Go encoder's extras" },
  { id: "L-04", decides: false, title: "The magnitude of request ids and run ids" },
  { id: "L-05", decides: true, title: "The long poll from this stack: held, answered 202, over a reused connection and over fresh ones" },
  { id: "L-06", decides: false, title: "What a reported capacity of 0 does to a waiting job" },
  { id: "L-07", decides: false, title: "How a job reaches the scale set: announced to be taken, or assigned directly; and where it is announced, whether it is announced again and can be taken later" },
  { id: "L-08", decides: false, title: "A job assigned to the scale set and given no runner: what GitHub does, and when" },
  { id: "L-09", decides: false, title: "Message ids across sessions, and a new session's first totals" },
  { id: "L-10", decides: false, title: "Several labels: which ways of naming a scale set match (optional)" },
  { id: "L-11", decides: false, title: "A personal account's private repository can have a scale set (optional)" },
  { id: "L-12", decides: false, title: "The runner group id of the Actions service equals the REST id" },
  { id: "L-13", decides: true, title: "The boundary: a job of a repository outside the runner group is never announced" },
  { id: "L-14", decides: false, title: "A second session on one scale set, and how long an abandoned session blocks" },
  { id: "L-15", decides: false, title: "Rate-limit headers of the Actions service, and what the REST allowance was charged" },
  { id: "L-16", decides: false, title: "What a job shows while its scale set has no listener" },
  { id: "L-17", decides: false, title: "What a job shows when it names a scale set that was deleted" },
  { id: "L-18", decides: true, title: "A job on the stock image: the one-job configuration starts a runner that takes one job and is gone" },
  { id: "L-19", decides: false, title: "Whether a message's job id is the REST job id" },
  { id: "L-20", decides: false, title: "Whether a scale set's runner is in the REST runner list" },
];

interface CheckResult {
  status: CheckStatus;
  observed: string[];
}

/** Ends the run early: what follows would mean nothing. Cleanup still happens. */
class SpikeStop extends Error {}

/** Ends the run where it was asked to end (`--deciding-only`). Not a stop: nothing went wrong. */
class SpikeEnd extends Error {}

/** The two ways a job has been seen or read to reach a scale set (research.md R21). */
export type Flow = "assigned-directly" | "available-first";
const FLOW: Record<Flow, string> = {
  "assigned-directly": "was ASSIGNED DIRECTLY (JobAssigned with no JobAvailable before it)",
  "available-first": "was ANNOUNCED FIRST (JobAvailable, to be taken with an acquire call)",
};
/** The protocol's own names of the job messages (`types.go:14-19`): constants, safe to print. */
const TYPE: Record<JobMessage["type"], string> = { available: "JobAvailable", assigned: "JobAssigned", started: "JobStarted", completed: "JobCompleted" };
/** A job has reached the scale set when it is announced or assigned. */
const arrives = (job: JobMessage): boolean => job.type === "available" || job.type === "assigned";
/** A result as GitHub words it, if it is a plain word; never free text. */
const word = (result: string): string => (/^[a-z_]{1,20}$/i.test(result) ? result.toLowerCase() : result === "" ? "(empty)" : "other");
const label = (job: JobMessage): string => `${TYPE[job.type]}${job.type === "completed" ? `(${word(job.result)})` : ""}`;

/** A failure this script words itself, from statuses and failure kinds alone. Only such a message may reach the report or the terminal. */
class SpikeFailure extends Error {}

/**
 * What may be said of an error. One of ours is said as it is; of any other only its kind, because
 * nothing guarantees that a message written elsewhere holds no name, address or credential.
 */
export const describeError = (error: unknown): string =>
  error instanceof SpikeFailure || error instanceof SpikeStop ? error.message : `an unexpected ${error instanceof Error ? error.constructor.name : "error"} (its message is withheld from the report)`;

// ── The operator ──────────────────────────────────────────────────────────────

export type ActionKey =
  | "start-outside"
  | "cancel-outside-start-inside"
  | "run-runner"
  | "start-second"
  | "cancel-second"
  | "start-no-listener"
  | "cancel-waiting"
  | "start-deleted"
  | "cancel-deleted"
  | "start-labels-name"
  | "start-labels-self-hosted"
  | "start-labels-both"
  | "cancel-labels";

export type RunPage = "q" | "f" | "c" | "o";
const RUN_PAGE: Record<RunPage, string> = { q: "queued / waiting for a runner", f: "failed", c: "cancelled", o: "something else" };

export interface Operator {
  say(text: string): void;
  /** Shows what to do and returns when the operator says it is done. */
  act(key: ActionKey, text: string, signal: AbortSignal): Promise<void>;
  /** What the run's page shows: one of four letters, never free text (free text could name things). */
  runPage(key: string, question: string, signal: AbortSignal): Promise<RunPage>;
  confirm(text: string, signal: AbortSignal): Promise<boolean>;
}

/**
 * Hands the one-job configuration to whoever starts the runner, and returns when it was taken.
 * `false`: nobody took it in time. The configuration must reach no output, file or command line.
 */
export type Deliver = (jitConfig: string, context: { image: string; operator: Operator; signal: AbortSignal; waitMs: number }) => Promise<boolean>;

/** What the run created, by id, and the throwaway names it meant to create. No account, repository or person is named. */
export interface Created {
  installationId: number;
  /** The throwaway names, recorded before anything is created under them. */
  names: string[];
  groupId: number | null;
  scaleSets: Array<{ id: number; runnerGroupId: number; personal?: { installationId: number; repositoryId: number } }>;
  sessions: Array<{ scaleSetId: number; sessionId: string }>;
  runners: Array<{ id: number; name: string }>;
}

export interface SideFile {
  read(): Created | null;
  write(created: Created): void;
  clear(): void;
}

export type SpikeRest = Pick<GitHubPort, "installationPermissions" | "listRepos" | "createRunnerGroup" | "deleteRunnerGroup" | "listRunnerGroups" | "listRunners" | "listRunJobs" | "rateOf">;

export interface SpikeDeps {
  rest: SpikeRest;
  /** The port as the server would use it. */
  port: ScaleSetPort;
  /** The same with the plain forms of L-03. */
  plainPort: ScaleSetPort;
  /** Everything both ports saw, in order. */
  observations: Observation[];
  operator: Operator;
  deliver: Deliver;
  sideFile: SideFile;
  clock: Clock;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  signal: AbortSignal;
  /** The installation of the organization, and of the personal account if one was named. */
  installationId: number;
  personalInstallationId: number | null;
  /** `GitHub`, or what stood in for it. Printed on the report's first lines. */
  target: string;
  random?: () => string;
  /** For a test: called as each step begins. */
  onStep?: (step: number) => void | Promise<void>;
}

export interface SpikeOutcome {
  report: string;
  verdict: "GO" | "NO-GO" | "NOT DETERMINED";
  results: Record<string, CheckResult>;
  /** What cleanup could not remove. Empty when nothing is left. */
  left: string[];
  /** How each job reached the scale set; null where no job did. */
  flows: { first: Flow | null; second: Flow | null };
  /** One redacted line for every message delivered and every acquire call made, in order. */
  messages: string[];
}

// ── The plan, for --dry-run and for the confirmation ──────────────────────────

export const WORKFLOW = `name: scale-set-spike
on:
  workflow_dispatch:
    inputs:
      runs_on:
        description: The name the spike script prints
        required: true
jobs:
  spike:
    runs-on: \${{ startsWith(inputs.runs_on, '[') && fromJSON(inputs.runs_on) || inputs.runs_on }}
    timeout-minutes: 5
    steps:
      - run: echo "ran on $RUNNER_NAME ($(uname -m))"
`;

export function plan(options: SpikeOptions): string {
  const early = 5 + options.waitBoundary;
  const later = 2 * options.waitUnclaimed + options.waitAssigned + options.waitNoListener + options.waitDeleted + options.waitDeadSession + 7;
  return [
    `Organization: ${options.org}`,
    `Repository in the spike's runner group: ${options.org}/${options.repo}`,
    options.outsideRepo ? `Repository kept out of it (boundary check): ${options.org}/${options.outsideRepo}` : "No repository outside was named: the boundary (L-13) will NOT be checked, and the verdict cannot be GO.",
    "",
    "It would create, each under a throwaway name rm-spike-<random>:",
    `  1 runner group in ${options.org}, for selected repositories only, public repositories not allowed, holding ${options.org}/${options.repo} alone`,
    "  1 scale set in that group, and for a moment a second one (the plain-request check L-03)",
    options.labels ? "  1 more scale set with two labels (L-10)" : null,
    options.personalRepo ? `  1 scale set on ${options.personalRepo}, removed at once (L-11)` : null,
    "  up to 2 runner registrations (one runs your test job once; one is removed unused)",
    "and remove all of it before it ends.",
    "",
    "It would NOT touch: the runner group Running Man uses, any runner or registration of a running server, any workflow, any setting.",
    "A running server can stay up: the spike has its own group and names, and no workflow of yours names them.",
    "",
    "GitHub permissions it uses (the App's own, through its installation):",
    '  Organization "Self-hosted runners: Read and write" — needed: the registration token of the organization, and the runner group',
    '  Repository "Metadata: Read" — to see that the repositories are private',
    '  Repository "Actions: Read" — to compare one job\'s id (L-19); the check is skipped without it',
    options.personalRepo ? '  Repository "Administration: Read and write" on the personal account\'s repository (L-11)' : null,
    "",
    "Calls, in order: installation token → registration token → admin connection (api.github.com);",
    "then on the Actions service: runner group by name, create/read/delete scale set, create/refresh/delete session,",
    "long poll, acknowledge, one-job configuration, read/remove runner; an acquire call only for a job that is announced as available.",
    "",
    "Order: the deciding checks first. As soon as a job reaches the scale set, announced or assigned directly, one runner is started for it.",
    `Waits built in: about ${Math.round(early)} minutes until the first job is asked for, then one job's run (the deciding checks are settled there);`,
    options.decidingOnly ? "with --deciding-only the run ends there." : `then about ${Math.round(later)} minutes more for a second job that is left without a runner, a job with no listener, and a deleted scale set.`,
    `You start the workflow ${options.decidingOnly ? (options.outsideRepo ? "twice" : "once") : options.outsideRepo ? "five times" : "four times"} and start one runner.`,
    `The report goes to ${options.reportPath}: shapes and timings only, no names, ids, addresses, tokens or configuration.`,
  ]
    .filter((line) => line !== null)
    .join("\n");
}

// ── The run ───────────────────────────────────────────────────────────────────

const describeRefusal = (refusal: ScaleSetRefusal): string =>
  `${refusal.failure} (status ${refusal.status}${refusal.typeName ? `, type name of ${refusal.typeName.length} characters` : ""})`;

/** Digits of an id, whether it is 0, and whether a JavaScript number could hold it. Never the id itself (0 names nothing). */
const magnitude = (id: string): string => `${id.length} digit(s)${id === "0" ? ", the value 0" : ""}, ${exceedsSafeInteger(id) ? "ABOVE 2^53" : "below 2^53"}`;
const totalsOf = (now: ScaleSetStatistics): string => `available ${now.available}, acquired ${now.acquired}, assigned ${now.assigned}, running ${now.running}, registered ${now.registered}, busy ${now.busy}, idle ${now.idle}`;

export async function runSpike(options: SpikeOptions, deps: SpikeDeps): Promise<SpikeOutcome> {
  const { port, plainPort, rest, operator, clock, signal } = deps;
  const ms = (minutes: number) => Math.round(minutes * 60_000);
  const startedAt = clock.now();
  const results: Record<string, CheckResult> = Object.fromEntries(CHECKS.map((check) => [check.id, { status: "not determined" as CheckStatus, observed: [] }]));
  const extras: string[] = [];
  const steps: string[] = [];
  let stopped: string | null = null;

  const note = (id: string, text: string) => void results[id]!.observed.push(text);
  const settle = (id: string, status: CheckStatus, text?: string) => {
    // A failure is never overwritten by a later pass.
    if (results[id]!.status !== "fail") results[id]!.status = status;
    if (text) note(id, text);
    operator.say(`  ${id}: ${status}${text ? ` — ${text}` : ""}`);
  };
  const stop = (reason: string): never => {
    stopped = reason;
    // A stop never hides what did arrive.
    operator.say(`
STOPPING: ${reason}
  Seen until now: ${seenSoFar()}.`);
    throw new SpikeStop(reason);
  };
  const unwrap = <T>(result: ScaleSetResult<T>, what: string): T => {
    if (result.ok) return result.value;
    throw new SpikeFailure(`${what}: ${describeRefusal(result)}`);
  };

  const suffix = (deps.random ?? (() => randomBytes(4).toString("hex")))();
  const name = `rm-spike-${suffix}`;
  const created: Created = deps.sideFile.read() ?? { installationId: deps.installationId, names: [], groupId: null, scaleSets: [], sessions: [], runners: [] };
  const record = () => deps.sideFile.write(created);
  const orgPlace = (groupId: number): ScaleSetPlace => ({ kind: "organization", installationId: deps.installationId, org: options.org, groupId });
  let place = orgPlace(0);

  // ── Listening ───────────────────────────────────────────────────────────────
  let session: ScaleSetSession | null = null;
  let lastMessageId = 0;
  let statistics: ScaleSetStatistics | null = null;
  const pollTimes: number[] = [];
  let stepNumber = 0;
  /** Every job message delivered, with the moment it was read. */
  const timeline: Array<{ at: number; job: JobMessage }> = [];
  /** One redacted line per message entry and per acquire call: what a stop or a report can always show. */
  const messageLog: string[] = [];
  const typeCounts = new Map<string, number>();
  /** Job ids in the order they were first seen: a message is said to be about "job #2", never about a job by its id. */
  const jobsSeen: string[] = [];
  const ordinal = (jobId: string): string => {
    if (!jobId) return "no job id";
    if (!jobsSeen.includes(jobId)) jobsSeen.push(jobId);
    return `job #${jobsSeen.indexOf(jobId) + 1}`;
  };
  const flows: SpikeOutcome["flows"] = { first: null, second: null };
  /** Runner ids the spike itself registered: a message is said to name "the spike's runner" or "another", never a name. */
  const ourRunners = new Set<number>();
  /** While true, every job announced as available is taken at once, as GitHub's own listeners do (`scaler.go:33-44`). */
  let takeAnnounced = false;
  const takes: Array<{ all: boolean; text: string }> = [];
  const offset = () => `+${Math.round((clock.now() - startedAt) / 1000)} s`;

  /** An acquire call, made and written down. Never for the id 0, which names no job. */
  async function take(ids: string[]): Promise<{ all: boolean; text: string }> {
    if (!session) throw new SpikeFailure("No session is open.");
    const taken = await port.acquireJobs(session, ids);
    const all = taken.ok && ids.every((id) => taken.value.includes(id));
    const text = taken.ok ? `${taken.value.length} id(s) returned, ${all ? "all of those asked for" : "NOT all of those asked for"}` : describeRefusal(taken);
    const entry = { all, text };
    takes.push(entry);
    const line = `${offset()}, step ${stepNumber} | acquire call naming ${ids.length} request id(s) | ${text}`;
    messageLog.push(line);
    operator.say(`  ${line}`);
    return entry;
  }

  /** Writes a delivered message down: types, magnitudes, totals and result words. No job, repository or runner is named. */
  function logMessage(message: ScaleSetMessage, capacity: number): void {
    const at = clock.now();
    const head = `${offset()}, step ${stepNumber}, capacity ${capacity} reported | message id of ${String(message.messageId).length} digit(s)`;
    const tail = `totals: ${message.statistics ? totalsOf(message.statistics) : "none in this message"}`;
    const entries = message.jobs.map((job) => {
      timeline.push({ at, job });
      typeCounts.set(label(job), (typeCounts.get(label(job)) ?? 0) + 1);
      const runner = job.type === "started" || job.type === "completed" ? `, runner: ${job.runnerId === 0 && job.runnerName === "" ? "none" : ourRunners.has(job.runnerId) ? "the spike's" : "another"}` : "";
      return `${label(job)}, ${ordinal(job.jobId)}, request id of ${magnitude(job.requestId)}${runner}`;
    });
    if (message.skipped) entries.push(`${message.skipped} entr${message.skipped === 1 ? "y" : "ies"} of a type this release does not know`);
    if (!entries.length) entries.push("no job entry");
    for (const entry of entries) {
      const line = `${head} | ${entry} | ${tail}`;
      messageLog.push(line);
      operator.say(`  message: ${line}`);
    }
  }
  const seenSoFar = (): string =>
    `${timeline.length} job message(s) delivered so far${typeCounts.size ? ` (${[...typeCounts].map(([type, n]) => `${type} × ${n}`).join(", ")})` : ""}; ${takes.length} acquire call(s) made; latest totals: ${statistics ? totalsOf(statistics) : "none"}`;

  async function openSession(scaleSetId: number): Promise<ScaleSetSession> {
    const opened = unwrap(await port.openSession(place, scaleSetId, name), "Opening a session");
    created.sessions.push({ scaleSetId, sessionId: opened.sessionId });
    record();
    session = opened;
    lastMessageId = 0;
    statistics = opened.statistics;
    return opened;
  }
  async function closeSession(): Promise<void> {
    if (!session) return;
    const closing = session;
    session = null;
    unwrap(await port.closeSession(place, closing.scaleSetId, closing.sessionId), "Closing the session");
    created.sessions = created.sessions.filter((entry) => entry.sessionId !== closing.sessionId);
    record();
  }
  /** One poll. Every message is acknowledged once read: the spike keeps no state at GitHub it did not mean to. */
  async function pollOnce(capacity: number, fresh = false): Promise<JobMessage[]> {
    if (!session) throw new SpikeFailure("No session is open.");
    signal.throwIfAborted();
    const before = clock.now();
    const result = await port.nextMessage(session, { lastMessageId, maxCapacity: capacity, signal, freshConnection: fresh });
    signal.throwIfAborted();
    pollTimes.push(clock.now() - before);
    const message = unwrap(result, "A poll");
    if (!message) return [];
    statistics = message.statistics ?? statistics;
    logMessage(message, capacity);
    if (takeAnnounced) {
      const announced = message.jobs.filter((job) => job.type === "available" && job.requestId !== "0").map((job) => job.requestId);
      // Before the message is acknowledged, as the reference does: a failure here leaves the message to come again.
      if (announced.length) await take(announced);
    }
    unwrap(await port.acknowledge(session, message.messageId), "Acknowledging a message");
    lastMessageId = message.messageId;
    return message.jobs;
  }
  /**
   * Polls until `until` says so of a job message, or `untilTotals` of the totals a message brought, or the
   * time is up. Returns every job message seen, with when (seconds from the start of the wait).
   */
  async function listen(durationMs: number, capacity: number, until?: (job: JobMessage) => boolean, untilTotals?: (now: ScaleSetStatistics) => boolean): Promise<Array<{ at: number; job: JobMessage }>> {
    const begin = clock.now();
    const seen: Array<{ at: number; job: JobMessage }> = [];
    let failures = 0;
    while (clock.now() - begin < durationMs) {
      let jobs: JobMessage[];
      try {
        jobs = await pollOnce(capacity);
        failures = 0;
      } catch (error) {
        signal.throwIfAborted();
        if (++failures >= 5) throw error;
        await deps.sleep(5_000, signal);
        continue;
      }
      for (const job of jobs) seen.push({ at: Math.round((clock.now() - begin) / 1000), job });
      if (until && jobs.some(until)) break;
      if (untilTotals && statistics && untilTotals(statistics)) break;
    }
    return seen;
  }
  const kinds = (seen: Array<{ at: number; job: JobMessage }>) => (seen.length ? seen.map(({ at, job }) => `${label(job)} at ${at} s`).join(", ") : "no job message");
  const totals = () => (statistics ? totalsOf(statistics) : "no totals");

  async function step(title: string, run: () => Promise<void>): Promise<void> {
    stepNumber++;
    signal.throwIfAborted();
    await deps.onStep?.(stepNumber);
    operator.say(`\nStep ${stepNumber}: ${title}`);
    const before = clock.now();
    await run();
    steps.push(`${stepNumber}. ${title} — ${Math.round((clock.now() - before) / 1000)} s`);
  }
  /** A step whose failure does not end the run: what it was to settle stays undetermined, with why. */
  async function tolerant(title: string, ids: string[], run: () => Promise<void>): Promise<void> {
    try {
      await step(title, run);
    } catch (error) {
      if (error instanceof SpikeStop || signal.aborted) throw error;
      const why = describeError(error);
      for (const id of ids) if (results[id]!.status === "not determined") note(id, `The step did not finish: ${why}`);
      extras.push(`Step ${stepNumber} ("${title}") did not finish: ${why}. The run went on.`);
      operator.say(`  The step did not finish; going on. (${why})`);
    }
  }

  let interrupted = false;
  let crashed: string | null = null;
  let left: string[] = [];
  try {
    // ── Before anything is created ────────────────────────────────────────────
    let insideId = 0;
    await step("Read what the installation may do, and that both repositories are private", async () => {
      const permissions = await rest.installationPermissions(deps.installationId, { refresh: true });
      if (!permissions.ok) {
        settle("L-01", "fail", `The installation gave no token: ${permissions.failure}.`);
        stop("L-01 failed: GitHub issues no token for this installation.");
        return;
      }
      const level = permissions.value[ORG_RUNNERS_PERMISSION] ?? "none";
      note("L-01", `Organization permission "Self-hosted runners": ${level}. Repository "Administration": ${permissions.value.administration ?? "none"}; "Actions": ${permissions.value.actions ?? "none"}; "Metadata": ${permissions.value.metadata ?? "none"}.`);
      if (level !== "write") {
        settle("L-01", "fail", 'The organization has not granted "Self-hosted runners: Read and write" to the App. Grant it, then run again.');
        stop('L-01 failed: organization permission "Self-hosted runners: Read and write" is not granted.');
      }
      const repos = await rest.listRepos(deps.installationId);
      const find = (repo: string) => repos.find((entry) => entry.fullName.toLowerCase() === `${options.org}/${repo}`.toLowerCase());
      const inside = find(options.repo);
      const outside = options.outsideRepo ? find(options.outsideRepo) : undefined;
      if (!inside || (options.outsideRepo && !outside)) stop("The App's installation cannot see a repository that was named. Nothing was created.");
      // The rule of the product: no scale set call for a repository that is not private.
      if (!inside!.private || (outside && !outside.private)) stop("A repository that was named is public. The spike works with private repositories only. Nothing was created.");
      insideId = inside!.id;
    });

    const restBefore = rest.rateOf(deps.installationId);

    await step("The credential exchange, twice", async () => {
      const first = await port.connect(place, { fresh: true });
      if (!first.ok) {
        settle("L-01", "fail", `The exchange was refused: ${describeRefusal(first)}.`);
        stop("L-01 failed: the credential exchange was refused.");
        return;
      }
      const tries = deps.observations.filter((entry) => entry.call === "runner-registration").length;
      note("L-01", `Registration token and admin connection obtained; the exchange took ${tries} request(s) (more than one: a new registration token was not usable at once).`);
      const lifetime = Math.round((first.value.expiresAt - clock.now()) / 60_000);
      // A token that says it has already ended, or all but: every call would start with a new exchange.
      settle("L-02", lifetime >= 5 ? "pass" : "fail", `The admin token ends ${lifetime} minutes after it is issued${lifetime >= 5 ? "" : ": its stated end cannot be planned with (or this machine's clock is wrong)"}.`);
      const second = await port.connect(place, { fresh: true });
      note("L-02", second.ok ? "A second exchange straight after the first succeeded." : `A second exchange straight after the first was refused: ${describeRefusal(second)}.`);
      if (!second.ok) settle("L-02", "fail");
    });

    let serviceGroupId = 0;
    await step("A runner group of the spike's own, and its id as the Actions service gives it", async () => {
      created.names.push(name);
      record();
      const group = await rest.createRunnerGroup(deps.installationId, options.org, { name, repositoryIds: [insideId] });
      if (!group.ok) {
        settle("L-01", "fail", `GitHub refused to create a runner group (${group.failure}): the plan does not offer runner groups, or the permission is missing.`);
        stop("L-01 failed: no runner group could be created.");
        return;
      }
      created.groupId = group.value.id;
      record();
      place = orgPlace(group.value.id);
      const found = await port.findRunnerGroupId(place, name);
      if (!found.ok || found.value === null) {
        settle("L-12", "fail", found.ok ? "The Actions service knows no runner group of the name REST just created." : `The lookup was refused: ${describeRefusal(found)}.`);
        stop("The Actions service does not show the runner group; a scale set cannot be placed in it.");
        return;
      }
      serviceGroupId = found.value;
      settle("L-12", found.value === group.value.id ? "pass" : "fail", found.value === group.value.id ? "The two ids are equal." : "The two ids DIFFER: a group must be looked up by name on the Actions service, never by its REST id.");
    });

    let scaleSetId = 0;
    await step("Create the scale set, read it back by id and by name", async () => {
      const set = await port.createScaleSet(place, { name, runnerGroupId: serviceGroupId });
      if (!set.ok) {
        settle("L-01", "fail", `Creating a scale set was refused: ${describeRefusal(set)}.`);
        stop("L-01 failed: the scale set could not be created.");
        return;
      }
      scaleSetId = set.value.id;
      created.scaleSets.push({ id: set.value.id, runnerGroupId: serviceGroupId });
      record();
      const byId = await port.getScaleSet(place, set.value.id);
      const byName = await port.findScaleSet(place, serviceGroupId, name);
      const same = byId.ok && byName.ok && byId.value?.id === set.value.id && byName.value?.id === set.value.id;
      note("L-01", `Created with the name as its only label: ${set.value.labels.length} label(s) came back, group as asked: ${set.value.runnerGroupId === serviceGroupId ? "yes" : "NO"}, updates disabled: ${set.value.disableUpdate ? "yes" : "no"}. Read back by id and by name: ${same ? "the same set" : "NOT the same"}.`);
      settle("L-01", same && set.value.runnerGroupId === serviceGroupId ? "pass" : "fail");
      if (results["L-01"]!.status === "fail") stop("L-01 failed: the scale set did not read back as created.");
    });

    await tolerant("The plain forms: a plain User-Agent, no zero createdOn, no nil session id", ["L-03"], async () => {
      const plainName = `${name}-p`;
      created.names.push(plainName);
      record();
      const said: string[] = [];
      const exchange = await plainPort.connect(place, { fresh: true });
      said.push(`exchange with a plain User-Agent: ${exchange.ok ? "accepted" : describeRefusal(exchange)}`);
      const set = exchange.ok ? await plainPort.createScaleSet(place, { name: plainName, runnerGroupId: serviceGroupId }) : null;
      if (set) said.push(`create without createdOn: ${set.ok ? "accepted" : describeRefusal(set)}`);
      let sessionOk: boolean | null = null;
      if (set?.ok) {
        created.scaleSets.push({ id: set.value.id, runnerGroupId: serviceGroupId });
        record();
        const plainSession = await plainPort.openSession(place, set.value.id, plainName);
        sessionOk = plainSession.ok;
        said.push(`session without the nil session id: ${plainSession.ok ? "accepted" : describeRefusal(plainSession)}`);
        if (plainSession.ok) {
          created.sessions.push({ scaleSetId: set.value.id, sessionId: plainSession.value.sessionId });
          record();
          unwrap(await plainPort.closeSession(place, set.value.id, plainSession.value.sessionId), "Closing the plain session");
          created.sessions = created.sessions.filter((entry) => entry.sessionId !== plainSession.value.sessionId);
        }
        unwrap(await port.deleteScaleSet(place, set.value.id), "Deleting the plain scale set");
        created.scaleSets = created.scaleSets.filter((entry) => entry.id !== set.value.id);
        record();
      }
      const all = exchange.ok && set?.ok === true && sessionOk === true;
      settle("L-03", all ? "pass" : "fail", `${said.join("; ")}. ${all ? "The plain forms are accepted." : "The service minds: keep sending the Go client's shapes."}`);
    });

    await step("Open a session, then a second one on purpose", async () => {
      const opened = await openSession(scaleSetId);
      note("L-09", `First session's totals: ${totals()}.`);
      const second = await port.openSession(place, scaleSetId, `${name}-second`);
      if (second.ok) {
        // Not expected. It must not be left behind.
        await port.closeSession(place, scaleSetId, second.value.sessionId);
        settle("L-14", "fail", "A second session on the same scale set was ACCEPTED while the first was open.");
        // The first session's standing is now unknown: open a new one.
        session = null;
        await port.closeSession(place, scaleSetId, opened.sessionId);
        created.sessions = [];
        await openSession(scaleSetId);
      } else {
        note("L-14", `A second session while the first is open: ${describeRefusal(second)}.`);
        if (second.failure !== "conflict") settle("L-14", "fail", "The refusal was not the conflict the design expects.");
      }
    });

    await step("Long poll with nothing queued: three times as they come, then twice on connections of their own", async () => {
      const serviceBefore = deps.observations.length;
      const attempt = async (fresh: boolean, times: number): Promise<{ ok: boolean; text: string }> => {
        const took: number[] = [];
        try {
          for (let i = 0; i < times; i++) {
            const before = clock.now();
            const jobs = await pollOnce(1, fresh);
            took.push(Math.round((clock.now() - before) / 1000));
            if (jobs.length) return { ok: false, text: `a message arrived though nothing was queued (${kinds(jobs.map((job) => ({ at: 0, job })))})` };
          }
          return { ok: true, text: `${times} polls answered "nothing" after ${took.join(", ")} s` };
        } catch (error) {
          signal.throwIfAborted();
          return { ok: false, text: `after ${took.length} good poll(s): ${describeError(error)}` };
        }
      };
      const reused = await attempt(false, 3);
      const fresh = await attempt(true, 2);
      note("L-05", `As they come (the runtime may reuse the connection): ${reused.text}. On connections of their own: ${fresh.text}. The runtime does not say which connection a request used; only the timings are observed.`);
      if (reused.ok && fresh.ok) settle("L-05", "pass", "Held and answered 202 both ways.");
      else if (fresh.ok) settle("L-05", "pass", "Works on a connection per poll only: the server must ask for one each time.");
      else {
        settle("L-05", "fail", "The long poll did not work from this stack in either way.");
        stop("L-05 failed: the long poll cannot be made from this stack as designed. The owner's decision to make the calls from the server is to be revisited.");
      }
      const service = deps.observations.slice(serviceBefore).filter((entry) => entry.host === "actions");
      const rateNames = [...new Set(service.flatMap((entry) => Object.keys(entry.rate)))].sort();
      note("L-15", `Rate-limit headers on ${service.length} Actions service answers: ${rateNames.length ? rateNames.join(", ") : "none"}.`);
    });

    // ── The boundary ──────────────────────────────────────────────────────────
    if (options.outsideRepo) {
      await step(`The boundary: a job from the repository outside must not be announced (${options.waitBoundary} minutes)`, async () => {
        await operator.act("start-outside", `Start the workflow "scale-set-spike" in the repository OUTSIDE the group (${options.org}/${options.outsideRepo}) with runs_on = ${name}`, signal);
        const seen = await listen(ms(options.waitBoundary), 1);
        if (seen.length) {
          const fromOutside = seen.filter(({ job }) => job.repositoryName.toLowerCase() === options.outsideRepo.toLowerCase()).length;
          settle("L-13", "fail", `${seen.length} job message(s) arrived (${kinds(seen)}), ${fromOutside} of them naming the repository outside the group. The runner group does NOT bound this scale set.`);
          stop("L-13 FAILED: a job from a repository outside the runner group reached the scale set. Organization scale sets must not be used.");
        }
        settle("L-13", "pass", `Nothing was announced in ${options.waitBoundary} minutes; totals stayed ${totals()}.`);
      });
    } else {
      note("L-13", "No repository outside the group was named, so the boundary was not checked.");
    }

    // ── A job, and a runner for it at once ────────────────────────────────────
    // The deciding part first: whichever way the job comes, a runner is started for it without delay,
    // as GitHub's own listeners do (they start runners from the totals, never from a message).
    let firstJob: JobMessage | null = null;
    let arrivedAt = 0;
    await step("A job from the repository in the group reaches the scale set", async () => {
      await operator.act("cancel-outside-start-inside", `${options.outsideRepo ? "Cancel that run. Then start" : "Start"} the workflow "scale-set-spike" in ${options.org}/${options.repo} with runs_on = ${name}`, signal);
      // From here until the job has run, every announced job is taken at once, as the reference does.
      takeAnnounced = true;
      const seen = await listen(ms(options.waitOperator), 1, arrives, (now) => now.assigned > 0);
      const first = seen.find(({ job }) => arrives(job));
      const byTotals = !first && statistics !== null && (statistics as ScaleSetStatistics).assigned > 0;
      if (!first && !byTotals) {
        stop(`No job reached the scale set within ${options.waitOperator} minutes of asking: neither JobAvailable nor JobAssigned arrived, and the totals never showed an assigned job. In that time: ${kinds(seen)}; totals ${totals()}. The checks that need a job were not made.`);
      }
      arrivedAt = clock.now();
      firstJob = first?.job ?? null;
      flows.first = first?.job.type === "available" ? "available-first" : "assigned-directly";
      note("L-07", `The first job ${FLOW[flows.first]}${first ? `, ${first.at} s after asking` : " (seen in the totals only: no JobAssigned message was among those delivered)"}; totals ${totals()}.`);
      if (flows.first === "available-first") {
        const taken = takes.at(-1);
        note("L-07", `It was taken at once with an acquire call: ${taken?.all ? "GitHub returned its id" : `NOT taken (${taken?.text ?? "no call was made"})`}.`);
        if (!taken?.all) stop("The job was announced, but the acquire call did not take it. No runner was started; the checks that need a job were not made.");
      } else note("L-07", "No acquire call was made for it: it was assigned without being announced.");
      if (!first) {
        settle("L-04", "not determined", "No job message was delivered, so no id was seen.");
        return void settle("L-19", "not determined", "No job message was delivered, so there was no job id to compare.");
      }
      const job = first.job;
      settle("L-04", "pass", `Request id: ${magnitude(job.requestId)}. Run id: ${magnitude(job.runId)}.${job.requestId === "0" ? " A request id of 0 names no job: nothing can be keyed on it, and an acquire call could not name this job." : ""}`);
      note("L-07", `Its first message carried ${job.requestLabels.length} label(s); queue time present: ${job.queuedAt !== null ? "yes" : "no"}; scale set assign time present: ${job.assignedAt !== null ? "yes" : "no"}.`);
      const sameRepo = job.repositoryName.toLowerCase() === options.repo.toLowerCase() && job.ownerName.toLowerCase() === options.org.toLowerCase();
      extras.push(`The first job's message names its owner and repository: ${sameRepo ? "the ones asked for" : "NOT the ones asked for"}.`);
      if (job.runId === "0") return void settle("L-19", "not determined", "The message carries no run id, so REST could not be asked for the run's jobs.");
      if (exceedsSafeInteger(job.runId)) return void settle("L-19", "not determined", "The run id is above 2^53; the REST call this release has cannot ask for it.");
      const jobs = await rest.listRunJobs(`${options.org}/${options.repo}`, Number(job.runId), deps.installationId);
      if (!jobs.ok) return void settle("L-19", "not determined", `REST would not list the run's jobs (${jobs.failure}); the App may lack "Actions: Read".`);
      const equal = jobs.value.some((entry) => String(entry.id) === job.jobId);
      settle("L-19", "pass", `The message's job id is ${/^\d+$/.test(job.jobId) ? "a number" : "not a number"} (${job.jobId.length} characters); REST lists ${jobs.value.length} job(s) for the run; ${equal ? "one has the SAME id" : "NONE has that id"}.`);
    });

    // ── A runner ──────────────────────────────────────────────────────────────
    let runnerId = 0;
    await step("A one-job configuration at once, and a runner started from it on the stock image", async () => {
      const restRateBefore = rest.rateOf(deps.installationId);
      const runnerName = `${name}-1`;
      created.names.push(runnerName);
      record();
      const registration = await port.generateScaleSetJitConfig(place, scaleSetId, { name: runnerName });
      if (!registration.ok) {
        settle("L-18", "fail", `No one-job configuration was given: ${describeRefusal(registration)}.`);
        stop("L-18 failed: GitHub gave no one-job configuration for the scale set.");
        return;
      }
      runnerId = registration.value.runnerId;
      ourRunners.add(runnerId);
      created.runners.push({ id: runnerId, name: runnerName });
      record();
      note("L-18", `One-job configuration received ${Math.round((clock.now() - arrivedAt) / 1000)} s after the job reached the scale set: ${registration.value.jitConfig.length} characters (not shown, not stored). It belongs to the scale set, not to a job: GitHub gives the runner whichever job of the set waits.`);
      const read = await port.getScaleSetRunner(place, runnerId);
      note("L-20", `Read back through the Actions service before it started: ${read.ok ? (read.value ? "there" : "not there") : describeRefusal(read)}.`);
      try {
        const listed = await rest.listRunners(place);
        settle("L-20", "pass", `The REST list of the runner group holds ${listed.length} runner(s); the scale set's runner is ${listed.some((runner) => runner.id === runnerId || runner.name === runnerName) ? "IN it" : "NOT in it"}.`);
      } catch {
        settle("L-20", "not determined", "REST would not list the group's runners.");
      }
      const restRateAfter = rest.rateOf(deps.installationId);
      if (restRateBefore?.remaining != null && restRateAfter?.remaining != null) {
        note("L-15", `Around the one-job configuration, the REST allowance went down by ${restRateBefore.remaining - restRateAfter.remaining} (one REST listing was made in between).`);
      }
      const taken = await deps.deliver(registration.value.jitConfig, { image: options.image, operator, signal, waitMs: ms(options.waitOperator) });
      if (!taken) {
        settle("L-18", "not determined", "Nobody read the one-job configuration in time, so no runner was started.");
        stop("No runner was started; the job was not run.");
      }
    });

    await step("The job starts and ends on that runner; the runner is gone afterwards", async () => {
      const runnerName = `${name}-1`;
      const before = timeline.length;
      const waiting = await listen(ms(options.waitOperator), 1, (job) => job.type === "started");
      const at = waiting.findIndex(({ job }) => job.type === "started");
      const start = at >= 0 ? waiting[at]!.job : null;
      // While the runner was on its way GitHub may have taken the assignment back; the runner then takes the job when it comes again.
      const backs = waiting.slice(0, at >= 0 ? at : undefined).filter(({ job }) => job.type === "completed").length;
      if (backs) note("L-08", `The first job, while its runner was being started: assignment taken back ${backs} time(s) before the runner took it (${kinds(waiting)}).`);
      if (!start || start.type !== "started") {
        settle("L-18", "fail", `No job started within ${options.waitOperator} minutes of the configuration being read (${kinds(waiting)}; totals ${totals()}).`);
        stop("L-18 failed: the runner did not take the job.");
        return;
      }
      const isEnd = (job: JobMessage) => job.type === "completed" && job.runnerId === start.runnerId;
      const end = waiting.slice(at + 1).find(({ job }) => isEnd(job))?.job ?? (await listen(ms(options.waitOperator), 1, isEnd)).find(({ job }) => isEnd(job))?.job;
      const ours = start.runnerName === runnerName && start.runnerId === runnerId;
      const result = end?.type === "completed" ? end.result : "";
      const minutes = end && end.finishedAt !== null && end.runnerAssignedAt !== null ? `${Math.round((end.finishedAt - end.runnerAssignedAt) / 1000)} s from runner assignment to finish` : "times not usable for minutes";
      const sameRequest = firstJob === null ? "unknown (no first message)" : start.requestId !== (firstJob as JobMessage).requestId ? "no" : start.requestId === "0" ? "both are 0, which says nothing" : "yes";
      note("L-18", `Started ${Math.round((clock.now() - arrivedAt) / 1000)} s after the job reached the scale set, on ${ours ? "the runner the configuration registered" : "ANOTHER runner"}; request id equal to the first message's: ${sameRequest}; taken back before it started: ${backs} time(s). Ended: ${end ? `result ${word(result)}, ${minutes}` : "no completion arrived"}. Totals ${totals()}. Messages since the runner was asked for: ${timeline.length - before}.`);
      const gone = await port.getScaleSetRunner(place, runnerId);
      const isGone = gone.ok && gone.value === null;
      note("L-18", `After the job the runner's registration is ${isGone ? "gone" : gone.ok ? "STILL THERE" : `unknown (${describeRefusal(gone)})`}.`);
      if (isGone) created.runners = created.runners.filter((runner) => runner.id !== runnerId);
      record();
      settle("L-18", ours && result.toLowerCase() === "succeeded" && isGone ? "pass" : "fail");
      if (results["L-18"]!.status === "fail") stop("L-18 failed: the job did not run to success on the stock image as one job on one runner that is then gone.");
    });
    takeAnnounced = false;

    {
      const deciding = CHECKS.filter((check) => check.decides);
      const passed = deciding.every((check) => results[check.id]!.status === "pass");
      operator.say(`\nThe deciding checks are settled: ${deciding.map((check) => `${check.id} ${results[check.id]!.status}`).join(", ")}.${passed ? " That is a GO so far." : ""} What follows tunes the next increment and decides nothing; Ctrl-C from here on still removes everything and writes the report.`);
    }
    if (options.decidingOnly) {
      for (const check of CHECKS) if (results[check.id]!.status === "not determined" && !results[check.id]!.observed.length) settle(check.id, "not run", "Not made: the run was asked for the deciding checks only (--deciding-only).");
      throw new SpikeEnd();
    }

    // ── A second job, left alone ──────────────────────────────────────────────
    // What GitHub does with a job nobody serves. It is the same question in both flows; only the
    // part about leaving a job untaken and taking it late needs a job that was announced.
    let secondSince = 0;
    await tolerant(`A second job, left alone: ${options.waitUnclaimed} minutes reporting capacity 0, then ${options.waitUnclaimed} reporting 1`, ["L-06", "L-07"], async () => {
      // A capacity of 0 is reported before the job exists, so that GitHub cannot go by the 1 of the earlier polls.
      await pollOnce(0);
      secondSince = clock.now();
      await operator.act("start-second", `Start the workflow in ${options.org}/${options.repo} again with runs_on = ${name}. This job gets NO runner on purpose and is cancelled later`, signal);
      const zero = await listen(ms(options.waitUnclaimed), 0);
      const zeroTotals = totals();
      const one = await listen(ms(options.waitUnclaimed), 1);
      const both = [...zero, ...one];
      const arrival = both.find(({ job }) => arrives(job))?.job ?? null;
      const underZero = zero.some(({ job }) => arrives(job));
      settle(
        "L-06",
        arrival ? "pass" : "not determined",
        `With capacity 0 for ${options.waitUnclaimed} minutes: ${kinds(zero)}; totals ${zeroTotals}. Then with capacity 1 for ${options.waitUnclaimed} minutes: ${kinds(one)}; totals ${totals()}. ${
          !arrival
            ? "The job reached the scale set in neither window, so nothing can be said."
            : underZero
              ? `The job reached the scale set WHILE capacity 0 was reported (${TYPE[zero.find(({ job }) => arrives(job))!.job.type]}).`
              : `Nothing of the job was visible while capacity 0 was reported, in messages or totals; it came once capacity 1 was reported (${TYPE[arrival.type]}).`
        }`
      );
      if (!arrival) settle("L-07", "not determined", "The second job never reached the scale set, so leaving it untaken and taking it late could not be tried.");
      else if (arrival.type === "assigned") {
        flows.second = "assigned-directly";
        settle("L-07", "not applicable", "NOT APPLICABLE IN THIS FLOW: the second job was assigned directly. It was never announced, so there was nothing to leave untaken and nothing to take late.");
        if (arrival.requestId === "0") note("L-07", "Its request id is 0: an acquire call would have nothing to name, and none was made.");
        else note("L-07", `An acquire call naming the job that was already assigned answered: ${(await take([arrival.requestId])).text}.`);
      } else {
        flows.second = "available-first";
        const again = both.filter(({ job }) => job.type === "available").length - 1;
        note("L-07", `The second job ${FLOW["available-first"]} and was left untaken for about ${2 * options.waitUnclaimed} minutes after its message was acknowledged: announced again ${again} time(s); assigned by itself meanwhile: ${both.some(({ job }) => job.type === "assigned" || job.type === "started") ? "YES" : "no"}.`);
        const taken = await take([arrival.requestId]);
        const seen = taken.all ? await listen(ms(2), 1, (job) => job.type === "assigned") : [];
        settle("L-07", taken.all ? "pass" : "fail", taken.all ? `Taken about ${2 * options.waitUnclaimed} minutes after it was announced: GitHub returned its id; then ${kinds(seen)}; totals ${totals()}.` : `A late take answered ${taken.text}: jobs must be taken when announced.`);
      }
      const page = await operator.runPage("second", "What does the run's page show for the job now?", signal);
      note("L-16", `With a listener connected and no runner for the job: ${RUN_PAGE[page]}.`);
    });

    await tolerant(`The second job gets no runner for ${options.waitAssigned} more minutes`, ["L-08"], async () => {
      await listen(ms(options.waitAssigned), 1);
      const since = timeline.filter((entry) => entry.at >= secondSince);
      const assigned = since.find(({ job }) => job.type === "assigned");
      if (!assigned) return void settle("L-08", "not determined", `The second job was never assigned to the scale set (${since.length} message(s) in all; totals ${totals()}), so there was no assignment for GitHub to take back.`);
      const after = since.filter((entry) => entry.at >= assigned.at);
      const backs = after.filter(({ job }) => job.type === "completed").length;
      const watched = Math.round((clock.now() - assigned.at) / 60_000);
      const told = after.map(({ at, job }) => `${label(job)} at ${Math.round((at - assigned.at) / 1000)} s`).join(", ");
      if (backs) settle("L-08", "pass", `Counted from its assignment and watched for ${watched} minutes with no runner: ${told}; assignment taken back ${backs} time(s); totals ${totals()}.`);
      else settle("L-08", "not determined", `Assigned and watched for ${watched} minutes with no runner: ${told}; nothing was taken back; totals ${totals()}. Run again with a longer --wait-assigned for the full picture.`);
    });

    await tolerant("The second job is cancelled", [], async () => {
      await operator.act("cancel-second", "Cancel the run that is waiting (the second job)", signal);
      const seen = await listen(ms(2), 1, (job) => job.type === "completed");
      extras.push(`Cancelling a job that reached the scale set and has no runner sends: ${kinds(seen)}; totals afterwards ${totals()}.`);
    });

    // ── No listener, new sessions ─────────────────────────────────────────────
    const lastOfFirstSession = lastMessageId;
    await tolerant(`Nobody listens for ${options.waitNoListener} minutes while a job waits`, ["L-16", "L-09"], async () => {
      await closeSession();
      await operator.act("start-no-listener", `Start the workflow in ${options.org}/${options.repo} again with runs_on = ${name}`, signal);
      await deps.sleep(ms(options.waitNoListener), signal);
      const page = await operator.runPage("no-listener", "What does the run's page show for the job now?", signal);
      settle("L-16", page === "q" ? "pass" : "fail", `With the scale set in place and no listener for ${options.waitNoListener} minutes: ${RUN_PAGE[page]}.${page === "q" ? "" : " A job does NOT simply wait while the server is away."}`);
      await openSession(scaleSetId);
      const first = totals();
      const seen = await listen(ms(2), 1, arrives);
      const digits = (id: number) => `${String(id).length} digit(s)`;
      settle(
        "L-09",
        lastMessageId ? "pass" : "not determined",
        `Last message id of the earlier session: ${digits(lastOfFirstSession)}. First message id of the new session: ${lastMessageId ? digits(lastMessageId) : "none arrived"} — ids ${lastMessageId > lastOfFirstSession ? "CONTINUE" : lastMessageId ? "START AGAIN" : "unknown"} across sessions. The new session's first totals: ${first}. The job that waited while nobody listened: ${seen.some(({ job }) => arrives(job)) ? `reached the new session within 2 minutes (${kinds(seen)})` : `did NOT reach the new session within 2 minutes (${kinds(seen)}); totals ${totals()}`}.`
      );
    });

    await tolerant("A registration that is never used is removed; the waiting job is cancelled", [], async () => {
      const spareName = `${name}-2`;
      created.names.push(spareName);
      record();
      const spare = unwrap(await port.generateScaleSetJitConfig(place, scaleSetId, { name: spareName }), "A second one-job configuration");
      created.runners.push({ id: spare.runnerId, name: spareName });
      record();
      const removed = await port.removeScaleSetRunner(place, spare.runnerId);
      if (removed.ok && removed.value === "removed") created.runners = created.runners.filter((runner) => runner.id !== spare.runnerId);
      record();
      extras.push(`Removing a registration no runner ever used: ${removed.ok ? removed.value : describeRefusal(removed)}.`);
      await operator.act("cancel-waiting", "Cancel the run that is waiting", signal);
      const seen = await listen(ms(2), 1, (job) => job.type === "completed");
      extras.push(`A waiting job that is cancelled sends: ${kinds(seen)}; totals afterwards ${totals()}.`);
    });

    await tolerant(`A session that is not closed, ${options.waitDeadSession} minute(s) on`, ["L-14"], async () => {
      const dead = session;
      if (!dead) throw new SpikeFailure("No session is open.");
      port.abandonSession(dead);
      session = null;
      await deps.sleep(ms(options.waitDeadSession), signal);
      const next = await port.openSession(place, scaleSetId, name);
      if (next.ok) {
        created.sessions = [{ scaleSetId, sessionId: next.value.sessionId }];
        record();
        session = next.value;
        lastMessageId = 0;
        settle("L-14", "pass", `${options.waitDeadSession} minute(s) after a session was abandoned, a new one was accepted without closing the old.`);
      } else {
        unwrap(await port.closeSession(place, scaleSetId, dead.sessionId), "Closing the abandoned session by its id");
        created.sessions = [];
        await openSession(scaleSetId);
        settle("L-14", "pass", `${options.waitDeadSession} minute(s) after a session was abandoned, a new one was still refused (${describeRefusal(next)}); closing the abandoned one by its remembered id let a new one open at once.`);
      }
    });

    await tolerant(`The scale set is deleted; a job names it for ${options.waitDeleted} minutes`, ["L-17"], async () => {
      await closeSession();
      unwrap(await port.deleteScaleSet(place, scaleSetId), "Deleting the scale set");
      created.scaleSets = created.scaleSets.filter((entry) => entry.id !== scaleSetId);
      record();
      await operator.act("start-deleted", `Start the workflow in ${options.org}/${options.repo} once more with runs_on = ${name} (the scale set no longer exists)`, signal);
      await deps.sleep(ms(options.waitDeleted), signal);
      const page = await operator.runPage("deleted", "What does the run's page show for the job now?", signal);
      settle("L-17", "pass", `${options.waitDeleted} minutes after naming a scale set that was deleted: ${RUN_PAGE[page]}.`);
      await operator.act("cancel-deleted", "Cancel that run", signal);
    });

    // ── Optional ──────────────────────────────────────────────────────────────
    if (options.labels) {
      await tolerant("Several labels (optional)", ["L-10"], async () => {
        const labelName = `${name}-l`;
        created.names.push(labelName);
        record();
        const set = unwrap(await port.createScaleSet(place, { name: labelName, runnerGroupId: serviceGroupId, labels: [labelName, "linux"] }), "Creating a scale set with two labels");
        created.scaleSets.push({ id: set.id, runnerGroupId: serviceGroupId });
        record();
        await openSession(set.id);
        const said: string[] = [`created with ${set.labels.length} labels`];
        const tries: Array<[ActionKey, string, string]> = [
          ["start-labels-name", labelName, "the name alone"],
          ["start-labels-self-hosted", `["self-hosted","${labelName}"]`, "self-hosted and the name"],
          ["start-labels-both", `["${labelName}","linux"]`, "both labels"],
        ];
        for (const [key, value, what] of tries) {
          await operator.act(key, `Start the workflow in ${options.org}/${options.repo} with runs_on = ${value}`, signal);
          // A capacity above the number of tries: a job of an earlier try that sits assigned must not hide the next.
          const seen = await listen(ms(options.waitBoundary), 10, arrives);
          const reached = seen.find(({ job }) => arrives(job))?.job;
          said.push(`${what}: ${reached ? `REACHED THE SCALE SET (${TYPE[reached.type]})` : `nothing reached it in ${options.waitBoundary} minutes`}`);
        }
        settle("L-10", "pass", `${said.join("; ")}.`);
        await operator.act("cancel-labels", "Cancel the runs you just started", signal);
        await closeSession();
        unwrap(await port.deleteScaleSet(place, set.id), "Deleting the scale set with two labels");
        created.scaleSets = created.scaleSets.filter((entry) => entry.id !== set.id);
        record();
      });
    } else settle("L-10", "not run", "Optional; run with --labels.");

    if (options.personalRepo && deps.personalInstallationId !== null) {
      await tolerant("A personal account's private repository (optional)", ["L-11"], async () => {
        const personalInstallation = deps.personalInstallationId!;
        const repo = (await rest.listRepos(personalInstallation)).find((entry) => entry.fullName.toLowerCase() === options.personalRepo.toLowerCase());
        if (!repo || !repo.private) return void settle("L-11", "not determined", "That installation cannot see the repository, or it is public. Nothing was created.");
        const personal: ScaleSetPlace = { kind: "repository", installationId: personalInstallation, repoFullName: repo.fullName };
        const personalName = `${name}-u`;
        created.names.push(personalName);
        record();
        const set = await port.createScaleSet(personal, { name: personalName, runnerGroupId: 1 });
        if (!set.ok) return void settle("L-11", "fail", `Creating a scale set on a personal account's repository was refused: ${describeRefusal(set)}. Such accounts stay on the earlier registration.`);
        created.scaleSets.push({ id: set.value.id, runnerGroupId: 1, personal: { installationId: personalInstallation, repositoryId: repo.id } });
        record();
        const opened = await port.openSession(personal, set.value.id, personalName);
        if (opened.ok) await port.closeSession(personal, set.value.id, opened.value.sessionId);
        unwrap(await port.deleteScaleSet(personal, set.value.id), "Deleting the personal scale set");
        created.scaleSets = created.scaleSets.filter((entry) => entry.id !== set.value.id);
        record();
        settle("L-11", opened.ok ? "pass" : "fail", `A scale set was created in the repository's default group; a session ${opened.ok ? "opened" : `was refused: ${describeRefusal(opened)}`}. No job was run there.`);
      });
    } else settle("L-11", "not run", "Optional; run with --personal-repo.");

    const restAfter = rest.rateOf(deps.installationId);
    if (restBefore?.remaining != null && restAfter?.remaining != null) {
      const polls = deps.observations.filter((entry) => entry.call === "get-message").length;
      const restCalls = deps.observations.filter((entry) => entry.host === "rest").length;
      settle("L-15", "pass", `Over the whole run the installation's REST allowance went down by ${restBefore.remaining - restAfter.remaining} (same reset window: ${restBefore.resetAt === restAfter.resetAt ? "yes" : "no"}), while the spike made ${polls} polls and ${deps.observations.filter((entry) => entry.host === "actions").length} Actions service requests in all, ${restCalls} REST requests for the credential exchange, and a handful of REST reads. A running server on the same installation spends from the same allowance.`);
    } else settle("L-15", "not determined", "The REST allowance could not be read before and after.");
  } catch (error) {
    if (signal.aborted) interrupted = true;
    else if (!(error instanceof SpikeStop) && !(error instanceof SpikeEnd)) crashed = describeError(error);
  } finally {
    left = await cleanup(created, { ...deps, operator, org: options.org });
    if (left.length === 0) deps.sideFile.clear();
    else deps.sideFile.write(created);
  }

  // ── The verdict and the report ────────────────────────────────────────────────
  const deciding = CHECKS.filter((check) => check.decides);
  const failed = deciding.filter((check) => results[check.id]!.status === "fail").map((check) => check.id);
  const open = deciding.filter((check) => results[check.id]!.status !== "pass" && results[check.id]!.status !== "fail").map((check) => check.id);
  const verdict: SpikeOutcome["verdict"] = failed.length ? "NO-GO" : open.length ? "NOT DETERMINED" : "GO";
  const count = (status: CheckStatus) => CHECKS.filter((check) => results[check.id]!.status === status).length;
  const why =
    verdict === "GO"
      ? `the four deciding checks passed (${deciding.map((check) => check.id).join(", ")})`
      : verdict === "NO-GO"
        ? `${failed.join(", ")} failed`
        : `${open.join(", ")} not determined${interrupted ? "; the run was interrupted" : crashed ? "; the run ended on an error" : ""}`;
  const real = deps.target === "GitHub";
  const lines: string[] = [
    `VERDICT${real ? "" : ` (AGAINST ${deps.target.toUpperCase()} — NOT AN OBSERVATION OF GITHUB)`}: ${verdict} — ${why}. ${count("pass")} of ${CHECKS.length} passed, ${count("fail")} failed, ${count("not determined")} not determined, ${count("not applicable")} not applicable in this flow, ${count("not run")} not run.`,
    "",
    `# Scale set spike report`,
    "",
    real ? "Made against GitHub." : `**Produced against ${deps.target}, which is written from the same reading of GitHub's client as the code under test. It shows that the script and the calls hold together. It observes nothing about GitHub.**`,
    "",
    `- Started: ${new Date(startedAt).toISOString()}; lasted ${Math.round((clock.now() - startedAt) / 60_000)} minutes.`,
    "- What was tested: one organization (`<org>`), one private repository in the spike's own runner group (`<repo-in-group>`)" + (options.outsideRepo ? ", one private repository outside it (`<repo-outside>`)" : "") + ".",
    "- Client: `actions/scaleset` read at commit `8acc0ce`; requests built by `shared/scale-set-wire.ts`.",
    `- How the first job reached the scale set: ${flows.first ? `it ${FLOW[flows.first]}; ${flows.first === "assigned-directly" ? "no acquire call was made for it" : "it was taken at once with an acquire call"}` : "no job reached it"}.`,
    `- How the second job reached it: ${flows.second ? `it ${FLOW[flows.second]}` : "no second job reached it, or that part was not made"}.`,
    `- Messages: ${seenSoFar().replace(" so far", "")}; ${jobsSeen.length} different job id(s) among them. Each is listed under "Messages" below.`,
    stopped ? `- **Stopped early:** ${stopped}` : null,
    interrupted ? "- **Interrupted** before the end; what follows is what had been observed." : null,
    crashed ? `- **Ended on an error:** ${crashed}` : null,
    `- Cleanup: ${left.length ? `**NOT COMPLETE** — ${left.join("; ")}. Run \`bun scripts/scale-set-spike.ts --cleanup\`.` : "everything the run created was removed."}`,
    "",
    "This report holds shapes, counts, timings, the protocol's own message type names and result words. It holds no account, repository, person or host name, no id that identifies them, no address, no token and no one-job configuration.",
    "",
    "## Checks",
    "",
    "Deciding checks are marked **[GO/NO-GO]**.",
    "",
  ].filter((line): line is string => line !== null);
  for (const check of CHECKS) {
    const result = results[check.id]!;
    lines.push(`### ${check.id}${check.decides ? " **[GO/NO-GO]**" : ""} — ${result.status.toUpperCase()}`, "", check.title + ".", "");
    for (const observed of result.observed) lines.push(`- ${observed}`);
    if (!result.observed.length) lines.push("- Nothing was observed.");
    lines.push("");
  }
  if (extras.length) lines.push("## Also observed", "", ...extras.map((extra) => `- ${extra}`), "");
  lines.push(
    "## Messages",
    "",
    "Every message the scale set's queue delivered and every acquire call made, in order: seconds from the start of the run, the step, the capacity that poll reported, how many digits the message id has, the type, which job of this run it is about (numbered in the order their job ids were first seen: the same number means the same job id), how many digits the request id has (and whether it is 0), the result word, whether a runner is named, and the totals that came with it. Where one message held several entries, each has a line. No job, repository or runner is named.",
    "",
    ...(messageLog.length ? messageLog.map((line) => `- ${line}`) : ["- No message was delivered and no acquire call was made."]),
    ""
  );
  lines.push("## Steps", "", ...steps.map((entry) => `- ${entry}`), "");
  if (pollTimes.length) {
    const sorted = [...pollTimes].sort((a, b) => a - b);
    lines.push(`Polls: ${pollTimes.length}; shortest ${Math.round(sorted[0]! / 1000)} s, median ${Math.round(sorted[Math.floor(sorted.length / 2)]! / 1000)} s, longest ${Math.round(sorted.at(-1)! / 1000)} s.`, "");
  }
  lines.push("## Calls", "", "Every kind of request made, with what came back: statuses, header names, and the shape of the body (member names and types; never a value).", "");
  lines.push(...callTable(deps.observations));
  const names: Array<[string, string]> = [
    [options.personalRepo, "<personal-repo>"],
    [`${options.org}/${options.outsideRepo}`, "<org>/<repo-outside>"],
    [`${options.org}/${options.repo}`, "<org>/<repo-in-group>"],
    [options.outsideRepo, "<repo-outside>"],
    [options.repo, "<repo-in-group>"],
    [options.org, "<org>"],
    [name, "<throwaway-name>"],
  ];
  return { report: redact(lines.join("\n"), names), verdict, results, left, flows, messages: messageLog };
}

const NAMED = /"(name|ownerName|repositoryName|runnerName|runnerGroupName|jobWorkflowRef|jobDisplayName|url|messageQueueUrl|runnerJitConfigUrl|acquireJobUrl|message)":"string \(\d+\)"/g;

/** One section per kind of call. Built from descriptions only: the port never hands out a value. */
function callTable(observations: Observation[]): string[] {
  const byCall = new Map<string, Observation[]>();
  for (const observation of observations) byCall.set(observation.call, [...(byCall.get(observation.call) ?? []), observation]);
  const lines: string[] = [];
  for (const [call, list] of byCall) {
    const first = list[0]!;
    const statuses = new Map<number, number>();
    for (const entry of list) statuses.set(entry.status, (statuses.get(entry.status) ?? 0) + 1);
    const times = list.map((entry) => entry.ms).sort((a, b) => a - b);
    const headers = [...new Set(list.flatMap((entry) => entry.headerNames))].sort();
    lines.push(`### ${call}`, "");
    lines.push(`- \`${first.method} ${first.shape}\` on ${first.host === "rest" ? "the REST API" : "the Actions service"}; ${list.length} request(s), ${list.filter((entry) => entry.attempt > 0).length} of them repeats.`);
    lines.push(`- Statuses: ${[...statuses].map(([status, n]) => `${status === 0 ? "no answer" : status} × ${n}`).join(", ")}. Time: ${times[0]}–${times.at(-1)} ms.`);
    lines.push(`- Header names: ${headers.length ? headers.join(", ") : "none"}.`);
    const shapes = new Map<string, number>();
    for (const entry of list) {
      // How long a name or an address is says a little about whose it is: only that it is a string is kept.
      const key = `${entry.status}: ${JSON.stringify(entry.bodyShape).replace(NAMED, '"$1":"string"')}`;
      shapes.set(key, (shapes.get(key) ?? 0) + 1);
    }
    for (const shape of [...shapes.keys()].slice(0, 4)) lines.push(`- Body at ${shape}`);
    lines.push("");
  }
  return lines;
}

/**
 * The last line of defence for the report: names that were given on the command line become
 * placeholders, anything that looks like a credential is masked, and a line that still looks like
 * one is withheld whole.
 */
export function redact(text: string, names: Array<[string, string]>): string {
  let out = text;
  for (const [value, placeholder] of names) {
    if (!value || value.length < 2) continue;
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`, "gi"), placeholder);
  }
  return scrubText(out)
    .split("\n")
    .map((line) => (holdsSecret(line) ? "[line withheld: it looked like a credential]" : line))
    .join("\n");
}

// ── Cleanup ───────────────────────────────────────────────────────────────────

/**
 * Removes what a run created or meant to create: sessions, runners that run no job, scale sets, the
 * runner group. Safe to repeat. Returns what could not be removed; empty when nothing is left.
 * It looks for the throwaway names as well as the recorded ids, because a run that was killed may
 * have created something a moment before it could record the id.
 */
export async function cleanup(created: Created, deps: Pick<SpikeDeps, "rest" | "port"> & { operator: Pick<Operator, "say">; org: string }): Promise<string[]> {
  const { port, rest, operator } = deps;
  const left: string[] = [];
  const say = (text: string) => operator.say(`  cleanup: ${text}`);
  if (!created.names.length && created.groupId === null && !created.scaleSets.length) return left;

  // The group, by its recorded id or by the throwaway name it was to have.
  if (created.groupId === null && created.names.length && deps.org) {
    const groups = await rest.listRunnerGroups(created.installationId, deps.org).catch(() => null);
    const found = groups?.ok ? groups.value.find((group) => created.names.includes(group.name)) : undefined;
    if (found) created.groupId = found.id;
  }
  const place: ScaleSetPlace | null = created.groupId !== null && deps.org ? { kind: "organization", installationId: created.installationId, org: deps.org, groupId: created.groupId } : null;

  if (place) {
    // Scale sets under a throwaway name that were created and not recorded.
    const serviceGroup = await port.findRunnerGroupId(place, created.names[0] ?? "");
    if (serviceGroup.ok && serviceGroup.value !== null) {
      for (const name of created.names) {
        const found = await port.findScaleSet(place, serviceGroup.value, name);
        if (found.ok && found.value && !created.scaleSets.some((entry) => entry.id === found.value!.id)) created.scaleSets.push({ id: found.value.id, runnerGroupId: serviceGroup.value });
      }
    }
    for (const name of created.names) {
      const found = await port.findScaleSetRunner(place, name);
      if (found.ok && found.value && !created.runners.some((runner) => runner.id === found.value!.id)) created.runners.push({ id: found.value.id, name });
    }
  }

  const placeOf = async (set: Created["scaleSets"][number]): Promise<ScaleSetPlace | null> => {
    if (!set.personal) return place;
    const repo = (await rest.listRepos(set.personal.installationId).catch(() => [])).find((entry) => entry.id === set.personal!.repositoryId);
    return repo ? { kind: "repository", installationId: set.personal.installationId, repoFullName: repo.fullName } : null;
  };

  for (const entry of [...created.sessions]) {
    const result = place ? await port.closeSession(place, entry.scaleSetId, entry.sessionId) : null;
    if (result?.ok) {
      created.sessions = created.sessions.filter((other) => other.sessionId !== entry.sessionId);
      say("a session was closed");
    } else left.push("a session could not be closed");
  }
  for (const runner of [...created.runners]) {
    const result = place ? await port.removeScaleSetRunner(place, runner.id) : null;
    if (result?.ok && result.value === "removed") {
      created.runners = created.runners.filter((other) => other.id !== runner.id);
      say("a runner registration was removed");
    } else if (result?.ok) left.push("a runner is running a job and was left to finish it (it removes itself); run --cleanup afterwards");
    else left.push("a runner registration could not be removed");
  }
  for (const set of [...created.scaleSets]) {
    const where = await placeOf(set);
    const result = where ? await port.deleteScaleSet(where, set.id) : null;
    if (result?.ok) {
      created.scaleSets = created.scaleSets.filter((other) => other.id !== set.id);
      say("a scale set was deleted");
    } else left.push("a scale set could not be deleted");
  }
  if (created.groupId !== null && !created.scaleSets.some((set) => !set.personal)) {
    const result = deps.org ? await rest.deleteRunnerGroup(created.installationId, deps.org, created.groupId).catch(() => null) : null;
    if (result?.ok) {
      created.groupId = null;
      say("the runner group was deleted");
    } else left.push("the runner group could not be deleted");
  } else if (created.groupId !== null) left.push("the runner group was kept because a scale set is still in it");
  if (!left.length) created.names = [];
  return left;
}

/**
 * For a run that was killed and whose record is lost: every runner group of the organization whose
 * name is a throwaway name of this script, with the names that run would have used under it.
 * Nothing else in the organization is looked at or touched.
 */
export async function recordsByName(rest: Pick<SpikeRest, "listRunnerGroups">, installationId: number, org: string): Promise<Created[]> {
  const groups = await rest.listRunnerGroups(installationId, org);
  if (!groups.ok) return [];
  return groups.value
    .filter((group) => /^rm-spike-[0-9a-f]{8}$/.test(group.name))
    .map((group) => ({ installationId, names: [group.name, `${group.name}-p`, `${group.name}-l`, `${group.name}-1`, `${group.name}-2`], groupId: group.id, scaleSets: [], sessions: [], runners: [] }));
}

// ── The real surroundings: terminal, pipe, files, signals ─────────────────────

function terminalOperator(input: NodeJS.ReadableStream, write: (text: string) => void): Operator & { close(): void } {
  const reader = createInterface({ input });
  const waiting: Array<(line: string | null) => void> = [];
  const lines: string[] = [];
  let closed = false;
  reader.on("line", (line) => (waiting.length ? waiting.shift()!(line) : lines.push(line)));
  reader.on("close", () => {
    closed = true;
    for (const resolve of waiting.splice(0)) resolve(null);
  });
  const line = (signal: AbortSignal) =>
    new Promise<string>((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      if (lines.length) return resolve(lines.shift()!);
      if (closed) return reject(new Error("The terminal's input ended while an answer was awaited."));
      const onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      waiting.push((value) => {
        signal.removeEventListener("abort", onAbort);
        if (value === null) reject(new Error("The terminal's input ended while an answer was awaited."));
        else resolve(value);
      });
    });
  return {
    say: (text) => write(`${text}\n`),
    async act(key, text, signal) {
      write(`\n>>> DO NOW [${key}]: ${text}\n    Press Enter when done. `);
      await line(signal);
    },
    async runPage(key, question, signal) {
      for (;;) {
        write(`\n>>> ANSWER [${key}]: ${question}\n    q = queued / waiting   f = failed   c = cancelled   o = something else : `);
        const answer = (await line(signal)).trim().toLowerCase();
        if (answer === "q" || answer === "f" || answer === "c" || answer === "o") return answer;
      }
    },
    async confirm(text, signal) {
      write(`${text}\nType yes to go on: `);
      return (await line(signal)).trim().toLowerCase() === "yes";
    },
    close: () => reader.close(),
  };
}

/**
 * The one-job configuration through a named pipe: written once, by a child that receives it on its
 * standard input, into a pipe in a directory only this user can enter. It is in no argument, no
 * environment of ours, no file, and never on the terminal.
 */
export function pipeDelivery(privateDir: string): Deliver {
  return async (jitConfig, { image, operator, signal, waitMs }) => {
    mkdirSync(privateDir, { recursive: true, mode: 0o700 });
    chmodSync(privateDir, 0o700);
    const pipe = resolve(privateDir, `runner-${randomBytes(4).toString("hex")}.pipe`);
    const made = Bun.spawnSync(["mkfifo", "-m", "600", pipe]);
    if (made.exitCode !== 0) throw new SpikeFailure("A named pipe could not be made (mkfifo).");
    // The child blocks until somebody opens the pipe to read, then writes what it was given on its input.
    const writer = Bun.spawn(["sh", "-c", 'cat > "$1"', "sh", pipe], { stdin: "pipe", stdout: "ignore", stderr: "ignore" });
    writer.stdin.write(jitConfig);
    writer.stdin.end();
    operator.say(
      [
        "",
        ">>> DO NOW [run-runner]: start one runner from the one-job configuration. In a second terminal on a machine with Docker,",
        "    paste this exactly (the configuration is read from the pipe into the container's environment; it is on no command line):",
        "",
        `    ACTIONS_RUNNER_INPUT_JITCONFIG="$(cat ${pipe})" docker run --rm -e ACTIONS_RUNNER_INPUT_JITCONFIG ${image} /home/runner/run.sh`,
        "",
        "    If Docker is on another machine, send the pipe's content over ssh's input instead of pasting anything:",
        `    cat ${pipe} | ssh <that machine> 'IFS= read -r ACTIONS_RUNNER_INPUT_JITCONFIG; export ACTIONS_RUNNER_INPUT_JITCONFIG; docker run --rm -e ACTIONS_RUNNER_INPUT_JITCONFIG ${image} /home/runner/run.sh'`,
        "",
        "    If this script itself runs in a container (say it is named rm-spike), read the pipe there:",
        `    docker exec -i rm-spike cat ${pipe} | { IFS= read -r ACTIONS_RUNNER_INPUT_JITCONFIG; export ACTIONS_RUNNER_INPUT_JITCONFIG; docker run --rm -e ACTIONS_RUNNER_INPUT_JITCONFIG ${image} /home/runner/run.sh; }`,
        "",
        "    Waiting for the pipe to be read…",
      ].join("\n")
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const gaveUp = new Promise<"no">((done) => {
      timer = setTimeout(() => done("no"), waitMs);
      signal.addEventListener("abort", () => done("no"), { once: true });
    });
    try {
      const outcome = await Promise.race([writer.exited.then((code) => (code === 0 ? ("read" as const) : ("no" as const))), gaveUp]);
      return outcome === "read";
    } finally {
      clearTimeout(timer);
      writer.kill();
      rmSync(pipe, { force: true });
    }
  };
}

export function fileSideFile(privateDir: string): SideFile {
  const path = join(privateDir, "created.json");
  return {
    read() {
      try {
        return JSON.parse(readFileSync(path, "utf8")) as Created;
      } catch {
        return null;
      }
    },
    write(created) {
      mkdirSync(privateDir, { recursive: true, mode: 0o700 });
      writeFileSync(path, JSON.stringify(created), { mode: 0o600 });
    },
    clear: () => rmSync(path, { force: true }),
  };
}

export interface MainOverrides {
  /** In place of the real `fetch`: a test sends everything to a stand-in. */
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /** Only for a run against a local stand-in (tests/spike-against-stand-in.ts): replaces the check of the addresses GitHub answers with. No argument or variable of the script reaches it. */
  serviceAddressRefusal?: (address: string) => string | null;
  /** What the report says it was made against. */
  target?: string;
  input?: NodeJS.ReadableStream;
  write?: (text: string) => void;
}

/** Opens the server's database without writing to it, and makes the same credential store the server has. */
function openCredentials(options: SpikeOptions, env: Record<string, string | undefined>, fetchImpl: (url: string, init?: RequestInit) => Promise<Response>) {
  const appSecret = env.APP_SECRET?.trim();
  if (!appSecret) throw new UsageError("APP_SECRET is not set. Run this where the server runs, with the server's environment (see the runbook). It is never passed as an argument.");
  if (!options.dataDir) throw new UsageError("Neither --data-dir nor DATA_DIR says where the server's data directory is.");
  const path = databasePath(options.dataDir);
  if (!existsSync(path)) throw new UsageError(`There is no Running Man database in ${options.dataDir}.`);
  const db = new Database(path, { readonly: true });
  return { db, credentials: createCredentialStore({ db, appSecret, fetch: fetchImpl }) };
}

const installationOf = (db: Database, account: string, type: "Organization" | "User"): number | null =>
  db.query<{ id: number }, [string, string]>("SELECT id FROM github_installations WHERE lower(account_login) = lower(?) AND account_type = ? AND gone_at IS NULL ORDER BY accepted_at DESC").get(account, type)?.id ?? null;

/** The whole script. Returns the process's exit code: 0 GO or cleaned up, 1 NO-GO, 2 could not start, 3 not determined, 4 something was left behind. */
export async function main(argv: string[], env: Record<string, string | undefined>, overrides: MainOverrides = {}): Promise<number> {
  // A terminal that went away must not stop the cleanup: what cannot be printed is dropped.
  if (!overrides.write) process.stdout.on("error", () => {});
  const write =
    overrides.write ??
    ((text: string) => {
      try {
        process.stdout.write(text);
      } catch {
        // Nobody is reading any more.
      }
    });
  let options: SpikeOptions;
  try {
    options = parseArgs(argv, env);
  } catch (error) {
    write(`${(error as Error).message}\n`);
    return 2;
  }
  if (options.dryRun) {
    write(`DRY RUN — nothing is created, nobody is contacted, the server's data is not opened.\n\n${plan(options)}\n\nThe workflow to add to both repositories as .github/workflows/scale-set-spike.yml:\n\n${WORKFLOW}\n`);
    return 0;
  }

  const fetchImpl = overrides.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init));
  const abort = new AbortController();
  const operator = terminalOperator(overrides.input ?? process.stdin, write);
  const onSignal = () => {
    if (abort.signal.aborted) return;
    write("\nInterrupted: removing what was created, then writing the report. Please wait.\n");
    abort.abort(new Error("interrupted"));
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  process.on("SIGHUP", onSignal);
  let db: Database | null = null;
  try {
    const opened = openCredentials(options, env, fetchImpl);
    db = opened.db;
    const version = (JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { version: string }).version;
    const observations: Observation[] = [];
    const shared = { credentials: opened.credentials, version, fetch: fetchImpl, ...(overrides.serviceAddressRefusal ? { serviceAddressRefusal: overrides.serviceAddressRefusal } : {}), subsystem: "spike", observe: (observation: Observation) => void observations.push(observation) };
    const port = createScaleSetPort(shared);
    const plainPort = createScaleSetPort({ ...shared, style: "plain" });
    const rest = createOctokitGitHub(opened.credentials, { fetch: fetchImpl as typeof fetch });
    const sideFile = fileSideFile(options.privateDir);

    const earlier = sideFile.read();
    if (options.cleanupOnly || earlier) {
      if (!earlier && options.org) {
        // The record is lost: look for the throwaway names themselves.
        const installation = installationOf(db, options.org, "Organization");
        if (installation === null) {
          write(`This server's data knows no installation of its App on an organization named ${options.org}. Nothing was contacted.\n`);
          return 2;
        }
        const records = await recordsByName(rest, installation, options.org);
        const left: string[] = [];
        for (const record of records) left.push(...(await cleanup(record, { port, rest, operator, org: options.org })));
        write(left.length ? `Could not remove everything: ${left.join("; ")}.\n` : `${records.length} runner group(s) with a throwaway name of this script were found; nothing of them is left.\n`);
        return left.length ? 4 : 0;
      }
      if (!earlier) {
        write("Nothing was recorded by an earlier run: there is nothing to remove. (If the record was lost: --cleanup --org <organization> looks for the throwaway names.)\n");
        return 0;
      }
      write("An earlier run recorded things it did not remove. Removing them first.\n");
      const account = db.query<{ account_login: string }, [number]>("SELECT account_login FROM github_installations WHERE id = ?").get(earlier.installationId)?.account_login ?? "";
      const left = await cleanup(earlier, { port, rest, operator, org: account });
      if (left.length) {
        sideFile.write(earlier);
        write(`Could not remove everything: ${left.join("; ")}.\nSee "If it was killed" in specs/011-scale-sets/evidence/spike-runbook.md.\n`);
        return 4;
      }
      sideFile.clear();
      write("Nothing of the earlier run is left.\n");
      if (options.cleanupOnly) return 0;
    }

    const installationId = installationOf(db, options.org, "Organization");
    if (installationId === null) {
      write(`This server's data knows no installation of its App on an organization named ${options.org}. Nothing was contacted.\n`);
      return 2;
    }
    const personalInstallationId = options.personalRepo ? installationOf(db, options.personalRepo.split("/")[0]!, "User") : null;
    if (options.personalRepo && personalInstallationId === null) write("No installation on that personal account is known here: L-11 will not be run.\n");

    write(`${plan(options)}\n\n`);
    if (!options.yes && !(await operator.confirm(`This creates the things listed above in the organization ${options.org} and removes them again.`, abort.signal))) {
      write("Nothing was created.\n");
      return 2;
    }
    // Before anything is created: the key must open with this APP_SECRET, and GitHub must give the installation a token.
    try {
      await opened.credentials.installationToken(installationId);
    } catch (error) {
      const status = (error as { status?: unknown }).status;
      write(
        typeof status === "number"
          ? `GitHub refused a token for the App's installation on ${options.org} (status ${status}). Nothing was created.\n`
          : "The App's key could not be opened and used. Is APP_SECRET the server's own? Nothing was contacted, nothing was created.\n"
      );
      return 2;
    }
    const outcome = await runSpike(options, {
      rest,
      port,
      plainPort,
      observations,
      operator,
      deliver: pipeDelivery(options.privateDir),
      sideFile,
      clock: systemClock,
      sleep: (ms, signal) =>
        new Promise<void>((done, fail) => {
          const timer = setTimeout(done, ms);
          signal.addEventListener("abort", () => (clearTimeout(timer), fail(signal.reason)), { once: true });
        }),
      signal: abort.signal,
      installationId,
      personalInstallationId,
      target: overrides.target ?? "GitHub",
    });
    mkdirSync(resolve(options.reportPath, ".."), { recursive: true });
    writeFileSync(options.reportPath, `${outcome.report}\n`);
    // The verdict, then the report's opening lines: how jobs came, how many messages, and why it stopped if it did.
    const opening = outcome.report.split("\n").filter((line) => line.startsWith("- "));
    write(`\n${outcome.report.split("\n")[0]}\n\n${opening.slice(0, opening.findIndex((line) => line.startsWith("- Cleanup:")) + 1).join("\n")}\n\nThe report is in ${options.reportPath}. Check it with: bun scripts/scan-evidence.ts ${options.reportPath}\n`);
    if (outcome.left.length) {
      write(`NOT everything was removed: ${outcome.left.join("; ")}.\nRun: bun scripts/scale-set-spike.ts --cleanup\n`);
      return 4;
    }
    write("Everything the run created was removed.\n");
    return outcome.verdict === "GO" ? 0 : outcome.verdict === "NO-GO" ? 1 : 3;
  } catch (error) {
    write(`${error instanceof UsageError ? error.message : `The spike could not go on: ${describeError(error)}`}\n`);
    return 2;
  } finally {
    operator.close();
    db?.close();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    process.off("SIGHUP", onSignal);
  }
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2), process.env));
}
