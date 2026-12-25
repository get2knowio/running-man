# Contract: Worker CLI — changes for capacity control

Extends [002's worker CLI](../../002-first-arm64-job/contracts/worker-cli.md). Still one self-contained executable for macOS on Apple Silicon, run in the foreground. Commands not listed are unchanged.

## New command

| Command | Behaviour | Exit code |
| --- | --- | --- |
| `limit` | Print this Mac's local maximum and where it is stored. | 0 |
| `limit <n>` | Set the local maximum to `n` (whole number 1–8). Written to `~/.config/running-man/limits.json` (`{ "maxRunners": n }`, mode `0600`). Takes effect on a running `run` at its next poll, without a restart and without touching running containers. Works whether or not the Mac is paired. | 0 set · 2 not a whole number 1–8 |

The local maximum is 1 when the file is absent. A file that cannot be read or holds anything other than a whole number 1–8 is treated as 1, and `run` prints a warning. There is no flag, environment variable or server message that raises it.

## Changed commands

| Command | Change |
| --- | --- |
| `run` | Runs up to the local maximum of runners at once (002: one). Re-reads the local maximum before every poll and reports it. Declines a `start` that would exceed it — before claiming, so GitHub is never asked — and prints why. On `retire`, checks for an executing job and declines if there is one or it cannot tell. Before each poll, lists its runner containers and reports them. Re-measures the container engine at most every 30 s and reports it. Ctrl-C still removes **every** active runner container and reports each before exiting. Still refuses to run twice on one Mac. |
| `status` | Also prints the local maximum and the number of runner containers currently present. |

Lowering the limit below the number of runners already running stops nothing by itself: the Mac reports the new limit, starts nothing new, and the server retires idle runners first (FR-015).

## Docker commands the worker is allowed to run

002's list — `docker context inspect`, `docker info`, `docker image inspect`, `docker pull --platform linux/arm64`, `docker run`, `docker ps`, `docker rm -f` — plus exactly four:

| Command | Why |
| --- | --- |
| `docker network create --label running-man.runner=<id> rm-<id>` | One private network per runner, so concurrent job containers cannot reach each other (FR-036) |
| `docker network rm rm-<id>` | Removed with the runner, and for leftovers at start-up |
| `docker network ls --filter label=running-man.runner` | Find leftover networks |
| `docker top <runner-name>` | See whether a job is executing before honouring `retire` (FR-022) |

Unchanged rules: never a `--platform` other than `linux/arm64`; never a host path, volume or socket mount; never `--privileged`; the runner is run by the image id that was verified; the JIT config travels only in the child environment. The runner container is started with `--network rm-<id>`; the verification probe keeps `--network none`.

## Output rules

Unchanged. With several runners, every log line about a runner starts with its name.
