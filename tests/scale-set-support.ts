/**
 * One organization served through a scale set beside its standing runners (011, slice B1), against the stand-in
 * for GitHub's Actions service. SIMULATED: it shows what the logic does, and nothing about GitHub.
 */
import type { ScaleSetView, Snapshot } from "../shared/snapshot";
import { LINUX_ARM64 } from "../shared/offerings";
import { createScaleSetService } from "../src/core/scale-set-session";
import { listScaleSets, type ScaleSet } from "../src/db/scale-sets";
import { createHarness, report, type Harness, type HarnessOptions, type StandInKind } from "./support";
import { ACME, fleet, serve, severalAccounts, targetOf } from "./targets-support";

export const ON = { SCALE_SETS: "true" };
export const NAME = "running-man-linux-arm64";

export interface Options extends HarnessOptions {
  /** Hosts to pair. One Linux arm64 host unless said. */
  hosts?: StandInKind[];
  /** What each host may hold. */
  maximum?: number;
  /** Standing runners each target may hold per host offering: what leaves room for the scale set. */
  targetMax?: number;
  /** Create the scale set and set the organization beside. On unless false. */
  beside?: boolean;
}

export async function withScaleSet(options: Options = {}) {
  const { h } = await severalAccounts({ ...options, env: { ...ON, ...options.env } });
  // An empty poll answers at once and lets no time pass: a test's clock is the only clock.
  h.github.actions.wait = async () => {};
  const served = await serve(h, [
    { installationId: ACME, repoId: 21 },
    { installationId: ACME, repoId: 22 },
  ]);
  if (served.status !== 200) throw new Error(`serve failed: ${served.status} ${await served.text()}`);
  const maximum = options.maximum ?? 4;
  const f = fleet(h, maximum);
  for (const account of ["octo", "acme"]) {
    const changed = await h.operator("PUT", `/api/targets/${targetOf(h, account).id}`, { max: options.targetMax ?? 1 });
    if (changed.status !== 200) throw new Error(`max failed: ${changed.status} ${await changed.text()}`);
  }
  await f.pair(options.hosts ?? ["linux-arm64"], maximum);
  await settle(h, f);
  const acme = targetOf(h, "acme");
  const service = createScaleSetService(h.core);
  const s = { h, f, acme, service, maximum };
  if (options.beside !== false) {
    await create(h, acme.id);
    await mode(h, acme.id, "beside");
    await turn(s);
  }
  return s;
}

export type S = Awaited<ReturnType<typeof withScaleSet>>;

export async function create(h: Harness, targetId: string, kind = LINUX_ARM64, body: Record<string, unknown> = {}) {
  const response = await h.operator("POST", `/api/targets/${targetId}/scale-sets`, { kind, ...body });
  if (response.status !== 201) throw new Error(`create failed: ${response.status} ${await response.text()}`);
  return ((await response.json()) as { scaleSet: ScaleSetView }).scaleSet;
}

export async function mode(h: Harness, targetId: string, to: string) {
  const response = await h.operator("POST", `/api/targets/${targetId}/mode`, { mode: to, confirm: true });
  if (response.status !== 200) throw new Error(`mode failed: ${response.status} ${await response.text()}`);
}

export const theSet = (h: Harness): ScaleSet => {
  const set = listScaleSets(h.db)[0];
  if (!set) throw new Error("no scale set");
  return set;
};

async function settle(h: Harness, f: ReturnType<typeof fleet>) {
  for (let i = 0; i < 4; i++) {
    await h.reconciler.tick();
    for (const host of f.hosts()) await f.work(host);
  }
}

/**
 * One round: every scale set takes one turn of its loop, the pool is planned, every host does what it is told,
 * and the loop takes another turn so that what the hosts did is reported.
 */
export async function turn(s: Pick<S, "h" | "f" | "service">, rounds = 1) {
  for (let i = 0; i < rounds; i++) {
    await s.service.stepAll();
    await s.h.reconciler.tick();
    for (const host of s.f.hosts()) await s.f.work(host);
    await s.h.reconciler.tick();
    await s.service.stepAll();
  }
}

/** The runner rows of the scale set, oldest first. */
export const runnersOf = (h: Harness, live = true) =>
  h.db
    .query<{ id: string; name: string; state: string; host_id: string; state_reason: string | null; github_runner_id: number | null; job_id: number | null }, []>(
      `SELECT id, name, state, host_id, state_reason, github_runner_id, job_id FROM runners WHERE scale_set_id IS NOT NULL ${live ? "AND state NOT IN ('finished','failed')" : ""} ORDER BY created_at, rowid`
    )
    .all();

/** The job ends at GitHub; the host whose runner ran it says its container exited and is gone. */
export async function finish(s: Pick<S, "h" | "f" | "service">, requestId: string, result = "succeeded") {
  const job = s.h.github.actions.jobs.get(requestId)!;
  const runner = job.runnerId === null ? null : (s.h.github.actions.runners.get(job.runnerId) ?? null);
  s.h.github.actions.finishJob(requestId, result);
  if (runner) await exited(s, runner.name);
  await turn(s);
}

/** A host reports that the container of the runner of that name exited and was removed. */
export async function exited(s: Pick<S, "h" | "f">, name: string) {
  for (const host of s.f.hosts()) {
    const mine = s.f.running.get(host.hostId)!;
    const index = mine.findIndex((runner) => runner.name === name);
    if (index < 0) continue;
    const [runner] = mine.splice(index, 1);
    await report(s.h, host.token, runner!.id, { type: "container_exited", exitCode: 0 });
    await report(s.h, host.token, runner!.id, { type: "cleanup", containerRemoved: true });
  }
}

export const snapshotOf = async (h: Harness): Promise<Snapshot> => h.json(h.operator("GET", "/api/state"));
export const viewOf = async (h: Harness): Promise<ScaleSetView> => (await snapshotOf(h)).scaleSets![0]!;

/**
 * The server stopped and started again on the same database, against the same GitHub: nothing it held in memory
 * is left — no session, no plan, no room — and the same hosts go on.
 */
export function restart<T extends Pick<S, "h" | "f" | "service">>(s: T, env: Record<string, string> = {}): T {
  // The rule of offering is a setting of the installation: the same after a restart unless the test changes it.
  const h = createHarness({ db: s.h.db, clock: s.h.clock, github: s.h.github, connected: false, env: { ...ON, SCALE_SET_OFFER: s.h.config.scaleSets.offer, ...env } });
  s.f.onto(h);
  return { ...s, h, service: createScaleSetService(h.core) };
}
