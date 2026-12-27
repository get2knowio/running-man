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
  | "too_many_failures";

const WORKER = "Check that `running-man-worker run` is running on the Mac and can reach the server.";
const NOTHING = "Nothing to do.";

export const WHAT_TO_DO: Record<ReasonCode, string> = {
  host_not_apple_silicon: "Pair an Apple Silicon Mac; this one cannot run native ARM64 runners.",
  worker_translated: "Install the darwin-arm64 worker and do not run it under Rosetta.",
  engine_remote: "Point the Mac's Docker context at its local engine and unset DOCKER_HOST.",
  engine_not_arm64: "Use a container engine on the Mac that runs native ARM64 Linux.",
  image_missing_arm64: "Drain the pool, choose a runner image that has a linux/arm64 build, then Resume.",
  image_not_arm64: "Drain the pool, choose a runner image that has a linux/arm64 build, then Resume.",
  runner_binary_not_arm64: "Drain the pool, choose a runner image whose runner program is ARM64, then Resume.",
  emulation_required: "Drain the pool, choose a native linux/arm64 runner image, then Resume.",
  check_incomplete: "Run `running-man-worker check` on the Mac to see which measurement fails.",
  launch_expired: `${WORKER} A first image pull can take too long: run \`running-man-worker check\` once.`,
  container_start_timeout: `${WORKER} Check that the container engine is running and has free disk space.`,
  runner_lost: "Look at the worker's output on the Mac, and check that the Mac can reach GitHub.",
  host_lost: `The Mac was not heard from. Wake it and start the worker. ${WORKER}`,
  start_failed: "Read the engine's message: typically the engine is stopped or out of disk space.",
  exited_before_job: "Look at the worker's output on the Mac; the runner program may be too old for GitHub or unable to reach it.",
  container_lost: "The container was killed during a job. Check the Mac's engine and memory, then re-run the job in GitHub.",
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
  local_limit: "The Mac declined because of its local maximum. Raise it on the Mac with `running-man-worker limit <n>`, or lower the capacity.",
  runner_limits:
    "The Mac declined because of its per-runner limits. Run `running-man-worker check` on the Mac; change them with `running-man-worker resources`, or lower `running-man-worker limit`.",
  engine_unavailable: "Start the container engine on the Mac.",
  launch_abandoned: NOTHING,
  launch_interrupted: NOTHING,
  withdrawn_while_offline: NOTHING,
  container_lost_while_offline: NOTHING,
  host_revoked: "On that Mac, run `running-man-worker service stop` and then `running-man-worker cleanup`.",
  registration_refused: "Check the GitHub App's permissions for the repository (Settings lists them), then Retry now.",
  too_many_failures: "Read the reason given here or on the latest failed runner, fix it, then Retry now.",
};

/** Where in GitHub a permission is put right. */
export const PERMISSION_LINK = "https://github.com/settings/installations";

/** The guidance for a stored `code: sentence` reason, or null for no or an unknown code. */
export function whatToDo(reason: string | null): string | null {
  if (!reason) return null;
  const code = reason.split(":", 1)[0]!;
  return Object.hasOwn(WHAT_TO_DO, code) ? WHAT_TO_DO[code as ReasonCode] : null;
}
