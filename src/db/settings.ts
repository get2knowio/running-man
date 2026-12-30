/**
 * The single settings row: target repository and runner image. Its `deployment_label` is,
 * since 0.6.0, only the default offered for the first host: each host has its own.
 */
import type { Database } from "bun:sqlite";
import { isValidImageRef } from "../../shared/labels";
import { DEFAULT_RUNNER_IMAGE, UNSET_RUNNER_IMAGE } from "../../shared/runner-image";

export interface Settings {
  repo: { id: number; fullName: string } | null;
  /** The label offered for the first host that is paired. No runner's label is read from here. */
  defaultDeploymentLabel: string;
  /** The image runners are started from: the one the operator named, or else `defaultRunnerImage`. */
  runnerImage: string;
  /** What `runnerImage` is while the operator has named none: this release's own runner image. */
  defaultRunnerImage: string;
}

// What a released server read from `release/RUNNER_IMAGE`: its runner image by digest. Kept for the database
// it serves, not for the process: a test's database has none, and no test changes another's.
const released = new WeakMap<Database, string>();

/** States the runner image this server was released with. Without it the default is the version's tag. */
export function setReleasedRunnerImage(db: Database, ref: string | null): void {
  if (ref !== null && isValidImageRef(ref)) released.set(db, ref);
  else released.delete(db);
}

/**
 * The image runners are started from when the operator has named none: resolved when it is read, never
 * stored. So a host moves to a release's runner image when the server is that release, without a migration,
 * and an older server on the same database goes back to what it started before.
 */
export const defaultRunnerImage = (db: Database): string => released.get(db) ?? DEFAULT_RUNNER_IMAGE;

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
    defaultDeploymentLabel: row.deployment_label,
    // The column's own default is what a database holds until an image is named (shared/runner-image.ts).
    runnerImage: row.runner_image === UNSET_RUNNER_IMAGE ? defaultRunnerImage(db) : row.runner_image,
    defaultRunnerImage: defaultRunnerImage(db),
  };
}

/** A change that concerns every host was asked for while some host is not drained. Names them. */
export class HostsNotDrainedError extends Error {
  constructor(
    public readonly hosts: Array<{ id: string; name: string }>,
    message: string
  ) {
    super(message);
  }
}

/** One host: none of its offerings enabled, and none of its runners unended. Other hosts are not looked at. */
export function assertNoRunners(db: Database, hostId: string, message?: string): void {
  if (db.query("SELECT 1 FROM capacity WHERE host_id = ? AND enabled = 1").get(hostId)) throw new CapacityEnabledError();
  if (db.query("SELECT 1 FROM runners WHERE host_id = ? AND state NOT IN ('finished','failed')").get(hostId)) {
    throw new RunnerActiveError(message);
  }
}

/** No offering of any host enabled, and no runner anywhere that has not ended. Containers not yet confirmed gone are no obstacle. */
export function assertNothingRunning(db: Database): void {
  if (db.query("SELECT 1 FROM capacity c JOIN hosts h ON h.id = c.host_id WHERE h.revoked_at IS NULL AND c.enabled = 1").get()) {
    throw new CapacityEnabledError();
  }
  if (db.query("SELECT 1 FROM runners WHERE state NOT IN ('finished','failed')").get()) throw new RunnerActiveError();
}

/** One host is drained: nothing enabled, and no runner of it occupies a slot (003 FR-035, for that host alone). */
export function assertHostDrained(db: Database, hostId: string): void {
  assertNoRunners(db, hostId);
  if (db.query("SELECT 1 FROM runners WHERE host_id = ? AND container_removed IS NOT 1").get(hostId)) throw new RunnerActiveError();
}

const isDrained = (db: Database, hostId: string): boolean => {
  try {
    assertHostDrained(db, hostId);
    return true;
  } catch (error) {
    if (error instanceof CapacityEnabledError || error instanceof RunnerActiveError) return false;
    throw error;
  }
};

