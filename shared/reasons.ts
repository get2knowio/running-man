/** Failure code -> what the operator can do about it (FR-030, SC-011). */
import type { RefusalCode } from "./verification";

export type ReasonCode =
  | RefusalCode
  | "launch_expired"
  | "container_start_timeout"
  | "runner_lost"
  | "host_lost"
  | "start_failed"
  | "exited_before_job"
  | "container_lost"
  | "stopped_while_busy"
  | "stopped_before_job"
  | "stopped_before_start"
  | "retired_before_job"
  | "retired_before_start"
  | "github_unavailable"
  | "repo_not_private"
  | "repo_unavailable"
  | "repo_renamed"
  | "runner_access_missing"
  | "local_limit"
  | "runner_limits"
  | "engine_unavailable"
  | "launch_abandoned"
  | "launch_interrupted"
  | "withdrawn_while_offline"
  | "container_lost_while_offline"
  | "host_revoked"
  | "registration_refused"
  | "too_many_failures"
  // 0.7.0: why nothing was registered for one target. No other target, and no host, is held up by it.
  | "target_removed"
  | "group_changed"
  | "group_missing"
  | "permission_missing"
  | "suspended"
  | "unreachable"
  | "target_unreachable"
  // Scale sets (011, experimental).
  | "scale_sets_off"
  | "scale_set_removed"
  | "scale_set_held"
  | "not_listening"
  | "no_job_assigned";

const WORKER = "Check that `running-man-worker run` is running on the host and can reach the server.";
const NOTHING = "Nothing to do.";

