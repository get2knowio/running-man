/**
 * The ownership rule and the reconciliation decision table
 * (specs/004-sleep-recovery-qualification/contracts/ownership.md). Pure.
 * A server record is always required: no name, prefix or label is enough.
 */
import { RUNNER_ID_PATTERN, RUNNER_NAME_PATTERN } from "./labels";
import type { ContainerItem, NetworkItem } from "./protocol";
import type { RunnerState } from "./snapshot";

export interface RunnerRecordView {
  id: string;
  name: string;
  hostId: string;
  githubRunnerId: number | null;
  /** Started for a scale set (011): in the listing it is found by its name. */
  scaleSet?: boolean;
  /** Launched for the repository that was listed. GitHub's runner ids mean nothing outside theirs. */
  inListedRepo: boolean;
  /** The launch ticket was claimed, so GitHub may have registered the name. */
  claimed: boolean;
  state: RunnerState;
  stopRequested: boolean;
  containerStarted: boolean;
  /** GitHub has shown it running or having run a job. */
  hadJob: boolean;
  /** Its registration was withdrawn on purpose, so its absence says nothing. */
  withdrawn: boolean;
  /**
   * Whether the list says anything about this runner: false when its launch method could not be listed, and its
   * absence is then not an absence. Left out: the list speaks for every runner or for none (`inventory.ok`).
   */
  listed?: boolean;
  /** Its container is confirmed gone. */
  containerRemoved: boolean | null;
}

export interface Registration {
  id: number;
  name: string;
}

const ended = (record: RunnerRecordView) => record.state === "finished" || record.state === "failed";

/** G1 and G2: the record that owns this registration, or null. `records` are those of the repository listed. */
export function ownsRegistration<T extends Pick<RunnerRecordView, "name" | "githubRunnerId" | "claimed"> & { scaleSet?: boolean }>(
  entry: Registration,
  records: T[]
): T | null {
  return (
    records.find((record) => record.githubRunnerId === entry.id) ??
    records.find((record) => record.githubRunnerId === null && record.claimed && record.name === entry.name) ??
    // A scale set's runner (011) was registered through another interface: the id this list gives it is not relied on.
    records.find((record) => record.scaleSet === true && record.claimed && record.name === entry.name) ??
    null
  );
}

/** M2: the record exists and belongs to this pairing or an earlier one of the same machine. */
export function ownsLocalItem(
  runnerId: string,
  callingHostId: string,
  records: Array<Pick<RunnerRecordView, "id" | "hostId">>,
  earlierHostIds: ReadonlySet<string>
): boolean {
  if (!RUNNER_ID_PATTERN.test(runnerId)) return false;
  const record = records.find((candidate) => candidate.id === runnerId);
  return record !== undefined && (record.hostId === callingHostId || earlierHostIds.has(record.hostId));
}

export const looksLikeOurs = (name: string) => RUNNER_NAME_PATTERN.test(name);

export interface DecideInput {
  hostId: string;
  /** Revoked or unpaired pairings of the same physical machine. */
  earlierHostIds: ReadonlySet<string>;
  /** Every runner of this installation that an item or a registration might belong to. */
  records: RunnerRecordView[];
  inventory: { ok: boolean; containers: ContainerItem[]; networks: NetworkItem[] };
  /** Null when GitHub could not be listed: nothing is concluded from it. */
  listing: Registration[] | null;
  /** Launches the worker has in progress. */
  launching: string[];
}

export type ItemAction = "keep" | "remove" | "leave";

export interface Decisions {
  /** One per runner id found on the host. */
  items: Array<{ runnerId: string; action: ItemAction; reason: string }>;
  /** Launches in flight that must never be claimed. */
  cancel: string[];
  /** Runners to end: their container is gone, or GitHub no longer has an idle one. */
  end: Array<{ runnerId: string; why: "container_gone" | "registration_gone" }>;
  /** Ended or cancelled runners whose registration GitHub still lists. */
  withdraw: string[];
  unrecognised: { containers: Array<{ runnerId: string; containerId: string }>; registrations: Array<{ name: string }> };
}

export function decide(input: DecideInput): Decisions {
  const { hostId, earlierHostIds, records, inventory, listing } = input;
  const byId = new Map(records.map((record) => [record.id, record]));
  const launching = new Set(input.launching);
  const owned = new Map<string, number>();
  const candidates = records.filter((record) => record.inListedRepo);
  const unrecognised: Decisions["unrecognised"] = { containers: [], registrations: [] };
  for (const entry of listing ?? []) {
    const record = ownsRegistration(entry, candidates);
    if (record) owned.set(record.id, entry.id);
    else if (looksLikeOurs(entry.name)) unrecognised.registrations.push({ name: entry.name });
  }

  const items: Decisions["items"] = [];
  const cancel: string[] = [];
  const end: Decisions["end"] = [];
  const running = new Set(inventory.containers.filter((c) => c.state === "running").map((c) => c.runnerId));
  const present = new Set([...inventory.containers, ...inventory.networks].map((item) => item.runnerId));

  for (const record of records) {
    if (record.hostId !== hostId || ended(record) || launching.has(record.id)) continue;
    if (record.state === "requested" || record.state === "verifying") cancel.push(record.id);
    // Without a measurement, an absence is not an absence.
    else if ((record.listed ?? inventory.ok) && !running.has(record.id)) {
      // Ending or cancelling a claimed launch concerns GitHub, so it waits for GitHub.
      if (listing === null) continue;
      if (record.containerStarted) end.push({ runnerId: record.id, why: "container_gone" });
      else cancel.push(record.id);
    }
  }
  const gone = new Set([...cancel, ...end.map((entry) => entry.runnerId)]);

  for (const runnerId of present) {
    const decision = (action: ItemAction, reason: string) => items.push({ runnerId, action, reason });
    if (!ownsLocalItem(runnerId, hostId, records, earlierHostIds)) {
      decision("leave", "no record of this runner");
      for (const container of inventory.containers) {
        if (container.runnerId === runnerId) unrecognised.containers.push({ runnerId, containerId: container.containerId });
      }
      continue;
    }
    const record = byId.get(runnerId)!;
    if (record.hostId !== hostId) decision("remove", "left over from an earlier pairing of this host");
    else if (ended(record)) decision("remove", "the runner has ended");
    else if (gone.has(runnerId)) decision("remove", "the launch did not finish");
    else if (record.stopRequested && running.has(runnerId)) decision("remove", "stopped by the operator");
    else if (
      // An idle runner GitHub no longer has can never take a job. A busy one may just be finishing.
      listing !== null &&
      record.inListedRepo &&
      running.has(runnerId) &&
      !record.withdrawn &&
      !record.hadJob &&
      record.githubRunnerId !== null &&
      !owned.has(runnerId)
    ) {
      end.push({ runnerId, why: "registration_gone" });
      decision("remove", "GitHub no longer has this runner");
    } else decision("keep", listing === null ? "kept until GitHub can be asked" : "registered and running");
  }

  // Only what this pairing, or an earlier one of the same machine, ran: another host's runner is its own host's to settle.
  const withdraw = [...owned.keys()].filter((runnerId) => {
    const record = byId.get(runnerId)!;
    if (record.hostId !== hostId && !earlierHostIds.has(record.hostId)) return false;
    return ended(record) || cancel.includes(runnerId) || end.some((entry) => entry.runnerId === runnerId);
  });
  return { items, cancel, end, withdraw, unrecognised };
}
