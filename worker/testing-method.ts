/**
 * A stand-in launch method, for tests alone (issue #59): it starts nothing real. It is what the launch-method
 * seam (worker/method.ts) is tested with, so that a second method is shown to need no change to the run loop.
 * Never in `METHODS`, and so never in the program that is shipped: only a test passes it in.
 */
import type { Offering } from "../shared/offerings";
import { offeringKey } from "../shared/offerings";
import { evaluateNative, type Facts } from "../shared/verification";
import type { Instance, LaunchMethod, MethodContext, MethodFactory, RunInput, RunOutcome } from "./method";

export const TEST_METHOD = "test-vm";

interface FakeInstance {
  runnerId: string;
  instanceId: string;
  hostId: string | null;
  running: boolean;
  end: (outcome: RunOutcome) => void;
  waiters: Array<(code: number | null) => void>;
}

export class FakeMethod {
  /** Whether the machine offers it now; null: it cannot be measured now. */
  offered: boolean | null = true;
  /** A maximum of this offering's own, where it has one. */
  max: number | undefined = undefined;
  /** Whether what it has can be listed. */
  listable = true;
  /** Set: nothing is ever started, with this as the reason. The launch secret is put in it, as a careless method's error might. */
  failToStart: string | null = null;
  /** Set: no place is free for another. */
  refusePlace: string | null = null;
  /** Set: what must exist before a start cannot be made. */
  failPrepare: string | null = null;
  /** Set: `run` throws, with the launch secret in what it throws, as a careless method might. */
  throwRun: string | null = null;
  /** Set: `prepare` throws. */
  throwPrepare: string | null = null;
  /** Runner ids in which a job is executing. */
  jobRunning = new Set<string>();
  /** What the image is, as this method measures it. */
  imageId = "sha256:" + "e".repeat(64);
  instances = new Map<string, FakeInstance>();
  /** Every start, with the launch secret it was handed: a value, in memory. */
  starts: Array<{ runnerId: string; name: string; jitConfig: string; placement: unknown; offering: string }> = [];
  measured: Array<{ offering: string | undefined; imageRef: string; purpose: "check" | "launch" }> = [];
  /** Set: the method makes its runner ready before the claim; it resolves with null (ready) or why not when the test says. */
  readying: (() => Promise<string | null>) | null = null;
  /** Set: a reconciliation waits here, at its first step, until what this returns settles — so a test can place something inside it. */
  sweeping: ((cause: string) => Promise<void> | void) | null = null;
  /** The loop's own signal to each `ready`, by runner: aborted once the loop has taken a stop of that launch, or of the worker. */
  readyStops = new Map<string, AbortSignal>();
  /** How many places other launches of this method held, at each `place`, in order. */
  heldAtPlace: number[] = [];
  /** Set: `prepare` waits here — after the claim, before the start — so a test can act exactly then. */
  preparing: ((runnerId: string) => Promise<void> | void) | null = null;
  /** What happened, in order: `ready:<runner>`, `run:<runner>`, `sweep:<cause>`. */
  order: string[] = [];
  removed: string[] = [];
  private counter = 0;

  constructor(
    /** What this machine measures for an image, native for its own architecture. */
    private readonly facts: (imageRef: string) => Facts,
    private readonly arch: "arm64" | "x64" = "arm64",
    private readonly os = "linux"
  ) {}

  get key(): string {
    return offeringKey({ os: this.os, arch: this.arch, method: TEST_METHOD });
  }

  /** The runner ends by itself, as an ephemeral runner does after its job. */
  exit(runnerId: string, exitCode = 0): void {
    const instance = this.instances.get(runnerId);
    if (!instance) return;
    this.instances.delete(runnerId);
    instance.running = false;
    instance.end({ exitCode, neverStarted: null });
    for (const waiter of instance.waiters) waiter(exitCode);
  }

  /** Something of this method that is here before the worker starts, or that it did not start. */
  place(runnerId: string, hostId: string | null = null): string {
    const instanceId = `vm-${++this.counter}`;
    this.instances.set(runnerId, { runnerId, instanceId, hostId, running: true, end: () => {}, waiters: [] });
    return instanceId;
  }

