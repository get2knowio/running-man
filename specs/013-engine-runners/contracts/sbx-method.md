# Contract: The `sbx-sandbox` Method

Every `sbx` command the worker may run. Read from Docker's documentation source and CLI reference at `docker/docs` `5103ce13` for `sbx` 0.57.0 ([research.md](../research.md) R1); **none has been run by this project**. Rows marked ◇ depend on a proof row and change with its result.

All commands run as the worker's own account, with `--no-input` where the command accepts it, structured output where offered, and a time limit. The worker never runs `sbx` as root, never with `--cloud`, and never a command not listed here.

## 1. What the operator does first (the worker does none of it)

1. Installs `sbx` for the account the worker runs as (macOS: Homebrew, `docker/tap/sbx`; Ubuntu 24.04+: the `docker-sbx` package, and that account in the `kvm` group).
2. Signs in as that account: `sbx login` (a browser), or with a personal access token of Read scope on standard input.
3. Sets the preset once: `sbx policy init deny-all`.
4. Turns off what a job must not be given: `sbx settings set ssh.agentForwardingEnabled false`, then `sbx daemon restart`. Optionally `sbx settings set telemetry.disabled true`.
5. Loads the runner template: an image built from `dhi.io/sbx-templates:shell-docker` (or the shell image) with the Actions runner at a pinned version under `/home/agent/actions-runner`, saved to a tar and loaded with `sbx template load`. The guide gives the Dockerfile; the operator builds it.

## 2. Check

| Purpose | Command | Read from it |
| --- | --- | --- |
| present, version | `sbx version` | at least 0.57.0, else `engine_tool_too_old` |
| the daemon answers this account | `sbx daemon status`; if stopped, `sbx daemon start` once | else `engine_tool_not_usable` |
| health, virtualisation | `sbx diagnose --format json` | checks matched by `id`; a failed virtualisation check → `virtualisation_unavailable` |
| signed in | ◇ the sign-in check of `sbx diagnose`, or `sbx ls --json` failing for lack of one | `engine_sign_in_needed` |
| a preset is set, and which | `sbx policy ls --format json` | none → `engine_policy_not_set`; `allow-all` → ready, with `egress = not_limited` |
| agent forwarding is off | `sbx settings get ssh.agentForwardingEnabled` | `true` → held `host_path_mounted` (a host socket would be forwarded) |
| the template is loaded | `sbx template ls --format json` | absent → `template_missing` |
| the probes | §3 with probe names | [launch-method.md](./launch-method.md) §5 |

## 3. Launch

In this order; any failure runs §5 for that sandbox and reports the launch failed.

| Step | Command |
| --- | --- |
| 1. make | `sbx create --no-input --no-progress --name rm-<mark>-<runner id> --cpus <n> --memory <m>m --skills=off [--page-size 4k] --template <ref> shell` — **no path** (mountless), no `-e`, no `--env-file`, no `--mount`, no `--volume`, no `--publish`, no `--kit` |
| 2. allow | for each name of the allow list: `sbx policy allow network --sandbox rm-<mark>-<runner id> <name>` |
| 3. run | `sbx exec -i --no-progress rm-<mark>-<runner id> /bin/bash -c '<the fixed launcher>'` with the one-job configuration and a newline written to the child's standard input, then closed |

**The fixed launcher** is a constant of the worker, the same bytes for every job, holding no secret:

```text
IFS= read -r ACTIONS_RUNNER_INPUT_JITCONFIG && export ACTIONS_RUNNER_INPUT_JITCONFIG && exec /home/agent/actions-runner/run.sh
```

- The configuration is never in `argv`, in the `sbx` child's environment, or in `sbx create`.
- ◇ If P-SBX-08 shows a pipe is not carried, step 3 becomes `sbx exec -e ACTIONS_RUNNER_INPUT_JITCONFIG …` with the value in the child's environment only — today's container channel — provided P-SBX-13 finds no trace of it.
- The `sbx exec` child is kept for the job's length. Its exit code is the runner's; 125 means the sandbox could not be used, 127 that the runner program is missing — both are launch failures, not job results.
- ◇ `survivesWorkerRestart` is **no** until P-SBX-12 shows otherwise.

## 4. Observe

| Purpose | Command |
| --- | --- |
| what exists | `sbx ls --json` — names, state |
| a job is executing | `sbx exec --no-progress <name> /bin/sh -c 'ps -eo args'`, looking for `Runner.Worker` as today (`jobProcess`); unreadable → `unknown` |

## 5. Remove

`sbx rm --force <name>`, by the exact name of an instance that is ours ([launch-method.md](./launch-method.md) §3). "Removing a sandbox also removes the rules scoped to it." Never `sbx rm --all`, `sbx prune`, `sbx reset`, `sbx policy reset` — each acts on things the worker did not make.

## 6. Sweep

`sbx ls --json`; for each name with this host's mark: ours and over → §5; ours and serving → kept, reported; mark but no record and older than ten minutes → removed and reported as a leftover; no mark → not ours.

## 7. The allow list

Default, per sandbox: `github.com`, `api.github.com`, `*.actions.githubusercontent.com`, `release-assets.githubusercontent.com`, `codeload.github.com`, `results-receiver.actions.githubusercontent.com`, `*.blob.core.windows.net`. The owner extends it on the machine (`engine allow`). The worker never adds `localhost`, an address in a private range, or `*`.

`*.blob.core.windows.net` is on GitHub's own list for logs, artifacts and caches, and it is wide: it matches any storage account of that cloud, so a job can send data to one of its own. It stays on the default list because job logs need it; the guide says so.

The guide also says, in these words: names are matched as the connection claims them; a job can reach an address that an allowed name shares; UDP and ICMP are off; Docker Hub, package registries and the owner's network are not reachable unless added.

## 8. What the worker never does with `sbx`

Sign in or out; change a setting, a preset or a global rule; store a secret (`sbx secret …`); publish a port; mount anything; use `--cloud`; touch a sandbox or template it did not make; read the tool's credential store.

## 9. Measured for the offering

`tool = sbx <version>`, `uname`, `runner_elf`, `page_size`, `inner_engine`, `engine_is_hosts` (the engine id inside against `docker info` on the host where the host has an engine), `host_mounts` (the mount table inside holds no virtiofs or host path beyond the tool's own system mounts — the exact rule is fixed from the proof's recorded mount table), `own_kernel` (`measured` on Linux, where boot ids differ; `by_method` on a Mac), the `sep.*` findings, `egress`, `egress_names`, `cpus`, `memory_mb`, `survives_worker`.
