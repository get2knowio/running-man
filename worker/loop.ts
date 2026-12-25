/**
 * The `run` command: say what is on this Mac, then poll, verify, claim, run
 * containers up to this Mac's limit, report, clean up. Polling continues while
 * runners are up so that stop and retire can arrive. Containers kept from an
 * earlier process are adopted, never swept away.
 */
import { DEFAULT_SLOTS } from "../shared/capacity";
import { isValidImageRef, RUNNER_ID_PATTERN, RUNNER_NAME_PATTERN } from "../shared/labels";
import {
  MAX_INVENTORY,
  MAX_RECONCILE_ITEMS,
  type ContainerItem,
  type EngineReport,
  type InventoryEntry,
  type JournalEntry,
  type NetworkItem,
  type PollRequest,
  type ReconcileCause,
  type RunnerEventReport,
  type StartRunner,
} from "../shared/protocol";
import { VERSION } from "../shared/version";
import { WAKE_EVERY_MS } from "../shared/recovery";
import { evaluate, evaluateEngine, type Facts } from "../shared/verification";
import { createBackoff } from "./backoff";
import { WorkerApiError, type WorkerClient } from "./client";
import { createDocker, jobProcess, parseContainerList, parseNetworkList } from "./docker";
import type { CommandResult, CommandRunner } from "./exec";
import { collectFacts, measureEngine, measureHost, measureImageId } from "./facts";
import type { Journal } from "./journal";
import type { Limit } from "./limits";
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
  log: (line: string) => void;
  signal: AbortSignal;
  /** Delay between retries and while waiting for the container to appear. */
  delayMs?: number;
  onContact?: (ok: boolean, message: string) => void | Promise<void>;
  onReconciled?: (cause: ReconcileCause) => void | Promise<void>;
  /** The Mac owner's limit, read before every poll and every start. */
  limit?: () => Promise<Limit>;
  /** For pacing measurements and noticing sleep. */
  clocks?: WakeClocks;
  /** How often to look for a sleep; tests make this short. */
  wakeEveryMs?: number;
  random?: () => number;
}

/** `docker run` itself failing, as opposed to the runner inside it. */
const DOCKER_FAILURE_EXITS = new Set([125, 126, 127]);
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
  done: Promise<void>;
}

