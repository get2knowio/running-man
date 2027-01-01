/** The paired machines, each kept separate from what it runs (002 FR-033; 008: any number of them). */
import type { Database } from "bun:sqlite";
import type { EngineReport, HostDescription, Inventory, ParsedPoll } from "../../shared/protocol";
import { HOST_TOKEN_PREFIX } from "../../shared/scrub";
import type { Isolation } from "../../shared/isolation";
import type { Facts } from "../../shared/verification";
import { EXTRA_LABEL_RULE, extraLabelProblem, isValidDeploymentLabel, isValidHostName, MAX_EXTRA_LABELS } from "../../shared/labels";
import { hashSecret, randomId, randomSecret } from "../secrets";

/** The number of hosts not revoked that this release is tested to (FR-007). A constant, not a limit of the model. */
export const HOST_CEILING = 16;

export type HostKind = "paired" | "built_in";
export type HostOs = "darwin" | "linux";

/** Why a host could not be created or changed. The route says which. */
export class HostConflictError extends Error {
  constructor(
    public readonly code:
      | "label_taken"
      | "name_taken"
      | "machine_already_paired"
      | "host_ceiling"
      | "label_invalid"
      | "name_invalid"
      | "extra_labels_invalid"
      | "extra_label_taken",
    message: string,
    /** The host that already has what was asked for. */
    public readonly holder: { id: string; name: string } | null = null
  ) {
    super(message);
  }
}

export const CONTACT_WINDOW_MS = 60 * 1000;

export type ReconcileState = "required" | "in_progress" | "waiting_for_github" | "waiting_for_engine" | "complete";

/** One preflight as it is kept: observations only; the verdict is computed on read. */
export interface StoredCheck {
  imageRef: string;
  facts: Facts;
  trigger: "requested" | "image_changed";
}

/**
 * The latest preflight, and beside it the latest of each other offering of the host (issue #59): a host
 * that offers two things is checked for each, and one check must not stand in for the other. `also` is
 * left out while the host has been checked for one offering only, so that what is stored for such a host
 * is what every release since 0.6.0 stored. A release that does not know `also` reads the rest unchanged.
 */
export interface LastCheck extends StoredCheck {
  /** The offering that was measured. Absent on a check stored before 0.6.0, or sent by an older worker: Linux ARM64 in a container. */
  offering?: string;
  /** By offering key: the latest check of every offering other than the one above, and when it was stored. */
  also?: Record<string, StoredCheck & { at: number }>;
}

export interface Host {
  id: string;
  /** The operator's name for the host. A handle, never evidence of anything. */
  name: string;
  /** The host's own label: the fifth label of its runners. Says nothing about what the host is. */
  deploymentLabel: string;
  /** Labels its runners carry after the five, in the operator's order. Other hosts may carry the same ones; says nothing about what the host is. */
  extraLabels: string[];
  /** How it registered. Never derived from a name. */
  kind: HostKind;
  /** As its worker measured it; null for a host paired by a worker older than 0.6.0, which was necessarily macOS. */
  os: HostOs | null;
  /** When the worker last sent its set of offerings; null when it never has. */
  offeringsReportedAt: number | null;
  /** The machine's own name, as the worker reported it at pairing. */
  displayName: string;
  hardwareIdHash: string;
  model: string;
  chip: string;
  osVersion: string;
  hwArch: string;
  workerVersion: string;
  pairedAt: number;
  pairedBy: string;
  revokedAt: number | null;
  lastSeenAt: number | null;
  /** As reported in the latest poll; null is read as 1. */
  maxRunners: number | null;
  maxRunnersReportedAt: number | null;
  /** Observations only; the server computes the verdict. */
  engine: Omit<EngineReport, "measuredAgoMs"> | null;
  engineReportedAt: number | null;
  inventory: Inventory | null;
  inventoryReportedAt: number | null;
  reconcileState: ReconcileState;
  /** The worker process the latest reconciliation was with. */
  reconcileSession: string | null;
  reconciledAt: number | null;
  /** The start of the current contact episode; cleared by a completed reconciliation. */
  contactLostAt: number | null;
  lastCheck: LastCheck | null;
  lastCheckAt: number | null;
  /** When a preflight is wanted; not before then. */
  checkRequestedAt: number | null;
  revokeReason: "unpaired" | "revoked" | null;
  /** The latest measurement of whether runners here can reach each other; null when none was ever reported. */
  isolation: (Isolation & { at: number }) | null;
}

