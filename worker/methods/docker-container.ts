/**
 * The launch method `docker-container`: a runner is a disposable container of this machine's own
 * container engine, of the machine's own architecture. Every command it may run is in worker/docker.ts;
 * what it measures is in worker/facts.ts. Until issue #59 this was the run loop itself.
 */
import { normalizeArch, offeringKey, type Offering, type OfferingArch } from "../../shared/offerings";
import { capacityRefusal, cpusetFor, isRootUser, parseCpuset, placeSlot, type RunnerLimits } from "../../shared/resources";
import { evaluateNative } from "../../shared/verification";
import { cpusOf, createDocker, HOME_WRITABLE_MARK, RUNNER_HOME_DIR, jobProcess, parseContainerList, parseCpusets, parseHeldSlots, parseNetworkList } from "../docker";
import { collectFacts, measureImageId } from "../facts";
import { measureIsolation } from "../isolation";
import type { LaunchMethod, Measurement, MethodContext } from "../method";
import { enginePlatform, measureOfferings } from "../platform";
import { measureCapacity, measureImageUser } from "../resources";

export const DOCKER_CONTAINER = "docker-container";

/** `docker run` itself failing, as opposed to the runner inside it. */
const DOCKER_FAILURE_EXITS = new Set([125, 126, 127]);

/** The slot a container holds, and the CPUs chosen with it: none when there is no CPU limit. */
interface Held {
  slot: number;
  cpus: number[] | null;
}
interface DockerPlacement extends Held {
  limits: RunnerLimits;
}
/** The architecture a measurement was made for travels with it to the launch. */
interface DockerMeasurement extends Measurement {
  arch: OfferingArch;
}

