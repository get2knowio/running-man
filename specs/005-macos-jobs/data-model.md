# Data Model: Run macOS Jobs on the Paired Mac

Changes relative to 002's schema (`src/db/schema.ts`) as extended by 003's migration 3 and 004's migration 4, neither of which exists in code yet (`specs/003-mac-capacity-control/data-model.md`, `specs/004-sleep-recovery-qualification/data-model.md`). "Offering" is the design's word for the spec's "target" ([research.md](./research.md), naming note); `target` keeps 003's meaning, a number of runners.

## Migration 5

`PRAGMA user_version` 4 → 5, in one transaction, appended to the migrations array (`src/db/schema.ts:19-20`, runner `:140-148`).

1. `runners`: add `offering TEXT NOT NULL DEFAULT 'linux' CHECK (offering IN ('linux','macos'))`. Every existing row becomes `linux`.
2. `capacity`: rebuild with primary key `(host_id, offering)`. Copy each existing row with `offering = 'linux'`, all columns preserved. For each host that is not revoked insert `(host_id, 'macos')` with `enabled = 0, target = 1, ever_enabled = 0`, everything else at its default.
3. `capacity_events`: add `offering TEXT NOT NULL DEFAULT 'linux'`.
4. `hosts`: add `macos_max`, `macos_max_reported_at`, `macos_host`, `macos_host_at`.
5. `settings`: add `macos_deployment_label TEXT NOT NULL DEFAULT 'running-man-macos'`, `macos_image TEXT NOT NULL DEFAULT 'running-man-macos-base'`.

Nothing is deleted. After the migration no macOS runner exists and the macOS row is not started (FR-004). A test migrates a database as 004 leaves it and asserts the Linux row is identical column for column.

## Offerings (code, not a table)

`shared/offerings.ts` — the single definition (research R2).

| Key | `runner_os` | `runner_arch` | `execution_method` | Fixed labels | Default deployment label | Launch ticket | Runner-online timeout | Evaluator |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `linux` | `linux` | `arm64` | `docker-container` | `self-hosted`, `linux`, `ARM64` | `running-man-mac` | 2 min | 2 min (002) | `evaluate` |
| `macos` | `macos` | `arm64` | `tart-vm` | `self-hosted`, `macOS`, `ARM64` | `running-man-macos` | 10 min | 3 min | `evaluateMacos` |

Display names: "Linux · ARM64 · disposable container" and "macOS · ARM64 · fresh virtual machine per job".

## Tables

### `capacity` (003 table, 004 columns; re-keyed)

| Column | Type | Notes |
| --- | --- | --- |
| `host_id` | TEXT, FK → `hosts.id` | part of the key |
| `offering` | TEXT, `CHECK IN ('linux','macos')` | part of the key |
| all 003 columns | | `enabled`, `target`, `ever_enabled`, `drain_requested_at`, `drained_confirmed_at`, `launch_failures`, `next_launch_at`, `last_failure_reason`, `updated_at`, `updated_by` — unchanged meaning, per offering |
| all 004 columns | | `hold_kind`, `hold_code`, `hold_detail`, `hold_since`, `hold_image_id`, `last_failure_code`, `same_code_failures`, `retry_once` — unchanged meaning, per offering |

Rules:

- `target` for `linux`: 1–8 (003). For `macos`: `CHECK` allows 1–2; additionally ≤ `hosts.macos_max` at write time (FR-012).
- **Allocation invariant** (FR-011), enforced in `setDesired` before anything is written: Σ `target` over rows of the host with `enabled = 1` ≤ the host's local maximum (`hosts.max_runners`, NULL → 1, 003). A request that would break it changes nothing.
- **Limit lowered** (FR-013), in the transaction that stores a lower `max_runners` or `macos_max`: first `macos.target` ← min(`macos.target`, `macos_max`); then, while the invariant is broken, `macos.target` ← max(1, …) and after that `linux.target` ← max(1, …). Each change writes 003's `limit_lowered_target` event with `updated_by = 'mac-limit'`. If the invariant still cannot hold (both enabled at 1, local maximum 1), nothing more is written; see `waiting_for_room` below.
- `hold_kind` gains `macos_prerequisite` (tool, operating-system version, network isolation, disk, memory). The three image codes of [contracts/macos-verification.md](./contracts/macos-verification.md) use 004's `image` kind with `hold_image_id` = the image fingerprint. Guest codes repeated three times set an `image` hold by 004's existing rule.
- A hold on one row never affects the other (FR-039).
- Drain confirmation (003 research R6) is evaluated per row, over that offering's runners and inventory entries only (FR-015).

