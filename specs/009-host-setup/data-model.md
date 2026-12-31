# Data Model: Add and Update a Runner Host with One Command

**Spec**: [spec.md](./spec.md) · **Research**: [research.md](./research.md)

Base: the schema of 0.6.0 (`src/db/schema.ts`, `PRAGMA user_version` 7). Migrations are append-only: migration N takes a database from N-1 to N.

| Increment | Release | Migration |
| --- | --- | --- |
| A | 0.8.0 | **none** — nothing new is stored on the server |
| B | 0.9.0 | 8 |
| C | 0.10.0 | 9 |

If `main` has gained a migration before an increment starts, that increment takes the next number (research R12); its first task checks.

## Increment A — nothing stored on the server

- The pairing code, the host and its credential are stored exactly as in 0.6.0.
- `kind` in `POST /api/pairing` only chooses the command's text and is not stored.
- `install` in the poll is parsed and dropped.
- `leave` acts through the existing capacity, registration and revocation paths; a drain it causes is recorded in `capacity_events` with `requested_by = 'host'`.

### On the host (new files; [contracts/worker-cli.md](./contracts/worker-cli.md) has paths and modes)

| File | Holds | Secret |
| --- | --- | --- |
| `install.json` (program root) | layout version (`1`); `account` and `createdAccount`; `addedToGroup`; `unit` path; `installedAt`; `installedBy` (version) | no |
| `update.json` (state directory) | the one update in flight or last ended: `id`, `from`, `to`, `state`, `switchedAt`, `starts`, `cause`, `reported` | no |
| `pulled-images.json` (state directory) | image ids the worker pulled, for removal | no |
| `versions/<v>/`, `current`, `known-good` (program root) | the programs and the two pointers | no |

`worker.json`, `limits.json`, `resources.json`, the journal and `run.lock` are unchanged in content. On Linux they live in the service account's home.

### State machine — an update, as the host sees it (`update.json.state`)

```text
(none) ──prepare──▶ staged ──apply──▶ switched ──first accepted poll──▶ confirmed ──reported──▶ (none)
                      │                  │
                   cancel             guard: 3rd start or 5 min; or the new worker: 3 min without contact; or by hand
                      ▼                  ▼
                   (none)           rolled_back ──reported──▶ (none)
```

## Migration 11 (increment B, as built) — `PRAGMA user_version` 10 → 11

*(Pencilled as 10; feature 012 took 10 with 0.9.0, so this is 11.)*

1. `hosts`: add `install TEXT` (the last install report as JSON; null: none received), `install_at INTEGER`.
2. Create `host_updates`.
3. Create `update_runs`.

Additive only. No row is changed; no host is held, started or stopped by the migration (FR-078).

### `hosts` (extended)

| Column | Type | Notes |
| --- | --- | --- |
| `install` | TEXT, null | `{"layout","service","asset","selfUpdate","remoteUpdate","reason"}` as last reported. Null: the worker never sent one (older than 0.8.0) |
| `install_at` | INTEGER, null | when it was last reported |

### `host_updates` (new)

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | `upd_…` |
| `host_id` | TEXT NOT NULL → `hosts(id)` | |
| `run_id` | TEXT, null → `update_runs(id)` | set when part of "update all" |
| `position` | INTEGER, null | order within the run |
| `from_version` | TEXT NOT NULL | the worker's version when requested |
| `target_version` | TEXT NOT NULL | always the server's version at that moment |
| `sha256` | TEXT NOT NULL | of `asset` at that version, from the server's own `release/SHA256SUMS` when it was asked |
| `asset` | TEXT NOT NULL | the release asset the host's install report named |
| `downgrade` | INTEGER NOT NULL DEFAULT 0 | an operator confirmed taking the host back to an older version |
| `hold` | INTEGER NOT NULL DEFAULT 0 | "drain, then update": nothing new starts on the host while it waits |
| `phase` | TEXT, null | what the worker last said it was doing: `fetching`, `verifying`, `installing`, `restarting` |
| `sent_at` | INTEGER, null | when the instruction was last sent |
| `cancel_requested_at` | INTEGER, null | set while the worker is still owed a `cancel` for this ended update; cleared when it answers, a new update is asked for, or after ten minutes |
| `session` | TEXT, null | the worker process (`sessionId`) that was last told to prepare: another one has nothing staged and is told again |
| `prepare_again` | INTEGER NOT NULL DEFAULT 0 | how many times `prepare` was sent again after `apply_refused: not_prepared`; at most 1 |
| `state` | TEXT NOT NULL | `queued`, `requested`, `preparing`, `waiting`, `applying`, `not_returned`, `done`, `failed`, `rolled_back`, `cancelled`, `skipped` |
| `code` | TEXT, null | reason of a `failed`, `rolled_back`, `skipped` |
| `detail` | TEXT, null | at most 300 characters, scrubbed |
| `requested_by` | TEXT NOT NULL | the operator |
| `requested_at` | INTEGER NOT NULL | |
| `state_at` | INTEGER NOT NULL | when the state last changed |
| `finished_at` | INTEGER, null | |
| `dismissed_at` | INTEGER, null | the outcome no longer shown on the card |
| `origin` | TEXT NOT NULL DEFAULT `dashboard` | `dashboard`, or `host` for the host's own `update --drain` (issue #119) |
| `drain_at` | INTEGER, null | when the host began to be drained for this update: the drain is this row, never a `capacity` row |
| `restored_at` | INTEGER, null | when the host was seen with a runner again, or to want none, or an operator said to go on |
| `released_by` | TEXT, null | the operator who said to go on |

