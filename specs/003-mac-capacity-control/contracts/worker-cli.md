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
| `status` | Also prints the local maximum and the number of runner containers currently present, and the latest isolation measurement with its time (`Runner isolation: …`). |
| `check` | After the native-ARM64 checks pass, measures whether two runners could reach each other (FR-036) and prints one more line: `INFO  Runners kept apart on the network: isolated (…)`, `WARN  … not isolated (…)` or `NOTE  … unknown (…)`, followed for the last two by a `Warning:` / `Note:` sentence. Never `FAIL`; the exit code does not depend on it. Not measured when a check failed. `--json` adds an `isolation` object `{ result, observed }` to the facts when it was measured. |
| `limit <n>` | Unchanged in effect. With `n` above 1 it prints, on standard error, a warning when the latest measurement on this Mac is `not_isolated`, and a note when it is `unknown` or there is none. `limit` without a value does the same for the current limit. The limit is set either way. |
| `cleanup` | Also lists and removes containers and networks labelled `running-man.probe`, left by an isolation probe that was cut short. |

Lowering the limit below the number of runners already running stops nothing by itself: the Mac reports the new limit, starts nothing new, and the server retires idle runners first (FR-015).

## Docker commands the worker is allowed to run

002's list — `docker context inspect`, `docker info`, `docker image inspect`, `docker pull --platform linux/arm64`, `docker run`, `docker ps`, `docker rm -f` — plus four for the runners and the isolation probe's own:

| Command | Why |
| --- | --- |
| `docker network create --label running-man.runner=<id> rm-<id>` | One network per runner. Whether that keeps concurrent job containers apart depends on the engine and is measured by the probe below (FR-036) |
| `docker network rm rm-<id>` | Removed with the runner, and for leftovers at start-up |
| `docker network ls --filter label=running-man.runner` | Find leftover networks |
| `docker top <runner-name>` | See whether a job is executing before honouring `retire` (FR-022) |
| `docker network create --label running-man.probe=<time> rm-probe-<tag>-a` (and `-b`) | The probe's two networks |
| `docker run -d --rm --platform linux/arm64 --label running-man.probe=<time> --network rm-probe-<tag>-a --entrypoint /bin/sh <image id> -c 'sleep 60'` | The probe's idle container; it ends by itself |
| `docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' <container id>` | Its address, accepted only in the shape of an IPv4 address |
| `docker run --rm --platform linux/arm64 --label running-man.probe=<time> --network <a or b> --entrypoint /bin/sh <image id> -c '<fixed script>' probe <address> 9` | One connection attempt of three seconds (`timeout 3 bash -c '</dev/tcp/…'`), from the same network and from the other. Address and port are arguments, never part of the script |
| `docker ps -a --filter label=running-man.probe`, `docker network ls --filter label=running-man.probe` | Find what a probe that was cut short left behind |

The probe runs only the image id that was just verified, with no mount, no `--privileged`, no environment variable and no secret. Its containers and networks carry `running-man.probe` and never `running-man.runner`, so nothing counts, adopts or reports them as a runner; they are removed by id, the container before the networks, also when the probe fails.

Unchanged rules: never a `--platform` other than `linux/arm64`; never a host path, volume or socket mount; never `--privileged`; the runner is run by the image id that was verified; the JIT config travels only in the child environment. The runner container is started with `--network rm-<id>`; the verification probe keeps `--network none`.

## Output rules

Unchanged. With several runners, every log line about a runner starts with its name.
