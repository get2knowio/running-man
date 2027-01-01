/**
 * The whole landscape, as the home page states it (specs/014-whole-landscape, increment A): every account and
 * repository that sends jobs to the pool, the totals of the header, and what needs a look.
 *
 * Nothing is counted a second way. It is built from the hosts, runners and targets the snapshot already carries,
 * and from the counted repositories of increment B (`servedRepositories`, `waitingSelfHosted`): a repository's
 * waiting jobs here are the figure the Availability card and `GET /api/cloud` give for it, and a repository that
 * is not being looked at has none here as it has none there. Read from what is stored: nothing here asks GitHub.
 */
import { UNSERVED_AFTER_MS } from "../../shared/cloud";
import type { CloudSummary, NotLookedAt } from "../../shared/cloud-view";
import type { ScaleSetView } from "../../shared/snapshot";
import { LEFT_AT_GITHUB_ACTION } from "./scale-set-off";
import type { AttentionEntry, HostView, LandscapeRepository, LandscapeSender, LandscapeView, RevocationView, RunnerView, TargetView } from "../../shared/snapshot";
import { ownRunnerQuarters, queuedJobs } from "../db/jobs";
import { getSettings } from "../db/settings";
import { listTargets, sameAccount } from "../db/targets";
import { hostSpace, lastKnownQueue, waitingNow } from "./activity";
import { LOW_SPACE_BYTES, type HostSpace } from "../../shared/activity";
import type { Core } from "./context";
import { servedRepositories } from "./counted";
import { askContext, askFor } from "./demand";
import { usableInstallations } from "./installations";

export interface LandscapeFacts {
  hosts: HostView[];
  runners: RunnerView[];
  targets: TargetView[];
  cloud: CloudSummary;
  lastRevocation: RevocationView | null;
  wanted: number;
  /** Runner scale sets (011), only while `SCALE_SETS` is on. */
  scaleSets?: ScaleSetView[];
  /** With `SCALE_SETS` off: the scale sets recorded as still at GitHub. Empty on a server that never had one. */
  scaleSetsLeft?: Array<{ id: string; account: string; name: string }>;
}

/**
 * A job that names this scale set waits for nothing but a slot its own scale set holds with a running job (#302,
 * the owner's decision of 2027-01-01). All of these are so: the set is listening; no job has been given to it
 * without a runner, none waits for a place and none was taken back; it is offered nothing because no slot of its
 * kind is free (`no_free_slot`) or because its organization is at its maximum (`account_max`); and every slot it
 * could have had is held by a runner of this same scale set that is busy. Such a wait ends by itself when that job
 * does, so it is said without the tone of a warning. Any one of these not so, and it needs a look like any other
 * job that waits.
 *
 * The slots it could have had are those of the scale sets' runners of its kind. A standing runner's slot is not
 * one: it is kept for the account it is registered with, and cannot take a job that names a scale set (the live
 * run of 2027-01-01: a host of two slots, the organization's idle standing runner on one, the scale set's one job
 * on the other). Where no slot is free, another organization's scale-set runner on one of them is a reason to
 * look. At its organization's maximum, only its own runners count: the others' slots were never its to have.
 */
export function waitsBehindOwnSlot(set: ScaleSetView, active: RunnerView[]): boolean {
  if (set.state !== "listening") return false;
  if (set.jobs.noRunner.count > 0 || set.place.waiting > 0 || set.place.takenBack > 0) return false;
  if (set.offer.state !== "no_free_slot" && set.offer.state !== "account_max") return false;
  // A scale set's runner carries the set's name on its target; the name is one in every organization, so the target tells whose it is.
  const mine = (runner: RunnerView) => runner.target?.id === set.targetId && runner.target.scaleSet === set.runsOn;
  const ofSets = active.filter((runner) => runner.offering === set.kind && runner.target?.scaleSet !== undefined);
  const holders = set.offer.state === "account_max" ? ofSets.filter(mine) : ofSets;
  return holders.length > 0 && holders.every((runner) => runner.state === "busy" && mine(runner));
}

/** Every one of these waiting jobs of a target's repository names a scale set of that target that `waitsBehindOwnSlot`. False for none. */
export function waitQuietly(waiting: string[][], targetId: string, sets: ScaleSetView[], active: RunnerView[]): boolean {
  const mine = sets.filter((set) => set.targetId === targetId && waitsBehindOwnSlot(set, active));
  return waiting.length > 0 && waiting.every((labels) => mine.some((set) => labels.some((label) => label.toLowerCase() === set.runsOn.toLowerCase())));
}

