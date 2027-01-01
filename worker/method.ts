/**
 * A launch method: one way this machine starts a runner (issue #59). The third part of an offering
 * key names it — `linux/arm64/docker-container` is started by the method `docker-container`. The run
 * loop (worker/loop.ts) knows no method: it measures what each one offers, asks the one an offering
 * names to verify, place, start, list, wait for and remove its runners, and reports. A further method
 * is one more implementation of `LaunchMethod`, added to `METHODS` (worker/methods/index.ts); the loop
 * is not changed for it.
 *
 * What every method must keep (the hard rules, which the loop cannot enforce for it):
 *   - the just-in-time runner configuration arrives as a value in `RunInput` and is handed to the
 *     runner in memory or over a channel that leaves no trace: never on a command line, never in a
 *     file that outlives the start, never in a log line or an error message;
 *   - what a method says the machine offers is measured there, now, never taken from a name or a label;
 *   - everything it starts carries the runner's id, so that `list` finds it again after this process
 *     has been replaced, and `remove` takes away all of it;
 *   - nothing it starts is given the machine owner's files, credentials, or another runner's work.
 */
import type { Isolation } from "../shared/isolation";
import type { Offering } from "../shared/offerings";
import type { ContainerItem, NetworkItem, OfferingReport, ReconcileCause, StartRunner } from "../shared/protocol";
import type { Facts, Verdict } from "../shared/verification";
import type { CommandRunner } from "./exec";
import type { Platform } from "./platform";
import type { StoredResources } from "./resources";

/** One thing the machine offers, as a method measured it. The loop adds how long ago. */
export type Offered = Omit<OfferingReport, "measuredAgoMs">;
/**
 * An offering may be reported **held** (013, S3): present, with what was measured of it, and a reason nothing is
 * started for it. It goes in `evidence` — `hold` (a code), `hold_detail` (what was seen) and the measurements
 * (shared/separation.ts) — so that the operator sees the kind and why it serves nothing, instead of no kind at all.
 * The server refuses to start a held offering, and judges the same measurements again at every check and claim.
 */

/**
 * Something a method started for a runner, as it is there now: a container, a virtual machine. The wire
 * calls its id `containerId` whatever it is (shared/protocol.ts): the server only ever hands it back. A
 * method finds its instances again from the instances themselves (a name or a mark that carries the
 * runner's id), not from anything this process remembered: the journal holds outcomes, not a method's notes.
 */
export type Instance = ContainerItem;

/** What was measured for one offering, at a check or before a launch, and the verdict on it. */
export interface Measurement {
  /** The offering that was measured, as its key: the one asked for, else this machine's own. */
  offering: string;
  /** Sent to the server as measured: the server judges again and decides. */
  facts: Facts;
  verdict: Verdict;
}

/** Where a new runner goes on this machine, as its method chose; handed back to `run`. Opaque to the loop. */
export type Placement = unknown;

/**
 * Places held by launches of this method whose instance may not be listed yet. `hold` is called by
 * `place` in the same turn in which it chooses, so that two launches never choose the same place.
 */
export interface Reservations {
  held(): Placement[];
  hold(placement: Placement): void;
}

export interface RunInput {
  runner: Pick<StartRunner, "id" | "name">;
  /** The pairing this worker speaks for; marked on what is started. */
  hostId: string;
  /** What was verified for this launch. */
  measurement: Measurement;
  placement: Placement;
  /** The launch secret. See the rules above: a value, never an argument, a kept file or a log line. */
  jitConfig: string;
}

export interface RunOutcome {
  /**
   * What the runner ended with. Null: not known — a method whose runner's end is not an exit status of anything
   * on this machine (a guest that shut itself down) says so, and what the job did is then GitHub's alone to say.
   */
  exitCode: number | null;
  /** Set when nothing was ever started, with why. The loop takes the launch secret out of it before it is said anywhere. */
  neverStarted: string | null;
  /**
   * Only from a method that `outlives` the worker, and only while the worker is stopping: the runner has NOT
   * ended — it goes on without this process. Nothing is reported of it and nothing of it is removed; the next
   * process finds it with `list` and waits for it.
   */
  left?: true;
}