export async function runLoop(deps: LoopDeps): Promise<void> {
  const { client, log, signal } = deps;
  const docker = createDocker(deps.runner);
  const delayMs = deps.delayMs ?? 1000;
  const clocks = deps.clocks ?? systemClocks;
  const now = clocks.wall;
  const readLimit = deps.limit ?? (async (): Promise<Limit> => ({ maxRunners: DEFAULT_SLOTS }));
  const launches = new Map<string, Launch>();
  let engineMeasuredAt: number | null = null;
  let limitWarning: string | undefined;
  /** A reconciliation that is owed, and why. */
  type Owed = { cause: ReconcileCause; gapMs: number };
  let owed = { cause: "start", gapMs: 0 } as Owed | null;
  let engineOk: boolean | null = null;
  let checking = false;
  let lastImage: { ref: string; id: string | null; at: number } | null = null;
  /** Ended to cut short whatever is being waited for, after a sleep. */
  let interrupt = new AbortController();
  const delivering = new Set<JournalEntry>();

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

  /** One try; false when it is worth another later. */
  async function deliver(entry: JournalEntry): Promise<boolean> {
    try {
      await client.report(entry.runnerId, entry.event);
    } catch (error) {
      // A refusal is final: it would be refused again.
      if (!(error instanceof WorkerApiError && error.status < 500 && error.status !== 401)) return false;
      log(`Could not report ${entry.event.type}: ${message(error)}`);
    }
    await deps.journal.remove(entry);
    return true;
  }

  /** Sends this entry after anything older about the same runner: a removal must not arrive before the exit. */
  async function deliverInOrder(entry: JournalEntry): Promise<boolean> {
    for (const older of deps.journal.entries()) {
      if (older === entry) break;
      if (older.runnerId !== entry.runnerId || delivering.has(older)) continue;
      if (!(await deliver(older))) return false;
    }
    return !deps.journal.entries().includes(entry) || deliver(entry);
  }

  /** Saved first, then sent. What cannot be sent now is kept, however long it takes. */
  async function report(runnerId: string, event: RunnerEventReport): Promise<void> {
    const entry = await deps.journal.append(runnerId, event, now());
    delivering.add(entry);
    try {
      for (let attempt = 1; attempt <= REPORT_ATTEMPTS; attempt++) {
        if (await deliverInOrder(entry)) return;
        if (attempt < REPORT_ATTEMPTS) await sleep(delayMs * attempt, signal.aborted ? undefined : signal);
      }
      log(`Cannot report ${event.type} yet. It is kept and will be sent when the server answers.`);
    } finally {
      delivering.delete(entry);
    }
  }

  /** What earlier attempts, or an earlier process, left behind. In order. */
  async function flush(): Promise<void> {
    for (const entry of deps.journal.entries()) {
      if (delivering.has(entry)) continue;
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

  /** Reports a container that no launch is looking after as gone. */
  async function removeAndReport(runnerId: string): Promise<void> {
    const result = await removeContainers(runnerId);
    await report(runnerId, { type: "container_exited", exitCode: 137 });
    await report(runnerId, { type: "cleanup", containerRemoved: result.removed, detail: result.detail });
  }

  async function launch(start: StartRunner, self: Launch): Promise<void> {
    const say = (line: string) => log(`${start.name}: ${line}`);
    log(`Start requested: ${start.name}. Checking this Mac...`);
    const facts = await collectFacts(deps.runner, { imageRef: start.imageRef, env: deps.env, processArch: deps.processArch });
    for (const reason of evaluate(facts).reasons) say(`  refused (${reason.code}): ${reason.message}`);
    if (self.stopRequested) return say("Stopped before launch.");
    // Looked at again: a first image pull takes minutes, in which the owner can lower
    // the limit, and a count the engine did not give is not a count below it.
    if (evaluate(facts).pass) {
      const [limit, present] = [await maxRunners(), await occupying()];
      if (present === null || present.size > limit) return decline(start, limit, present === null);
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
      await report(start.id, { type: "start_failed", reason: "the claim did not match what this Mac verified" });
      return cleanUp(start.id, start.name, self);
    }

    const network = self.stopRequested ? null : await docker.networkCreate(start.id);
    if (network && network.exitCode !== 0) {
      const reason = `docker network create: ${network.stderr.trim() || `exit code ${network.exitCode}`}`;
      say(`The container could not be started: ${reason}`);
      await report(start.id, { type: "start_failed", reason: reason.slice(-400) });
      return cleanUp(start.id, start.name, self);
    }
    if (self.stopRequested) {
      await report(start.id, { type: "container_exited", exitCode: 0 });
      return cleanUp(start.id, start.name, self);
    }

    say("Verified. Starting the container.");
    let result: CommandResult | null = null;
    self.containerRunning = true;
    const running = docker
      .runRunner({ name: start.name, runnerId: start.id, hostId: deps.hostId, imageId, jitConfig })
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
      await report(start.id, { type: "container_exited", exitCode: finished.exitCode });
    }
    await cleanUp(start.id, start.name, self);
  }

  /** Before `claim`, so GitHub is never asked for a registration. */
  async function decline(start: StartRunner, limit: number, uncounted = false): Promise<void> {
    const why = uncounted ? "the containers already here cannot be counted" : `this Mac allows at most ${limit} runner(s) at once`;
    log(`${start.name}: Declined: ${why}.`);
    await report(start.id, { type: "declined", reason: "local_limit" });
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
    const self: Launch = {
      runnerId,
      name: runnerId,
      stopRequested: false,
      containerRunning: true,
      started: true,
      released: false,
      done: Promise.resolve(),
    };
    launches.set(runnerId, self);
    log(`${runnerId}: Keeping the container that is already running.`);
    self.done = (async () => {
      await report(runnerId, { type: "adopted", containerId });
      const waited = await docker.wait(containerId);
      self.containerRunning = false;
      const code = Number.parseInt(waited.stdout.trim(), 10);
      const exitCode = waited.exitCode === 0 && Number.isSafeInteger(code) ? code : null;
      if (exitCode === null) {
        // Not being able to wait is not the same as the container having gone.
        const listed = await docker.list(runnerId);
        if (listed.exitCode !== 0 || parseContainerList(listed.stdout).some((c) => c.state === "running")) {
          log(`${runnerId}: Could not wait for the container; it is left as it is.`);
          return;
        }
      }
      log(`${runnerId}: Runner exited${exitCode === null ? "" : ` with code ${exitCode}`}.`);
      await report(runnerId, { type: "container_exited", exitCode });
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
    const errors: Facts["errors"] = [];
    const host = await measureHost(deps.runner, deps.processArch, errors);
    const engine = await measureEngine(docker, deps.env, errors);
    engineOk = evaluateEngine(engine, errors.filter((e) => e.check.startsWith("engine"))).pass;
    const found = await measured();
    const sent = deps.journal.entries().filter((entry) => !delivering.has(entry));
    const answer = await client.reconcile(
      {
        workerVersion: VERSION,
        sessionId: deps.sessionId,
        cause,
        gapMs,
        maxRunners: await maxRunners(),
        host,
        engine: { facts: engine, errors: errors.filter((e) => e.check.startsWith("engine")) },
        ...found,
        launching: [...launches.values()].filter((l) => !l.started && !l.stopRequested).map((l) => l.runnerId),
        journal: sent,
      },
      signal
    );
    for (const entry of sent) await deps.journal.remove(entry);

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
    try {
      await client.reconcileResult(answer.reconciliationId, { removed, ...(await measured()) });
    } catch (error) {
      if (!(error instanceof WorkerApiError && error.status === 409)) throw error;
      log("A newer reconciliation replaced this one.");
    }
    log("Reconciled with the server.");
    await deps.onReconciled?.(cause);
  }

  /** The early check the server asks for. Runs beside the loop: a first pull takes minutes. */
  function check(imageRef: string, trigger: "requested" | "image_changed"): void {
    if (checking || !isValidImageRef(imageRef)) return;
    checking = true;
    void (async () => {
      const verification = await collectFacts(deps.runner, { imageRef, env: deps.env, processArch: deps.processArch });
      lastImage = { ref: imageRef, id: verification.image.id, at: now() };
      await client.checks({ imageRef, verification, trigger });
    })()
      .catch((error) => log(`Could not send the image check: ${message(error)}`))
      .finally(() => (checking = false));
  }

  /** Another image behind the same name is looked at before anything is started from it. */
  async function watchImage(): Promise<void> {
    if (!lastImage || checking || now() - lastImage.at < IMAGE_EVERY_MS) return;
    lastImage.at = now();
    const id = await measureImageId(docker, lastImage.ref);
    if (id !== null && id !== lastImage.id) check(lastImage.ref, "image_changed");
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
    const self: Launch = {
      runnerId: start.id,
      name: start.name,
      stopRequested: false,
      containerRunning: false,
      started: false,
      released: false,
      done: Promise.resolve(),
    };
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
    const facts = await measureEngine(docker, deps.env, errors);
    const ok = evaluateEngine(facts, errors).pass;
    if (engineOk !== null && ok !== engineOk) owed = { cause: ok ? "engine_restored" : "engine_stopped", gapMs: 0 };
    engineOk = ok;
    return { measuredAgoMs: Math.max(0, now() - at), facts, errors };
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
  const watchingSleep = setInterval(() => {
    const gap = detector.check();
    if (gap === null) return;
    log(`This Mac was asleep for about ${Math.round(gap / 1000)} s.`);
    owed = { cause: "wake", gapMs: gap };
    backoff.reset();
    interrupt.abort();
  }, deps.wakeEveryMs ?? WAKE_EVERY_MS);

  /** Contact is gone, or the credential is: the only two ways a request here matters. */
  async function failed(error: unknown): Promise<void> {
    await deps.onContact?.(false, message(error));
    if (error instanceof WorkerApiError && error.status === 401) {
      await stopAll();
      throw new CredentialRefused();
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
        try {
          await reconcile(reconciling.cause, reconciling.gapMs);
          backoff.reset();
        } catch (error) {
          if (signal.aborted) break;
          if (error instanceof WorkerApiError && error.status === 404) {
            log("The server cannot reconcile; update it to the same version as this worker.");
          } else {
            owed ??= reconciling;
            await failed(error);
            continue;
          }
        }
      }

      const request: PollRequest = {
        workerVersion: VERSION,
        sessionId: deps.sessionId,
        maxRunners: await maxRunners(),
        ...(await inventory()),
        engine: await engine(),
      };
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
      if (contact === false) log("Back in contact.");
      await deps.onContact?.(true, "connected");
      contact = true;
      backoff.reset();
      const outage = lostAt === null ? 0 : now() - lostAt;
      lostAt = null;
      if (outage >= OUTAGE_RECONCILE_MS) owed ??= { cause: "contact_restored", gapMs: outage };

      switch (command.command) {
        case "resync":
          owed ??= { cause: "server_requested", gapMs: 0 };
          continue;
        case "check":
          check(command.imageRef, "requested");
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
          if (!launches.has(command.runnerId) && RUNNER_ID_PATTERN.test(command.runnerId)) await cleanUp(command.runnerId);
          break;
        case "none":
        default:
          await flush();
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
  constructor() {
    super("The server no longer accepts this Mac's credential. Run `unpair`, then pair again.");
  }
}