const minutesOf = (ms: number) => Math.max(1, Math.round(ms / 60_000));
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Why a repository is not being looked at, in a phrase for the page: the words the Spend page uses. */
export const NOT_LOOKED_AT_TEXT: Record<NotLookedAt, string> = {
  app_not_installed: "its GitHub App is not installed",
  installation_suspended: "the installation of the App on its account is suspended",
  installation_unreachable: "the installation of the App on its account does not answer",
  being_removed: "its account is being removed",
};

export function landscapeView(core: Core, facts: LandscapeFacts): LandscapeView {
  const now = core.clock.now();
  // Far enough back for the longest day a clock can have (25 hours, when clocks go back).
  const lately = now - 25 * 60 * 60_000;
  const watched = new Map(servedRepositories(core).map((entry) => [entry.repoId, entry]));
  const context = askContext(core);
  const stored = new Map(listTargets(core.db).map((target) => [target.id, target]));
  const apps = new Map(core.credentials.apps().map((app) => [app.id, app.slug]));
  const hostName = new Map(facts.hosts.map((host) => [host.id, host.name]));
  const active = facts.runners.filter((runner) => runner.endedAt === null);

  /** What each waiting job of a repository asks for: the strip tells a wait behind a scale set's own slot from any other. */
  const waitingLabels = new Map<number, string[][]>();
  const repositoryOf = (target: TargetView, repo: { id: number; fullName: string }): LandscapeRepository => {
    const entry = watched.get(repo.id);
    const reason: NotLookedAt | null = entry ? entry.notLookedAt : null;
    // The one classification of what a job asked for (`askFor`): a job waits for us when it names own runners,
    // whether a host offers them (`own`) or none does (`no_host`). One that names a cloud runner is not ours to count.
    const asked = reason !== null ? [] : queuedJobs(core.db, repo.id).map((job) => ({ job, ask: askFor(job.labels, context).kind }));
    const waiting = asked.filter((entry) => entry.ask === "own" || entry.ask === "no_host").map((entry) => entry.job);
    waitingLabels.set(repo.id, waiting.map((job) => job.labels));
    const unoffered = asked.filter((entry) => entry.ask === "no_host").map((entry) => entry.job);
    const lastSeen = entry && reason !== null ? lastKnownQueue(core, entry) : null;
    const sets = new Map(unoffered.map((job) => [job.labels.map((label) => label.toLowerCase()).sort().join(","), job.labels]));
    return {
      id: repo.id,
      fullName: repo.fullName,
      waiting: reason !== null ? null : waiting.length,
      oldestWaitingSince: waiting[0]?.createdAt ?? null,
      running: active
        .filter((runner) => runner.state === "busy" && runner.target?.id === target.id && runner.jobFrom?.repository === repo.fullName)
        .map((runner) => ({ runnerId: runner.id, runnerName: runner.name, hostId: runner.hostId, hostName: runner.hostName, since: runner.stateChangedAt, url: runner.jobFrom?.url ?? null })),
      servedLately: ownRunnerQuarters(core.db, repo.id, lately),
      noHostOffers: [...sets.values()],
      completeSince: entry?.completeSince ?? null,
      behind: (entry?.behindSince ?? null) !== null,
      notLookedAt: reason,
      ...(reason !== null && (entry?.notLookedAtSince ?? null) !== null ? { notLookedAtSince: entry!.notLookedAtSince! } : {}),
      // Suspended or not answering: what was last seen, with when. The same classification as `waiting`.
      ...(lastSeen ? { lastSeen: { waiting: lastSeen.jobs.filter((job) => ["own", "no_host"].includes(askFor(job.labels, context).kind)).length, at: lastSeen.at } } : {}),
    };
  };

  const senders: LandscapeSender[] = [];
  for (const target of facts.targets) {
    // A row on its way out that serves nothing any more is no sender: it is still listed with the targets.
    if (target.repositories.length === 0) continue;
    const record = stored.get(target.id);
    const mine = active.filter((runner) => runner.target?.id === target.id);
    const entry = {
      id: target.id,
      group: target.group ? { name: target.group.name } : null,
      runners: target.runners,
      hosts: [...new Set(mine.map((runner) => runner.hostId))].map((id) => ({ id, name: hostName.get(id) ?? "unknown" })),
      repositories: target.repositories.map((repo) => repositoryOf(target, repo)),
    };
    const sender = senders.find((other) => sameAccount(other.account, target.account));
    if (sender) {
      sender.targets.push(entry);
      continue;
    }
    senders.push({
      account: target.account,
      accountType: target.accountType,
      via: target.kind === "organization" ? "runner_group" : "each_repository",
      fallback: target.fallback,
      app: { ref: target.appRef, slug: apps.get(target.appRef) ?? "", installedOn: record && !sameAccount(record.installedOn, target.account) ? record.installedOn : null },
      targets: [entry],
    });
  }
  const repositories = senders.flatMap((sender) => sender.targets.flatMap((target) => target.repositories));

  // Accepted, and nothing of it served: said in one line, so that it is not taken for an account that sends jobs.
  const serving = new Set(listTargets(core.db).map((target) => target.installationId));
  const first = getSettings(core.db).repo ? core.credentials.installationId() : null;
  const nothingServed = usableInstallations(core)
    .filter((installation) => !serving.has(installation.id) && installation.id !== first && !senders.some((sender) => sameAccount(sender.account, installation.account)))
    .map((installation) => ({ account: installation.account, app: core.credentials.appOf(installation.id)?.slug ?? "" }));

  const state = (...states: RunnerView["state"][]) => active.filter((runner) => states.includes(runner.state)).length;
  const busy = state("busy");
  const idle = state("waiting");
  const starting = state("requested", "verifying", "starting");
  return {
    at: now,
    totals: {
      hosts: facts.hosts.length,
      runners: facts.runners.length,
      busy,
      idle,
      starting,
      other: facts.runners.length - busy - idle - starting,
      wanted: facts.wanted,
      repositories: repositories.length,
      accounts: senders.length,
      waiting: repositories.reduce((sum, repo) => sum + (repo.waiting ?? 0), 0),
      waitingAtLeast: waitingNow(core)?.atLeast ?? repositories.some((repo) => repo.notLookedAt !== null),
    },
    attention: attention(facts, senders, now, (hostId) => hostSpace(core, hostId), (repoId, targetId) => waitQuietly(waitingLabels.get(repoId) ?? [], targetId, facts.scaleSets ?? [], active)),
    senders,
    nothingServed,
    actsOn: getSettings(core.db).repo?.fullName ?? null,
  };
}