interface HostRow {
  id: string;
  name: string | null;
  deployment_label: string | null;
  extra_labels: string;
  kind: HostKind;
  os: HostOs | null;
  offerings_reported_at: number | null;
  display_name: string;
  hardware_id_hash: string;
  model: string;
  chip: string;
  os_version: string;
  hw_arch: string;
  worker_version: string;
  paired_at: number;
  paired_by: string;
  revoked_at: number | null;
  last_seen_at: number | null;
  max_runners: number | null;
  max_runners_reported_at: number | null;
  engine: string | null;
  engine_reported_at: number | null;
  inventory: string | null;
  inventory_reported_at: number | null;
  reconcile_state: ReconcileState;
  reconcile_session: string | null;
  reconciled_at: number | null;
  contact_lost_at: number | null;
  last_check: string | null;
  last_check_at: number | null;
  check_requested_at: number | null;
  revoke_reason: "unpaired" | "revoked" | null;
  isolation: string | null;
  isolation_at: number | null;
}

const toHost = (row: HostRow): Host => ({
  id: row.id,
  name: row.name ?? row.display_name,
  deploymentLabel: row.deployment_label ?? "",
  extraLabels: JSON.parse(row.extra_labels),
  kind: row.kind,
  os: row.os,
  offeringsReportedAt: row.offerings_reported_at,
  displayName: row.display_name,
  hardwareIdHash: row.hardware_id_hash,
  model: row.model,
  chip: row.chip,
  osVersion: row.os_version,
  hwArch: row.hw_arch,
  workerVersion: row.worker_version,
  pairedAt: row.paired_at,
  pairedBy: row.paired_by,
  revokedAt: row.revoked_at,
  lastSeenAt: row.last_seen_at,
  maxRunners: row.max_runners,
  maxRunnersReportedAt: row.max_runners_reported_at,
  engine: row.engine ? JSON.parse(row.engine) : null,
  engineReportedAt: row.engine_reported_at,
  inventory: row.inventory ? JSON.parse(row.inventory) : null,
  inventoryReportedAt: row.inventory_reported_at,
  reconcileState: row.reconcile_state,
  reconcileSession: row.reconcile_session,
  reconciledAt: row.reconciled_at,
  contactLostAt: row.contact_lost_at,
  lastCheck: row.last_check ? JSON.parse(row.last_check) : null,
  lastCheckAt: row.last_check_at,
  checkRequestedAt: row.check_requested_at,
  revokeReason: row.revoke_reason,
  isolation: row.isolation && row.isolation_at !== null ? { ...JSON.parse(row.isolation), at: row.isolation_at } : null,
});

export const isInContact = (host: Host, now: number) => host.lastSeenAt !== null && now - host.lastSeenAt <= CONTACT_WINDOW_MS;

export function getHost(db: Database, id: string): Host | null {
  const row = db.query<HostRow, [string]>("SELECT * FROM hosts WHERE id = ?").get(id);
  return row ? toHost(row) : null;
}

/** Every host that is not revoked, in the order they were paired. */
export const listActiveHosts = (db: Database): Host[] =>
  db.query<HostRow, []>("SELECT * FROM hosts WHERE revoked_at IS NULL ORDER BY paired_at, rowid").all().map(toHost);

/** Where each host that was ever paired, revoked or not, stands in the order they were paired. */
export function pairingOrder(db: Database): Map<string, number> {
  const rows = db.query<{ id: string }, []>("SELECT id FROM hosts ORDER BY paired_at, rowid").all();
  return new Map(rows.map((row, index) => [row.id, index]));
}

