# Data Model: A Pool of Runner Hosts, and the Dashboard's Own Host as One of Them

Changes relative to the schema of 0.5.0 (`src/db/schema.ts`, migrations 1–6). Increment A is **migration 7**; increment B is **migration 8**. Both are appended to the migrations array, run in one transaction each, start nothing and write nothing to GitHub.

"Offering" is one of a host's `<os>/<arch>/<method>` triples, for example `linux/arm64/docker-container`. `LINUX_ARM64` below stands for that literal string.

## Migration 7 (increment A) — `PRAGMA user_version` 6 → 7

In order:

1. `DROP INDEX hosts_one_active` — the single-host constraint.
2. `hosts`: add `name`, `deployment_label`, `kind`, `os`, `offerings_reported_at`, `extra_labels` (added to this migration on 2026-12-27, before any release carried it: see "Extra labels" below).
3. Back-fill every host row: `name` ← `display_name`; `deployment_label` ← `settings.deployment_label`.
4. Create `hosts_name_active`, `hosts_label_active`, `hosts_hardware_active`, `hosts_one_built_in` (unique, each `WHERE revoked_at IS NULL`).
5. Create `host_offerings`; insert one row, `LINUX_ARM64`, `source = 'implied'`, for every host that is not revoked.
6. Rebuild `capacity` with `(host_id, offering)` as its key: create `capacity_v7` with every column of today's `capacity` plus `offering`; copy every row with `offering = LINUX_ARM64`; drop `capacity`; rename.
7. `runners`: add `offering TEXT NOT NULL DEFAULT 'linux/arm64/docker-container'`.
8. `capacity_events`: add `offering TEXT`.
9. `pairing_codes`: add `name`, `deployment_label`.
10. `job_observations`: add `own_host_id`; back-fill from `runners.host_id` where `own_runner` is set.

Nothing is deleted except the index and the old shape of `capacity`. `settings.deployment_label` stays as a column and is read from now on only as the default label offered for the first host of an installation that has none. A test migrates a database as 0.5.0 leaves it — with one paired host, enabled, with runners and a hold — and asserts that the host, its capacity row (column for column), its runners and its events are unchanged, that `hosts.reconcile_state` is untouched, and that no request reaches the fake GitHub.

## Migration 8 (increment B) — `PRAGMA user_version` 7 → 8

1. `hosts`: add `dashboard_max`, `resources`, `resources_at`, `engine_access`, `engine_access_at`, `boundary`, `boundary_at`, `runner_cpus_milli`, `runner_memory_mb`, `runner_pids`, `cleanup_requested_at`, `cleanup_confirmed_at`.
2. Create `local_host` (single row) and insert it with `state = 'off'`.

Additive only. If the owner declines increment B, migration 8 is never written.

## Tables

### `hosts` (extended)