### `capacity_events` (003 table)

Gains `offering`. New types: `allocation_refused { requested, localMax, allocation }` (written when a request is refused under FR-011, so the refusal is visible in the recent-changes list), `macos_limit_reported { from, to }`. 003's and 004's types are unchanged and now carry the offering.

### `runners` (extended)

| Column | Type | Notes |
| --- | --- | --- |
| `offering` | TEXT NOT NULL DEFAULT `linux` | Set at creation from the offering being filled; never changes |

Existing columns, as used for a macOS runner:

- `runner_os`, `runner_arch`, `execution_method` (`src/db/schema.ts:89-91`): written from the offering row — `macos`, `arm64`, `tart-vm` — instead of the literals at `src/db/runners.ts:140-142`.
- `labels`: `buildLabels('macos', settings.macos_deployment_label)`.
- `image_ref`: the local VM name from `settings.macos_image`. `image_id`: the image fingerprint (research R6). `image_digest`: NULL.
- `verification`: the `MacosFacts` object as claimed, with the server's check results — the measured guest operating system, version, build and architecture live here (FR-008, FR-042).
- `launch_expires_at`: `launch_issued_at` + the offering's ticket lifetime.
- `container_removed`: keeps its name; for a macOS runner it means "the guest was confirmed removed from the Mac". `registration_retired`, the `job_*` columns, 003's and 004's columns: unchanged.

New `state_reason` codes (all end in `failed`, all listed with their "what to do" in [contracts/macos-verification.md](./contracts/macos-verification.md)): the refusal codes of that contract, plus `guest_start_failed`, `guest_unreachable`, `vm_limit_reached`, `guest_start_timeout`.

Index: 003 replaces `runners_one_active` (`src/db/schema.ts:117`); 005 adds `runners_by_offering ON runners (host_id, offering, state)`.

### `hosts` (extended)

| Column | Type | Notes |
| --- | --- | --- |
| `macos_max` | INTEGER NULL | The Mac owner's macOS maximum as last reported (1 or 2). NULL (older worker, or never reported) is treated as 1 |
| `macos_max_reported_at` | INTEGER NULL | |
| `macos_host` | TEXT (JSON) NULL | The host-side readiness facts last reported (research R5): tool, operating-system version, Softnet, image, disk, memory, running VMs, plus measurement errors. Observations only; the verdict is computed on read by `evaluateMacosHost` |
| `macos_host_at` | INTEGER NULL | Server arrival time |

Unchanged and relied on: `hardware_id_hash` (now also the comparison value for `guest_is_host`), `max_runners` (003; now the total for both offerings), `inventory` (003/004; entries gain an `environment` discriminator — see worker API), the reconcile columns (004).

### `settings` (extended)

| Column | Type | Notes |
| --- | --- | --- |
| `macos_deployment_label` | TEXT NOT NULL DEFAULT `running-man-macos` | Same pattern as `deployment_label` (`shared/labels.ts:11-14`). Must differ from `deployment_label` and from every fixed label of either offering |
| `macos_image` | TEXT NOT NULL DEFAULT `running-man-macos-base` | A **local** Tart VM name: `^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$` — no `/`, `:` or `@`, so a registry reference cannot be stored (research R6) |