  readonly factory: MethodFactory = (context: MethodContext): LaunchMethod => {
    const fake = this;
    const items = (runnerId?: string): Instance[] =>
      [...fake.instances.values()]
        .filter((instance) => runnerId === undefined || instance.runnerId === runnerId)
        .map((instance) => ({ runnerId: instance.runnerId, containerId: instance.instanceId, state: "running" as const, hostLabel: instance.hostId }));
    return {
      method: TEST_METHOD,
      runs: (offering: Offering) => offering.method === TEST_METHOD && offering.os === fake.os && offering.arch === fake.arch,
      async offerings({ host }) {
        if (fake.offered === null) return null;
        if (!fake.offered) return [];
        return [{ os: fake.os as "linux", arch: fake.arch, method: TEST_METHOD, ...(fake.max === undefined ? {} : { max: fake.max }), evidence: { "uname -m": host.unameM ?? "", measured: "by the stand-in method" } }];
      },
      async measure({ offering, imageRef, purpose }) {
        fake.measured.push({ offering, imageRef, purpose });
        const facts = fake.facts(imageRef);
        facts.image.id = fake.imageId;
        return { offering: offering ?? fake.key, facts, verdict: evaluateNative(fake.arch, facts) };
      },
      async place(reservations) {
        if (fake.refusePlace) return { refused: fake.refusePlace };
        fake.heldAtPlace.push(reservations.held().length);
        const placement = { place: reservations.held().length };
        reservations.hold(placement);
        return { placement };
      },
      sweep: async (cause) => {
        fake.order.push(`sweep:${cause}`);
        await fake.sweeping?.(cause);
      },
      ...(fake.readying
        ? {
            async ready(input) {
              fake.order.push(`ready:${input.runner.id}`);
              fake.readyStops.set(input.runner.id, input.stopped);
              // Something is made before the claim, as a machine being booted would be.
              fake.place(input.runner.id, input.hostId);
              return fake.readying!();
            },
          }
        : {}),
      prepare: async (runnerId) => {
        await fake.preparing?.(runnerId);
        if (fake.throwPrepare !== null) throw new Error(fake.throwPrepare);
        return fake.failPrepare;
      },
      run(input: RunInput): Promise<RunOutcome> {
        fake.order.push(`run:${input.runner.id}`);
        fake.starts.push({ runnerId: input.runner.id, name: input.runner.name, jitConfig: input.jitConfig, placement: input.placement, offering: input.measurement.offering });
        // Whole, and a part of it: each as an error text might carry it.
        if (fake.throwRun !== null) throw new Error(`${fake.throwRun}: ${input.jitConfig} | ${input.jitConfig.slice(2, 26)}`);
        if (fake.failToStart !== null) return Promise.resolve({ exitCode: 1, neverStarted: `${fake.failToStart} (${input.jitConfig})` });
        return new Promise<RunOutcome>((resolve) => {
          const made = fake.instances.get(input.runner.id);
          if (made) return void (made.end = resolve);
          fake.instances.set(input.runner.id, { runnerId: input.runner.id, instanceId: `vm-${++fake.counter}`, hostId: input.hostId, running: true, end: resolve, waiters: [] });
        });
      },
      list: async (runnerId) => (fake.listable ? items(runnerId) : null),
      async remove(runnerId) {
        if (!fake.listable) return { removed: false, detail: "the stand-in method cannot list what it has" };
        if (fake.instances.has(runnerId)) {
          fake.removed.push(runnerId);
          fake.exit(runnerId, 137);
        }
        return { removed: true };
      },
      async removeInstance(instanceId) {
        const found = [...fake.instances.values()].find((instance) => instance.instanceId === instanceId);
        if (found) fake.exit(found.runnerId, 137);
      },
      wait: (instanceId) =>
        new Promise<number | null>((resolve) => {
          const found = [...fake.instances.values()].find((instance) => instance.instanceId === instanceId);
          if (!found) return resolve(null);
          found.waiters.push(resolve);
          context.signal.addEventListener("abort", () => resolve(null), { once: true });
        }),
      async job(instanceId) {
        const found = [...fake.instances.values()].find((instance) => instance.instanceId === instanceId);
        return found ? (fake.jobRunning.has(found.runnerId) ? "running" : "none") : "unknown";
      },
    };
  };
}