/** A host by its id, unless it has been revoked or unpaired. */
export function getActiveHost(db: Database, id: string): Host | null {
  const row = db.query<HostRow, [string]>("SELECT * FROM hosts WHERE id = ? AND revoked_at IS NULL").get(id);
  return row ? toHost(row) : null;
}

export const countActiveHosts = (db: Database): number =>
  db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM hosts WHERE revoked_at IS NULL").get()!.n;

/** The pairing, not revoked, of this physical machine. */
export function findActiveByHardware(db: Database, hardwareIdHash: string): Host | null {
  const row = db.query<HostRow, [string]>("SELECT * FROM hosts WHERE hardware_id_hash = ? AND revoked_at IS NULL").get(hardwareIdHash);
  return row ? toHost(row) : null;
}

const holderOf = (db: Database, column: "name" | "deployment_label", value: string, except: string | null) => {
  const row = db
    .query<{ id: string; name: string | null; display_name: string }, [string, string | null]>(
      `SELECT id, name, display_name FROM hosts WHERE revoked_at IS NULL AND ${column} = ?1 COLLATE NOCASE AND (?2 IS NULL OR id <> ?2)`
    )
    .get(value, except);
  return row ? { id: row.id, name: row.name ?? row.display_name } : null;
};

/** Throws when another host that is not revoked already has this name. */
export function assertNameFree(db: Database, name: string, except: string | null = null): void {
  if (!isValidHostName(name)) throw new HostConflictError("name_invalid", "A host's name is 1-64 characters, with no control characters.");
  const holder = holderOf(db, "name", name.trim(), except);
  if (holder) throw new HostConflictError("name_taken", `Another host is already named ${holder.name}.`, holder);
}

/** A host, not revoked and other than `except`, that has this label among its extra labels. */
function extraHolderOf(db: Database, label: string, except: string | null): { id: string; name: string } | null {
  const wanted = label.toLowerCase();
  const host = listActiveHosts(db).find(
    (candidate) => candidate.id !== except && candidate.extraLabels.some((extra) => extra.toLowerCase() === wanted)
  );
  return host ? { id: host.id, name: host.name } : null;
}

/**
 * Throws when the label has the wrong form, is one Running Man assigns itself, belongs to another
 * host that is not revoked, or is an extra label of another host: a host's own label names that host
 * alone. Whether it is among the extra labels of the host being changed is for the caller, who knows
 * what those are about to be.
 */
export function assertLabelFree(db: Database, label: string, except: string | null = null): void {
  if (!isValidDeploymentLabel(label)) {
    throw new HostConflictError(
      "label_invalid",
      "The label must be 1-64 letters, digits, '.', '_' or '-', starting with a letter or digit, and not one Running Man assigns itself (self-hosted, linux, macOS, windows, ARM64, ARM, X64, docker-container, tart-vm, linux-sandbox, sbx-sandbox, proxmox-vm, or anything ending in -sandbox)."
    );
  }
  const holder = holderOf(db, "deployment_label", label, except);
  if (holder) throw new HostConflictError("label_taken", `The label ${label} is already used by ${holder.name}.`, holder);
  const extra = extraHolderOf(db, label, except);
  if (extra) {
    throw new HostConflictError(
      "label_taken",
      `The label ${label} is an extra label of ${extra.name}. A host's own label names that host alone: remove the extra label first.`,
      extra
    );
  }
}

/** What else an extra label must stay clear of, which this module does not store. */
export interface ExtraLabelContext {
  /** Every label of every cloud destination: a job naming one may be meant for that destination. */
  destinationLabels: readonly string[];
  /** The host's own label as it will be once the change is made. */
  ownLabel: string;
  /** For the label a pairing still open will give its host. */
  now: number;
}

/**
 * Throws unless these can be the extra labels of the host: at most eight, each of the right form and
 * not reserved, none twice, none the own label of any host (this one's included, and one a pairing
 * still open has promised), none a label of a cloud destination. Sharing one with another host's
 * extra labels is allowed: that is what they are for. `id` is null for a host that does not exist
 * yet: one a pairing is being started for.
 */