/** "low on space: 6 GiB free where the engine keeps its data": each measured volume that is under the mark, by what it holds. */
export function lowSpaceLine(space: HostSpace): string {
  const gib = (bytes: number) => `${Math.floor(bytes / 1024 ** 3)} GiB free`;
  const parts = [
    space.engine && space.engine.freeBytes < LOW_SPACE_BYTES ? `${gib(space.engine.freeBytes)} where the engine keeps its data` : null,
    space.machine && space.machine.freeBytes < LOW_SPACE_BYTES ? `${gib(space.machine.freeBytes)} on its own disk` : null,
  ].filter(Boolean);
  return `low on space: ${parts.join(", ")}`;
}

/** What needs a look, most pressing first: hosts, then accounts and repositories, then jobs, then money and the switch. */
function attention(
  facts: LandscapeFacts,
  senders: LandscapeSender[],
  now: number,
  spaceOf: (hostId: string) => HostSpace | undefined = () => undefined,
  quietWait: (repoId: number, targetId: string) => boolean = () => false,
): AttentionEntry[] {
  const entries: AttentionEntry[] = [];
  for (const host of facts.hosts) {
    const mine = facts.runners.filter((runner) => runner.hostId === host.id && runner.endedAt === null).length;
    // An update of its worker, only where it needs a person: it failed, it has waited long, or contact was lost in the middle of it.
    const look = host.worker.update?.look ?? null;
    if (!host.inContact) {
      const since = host.lastSeenAt === null ? "has not been in contact yet" : `not in contact for ${minutesOf(now - host.lastSeenAt)} min`;
      // Why it matters more than a host that is merely away: it is, or was about to be, drained for the update.
      const line = look ? (look.includes("not in contact") ? look : `${look}; ${since}`) : since;
      entries.push({ kind: "host", ref: host.id, name: host.name, line: mine ? `${line}, ${count(mine, "runner")} not confirmed` : line });
      continue;
    }
    const held = host.offerings.find((offering) => offering.capacity?.hold?.kind);
    // Both, where both are so: a host whose update needs a look is not hidden behind another hold's line.
    if (held) entries.push({ kind: "host", ref: host.id, name: host.name, line: `held: ${held.capacity!.hold!.code ?? held.capacity!.hold!.kind}${look ? `; ${look}` : ""}` });
    else if (look) entries.push({ kind: "host", ref: host.id, name: host.name, line: look });
    else if (!host.worker.supported) entries.push({ kind: "host", ref: host.id, name: host.name, line: "its worker is too old to be given runners" });
    // Its own entry, beside whatever else is said of it: space runs out whether or not the host is held.
    const space = spaceOf(host.id);
    if (space?.low) entries.push({ kind: "host", ref: host.id, name: host.name, line: lowSpaceLine(space) });
  }
  for (const target of facts.targets) {
    if (!target.attention) continue;
    const repository = target.kind === "repository" ? target.repositories[0]?.fullName : undefined;
    entries.push({
      kind: repository ? "repository" : "account",
      ref: target.id,
      name: repository ?? target.account,
      // A label that begins with a name ("App cannot see it") keeps its capital.
      line: /^App\b/.test(target.label) ? target.label : target.label.charAt(0).toLowerCase() + target.label.slice(1),
    });
  }
  for (const sender of senders) {
    for (const target of sender.targets) {
      const troubled = facts.targets.find((entry) => entry.id === target.id)?.attention === true;
      for (const repo of target.repositories) {
        // Said once: a target that needs a look has its entry above.
        if (repo.notLookedAt !== null && !troubled) {
          entries.push({ kind: "repository", ref: target.id, name: repo.fullName, line: `its jobs are not being looked at: ${NOT_LOOKED_AT_TEXT[repo.notLookedAt]}` });
        }
        if (repo.waiting && repo.oldestWaitingSince !== null && now - repo.oldestWaitingSince > UNSERVED_AFTER_MS) {
          const waited = `${count(repo.waiting, "job")} waiting, the oldest ${minutesOf(now - repo.oldestWaitingSince)} min`;
          const labels = repo.noHostOffers.map((set) => set.join(", ")).join("; ");
          // Behind a slot its own scale set holds with a running job: said, and nothing to look at (#302).
          const quiet = !labels && quietWait(repo.id, target.id);
          entries.push({ kind: "job", ref: target.id, name: repo.fullName, line: labels ? `${waited}; no host offers ${labels}` : waited, ...(quiet ? { quiet: true as const } : {}) });
        }
      }
    }
  }
  // A job that sits given to a scale set with no runner: GitHub shows it as queued, so nothing else on the page says it.
  for (const set of facts.scaleSets ?? []) {
    const late = set.jobs.noRunner;
    if (set.removal) entries.push({ kind: "scale_set", ref: set.id, name: `${set.account} · ${set.runsOn}`, line: set.removal.line.charAt(0).toLowerCase() + set.removal.line.slice(1) });
    // Taken back while it waited for a slot: said until the job runs, whether or not one waits long right now.
    if (set.place.takenBack > 0 && (late.count === 0 || late.since === null)) {
      entries.push({ kind: "scale_set", ref: set.id, name: `${set.account} · ${set.runsOn}`, line: `a job waited for a slot; GitHub took it back ${set.place.takenBack === 1 ? "once" : `${set.place.takenBack} times`}` });
    }
    if (late.count === 0 || late.since === null) continue;
    const waited = `${minutesOf(now - late.since)} min`;
    entries.push({
      kind: "scale_set",
      ref: set.id,
      name: `${set.account} · ${set.runsOn}`,
      line: late.lastOffer > 0 ? `${count(late.lastOffer, "job")} on the third assignment with no runner: GitHub will not offer ${late.lastOffer === 1 ? "it" : "them"} again; free a slot or cancel the run` : `${count(late.count, "job")} given to it ${waited} ago with no runner started`,
    });
  }
  // Switched off with scale sets still at GitHub: nothing else on the page shows them, and a job that names one waits.
  for (const left of facts.scaleSetsLeft ?? []) {
    entries.push({ kind: "account", ref: left.id, name: `${left.account} · ${left.name}`, line: `this scale set is still at GitHub and scale sets are switched off: a job that names it waits there with nobody to take it. ${LEFT_AT_GITHUB_ACTION}` });
  }
  if (facts.lastRevocation?.outstanding.length) {
    entries.push({
      kind: "revocation",
      ref: "revoked",
      name: facts.lastRevocation.hostName,
      line: `revoked, and GitHub still lists ${count(facts.lastRevocation.outstanding.length, "registration")} of it`,
    });
  }
  for (const warning of facts.cloud.warnings) {
    if (warning.code === "over_budget" || warning.code === "threshold") {
      const name = warning.name ?? "Spend";
      const line = warning.code === "over_budget" ? "its budget is reached" : `at ${warning.threshold}% of its budget`;
      // The highest mark of a budget says it all.
      const index = entries.findIndex((entry) => entry.kind === "budget" && entry.name === name);
      if (index >= 0) entries[index] = { kind: "budget", ref: "cloud", name, line: warning.code === "over_budget" ? line : entries[index]!.line };
      else entries.push({ kind: "budget", ref: "cloud", name, line });
    } else if (warning.code === "switch_back_overdue") {
      entries.push({ kind: "switch", ref: "cloud", name: "Cloud switch", line: "the switch-back time has passed and new jobs are not on own runners" });
    } else if (warning.code === "permission_lost") {
      entries.push({ kind: "switch", ref: "cloud", name: "Cloud switch", line: "new jobs are not on own runners and the variable can no longer be read" });
    } else if (warning.code === "jobs_will_fail") {
      entries.push({ kind: "switch", ref: "cloud", name: "Cloud switch", line: "the variable holds something no runner matches: new jobs will not start" });
    }
  }
  return entries;
}
