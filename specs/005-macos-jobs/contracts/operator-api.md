# Operator API — changes for macOS jobs

Relative to `specs/002-first-arm64-job/contracts/operator-api.md` as changed by 003 and 004. Authentication, sessions, CSRF and the snapshot stream are unchanged. `:offering` is `linux` or `macos`; any other value is `404 unknown_offering`.

## New and changed

| Method & path | Purpose | Success | Notable errors |
| --- | --- | --- | --- |
| `PUT /api/capacity/:offering` `{ enabled?: boolean, target?: number }` | Desired state of one offering: **Start**, **Resume**, **Drain** and the capacity control (003 semantics, per offering) | `200 Snapshot` | 003's errors, plus `422 above_host_allocation` · `422 above_macos_maximum` · `409 worker_too_old` (macOS only, `enabled: true`) |
| `POST /api/capacity/:offering/retry` | 004's **Retry now**, for one offering | `200 Snapshot` | as 004 |
| `GET /api/capacity/:offering/evidence?since=<ms>` | Redacted evidence filtered to one offering | `200` JSON attachment | `409 host_not_paired` |
| `PUT /api/settings` | gains `macosDeploymentLabel`, `macosImage` | `200 Snapshot` | `422 invalid_label` · `422 invalid_macos_image` · `422 labels_must_differ` · `409 offering_not_drained { offering }` |
| `PUT /api/capacity`, `POST /api/capacity/retry`, `GET /api/capacity/evidence` | **Aliases** for `:offering = linux`, kept for one release | unchanged | unchanged |

Unchanged: everything under `/api/github`, `/api/pairing`, `/api/host` (including 004's revoke), `/api/runners/:id/stop`, `/api/runners/:id/cleanup`, `/api/runners/:id/evidence`.

### `PUT /api/capacity/:offering` — additions to 003's semantics

- **Allocation check** (FR-011). Let *after* be the sum of `target` over offerings that would be enabled once this request is applied. If *after* > the Mac's local maximum (1 if never reported): `422 above_host_allocation`, nothing saved, one `allocation_refused` event written.

  ```json
  { "error": "above_host_allocation",
    "localMax": 2,
    "allocation": { "linux": { "enabled": true, "target": 2 }, "macos": { "enabled": false, "target": 1 } },
    "requested": { "offering": "macos", "enabled": true, "target": 1 },
    "message": "This Mac allows 2 runners in total (set on the Mac with `running-man-worker limit`). Linux is using 2. Lower Linux to 1 or drain it, then start macOS." }
  ```

  This is the only case in which `enabled: true` is refused for an offering whose prerequisites are otherwise unknown or failing: lost access, a missing image, a failed readiness check and an offline Mac are still accepted and show as a hold or a status, as in 003 and 004.
- **macOS maximum** (FR-012). `target` for `macos` above the Mac's reported macOS maximum (1 if never reported): `422 above_macos_maximum { max }`, with the message that it is set on the Mac with `running-man-worker limit --macos`.
- `target` for `macos` outside 1–2: `422 invalid_target`.
- `409 worker_too_old { workerVersion, required: "0.5.0" }` for `macos` + `enabled: true` when the paired worker has reported a version below 0.5.0. (A worker that has never reported is accepted; the offering then shows `not_ready`.)
- `enabled: false` is accepted in every state for either offering and never reads or writes the other offering's row (FR-015).
- Declarative and idempotent per offering, as 003: repeating a body returns the same snapshot and writes no event (FR-007).
- Lowering `target` or draining one offering never raises the other's `target` (FR-014).

### `PUT /api/settings` — additions

- `macosDeploymentLabel`: the 002 label pattern. `422 labels_must_differ` when it equals the Linux deployment label (checked in both directions, so changing the Linux label to the macOS one is refused too) or any fixed label (`self-hosted`, `linux`, `macOS`, `ARM64`, compared case-insensitively).
- `macosImage`: a local virtual-machine name (`^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$`). A value containing `/`, `:` or `@` is `422 invalid_macos_image` with the message that the image is prepared on the Mac under a local name (see `docs/macos-target.md`).
- Guards: `409 offering_not_drained { offering }` — repository changes need both offerings drained and empty; `deploymentLabel` / `runnerImage` need `linux`; `macosDeploymentLabel` / `macosImage` need `macos` (FR-016).
- Changing `macosImage` clears an `image` hold on the macOS offering and requests a fresh readiness report (004's rule for the Linux image, applied per offering).

## Snapshot

See [data-model.md](../data-model.md) "Dashboard snapshot". In short: `offerings.linux`, `offerings.macos`, `host.allocation`, `host.macosMax`, `settings.macos*`, `RunnerView.offering` and `.guest`; `capacity` stays as an alias of `offerings.linux` for one release.

## Not added (by decision)

- No endpoint installs Tart, downloads an image or changes the macOS maximum: all three are done on the Mac by its owner (FR-012, FR-021).
- No endpoint moves capacity from one offering to the other in one step; the operator lowers one and raises the other (FR-014).
- No setting disables network isolation, enables a shared folder or selects a different execution method (FR-018, FR-030).
- No per-guest CPU, memory or disk setting (out of scope).

## Guarantees

- No response, event or export contains a launch configuration, the host token or a GitHub credential (unchanged; 002).
- For every sequence of requests, after each is applied: Σ enabled targets ≤ local maximum, and `macos.target` ≤ macOS maximum — or the request was refused and nothing changed.
- A request about one offering never changes the other offering's `enabled`, `target`, drain timestamps, back-off or hold.
- The alias paths behave exactly as `:offering = linux`.