export const WHAT_TO_DO: Record<ReasonCode, string> = {
  host_not_apple_silicon: "Pair an Apple Silicon Mac; this one cannot run native ARM64 runners.",
  worker_translated: "Install the darwin-arm64 worker and do not run it under Rosetta.",
  engine_remote: "Point the host's Docker context at its local engine and unset DOCKER_HOST.",
  engine_not_arm64: "Use a container engine on the host that runs native ARM64 Linux.",
  image_missing_arm64: "Drain the pool, choose a runner image that has a linux/arm64 build, then Resume.",
  image_not_arm64: "Drain the pool, choose a runner image that has a linux/arm64 build, then Resume.",
  runner_binary_not_arm64: "Drain the pool, choose a runner image whose runner program is ARM64, then Resume.",
  emulation_required: "Drain the pool, choose a native linux/arm64 runner image, then Resume.",
  check_incomplete: "Run `running-man-worker check` on the host to see which measurement fails.",
  host_arch_unsupported: "Pair a host that measures the architecture wanted; a host offers only what it measures.",
  engine_not_native: "Use a container engine on the host that runs Linux natively at the host's own architecture.",
  engine_not_permitted:
    "On the host, let the user the worker runs as use the container engine: add it to the engine's group (for Docker: `sudo usermod -aG docker <user>`) and restart the worker's service. To check by hand, run `running-man-worker check` as that user (`sudo -iu <service user>`).",
  image_missing_native: "Drain every host, choose a runner image that has a build for this host's architecture, then Resume.",
  image_not_native: "Drain every host, choose a runner image that has a build for this host's architecture, then Resume.",
  runner_binary_not_native: "Drain every host, choose a runner image whose runner program is built for this host's architecture, then Resume.",
  launch_expired: `${WORKER} A first image pull can take too long: run \`running-man-worker check\` once.`,
  container_start_timeout: `${WORKER} Check that the container engine is running and has free disk space.`,
  runner_lost: "Look at the worker's output on the host, and check that the host can reach GitHub.",
  host_lost: `The host was not heard from. Wake it and start the worker. ${WORKER}`,
  start_failed: "Read the engine's message: typically the engine is stopped or out of disk space.",
  exited_before_job: "Look at the worker's output on the host; the runner program may be too old for GitHub or unable to reach it.",
  container_lost: "The container was killed during a job. Check the host's engine and memory, then re-run the job in GitHub.",
  stopped_while_busy: "Re-run the job in GitHub if it is still wanted.",
  stopped_before_job: NOTHING,
  stopped_before_start: NOTHING,
  retired_before_job: NOTHING,
  retired_before_start: NOTHING,
  github_unavailable: "Check the GitHub connection in Settings; GitHub may be temporarily unavailable.",
  repo_not_private: "Make the repository private again in GitHub, or Drain and connect another private repository.",
  repo_unavailable: "Give the GitHub App access to the repository again, or Drain and connect another one.",
  runner_access_missing: "Approve the GitHub App's permissions for the repository again (Settings lists them), or Drain and connect another one.",
  repo_renamed: "Nothing to do. The next attempt uses the new name.",
  local_limit: "The host declined because of its local maximum. Raise it on the host with `running-man-worker limit <n>`, or lower the capacity.",
  runner_limits:
    "The host declined because of its per-runner limits. Run `running-man-worker check` on the host; change them with `running-man-worker resources`, or lower `running-man-worker limit`.",
  engine_unavailable: "Start the container engine on the host.",
  launch_abandoned: NOTHING,
  launch_interrupted: NOTHING,
  withdrawn_while_offline: NOTHING,
  container_lost_while_offline: NOTHING,
  host_revoked: "On that host, run `running-man-worker service stop` and then `running-man-worker cleanup`.",
  registration_refused: "Check the GitHub App's permissions for the repository (Settings lists them), then Retry now.",
  too_many_failures: "Read the reason given here or on the latest failed runner, fix it, then Retry now.",
  target_removed: NOTHING,
  group_changed: "On the dashboard, open the organization under Serving and choose Put back. Until then nothing is registered for it.",
  group_missing: "On the dashboard, open the organization under Serving and choose Put back: the runner group is created again.",
  permission_missing: "An owner of the organization approves “Self-hosted runners: Read and write” for the GitHub App (Settings lists what is granted).",
  suspended: "Unsuspend or reinstall the GitHub App on that account in GitHub. Other accounts keep being served.",
  target_unreachable: "Once GitHub answers for that account again, the registration is removed by itself. Until then it is listed as not confirmed removed.",
  unreachable: "Nothing to do here: runners are registered again once GitHub answers for that account.",
  scale_sets_off: "Set SCALE_SETS=true on the server again, or remove the scale set while it is on.",
  scale_set_removed: NOTHING,
  scale_set_held: "On the dashboard, the scale set's line says what differs and what to do about it.",
  not_listening: "Nothing to do: a runner is started again once the scale set's session is open.",
  no_job_assigned: NOTHING,
};

/** Where in GitHub a permission is put right. */
export const PERMISSION_LINK = "https://github.com/settings/installations";

/**
 * Where the fix differs with the host's own operating system. Chosen by what the host
 * measured of itself, never by its name; a host that has not said is told the general way.
 */
const ON_LINUX: Partial<Record<ReasonCode, string>> = {
  host_lost: `The host was not heard from. Check that it is up and that the worker's service is running. ${WORKER}`,
  engine_unavailable: "Start the container engine on the host, for example `sudo systemctl start docker`.",
};
const ON_MACOS: Partial<Record<ReasonCode, string>> = {
  host_lost: `The host was not heard from. Wake it and start the worker. ${WORKER}`,
  engine_unavailable: "Start the container engine on the host (Docker Desktop, OrbStack or Colima).",
};

export type HostOsName = "darwin" | "linux" | null | undefined;

/** The guidance for a code on a host of this operating system. */
export function guidanceFor(code: ReasonCode, os?: HostOsName): string {
  const specific = os === "linux" ? ON_LINUX[code] : os === "darwin" ? ON_MACOS[code] : undefined;
  return specific ?? WHAT_TO_DO[code];
}

/** The guidance for a stored `code: sentence` reason, or null for no or an unknown code. */
export function whatToDo(reason: string | null, os?: HostOsName): string | null {
  if (!reason) return null;
  const code = reason.split(":", 1)[0]!;
  return Object.hasOwn(WHAT_TO_DO, code) ? guidanceFor(code as ReasonCode, os) : null;
}
