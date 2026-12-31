# Contract: Worker Program (changes to 008's)

Base: `specs/008-runner-host-pool/contracts/worker-cli.md`. Commands, exit codes, files and the run lock are unchanged unless listed. Steps, results and reasons are those of [host-lifecycle.md](./host-lifecycle.md); this file says how the command line carries them.

## Builds (increment A)

| Target | Asset |
| --- | --- |
| `bun-darwin-arm64` | `running-man-worker` |
| `bun-linux-x64` | `running-man-worker-linux-x64` |
| `bun-linux-x64-baseline` | `running-man-worker-linux-x64-baseline` (chosen by setup where the processor has no AVX2) |
| `bun-linux-arm64` | `running-man-worker-linux-arm64` |

## New and changed commands

```text
running-man-worker setup [--system] [--account <name>] [--max <1-8>] [--cpus <n>] [--memory <size>]
                         [--local-settings-only] [--ca-cert <file>] [--allow-insecure-loopback]
                         [--token-store keychain|file] [--json]
running-man-worker remove [--now] [--yes] [--keep-images] [--json]
running-man-worker update [--to <x.y.z>] [--sha256 <hex>] [--from <directory>] [--wait] [--drain] [--json]
running-man-worker update rollback
running-man-worker update status
running-man-worker update guard            # run by the service before each start; not for people
running-man-worker update selftest --expect <x.y.z>   # run by a worker on a staged one; not for people
running-man-worker pair [--code-stdin] [...]           # asks for the code, or reads it from standard input; a code as an argument is refused
running-man-worker remote-settings [on|off]            # increment C
running-man-worker service install|uninstall|start|stop|status|logs   # now managed on Linux too
```

