# Data Model: Turn the Worker into a Menu Bar App

**Date**: 2026-12-26 · **Spec**: [spec.md](./spec.md) · **Research**: [research.md](./research.md)

Three places hold data: the machine (files, the Keychain, launchd), the channel between interface and engine (nothing persistent), and the server (one new column). Everything the 0.4.0 worker stores keeps its place and its format; that is what makes the upgrade and the way back possible (FR-053, FR-058).

Entity fields are cited from tasks as `Entity.field`.

## 1. On the machine

### 1.1 Files the old worker knows — unchanged

All under `~/.config/running-man/` (directory 0700, files 0600, written through a temporary file and a rename). The new engine reads and writes them exactly as 0.4.0 does. "Old reads?" says what the old worker does with the file after a rollback.

| File | Shape (0.4.0) | Written by | Old reads? | Change in 007 |
| --- | --- | --- | --- | --- |
| `worker.json` | `{ url, hostId, caCertPath?, tokenStore?: "keychain" \| "file", token? }` (`token` only for the file store, or a leftover of 0.2/0.3 that is moved to the Keychain) | `pair`; credential migration | yes | none |
| `limits.json` | `{ maxRunners: 1..8 }` | `limit <n>` | yes | none. Read tolerantly: unknown keys are preserved on rewrite (005 adds one, research R20) |
| `journal.json` | `[{ runnerId, event }]`, at most 200, `event` as in 004 worker API | `run` | yes | none |
| `last-contact.json` | `{ at, ok, message? }` | `run` | yes | none |
| `last-reconciliation.json` | `{ at, cause }` | `run` | yes | none |
| `isolation.json` | `{ result, observed, at }` | `check`, `run` | yes (`result`, `observed`, `at`; other keys ignored) | **one added key**, `engine` (see `Isolation.engine`) |
| `service.json` | `{ reason, at }` | `run` under the service | yes | none |
| `run.lock` | a SQLite database file; the lock is an open `BEGIN EXCLUSIVE` transaction | `run` | yes | none (research R9) |

Elsewhere, unchanged: the Keychain item (service `io.get2know.running-man.worker`, account = `hostId`); `~/Library/LaunchAgents/io.get2know.running-man.worker.plist`; `~/Library/Logs/running-man/worker.log`, `worker.log.1`, `crash.log`.

#### Isolation

| Field | Type | Notes |
| --- | --- | --- |
| `Isolation.result` | `"isolated" \| "not_isolated" \| "unknown"` | unchanged |
| `Isolation.observed` | string ≤ 300 | unchanged |
| `Isolation.at` | ms since epoch | unchanged |
| `Isolation.engine` | `{ contextName, endpoint, serverVersion } \| absent` | **new** (inventory Δ3). What `docker context inspect` and `docker info` reported when the measurement was made. When it differs from the engine now measured, or is absent while the engine can be measured **and** the file was written by the new engine, the measurement is reported as `unknown` with observed "measured with a different container engine" and is made again with the next checks. A file written by 0.4.0 (no `engine`) is accepted as it is until the next measurement — an upgrade must not turn a valid measurement into a warning |

### 1.2 New files — the old worker never opens them

| File | Shape | Written by | Removed by |
| --- | --- | --- | --- |
| `pause.json` | `Pause` | `pause` / `resume` (command line or socket) | `resume` deletes it |
| `outcomes.json` | `Outcome[]`, newest last, at most 50 | `run` | never (trimmed); `unpair` leaves it |
| `previous-worker.json` | `PreviousWorker` | `migrate` | `rollback`; `service uninstall` |
| `engine.sock` | Unix-domain socket | `run` | `run` on exit; a stale one is replaced at start **after** the lock is held |
| `summary.json` | `PoolSummary` + `receivedAt` | `run` | `unpair` |

`~/Library/LaunchAgents/io.get2know.running-man.app.plist` — the interface's login agent (research R10).

#### Pause

