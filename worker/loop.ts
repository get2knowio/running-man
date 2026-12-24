/**
 * The `run` command: poll, verify, claim, run one container, report, clean up.
 * Polling continues while a runner is up so that stop can arrive.
 */
import { isValidImageRef, RUNNER_ID_PATTERN, RUNNER_NAME_PATTERN } from "../shared/labels";
import type { PollRequest, RunnerEventReport, StartRunner } from "../shared/protocol";
import { VERSION } from "../shared/version";
import { evaluate } from "../shared/verification";
import { WorkerApiError, type WorkerClient } from "./client";
import { createDocker, parseContainerList } from "./docker";
import type { CommandResult, CommandRunner } from "./exec";
import { collectFacts } from "./facts";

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
}

/** `docker run` itself failing, as opposed to the runner inside it. */
const DOCKER_FAILURE_EXITS = new Set([125, 126, 127]);
const REPORT_ATTEMPTS = 4;
/** About 8 minutes: how a run ended must outlast a restart of the server. */
const OUTCOME_REPORT_ATTEMPTS = 40;
const MAX_REPORT_BACKOFF = 15;

interface Active {
  runnerId: string;
  name: string;
  stopRequested: boolean;
  containerRunning: boolean;
  done: Promise<void>;
}

export async function runLoop(deps: LoopDeps): Promise<void> {
  const { client, log, signal } = deps;
  const docker = createDocker(deps.runner);
  const delayMs = deps.delayMs ?? 1000;
  let active: Active | null = null;
  /** A start delivered while the previous launch was still winding down. It is delivered only once. */
  let next: StartRunner | null = null;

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

  /** Removes a runner's containers and confirms none is left. */
  async function removeContainers(runnerId: string, name?: string): Promise<{ removed: boolean; detail?: string }> {
    if (name) await docker.remove(name);
    let listed = await docker.list(runnerId);
    if (listed.exitCode !== 0) return { removed: false, detail: `docker ps failed: ${listed.stderr.trim().slice(0, 200)}` };
    const left = parseContainerList(listed.stdout);
    if (left.length === 0) return { removed: true };
    for (const container of left) await docker.remove(container.containerId);
    listed = await docker.list(runnerId);
    const remaining = listed.exitCode === 0 ? parseContainerList(listed.stdout).length : left.length;
    return remaining === 0 ? { removed: true } : { removed: false, detail: `${remaining} container(s) still present` };
  }

  async function cleanUp(runnerId: string, name?: string): Promise<void> {
    const result = await removeContainers(runnerId, name);
    log(result.removed ? "Cleanup complete." : `Cleanup incomplete: ${result.detail}`);
    await report(runnerId, { type: "cleanup", containerRemoved: result.removed, detail: result.detail });
  }

  async function launch(start: StartRunner, self: Omit<Active, "done">): Promise<void> {
    log(`Start requested: ${start.name}. Checking this Mac...`);
    const facts = await collectFacts(deps.runner, { imageRef: start.imageRef, env: deps.env, processArch: deps.processArch });
    for (const reason of evaluate(facts).reasons) log(`  refused (${reason.code}): ${reason.message}`);
    if (self.stopRequested) return log("Stopped before launch.");

    // Claim even after a local refusal: the server decides and records the reason.
    let claimed;
    try {
      claimed = await client.claim(start.id, { launchId: start.launchId, verification: facts });
    } catch (error) {
      log(`Claim refused: ${message(error)}`);
      return;
    }
    const { jitConfig } = claimed;
    const imageId = facts.image.id;
    if (!imageId || claimed.imageId !== imageId || !evaluate(facts).pass) {
      await report(start.id, { type: "start_failed", reason: "the claim did not match what this Mac verified" });
      return;
    }
    if (self.stopRequested) {
      await report(start.id, { type: "container_exited", exitCode: 0 });
      return cleanUp(start.id);
    }

    log(`Verified. Starting ${start.name}.`);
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
      log(`The container could not be started: ${reason}`);
      await report(start.id, { type: "start_failed", reason: reason.slice(-400) });
    } else {
      // A container too short-lived to be seen did still start.
      if (!containerId) await report(start.id, { type: "container_started", containerId: start.name });
      log(`Runner exited with code ${finished.exitCode}.`);
      await report(start.id, { type: "container_exited", exitCode: finished.exitCode });
    }
    await cleanUp(start.id, start.name);
  }

  function begin(start: StartRunner): void {
    // These reach a command line, so only accept the shapes the server generates.
    if (!RUNNER_ID_PATTERN.test(start.id) || !RUNNER_NAME_PATTERN.test(start.name) || !isValidImageRef(start.imageRef)) {
      log("Ignoring a start command with unexpected values.");
      return;
    }
    const self: Active = { runnerId: start.id, name: start.name, stopRequested: false, containerRunning: false, done: Promise.resolve() };
    active = self;
    self.done = launch(start, self)
      .catch((error) => log(`Runner ${start.name} failed: ${message(error)}`))
      .finally(() => {
        active = null;
        const start = next;
        next = null;
        if (start && !signal.aborted) begin(start);
      });
  }

  async function stop(current: Active): Promise<void> {
    current.stopRequested = true;
    if (current.containerRunning) await docker.remove(current.name);
  }

  /** Containers left over from a worker that did not exit cleanly. */
  async function removeOrphans(): Promise<void> {
    const listed = await docker.list();
    if (listed.exitCode !== 0) return;
    for (const runnerId of new Set(parseContainerList(listed.stdout).map((c) => c.runnerId))) {
      if (!RUNNER_ID_PATTERN.test(runnerId)) continue;
      log(`Removing a leftover container of ${runnerId}.`);
      const result = await removeContainers(runnerId);
      await report(runnerId, { type: "container_exited", exitCode: 137 });
      await report(runnerId, { type: "cleanup", containerRemoved: result.removed, detail: result.detail });
    }
  }

  await removeOrphans();
  log("Waiting for work. Press Ctrl-C to stop.");
  let contact: boolean | null = null;

  while (!signal.aborted) {
    // Read through a function-scoped copy: `active` changes while we await.
    const current = active as Active | null;
    const request: PollRequest = {
      workerVersion: VERSION,
      active: current ? { runnerId: current.runnerId, container: current.containerRunning ? "running" : "absent" } : undefined,
    };
    let command;
    try {
      command = await client.poll(request, signal);
    } catch (error) {
      if (signal.aborted) break;
      await deps.onContact?.(false, message(error));
      if (error instanceof WorkerApiError && error.status === 401) {
        const stopping = active as Active | null;
        next = null;
        if (stopping) {
          await stop(stopping);
          await stopping.done;
        }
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

    const busy = active as Active | null;
    switch (command.command) {
      case "start":
        if (busy) {
          log(`Start requested: ${command.runner.name}. Waiting for ${busy.name} to be cleaned up first.`);
          next = command.runner;
        } else begin(command.runner);
        break;
      case "stop":
        log("Stop requested.");
        if (busy?.runnerId === command.runnerId) await stop(busy);
        else if (RUNNER_ID_PATTERN.test(command.runnerId)) {
          const result = await removeContainers(command.runnerId);
          await report(command.runnerId, { type: "container_exited", exitCode: 137 });
          await report(command.runnerId, { type: "cleanup", containerRemoved: result.removed, detail: result.detail });
        }
        break;
      case "cleanup":
        if (busy?.runnerId !== command.runnerId && RUNNER_ID_PATTERN.test(command.runnerId)) await cleanUp(command.runnerId);
        break;
      case "none":
      default:
        // The server holds the poll; this only guards against a hot loop.
        await sleep(Math.min(delayMs, 250), signal);
        break;
    }
  }

  const remaining = active as Active | null;
  if (remaining) {
    log("Stopping: removing the active runner container first.");
    await stop(remaining);
    await remaining.done;
  }
}
