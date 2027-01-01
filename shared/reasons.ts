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

/**
 * Why an engine offering is held (013, contracts/launch-method.md §6): the codes the `sbx-sandbox` method can
 * say, and `label_collision`, which the server says. One sentence and one fix each, the same on the machine
 * and on the dashboard. A fix names the exact command where there is one, and it is the operator who runs it:
 * the worker changes no setting of the tool.
 */
export type EngineHoldCode =
  | "host_agent_forwarded"
  | "host_agent_reachable"
  | "host_credential_injectable"
  | "separation_not_measured"
  | "separation_failed"
  | "engine_tool_missing"
  | "engine_tool_too_old"
  | "engine_tool_not_usable"
  | "engine_sign_in_needed"
  | "engine_policy_not_set"
  | "virtualisation_unavailable"
  | "template_missing"
  | "inner_engine_missing"
  | "host_engine_reachable"
  | "host_path_mounted"
  | "secret_channel_unavailable"
  | "launches_failing"
  | "engine_egress_not_limited"
  | "engine_daemon_down"
  | "label_collision";

const CHECK_AGAIN = "Then `running-man-worker check` on the host measures it again at once; otherwise it is looked at again within a few minutes.";

export const ENGINE_HOLDS: Record<EngineHoldCode, { sentence: string; fix: string }> = {
  host_agent_forwarded: {
    sentence: "Docker Sandboxes would forward this account's SSH agent into sandboxes, so a job could have it sign as you. No engine runner is started while it would.",
    fix: `On the host, as the account the worker runs as: \`sbx settings set ssh.agentForwardingEnabled false\`, then \`sbx daemon restart\` (the setting takes effect only then), leave \`ssh.agentSocketPath\` unset, and keep \`SBX_SSH_AGENT_SOCK\` out of the environment the worker is started with. What it costs: no sandbox of that account, your own included, can use your SSH agent for Git or commit signing until it is set back. Running Man does not change this setting for you. ${CHECK_AGAIN}`,
  },
  host_agent_reachable: {
    sentence: "An SSH agent could be reached from inside a sandbox under test although forwarding is set off.",
    fix: "Do not use this kind on this host. `running-man-worker check` there says what was found; report it.",
  },
  host_credential_injectable: {
    sentence: "A credential is stored in Docker Sandboxes, and its proxy could add it to a job's requests. No engine runner is started while one is, or while the list cannot be read.",
    fix: `On the host, as the account the worker runs as: \`sbx secret ls --global\` and \`sbx secret ls\` list them. Remove each. A credential stored for one sandbox only holds this kind as well for now: the tool's list was only ever seen empty, so this release cannot yet tell the two apart. ${CHECK_AGAIN}`,
  },
  separation_not_measured: {
    sentence: "It has not been measured that a job here is kept apart from the host: the test did not get as far as proving anything. Not measured is not the same as safe, so no engine runner is started.",
    fix: "On the host: `running-man-worker check` runs the test again and says which step did not succeed.",
  },
  separation_failed: {
    sentence: "Data sent from inside a sandbox under test arrived where it must not.",
    fix: "Do not use this kind on this host. `running-man-worker check` there says what arrived; report it.",
  },
  engine_tool_missing: {
    sentence: "The `sbx` program is not where it was recorded for this host, or is no longer a program only its owner can change.",
    fix: "Install Docker Sandboxes for the account the worker runs as (`brew install docker/tap/sbx`), then on the host: `running-man-worker engine sbx enable`.",
  },
  engine_tool_too_old: {
    sentence: "The `sbx` program on the host is older than this release was written for.",
    fix: "Update it to 0.57.0 or later the way you installed it, then on the host: `running-man-worker engine sbx enable`.",
  },
  engine_tool_not_usable: {
    sentence: "Docker Sandboxes does not answer the account the worker runs as, or answered in a way that could not be read.",
    fix: `On the host, as that account: \`sbx diagnose\`. ${CHECK_AGAIN}`,
  },
  engine_sign_in_needed: {
    sentence: "Docker Sandboxes is not signed in for the account the worker runs as.",
    fix: `On the host, as that account: \`sbx login\`. ${CHECK_AGAIN}`,
  },
  engine_policy_not_set: {
    sentence: "Docker Sandboxes has no network policy set, so nothing limits what a sandbox may connect to.",
    fix: `On the host, as the account the worker runs as: \`sbx policy init deny-all\`. Running Man does not set it for you. ${CHECK_AGAIN}`,
  },
  virtualisation_unavailable: {
    sentence: "Docker Sandboxes says this account cannot use hardware virtualisation here.",
    fix: "On the host, as the account the worker runs as: `sbx diagnose` says why.",
  },
  template_missing: {
    sentence: "The runner program that goes into each sandbox is not prepared on this host.",
    fix: "On the host: `running-man-worker engine sbx enable --runner-version <x.y.z> --runner-sha256 <digest>`, with the version and the SHA-256 of `actions-runner-linux-arm64-<x.y.z>.tar.gz` as its release page gives them.",
  },
  inner_engine_missing: {
    sentence: "No container engine that can build and run an image was found inside a sandbox under test.",
    fix: "On the host: `running-man-worker check` says what the engine inside answered. Update `sbx`, or prepare the runner again.",
  },
  host_engine_reachable: {
    sentence: "The container engine inside a sandbox under test is the host's own.",
    fix: "Do not use this kind on this host: a job must never reach the host's engine. `running-man-worker check` says what was seen; report it.",
  },
  host_path_mounted: {
    sentence: "A folder of the host's, other than the empty one made for it, is shared into a sandbox under test.",
    fix: "Do not use this kind on this host. `running-man-worker check` names the mount; report it.",
  },
  secret_channel_unavailable: {
    sentence: "A test value handed to a sandbox on standard input did not arrive intact, so a one-job configuration could not be handed over that way.",
    fix: "On the host: `running-man-worker check` says what arrived. Nothing is started until it passes.",
  },
  engine_egress_not_limited: {
    sentence: "Nothing was seen to limit what a sandbox here may connect to, so the list of allowed names would restrict nothing. No engine runner is started until outgoing connections are denied by default.",
    fix: `On the host, as the account the worker runs as: \`sbx policy ls\` shows the preset in force; it must be the one \`sbx policy init deny-all\` sets, with no rule of your own for all sandboxes beside it: such a rule applies to a job's sandbox too. Running Man does not change it for you. ${CHECK_AGAIN}`,
  },
  engine_daemon_down: {
    sentence: "The Docker Sandboxes daemon is not running for the account the worker runs as.",
    fix: `On the host, as that account: \`sbx daemon start\`. Running Man does not start it for you: a daemon it started would carry the worker's own environment. ${CHECK_AGAIN}`,
  },
  launches_failing: {
    sentence: "Three launches of an engine runner in a row failed on the host.",
    fix: "On the host: `running-man-worker service logs` says what the last one met. Once it is put right, `running-man-worker check`.",
  },
  label_collision: {
    sentence: "A host carries a label that is kept for engine runners. Its ordinary runners are registered with that label, so a job asking for an engine runner by it could be given a plain container. No engine runner is started on any host while one does.",
    fix: "On the dashboard, drain the host named below, then edit it: take the label out of its extra labels, or give the host another label of its own. `linux-sandbox`, `sbx-sandbox`, `proxmox-vm` and anything ending in `-sandbox` are kept for engine runners.",
  },
};

const RULES_LEFT = "The test of separation passed, but what it set up could not be seen to be taken away again, so the measurement does not count. No engine runner is started until a test ends cleanly.";
export const isEngineHoldCode = (code: string): code is EngineHoldCode => Object.hasOwn(ENGINE_HOLDS, code);

/** The sentence and the fix of a hold; a code this release does not know is still said, with what to run. */
export function engineHoldText(code: string, note: string | null = null): { sentence: string; fix: string } {
  // One hold of this code is not "nothing was proved": the test passed and only its clean-up was not seen to
  // work. The host says so by the note's name; the code, and that it holds, are the same.
  if (code === "separation_not_measured" && note === "rules_left_after_test") return { sentence: RULES_LEFT, fix: ENGINE_HOLDS.separation_not_measured.fix };
  if (isEngineHoldCode(code)) return ENGINE_HOLDS[code];
  return { sentence: `The host holds this kind of runner (${code.slice(0, 60)}).`, fix: "On the host: `running-man-worker check` says why." };
}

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
  offering_held: "Read the reason on the host's row for this kind of runner, or run `running-man-worker check` on the host: it names what holds it and the command that puts it right.",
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