export function assertExtraLabelsUsable(db: Database, id: string | null, labels: readonly string[], context: ExtraLabelContext): void {
  const invalid = (message: string) => new HostConflictError("extra_labels_invalid", message);
  if (labels.length > MAX_EXTRA_LABELS) {
    throw invalid(
      `A host has at most ${MAX_EXTRA_LABELS} extra labels: its runners are registered with five labels of their own and these, ${5 + MAX_EXTRA_LABELS} in all.`
    );
  }
  const seen = new Set<string>();
  const carried = new Set((id === null ? [] : (getHost(db, id)?.extraLabels ?? [])).map((label) => label.toLowerCase()));
  for (const label of labels) {
    if (extraLabelProblem(label) === "reserved" && carried.has(String(label).toLowerCase())) {
      // Carried since before the label was reserved: said plainly, so that the edit that takes it out is the obvious one.
      throw invalid(`${label} is now kept for engine runners, and this host still carries it. Take it out of the extra labels in this change; every other label can stay.`);
    }
    if (extraLabelProblem(label) !== null) throw invalid(`${JSON.stringify(String(label).slice(0, 80))} cannot be an extra label. ${EXTRA_LABEL_RULE}`);
    const key = label.toLowerCase();
    if (seen.has(key)) throw invalid(`The extra label ${label} is listed twice.`);
    seen.add(key);
    if (context.destinationLabels.some((taken) => taken.toLowerCase() === key)) {
      throw invalid(`The label ${label} belongs to a cloud destination: a job that names it may be meant for that destination, not for your own runners.`);
    }
    if (key === context.ownLabel.toLowerCase()) {
      throw new HostConflictError("extra_label_taken", `The label ${label} is this host's own label, which its runners already carry.`);
    }
    const holder = holderOf(db, "deployment_label", label, id);
    if (holder) {
      throw new HostConflictError(
        "extra_label_taken",
        `The label ${label} is the own label of ${holder.name}, which names that host alone. Choose another, or change that host's label first.`,
        holder
      );
    }
    const promised = db
      .query<{ n: number }, [string, number]>(
        "SELECT COUNT(*) AS n FROM pairing_codes WHERE deployment_label = ?1 COLLATE NOCASE AND used_at IS NULL AND expires_at > ?2"
      )
      .get(label, context.now)!.n;
    if (promised > 0) {
      throw new HostConflictError("extra_label_taken", `The label ${label} is promised to a host that is being paired, as its own label.`);
    }
  }
}

/** The caller has checked the labels with `assertExtraLabelsUsable` and that every offering of the host is drained. */
export function setExtraLabels(db: Database, id: string, labels: readonly string[]): void {
  db.run("UPDATE hosts SET extra_labels = ? WHERE id = ? AND revoked_at IS NULL", [JSON.stringify(labels), id]);
}

/** A name that no host not revoked has: the wanted one, or it with the first free number after it. */
export function freeHostName(db: Database, wanted: string): string {
  const base = wanted.trim().slice(0, 60) || "host";
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? base : `${base} ${n}`;
    if (!holderOf(db, "name", candidate, null)) return candidate;
  }
}

/** A label that no host not revoked has: the wanted one, else `running-man-<n>` with the first free number. */
export function freeDeploymentLabel(db: Database, wanted: string): string {
  const free = (label: string) => !holderOf(db, "deployment_label", label, null) && !extraHolderOf(db, label, null);
  if (isValidDeploymentLabel(wanted) && free(wanted)) return wanted;
  for (let n = 2; ; n++) {
    const candidate = `running-man-${n}`;
    if (free(candidate)) return candidate;
  }
}

export interface NewHost {
  name: string;
  deploymentLabel: string;
  kind: HostKind;
  /** null: the worker is older than 0.6.0 and said nothing, so it was macOS. */
  os: HostOs | null;
  operator: string;
}

/**
 * Returns the host token exactly once; only its hash is stored. Other hosts are not touched.
 * Throws a `HostConflictError` when the machine is already paired, the name or the label is
 * taken, or the ceiling is reached; the unique indexes say the same should two pairings race.
 */