Index: `(host_id, requested_at)`. A partial unique index on `host_id` where `state IN ('requested','preparing','waiting','applying','not_returned')`: **one update in flight per host**. A unique index over the rows where `drain_at IS NOT NULL AND restored_at IS NULL`: **one host drained for an update at a time**.

#### Draining for the update, and restoring (issue #119)

| What the operator sees | Stored as | Entered when | Capacity |
| --- | --- | --- | --- |
| asked | `requested` | an operator confirms, or the host's `update --drain` is accepted | untouched |
| fetching, verifying (staging) | `preparing` | `prepare` was delivered | untouched: nothing is given up before the version is verified and tried |
| waits its turn | `waiting`, `hold`, `drain_at` null | `prepared`, and another host has the turn | untouched; the host serves |
| draining for an update | `waiting`, `hold`, `drain_at` set | `prepared`, and the turn is free | the plan leaves room for none of the host's runners, of any kind: idle ones are withdrawn by the retire path, a runner with a job is told nothing |
| restarting (switching, confirming) | `applying` | a poll reports no runner and the server knows of none | held |
| did not come back | `not_returned` | 15 minutes after `apply` | held until it is heard of or an operator stops waiting |
| resuming (restoring) | ended, `restored_at` null | it ended after a drain | released at once: `capacity` was never written, so what is served is what the operator has now. The turn is kept until the host has a runner that is idle or busy, or wants none, or is gone, or an operator says to go on |
| done / failed / put back / cancelled | `done` / `failed` / `rolled_back` / `cancelled` | | as the operator has it |

`waiting` also ends as `cancelled` (`contact_lost`) when the host has been out of contact for 15 minutes. There is no limit on waiting for jobs.

### `update_runs` (new)

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | `run_…` |
| `mode` | TEXT NOT NULL | `one_at_a_time` (the only one built; `all_at_once` is not) |
| `target_version` | TEXT NOT NULL | |
| `state` | TEXT NOT NULL | `running`, `done`, `stopped`, `cancelled` |
| `stopped_host_id` | TEXT, null | the host whose failure stopped it |
| `requested_by`, `requested_at`, `finished_at` | | |

A partial unique index on `state` where `state = 'running'`: **one run at a time**.

### State machine — an update, as the server sees it (`host_updates.state`)

```text
queued ─(its turn)─▶ requested ─(prepare delivered)─▶ preparing ─(prepared)─▶ waiting ─(host reports no runner; apply delivered)─▶ applying ─(confirmed)─▶ done
   │                     │                               │                       │                                                  ├─(rolled_back)─▶ rolled_back
   └▶ skipped            └─(cancel)─▶ cancelled          ├─(prepare_failed)─▶ failed   ├─(cancel)─▶ cancelled                       ├─(apply_refused busy)─▶ waiting
                                                         ├─(15 min)─▶ failed     └─(host revoked / unpaired)─▶ cancelled           └─(15 min, nothing heard)─▶ not_returned ─▶ done | rolled_back
                                                         └─(cancel)─▶ cancelled
```

- **Held** = `applying`, `not_returned`, or `waiting`, `requested` or `preparing` with `hold` and `drain_at` set (the last two only while a drained host fetches the version again) (as built; pencilled as `state IN ('waiting','applying','not_returned')`). Only then does the launch gate close for that host with the reason `updating`, and are its idle runners withdrawn. `capacity` rows are **not** written: the operator's desired state is untouched (FR-066).
- A worker version reported in a poll that equals `target_version` while `applying` or `not_returned` is treated as `confirmed` if the event itself was lost. While `requested`, `preparing` or `waiting` it means the host was updated on the machine: `done` with code `found_on_target`. A poll on `from_version` for a minute of contacts while `not_returned`, with no `rolled_back` event, ends it `failed`/`back_on_previous`; a `rolled_back` that arrives later replaces that.
- **Deadlines of contact** (`prepare_timeout`, `contact_lost`, `not_returned`) are counted from the later of the row's time and the server process's start (`Core.startedAt`): a server that was down did not hear the host.
- **The turn** is given back when the holder's update has ended and its host has a runner again, an operator says to go on, the host is removed, or the host is out of contact (`update_restored` with `seen: out_of_contact`). A run whose host is released that way, or is cancelled for `contact_lost`, stops and names it.
- `skipped` codes: `worker_too_old`, `layout_not_managed`, `service_not_managed`, `program_not_writable`, `out_of_contact`, `already_current`, `built_in`.