export interface LaunchMethod {
  /**
   * The third part of the offering keys it starts. A runner of any method is left running when the worker
   * is replaced, and found again by `list`; the worker's own update and restart wait until no runner of any
   * method is up (009), so a method whose job could not outlive the worker loses nothing by it.
   */
  readonly method: string;
  /**
   * Its started runners go on when the worker is stopped (a virtual machine in a session of its own): the loop
   * then leaves them, instead of removing them as it removes a container whose `docker run` ends with it, and
   * the next process finds them with `list`. A launch that has not started its runner yet is still taken away.
   */
  readonly outlives?: boolean;
  /** Whether what a check of this method measured is said with its offering at the very next report (005: a hold cleared on the Mac shows at once). */
  readonly reportsAfterCheck?: boolean;
  /** Whether it starts this offering on this machine at all. */
  runs(offering: Offering): boolean;
  /**
   * What of this method the machine offers now, measured. `engine` is the container engine as the loop
   * just measured it for its report to the server; a method that needs none ignores it. Null: it could
   * not be measured, which is not "offers nothing" — what was said before then stands.
   */
  offerings(machine: { host: Facts["host"]; engine: Facts["engine"] }): Promise<Offered[] | null>;
  /**
   * Everything a check or a launch has to know, measured now. `offering` is absent from a server older than 0.6.0.
   * `purpose` says which it is: a check is asked for seldom and may do slow things that a launch must not repeat
   * (make and remove a probe instance, say); what a launch measures is what the claim is judged by.
   */
  measure(input: { offering: string | undefined; imageRef: string; purpose: "check" | "launch" }): Promise<Measurement>;
  /**
   * Before anything is listed at a reconciliation — when the worker starts, after a sleep, when contact or
   * the engine returns: put right what an earlier process or an interruption left half-made. It must remove
   * only what carries a runner's id and is certainly over; everything else is for the reconciliation to decide.
   */
  sweep?(cause: ReconcileCause): Promise<void>;
  /** With a check that passed: whether runners here can reach each other, where the method measures it. */
  isolation?(measurement: Measurement): Promise<Isolation | undefined>;
  /**
   * Whether a check of this method is owed now although nobody asked for one: something it watches has changed,
   * and what its last check found no longer speaks for it. The loop then makes one, as if the server had asked,
   * for the image and offering of that method's last check. It must cost nothing to ask (no instance is made),
   * and must answer "no" again once the check was tried: it is not a timer. Absent: only the server asks.
   */
  due?(): Promise<boolean>;
  /** After a check has been measured, before it is sent: anything to say on this machine about it. */
  checked?(imageRef: string, measurement: Measurement): Promise<void>;
  /** What is behind this image name now; null when it cannot be told. Without it the image is not watched for changes. */
  imageId?(imageRef: string): Promise<string | null>;
  /** Where one more runner would go, or why there must not be one. Before the claim: a claim costs a registration. */
  place(reservations: Reservations): Promise<{ placement: Placement } | { refused: string }>;
  /**
   * For a method whose runner needs minutes before it can take the launch secret (a virtual machine that is
   * cloned and booted): make it ready now, BEFORE the claim, so that the secret is never held while something
   * boots and nothing is registered at GitHub for a machine that never comes up. Null when it is ready;
   * otherwise why not — the launch is then declined before any claim, and `remove` is asked to take away what
   * was made. It must fit in the launch ticket (`StartRunner.launchExpiresAt`; an offering may be given a
   * longer one where it is made known, `KnownOffering.launchTtlMs`), and must give up when `stopped` ends.
   */
  ready?(input: Omit<RunInput, "jitConfig"> & { stopped: AbortSignal; deadline: number }): Promise<string | null>;
  /** After the claim: what must exist before the runner is started (a network, say). Null when it does; otherwise why not. */
  prepare(runnerId: string): Promise<string | null>;
  /** Starts the runner and stays with it: resolves when it has ended, or could not be started. */
  run(input: RunInput): Promise<RunOutcome>;
  /** What of this method is here now, for one runner or for all. Null when it cannot be listed. */
  list(runnerId?: string): Promise<Instance[] | null>;
  /**
   * How many things of this method are on the machine now that are NOT a runner's and must not be cut short or
   * left behind by the worker ending (a test guest under way, which is no runner and is in no list of runners).
   * The worker's own update and restart wait for these as they wait for runners. Null when it cannot be told,
   * which is never "none". Absent: the method makes nothing but runners.
   */
  others?(): Promise<number | null>;
  /** Other things made for runners that are here now (networks). Null when they cannot be listed. */
  leftovers?(): Promise<NetworkItem[] | null>;
  /** Takes away everything of one runner, and confirms nothing of it is left. */
  remove(runnerId: string): Promise<{ removed: boolean; detail?: string }>;
  /** Takes away one instance, at once. */
  removeInstance(instanceId: string): Promise<void>;
  /** Waits for an instance this process did not start. Its exit code; null when it cannot be waited for (now). */
  wait(instanceId: string): Promise<number | null>;
  /** Whether a job is executing in it: an idle runner may be retired, a busy one never. */
  job(instanceId: string): Promise<"running" | "none" | "unknown">;
}

/** What the loop gives every method it creates. Nothing here is a secret. */
export interface MethodContext {
  runner: CommandRunner;
  env: Record<string, string | undefined>;
  processArch: string;
  platform: Platform;
  /** Wall-clock time, as the loop reads it. */
  now: () => number;
  /** A clock that only goes forward, for an age that a change of the wall clock must not shorten. The process's own where left out. */
  monotonic?: () => number;
  log: (line: string) => void;
  /** The unit of every wait; tests shorten it. */
  delayMs: number;
  /** The whole run is ending. */
  signal: AbortSignal;
  /** The machine owner's limit on runners of every method together. */
  maxRunners: () => Promise<number>;
  /** What the machine's owner has each runner given. */
  resources: () => Promise<StoredResources>;
  /** A runner image this worker verified for use, by id. */
  onImage?: (imageId: string) => void | Promise<void>;
  /** The account's home, under which the worker keeps its state: for a method that keeps files of its own there (013). */
  home?: string;
  /** The pairing this worker speaks for: a method marks what it makes with it, also what is not a runner's (a probe). */
  hostId?: string;
  /**
   * The machine owner's maximum for one kind of runner alone (`limit --offering`); null where none is set. A kind
   * that must be asked for before it serves anything reports 0 until one is, and refuses in `place` at its own maximum.
   */
  offeringMax?: (offering: string) => Promise<number | null>;
}

export type MethodFactory = (context: MethodContext) => LaunchMethod;