| Field | Type | Notes |
| --- | --- | --- |
| `Pause.paused` | `true` | The file's presence with `paused: true` is the pause. Anything unreadable is treated as **paused** with a warning: when in doubt, start nothing |
| `Pause.at` | ms since epoch | When the owner paused |
| `Pause.by` | `"menu" \| "window" \| "cli"` | For the event the server records; not a person's identity |

Whether the server has confirmed is **not** stored: it is known only from the latest poll answer and lives in memory (`Snapshot.pause.acknowledged`).

#### Outcome

One per runner that ended on this machine (FR-035). Written when the engine reports `container_exited` / `start_failed` and completed when cleanup is known. It is not the journal: the journal is what is still owed to the server; this is the owner's history.

| Field | Type | Notes |
| --- | --- | --- |
| `Outcome.runnerId` | `rnr_…` | |
| `Outcome.runnerName` | `rm-…` | |
| `Outcome.kind` | `"linux-container"` | A second kind is 005's |
| `Outcome.startedAt` | ms \| null | When the container was seen; null if it never started |
| `Outcome.endedAt` | ms | |
| `Outcome.how` | `"exited" \| "stopped" \| "retired" \| "removed_at_reconciliation" \| "start_failed" \| "shutdown"` | |
| `Outcome.exitCode` | integer \| null | For `exited`; null when unknown (adopted and gone) |
| `Outcome.reason` | string ≤ 200 \| null | For `start_failed`; scrubbed before it is written |
| `Outcome.cleanup` | `"complete" \| "incomplete" \| "pending"` | |
| `Outcome.job` | `JobRef \| null` | From the last `PoolSummary` that mentioned this runner |

No field can hold a credential or a launch configuration; `reason` passes the scrubber and the launch-configuration redaction first (inventory B-090, B-181).

#### PreviousWorker

| Field | Type | Notes |
| --- | --- | --- |
| `PreviousWorker.program` | absolute path | `ProgramArguments[0]` of the agent that was replaced |
| `PreviousWorker.version` | string ≤ 40 | First line the old program printed for `--version`; "unknown" if it could not be run |
| `PreviousWorker.plist` | string | The replaced agent file, byte for byte (it contains no secret: inventory B-190) |
| `PreviousWorker.at` | ms | When the take-over happened |
| `PreviousWorker.by` | string | Version of the engine that took over |

### 1.3 The engine's login agent

Identical to 0.4.0's (inventory B-190) except `ProgramArguments[0]` (Δ5). A golden-file test holds the exact bytes for a given program path, docker directory and home.

### 1.4 The interface's login agent

| Key | Value |
| --- | --- |
| `Label` | `io.get2know.running-man.app` |
| `ProgramArguments` | `[ "<app>/Contents/MacOS/Running Man", "--background" ]` |
| `RunAtLoad` | true |
| `KeepAlive` | absent (a crashing interface is not restarted in a loop) |
| `LimitLoadToSessionType` | `Aqua` |
| `ProcessType` | `Interactive` |

`--background` starts with the window hidden.

## 2. Between interface and engine

Nothing here is stored. Shapes are normative in [contracts/engine-ipc.md](./contracts/engine-ipc.md).

### Snapshot

The whole of what the interface shows and `status --json` prints. Built by the engine from its own state; published when it changes.

