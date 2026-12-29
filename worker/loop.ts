/**
 * The `run` command: say what is on this machine and what it offers, then poll, verify, claim, run
 * containers up to this machine's limit, report, clean up. Polling continues while
 * runners are up so that stop and retire can arrive. Containers kept from an
 * earlier process are adopted, never swept away.
 */
import { DEFAULT_SLOTS } from "../shared/capacity";
import { isValidImageRef, RUNNER_ID_PATTERN, RUNNER_NAME_PATTERN } from "../shared/labels";
import {
  MAX_INVENTORY,
  MAX_RECONCILE_ITEMS,
  MAX_RECONCILE_JOURNAL_BYTES,
  type ContainerItem,
  type EngineReport,
  type InventoryEntry,
  type JournalEntry,
  type NetworkItem,
  type OfferingReport,
  type PollRequest,
  type ReconcileCause,
  type RunnerEventReport,
  type InstallReport,
  type StartRunner,
} from "../shared/protocol";
import { VERSION } from "../shared/version";
import { WAKE_EVERY_MS } from "../shared/recovery";
import { evaluateEngine, evaluateNative, type Facts } from "../shared/verification";
import { normalizeArch, offeringKey, parseOffering, type OfferingArch } from "../shared/offerings";
import { isolationSentences, type Isolation } from "../shared/isolation";
import { capacityRefusal, cpusetFor, DEFAULT_RUNNER_LIMITS, isRootUser, parseCpuset, placeSlot, type RunnerLimits } from "../shared/resources";
import { createBackoff } from "./backoff";
import { WorkerApiError, type WorkerClient } from "./client";
import { cpusOf, createDocker, jobProcess, parseContainerList, parseCpusets, parseHeldSlots, parseNetworkList } from "./docker";
import type { CommandResult, CommandRunner } from "./exec";
import { collectFacts, measureEngine, measureImageId } from "./facts";
import { enginePlatform, measureOfferings, PLATFORMS, type Platform } from "./platform";
import { measureIsolation } from "./isolation";
import type { Journal } from "./journal";
import type { Limit } from "./limits";
import { measureCapacity, measureImageUser, type StoredResources } from "./resources";
import { engineNote, type ActivitySampler } from "./activity";
import { createWakeDetector, systemClocks, type WakeClocks } from "./wake";

export interface LoopDeps {
  client: WorkerClient;
  /** The pairing this process speaks for; marked on what it creates. */
  hostId: string;
  journal: Journal;
  /** New for every process: the server reconciles with each one. */
  sessionId: string;
  runner: CommandRunner;
  env: Record<string, string | undefined>;
  processArch: string;
  /** The operating system this runs on, as measured. macOS where a caller says nothing, as before there was another. */
  platform?: Platform;
  log: (line: string) => void;
  signal: AbortSignal;
  /** Delay between retries and while waiting for the container to appear. */
  delayMs?: number;
  onContact?: (ok: boolean, message: string) => void | Promise<void>;
  onReconciled?: (cause: ReconcileCause) => void | Promise<void>;
  /** Whether runners here can reach each other, each time it has been measured. */
  onIsolation?: (isolation: Isolation) => void | Promise<void>;
  /** How this worker is installed, told to the server at each contact (009). */
  install?: InstallReport;
  /** A runner image this worker verified for use, by id: what removal of the host later takes away. */
  onImage?: (imageId: string) => void | Promise<void>;
  /** The machine owner's limit, read before every poll and every start. */
  limit?: () => Promise<Limit>;
  /** What the machine's owner has each runner given, read before every start and every report. */
  resources?: () => Promise<StoredResources>;
  /** For pacing measurements and noticing sleep. */
  clocks?: WakeClocks;
  /** How often to look for a sleep; tests make this short. */
  wakeEveryMs?: number;
  random?: () => number;
  /** What the machine measured of itself (012): sent with every poll, and marked as taken when the server answers. */
  activity?: Pick<ActivitySampler, "report" | "accepted" | "noteEngine">;
}

/** `docker run` itself failing, as opposed to the runner inside it. */
const DOCKER_FAILURE_EXITS = new Set([125, 126, 127]);
/** In units of `delayMs`: how long before asking again about a kept container that could not be waited for. */
const REWAIT_UNITS = 5;
/** In units of `delayMs`: how long the end of a container that is no longer listed may take to be known here. */
const EXIT_KNOWN_UNITS = 5;
/** After these an outcome waits in the journal for the next contact. */
const REPORT_ATTEMPTS = 4;
export const ENGINE_EVERY_MS = 30_000;
export const IMAGE_EVERY_MS = 60_000;
/** An outage this long is reconciled after, even if the server does not ask. */
const OUTAGE_RECONCILE_MS = 60_000;

interface Launch {
  runnerId: string;
  name: string;
  stopRequested: boolean;
  /** `docker run` has been issued and has not returned. */
  containerRunning: boolean;
  /** Its container has been seen: no longer a launch in progress. */
  started: boolean;
  /** Its container is gone, or will never exist: it no longer counts towards the limit. */
  released: boolean;
  /**
   * The slot chosen for a container that the engine may not list yet. Only that gap is
   * covered from here; a container that exists says which slot it holds itself.
   */
  slot: number | null;
  /** The CPUs chosen with that slot: none when there is no CPU limit; null until a slot is chosen. */
  cpus: number[] | null;
  /** Resolves once the end of its container is in the journal. */
  exitKept: Promise<void>;
  keptExit: () => void;
  done: Promise<void>;
}

