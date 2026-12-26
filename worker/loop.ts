/**
 * The `run` command: poll, verify, claim, run containers up to this Mac's limit,
 * report, clean up. Polling continues while runners are up so that stop and
 * retire can arrive.
 */
import { DEFAULT_SLOTS } from "../shared/capacity";
import { isValidImageRef, RUNNER_ID_PATTERN, RUNNER_NAME_PATTERN } from "../shared/labels";
import { MAX_INVENTORY, type EngineReport, type InventoryEntry, type PollRequest, type RunnerEventReport, type StartRunner } from "../shared/protocol";
import { VERSION } from "../shared/version";
import { evaluate, type Facts } from "../shared/verification";
import { WorkerApiError, type WorkerClient } from "./client";
import { createDocker, jobProcess, parseContainerList } from "./docker";
import type { CommandResult, CommandRunner } from "./exec";
import { collectFacts, measureEngine } from "./facts";
import type { Limit } from "./limits";

export interface LoopDeps {
  client: WorkerClient;
  runner: CommandRunner;
  env: Record<string, string | undefined>;
  processArch: string;
  log: (line: string) => void;
  signal: AbortSignal;
  /** Delay between retries and while waiting for the container to appear. */
  delayMs?: number;
  onContact?: (ok: boolean, message: string) => void | Promise<void>;
  /** The Mac owner's limit, read before every poll and every start. */
  limit?: () => Promise<Limit>;
  /** For pacing the engine measurement. */
  now?: () => number;
}

/** `docker run` itself failing, as opposed to the runner inside it. */
const DOCKER_FAILURE_EXITS = new Set([125, 126, 127]);
const REPORT_ATTEMPTS = 4;
/** About 8 minutes: how a run ended must outlast a restart of the server. */
const OUTCOME_REPORT_ATTEMPTS = 40;
const MAX_REPORT_BACKOFF = 15;
export const ENGINE_EVERY_MS = 30_000;

interface Launch {
  runnerId: string;
  name: string;
  stopRequested: boolean;
  /** `docker run` has been issued and has not returned. */
  containerRunning: boolean;
  /** Its container is gone, or will never exist: it no longer counts towards the limit. */
  released: boolean;
  done: Promise<void>;
}

