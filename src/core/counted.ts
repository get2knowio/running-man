/**
 * Which repositories' jobs are counted (specs/014-whole-landscape, increment B): every repository served now
 * or earlier, not one of them. Waiting jobs are those of the repositories served now; minutes of a period are
 * those of every repository that was served in it. Read from what is stored: nothing here asks GitHub.
 */
import { getCloudSettings } from "../db/cloud";
import { getSettings } from "../db/settings";
import { listEverServed, ownerOf } from "../db/targets";
import type { Core } from "./context";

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

/**
 * The repositories served now and looked at: whose waiting jobs are waiting for somebody. The first repository is
 * looked at only while its App is installed; what was last seen of it before that says nothing about now.
 */
export const servedNow = (core: Pick<Core, "db" | "credentials">): CountedRepository[] => {
  const connected = core.credentials.status().installed;
  return countedRepositories(core).filter((entry) => entry.served && (connected || !entry.first));
};
