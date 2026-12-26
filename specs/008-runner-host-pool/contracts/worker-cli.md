# Contract: Worker Program (changes to 004's)

Base: `specs/004-sleep-recovery-qualification/contracts/worker-cli.md`. Commands, exit codes, files and the run lock are unchanged unless listed.

## Builds

| Target | Use | Increment |
| --- | --- | --- |
| `bun-darwin-arm64` | the Mac worker, as today | — |
| `bun-linux-x64`, `bun-linux-arm64` | a paired Linux machine | A |
| none — `bun worker/main.ts` inside the server's image | the built-in worker | B |

One worker per machine, enforced by the existing run lock (`run.lock`, an exclusive SQLite lock). "Several workers" means several machines.

## The platform layer

Everything that differs by operating system sits behind five interfaces — the same five feature 007 names — chosen at start from the **measured** operating system (`process.platform`, confirmed by `uname -s`), never from a flag or a name.

| Interface | macOS (today) | Linux (new) |
| --- | --- | --- |
| Host facts | `sysctl`, `ioreg`, `sw_vers`, `uname` | `/proc/cpuinfo`, `/proc/meminfo`, `/etc/os-release`, `uname -m`, `uname -s` |
| Machine identity | hardware UUID (`ioreg`), hashed | `/etc/machine-id`, hashed; built-in mode: an identity generated once in the state directory |
| Credential store | login Keychain; private file as the fallback | private file, mode `0600`, in a directory of mode `0700` |
| Service manager | `launchd` (`service install` …) | none managed: `service` prints where the documented `systemd` unit is; exit code 0 |
| Wake detection | wall clock against monotonic clock | the same |

On any other operating system the worker refuses to start with a sentence and a non-zero exit code.

## Offerings the worker reports

Measured at start and whenever the engine's identity changes:

- `linux/<arch>/docker-container` when: the engine answers; it reports `OSType = linux`; and its architecture equals the machine's own. `<arch>` is the machine's measured architecture (`arm64` or `x64`).
- Nothing else in this feature. A Mac that is not Apple Silicon reports no offering and says why, as today.

## Engine commands — the fixed list (changes)

`worker/docker.ts` remains the only place an engine command is built.

- `--platform` is `linux/arm64` or `linux/amd64` **from the offering being launched or checked**; the constant `PLATFORM` is removed.
- `run` for a runner gains, only when the launch carries limits: `--cpus <n>`, `--memory <n>m`, `--memory-swap <n>m` (equal to memory: no swap), `--pids-limit <n>`.
- `image rm <id>` — new, used only by `clean_up`, only for images the worker pulled (recorded in its journal).
- Still never: `-v`, `--mount`, `--privileged`, `--cap-add`, `--device`, `--pid`, `--network host`, `--security-opt`, `-e NAME=value` (only `-e NAME`, the value in the child's environment).

A test enumerates every argument list the module can produce and fails on any of the forbidden flags.

## Local maximum

Unchanged for a paired worker: `limit <n>` writes `limits.json`; 1–8; set at a terminal on that machine. In built-in mode `limit` is refused with "set in the dashboard".

## Built-in mode (increment B)

Started as `running-man-worker run --built-in`, configured only by environment ([local-host.md](./local-host.md) §2). Differences from a paired worker:

1. With no stored credential it **offers** itself (`POST /worker/v1/local/offer`) every 15 seconds, sending what it measured, and stores the credential from a `paired` answer in its state directory. `pair` is refused in this mode.
2. Before offering it inspects itself: none of `APP_SECRET`, `FORWARD_AUTH_SECRET`, `GITHUB_APP_*` is in its environment; `/app/data` is not a mount point. It reports the result; it does not stop itself, so that the dashboard can say why.
3. It inspects its engine: reachable by a socket file; whether any container exists that does not carry Running Man's marks; whether the engine is nested and rootless as `docker info` reports; whether the engine listens on a network address.
4. It runs the boundary probes when told and at the times in [local-host.md](./local-host.md) §5.
5. On `clean_up` it removes what it made, deletes its credential, answers `cleaned`, and returns to step 1.
6. On a stop request it withdraws idle runners and reports, as today.

## State files

Unchanged names and formats. New: `pulled-images.json` (image ids this worker pulled, for `clean_up`); `boundary.json` (the last findings). On Linux the directory is `$XDG_CONFIG_HOME/running-man` or `~/.config/running-man`; in built-in mode `RUNNING_MAN_STATE_DIR`.
