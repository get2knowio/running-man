/**
 * Several organizations, each with a scale set of the same kind, on the same hosts' slots (011, slice B2),
 * against the stand-in for GitHub's Actions service. SIMULATED: it shows what the logic does, and nothing about GitHub.
 */
import { listScaleSets, type ScaleSet } from "../src/db/scale-sets";
import { TEST_PRIVATE_KEY } from "./support";
import { create, mode, NAME, turn, withScaleSet, type Options, type S } from "./scale-set-support";
import { ORG_PERMISSIONS, serve, targetOf } from "./targets-support";

/** The organizations after the first (`acme`), in the order they are added. */
export const OTHERS = ["bolt", "cyan", "dune"] as const;

export interface SharingOptions extends Options {
  /** How many organizations have a scale set: 2 to 4. */
  organizations: number;
  /** Slots left free once every target has its one standing runner. */
  free: number;
  /**
   * The rule of offering. Left out: `one_at_a_time`, the stricter option (not the default since 2026-12-31), which
   * is what the suites written for the promise are about. The suites of the default name `all`.
   */
  offer?: "all" | "one_at_a_time";
  /** With `one_at_a_time` only: `answered` keeps the stand-in's stricter default, for a test of the gap itself. */
  lowerCapacityCounts?: "answered";
}

export interface Org {
  account: string;
  repository: string;
  targetId: string;
  installationId: number;
  set: () => ScaleSet;
}

/**
 * `organizations` organizations, each served from a runner group with one standing runner and a scale set beside
 * it, and one host with `free` slots left over. `octo`, served per repository, has a standing runner there too.
 */
export async function sharing(options: SharingOptions) {
  const standing = options.organizations + 1;
  const s = await withScaleSet({ ...options, maximum: standing + options.free, env: { SCALE_SET_OFFER: options.offer ?? "one_at_a_time", ...options.env } });
  // The suites of the stricter option were written for a GitHub at which a lower number counts the moment it
  // arrives. The stand-in's stricter default (it counts only when the poll that carried it is answered, so a job can
  // be assigned in that very answer) breaks the option's promise: its third known gap (docs/scale-sets.md). The
  // suites of the default rule run against the stricter stand-in.
  if ((options.offer ?? "one_at_a_time") === "one_at_a_time" && options.lowerCapacityCounts !== "answered") s.h.github.actions.lowerCapacityCounts = "arrival";
  const orgs: Org[] = [{ account: "acme", repository: "acme/api", targetId: s.acme.id, installationId: s.acme.installationId, set: () => listScaleSets(s.h.db).find((set) => set.targetId === s.acme.id)! }];
  for (const [index, account] of OTHERS.slice(0, options.organizations - 1).entries()) {
    const installationId = 50 + index * 10;
    const app = s.h.credentials.addApp(String(45 + index), `running-man-${account}`, TEST_PRIVATE_KEY, { public: false, owner: account });
    s.h.github.appsByRef.set(app, { slug: `running-man-${account}`, owner: account, ownerType: "Organization", permissions: { ...ORG_PERMISSIONS } });
    s.h.github.addInstallation({ id: installationId, account, appRef: app, permissions: { ...ORG_PERMISSIONS } }, [{ id: installationId + 1, fullName: `${account}/core`, private: true }]);
    const accepted = await s.h.operator("POST", `/api/github/installations/${installationId}/accept`, {});
    if (accepted.status !== 200) throw new Error(`accept failed: ${accepted.status}`);
    const served = await serve(s.h, [{ installationId, repoId: installationId + 1 }]);
    if (served.status !== 200) throw new Error(`serve failed: ${served.status} ${await served.text()}`);
    const target = targetOf(s.h, account);
    const changed = await s.h.operator("PUT", `/api/targets/${target.id}`, { max: 1 });
    if (changed.status !== 200) throw new Error(`max failed: ${changed.status}`);
    // Its standing runner takes a slot the first organization's scale set had on offer: the lower number goes to
    // GitHub first, and the runner is started on the pass after (capacity.ts, `withheld`).
    for (let i = 0; i < 3; i++) {
      s.h.clock.advance(5_000);
      await turn(s);
    }
    await create(s.h, target.id);
    await mode(s.h, target.id, "beside");
    orgs.push({ account, repository: `${account}/core`, targetId: target.id, installationId, set: () => listScaleSets(s.h.db).find((set) => set.targetId === target.id)! });
  }
  await turn(s, 3);
  return { ...s, orgs };
}