| Command | Increment | Does | Exit |
| --- | --- | --- | --- |
| `setup` | A | Steps `S6` to `S14` (and `S1`, `S2`, `S4` on itself when not started by the script). Reads the pairing token from standard input when it is not a terminal, else asks without echo. On Linux, starts itself again through `sudo` at `S7` | 0, 2 refused, 1 failed |
| `remove` | A | Steps `X1` to `X9`. `--now` does not wait for running jobs and asks for a typed confirmation naming them; `--yes` answers the ordinary "remove these?" and never the `--now` one | 0, 2, 1 |
| `update` | A | Steps `U1` to `U7` for the server's version and the server's checksum for this machine's asset (both asked with `GET /worker/v1/hello`), or for `--version`, with `--sha256` as the expected checksum; without one the download is checked against the release's `SHA256SUMS` only, and the command says so. `--from` takes the worker and `SHA256SUMS` from a directory instead of the release. With `--to`, `hello` is asked as well where the host is paired, for the version floor the server's release states; a server that cannot be asked states none, and the worker's own floor still holds (`below_floor`). Without `--wait`, refuses `busy` while the host holds a runner; with it, waits. Prints that `U8` or `U9` follows after the restart and how to see which (`update status`) | 0, 2, 1 |
| `update --drain` | B (issue #119) | Refused at `U1` before anything is measured or sent when `--from` is given too (`drain_with_from`: the service fetches from the release itself, so carried files would be verified and thrown away), and before anything is fetched when the server's `hello` lists `supports` without `update_drain`, lists nothing and states a version before 0.12.0, or there is no `hello` (`drain_unsupported`). Otherwise `U1` to `U4` as above; then, in place of `U5` to `U7`, `POST /worker/v1/updates` with the version and the SHA-256 of what was staged, and the command's own staging (`versions/<target>.cli.staging`) is removed (the service stages its own, `versions/<target>.staging`, when the server instructs it; neither removes the other's). `U5` is reported `not_applicable` with the update's identifier, or `refused` with `drain_unsupported` (the server said it can drain and the route then answered 404 or 405) or `drain_refused` (the server's own sentence). The command changes nothing on the machine. With `--wait` it asks `GET /worker/v1/updates/:id` every 5 seconds until the update has ended and prints what it waits for; exit 1 when it ended as anything but done, when the server reports `not_returned` (the sentence says to look at `update status` and the service), and after 24 polls in a row went unanswered (two minutes; the last error is shown). When it gives up it asks the server to change nothing: the update stays as it is and can be cancelled in the dashboard. Without `--drain` the command is unchanged | 0, 2, 1 |
| `update rollback` | A | `U9` by hand: back to `known-good`. Refused, with what to do instead (update forward), when `known-good` is below the version floor of the release that runs the command. Where the record says a switch began that the links do not show, it says that nothing is put back (`never_switched`) and asks for no restart | 0, 2 when there is nothing to go back to or it is below the floor |
| `update status` | A | The running version, `known-good`, the last update's record and outcome | 0 |
| `update guard` | A | §"The guard" of the lifecycle contract. Always exits 0 | 0 |
| `update selftest` | A | Prints the version; reads the pairing and the credential; `GET /worker/v1/hello`. Prints one reason code on failure | 0, 2 |
| `pair` | A | Pairs once. The token is typed at a prompt that does not echo it (or read from standard input when that is not a terminal). A machine that is already paired is told so before a code is asked for | 0, 2 refused, 1 failed |
| `pair --code-stdin` | A | As `pair`, the token read from standard input; none there is refused ("No pairing code arrived on standard input. …") | as `pair` |
| `pair <word>`, `setup <word>`, any command with a pairing code among its arguments | A | **Refused** with `code_as_argument` (below) | 2 |
| `remote-settings` | C | Shows or sets whether this host accepts the dashboard's `configure` | 0, 2 |
| `service …` on Linux | A | A `systemd` system unit (below). `install` and `uninstall` need the administrator and refuse otherwise with the command to run | as on macOS |

`status` gains: how the worker is installed (managed or by hand, and where); the account it runs as; whether it can update itself and why not; the last update's outcome; whether the dashboard may change the limits (C).

## Never on a command line, in the environment, or in output

- The pairing token: standard input or a no-echo prompt only. `setup` and `pair --code-stdin` read at most 4 KiB, trim, validate with `decodePairingToken`, and keep it in one variable that is dropped after the request.
- The host credential: as in 0.6.0 — from the pairing answer to the Keychain (through `/usr/bin/security`, the secret on its standard input) or the `0600` file. `setup` on Linux performs the pairing in a child running as the service account, so that the file is created by its owner and is never root's.
- `--json` records and every printed line pass through `scrubText`.

**A pairing code given as an argument is refused** (owner decision, 2026-12-27). `pair` and `setup` take no word after their name, and no command takes a word that contains a pairing code (`rmpair1.…`), as a word of its own or as an option's value. The check comes first: before the options are parsed (so that no message about a malformed command line can repeat the code), before the state directory is chosen, before the wrong-user answer of a managed host, before any command is run on the machine and before any request. Exit code 2; nothing on standard output, `--json` included; on standard error the sentence of `code_as_argument` and nothing else:

```text
A pairing code is never accepted on a command line. Nothing was sent to the server and nothing was paired.
An argument can be read by other users of this machine while the command runs, and is kept in the shell's history. Treat the code as exposed: ask the dashboard for a new command, which makes the old code stop working.
Then give the new code one of these ways:
  running-man-worker pair               asks for the code and does not show it
  running-man-worker pair --code-stdin  reads the code from standard input
  running-man-worker setup              installs the worker as a service and pairs it; it takes the code the same two ways
```

The argument is never decoded, never sent and never repeated; a code waiting on standard input is not read. The server was not asked, so the code itself is not spent — the message still says to replace it, because it was exposed. **Compatibility:** this is the line the dialog of a server older than 0.8.0 shows (`running-man-worker pair '<token>'`); against such a server the operator runs `running-man-worker pair` and pastes only the code. The cases are `protocol/host-lifecycle/vectors/code-as-argument.json`; tests in `worker/pair.test.ts` and `tests/integration/host-lifecycle.test.ts`.

A test starts every new command against a recording command runner and asserts that no argument vector, no environment passed to a child and no output line contains the token or the credential.

## Files

### Linux, managed

| Path | Owner, mode | What |
| --- | --- | --- |
| `/opt/running-man/` | `running-man`, `0755` | the program root |
| `/opt/running-man/versions/<v>/running-man-worker` | `running-man`, `0755` | one per kept version (at most two after a confirmed update) |
| `/opt/running-man/current`, `known-good` | links | what runs; what last had an accepted contact |
| `/opt/running-man/install.json` | `running-man`, `0644` | layout version; the account and whether setup created it; the unit's path; when and by which version. Never a release base: that is only ever the environment of a command (`RUNNING_MAN_RELEASE_BASE`), and is said when used |
| `/var/lib/running-man/` | `running-man`, `0700` | the account's home |
| `/var/lib/running-man/.config/running-man/` | `running-man`, `0700` | `worker.json` (`0600`, the credential), `limits.json`, `resources.json`, the journal, `run.lock`, `update.json`, `pulled-images.json`, `remote-settings.json` |
| `/etc/systemd/system/running-man-worker.service` | `root`, `0644` | the unit (research R6 has its text). As built after 0.12.0: it bounds its starts (20 within 10 minutes, then `start-limit-hit`) and names its `PATH`. `status` and `service status` add two lines when `systemctl show` says the service gave up, keeps failing or ended with an error: what happened, and where the reason is and what to run. `service start` clears a failed state before it starts |
| `/usr/local/bin/running-man-worker` | link | to `/opt/running-man/current/running-man-worker` |

### macOS, managed

| Path | What |
| --- | --- |
| `~/Library/Application Support/running-man/` | the program root: `versions/`, `current`, `known-good`, `install.json`, `start` (the launcher) |
| `~/.config/running-man/` | as in 0.6.0, plus `update.json`, `pulled-images.json`, `remote-settings.json` |
| `~/Library/LaunchAgents/io.get2know.running-man.worker.plist` | as in 0.4.0; `ProgramArguments` is `/bin/sh`, the launcher |
| `~/Library/Logs/running-man/` | as in 0.4.0 |
| login Keychain | the credential, as in 0.4.0 |

The launcher, written by `service install`:

```sh
#!/bin/sh
root="$HOME/Library/Application Support/running-man"
"$root/known-good/running-man-worker" update guard
exec "$root/current/running-man-worker" run
```

### `update.json`

```jsonc
{ "id": "upd_… | local_…", "from": "0.8.0", "to": "0.9.0",
  "state": "staged | switched | confirmed | rolled_back",
  "switchedAt": 1798400000000, "starts": 1,
  "cause": "did_not_start | no_contact | credential_unreadable | refused_by_server | by_hand | never_switched",   // never_switched: the new program was never started; nothing was put back
  "reported": false }
```

Written atomically (a temporary file, then a rename). Removed once a confirmed or rolled-back outcome has been reported to the server, or after seven days.

## The platform layer (changes)

| Interface | macOS | Linux |
| --- | --- | --- |
| Service manager | `launchd`, as today, started through the launcher | **managed**: `systemd`, where `/run/systemd/system` exists; otherwise `{ managed: false }` with the by-hand pointer |
| Privileges (new) | none needed | `id -u`; one `sudo <worker> setup --system`; `runuser -u <account> -- env -i HOME=… PATH=…` to act as the service account, with a clean environment |
| Accounts (new) | not applicable | `getent passwd`, `getent group docker`, `useradd --system --home-dir … --create-home --shell /usr/sbin/nologin`, `usermod -aG docker`, `userdel --remove` |
| Program root (new) | `~/Library/Application Support/running-man` | `/opt/running-man` |
| Making a program runnable (new) | `codesign --verify`; `codesign --force --sign -` where that fails | `chmod` only |
| Processor level (new) | not applicable | the `flags` of `/proc/cpuinfo` |

Every one of these goes through the injected command runner, so a test supplies what a machine would say. The fixed list of **engine** commands (`worker/docker.ts`) gains only `docker image rm <id>` for removal.

## Measured defaults (`S12`)

`shared/proposal.ts` — `propose({ cpus, memoryBytes }) → { maxRunners, cpus, memoryBytes, warning? }`, the formula of research R8, with its figures in `protocol/host-lifecycle/constants.json`. `setup` writes `limits.json` and `resources.json` (hardening and the process limit keep their defaults) only when neither file exists. `--max`, `--cpus`, `--memory` replace the proposal and are checked with `fitsMeasurement` of the same file: runners × processors each ≤ processors measured, runners × memory each ≤ memory measured less the reserve.

## Acting on the server's instructions

- `update` (`prepare`, `apply`, `cancel`) — **increment B** (moved by the second round); see [worker-api.md](./worker-api.md). `prepare` runs `U1`–`U4` in the background while the loop goes on serving; `apply` runs `U5` as a check (it refuses `busy` if a runner is present), then `U6`, `U7`.
- `configure` — increment C. Refused with `remote_settings_off` unless `remote-settings` is on.

## What the worker reports about itself

In every poll, from 0.8.0: `install` (see [worker-api.md](./worker-api.md)). From increment C: `resources` and `remoteSettings`.