| Field | Type | Notes |
| --- | --- | --- |
| `Snapshot.schema` | integer | 1 |
| `Snapshot.engine` | `{ version, sessionId, pid, startedAt, underService }` | |
| `Snapshot.indicator` | `Indicator` | |
| `Snapshot.pairing` | `{ paired, url, hostId, tokenStore, credentialProblem }` | Never the credential. `url` has no user-info by construction (inventory B-022) |
| `Snapshot.contact` | `{ state: "ok" \| "failing" \| "never", lastOkAt, lastAttemptAt, message }` | `message` scrubbed, ≤ 200 |
| `Snapshot.reconciliation` | `{ at, cause } \| null` | |
| `Snapshot.pendingOutcomes` | integer | Length of the journal |
| `Snapshot.limit` | `{ maxRunners, warning }` | |
| `Snapshot.pause` | `{ paused, at, acknowledged: true \| false \| "unsupported" }` | |
| `Snapshot.pool` | `PoolSummary \| null`, plus `receivedAt`, `stale` | `stale` when out of contact |
| `Snapshot.containerEngine` | `{ available, since, contextName, serverVersion }` | |
| `Snapshot.isolation` | `{ result, observed, at, validForEngine } \| null` | |
| `Snapshot.checks` | `{ at, ready, results: CheckResult[] } \| null` | Latest run in this process; `CheckResult` as in 002 (`check`, `status`, `observed`, `code`) |
| `Snapshot.runners` | `RunnerEntry[]` ≤ 32 | |
| `Snapshot.outcomes` | `Outcome[]` ≤ 50 | |
| `Snapshot.service` | `{ engine: ServiceState, interface: ServiceState, logPath, stopReason }` | `ServiceState` = `"not_installed" \| "not_loaded" \| "loaded" \| "running"` |
| `Snapshot.serverVersion` | string \| null | From the poll answer's header when present |

The type has no field for the host token, a launch configuration or a pairing code, and a test serialises snapshots made from an engine state that holds all three and scans the output (FR-011, FR-047).

### Indicator

| Field | Type | Notes |
| --- | --- | --- |
| `Indicator.state` | `"not_running" \| "needs_you" \| "out_of_contact" \| "starting" \| "draining" \| "held" \| "busy" \| "idle"` | Priority as in spec FR-013. `not_running` is never produced by the engine: the interface (and `status`) substitute it when no engine answers |
| `Indicator.text` | string ≤ 80 | The first line of the menu; the accessibility title. From a fixed table, never free text from the server |
| `Indicator.since` | ms | When `state` last changed |
| `Indicator.reasons` | `Reason[]` ≤ 8 | For `needs_you`: `{ code, text, action }`; for `draining` / `held`: who asked |
| `Indicator.counts` | `{ runners, busy }` | |
| `Indicator.heldBy` | `{ machine: boolean, dashboard: boolean }` | |

`needs_you` codes: `not_paired`, `credential_refused`, `credential_unreadable`, `engine_missing`, `engine_unavailable` (not answering for ≥ 120 s), `checks_failed`, `pool_hold` (004 `needs_action` hold, with its message), `version_mismatch`, `service_stopped`.

Glyphs (menu bar, monochrome template images, told apart by outline — research R4):

| State | Glyph | Text (pattern) |
| --- | --- | --- |
| not_running | circle with a diagonal stroke | "Worker not running" |
| needs_you | triangle with an exclamation mark | "Needs you: <first reason>" |
| out_of_contact | circle broken in two (dashed) | "Out of contact since <time>" |
| starting | three dots | "Starting…" |
| draining | circle with a down arrow | "Draining: <n> left (<who>)" |
| held | two vertical bars | "Paused on this Mac" / "Drained from the dashboard" / both |
| busy | filled circle with a play triangle cut out | "Busy: <n> job(s)" |
| idle | open circle | "Idle: <n> runner(s) ready" |

The final drawings are the interface's; the rule is that all eight differ in silhouette at 18 pt (SC-013).

### RunnerEntry

| Field | Type | Notes |
| --- | --- | --- |
| `RunnerEntry.id`, `.name` | server shapes | |
| `RunnerEntry.kind` | `"linux-container"` | |
| `RunnerEntry.state` | `"starting" \| "idle" \| "busy" \| "busy_unknown" \| "stopping"` | `busy` / `idle` from `docker top` on this machine; `busy_unknown` when the listing cannot be read |
| `RunnerEntry.since` | ms | |
| `RunnerEntry.adopted` | boolean | Kept across an engine restart |
| `RunnerEntry.job` | `JobRef \| null` | |

### PoolSummary and JobRef (from the server)

