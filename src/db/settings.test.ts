import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase } from "./schema";
import { getSettings, InvalidSettingError, RunnerActiveError, setRepo, updateRunnerSettings } from "./settings";

let db: Database;
beforeEach(() => {
  db = openDatabase(":memory:");
});

function insertRunner() {
  db.run(
    `INSERT INTO hosts (id, display_name, hardware_id_hash, model, chip, os_version, hw_arch, worker_version, paired_at, paired_by)
     VALUES ('h', 'm', 'h', 'm', 'c', 'o', 'arm64', '1', 1, 'op')`
  );
  db.run(
    `INSERT INTO runners (id, name, host_id, repo_id, repo_full_name, labels, runner_os, runner_arch, execution_method,
      image_ref, state, launch_id, launch_issued_at, launch_expires_at, created_at, created_by, updated_at)
     VALUES ('r', 'r', 'h', 1, 'o/r', '[]', 'linux', 'arm64', 'docker-container', 'img', 'waiting', 'l', 1, 2, 1, 'op', 1)`
  );
}

describe("settings", () => {
  test("starts with defaults and no repository", () => {
    expect(getSettings(db)).toEqual({
      repo: null,
      deploymentLabel: "running-man-mac",
      runnerImage: "ghcr.io/actions/actions-runner:latest",
    });
  });

  test("stores the repository, label and image", () => {
    setRepo(db, { id: 5, fullName: "me/private" }, "op", 10);
    updateRunnerSettings(db, { deploymentLabel: "mini", runnerImage: "amd64/ubuntu:24.04" });
    expect(getSettings(db)).toEqual({ repo: { id: 5, fullName: "me/private" }, deploymentLabel: "mini", runnerImage: "amd64/ubuntu:24.04" });
  });

  test("validates the label and image, changing nothing on refusal", () => {
    expect(() => updateRunnerSettings(db, { deploymentLabel: "linux" })).toThrow(InvalidSettingError);
    expect(() => updateRunnerSettings(db, { deploymentLabel: "ok", runnerImage: "--privileged" })).toThrow(InvalidSettingError);
    expect(getSettings(db).deploymentLabel).toBe("running-man-mac");
  });

  test("refuses every change while a runner is non-terminal", () => {
    insertRunner();
    expect(() => setRepo(db, { id: 5, fullName: "me/private" }, "op", 10)).toThrow(RunnerActiveError);
    expect(() => updateRunnerSettings(db, { deploymentLabel: "mini" })).toThrow(RunnerActiveError);
    db.run("UPDATE runners SET state = 'finished'");
    // Ended is not enough: the container has to be confirmed gone.
    expect(() => updateRunnerSettings(db, { deploymentLabel: "mini" })).toThrow(RunnerActiveError);
    db.run("UPDATE runners SET container_removed = 1");
    updateRunnerSettings(db, { deploymentLabel: "mini" });
    expect(getSettings(db).deploymentLabel).toBe("mini");
  });
});
