/**
 * The availability heartbeat's setting. It lives in the change record: the newest `heartbeat_changed`
 * entry is the setting, and every earlier one is who set it to what, and when. Nothing else is stored.
 */
import type { Database } from "bun:sqlite";
import { branchOfRef, isValidHeartbeatLabel, isValidInterval, isValidRef, isValidWorkflowFile, type HeartbeatSetting } from "../../shared/heartbeat";
import { appendCloudEvent } from "./cloud-events";

export interface StoredHeartbeat extends HeartbeatSetting {
  /** The repository it was set for. It applies to no other. */
  repoId: number;
}

/** The newest setting, whichever repository it was for; null when none was ever saved or the entry is not usable. */
export function latestHeartbeat(db: Database): StoredHeartbeat | null {
  const row = db
    .query<{ at: number; by: string | null; cause: string; detail: string }, []>("SELECT at, by, cause, detail FROM cloud_events WHERE type = 'heartbeat_changed' ORDER BY id DESC LIMIT 1")
    .get();
  if (!row) return null;
  const detail = JSON.parse(row.detail) as Record<string, unknown>;
  // Read back as strictly as it was written: an entry that does not hold a usable setting turns nothing on.
  if (!Number.isSafeInteger(detail.repoId) || !isValidWorkflowFile(detail.workflow) || !isValidRef(detail.ref) || !isValidInterval(detail.intervalMinutes)) return null;
  // 0.6.0 kept `refs/heads/<branch>` as it was typed, and then found no runs under that name: read it as the branch.
  const ref = branchOfRef(detail.ref) ?? detail.ref;
  if (!isValidRef(ref)) return null;
  return {
    repoId: detail.repoId as number,
    enabled: detail.enabled === true,
    workflow: detail.workflow,
    ref,
    refIsDefault: detail.refIsDefault === true,
    intervalMinutes: detail.intervalMinutes,
    // An entry written before labels (or with one that is not a label) names none: any host counts.
    label: isValidHeartbeatLabel(detail.label) ? detail.label : null,
    // An entry Running Man wrote when it followed the default branch carries who set the setting, and when.
    changedBy: row.cause === "system" ? (typeof detail.setBy === "string" ? detail.setBy : null) : row.by,
    changedAt: row.cause === "system" && Number.isSafeInteger(detail.setAt) ? (detail.setAt as number) : row.at,
  };
}

export function saveHeartbeat(db: Database, setting: Omit<StoredHeartbeat, "changedBy" | "changedAt">, by: string, at: number): void {
  appendCloudEvent(db, {
    at,
    type: "heartbeat_changed",
    cause: "operator",
    by,
    detail: {
      repoId: setting.repoId,
      enabled: setting.enabled,
      workflow: setting.workflow,
      ref: setting.ref,
      refIsDefault: setting.refIsDefault,
      intervalMinutes: setting.intervalMinutes,
      label: setting.label,
    },
  });
}

/**
 * The repository's default branch has another name than the one the setting holds for "left empty":
 * the setting follows it. Written by Running Man, not by an operator; who set the setting, and when,
 * are carried along, and `from` says which name it was.
 */
export function saveHeartbeatBranch(db: Database, setting: StoredHeartbeat, branch: string, at: number): void {
  appendCloudEvent(db, {
    at,
    type: "heartbeat_changed",
    cause: "system",
    detail: {
      repoId: setting.repoId,
      enabled: setting.enabled,
      workflow: setting.workflow,
      ref: branch,
      refIsDefault: true,
      intervalMinutes: setting.intervalMinutes,
      label: setting.label,
      followed: "default_branch",
      from: setting.ref,
      setBy: setting.changedBy,
      setAt: setting.changedAt,
    },
  });
}