| Field | Type | Notes |
| --- | --- | --- |
| `PoolSummary.enabled` | boolean | The dashboard's desired state |
| `PoolSummary.draining` | boolean | Drain asked for and not yet complete |
| `PoolSummary.target` | 1..8 | |
| `PoolSummary.hold` | `{ kind, code, message } \| null` | `message` ≤ 300, already scrubbed by the server |
| `PoolSummary.hostPausedAt` | ms \| null | What the server has recorded about this machine's pause |
| `PoolSummary.runners` | `{ id, state, job: JobRef \| null }[]` ≤ 32 | Only this host's runners that occupy a slot; `state` is the server's `RunnerState` |
| `JobRef.runId`, `JobRef.jobId` | integer \| null | |
| `JobRef.url` | `https://…` ≤ 300 \| null | Opened in the browser only if it is `https://` |

## 3. On the server

One migration, the next free number (5 before 005, 6 after):

```sql
ALTER TABLE hosts ADD COLUMN paused_at INTEGER;   -- null = not paused by its owner
```

| Field | Type | Notes |
| --- | --- | --- |
| `Host.pausedAt` | ms \| null | Set to the server's own time when a poll or reconcile first says `paused: true`; cleared when one says `paused: false` or omits it. A worker that never sends the field leaves it null |

Derived, not stored:

- `PlanInput.hostPaused` (boolean) — treated by `planCapacity` exactly as `drainRequested` is for the purpose of *what to start and what to retire*, without touching `capacity.enabled`, `capacity.target` or the drain's own state.
- A hold reason shown on the dashboard: `host_paused` — "Paused on the Mac by its owner since <time>. Nothing starts until it is resumed there." It is a *reason nothing starts*, not a 004 hold: it sets no `hold_kind`, counts no failure and needs no "Retry now".
- `HostView.pausedAt` in the operator snapshot.
- Host events `host_paused` / `host_resumed` (existing `host_events` table, no schema change), each once per transition.

## 4. Protocol fixture files

Under `protocol/` at the repository root; formats in [contracts/protocol-fixtures.md](./contracts/protocol-fixtures.md).

| Entity | Fields |
| --- | --- |
| `Exchange` | `name`, `description`, `since` (`"002" \| "003" \| "004" \| "007"`), `request { method, path, headers, body }`, `response { status, headers, body }` |
| `VectorFile` | `function`, `source` (TS module and export), `cases: { name, input, expected }[]` |
| `Constants` | flat object of names → numbers / strings / patterns |

## 5. State transitions

### Pause

```text
            pause (menu | window | cli)                     resume
 not paused ───────────────────────────► paused ─────────────────────► not paused
                 │                         │
                 │ server lacks support    │ poll answer has pauseAcknowledged
                 ▼                         ▼
            refused (FR-028)        acknowledged = true
```

- `pause` while not paired, or while the last poll answer showed no support: refused, nothing written.
- `pause` while out of contact with a server that supported it at the last contact: written at once, `acknowledged = false` until the next answer.
- A `start` received while paused: declined `local_pause`, never claimed.

### Effective state (FR-024)

| Paused (machine) | Drained (dashboard) | Takes work | Indicator when nothing is left |
| --- | --- | --- | --- |
| no | no | yes | idle / busy |
| yes | no | no | held — "Paused on this Mac" |
| no | yes | no | held — "Drained from the dashboard" |
| yes | yes | no | held — both named |

Out of contact, the dashboard's column is the last known value and the indicator is `out_of_contact`; the menu still names a local pause.

### Take-over and rollback

```text
 old worker installed ──migrate──► new engine installed (previous-worker.json exists)
          ▲                                   │
          └──────────────rollback─────────────┘
```

Both refuse while a job runs on this machine unless forced; both leave every file of §1.1 untouched.

## 6. Limits

| What | Limit |
| --- | --- |
| A socket message (either direction) | 256 KiB; larger closes the connection |
| Snapshot publication | at most 4 per second |
| Interfaces connected at once | 4; a fifth is refused |
| `outcomes.json` | 50 entries |
| Log lines returned to the interface | 500 |
| Busy measurement | every 5 s while a runner container is present |