/** The hosts, not revoked, that are not drained. */
export const undrainedHosts = (db: Database): Array<{ id: string; name: string }> =>
  db
    .query<{ id: string; name: string | null; display_name: string }, []>(
      "SELECT id, name, display_name FROM hosts WHERE revoked_at IS NULL ORDER BY paired_at, rowid"
    )
    .all()
    .filter((host) => !isDrained(db, host.id))
    .map((host) => ({ id: host.id, name: host.name ?? host.display_name }));

/**
 * What concerns the whole installation (the runner image, the repository) may change only
 * while every host is drained, and no runner of a host that is gone is still unended.
 */
export function assertPoolDrained(db: Database): void {
  const hosts = undrainedHosts(db);
  if (hosts.length) {
    throw new HostsNotDrainedError(
      hosts,
      `Drain ${hosts.map((host) => host.name).join(", ")} first, and wait until nothing of ${hosts.length === 1 ? "it" : "them"} is left.`
    );
  }
  if (db.query("SELECT 1 FROM runners WHERE state NOT IN ('finished','failed')").get()) throw new RunnerActiveError();
}

/**
 * Unpairing also gives up on the host's registrations: no control step looks at
 * an unpaired host. So each must be confirmed removed, or a container that is
 * still up on that host could go on taking jobs. A host out of contact can never
 * confirm its containers gone, so those alone do not hold it. Only this host's
 * runners are consulted.
 */
export function assertUnpairable(db: Database, hostId: string, inContact: boolean): void {
  if (inContact) assertHostDrained(db, hostId);
  else {
    assertNoRunners(
      db,
      hostId,
      "The host is not in contact, so it cannot end its runners. Stop each of them: it is given up a few minutes later."
    );
  }
  const registered = db
    .query<{ name: string }, [string]>("SELECT name FROM runners WHERE host_id = ? AND registration_retired IS NOT 1")
    .get(hostId);
  if (registered) {
    throw new RunnerActiveError(
      `GitHub has not confirmed that the registration of ${registered.name} is removed. Use Retry cleanup on that runner once GitHub can be reached.`
    );
  }
}

/** The same repository under its new name; allowed whatever the pool is doing. */
export function renameRepo(db: Database, repo: { id: number; fullName: string }): void {
  db.run("UPDATE settings SET repo_full_name = ? WHERE id = 1 AND repo_id = ?", [repo.fullName, repo.id]);
  // The same repository as a served one (0.7.0).
  db.run("UPDATE target_repositories SET repo_full_name = ? WHERE repo_id = ? AND removed_at IS NULL", [repo.fullName, repo.id]);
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

/** The runner image is the one setting of every host. A host's label is the host's own (`setDeploymentLabel`). */
/** Which served repository the cloud switch, the budgets and the heartbeat act on (0.7.0). Nothing of any pool changes. */
export function setPrimaryRepo(db: Database, repo: { id: number; fullName: string }, operator: string, now: number): void {
  db.run("UPDATE settings SET repo_id = ?, repo_full_name = ?, repo_selected_at = ?, repo_selected_by = ? WHERE id = 1", [repo.id, repo.fullName, now, operator]);
}

export function updateRunnerSettings(db: Database, change: { runnerImage?: unknown }): void {
  const { runnerImage } = change;
  if (runnerImage !== undefined && !isValidImageRef(runnerImage)) {
    throw new InvalidSettingError("invalid_image", "That is not a valid container image reference.");
  }
  const fallback = defaultRunnerImage(db);
  // Saved as it is written, that name would not be started: it is what stands for "no image named".
  if (runnerImage === UNSET_RUNNER_IMAGE) {
    throw new InvalidSettingError(
      "invalid_image",
      `${UNSET_RUNNER_IMAGE} was the default until 0.10 and is still what stands for "the default": saved, it would mean ${fallback}. ` +
        "To start runners from GitHub's own image, name it by version or digest, for example ghcr.io/actions/actions-runner:2.339.1."
    );
  }
  db.transaction(() => {
    assertPoolDrained(db);
    // The default, named: it stays the default, and follows the server's version. Any other image is kept as written.
    if (runnerImage !== undefined) db.run("UPDATE settings SET runner_image = ? WHERE id = 1", [runnerImage === fallback ? UNSET_RUNNER_IMAGE : runnerImage]);
  })();
}