export type Shared = Awaited<ReturnType<typeof sharing>>;

/** A job that names the scale set, in that organization. */
export const queue = (s: Shared, org: Org) => s.h.github.actions.queueJob(org.repository, NAME);

/** What the stand-in for GitHub holds for an organization's scale set: the capacity last sent to it. */
export const atGitHub = (s: Shared, org: Org) => s.h.github.actions.scaleSets.get(org.set().githubId!)!;

const liveOf = (s: Pick<S, "h">, setId: string) => s.h.db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id = ? AND state NOT IN ('finished','failed')").get(setId)!.n;

/** Slots no runner has, over the hosts: what each may hold now, less the runners that have not ended. */
export function freeSlots(s: Pick<S, "h">): number {
  const live = s.h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM runners WHERE state NOT IN ('finished','failed')").get()!.n;
  const may = s.h.db.query<{ n: number }, []>("SELECT COALESCE(SUM(target), 0) AS n FROM capacity WHERE enabled = 1").get()!.n;
  return Math.max(0, may - live);
}

/** For each organization, how many runners GitHub has been told it may still be given jobs for: capacity sent − its live runners. */
export const promised = (s: Shared): number[] => s.orgs.map((org) => Math.max(0, (atGitHub(s, org).capacity ?? 0) - liveOf(s, org.set().id)));

/**
 * What must hold at every instant, read from the stand-in (what GitHub was actually sent) and the database:
 * the promises over all scale sets fit the free slots, so no slot is promised to two; and no capacity is below
 * the scale set's own live runners. (The second half holds while every host can start runners, which is where the
 * suites call this: a runner on a host that is draining, held or away is left out of the number, issue #298.)
 */
export function invariant(s: Shared): string | null {
  const open = promised(s);
  const free = freeSlots(s);
  if (open.reduce((sum, n) => sum + n, 0) > free) return `promised ${JSON.stringify(open)} with ${free} free`;
  for (const org of s.orgs) {
    const sent = atGitHub(s, org).capacity;
    if (sent !== null && org.set().sessionId !== null && sent < liveOf(s, org.set().id) - startedSincePoll(s, org)) return `${org.account}: capacity ${sent} below its ${liveOf(s, org.set().id)} live runners`;
  }
  return null;
}

/** A runner started since the scale set's last poll is not in the number that poll carried: the next one carries it. */
const startedSincePoll = (s: Shared, org: Org) =>
  s.h.db
    .query<{ n: number }, [string, number]>("SELECT COUNT(*) AS n FROM runners WHERE scale_set_id = ? AND state NOT IN ('finished','failed') AND created_at >= ?")
    .get(org.set().id, org.set().capacityReportedAt ?? 0)!.n;

/** One pass of everything, `ms` later; the invariant is checked before and after, and its breach is thrown. */
export async function pass(s: Shared, ms = 5_000) {
  s.h.clock.advance(ms);
  const steps = [() => s.service.stepAll(), () => s.h.reconciler.tick(), async () => { for (const host of s.f.hosts()) await s.f.work(host); }, () => s.h.reconciler.tick(), () => s.service.stepAll()];
  for (const step of steps) {
    await step();
    const broken = invariant(s);
    if (broken) throw new Error(`invariant broken at ${s.h.clock.now()}: ${broken}`);
  }
}

/** Polls of the Actions service since `from`, by scale set id at GitHub. */
export const pollsSince = (s: Shared, from: number) => s.h.github.actions.requests.slice(from).filter((request) => request.method === "GET" && request.path.startsWith("/q/")).length;