### State machine — a run (`update_runs.state`)

`running` → `done` when every item is `done` or `skipped`; → `stopped` when an item ends `failed`, `rolled_back` or `not_returned` (later items stay `queued` and are marked `skipped: run_stopped`); → `cancelled` by the operator. In `one_at_a_time`, at most one item is outside `queued` and the ended states. In `all_at_once`, every able item becomes `requested` at once and nothing stops the others.

## Migration 11 (increment C) — `PRAGMA user_version` 8 → 9

1. `hosts`: add `runner_image TEXT` (null: the pool's default), `resources TEXT`, `resources_at INTEGER`, `remote_settings INTEGER`.
2. `pairing_codes`: add `extra_labels TEXT NOT NULL DEFAULT '[]'`, `runner_image TEXT`.
3. Create `host_settings_requests`.

Additive only. Every host keeps the default image; no maximum or limit changes (FR-092).

### `hosts` (extended)

| Column | Type | Notes |
| --- | --- | --- |
| `runner_image` | TEXT, null | this host's own image. Null: it uses `settings.runner_image`. Never equal to the default (stored as null then) |
| `resources` | TEXT, null | the last `ResourceReport` as JSON: `cpus`, `memoryBytes`, `memoryAvailableBytes` |
| `resources_at` | INTEGER, null | |
| `remote_settings` | INTEGER, null | 1: the host accepts `configure`; 0: it does not; null: its worker has not said |

The maximum and the per-runner limits are **not** columns: they stay what the host reports in each poll (`max_runners`, `engine.perRunner`), as in 0.6.0.

### `host_settings_requests` (new)

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | `set_…` |
| `host_id` | TEXT NOT NULL → `hosts(id)` | |
| `max_runners` | INTEGER NOT NULL | 1–8 |
| `cpus` | INTEGER, null | per runner |
| `memory_bytes` | INTEGER, null | per runner |
| `state` | TEXT NOT NULL | `pending`, `sent`, `applied`, `refused`, `superseded`, `expired` |
| `code`, `detail` | TEXT, null | of a refusal |
| `requested_by`, `requested_at`, `answered_at` | | |

One `pending` or `sent` request per host (partial unique index). `superseded`: the host's next report differs from what was applied because someone changed it at the machine. `expired`: not answered within 10 minutes of contact.

## Derived values (code, not stored)

### Effective image of a host — `src/core/image.ts`

`host.runner_image ?? settings.runner_image`. Read wherever 0.6.0 reads `settings.runnerImage` for a host: the `check` instruction, the `start` instruction, the image and architecture holds, the evidence export.

### Proposal — `shared/proposal.ts` (shared by the worker and the server)

From `{ cpus, memoryBytes }`: research R8's formula. `fitsMeasurement(values, measured)` is the one rule for "never exceeding": `maxRunners × cpus ≤ measured.cpus` and `maxRunners × memoryBytes ≤ measured.memoryBytes − reserve`. The figures (2 CPUs, 4 GiB, 15 %, 1 GiB, 256 MiB) are constants exported once and written to `protocol/host-lifecycle/constants.json`.

### Version relation — `shared/version.ts`

`compareVersions(worker, server)` → `behind`, `same`, `ahead`, `unknown`. `MIN_SELF_UPDATING_WORKER = "0.8.0"`.

### Whether a host can update itself — `src/core/update.ts`

| Condition, first that holds | `able` | Reason |
| --- | --- | --- |
| built-in host | no | `built_in` |
| no install report | no | `worker_too_old` |
| `install.selfUpdate` false | no | the report's `reason` |
| otherwise | yes | — |

### Attention — `src/core/fleet.ts`

An ordered list per host of `{ code, message, severity }` from existing state (contact, holds, reconcile state, isolation, per-runner limits) and from this feature's (version relation, self-update ability, update outcome, settings request). The codes and their order are in [contracts/operator-api.md](./contracts/operator-api.md).

### Launch gate (extended in B)

A host's offerings may be started on only when, besides everything 0.6.0 requires, the host has no update in a held state. The reason shown is "held for an update to <version>", distinct from a drain and from a hold.

## Dashboard snapshot

Changes are listed per increment in [contracts/operator-api.md](./contracts/operator-api.md). Nothing existing is renamed; `PairingOffer.command` changes its text to the standard-input form.

## Redacted evidence

- Host exports gain: the install report; the list of updates (versions, states, causes, times; the operator replaced as today); settings requests (values, outcome); the image in use and whether it is the host's own (the reference withheld like labels unless asked for); the resource report.
- No export contains a setup command, a script checksum paired with a token, or a pairing token.
- The lifecycle's `--json` records, when saved as evidence, pass the scan like any other file: they never contain the code or the credential by construction, and the scan is the second check.