| Column | Type | Migration | Meaning and rules |
| --- | --- | --- | --- |
| `name` | TEXT | 7 | The operator's name for the host. 1–64 characters, trimmed, no control characters. Unique without regard to case among hosts not revoked (`hosts_name_active`). Default at pairing: the machine's own name as the worker reported it (`display_name`), made unique with a numeric suffix. A handle, never evidence of anything |
| `deployment_label` | TEXT | 7 | The host's own label. Form as `shared/labels.ts` `LABEL_PATTERN`; must not be a reserved label ([contracts/labels.md](./contracts/labels.md) §2). Unique without regard to case among hosts not revoked (`hosts_label_active`). Changed only while every offering of the host is drained |
| `extra_labels` | TEXT NOT NULL DEFAULT `'[]'` | 7 | A JSON array of 0 to 8 labels the host's runners carry after the five, in the operator's order. Not unique among hosts: sharing one is their purpose. Rules in [contracts/labels.md](./contracts/labels.md) §2a, checked in `src/db/hosts.ts` (`assertExtraLabelsUsable`), not by an index. Changed only while every offering of the host is drained. `'[]'` for every host after an upgrade |
| `kind` | TEXT NOT NULL DEFAULT `'paired'`, `CHECK (kind IN ('paired','built_in'))` | 7 | How it registered: by a pairing command, or by the built-in enrolment. At most one `built_in` not revoked (`hosts_one_built_in`). Never derived from a name |
| `os` | TEXT, `CHECK (os IS NULL OR os IN ('darwin','linux'))` | 7 | The host's own operating system as its worker measured it. `NULL` for a host paired by a worker older than this release, which was necessarily macOS |
| `offerings_reported_at` | INTEGER | 7 | When the worker last sent its set of offerings. `NULL`: never (an older worker) |
| `hardware_id_hash` | (existing) | — | Now unique among hosts not revoked (`hosts_hardware_active`): the same machine cannot be paired twice |
| `max_runners`, `max_runners_reported_at` | (existing) | — | The host's total maximum **as set on that machine**. Used for `kind = 'paired'` |
| `dashboard_max` | INTEGER, `CHECK (dashboard_max IS NULL OR dashboard_max BETWEEN 0 AND 8)` | 8 | The total maximum of the built-in host, set in the dashboard. `NULL` ≡ 0. Used for `kind = 'built_in'` only |
| `resources`, `resources_at` | TEXT (JSON), INTEGER | 8 | The last resource report: `{cpus, memoryBytes, memoryAvailableBytes, engineCpuLimit, engineMemoryLimitBytes, source}` |
| `engine_access`, `engine_access_at` | TEXT (JSON), INTEGER | 8 | What the worker measured about its engine: `{form, engineId, nested, rootless, foreignContainers, listensOnNetwork, workerHoldsServerSecrets, workerMountsServerData}` |
| `boundary`, `boundary_at` | TEXT (JSON), INTEGER | 8 | The boundary findings: one of `reached` / `not_reached` / `not_measured` for each of `engine_socket`, `engine_network`, `server`, `private_networks`, `metadata`, `mounts`, `environment`, `internet` |
| `runner_cpus_milli` | INTEGER, `CHECK (… BETWEEN 1000 AND 16000)` | 8 | Processor limit per runner, in thousandths. Default 2000 |
| `runner_memory_mb` | INTEGER, `CHECK (… BETWEEN 1024 AND 65536)` | 8 | Memory limit per runner. Default 4096 |
| `runner_pids` | INTEGER, `CHECK (… BETWEEN 256 AND 32768)` | 8 | Process limit per runner. Default 4096 |
| `cleanup_requested_at`, `cleanup_confirmed_at` | INTEGER | 8 | Disabling: when the worker was asked to remove everything it made, and when it said it had |

`display_name`, `model`, `chip`, `os_version`, `hw_arch`, `worker_version` stay what the worker reported at pairing. `isolation` (migration 5) stays the runner-to-runner measurement.

### `host_offerings` (new, migration 7)

Primary key `(host_id, offering)`.

| Column | Type | Meaning and rules |
| --- | --- | --- |
| `host_id` | TEXT NOT NULL → `hosts(id)` | |
| `offering` | TEXT NOT NULL | `<os>/<arch>/<method>`, built from the three columns below, lower case |
| `runner_os` | TEXT NOT NULL | `linux` (later `macos`) — as reported |
| `runner_arch` | TEXT NOT NULL | `arm64` or `x64` — as reported |
| `execution_method` | TEXT NOT NULL | `docker-container` (later `tart-vm`) — as reported |
| `source` | TEXT NOT NULL, `CHECK (source IN ('reported','implied'))` | `implied`: the worker is older than this release and reports no offerings; it has exactly the one that worker version can verify (FR-017). `reported`: sent by the worker |
| `first_reported_at`, `last_reported_at` | INTEGER NOT NULL | |
| `withdrawn_at` | INTEGER | Set when a report from this host no longer lists the offering; cleared when it is listed again |
| `offering_max` | INTEGER, `CHECK (offering_max IS NULL OR offering_max BETWEEN 0 AND 8)` | A maximum of this offering's own, as the host reported it. `NULL`: none |
| `offering_max_reported_at` | INTEGER | |
| `measured` | TEXT NOT NULL DEFAULT `'{}'` | The measurements behind the offering, through the redaction guard, at most 2 KB |

Whether an offering is **known** (this release can verify and launch it) is not stored: it is `shared/offerings.ts` `KNOWN_OFFERINGS` (see "Known offerings"). A row whose `offering` is not known is shown and never launched.

### `capacity` (re-keyed, migration 7)

Primary key `(host_id, offering)`. Every other column, `CHECK` and default is exactly as in 0.5.0 (`enabled`, `target`, `ever_enabled`, `drain_requested_at`, `drained_confirmed_at`, `launch_failures`, `next_launch_at`, `last_failure_reason`, `updated_at`, `updated_by`, `hold_kind`, `hold_code`, `hold_detail`, `hold_since`, `hold_image_id`, `last_failure_code`, `same_code_failures`, `retry_of`).

