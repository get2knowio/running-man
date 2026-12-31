/**
 * Which repositories' jobs are counted (specs/014-whole-landscape, increment B): every repository served now
 * or earlier, not one of them. Waiting jobs are those of the repositories served now; minutes of a period are
 * those of every repository that was served in it. Read from what is stored: nothing here asks GitHub.
 */
import type { NotLookedAt } from "../../shared/cloud-view";
import { getCloudSettings } from "../db/cloud";
import { getSettings } from "../db/settings";
import { listEverServed, listTargets, ownerOf } from "../db/targets";
import type { Core } from "./context";
import { targetStatus } from "./targets";

export interface CountedRepository {
  repoId: number;
  fullName: string;
  account: string;
  /** Served now. One that is not keeps the figures of the periods it has jobs in. */
  served: boolean;
  /** The repository the cloud switch, the heartbeat and GitHub's billing figures still act on (`settings.repo`). */
  first: boolean;
  /** Since when its jobs have all been looked at; null before the first look. Nothing before it is counted. */
  completeSince: number | null;
  /** Since when its jobs have not all been looked at; null while observation keeps up. */
  behindSince: number | null;
}

/** Every repository whose observed jobs are counted, in the order they were first served. */
export function countedRepositories(core: Pick<Core, "db">): CountedRepository[] {
  const { repo } = getSettings(core.db);
  const cloud = getCloudSettings(core.db);
  const counted: CountedRepository[] = listEverServed(core.db).map((entry) => {
    const first = entry.repoId === repo?.id;
    return {
      repoId: entry.repoId,
      // The first repository follows a rename at once; the others when their row is renamed.
      fullName: first ? repo!.fullName : entry.fullName,
      account: ownerOf(first ? repo!.fullName : entry.fullName),
      // The first repository is looked at for as long as it is connected, whatever its row says.
      served: entry.removedAt === null || first,
      first,
      // The first repository's cursors are where 0.6.x kept them.
      completeSince: first ? cloud.observerCompleteSince : entry.observerCompleteSince,
      behindSince: first ? cloud.observerBehindSince : entry.observerBehindSince,
    };
  });
  // A database of 0.6.x that never listed its one repository as served: it is counted all the same.
  if (repo && !counted.some((entry) => entry.first)) {
    counted.unshift({
      repoId: repo.id,
      fullName: repo.fullName,
      account: ownerOf(repo.fullName),
      served: true,
      first: true,
      completeSince: cloud.observerCompleteSince,
      behindSince: cloud.observerBehindSince,
    });
  }
  return counted;
}

/** A repository served now, and why its jobs are not being looked at; null while they are. */
export type WatchedRepository = CountedRepository & { notLookedAt: NotLookedAt | null; /** Since when, where a time is kept for it. */ notLookedAtSince: number | null };

/**
 * Why each repository served now is not being looked at, by repository id; null for one that is. The one rule the
 * observer follows and the pages report: the first repository is looked at only while its App is installed, any
 * other only while its account's installation answers. Read from what is stored: nothing here asks GitHub.
 */
export function notLookedAt(core: Core): Map<number, NotLookedAt | null> {
  return new Map([...unwatched(core)].map(([repoId, entry]) => [repoId, entry?.reason ?? null]));
}

/**
 * The same rule, with since when: from the target's own record (when its installation stopped answering or was found
 * suspended, when its removal was asked for). No time is kept for the first repository's App being removed: null.
 */
export function unwatched(core: Core): Map<number, { reason: NotLookedAt; since: number | null } | null> {
  const first = getSettings(core.db).repo?.id ?? null;
  const connected = core.credentials.status().installed;
  const targets = new Map(listTargets(core.db).map((target) => [target.id, target]));
  const reasons = new Map<number, { reason: NotLookedAt; since: number | null } | null>();
  for (const entry of listEverServed(core.db)) {
    if (entry.repoId === first || entry.removedAt !== null) continue;
    const target = targets.get(entry.targetId);
    // An account whose App is suspended, or that does not answer, is not asked for its jobs either.
    const state = target ? targetStatus(core, target).state : "removing";
    reasons.set(
      entry.repoId,
      state === "suspended"
        ? { reason: "installation_suspended", since: target?.unreachableSince ?? null }
        : state === "unreachable"
          ? { reason: "installation_unreachable", since: target?.unreachableSince ?? null }
          : state === "removing"
            ? { reason: "being_removed", since: target?.removeRequestedAt ?? null }
            : null
    );
  }
  if (first !== null) reasons.set(first, connected ? null : { reason: "app_not_installed", since: null });
  return reasons;
}

/** Every repository served now, each with why it is not being looked at, if it is not. */
export function servedRepositories(core: Core): WatchedRepository[] {
  const reasons = unwatched(core);
  return countedRepositories(core)
    .filter((entry) => entry.served)
    .map((entry) => ({ ...entry, notLookedAt: reasons.get(entry.repoId)?.reason ?? null, notLookedAtSince: reasons.get(entry.repoId)?.since ?? null }));
}

/**
 * The repositories served now and looked at: whose waiting jobs are waiting for somebody. What was last seen of a
 * repository that is not being looked at says nothing about now, so its waiting jobs are not listed as waiting.
 */
export const servedNow = (core: Core): WatchedRepository[] => servedRepositories(core).filter((entry) => entry.notLookedAt === null);