Guards (replacing 003's single guard; `src/db/settings.ts:40` today): repository change and unpair require both offerings not enabled and no slot occupied; `deployment_label` / `runner_image` require that of `linux`; `macos_deployment_label` / `macos_image` require it of `macos`.

### `runner_events`, `security_events`, `host_events`, `reconciliations`

No new tables. New `runner_events` types: `guest_created { vm }`, `guest_ready { ms }`, `guest_measured`, `guest_removed`. `reconciliations` rows (004) record VM decisions in the same `decisions` JSON. All pass the existing redaction guard (`src/db/events.ts:48-68`); none contains a launch configuration.

## Worker-side files (on the Mac)

| File | Content | Notes |
| --- | --- | --- |
| `~/.config/running-man/vms.json` | `{ entries: [{ runnerId, vmName, hostId, createdAt }] }` | The VM ledger (research R11). Entry written **before** `tart clone`, removed **after** the VM is confirmed absent from `tart list`. Private-file writer (`worker/state.ts:32-37`). No secrets. At most 16 entries; older entries whose VM is absent are dropped at start |
| `~/.config/running-man/limits.json` (003) | gains `maxMacosRunners` (1 or 2; absent = 1) | Read before every launch |
| `~/.tart/vms/running-man-<runner id>/` | Tart's own directory for a job clone | Created and removed only through `tart clone` / `tart delete` |
| `~/.tart/vms/<macos_image>/` | The base image, prepared by the Mac owner | Read for the fingerprint only; never run, changed or deleted by the worker |

## State machines

### Runner (stored states unchanged)

The seven states of 002 are unchanged. For a macOS runner the worker reports the same transitions; what differs is what happens inside `verifying`:

| Stored state | Linux (002–004) | macOS |
| --- | --- | --- |
| `requested` | ticket issued | ticket issued (10 min) |
| `verifying` | worker measuring host, engine, image | readiness check → ledger → clone → run → guest agent answers → guest measured |
| `starting` | claimed; container started; waiting for GitHub | claimed; configuration delivered; waiting for GitHub (3 min) |
| `waiting` / `busy` | as 002 | as 002 |
| `finished` / `failed` | container removed, registration retired | guest stopped and deleted, registration retired |

The worker's progress inside `verifying` is reported as runner events (`guest_created`, `guest_ready`, `guest_measured`) so the dashboard can say "starting — virtual machine booting".

### Offering status (003's and 004's table, per offering; first match wins; two additions in bold)

| Status | Condition |
| --- | --- |
| `offline`, `reconciling` | host-level, as 004 — shown on both offerings |
| `draining`, `drained` | as 003, for this row |
| **`not_ready`** | not enabled, never enabled, and (for `macos`) `evaluateMacosHost` fails or has never been reported, or the worker is older than 0.5.0 |
| `stopped` | as 003 ("Not started") |
| `needs_action` | as 004: a hold on this row |
| **`waiting_for_room`** | enabled and no hold, and the host arithmetic gives effective capacity 0, or a launch is withheld only because `localMax − occupiedTotal` is 0 |
| `failing`, `busy`, `starting`, `idle` | as 003, for this row |

## Derived values

### Host allocation (FR-041)

```text
localMax        = hosts.max_runners ?? 1
macosMax        = hosts.macos_max ?? 1
allocated(o)    = enabled(o) ? target(o) : 0
unallocated     = max(0, localMax − allocated(linux) − allocated(macos))
effective(linux)= enabled ? min(target, localMax) : 0
effective(macos)= enabled ? max(0, min(target, macosMax, localMax − effective(linux))) : 0
occupied(o)     = 003's slot rule over runners with offering o
launch(linux)   = max(0, min(effective − occupied(linux), localMax − occupiedTotal))        // computed first
launch(macos)   = max(0, min(effective − occupied(macos), localMax − occupiedTotal − launch(linux)))
```

`launch(o)` is 0 under 004's launch gate, a hold on the row, or 003's back-off. One launch per offering per control step, as in 003.

### What is shown for a runner (FR-008, FR-042)

`offering` (and its three facts) from the row; `guest` — `{ productVersion, buildVersion, unameM, hvVmmPresent }` — from `verification`, present only after a claim. If no claim happened the record shows the offering and "not measured".

## Dashboard snapshot (changes to 003's and 004's shape)

```text
{ …,
  settings: { deploymentLabel, runnerImage, macosDeploymentLabel, macosImage },
  host: { …003/004 fields…,
          macosMax, macosMaxKnown,
          allocation: { localMax, macosMax,
                        linux: { enabled, target, effective, occupied },
                        macos: { enabled, target, effective, occupied },
                        unallocated } },
  offerings: {
    linux: OfferingView,
    macos: OfferingView & {
      readiness: { ok: boolean | null, checks: [{ id, ok, code?, observed, whatToDo? }], reportedAt } ,
      image: { name, fingerprint, present, changedAt } } },
  capacity: OfferingView,        // alias of offerings.linux for one release
  runners: RunnerView[], recentRunners: RunnerView[≤20] }

OfferingView = 003's capacity object + 004's additions
             + { offering, os, arch, executionMethod, labels, displayName }
```

`RunnerView` gains `offering` and `guest`. The snapshot still contains no secrets.

## Redacted evidence (FR-042, FR-045)

003's pool evidence and 004's qualification export gain, per runner: `offering`, `operatingSystem`, `architecture`, `executionMethod` (already present for 002, `src/core/evidence.ts:49-51`), `imageName`, `imageFingerprint`, and `guest` as above; and per host the allocation at the time of export and the last readiness report. A new export, `GET /api/capacity/macos/evidence?since=`, is the same document filtered to the macOS offering for the acceptance procedure.
