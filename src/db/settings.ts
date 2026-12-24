/** The single settings row: target repository, deployment label, runner image. */
import type { Database } from "bun:sqlite";
import { isValidDeploymentLabel, isValidImageRef } from "../../shared/labels";

export interface Settings {
  repo: { id: number; fullName: string } | null;
  deploymentLabel: string;
  runnerImage: string;
}

export class RunnerActiveError extends Error {
  constructor() {
    super("A runner is active. Stop it or wait for it to finish first.");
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

/** Settings may change only while no runner is non-terminal. */
export function assertNoActiveRunner(db: Database): void {
  if (db.query("SELECT 1 FROM runners WHERE state NOT IN ('finished','failed')").get()) throw new RunnerActiveError();
}

export function setRepo(db: Database, repo: { id: number; fullName: string }, operator: string, now: number): void {
  db.transaction(() => {
    assertNoActiveRunner(db);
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
    assertNoActiveRunner(db);
    if (deploymentLabel !== undefined) db.run("UPDATE settings SET deployment_label = ? WHERE id = 1", [deploymentLabel]);
    if (runnerImage !== undefined) db.run("UPDATE settings SET runner_image = ? WHERE id = 1", [runnerImage]);
  })();
}