- A row is created, not enabled and with `target = 1`, when a host is paired (for each offering in its first report, or the implied one) and when a host first reports a further known offering.
- `capacity.target`: 1–8 (`CHECK`, as today). At write time also ≤ the offering's `offering_max` where set, and the host's rows together ≤ the host's maximum ("Host allocation").
- `capacity.hold_kind` gains the value `boundary` in increment B (the built-in host's findings, FR-058). The column has no `CHECK`.
- `updated_by` keeps the system actor `mac-limit` for existing rows; new writes use `host-limit` (a host's own maximum) and `offering-limit`. Evidence treats all three as system actors.

### `capacity_events` (extended, migration 7)

`offering TEXT` — which offering of the host the event concerns; `NULL` for events about the host as a whole and for every row written before migration 7 (which were all `LINUX_ARM64`).

### `runners` (extended, migration 7)

`offering TEXT NOT NULL DEFAULT 'linux/arm64/docker-container'`. `runner_os`, `runner_arch`, `execution_method` (002) are written from the offering the runner was started for instead of literals; `labels` from [contracts/labels.md](./contracts/labels.md) §1. Increment B: the limits a runner was started with are recorded in its `runner_events` `launch_claimed` entry (`{cpusMilli, memoryMb, pids}`), not in new columns.

### `pairing_codes` (extended, migration 7)

`name TEXT`, `deployment_label TEXT` — what the operator chose for the host this code will pair. Validated when the code is created and again when it is redeemed (another host may have taken the label meanwhile: the pairing is then refused with that reason and the code is not consumed).

### `job_observations` (extended, migration 7)

`own_host_id TEXT` — the host of the runner in `own_runner`, set when `own_runner` is set and never re-derived. `asked_for = 'own'` now means "some own label set contained the job's labels when first seen" ([contracts/labels.md](./contracts/labels.md) §4).

### `local_host` (new, migration 8; single row, `CHECK (id = 1)`)

| Column | Type | Meaning and rules |
| --- | --- | --- |
| `state` | TEXT NOT NULL DEFAULT `'off'`, `CHECK (state IN ('off','enabling'))` | What the operator asked for while no built-in host exists. `enabling` lasts until a built-in host is paired or 10 minutes pass, then returns to `off` |
| `enable_requested_at`, `enable_requested_by` | INTEGER, TEXT | |
| `offer`, `offer_at` | TEXT (JSON), INTEGER | The built-in worker's last offer: its version, measured facts, offerings, resources, engine access, and what it found about itself. Through the redaction guard |
| `refusal` | TEXT | Why the last enrolment attempt was refused, as a reason code |
| `failed_attempts`, `locked_until` | INTEGER | Attempts with a wrong secret; no offer is accepted before `locked_until` |

No secret is stored. The enrolment secret exists only in the environment of the server and of the built-in worker; the host credential is stored as every host's is (`hosts.token_hash`).

### `settings`

`deployment_label`: no longer the label of anything; the default for a first host only. `runner_image`: unchanged, one for all hosts.

### `security_events`

Gains kinds `pair_refused_duplicate_machine`, `pair_refused_ceiling`, and in increment B `local_enroll_refused` (with the reason, never the secret).

## Known offerings (code, not a table) — `shared/offerings.ts`

| Offering | Operating-system label | Architecture label | Method label | Native check | Launch | This release |
| --- | --- | --- | --- | --- | --- | --- |
| `linux/arm64/docker-container` | `linux` | `ARM64` | `docker-container` | `evaluateNative('arm64', facts)` | container, platform `linux/arm64` | known |
| `linux/x64/docker-container` | `linux` | `X64` | `docker-container` | `evaluateNative('x64', facts)` | container, platform `linux/amd64` | known |
| `macos/arm64/tart-vm` | `macOS` | `ARM64` | `tart-vm` | — | — | **not known**; feature 005 adds this row |

The architecture of an offering is the one the host measured for itself **and** for its engine; a worker never reports an offering whose architecture differs from the machine's (that would be emulation).

## State machines

### Host (derived, not stored)

`paired, never reported` → `reconciling` → `in contact` ⇄ `out of contact`; any → `revoked`. Exactly 004's states, now one per host. A restart of the server sets `reconcile_state = 'required'` on every host not revoked, as today.

### Offering of a host (derived)

| State | When |
| --- | --- |
| `not supported` | the offering is not in `KNOWN_OFFERINGS` |
| `no longer offered` | `withdrawn_at` is set |
| otherwise | 003's and 004's pool status for its `capacity` row — `off`, `starting`, `ready`, `draining`, `drained`, `held`, `backing off` — unchanged |

### Local host (derived from `local_host` and `hosts`; increment B)

| State | When (first match) |
| --- | --- |
| `enabled` | a host with `kind = 'built_in'` and not revoked exists |
| `cannot_enable` | a recent offer exists and a precondition fails: the worker holds a server secret or the server's data; the engine is not its own; no offering is known; the identity header is trusted without a shared secret; the enrolment secret is unset or short |
| `enabling` | `state = 'enabling'` and a recent offer exists |
| `offered` | an offer was received within the last 2 minutes |
| `not_offered` | none was |

## Derived values

### Host allocation (FR-021, FR-022, FR-025)

```text
hostMax      = kind = 'paired'  ? (hosts.max_runners ?? 1)
             : kind = 'built_in' ? min(hosts.dashboard_max ?? 0, carried(resources, limits))
wanted(o)    = capacity.enabled && !draining && !withdrawn && known(o) ? min(capacity.target, offering_max ?? 8) : 0
invariant    : Σ wanted(o) over the host's offerings ≤ hostMax
```

When the invariant would break (a maximum fell), targets are lowered — the offering with the latest `updated_at` first — never below 1, and each change is a `limit_lowered_target` event. With one offering per host this is today's rule. The planner (`shared/capacity.ts`) is called per offering with `localMax = hostMax − Σ wanted(other offerings of the host)`.

### What the measured resources carry (FR-053; increment B)

```text
cpus     = min(resources.cpus, resources.engineCpuLimit ?? ∞)
memory   = min(resources.memoryBytes, resources.engineMemoryLimitBytes ?? ∞)
reserve  = max(2 GiB, memory / 4)
carried  = min( floor(cpus * 1000 / runner_cpus_milli), floor((memory − reserve) / (runner_memory_mb MiB)), 8 )
```

No resource report ⇒ `carried = 0`.

### Own label sets (FR-037)

One set per (host not revoked, offering that is known and not withdrawn): `labelsOf(offering, host.deployment_label, host.extra_labels)` — the five labels and then the host's extra labels (FR-074). Compared without regard to case. See [contracts/labels.md](./contracts/labels.md) §4 for classification, the switch state and destination validation.

### Eligible hosts of a job (FR-041, FR-042)

Every (host, offering) whose own label set contains all of the job's labels. Empty ⇒ "no host offers this" (unless a destination holds exactly those labels). For each eligible host: can take work now, or the first reason of: out of contact; not yet reconciled; not enabled; draining; held; backing off; full.

### Launch gate (FR-026, FR-058)

004's gate per host, then per offering: the host has reported and is reconciled; the offering is known and not withdrawn; the check for this offering and image has passed; no hold. Increment B adds for `kind = 'built_in'`: `boundary` has no `reached` and no `not_measured` among `engine_socket`, `engine_network`, `server`, `private_networks`, `mounts`, `environment`; `engine_access` shows the engine is the worker's own.

## Dashboard snapshot (changes to the 0.5.0 shape)

- `host`, `capacity`, `counts` (singular) are **replaced** by `hosts: HostView[]`, ordered by pairing time.
- `HostView` = today's `HostView` + `{ id, name, deploymentLabel, kind, os, maximum: { value, setOn: 'host' | 'dashboard' }, offerings: OfferingView[], counts, recovery }`.
- `OfferingView` = `{ offering, os, arch, method, labels, known, withdrawnAt, offeringMax, capacity: CapacityView | null }` — `capacity` is today's `CapacityView` for that row.
- `pool` = `{ hosts, hostCeiling: 16, runners: { wanted, idle, busy } }` — totals only.
- `settings` = `{ runnerImage, defaultDeploymentLabel }`.
- `HostView` also carries `extraLabels: string[]` and `sharedLabels: { label, others: { hostId, name }[], architectures: string[], mixedArchitectures }[]` — one entry per extra label, with the other hosts not revoked that have it and the architectures measured by every offering that carries it (FR-075). `OfferingView.labels` includes the extra labels.
- `cloud.ownLabelSets` replaces `cloud.ownLabels`; `cloud.availability.hosts[]`; unserved jobs gain `eligible: { hostId, name, reason | null }[]` and the class `no_host_offers`; savings gain `byHost[]`.
- Increment B: `localHost: { state, reasons[], offer: { at, arch, engine, resources } | null, notice }`; on the built-in `HostView`: `resources`, `limits`, `carried`, `engineAccess`, `boundary`.
- No field carries a credential, the enrolment secret, or anything derived from one.

## Redacted evidence

- Pool and qualification exports take a host id, or cover all hosts; each host appears as `host-1`, `host-2`, … in pairing order unless names are asked for. Deployment labels are withheld unless asked for (they are chosen by the operator and may identify), and so are extra labels: a host's appear as that many `<extra-label>` placeholders, and in a runner's labels every label that is not one Running Man assigns itself is replaced — the first by `<deployment-label>`, the rest by `<extra-label>` (FR-076).
- Each runner entry carries its offering, operating system, architecture, method (002 FR-033) and its host's replacement name.
- Increment B adds for the built-in host: resource reports, limits, engine access, boundary findings with times, the enabling and disabling events with the operator's identity replaced. Never the enrolment secret or the credential.

## Corrections made during implementation

Increment A (0.6.0). Where a document and the code disagreed, or two documents disagreed, the document was changed; each is listed here.

**Contradictions between documents, or with released behaviour**

1. `contracts/worker-api.md` named the pairing refusals `code_invalid`, `code_expired`, `code_used`. The code and every released worker use `pairing_invalid` (404), `pairing_expired` (410), `pairing_used` (409), and a 0.5.0 worker must keep working, so the names stay and the contract was corrected.
2. `contracts/operator-api.md` said `POST /api/pairing` defaults to "a free name" and answers `{ command, expiresAt, name, deploymentLabel }`. A name cannot be chosen before the machine is known: without one the host takes the machine's own name at redemption (suffixed if taken) and the answer's `name` is `null`. The answer also keeps `token`, as 0.5.0 returned it. Added `400 name_invalid`.
3. `machine_already_paired` "names the host": it does so in its message only. The pair route is unauthenticated, so no host id is returned.
4. Only the newest unused pairing code is valid (0.5.0's behaviour, kept). The contracts did not say; several open codes at once are deferred.
5. `tasks.md` names test files `src/routes/api.test.ts` and `src/routes/worker.test.ts`. The repository splits route tests by subject (`src/routes/pairing.test.ts`, `capacity.test.ts`, `runners.test.ts`, `worker-poll.test.ts`, `worker-checks.test.ts`, `worker-reconcile.test.ts`, …); the tests are there and in `tests/integration/hosts.test.ts`.

**Decisions the documents left open**

6. `hosts.last_check` stays one per host and carries the optional `offering` it measured; a check that names none (a worker older than 0.6.0) is taken for the host's one offering. A check from a host that offers nothing is stored and shown and decides nothing.
7. `Facts.host.os` is optional. A Mac's reported host facts are unchanged; only the description sent at pairing carries `os: "darwin"`. The server sends `offering` on `check` and `start` only to a worker that has reported offerings, so a 0.5.0 worker never receives a field it does not know.
8. A withdrawn offering is emptied like a drain (retire reason `offering_withdrawn`) and keeps its desired state. Lowering its target or draining it is allowed while withdrawn; only asking for more is refused (`offering_withdrawn`). A restored offering is checked afresh before anything is started.
9. New host events: `offering_reported`, `offering_withdrawn`, `offering_restored`, `renamed`, `label_changed`. New security events: `offering_not_native`, `report_wrong_host` (a host reported on another host's runner — refused before, now also recorded), `pair_refused_duplicate_machine`, `pair_refused_ceiling`.
10. With no host paired there is no own label set. A destination whose labels are contained in an own label set is refused with `422 invalid_destination { field: "labels", reason: "not_distinct" }`.
11. The line Settings shows for a workflow falls back to `["self-hosted", "<first host's label>"]`. The reference workflow `docs/proof-workflow/running-man-switch.yml` keeps the four labels 0.5.0 documented.
12. The worker reports no `offerings` field until its engine has answered, and `[]` when the machine and engine cannot run a runner natively. `check` and `status` print an `Offers:` line and `check --json` gains `offerings`; `pair` prints the label. These are the only additions to what a Mac's operator reads; `worker/darwin-compat.test.ts` holds every other line and every command to a recording of the last release before the pool: of 0.5.1 since that release was merged in (item 18), and through it of 0.5.0.
13. The platform is chosen from `process.platform` and confirmed by `uname -s` (one new command on a Mac). On Linux: the credential is always in the state file (no Keychain; `--token-store keychain` is refused before the code is spent), state is under `$XDG_CONFIG_HOME` when that is absolute, and `service` prints where the `systemd` unit is and changes nothing.
14. Evidence: hosts appear as `host-1`, `host-2`, … and labels are withheld unless `includeLabels=1`. The host's internal id and the runner names are exported as in 0.5.0; a runner name embeds a short form of its host's name (known gap, deferred).
15. Per-host savings (`byHost`) are in pairing order, revoked hosts included.
16. The ARM64 fixture for the Linux platform layer (`worker/platform/fixtures.ts`) was written by hand from the kernel's documented `/proc/cpuinfo` format; the x86-64 one was recorded from a real Ubuntu 24.04 machine. The file says which is which.
17. The notice shown after a revocation (`lastRevocation`: what to do on the revoked machine) is not described for several hosts. In 0.5.0 it went away once a host was paired again. Read literally with a pool, it would never appear while any other host is paired. It is shown until a host is paired *after* that revocation and nothing is left to withdraw — the same as 0.5.0 for one host. Found when revoking one of two hosts in a browser.
18. Release 0.5.1 (hardened runner containers, per-runner CPU and memory limits, the `resources` and `hardening` commands, `engine.perRunner`, the `runner_limits` reason) was made on the main line while this increment was built, and is merged in. It works per host: each worker keeps its own `resources.json` in its own state directory (on Linux under `$XDG_CONFIG_HOME` when that is absolute, with the same private mode), its slots and cpusets are that host's own, `perRunner` is stored in each host's engine report and shown on each host's card, and a `declined` report with `detail` fails that host's offering with `runner_limits`. The flags are the same on every platform; the `--platform` of the runner is the one the host measured. `resources` and `hardening` read and write that file only, so neither asks the machine which operating system it is. `check` prints the `Offers:` line before its verdict, so that the verdict stays the last line as 0.5.1 had it. FR-044's "what 0.5.0 printed" is held in two steps: the current worker against a recording of 0.5.1, and that recording against the one of 0.5.0, with what each step may add listed in `worker/darwin-compat.test.ts` (`worker/testdata/README.md` says how each was made).

`CLAUDE.md`: only its pointer to the current plan was changed (T072). The hard rule "Only the Mac worker runs Docker" was **not** edited; the proposed wording for increment A is "Only workers run containers", for the owner to approve.

## Extra labels (owner decision of 2026-12-27)

- **Stored** as `hosts.extra_labels`, part of migration 7. Migration 7 had not been released when this was added — 0.6.0 is unreleased and `main` is at schema 6 — so the column was added to it in place and no migration 8 was claimed; increment B keeps 8. A database that some build of this branch had already migrated to 7 would lack the column: none is in use, and such a database must be recreated from its 0.5.x copy.
- **Host event** `extra_labels_changed` with `{ by, count }`: who changed them and how many there are now, never the labels.
- **No protocol change**: the start command carries the runner's labels in the field it has always had; the worker does not read them. Nothing new is sent to, or expected from, a worker of any version.
- **Limit**: 5 + 8 = 13 labels on a registration. GitHub's `generate-jitconfig` accepts 1 to 100 labels (as its REST reference describes the `labels` parameter; read, not tried — live check A-20).

## The availability heartbeat (merged on 2026-12-27; first released in 0.6.0)

- **Stored** where the single-host line stored it: the newest `heartbeat_changed` entry of `cloud_events` is the setting. No table, no column, nothing in migration 7. Its detail gains `label` (a label, or `null`); an entry without it, or with something that is not a label, is read as `null`.
- **In memory only**, as before: the current reason, a stop, the next look, when this server last dispatched. A save resets all of it except when it last dispatched (FR-080).
- **Snapshot**: `heartbeat.setting.label`, and `heartbeat.everyHost` beside `heartbeat.reason`. The reason is derived from the hosts as the snapshot already shows them (`hostAvailability` over the offerings whose `labels` contain the label); nothing is stored per host.
- **Exports**: the label is withheld from the redacted cloud export unless names are asked for, as the workflow and the ref are.
- **Permission**: `PERMISSIONS_NEEDED` keeps the optional group `heartbeat` (`actions: write`); the App manifest does not request it (FR-081).
