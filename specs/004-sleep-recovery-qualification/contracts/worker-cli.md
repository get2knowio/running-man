# Contract: Worker CLI — changes for recovery

Extends [002's worker CLI](../../002-first-arm64-job/contracts/worker-cli.md) and [003's changes](../../003-mac-capacity-control/contracts/worker-cli.md). Still one self-contained executable for macOS on Apple Silicon. Commands not listed are unchanged.

## New commands

| Command | Behaviour | Exit code |
| --- | --- | --- |
| `service install` | Write the per-user LaunchAgent (`~/Library/LaunchAgents/io.get2know.running-man.worker.plist`) pointing at this executable's absolute path and `run`, and load it. Refuses if the Mac is not paired, or if `docker` cannot be found (its directory is written into the agent's `PATH`). Needs no administrator rights. Running it again replaces the agent. | 0 · 2 refused · 1 error |
| `service uninstall` | Stop the service (as `service stop`), unload and delete the agent, delete `service.json`. Also deletes the log folder. Leaves the pairing and the Keychain item. | 0 |
| `service start` / `service stop` | Start or stop the loaded agent. `stop` sends the same signal as Ctrl-C: active runner containers are removed and reported first. | 0 · 2 not installed |
| `service status` | Print: installed or not and the service's state, the last exit reason and its time if it stopped on purpose, the log path. Last contact with the server is printed by `status`. | 0 |
| `service logs [-n <lines>]` | Print the end of the worker's log (default 100 lines). | 0 |
| `cleanup [--yes]` | List every container and network on this Mac carrying the `running-man.runner` label (id, state, runner id) and remove them after a typed confirmation, or at once with `--yes`. Works unpaired, revoked and offline. Refuses while `run` is active on this Mac. Never touches anything without that label. | 0 · 2 refused · 1 something could not be removed |

## Changed commands

| Command | Change |
| --- | --- |
| `pair` | Stores the host token in the login Keychain (service `io.get2know.running-man.worker`, account = host id). New option `--token-store keychain|file` (default `keychain`). If the Keychain cannot be used, pairing **fails** with an explanation and names `--token-store file`; it never falls back by itself. |
| `run` | (1) No longer removes leftover containers at start. It reconciles with the server first and removes only what the answer names; containers the answer keeps are adopted and watched ([worker-api.md](./worker-api.md)). (2) Retries an unreachable server forever, waiting 1 s, 2 s, 4 s … up to 30 s (±20 %), back to normal on the first success. (3) Notices that the Mac was asleep and that the container engine stopped or returned, and reconciles at once. (4) Keeps outcomes it could not deliver in `journal.json` and delivers them when contact returns. (5) Does not exit when the container engine is unavailable at start; it reports that and waits. (6) Runs preflight checks on request and when the image behind the checked reference changes. (7) Migrates a token found in `worker.json` to the Keychain. Ctrl-C / `SIGTERM` still remove every active runner container and report first. |
| `status` | Also prints: the token store in use, the last reconciliation (when, and the cause as the server names it, such as `wake` or `server_requested`), outcomes waiting in the journal, and whether the service is installed. |
| `unpair` | Also deletes the Keychain item and `journal.json`, and says to run `service uninstall` if the service is installed. |
| `check` | Unchanged. It is the same measurement the preflight sends. |

## Exit behaviour under the service

`run` exits **0** for "not paired" and "the server no longer accepts this Mac's credential" when it was started by the service, after writing the reason to `service.json`, so the service is not restarted in a loop for something only a person can fix. Any other unexpected end is non-zero and the service restarts it (no sooner than 30 s later).

## Files

See [data-model.md](../data-model.md) "Worker-side files". The log is rotated by the worker when a line is written and the file has reached 5 MB (one previous file kept).

## Commands the worker is allowed to run

Docker: 002's seven and 003's four, plus exactly one —

| Command | Why |
| --- | --- |
| `docker wait <container id>` | Learn the exit code of an adopted container (spec FR-020) |

Removal rule, tightened: `docker rm -f` and `docker network rm` are given only ids obtained from the label-filtered listings, never a name ([ownership.md](./ownership.md)). The runner container is additionally labelled `running-man.host=<hostId>`.

Not Docker — three programs of macOS itself:

| Command | Why |
| --- | --- |
| `/usr/bin/security -i` (commands on standard input), `/usr/bin/security find-generic-password … -w`, `/usr/bin/security delete-generic-password …` | Store, read and delete the host token in the login Keychain. The token is never an argument |
| `/bin/launchctl bootstrap | bootout | kickstart | kill | print gui/<uid>/…` | Manage the LaunchAgent |
| `/usr/bin/id -u` | The user id for the `gui/<uid>` domain |

They are run by these full paths, never looked up on the `PATH`: the token must not go to another program of the same name.

The worker runs nothing that changes the Mac's sleep or power behaviour.

## Output rules

Unchanged, and extended to the log file: the JIT config and the host token are never printed, logged or written to any file (the token only in the Keychain, or in `worker.json` under `--token-store file`), and never placed on a command line. Every log line passes the same credential scrubber the server uses for events.