export async function runLoop(deps: LoopDeps): Promise<void> {
  const { client, log, signal } = deps;
  const docker = createDocker(deps.runner);
  const delayMs = deps.delayMs ?? 1000;
  const now = deps.now ?? Date.now;
  const readLimit = deps.limit ?? (async (): Promise<Limit> => ({ maxRunners: DEFAULT_SLOTS }));
  const launches = new Map<string, Launch>();
  let engineMeasuredAt: number | null = null;
  let limitWarning: string | undefined;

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

  async function report(runnerId: string, event: RunnerEventReport): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await client.report(runnerId, event);
        return;
      } catch (error) {
        const final = error instanceof WorkerApiError && error.status < 500;
        const attempts = event.type === "container_started" || signal.aborted ? REPORT_ATTEMPTS : OUTCOME_REPORT_ATTEMPTS;
        if (final || attempt >= attempts) {
          log(`Could not report ${event.type}: ${message(error)}`);
          return;
        }
        if (attempt === REPORT_ATTEMPTS) log(`Cannot report ${event.type} yet: ${message(error)}. Still trying.`);
        await sleep(delayMs * Math.min(attempt, MAX_REPORT_BACKOFF), signal.aborted ? undefined : signal);
      }
    }
  }

  /** Removes a runner's containers and network, and confirms no container is left. */
  async function removeContainers(runnerId: string, name?: string): Promise<{ removed: boolean; detail?: string }> {
    if (name) await docker.remove(name);
    let listed = await docker.list(runnerId);
    if (listed.exitCode !== 0) return { removed: false, detail: `docker ps failed: ${listed.stderr.trim().slice(0, 200)}` };
    let left = parseContainerList(listed.stdout);
    if (left.length > 0) {
      for (const container of left) await docker.remove(container.containerId);
      listed = await docker.list(runnerId);
      if (listed.exitCode === 0) left = parseContainerList(listed.stdout);
      if (left.length > 0) return { removed: false, detail: `${left.length} container(s) still present` };
    }
    // Best effort: a network that stays behind is removed at the next start-up.
    await docker.networkRemove(runnerId);
    return { removed: true };
  }

  async function cleanUp(runnerId: string, name?: string, self?: Launch): Promise<void> {
    const result = await removeContainers(runnerId, name);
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
      claimed = await client.claim(start.id, { launchId: start.launchId, verification: facts });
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
    const running = docker.runRunner({ name: start.name, runnerId: start.id, imageId, jitConfig }).then((r) => (result = r));

    // `docker run` stays attached, so look for the container to report it started.
    let containerId: string | null = null;
    while (!result && !containerId) {
      const listed = await docker.list(start.id);
      containerId = (listed.exitCode === 0 && parseContainerList(listed.stdout)[0]?.containerId) || null;
      if (!containerId && !result) await Promise.race([sleep(delayMs), running]);
    }
    if (containerId) {
      // A stop may have arrived before the container existed.
      if (self.stopRequested) await docker.remove(start.name);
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
    if (current.containerRunning) await docker.remove(current.name);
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
    const name = current?.name ?? container?.containerId;
    const job = name ? jobProcess(await docker.top(name)) : "unknown";
    if (job !== "none") {
      log(`${current?.name ?? runnerId}: Not retiring: ${job === "running" ? "a job is running" : "cannot tell whether a job is running"}.`);
      await report(runnerId, { type: "retire_declined", reason: job === "running" ? "job_running" : "cannot_tell" });
      return;
    }
    log(`${current?.name ?? runnerId}: Retiring the idle runner.`);
    if (current) await stop(current);
    else await removeAndReport(runnerId);
  }

  /** Containers and networks left over from a worker that did not exit cleanly. */
  async function removeOrphans(): Promise<void> {
    const listed = await docker.list();
    if (listed.exitCode !== 0) return;
    for (const runnerId of new Set(parseContainerList(listed.stdout).map((c) => c.runnerId))) {
      if (!RUNNER_ID_PATTERN.test(runnerId)) continue;
      log(`Removing a leftover container of ${runnerId}.`);
      await removeAndReport(runnerId);
    }
    const networks = await docker.networks();
    if (networks.exitCode !== 0) return;
    for (const name of networks.stdout.split("\n").map((line) => line.trim())) {
      const runnerId = name.startsWith("rm-") ? name.slice(3) : "";
      // Fails harmlessly while a container is still attached.
      if (RUNNER_ID_PATTERN.test(runnerId)) await docker.networkRemove(runnerId);
    }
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
    return { measuredAgoMs: Math.max(0, now() - at), facts, errors };
  }

  async function stopAll(): Promise<void> {
    const remaining = [...launches.values()];
    for (const current of remaining) await stop(current);
    await Promise.all(remaining.map((current) => current.done));
  }

  await removeOrphans();
  log("Waiting for work. Press Ctrl-C to stop.");
  let contact: boolean | null = null;

  while (!signal.aborted) {
    const request: PollRequest = {
      workerVersion: VERSION,
      maxRunners: await maxRunners(),
      ...(await inventory()),
      engine: await engine(),
    };
    let command;
    try {
      command = await client.poll(request, signal);
    } catch (error) {
      if (signal.aborted) break;
      // The measurement did not arrive.
      if (request.engine) engineMeasuredAt = null;
      await deps.onContact?.(false, message(error));
      if (error instanceof WorkerApiError && error.status === 401) {
        await stopAll();
        throw new Error("The server no longer accepts this Mac's credential. Run `unpair`, then pair again.");
      }
      if (contact !== false) log(`Cannot reach the server: ${message(error)}. Retrying.`);
      contact = false;
      await sleep(delayMs * 5, signal);
      continue;
    }
    if (contact === false) log("Back in contact.");
    await deps.onContact?.(true, "connected");
    contact = true;

    switch (command.command) {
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
        // The server holds the poll; this only guards against a hot loop.
        await sleep(Math.min(delayMs, 250), signal);
        break;
    }
  }

  if (launches.size > 0) {
    log("Stopping: removing the active runner containers first.");
    await stopAll();
  }
}