export function dockerContainer(context: MethodContext): LaunchMethod {
  const { platform, log } = context;
  const docker = createDocker(context.runner);
  /** The image and its user that were last said in the log. */
  let imageUserSaid: string | null = null;

  /** The architecture of the offering a command names; the machine's own where it names none. */
  const archFor = (offering: string | undefined): OfferingArch | undefined =>
    offering === undefined ? undefined : (normalizeArch(offering.split("/")[1]) ?? undefined);

  /** Read from the image, never from its name; said once for each image. */
  async function sayImageUser(imageRef: string, imageId: string): Promise<void> {
    const user = await measureImageUser(docker, imageId);
    const said = `${imageId} ${user}`;
    if (said === imageUserSaid) return;
    imageUserSaid = said;
    if (user === null) log(`Note: could not read which user ${imageRef} runs as.`);
    else if (!isRootUser(user)) log(`${imageRef} runs as the user "${user}", not as root.`);
    else {
      const { limits } = await context.resources();
      log(
        `Warning: ${imageRef} is configured to run as root. ` +
          (limits.hardened ? "Hardening takes root's capabilities away in the container." : "Hardening is off, so it has root's usual capabilities in the container.") +
          " An image with a non-root USER is safer."
      );
    }
  }

  /**
   * Removes a runner's containers and networks, found by the mark and removed by
   * id, and confirms no container is left.
   */
  async function remove(runnerId: string): Promise<{ removed: boolean; detail?: string }> {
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

  return {
    method: DOCKER_CONTAINER,
    runs: (offering: Offering) => offering.os === "linux" && offering.method === DOCKER_CONTAINER && normalizeArch(offering.arch) !== null,
    offerings: async ({ host, engine }) => measureOfferings(platform, host, engine),

    // A check and a launch measure the same things here: nothing is made for either that the other could spare.
    async measure({ offering, imageRef }): Promise<DockerMeasurement> {
      const asked = archFor(offering);
      const facts = await collectFacts(context.runner, { imageRef, env: context.env, processArch: context.processArch, platform, arch: asked });
      const arch = asked ?? platform.nativeArch(facts.host) ?? "arm64";
      return { offering: offering ?? offeringKey({ os: "linux", arch, method: DOCKER_CONTAINER }), facts, verdict: evaluateNative(arch, facts), arch };
    },

    async isolation(measurement) {
      const imageId = measurement.facts.image.id;
      if (!imageId) return undefined;
      return measureIsolation(docker, { imageId, now: context.now, platform: enginePlatform((measurement as DockerMeasurement).arch) });
    },

    async checked(imageRef, measurement) {
      const imageId = measurement.facts.image.id;
      if (!imageId) return;
      await sayImageUser(imageRef, imageId);
      await context.onImage?.(imageId);
    },

    imageId: (imageRef) => measureImageId(docker, imageRef),

    /**
     * The slot and limits for one container, or why it must not be started. The slots in
     * use are read from the containers the engine lists, so that a worker that has just
     * started sees what an earlier one left running.
     */
    async place(reservations) {
      const { limits, problem } = await context.resources();
      if (problem) return { refused: problem };
      const limited = limits.cpus !== null || limits.memoryBytes !== null;
      const capacity = limited ? await measureCapacity(docker) : null;
      const refusal = capacity && capacityRefusal(limits, await context.maxRunners(), capacity);
      if (refusal) return { refused: refusal };
      const listed = await docker.list();
      if (listed.exitCode !== 0) return { refused: "the containers already here cannot be listed, so no free slot can be chosen" };
      const here = parseHeldSlots(listed.stdout);
      // With a CPU limit, what each container here is really pinned to is asked of the engine: one started
      // when `--cpus` had another value holds other CPUs than its slot would have now. One the engine does
      // not answer for (it has just gone, or the engine is in trouble) is taken to hold its slot's CPUs.
      const pinned = limits.cpus !== null && here.length > 0 ? parseCpusets((await docker.cpusets(here.map((c) => c.containerId))).stdout) : new Map<string, number[]>();
      // Nothing is awaited between choosing and marking: two launches cannot choose the same.
      const reserved = (reservations.held() as Held[]).map((held) => ({ slot: held.slot, cpus: held.cpus }));
      const slot = placeSlot([...here.map((c) => ({ slot: c.slot, cpus: cpusOf(pinned, c.containerId) })), ...reserved], limits.cpus);
      if (limits.cpus !== null && (slot + 1) * limits.cpus > capacity!.cpus!) {
        return {
          refused: `No CPUs are free for another runner: the next that nobody holds would be CPUs ${cpusetFor(slot, limits.cpus)}, and the container engine has ${capacity!.cpus}. Runner containers already here hold the others.`,
        };
      }
      const placement: DockerPlacement = { slot, cpus: limits.cpus === null ? [] : parseCpuset(cpusetFor(slot, limits.cpus)), limits };
      reservations.hold(placement);
      return { placement };
    },

    async prepare(runnerId) {
      const network = await docker.networkCreate(runnerId);
      return network.exitCode === 0 ? null : `docker network create: ${network.stderr.trim() || `exit code ${network.exitCode}`}`;
    },

    async run({ runner, hostId, measurement, placement, jitConfig }) {
      const { slot, limits } = placement as DockerPlacement;
      const imageId = measurement.facts.image.id!;
      // The platform is the one measured for this launch; the slot and limits are this host's own.
      const result = await docker.runRunner({ name: runner.name, runnerId: runner.id, hostId, imageId, jitConfig, platform: enginePlatform((measurement as DockerMeasurement).arch), slot, limits });
      // Said by the fixed script the container starts with (worker/docker.ts), and read from the end of its output.
      if (result.stderr.includes(HOME_WRITABLE_MARK))
        log(`Note: in the container of ${runner.name}, ${RUNNER_HOME_DIR} was writable by group or others and could not be changed (the image's user does not own it). The runner was started all the same; a tool that refuses a cache there will have failed.`);
      const neverStarted = DOCKER_FAILURE_EXITS.has(result.exitCode) ? result.stderr.trim() || `docker run exited ${result.exitCode}` : null;
      return { exitCode: result.exitCode, neverStarted };
    },

    async list(runnerId) {
      const listed = await docker.list(runnerId);
      return listed.exitCode === 0 ? parseContainerList(listed.stdout) : null;
    },

    async leftovers() {
      const networks = await docker.networks();
      return networks.exitCode === 0 ? parseNetworkList(networks.stdout) : null;
    },

    remove,
    removeInstance: async (instanceId) => void (await docker.remove(instanceId)),

    async wait(instanceId) {
      const waited = await docker.wait(instanceId);
      const code = Number.parseInt(waited.stdout.trim(), 10);
      return waited.exitCode === 0 && Number.isSafeInteger(code) ? code : null;
    },

    job: async (instanceId) => jobProcess(await docker.top(instanceId)),
  };
}

