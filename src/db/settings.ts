/** The single settings row: target repository, deployment label, runner image. */
import type { Database } from "bun:sqlite";
import { isValidDeploymentLabel, isValidImageRef } from "../../shared/labels";

export interface Settings {
  repo: { id: number; fullName: string } | null;
  deploymentLabel: string;
  runnerImage: string;
}

export class RunnerActiveError extends Error {
  constructor(message = "Runners are still active, or their containers are not confirmed removed. Wait for them, or use Retry cleanup.") {
    super(message);
  }
}

export class CapacityEnabledError extends Error {
  constructor() {
    super("Drain the pool first.");
  }
}

export class InvalidSettingError extends Error {
  constructor(
    public readonly code: "invalid_label" | "invalid_image",
    message: string
  ) {
    super(message);
  }
}

export function getSettings(db: Database): Settings {
  const row = db
    .query<{ repo_id: number | null; repo_full_name: string | null; deployment_label: string; runner_image: string }, []>(
      "SELECT repo_id, repo_full_name, deployment_label, runner_image FROM settings WHERE id = 1"
    )
    .get()!;
  return {
    repo: row.repo_id !== null && row.repo_full_name !== null ? { id: row.repo_id, fullName: row.repo_full_name } : null,
    deploymentLabel: row.deployment_label,
    runnerImage: row.runner_image,
  };
}

/** Not enabled and no runner that has not ended. */
export function assertNoRunners(db: Database, message?: string): void {
  if (db.query("SELECT 1 FROM capacity c JOIN hosts h ON h.id = c.host_id WHERE h.revoked_at IS NULL AND c.enabled = 1").get()) {
    throw new CapacityEnabledError();
  }
  if (db.query("SELECT 1 FROM runners WHERE state NOT IN ('finished','failed')").get()) throw new RunnerActiveError(message);
}

/** Settings may change only while the pool is not enabled and no runner occupies a slot (FR-035). */
export function assertPoolDrained(db: Database): void {
  assertNoRunners(db);
  const unconfirmed = db.query(
    `SELECT 1 FROM runners r JOIN hosts h ON h.id = r.host_id WHERE h.revoked_at IS NULL AND r.container_removed IS NOT 1`
  );
  if (unconfirmed.get()) throw new RunnerActiveError();
}

/**
 * Unpairing also gives up on the host's registrations: no control step looks at
 * an unpaired host. So each must be confirmed removed, or a container that is
 * still up on that Mac could go on taking jobs. A Mac out of contact can never
 * confirm its containers gone, so those alone do not hold it.
 */
export function assertUnpairable(db: Database, inContact: boolean): void {
  if (inContact) assertPoolDrained(db);
  else {
    assertNoRunners(
      db,
      "The Mac is not in contact, so it cannot end its runners. Stop each of them: it is given up a few minutes later."
    );
  }
  const registered = db
    .query<{ name: string }, []>(
      `SELECT r.name FROM runners r JOIN hosts h ON h.id = r.host_id WHERE h.revoked_at IS NULL AND r.registration_retired IS NOT 1`
    )
    .get();
  if (registered) {
    throw new RunnerActiveError(
      `GitHub has not confirmed that the registration of ${registered.name} is removed. Use Retry cleanup on that runner once GitHub can be reached.`
    );
  }
}

/** The same repository under its new name; allowed whatever the pool is doing. */
export function renameRepo(db: Database, repo: { id: number; fullName: string }): void {
  db.run("UPDATE settings SET repo_full_name = ? WHERE id = 1 AND repo_id = ?", [repo.fullName, repo.id]);
}

export function setRepo(db: Database, repo: { id: number; fullName: string }, operator: string, now: number): void {
  db.transaction(() => {
    assertPoolDrained(db);
    db.run("UPDATE settings SET repo_id = ?, repo_full_name = ?, repo_selected_at = ?, repo_selected_by = ? WHERE id = 1", [
      repo.id,
      repo.fullName,
      now,
      operator,
    ]);
  })();
}

export function updateRunnerSettings(db: Database, change: { deploymentLabel?: unknown; runnerImage?: unknown }): void {
  const { deploymentLabel, runnerImage } = change;
  if (deploymentLabel !== undefined && !isValidDeploymentLabel(deploymentLabel)) {
    throw new InvalidSettingError(
      "invalid_label",
      "The label must be 1-64 letters, digits, '.', '_' or '-', starting with a letter or digit, and not self-hosted, linux or ARM64."
    );
  }
  if (runnerImage !== undefined && !isValidImageRef(runnerImage)) {
    throw new InvalidSettingError("invalid_image", "That is not a valid container image reference.");
  }
  db.transaction(() => {
    assertPoolDrained(db);
    if (deploymentLabel !== undefined) db.run("UPDATE settings SET deployment_label = ? WHERE id = 1", [deploymentLabel]);
    if (runnerImage !== undefined) db.run("UPDATE settings SET runner_image = ? WHERE id = 1", [runnerImage]);
  })();
}
