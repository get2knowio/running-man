import { beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase } from "./schema";
import { createHost, revokeHost, setDeploymentLabel } from "./hosts";
import { setDesiredCapacity } from "./capacity";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { isValidImageRef } from "../../shared/labels";
import { LINUX_ARM64 } from "../../shared/offerings";
import { DEFAULT_RUNNER_IMAGE, parseReleaseRunnerImage, runnerImageOf, UNSET_RUNNER_IMAGE } from "../../shared/runner-image";
import { VERSION } from "../../shared/version";
import { readReleasedRunnerImage } from "../core/setup-command";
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
  setReleasedRunnerImage,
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
      runnerImage: DEFAULT_RUNNER_IMAGE,
      defaultRunnerImage: DEFAULT_RUNNER_IMAGE,
    });
  });

  test("stores the repository and the image; a label is a host's, not the installation's", () => {
    setRepo(db, { id: 5, fullName: "me/private" }, "op", 10);
    updateRunnerSettings(db, { runnerImage: "amd64/ubuntu:24.04" });
    expect(getSettings(db)).toEqual({
      repo: { id: 5, fullName: "me/private" },
      defaultDeploymentLabel: "running-man-mac",
      runnerImage: "amd64/ubuntu:24.04",
      defaultRunnerImage: DEFAULT_RUNNER_IMAGE,
    });
    const host = pair(1);
    setDeploymentLabel(db, host, "mini");
    expect(getSettings(db).defaultDeploymentLabel).toBe("running-man-mac");
  });

  test("validates the image, changing nothing on refusal", () => {
    expect(() => updateRunnerSettings(db, { runnerImage: "--privileged" })).toThrow(InvalidSettingError);
    expect(getSettings(db).runnerImage).toBe(DEFAULT_RUNNER_IMAGE);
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

describe("the runner image when none is named", () => {
  const stored = () => db.query<{ runner_image: string }, []>("SELECT runner_image FROM settings WHERE id = 1").get()!.runner_image;
  const PINNED = `ghcr.io/get2knowio/running-man-runner:${VERSION}@sha256:${"d".repeat(64)}`;

  test("is Running Man's runner image of the server's own version, by tag", () => {
    expect(DEFAULT_RUNNER_IMAGE).toBe(`ghcr.io/get2knowio/running-man-runner:${VERSION}`);
    expect(runnerImageOf("1.2.3")).toBe("ghcr.io/get2knowio/running-man-runner:1.2.3");
    expect(getSettings(db).runnerImage).toBe(DEFAULT_RUNNER_IMAGE);
    expect(isValidImageRef(DEFAULT_RUNNER_IMAGE)).toBe(true);
  });

  test("a database of an earlier release, which holds the old default, moves to the new one without being written", () => {
    // What every database holds until an operator names an image: the column's default since schema version 2.
    expect(stored()).toBe("ghcr.io/actions/actions-runner:latest");
    expect(UNSET_RUNNER_IMAGE).toBe("ghcr.io/actions/actions-runner:latest");
    expect(getSettings(db).runnerImage).toBe(DEFAULT_RUNNER_IMAGE);
    // Reading changed nothing: an earlier server on this database starts what it started before.
    expect(stored()).toBe("ghcr.io/actions/actions-runner:latest");
  });

  test("a released server names it by the digest it was released with, and a later release by its own", () => {
    setReleasedRunnerImage(db, PINNED);
    expect(getSettings(db)).toMatchObject({ runnerImage: PINNED, defaultRunnerImage: PINNED });
    const later = PINNED.replace(VERSION, "99.0.0").replace(/d{64}/, "e".repeat(64));
    setReleasedRunnerImage(db, later);
    expect(getSettings(db).runnerImage).toBe(later);
    expect(stored()).toBe(UNSET_RUNNER_IMAGE);
    // Nothing stated, or something that is no image reference: the version's tag again.
    setReleasedRunnerImage(db, "--privileged");
    expect(getSettings(db).runnerImage).toBe(DEFAULT_RUNNER_IMAGE);
    setReleasedRunnerImage(db, PINNED);
    setReleasedRunnerImage(db, null);
    expect(getSettings(db).runnerImage).toBe(DEFAULT_RUNNER_IMAGE);
  });

  test("an image the operator named is kept, whatever the release's default becomes", () => {
    for (const chosen of ["registry.example/team/runner:7", "ghcr.io/actions/actions-runner:2.339.1", `ghcr.io/get2knowio/running-man-runner:0.0.1`]) {
      updateRunnerSettings(db, { runnerImage: chosen });
      expect(stored()).toBe(chosen);
      setReleasedRunnerImage(db, PINNED);
      expect(getSettings(db)).toMatchObject({ runnerImage: chosen, defaultRunnerImage: PINNED });
      setReleasedRunnerImage(db, null);
      expect(getSettings(db)).toMatchObject({ runnerImage: chosen, defaultRunnerImage: DEFAULT_RUNNER_IMAGE });
    }
  });

  test("naming the default itself keeps it the default: it follows the next release, and is not frozen at this one", () => {
    updateRunnerSettings(db, { runnerImage: "registry.example/team/runner:7" });
    setReleasedRunnerImage(db, PINNED);
    updateRunnerSettings(db, { runnerImage: PINNED });
    expect(stored()).toBe(UNSET_RUNNER_IMAGE);
    const later = PINNED.replace(VERSION, "99.0.0");
    setReleasedRunnerImage(db, later);
    expect(getSettings(db).runnerImage).toBe(later);
  });

  test("the old default's own name is refused with what it would mean and how to name GitHub's image, and nothing changes", () => {
    updateRunnerSettings(db, { runnerImage: "registry.example/team/runner:7" });
    let said = "";
    try {
      updateRunnerSettings(db, { runnerImage: "ghcr.io/actions/actions-runner:latest" });
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidSettingError);
      said = (error as Error).message;
    }
    expect(said).toContain(`it would mean ${DEFAULT_RUNNER_IMAGE}`);
    expect(said).toContain("ghcr.io/actions/actions-runner:2.339.1");
    expect(stored()).toBe("registry.example/team/runner:7");
  });

  test("the file a release carries is one image reference pinned by digest, and anything else is no statement", () => {
    expect(parseReleaseRunnerImage(`${PINNED}\n`)).toBe(PINNED);
    expect(parseReleaseRunnerImage(`ghcr.io/someone/fork-runner@sha256:${"a".repeat(64)}`)).toBe(`ghcr.io/someone/fork-runner@sha256:${"a".repeat(64)}`);
    for (const not of [null, undefined, "", "\n", DEFAULT_RUNNER_IMAGE, `${DEFAULT_RUNNER_IMAGE}@sha256:abc`, `--privileged@sha256:${"a".repeat(64)}`, `${PINNED}\n${PINNED}`, `${PINNED} --privileged`]) {
      expect(parseReleaseRunnerImage(not)).toBeNull();
    }
    expect(isValidImageRef(PINNED)).toBe(true);
  });

  test("a server reads it from beside the checksum file, and a checkout has none", () => {
    const dir = mkdtempSync(join(tmpdir(), "rm-release-"));
    expect(readReleasedRunnerImage(join(dir, "SHA256SUMS"))).toBeNull();
    writeFileSync(join(dir, "RUNNER_IMAGE"), `${PINNED}\n`);
    expect(readReleasedRunnerImage(join(dir, "SHA256SUMS"))).toBe(PINNED);
    writeFileSync(join(dir, "RUNNER_IMAGE"), "latest\n");
    expect(readReleasedRunnerImage(join(dir, "SHA256SUMS"))).toBeNull();
    rmSync(dir, { recursive: true });
  });
});

describe("drained, per host and for the pool (008)", () => {
  test("a change for every host names each host that is not drained, and only those", () => {
    const [a, b, c] = [pair(1), pair(2), pair(3)];
    setDesiredCapacity(db, a, LINUX_ARM64, { enabled: true }, "op", 5, 0);
    insertRunner(c);
    expect(undrainedHosts(db)).toEqual([{ id: a, name: "host-1" }, { id: c, name: "host-3" }]);
    expect(names(() => assertPoolDrained(db))).toEqual(["host-1", "host-3"]);
    expect(getSettings(db).runnerImage).toBe(DEFAULT_RUNNER_IMAGE);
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
