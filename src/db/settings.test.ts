import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase } from "./schema";
import { createHost, revokeHost, setDeploymentLabel } from "./hosts";
import { setDesiredCapacity } from "./capacity";
import { LINUX_ARM64 } from "../../shared/offerings";
import { machine, pairedAs } from "../../tests/hosts";
import {
  assertHostDrained,
  assertNoRunners,
  assertNothingRunning,
  assertPoolDrained,
  assertUnpairable,
  CapacityEnabledError,
  getSettings,
  HostsNotDrainedError,
  InvalidSettingError,
  RunnerActiveError,
  setRepo,
  undrainedHosts,
  updateRunnerSettings,
} from "./settings";

let db: Database;
beforeEach(() => {
  db = openDatabase(":memory:");
});

const pair = (n: number) => createHost(db, machine(n), pairedAs(n), n).hostId;

function insertRunner(hostId: string, id = `r-${hostId}`) {
  db.run(
    `INSERT INTO runners (id, name, host_id, repo_id, repo_full_name, labels, runner_os, runner_arch, execution_method,
      image_ref, state, launch_id, launch_issued_at, launch_expires_at, created_at, created_by, updated_at)
     VALUES (?, ?, ?, 1, 'o/r', '[]', 'linux', 'arm64', 'docker-container', 'img', 'waiting', 'l', 1, 2, 1, 'op', 1)`,
    [id, id, hostId]
  );
  return id;
}

const names = (work: () => void): string[] | null => {
  try {
    work();
    return null;
  } catch (error) {
    if (error instanceof HostsNotDrainedError) return error.hosts.map((host) => host.name);
    throw error;
  }
};

describe("settings", () => {
  test("starts with defaults and no repository", () => {
    expect(getSettings(db)).toEqual({
      repo: null,
      defaultDeploymentLabel: "running-man-mac",
      runnerImage: "ghcr.io/actions/actions-runner:latest",
    });
  });

  test("stores the repository and the image; a label is a host's, not the installation's", () => {
    setRepo(db, { id: 5, fullName: "me/private" }, "op", 10);
    updateRunnerSettings(db, { runnerImage: "amd64/ubuntu:24.04" });
    expect(getSettings(db)).toEqual({ repo: { id: 5, fullName: "me/private" }, defaultDeploymentLabel: "running-man-mac", runnerImage: "amd64/ubuntu:24.04" });
    const host = pair(1);
    setDeploymentLabel(db, host, "mini");
    expect(getSettings(db).defaultDeploymentLabel).toBe("running-man-mac");
  });

  test("validates the image, changing nothing on refusal", () => {
    expect(() => updateRunnerSettings(db, { runnerImage: "--privileged" })).toThrow(InvalidSettingError);
    expect(getSettings(db).runnerImage).toBe("ghcr.io/actions/actions-runner:latest");
  });

  test("refuses every change while a runner is non-terminal, naming the host", () => {
    const host = pair(1);
    insertRunner(host);
    expect(names(() => setRepo(db, { id: 5, fullName: "me/private" }, "op", 10))).toEqual(["host-1"]);
    expect(names(() => updateRunnerSettings(db, { runnerImage: "img:2" }))).toEqual(["host-1"]);
    db.run("UPDATE runners SET state = 'finished'");
    // Ended is not enough: the container has to be confirmed gone.
    expect(names(() => updateRunnerSettings(db, { runnerImage: "img:2" }))).toEqual(["host-1"]);
    db.run("UPDATE runners SET container_removed = 1");
    updateRunnerSettings(db, { runnerImage: "img:2" });
    expect(getSettings(db).runnerImage).toBe("img:2");
  });
});

describe("drained, per host and for the pool (008)", () => {
  test("a change for every host names each host that is not drained, and only those", () => {
    const [a, b, c] = [pair(1), pair(2), pair(3)];
    setDesiredCapacity(db, a, LINUX_ARM64, { enabled: true }, "op", 5, 0);
    insertRunner(c);
    expect(undrainedHosts(db)).toEqual([{ id: a, name: "host-1" }, { id: c, name: "host-3" }]);
    expect(names(() => assertPoolDrained(db))).toEqual(["host-1", "host-3"]);
    expect(getSettings(db).runnerImage).toBe("ghcr.io/actions/actions-runner:latest");
    void b;
  });

  test("one host's state is no obstacle to another's", () => {
    const [a, b] = [pair(1), pair(2)];
    setDesiredCapacity(db, a, LINUX_ARM64, { enabled: true }, "op", 5, 0);
    insertRunner(a);
    expect(() => assertHostDrained(db, a)).toThrow(CapacityEnabledError);
    expect(() => assertNoRunners(db, a)).toThrow(CapacityEnabledError);
    assertHostDrained(db, b);
    assertNoRunners(db, b);
    assertUnpairable(db, b, true);
    assertUnpairable(db, b, false);
    // Something runs somewhere: what needs nothing running anywhere is refused.
    expect(() => assertNothingRunning(db)).toThrow(CapacityEnabledError);
    setDesiredCapacity(db, a, LINUX_ARM64, { enabled: false }, "op", 6, 1);
    expect(() => assertNothingRunning(db)).toThrow(RunnerActiveError);
    expect(() => assertUnpairable(db, a, true)).toThrow(RunnerActiveError);
  });

  test("a revoked host is not asked to drain, but its runner that has not ended still holds an install-wide change", () => {
    const a = pair(1);
    insertRunner(a);
    revokeHost(db, a, 9);
    expect(undrainedHosts(db)).toEqual([]);
    expect(() => assertPoolDrained(db)).toThrow(RunnerActiveError);
    db.run("UPDATE runners SET state = 'failed'");
    assertPoolDrained(db);
  });
});
