# Contract: the worker's command line (007)

**Spec**: FR-040 to FR-043, FR-055, FR-056 · **Builds on**: `specs/002-first-arm64-job/contracts/worker-cli.md`, `specs/003-…/contracts/worker-cli.md`, `specs/004-…/contracts/worker-cli.md`

The command is still `running-man-worker`. It is now the **engine**: a native executable, shipped inside `Running Man.app` (`Contents/MacOS/running-man-worker`) and by itself for machines without a screen.

## 1. What does not change

Everything in the three earlier contracts: every command, every option, the output rules, and the exit codes.

```text
running-man-worker pair <pairing-token> [--ca-cert <file>] [--allow-insecure-loopback] [--token-store keychain|file]
running-man-worker check [--image <ref>] [--json]
running-man-worker run
running-man-worker status
running-man-worker limit [<n>]
running-man-worker service install | uninstall | start | stop | status | logs [-n <lines>]
running-man-worker cleanup [--yes]
running-man-worker unpair
running-man-worker --version | --help
```

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | Unexpected error (server unreachable, I/O failure, something left behind by `cleanup`) |
| 2 | Refused or invalid: bad arguments, not paired, already paired, plaintext URL, another worker running, not confirmed |
| 3 | `check`: at least one check failed |

The allowed external commands are those of 002–004, unchanged, plus §4.

## 2. Additions

```text
running-man-worker pause
running-man-worker resume
running-man-worker status --json
running-man-worker pair --token-stdin [...]
running-man-worker migrate [--force] [--yes]
running-man-worker rollback [--force] [--yes]
```

### `pause`

- Writes `pause.json` and, when an engine is running, tells it (through the socket) so that it acts at once and tells the server.
- Refuses with 2 when not paired, and when the server is known not to support pausing ("This server does not know about pausing a Mac. Use Drain in the dashboard."); nothing is written.
- With no engine running: the file is written; the next `run` starts paused. Prints that the worker is not running.
- Output: `Paused. Nothing new starts on this Mac; idle runners are retired; a running job finishes.` and, when the server has not confirmed yet, `Not yet confirmed by the server.`
- Already paused: says since when, exit 0.

### `resume`

- Removes `pause.json`, tells a running engine.
- Output: `Resumed.` and, when the last known pool state is drained, `The pool is still drained from the dashboard; nothing starts until it is resumed there.`
- Not paused: says so, exit 0.

### `status --json`

- Prints the `Snapshot` ([data-model.md](../data-model.md) §2) as one JSON object: from the running engine through the socket, or — with no engine — built from the state files with `indicator.state = "not_running"` and `engine: null`.
- Never contains the credential. Exit 0.
- `status` without `--json` keeps every line of 0.4.0, in the same order, and appends: `Paused: no | yes, since <time> (confirmed by the server | not yet confirmed)`, `State: <indicator text>`, and — when the service is installed — `Menu bar item: starts at login | does not start at login`.

### `pair --token-stdin`

- Reads the pairing token from standard input (one line) instead of the argument. Exactly one of `<pairing-token>` and `--token-stdin` must be given; both or neither is usage, exit 2.
- For the window and for scripts that should not put the code in a process list. The code is single-use and short-lived, which is why the positional form of 002 stays.

### `migrate` (the take-over)

1. Refuses (2) when not paired; when the installed agent already runs this program ("Nothing to take over."); when this program is not in a place that survives a login (research R10).
2. Reads the installed agent; `ProgramArguments[0]` is the previous worker. No agent installed but a worker holds the lock: refuses (2) — "A worker started by hand is running. Stop it (Ctrl-C) and run this again."
3. Lists what will be kept and what will change; asks `yes` unless `--yes`.
4. Refuses (2) while any runner container on this machine has a job process, naming the runner: "rm-… is running a job. Pause from the dashboard (Drain) and try again, or use --force to interrupt it." With `--force` it says which job is interrupted and proceeds. When it cannot tell (the container engine does not answer), it refuses unless `--force`.
5. Stops the previous worker (unloads its agent and waits, as `service stop`); writes `previous-worker.json`; writes the new agent; starts it; installs the interface's login agent when run from inside the app.
6. Prints what it did and how to go back (`running-man-worker rollback`). Exit 0.

Any failure after step 5 began: restores the previous agent from what it saved, starts it, and exits 1 saying so.