function newLaunch(runnerId: string, name: string, up: boolean): Launch {
  const { promise, resolve } = Promise.withResolvers<void>();
  return {
    runnerId,
    name,
    stopRequested: false,
    containerRunning: up,
    started: up,
    released: false,
    slot: null,
    cpus: null,
    exitKept: promise,
    keptExit: resolve,
    done: Promise.resolve(),
  };
}

export async function runLoop(deps: LoopDeps): Promise<void> {
  const { client, log, signal } = deps;
  const docker = createDocker(deps.runner);
  const platform = deps.platform ?? PLATFORMS.darwin;
  /** "this Mac", "this host": what the machine is called in what is said on it. */
  const machine = platform.noun;
  const delayMs = deps.delayMs ?? 1000;
  const clocks = deps.clocks ?? systemClocks;
  const now = clocks.wall;
  const readLimit = deps.limit ?? (async (): Promise<Limit> => ({ maxRunners: DEFAULT_SLOTS }));
  const readResources = deps.resources ?? (async (): Promise<StoredResources> => ({ limits: DEFAULT_RUNNER_LIMITS }));
  const launches = new Map<string, Launch>();
  let engineMeasuredAt: number | null = null;
  let limitWarning: string | undefined;
  /** A reconciliation that is owed, and why. */
  type Owed = { cause: ReconcileCause; gapMs: number };
  let owed = { cause: "start", gapMs: 0 } as Owed | null;
  let engineOk: boolean | null = null;
  /** Said when it begins and when it ends, not at every measurement. */
  let engineRefused = false;
  /** Whether the engine can be used, as reported to the server; a refusal of this user is said here too, with what to do. */
  function engineVerdict(...measured: Parameters<typeof evaluateEngine>): boolean {
    const verdict = evaluateEngine(...measured);
    const refused = verdict.code === "engine_not_permitted";
    if (refused && !engineRefused) log(`Container engine refused (engine_not_permitted): ${verdict.message}`);
    if (!refused && engineRefused && verdict.pass) log("The container engine can be used again.");
    if (refused || verdict.pass) engineRefused = refused;
    return verdict.pass;
  }
  let checking = false;
  /** Asked for after what is being sent was measured, so not answered by it. */
  let askedAgain: { imageRef: string; offering: string | undefined } | null = null;
  let measuring = false;
  let lastImage: { ref: string; id: string | null; at: number; offering: string | undefined } | null = null;
  /** What this machine is, as last measured: at the first engine measurement, and at every reconciliation. */
  let hostFacts: Facts["host"] | null = null;
  /** What this machine offers, and when that was measured. Null until an engine has answered: nothing is then said. */
  let offered: { set: Array<Omit<OfferingReport, "measuredAgoMs">>; at: number } | null = null;
  let offeredSaid: string | null = null;

  /** The architecture checks are made for where the server names none: the machine's own; ARM64 where it has neither, which that check then refuses. */
  const ownArch = (host: Facts["host"] | null): OfferingArch => (host ? platform.nativeArch(host) : null) ?? "arm64";

  /**
   * The architecture of the offering a command names. Undefined when it names one this worker
   * cannot run: nothing is then measured or started for it.
   */
  function archFor(offering: string | undefined): OfferingArch | null | undefined {
    if (offering === undefined) return null;
    const parsed = parseOffering(offering);
    const arch = parsed ? normalizeArch(parsed.arch) : null;
    return parsed && parsed.os === "linux" && parsed.method === "docker-container" && arch ? arch : undefined;
  }

  /** The complete set, as every poll carries it: the server replaces what it had. Nothing until an engine has answered. */
  function offeringsNow(): { offerings?: OfferingReport[] } {
    const measured = offered as { set: Array<Omit<OfferingReport, "measuredAgoMs">>; at: number } | null;
    if (!measured) return {};
    const measuredAgoMs = Math.max(0, now() - measured.at);
    return { offerings: measured.set.map((offering) => ({ ...offering, measuredAgoMs })) };
  }

  /** What was just measured of the machine and its engine, as the set it offers. An engine that did not answer leaves the last set standing. */
  function noteOfferings(host: Facts["host"], engine: Facts["engine"], at: number): void {
    const set = measureOfferings(platform, host, engine);
    if (set === null) return;
    offered = { set, at };
    const said = set.map((offering) => offeringKey(offering)).join(", ") || "nothing";
    if (said !== offeredSaid) log(`This ${machine} offers: ${said}.`);
    offeredSaid = said;
  }
  /** The image and its user that were last said in the log. */
  let imageUserSaid: string | null = null;
  let resourcesProblem: string | undefined;
  /** The last isolation result that was said in the log. */
  let isolationSaid: Isolation["result"] | null = null;
  /** Ended to cut short whatever is being waited for, after a sleep. */
  let interrupt = new AbortController();
  /** Requests under way, so that no outcome is sent twice at once. */
  const sending = new Map<JournalEntry, Promise<boolean>>();
  /** Runners with an outcome that whoever learnt it is still keeping or sending, and how many. */
  const reporting = new Map<string, number>();
  /** The server is being told what is here, and has not yet answered. */
  let telling = false;
  /** Moves on whenever what was measured before may no longer be so. */
  let era = 0;
  /** Runners to clean up once their launch has wound down. */
  const cleaning = new Set<string>();

  const sleep = (ms: number, abort?: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (abort?.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        abort?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      abort?.addEventListener("abort", done);
    });

  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

  async function maxRunners(): Promise<number> {
    const current = await readLimit();
    if (current.warning && current.warning !== limitWarning) log(`Warning: ${current.warning}`);
    limitWarning = current.warning;
    return current.maxRunners;
  }

  /** What each runner is given, for the server to show; nothing when the setting cannot be read. */
  async function perRunner(): Promise<{ perRunner?: RunnerLimits }> {
    const current = await readResources();
    if (current.problem && current.problem !== resourcesProblem) log(`Warning: ${current.problem}`);
    resourcesProblem = current.problem;
    return current.problem ? {} : { perRunner: current.limits };
  }

  /**
   * The slot and limits for one container, or why it must not be started. The slots in
   * use are read from the containers the engine lists, so that a worker that has just
   * started sees what an earlier one left running.
   */
  async function place(self: Launch): Promise<{ slot: number; limits: RunnerLimits } | { refused: string }> {
    const { limits, problem } = await readResources();
    if (problem) return { refused: problem };
    const limited = limits.cpus !== null || limits.memoryBytes !== null;
    const capacity = limited ? await measureCapacity(docker) : null;
    const refusal = capacity && capacityRefusal(limits, await maxRunners(), capacity);
    if (refusal) return { refused: refusal };
    const listed = await docker.list();
    if (listed.exitCode !== 0) return { refused: "the containers already here cannot be listed, so no free slot can be chosen" };
    const here = parseHeldSlots(listed.stdout);
    // With a CPU limit, what each container here is really pinned to is asked of the engine: one started
    // when `--cpus` had another value holds other CPUs than its slot would have now. One the engine does
    // not answer for (it has just gone, or the engine is in trouble) is taken to hold its slot's CPUs.
    const pinned = limits.cpus !== null && here.length > 0 ? parseCpusets((await docker.cpusets(here.map((c) => c.containerId))).stdout) : new Map<string, number[]>();
    // Nothing is awaited between choosing and marking: two launches cannot choose the same.
    const reserved = [...launches.values()].flatMap((l) => (l.slot !== null && !l.released ? [{ slot: l.slot, cpus: l.cpus }] : []));
    const slot = placeSlot([...here.map((c) => ({ slot: c.slot, cpus: cpusOf(pinned, c.containerId) })), ...reserved], limits.cpus);
    if (limits.cpus !== null && (slot + 1) * limits.cpus > capacity!.cpus!) {
      return {
        refused: `No CPUs are free for another runner: the next that nobody holds would be CPUs ${cpusetFor(slot, limits.cpus)}, and the container engine has ${capacity!.cpus}. Runner containers already here hold the others.`,
      };
    }
    self.cpus = limits.cpus === null ? [] : parseCpuset(cpusetFor(slot, limits.cpus));
    self.slot = slot;
    return { slot, limits };
  }

  /** One request; false when it is worth another later. */
  function send(entry: JournalEntry): Promise<boolean> {
    const under = sending.get(entry);
    if (under) return under;
    const sent = (async () => {
      try {
        await client.report(entry.runnerId, entry.event);
      } catch (error) {
        // A refusal is final: it would be refused again.
        if (!(error instanceof WorkerApiError && error.status < 500 && error.status !== 401)) return false;
        log(`Could not report ${entry.event.type}: ${message(error)}`);
      }
      await deps.journal.remove(entry);
      return true;
    })().finally(() => sending.delete(entry));
    sending.set(entry, sent);
    return sent;
  }

  /**
   * An outcome learnt after a sleep belongs to the account of that sleep, which
   * carries the journal and says why. Sent on its own it could arrive first, and
   * the server would not know what had ended the runner.
   */
  async function deliver(entry: JournalEntry): Promise<boolean> {
    if (!signal.aborted) {
      noticeSleep();
      if (telling || owed?.cause === "wake") return false;
    }
    return send(entry);
  }

  /** Sends this entry after anything older about the same runner: a removal must not arrive before the exit. */
  async function deliverInOrder(entry: JournalEntry): Promise<boolean> {
    for (const older of deps.journal.entries()) {
      if (older === entry) break;
      if (older.runnerId === entry.runnerId && !(await deliver(older))) return false;
    }
    return !deps.journal.entries().includes(entry) || deliver(entry);
  }

  /** Saved first, then sent. What cannot be sent now is kept, however long it takes. */
  async function report(runnerId: string, event: RunnerEventReport, kept?: () => void): Promise<void> {
    // In hand from before it is kept: it is in the journal while it is still being written there.
    reporting.set(runnerId, (reporting.get(runnerId) ?? 0) + 1);
    try {
      const entry = await deps.journal.append(runnerId, event, now());
      kept?.();
      for (let attempt = 1; attempt <= REPORT_ATTEMPTS; attempt++) {
        if (await deliverInOrder(entry)) return;
        if (attempt < REPORT_ATTEMPTS) await sleep(delayMs * attempt, signal.aborted ? undefined : signal);
      }
      log(`Cannot report ${event.type} yet. It is kept and will be sent when the server answers.`);
    } finally {
      const others = reporting.get(runnerId)! - 1;
      if (others > 0) reporting.set(runnerId, others);
      else reporting.delete(runnerId);
    }
  }

  /**
   * What earlier attempts, or an earlier process, left behind. In order. Runners with an
   * outcome in hand, or a request under way, can be passed over: one that hangs must not keep
   * the Mac from polling, and an outcome taken up here while it is still being kept would.
   */
  async function flush(passOver = false): Promise<void> {
    const busy = new Set(passOver ? [...reporting.keys(), ...[...sending.keys()].map((entry) => entry.runnerId)] : []);
    for (const entry of deps.journal.entries()) {
      if (busy.has(entry.runnerId)) continue;
      if (!(await deliver(entry))) return;
    }
  }

  /**
   * Removes a runner's containers and networks, found by the mark and removed by
   * id, and confirms no container is left.
   */
  async function removeContainers(runnerId: string): Promise<{ removed: boolean; detail?: string }> {
    let listed = await docker.list(runnerId);
    if (listed.exitCode !== 0) return { removed: false, detail: `docker ps failed: ${listed.stderr.trim().slice(0, 200)}` };
    let left = parseContainerList(listed.stdout);
    if (left.length > 0) {
      for (const container of left) await docker.remove(container.containerId);
      listed = await docker.list(runnerId);
      if (listed.exitCode !== 0) return { removed: false, detail: `docker ps failed: ${listed.stderr.trim().slice(0, 200)}` };
      left = parseContainerList(listed.stdout);
      if (left.length > 0) return { removed: false, detail: `${left.length} container(s) still present` };
    }
    // Best effort: a network that stays behind is removed at the next reconciliation.
    const networks = await docker.networks(runnerId);
    if (networks.exitCode === 0) {
      for (const network of parseNetworkList(networks.stdout)) await docker.networkRemove(network.networkId);
    }
    return { removed: true };
  }

  async function cleanUp(runnerId: string, name?: string, self?: Launch): Promise<void> {
    const result = await removeContainers(runnerId);
    // The server may hand out the freed slot before this report has returned.
    if (self && result.removed) self.released = true;
    const prefix = name ? `${name}: ` : "";
    log(prefix + (result.removed ? "Cleanup complete." : `Cleanup incomplete: ${result.detail}`));
    await report(runnerId, { type: "cleanup", containerRemoved: result.removed, detail: result.detail });
  }

  /** Cleaning up as asked by the server, after a launch that is just winding down. One that is up is for `stop`. */
  async function cleanUpAfter(runnerId: string): Promise<void> {
    const current = launches.get(runnerId);
    if (!current) return cleanUp(runnerId);
    if (current.containerRunning || cleaning.has(runnerId)) return;
    cleaning.add(runnerId);
    void current.done
      .then(() => cleanUp(runnerId))
      .catch((error) => log(`${runnerId}: Cleanup failed: ${message(error)}`))
      .finally(() => cleaning.delete(runnerId));
  }

  /** Reports a container that no launch is looking after as gone. */
  async function removeAndReport(runnerId: string): Promise<void> {
    const result = await removeContainers(runnerId);
    await report(runnerId, { type: "container_exited", exitCode: 137 });
    await report(runnerId, { type: "cleanup", containerRemoved: result.removed, detail: result.detail });
  }

  async function launch(start: StartRunner, self: Launch): Promise<void> {
    const say = (line: string) => log(`${start.name}: ${line}`);
    log(`Start requested: ${start.name}. Checking this ${machine}...`);
    const asked = archFor(start.offering);
    if (asked === undefined) {
      // Never claimed: GitHub is not asked for a registration nothing here could use.
      say(`Declined: this worker cannot run ${start.offering!.slice(0, 80)}.`);
      await report(start.id, { type: "start_failed", reason: "this worker does not run that offering" });
      return;
    }
    const facts = await collectFacts(deps.runner, { imageRef: start.imageRef, env: deps.env, processArch: deps.processArch, platform, arch: asked ?? undefined });
    const arch = asked ?? ownArch(facts.host);
    const evaluate = (measured: Facts) => evaluateNative(arch, measured);
    for (const reason of evaluate(facts).reasons) say(`  refused (${reason.code}): ${reason.message}`);
    if (self.stopRequested) return say("Stopped before launch.");
    // Looked at again: a first image pull takes minutes, in which the owner can lower
    // the limit, and a count the engine did not give is not a count below it.
    let placed: { slot: number; limits: RunnerLimits } | null = null;
    if (evaluate(facts).pass) {
      const [limit, present] = [await maxRunners(), await occupying()];
      if (present === null || present.size > limit) return decline(start, limit, present === null);
      // Before the claim as well: this machine knows its own limits, and a claim costs a GitHub
      // registration. The slot chosen here is held by this launch until it ends.
      const chosen = await place(self);
      if ("refused" in chosen) return declineLimits(start, chosen.refused);
      placed = chosen;
    }

    // Claim even after a local refusal: the server decides and records the reason.
    let claimed;
    try {
      claimed = await client.claim(start.id, { sessionId: deps.sessionId, launchId: start.launchId, verification: facts });
    } catch (error) {
      say(`Claim refused: ${message(error)}`);
      return;
    }
    const { jitConfig } = claimed;
    const imageId = facts.image.id;
    if (!imageId || claimed.imageId !== imageId || !evaluate(facts).pass) {
      await report(start.id, { type: "start_failed", reason: `the claim did not match what this ${machine} verified` });
      return cleanUp(start.id, start.name, self);
    }

    const network = self.stopRequested ? null : await docker.networkCreate(start.id);
    if (network && network.exitCode !== 0) {
      const reason = `docker network create: ${network.stderr.trim() || `exit code ${network.exitCode}`}`;
      say(`The container could not be started: ${reason}`);
      await report(start.id, { type: "start_failed", reason: reason.slice(-400) });
      return cleanUp(start.id, start.name, self);
    }
    if (self.stopRequested || !placed) {
      await report(start.id, { type: "container_exited", exitCode: 0 });
      return cleanUp(start.id, start.name, self);
    }

    say("Verified. Starting the container.");
    let result: CommandResult | null = null;
    self.containerRunning = true;
    const running = docker
      // The platform is the one measured for this launch; the slot and limits are this host's own.
      .runRunner({ name: start.name, runnerId: start.id, hostId: deps.hostId, imageId, jitConfig, platform: enginePlatform(arch), ...placed })
      .then((r) => (result = r));

    // `docker run` stays attached, so look for the container to report it started.
    let containerId: string | null = null;
    while (!result && !containerId) {
      const listed = await docker.list(start.id);
      containerId = (listed.exitCode === 0 && parseContainerList(listed.stdout)[0]?.containerId) || null;
      if (!containerId && !result) await Promise.race([sleep(delayMs), running]);
    }
    if (containerId) {
      self.started = true;
      // A stop may have arrived before the container existed.
      if (self.stopRequested) await docker.remove(containerId);
      await report(start.id, { type: "container_started", containerId });
    }

    const finished = await running;
    self.containerRunning = false;
    if (!containerId && DOCKER_FAILURE_EXITS.has(finished.exitCode) && !self.stopRequested) {
      const reason = (finished.stderr.trim() || `docker run exited ${finished.exitCode}`).replaceAll(jitConfig, "[redacted]");
      say(`The container could not be started: ${reason}`);
      await report(start.id, { type: "start_failed", reason: reason.slice(-400) });
    } else {
      // A container too short-lived to be seen did still start.
      if (!containerId) await report(start.id, { type: "container_started", containerId: start.name });
      say(`Runner exited with code ${finished.exitCode}.`);
      await report(start.id, { type: "container_exited", exitCode: finished.exitCode }, self.keptExit);
    }
    await cleanUp(start.id, start.name, self);
  }

  /** Before `claim`, so GitHub is never asked for a registration. */
  async function decline(start: StartRunner, limit: number, uncounted = false): Promise<void> {
    const why = uncounted ? "the containers already here cannot be counted" : `this ${machine} allows at most ${limit} runner(s) at once`;
    log(`${start.name}: Declined: ${why}.`);
    await report(start.id, { type: "declined", reason: "local_limit" });
  }

  /** Before `claim` too: what this machine's owner set, or what its engine has, does not allow another runner. */
  async function declineLimits(start: StartRunner, why: string): Promise<void> {
    log(`${start.name}: Declined: ${why}`);
    // A server before 0.5.1 reads the reason and ignores the detail.
    await report(start.id, { type: "declined", reason: "local_limit", detail: why.slice(0, 400) });
  }

  /**
   * Runner ids that count towards the limit: containers present, and launches that
   * may still make one. Null when the engine cannot list its containers.
   */
  async function occupying(): Promise<Set<string> | null> {
    const listed = await docker.list();
    if (listed.exitCode !== 0) return null;
    const ids = new Set(parseContainerList(listed.stdout).map((c) => c.runnerId || c.containerId));
    for (const current of launches.values()) if (!current.released) ids.add(current.runnerId);
    return ids;
  }

  /** Watches a container this process did not start, as it would one it had. */
  function adopt(container: ContainerItem): void {
    const { runnerId, containerId } = container;
    const self = newLaunch(runnerId, runnerId, true);
    launches.set(runnerId, self);
    log(`${runnerId}: Keeping the container that is already running.`);
    // Waited for from now on: once a container has been removed its exit code is lost.
    let waiting = docker.wait(containerId);
    self.done = (async () => {
      await report(runnerId, { type: "adopted", containerId });
      let exitCode: number | null = null;
      for (;;) {
        const waited = await waiting;
        const code = Number.parseInt(waited.stdout.trim(), 10);
        if (waited.exitCode === 0 && Number.isSafeInteger(code)) {
          exitCode = code;
          break;
        }
        // Not being able to wait is not the same as the container having gone: an engine
        // that restarts ends every wait. Ask until it says which it is.
        const listed = await docker.list(runnerId);
        if (listed.exitCode === 0 && !parseContainerList(listed.stdout).some((c) => c.state === "running")) break;
        if (self.stopRequested || signal.aborted) {
          // Ctrl-C in a terminal ends the wait too. The runner is still removed and reported first.
          if ((await removeContainers(runnerId)).removed) {
            exitCode = 137;
            break;
          }
          log(`${runnerId}: Could not remove the container; it is left as it is.`);
          return;
        }
        await sleep(delayMs * REWAIT_UNITS, signal);
        waiting = docker.wait(containerId);
      }
      self.containerRunning = false;
      log(`${runnerId}: Runner exited${exitCode === null ? "" : ` with code ${exitCode}`}.`);
      await report(runnerId, { type: "container_exited", exitCode }, self.keptExit);
      await cleanUp(runnerId, runnerId, self);
    })()
      .catch((error) => log(`${runnerId}: Runner failed: ${message(error)}`))
      .finally(() => launches.delete(runnerId));
  }

  /** Everything on this Mac that carries the mark, as the engine lists it now. */
  async function measured(): Promise<{ inventoryOk: boolean; containers: ContainerItem[]; networks: NetworkItem[] }> {
    const [listed, networks] = [await docker.list(), await docker.networks()];
    const containers = listed.exitCode === 0 ? parseContainerList(listed.stdout).filter((c) => RUNNER_ID_PATTERN.test(c.runnerId)) : [];
    const nets = networks.exitCode === 0 ? parseNetworkList(networks.stdout).filter((n) => RUNNER_ID_PATTERN.test(n.runnerId)) : [];
    const whole = containers.length <= MAX_RECONCILE_ITEMS && nets.length <= MAX_RECONCILE_ITEMS;
    return {
      inventoryOk: listed.exitCode === 0 && networks.exitCode === 0 && whole,
      containers: containers.slice(0, MAX_RECONCILE_ITEMS),
      networks: nets.slice(0, MAX_RECONCILE_ITEMS),
    };
  }

  /**
   * What is here, and the journal to match: a container that ended a moment ago is
   * unlisted before its launch has said so, and would read as one that was lost.
   */
  async function measuredWithExits() {
    const found = await measured();
    if (!found.inventoryOk) return found;
    const present = new Set(found.containers.map((c) => c.runnerId));
    const ending = [...launches.values()].filter((l) => l.started && !present.has(l.runnerId)).map((l) => l.exitKept);
    if (ending.length) await Promise.race([Promise.all(ending), sleep(delayMs * EXIT_KNOWN_UNITS, AbortSignal.any([signal, interrupt.signal]))]);
    return found;
  }

  /** What of the journal fits in one request. Anything older than that is sent first, by itself. */
  async function journalToTell(): Promise<JournalEntry[]> {
    const size = (entries: JournalEntry[]) => Buffer.byteLength(JSON.stringify(entries));
    while (size(deps.journal.entries()) > MAX_RECONCILE_JOURNAL_BYTES) {
      if (!(await send(deps.journal.entries()[0]!))) break;
    }
    const entries = deps.journal.entries();
    while (size(entries) > MAX_RECONCILE_JOURNAL_BYTES) entries.pop();
    return entries;
  }

  /** Says what is really here, does exactly what the server answers, and says how that went. */
  async function reconcile(cause: ReconcileCause, gapMs: number): Promise<void> {
    // A ticket this process held across a sleep has expired.
    if (cause === "wake") {
      for (const current of launches.values()) {
        if (current.containerRunning) continue;
        current.stopRequested = true;
        current.released = true;
      }
    }
    era++;
    const until = AbortSignal.any([signal, interrupt.signal]);
    const errors: Facts["errors"] = [];
    const host = await platform.measureHost(deps.runner, deps.processArch, errors);
    hostFacts = host;
    const measuredAt = now();
    const engine = await measureEngine(docker, deps.env, errors);
    engineOk = engineVerdict(engine, errors.filter((e) => e.check.startsWith("engine")), ownArch(host));
    noteOfferings(host, engine, measuredAt);
    // Before the containers are listed: a launch whose container appears meanwhile is then in
    // both, never in neither, which would read as a launch that came to nothing.
    const launching = [...launches.values()].filter((l) => !l.started && !l.stopRequested).map((l) => l.runnerId);
    const found = await measuredWithExits();
    // Those being retried as well: without them a container that ended reads as one that was lost.
    const sent = await journalToTell();
    const answer = await client.reconcile(
      {
        workerVersion: VERSION,
        sessionId: deps.sessionId,
        cause,
        gapMs,
        maxRunners: await maxRunners(),
        host,
        engine: { facts: engine, errors: errors.filter((e) => e.check.startsWith("engine")), ...(await perRunner()) },
        ...found,
        launching,
        journal: sent,
      },
      until
    );
    for (const entry of sent) await deps.journal.remove(entry);
    telling = false;

    // A launch the server has cancelled must never be claimed.
    for (const runnerId of answer.cancelled) {
      const current = launches.get(runnerId);
      if (current) current.stopRequested = true;
    }
    const removed: Array<{ runnerId: string; removed: boolean; detail?: string }> = [];
    for (const decision of answer.decisions) {
      if (!RUNNER_ID_PATTERN.test(decision.runnerId)) continue;
      const current = launches.get(decision.runnerId);
      if (decision.action === "remove") {
        log(`${current?.name ?? decision.runnerId}: Removing (${decision.reason}).`);
        if (current) current.stopRequested = true;
        removed.push({ runnerId: decision.runnerId, ...(await removeContainers(decision.runnerId)) });
      } else if (decision.action === "leave") {
        log(`${decision.runnerId}: Left alone: the server has no record of it. See \`running-man-worker cleanup\`.`);
      } else if (!current) {
        const container = found.containers.find((c) => c.runnerId === decision.runnerId && c.state === "running");
        if (container) adopt(container);
      }
    }
    const left = await measuredWithExits();
    // What ended meanwhile is told before it is seen to be missing.
    await flush();
    era++;
    try {
      await client.reconcileResult(answer.reconciliationId, { removed, ...left }, until);
    } catch (error) {
      if (!(error instanceof WorkerApiError && error.status === 409)) throw error;
      log("A newer reconciliation replaced this one.");
    }
    log("Reconciled with the server.");
    await deps.onReconciled?.(cause);
  }

  /** The early check the server asks for. Runs beside the loop: a first pull takes minutes. */
  function check(imageRef: string, trigger: "requested" | "image_changed", offering?: string): void {
    if (!isValidImageRef(imageRef)) return;
    const asked = archFor(offering);
    if (asked === undefined) {
      log(`Ignoring a check for ${offering!.slice(0, 80)}, which this worker cannot run.`);
      return;
    }
    if (checking) {
      if (!measuring && trigger === "requested") askedAgain = { imageRef, offering };
      return;
    }
    checking = measuring = true;
    void (async () => {
      let verification: Facts;
      let isolation: Isolation | undefined;
      let begun: number;
      let arch: OfferingArch;
      // Measured on both sides of a sleep or a reconciliation, it would pass for one made since.
      do {
        begun = era;
        verification = await collectFacts(deps.runner, { imageRef, env: deps.env, processArch: deps.processArch, platform, arch: asked ?? undefined });
        arch = asked ?? ownArch(verification.host);
        // With the checks and from the image they verified; never for each launch.
        const imageId = verification.image.id;
        isolation =
          evaluateNative(arch, verification).pass && imageId && !signal.aborted
            ? await measureIsolation(docker, { imageId, now, platform: enginePlatform(arch) })
            : undefined;
        noticeSleep();
      } while (begun !== era && !signal.aborted);
      measuring = false;
      lastImage = { ref: imageRef, id: verification.image.id, at: now(), offering };
      if (verification.image.id) await sayImageUser(imageRef, verification.image.id);
      if (verification.image.id) await deps.onImage?.(verification.image.id);
      if (isolation) {
        if (isolation.result !== isolationSaid) log(`${isolationSentences(machine)[isolation.result]} (${isolation.observed})`);
        isolationSaid = isolation.result;
        await deps.onIsolation?.(isolation);
      }
      // Which offering was measured: the one asked for, else this machine's own.
      const measured = offering ?? offeringKey({ os: "linux", arch, method: "docker-container" });
      await client.checks({ imageRef, verification, trigger, offering: measured, ...(isolation ? { isolation } : {}) });
    })()
      .catch((error) => log(`Could not send the image check: ${message(error)}`))
      .finally(() => {
        checking = measuring = false;
        const again = askedAgain;
        askedAgain = null;
        if (again !== null && !signal.aborted) check(again.imageRef, "requested", again.offering);
      });
  }

  /** Read from the image, never from its name; said once for each image. */
  async function sayImageUser(imageRef: string, imageId: string): Promise<void> {
    const user = await measureImageUser(docker, imageId);
    const said = `${imageId} ${user}`;
    if (said === imageUserSaid) return;
    imageUserSaid = said;
    if (user === null) log(`Note: could not read which user ${imageRef} runs as.`);
    else if (!isRootUser(user)) log(`${imageRef} runs as the user "${user}", not as root.`);
    else {
      const { limits } = await readResources();
      log(
        `Warning: ${imageRef} is configured to run as root. ` +
          (limits.hardened ? "Hardening takes root's capabilities away in the container." : "Hardening is off, so it has root's usual capabilities in the container.") +
          " An image with a non-root USER is safer."
      );
    }
  }

  /** Another image behind the same name is looked at before anything is started from it. */
  async function watchImage(): Promise<void> {
    if (!lastImage || checking || now() - lastImage.at < IMAGE_EVERY_MS) return;
    lastImage.at = now();
    const id = await measureImageId(docker, lastImage.ref);
    if (id !== null && id !== lastImage.id) check(lastImage.ref, "image_changed", lastImage.offering);
  }

  async function begin(start: StartRunner): Promise<void> {
    // These reach a command line, so only accept the shapes the server generates.
    if (!RUNNER_ID_PATTERN.test(start.id) || !RUNNER_NAME_PATTERN.test(start.name) || !isValidImageRef(start.imageRef)) {
      log("Ignoring a start command with unexpected values.");
      return;
    }
    if (launches.has(start.id)) return;
    const limit = await maxRunners();
    const present = await occupying();
    // An engine that is down is for the checks to report; they come before the second look.
    if (present && !present.has(start.id) && present.size >= limit) return decline(start, limit);
    const self = newLaunch(start.id, start.name, false);
    launches.set(start.id, self);
    self.done = launch(start, self)
      .catch((error) => log(`${start.name}: Runner failed: ${message(error)}`))
      .finally(() => launches.delete(start.id));
  }

  async function stop(current: Launch): Promise<void> {
    current.stopRequested = true;
    if (current.containerRunning) await removeContainers(current.runnerId);
    // With no `docker run` under way none will come.
    else current.released = true;
  }

  /** The server has withdrawn the registration; only a job already here may keep the container. */
  async function retire(runnerId: string): Promise<void> {
    const current = launches.get(runnerId);
    // The launch notices before its `docker run` and reports the rest itself.
    if (current && !current.containerRunning) {
      current.stopRequested = true;
      return;
    }
    const listed = await docker.list(runnerId);
    const container = listed.exitCode === 0 ? parseContainerList(listed.stdout)[0] : undefined;
    if (listed.exitCode === 0 && !container) {
      // Still being created: the server asks again.
      if (current) return;
      return removeAndReport(runnerId);
    }
    const job = container ? jobProcess(await docker.top(container.containerId)) : "unknown";
    if (job !== "none") {
      log(`${current?.name ?? runnerId}: Not retiring: ${job === "running" ? "a job is running" : "cannot tell whether a job is running"}.`);
      await report(runnerId, { type: "retire_declined", reason: job === "running" ? "job_running" : "cannot_tell" });
      return;
    }
    log(`${current?.name ?? runnerId}: Retiring the idle runner.`);
    if (current) await stop(current);
    else await removeAndReport(runnerId);
  }

  /** What is really there, asked of the engine rather than remembered. */
  async function inventory(): Promise<{ inventoryOk: boolean; runners: InventoryEntry[] }> {
    const listed = await docker.list();
    const found = new Set(
      listed.exitCode === 0 ? parseContainerList(listed.stdout).map((c) => c.runnerId).filter((id) => RUNNER_ID_PATTERN.test(id)) : []
    );
    const runners: InventoryEntry[] = [...found].map((runnerId) => ({ runnerId, container: "running" }));
    for (const runnerId of launches.keys()) if (!found.has(runnerId)) runners.push({ runnerId, container: "absent" });
    return { inventoryOk: listed.exitCode === 0 && runners.length <= MAX_INVENTORY, runners: runners.slice(0, MAX_INVENTORY) };
  }

  /** At most every 30 seconds; observations only, the server decides. */
  async function engine(): Promise<EngineReport | undefined> {
    const at = now();
    if (engineMeasuredAt !== null && at - engineMeasuredAt < ENGINE_EVERY_MS) return undefined;
    engineMeasuredAt = at;
    const errors: Facts["errors"] = [];
    // What the machine is does not change while this runs: measured once, and again at every reconciliation.
    hostFacts ??= await platform.measureHost(deps.runner, deps.processArch, []);
    const facts = await measureEngine(docker, deps.env, errors, (info, endpoint) => deps.activity?.noteEngine(engineNote(info, platform.name, endpoint)));
    const ok = engineVerdict(facts, errors, ownArch(hostFacts));
    noteOfferings(hostFacts, facts, at);
    if (engineOk !== null && ok !== engineOk) owed = { cause: ok ? "engine_restored" : "engine_stopped", gapMs: 0 };
    engineOk = ok;
    return { measuredAgoMs: Math.max(0, now() - at), facts, errors, ...(await perRunner()) };
  }

  async function stopAll(): Promise<void> {
    const remaining = [...launches.values()];
    for (const current of remaining) await stop(current);
    await Promise.all(remaining.map((current) => current.done));
  }

  const backoff = createBackoff(deps.random);
  /** The delays are those of a 1 s unit; tests shorten the unit. */
  const wait = () => sleep((backoff.next() * delayMs) / 1000, AbortSignal.any([signal, interrupt.signal]));
  let contact = null as boolean | null;
  let lostAt: number | null = null;

  const detector = createWakeDetector(clocks, deps.wakeEveryMs);
  function noticeSleep(): void {
    const gap = detector.check();
    if (gap === null) return;
    log(`This ${machine} was asleep for about ${Math.round(gap / 1000)} s.`);
    owed = { cause: "wake", gapMs: gap };
    era++;
    backoff.reset();
    interrupt.abort();
  }
  const watchingSleep = setInterval(noticeSleep, deps.wakeEveryMs ?? WAKE_EVERY_MS);
  /** Reconciliations asked for one after another, with nothing else in between. */
  let resyncs = 0;
  const resyncBackoff = createBackoff(deps.random);

  /** Contact is gone, or the credential is: the only two ways a request here matters. */
  async function failed(error: unknown): Promise<void> {
    await deps.onContact?.(false, message(error));
    if (error instanceof WorkerApiError && error.status === 401) {
      await stopAll();
      throw new CredentialRefused(machine);
    }
    if (contact !== false) log(`Cannot reach the server: ${message(error)}. Retrying.`);
    contact = false;
    lostAt ??= now();
    await wait();
  }

  try {
    log("Waiting for work. Press Ctrl-C to stop.");
    while (!signal.aborted) {
      if (interrupt.signal.aborted) interrupt = new AbortController();
      const reconciling = owed as Owed | null;
      if (reconciling) {
        owed = null;
        telling = true;
        try {
          await reconcile(reconciling.cause, reconciling.gapMs);
          backoff.reset();
        } catch (error) {
          if (signal.aborted) break;
          // Cut short on purpose, after a sleep, which is what is owed now.
          if (interrupt.signal.aborted) continue;
          if (error instanceof WorkerApiError && error.status === 404) {
            log("The server cannot reconcile; update it to the same version as this worker.");
          } else {
            owed ??= reconciling;
            telling = false;
            await failed(error);
            continue;
          }
        } finally {
          telling = false;
        }
      }

      const request: PollRequest = {
        workerVersion: VERSION,
        sessionId: deps.sessionId,
        maxRunners: await maxRunners(),
        ...(await inventory()),
        engine: await engine(),
        ...offeringsNow(),
        ...(deps.install ? { install: deps.install } : {}),
      };
      // Last, so that "how long ago" is said as the poll leaves.
      const activity = deps.activity?.report();
      if (activity) request.activity = activity;
      let command;
      try {
        command = await client.poll(request, AbortSignal.any([signal, interrupt.signal]));
      } catch (error) {
        if (signal.aborted) break;
        // The measurement did not arrive.
        if (request.engine) engineMeasuredAt = null;
        // Cut short on purpose, after a sleep.
        if (interrupt.signal.aborted) continue;
        await failed(error);
        continue;
      }
      // The server has them: they are not sent again.
      if (activity) deps.activity?.accepted(activity);
      if (contact === false) log("Back in contact.");
      await deps.onContact?.(true, "connected");
      contact = true;
      backoff.reset();
      const outage = lostAt === null ? 0 : now() - lostAt;
      lostAt = null;
      if (outage >= OUTAGE_RECONCILE_MS) owed ??= { cause: "contact_restored", gapMs: outage };

      if (command.command !== "resync") {
        resyncs = 0;
        resyncBackoff.reset();
      }
      switch (command.command) {
        case "resync":
          owed ??= { cause: "server_requested", gapMs: 0 };
          // Something the last one could not settle: an engine that lists containers but not networks, say.
          if (++resyncs > 1) await sleep((resyncBackoff.next() * delayMs) / 1000, AbortSignal.any([signal, interrupt.signal]));
          continue;
        case "check":
          check(command.imageRef, "requested", command.offering);
          break;
        case "start":
          await begin(command.runner);
          break;
        case "stop": {
          const current = launches.get(command.runnerId);
          log(`${current?.name ?? command.runnerId}: Stop requested.`);
          if (current) await stop(current);
          else if (RUNNER_ID_PATTERN.test(command.runnerId)) await removeAndReport(command.runnerId);
          break;
        }
        case "retire":
          if (RUNNER_ID_PATTERN.test(command.runnerId)) await retire(command.runnerId);
          break;
        case "cleanup":
          if (RUNNER_ID_PATTERN.test(command.runnerId)) await cleanUpAfter(command.runnerId);
          break;
        case "none":
        default:
          await flush(true);
          await watchImage();
          // The server holds the poll; this only guards against a hot loop.
          await sleep(Math.min(delayMs, 250), AbortSignal.any([signal, interrupt.signal]));
          break;
      }
    }

    if (launches.size > 0) {
      log("Stopping: removing the active runner containers first.");
      await stopAll();
    }
  } finally {
    clearInterval(watchingSleep);
  }
}

export class CredentialRefused extends Error {
  constructor(noun: "Mac" | "host" = "Mac") {
    super(`The server no longer accepts this ${noun}'s credential. Run \`unpair\`, then pair again.`);
  }
}