export function createHost(db: Database, description: HostDescription, host: NewHost, now: number): { hostId: string; token: string } {
  return db.transaction(() => {
    const paired = findActiveByHardware(db, description.hardwareIdHash);
    if (paired) {
      throw new HostConflictError("machine_already_paired", `This machine is already paired as ${paired.name}.`, { id: paired.id, name: paired.name });
    }
    if (countActiveHosts(db) >= HOST_CEILING) {
      throw new HostConflictError("host_ceiling", `${HOST_CEILING} hosts are paired, which is the most this release is tested with. Unpair one first.`);
    }
    assertNameFree(db, host.name);
    assertLabelFree(db, host.deploymentLabel);
    const hostId = randomId("host");
    const token = HOST_TOKEN_PREFIX + randomSecret(32);
    db.run(
      `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, token_hash, paired_at, paired_by,
         name, deployment_label, kind, os)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        hostId,
        description.displayName,
        description.hardwareIdHash,
        description.model,
        description.chip,
        description.osVersion,
        description.hwArch,
        description.workerVersion,
        hashSecret(token),
        now,
        host.operator,
        host.name.trim(),
        host.deploymentLabel,
        host.kind,
        host.os,
      ]
    );
    return { hostId, token };
  })();
}

export function renameHost(db: Database, id: string, name: string): void {
  assertNameFree(db, name, id);
  db.run("UPDATE hosts SET name = ? WHERE id = ? AND revoked_at IS NULL", [name.trim(), id]);
}

/** The caller has checked that every offering of the host is drained. */
export function setDeploymentLabel(db: Database, id: string, label: string): void {
  assertLabelFree(db, label, id);
  db.run("UPDATE hosts SET deployment_label = ? WHERE id = ? AND revoked_at IS NULL", [label, id]);
}

/** The operating system a host measured for itself, once it says. Never unset by a report that leaves it out. */
export function setHostOs(db: Database, id: string, os: HostOs): void {
  db.run("UPDATE hosts SET os = ? WHERE id = ?", [os, id]);
}

export function markOfferingsReported(db: Database, id: string, now: number): void {
  db.run("UPDATE hosts SET offerings_reported_at = ? WHERE id = ?", [now, id]);
}

export function findHostByToken(db: Database, token: string): Host | null {
  const row = db
    .query<HostRow, [string]>("SELECT * FROM hosts WHERE token_hash = ? AND revoked_at IS NULL")
    .get(hashSecret(token));
  return row ? toHost(row) : null;
}

export function touchHost(db: Database, id: string, now: number, workerVersion?: string): void {
  db.run("UPDATE hosts SET last_seen_at = ?, worker_version = COALESCE(?, worker_version) WHERE id = ?", [now, workerVersion ?? null, id]);
}

/** What a host says about itself in a poll. */
export function recordHostReport(
  db: Database,
  id: string,
  report: Pick<ParsedPoll, "maxRunners" | "inventory" | "engine">,
  now: number
): void {
  db.run(
    "UPDATE hosts SET max_runners = ?, max_runners_reported_at = ?, inventory = ?, inventory_reported_at = ? WHERE id = ?",
    [report.maxRunners, now, JSON.stringify(report.inventory), now, id]
  );
  if (report.engine) {
    const { measuredAgoMs, ...engine } = report.engine;
    db.run("UPDATE hosts SET engine = ?, engine_reported_at = ? WHERE id = ?", [JSON.stringify(engine), now - measuredAgoMs, id]);
  } else if (report.maxRunners === null) {
    // An older worker: whatever a newer one once said no longer describes this host.
    db.run("UPDATE hosts SET engine = NULL, engine_reported_at = NULL WHERE id = ?", [id]);
  }
}

/** Ends the pairing. The token's hash is kept only to tell its later use apart from any other bad token. */
export function revokeHost(db: Database, id: string, now: number, reason: "unpaired" | "revoked" = "unpaired"): void {
  db.run(
    `UPDATE hosts SET revoked_at = ?, revoke_reason = ?, revoked_token_hash = token_hash, token_hash = NULL,
       check_requested_at = NULL, contact_lost_at = NULL
     WHERE id = ? AND revoked_at IS NULL`,
    [now, reason, id]
  );
}

/** A request with the token of a host that was revoked (not merely unpaired). */
export function isRevokedToken(db: Database, token: string): Host | null {
  const row = db
    .query<HostRow, [string]>("SELECT * FROM hosts WHERE revoked_token_hash = ? AND revoke_reason = 'revoked'")
    .get(hashSecret(token));
  return row ? toHost(row) : null;
}

export const listRevokedHosts = (db: Database): Host[] =>
  db.query<HostRow, []>("SELECT * FROM hosts WHERE revoke_reason = 'revoked' ORDER BY revoked_at").all().map(toHost);

/** Every pairing there has been, however it ended; oldest first. */
export const listHosts = (db: Database): Host[] =>
  db.query<HostRow, []>("SELECT * FROM hosts ORDER BY paired_at, rowid").all().map(toHost);

/** Earlier pairings of the same physical machine. */
export const findEarlierPairings = (db: Database, hardwareIdHash: string): Set<string> =>
  new Set(
    db
      .query<{ id: string }, [string]>("SELECT id FROM hosts WHERE hardware_id_hash = ? AND revoked_at IS NOT NULL")
      .all(hardwareIdHash)
      .map((row) => row.id)
  );

/** A poll of this session, or nothing at all, is no longer enough to start anything. */
export function setReconcileState(db: Database, id: string, state: ReconcileState, session?: string): void {
  db.run("UPDATE hosts SET reconcile_state = ?, reconcile_session = COALESCE(?, reconcile_session) WHERE id = ?", [
    state,
    session ?? null,
    id,
  ]);
}

/** Server start: nothing is known of any host until it reports. */
export function markAllReconcileRequired(db: Database): void {
  db.run("UPDATE hosts SET reconcile_state = 'required' WHERE revoked_at IS NULL");
}

export function completeHostReconciliation(db: Database, id: string, now: number): void {
  db.run("UPDATE hosts SET reconcile_state = 'complete', reconciled_at = ?, contact_lost_at = NULL, check_requested_at = ? WHERE id = ?", [
    now,
    now,
    id,
  ]);
}

export function setContactLost(db: Database, id: string, since: number): void {
  db.run("UPDATE hosts SET contact_lost_at = COALESCE(contact_lost_at, ?), reconcile_state = 'required' WHERE id = ?", [since, id]);
}

export function requestCheck(db: Database, id: string, notBefore: number): void {
  db.run("UPDATE hosts SET check_requested_at = ? WHERE id = ?", [notBefore, id]);
}

export function storeCheck(db: Database, id: string, check: LastCheck, now: number, again: number | null): void {
  db.run("UPDATE hosts SET last_check = ?, last_check_at = ?, check_requested_at = ? WHERE id = ?", [
    JSON.stringify(check),
    now,
    again,
    id,
  ]);
}

/** Kept until the next measurement: a check that could not get as far as measuring it says nothing about it. */
export function storeIsolation(db: Database, id: string, isolation: Isolation, now: number): void {
  db.run("UPDATE hosts SET isolation = ?, isolation_at = ? WHERE id = ?", [JSON.stringify(isolation), now, id]);
}

/** The measurements a reconciliation carried. */
export function storeHostFacts(
  db: Database,
  id: string,
  report: { host: Facts["host"]; engine: NonNullable<Host["engine"]>; maxRunners: number; workerVersion: string },
  now: number
): void {
  db.run(
    `UPDATE hosts SET host_facts = ?, host_facts_at = ?, engine = ?, engine_reported_at = ?, max_runners = ?,
       max_runners_reported_at = ?, worker_version = ? WHERE id = ?`,
    [JSON.stringify(report.host), now, JSON.stringify(report.engine), now, report.maxRunners, now, report.workerVersion, id]
  );
}