### `rollback`

1. Refuses (2) when there is no `previous-worker.json`, or the program it names no longer exists (the path is printed).
2. When `pause.json` exists: "This Mac is paused. The previous worker does not know about pausing and will take work as soon as it starts. Resume first, or confirm." — asks unless `--yes`.
3. Same job check and `--force` as `migrate`.
4. Stops this engine (`service stop` semantics), restores the saved agent file byte for byte, removes the interface's login agent, starts the previous worker, removes `previous-worker.json`.
5. Exit 0. The app is not deleted; opening it again offers the take-over again.

## 3. Every observable difference from 0.4.0

This table is the whole list (FR-042). A difference not in it is a defect.

| # | What | 0.4.0 | 007 | Affects scripts? |
| --- | --- | --- | --- | --- |
| C-1 | `--version` | one line, the version | first line the version, identical; then `commit`, `rustc`, `target` lines | Only a script that compares the whole output; `head -1` is unaffected |
| C-2 | `--help` | 0.4.0's usage text | the same commands, plus the additions of §2 | No |
| C-3 | New commands `pause`, `resume`, `migrate`, `rollback` | "unknown command", exit 2 | work | No |
| C-4 | `status` | 0.4.0's lines | the same lines in the same order, then up to three more (§2) | Only a script that counts lines |
| C-5 | `status --json`, `pair --token-stdin` | usage, exit 2 | work | No |
| C-6 | `run` creates `engine.sock` in the state directory | — | present while running | No |
| C-7 | `run` ends within 5 s of a stop when no runner is active, even if a container-engine command is under way | may wait for it | does not | No (inventory Δ2) |
| C-8 | `check` and `run` re-measure isolation when the container engine changed; `status` / `limit` say "measured with a different container engine" | stored result stands | inventory Δ3 | No |
| C-9 | `run` removes stale probe leftovers at start | only before a measurement | inventory Δ4 | No |
| C-10 | `service install` writes the engine's path inside the app (or wherever the stand-alone engine is) | the downloaded binary's path | inventory Δ5; refuses from a location that will not survive a login | A script that installs from a temporary folder is refused with the reason |
| C-11 | `service install` / `uninstall` run from inside the app also add / remove the interface's login agent | — | — | No |
| C-12 | A second `run` is refused with a message that names the version and process id of the running worker when known | fixed message | exit code 2 unchanged | No |
| C-13 | `run` while paused starts nothing and says so once | — | — | No |
| C-14 | Wording of messages | 0.4.0's | kept word for word where a test of the old worker asserts it; otherwise equivalent | Scripts should rely on exit codes, as the earlier contracts say |
| C-15 | The executable | a Bun-compiled binary of about 60 MB | a native binary of a few MB | No |
| C-16 | On Windows (built, not supported) | — | `run` exits 2: "Running jobs on Windows is not supported in this release." | — |

Not differences: the state directory, every file in it, the Keychain item, the service's label, log locations, the lock — all identical ([data-model.md](../data-model.md) §1.1).

## 4. External commands added

None for running jobs. For measuring whether a job is running, the engine uses the already-allowed `docker top <container id>` more often (every 5 s per present runner; research R17). For take-over and rollback it runs the previous worker's program once with `--version`, by the absolute path read from the agent file, and nothing else of it.

The interface runs only: `running-man-worker` (the one in its own bundle, by absolute path) with the fixed argument lists of [engine-ipc.md](./engine-ipc.md) §4; `/bin/launchctl` for its own login agent; and the system's "open URL" call for the dashboard and job links (only `https://`, or the paired server's own address).

## 5. Tests

| Where | What |
| --- | --- |
| `rm-cli` unit | every row of 002–004's contracts: arguments, output, exit code (inventory sections A, B, L, M) |
| `rm-cli` unit | §2: each addition, each refusal |
| `rm-cli` unit | `migrate` and `rollback` against a recording command runner: order of calls, refusals, restoration after a failure |
| cross-language (Bun + built engine) | for every command that needs no server and no Mac (`--version`, `--help`, bad arguments, `status` unpaired, `limit`, `limit <n>`, `unpair` unpaired, `cleanup` declined): the old worker (`bun worker/main.ts`) and the new engine give the same exit code and, apart from the rows above, the same output |
| live | L-10 (every command over SSH with no interface), L-01 and L-11 (take-over, rollback) |
