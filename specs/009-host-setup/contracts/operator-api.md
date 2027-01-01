# Contract: Operator API and Dashboard (changes to 008's)

Base: `specs/008-runner-host-pool/contracts/operator-api.md`. Every route here needs a signed-in operator, as all of `/api` does. Errors use the existing shape `{ error, message }`.

## Increment A

### `POST /api/pairing` — changed

> **As built (2026-12-27):** the request did not gain `kind`. The answer carries `setup.oneLine.{linux,macos}` and `setup.askOnMachine.{linux,macos}` — both kinds at once — and `command` is `running-man-worker pair`, without the token. The shapes below are the design's; `shared/snapshot.ts` (`SetupOffer`) is what is served.

Request gains `kind`:

```jsonc
{ "name": "mini-3", "deploymentLabel": "running-man-3", "extraLabels": [], "kind": "linux" }   // kind: "linux" | "macos"; default "linux"; extraLabels as since 0.6.1
```

Answer (`201`, `Cache-Control: no-store`) — `PairingOffer` gains `setup`; `command` and `token` stay for the by-hand form:

```jsonc
{
  "command": "running-man-worker pair",                       // by hand; holds no token: the worker asks, and the token is pasted then. A 0.8.0 worker refuses a token as an argument
  "token": "rmpair1.…",
  "expiresAt": 1798400600000,
  "name": "mini-3",
  "deploymentLabel": "running-man-3",
  "setup": {
    "kind": "linux",
    "available": true,                                         // false: this server's image has no checksum file of its release
    "unavailableReason": null,                                 // e.g. "This server was not built from a release."
    "version": "0.8.0",
    "scriptUrl": "https://github.com/get2knowio/running-man/releases/download/v0.8.0/install.sh",
    "scriptSha256": "…",                                       // the script's line of release/SHA256SUMS
    "sumsSha256": "…",                                         // the SHA-256 of release/SHA256SUMS itself
    "oneLine": "d=$(mktemp -d) && curl … && RUNNING_MAN_PAIR='rmpair1.…' sh \"$d/install.sh\"",
    "askOnMachine": "d=$(mktemp -d) && curl … && sh \"$d/install.sh\""
  }
}
```

`kind` is not stored and decides nothing but the command's text ([release-assets.md](./release-assets.md) §3). Everything else about the route — the ceiling, name and label checks, a new code ending the previous unused one — is unchanged.

### Snapshot

- `settings.release`: `{ version, setupAvailable, removalCommand: { linux, macos } }` — the removal command is fixed text (`sudo running-man-worker remove`; `running-man-worker remove`).
- No change per host in A: the server ignores `install` until increment B.

### Dashboard

- **PairDialog**, in the restyled look of 0.6.2: a choice of Linux or macOS with the name and labels; then the one-line command with Copy and its expiry; **one line** for Linux — it asks for the administrator's password once, and the worker's own user will control the machine; everything else behind `More`: what the command does, what the checks prove ([release-assets.md](./release-assets.md) §4), "Ask for the code on the machine instead", "Without the script". Closes itself when the host appears, as today.
- **The opened host row**: a `More` "Remove this host" — the command for that host's operating system, what it removes and what it leaves.

## Increment B

**As built** on branch `claude/worker-update` (migration 11). Where this section differs from what was pencilled, it says what was built.

### `POST /api/hosts/:hostId/update`

```jsonc
// request
{ "confirm": true,
  "hold": true,          // optional: "drain, then update" from the start
  "downgrade": true }    // required, and only accepted, when the host's worker is newer than the server
// 202
{ "updateId": "upd_…", "targetVersion": "0.9.0", "state": "requested", "snapshot": { … } }
```

Any other field (`version`, `sha256`, `url`, …) is ignored: the target, its checksum and the place it is fetched from cannot be named by a request.

Refused:

| Status | `error` | When |
| --- | --- | --- |
| 400 | `confirmation_required` | no `confirm: true` |
| 409 | `already_current` | the host's worker is the server's version |
| 409 | `update_in_progress` | that host has an update that has not ended |
| 409 | `cannot_update` | the host cannot update itself; `message` is the reason and `byHand` the command to run on the machine |
| 409 | `out_of_contact` | the host is not in contact |
| 409 | `use_deployment` | a built-in host moves with the server's image |
| 409 | `downgrade_not_confirmed` | the host's worker is newer than the server and the request has no `downgrade: true` |
| 409 | `below_floor` | as built (issue 044): the server's version is below a version floor it knows — its own release's, or the one the host's worker reports (`install.updateFloor`). The body carries `floor`; nothing is asked of the host |
| 409 | `run_in_progress` | an update of all hosts is under way |

`cannot_update` carries `reason`: `worker_too_old` (no install report: older than 0.8.0; `byHand` is the setup line without a code, which keeps the pairing), `not_from_dashboard` (it has the `update` command but does not take the instruction: `byHand` is `running-man-worker update --to <version>`, and `message` says to run it as the account the worker runs as, which such a worker does not state), `layout_not_managed`, `service_not_managed`, `program_not_writable` (`byHand` is the one `chown` line for an administrator, with the account and directory the host's install report states, or `null` with the sentence saying what to do where it states neither; the worker is given no administrator rights), `no_checksum` (this server was not built from a release) and `asset_unknown`.

### `POST /api/hosts/:hostId/update/hold`

"Drain, then update" for an update that is waiting for runners: from then on nothing new starts on the host and its idle runners are withdrawn; a runner with a job finishes. `200` with the snapshot. The capacity the operator set is not changed.

The target is always the server's version. There is no field to name another.

### `POST /api/hosts/:hostId/update/cancel`

`200` with the snapshot. `409 too_late` once `apply` has been sent, with a message that says the host has been told to switch. A cancel while the host is drained for the update restores serving at once (the drain is the update's own; see data-model.md).

### `POST /api/hosts/:hostId/update/go-on` (issue #119)

The host's update has ended and it is still waited for (it has no runner yet), so no other host is drained for an update meanwhile. This ends that wait; nothing about the host changes. `200` with the snapshot; `409 nothing_to_go_on_from` when that host is not being waited for (so a second call changes nothing). Dismissing the outcome does the same.

### What `hosts[].worker.update` gains (issue #119)

`origin` (`dashboard` | `host`), `draining` (`{ since }` while the server drains the host for this update, else `null`), `turn` (`{ hostId, name, restoring }`: staged, and waiting for that host's update to be over), `restoring` (ended; waited for until it has a runner), `contactLost` (`{ since, cancelAt }` while its host is out of contact and it waits), `look` (the phrase for the home page's "needs a look", or `null`: set when it failed, was put back, did not return, lost contact, has drained for 30 minutes, or has been back for 10 minutes without a runner) and `canGoOn`. `updateRun.current` gains `restoring`.

### `POST /api/hosts/:hostId/update/dismiss`

Clears a shown `done`, `failed`, `rolled_back` or `cancelled` outcome from the card. The record stays. On an update that is `not_returned` it is "stop waiting": the update is recorded as failed (`not_returned`) and the host is no longer held.

### `POST /api/updates` — update all

```jsonc
// request
{ "confirm": true }      // one at a time. "all_at_once" is not built
// 202
{ "runId": "run_…", "order": ["host_a", "host_c"], "skipped": [ { "hostId": "host_b", "reason": "worker_too_old", "byHand": "…" } ] }
```

`409 run_in_progress` while another run has not ended; `409 nothing_to_update` when no host is behind and able. Every host of a run is held in its turn (drained, then updated): idle hosts first, then by name. The next host begins only when the one before is `done`; a host that fails, is put back or does not come back stops the run and the rest are left on their version. A host that is ahead of the server is never part of a run.

### `GET /api/updates/plan`

What `POST /api/updates` would do, without doing it: the order, the skipped hosts with reasons. The dialog shows it before the confirmation.

### `POST /api/updates/:runId/cancel`

Stops the run: the host being updated is cancelled if it can still be; the rest are not begun.

### Snapshot

```jsonc
"server": { "version": "0.9.0" },
"hosts": [ {
  "worker": {
    "version": "0.8.0", "match": false, "supported": true,           // as today
    "relation": "behind" | "same" | "ahead" | "unknown",
    "selfUpdate": { "able": false, "reason": "worker_too_old", "message": "This worker cannot update itself (it is older than 0.8.0).",
                    "byHand": "<the setup line without a code, for this host's operating system>" },
    "install": { "layout": "managed", "service": "managed" } | null,
    "update": {
      "id": "upd_…", "fromVersion": "0.8.0", "targetVersion": "0.9.0", "requestedBy": "<operator>", "requestedAt": 0,
      "state": "requested" | "preparing" | "waiting" | "applying" | "not_returned" | "done" | "failed" | "rolled_back" | "cancelled",
      "phase": "fetching" | "verifying" | "installing" | "restarting" | null,
      "since": 0, "code": null, "message": null, "advice": null,       // advice: what to look at on a host that did not come back
      "hold": false, "runners": 2,
      "waitingFor": [ { "runnerName": "rm-…", "jobUrl": "…" } ],     // those of the runners that have a job
      "returnBy": null, "canCancel": true, "canHold": true, "canDismiss": false, "runId": null
    } | null
  }
} ],
"updateRun": { "id": "run_…", "mode": "one_at_a_time", "state": "running" | "done" | "stopped" | "cancelled",
               "current": "host_a", "done": [], "pending": ["host_c"], "skipped": [ … ],
               "stoppedBy": { "hostId": "host_a", "message": "…" } } | null
```

While a host's update holds it (`waiting` with `hold`, `applying`, `not_returned`), each of its offerings shows "held for an update" as the reason nothing starts — beside, and never in place of, the operator's own desired state.

### Dashboard

*As built:* the row of the Hosts list has the worker's version with a chip (`behind`, `ahead`, `too old`) and, in its attention column, what an update is doing (`fetching`, `waits for 2 runners`, `restarting`, `did not come back`, `update failed`). Opened, the host has a "Worker" section with the button, the confirmation ("Update when idle" / "Drain, then update" when it has runners), the progress, and the outcome. "Update all that are behind" is beside "Pair a runner host"; its dialog shows the plan first. There is no mode to choose: one at a time only.

- **HostCard**: worker version beside the server's; "Update to 0.9.0" / "Change to 0.9.0" with a confirmation that says what will happen and that running jobs finish first; each state with its time; "waiting for <job>" with a link; Cancel; a failed or rolled-back outcome with its cause until dismissed; for a host that cannot update, the reason and the command, with Copy.
- **UpdateAllDialog**: the plan (order, skipped with reasons), the mode with "one at a time" chosen, the sentence for "all at once" ("the pool may stop serving until the hosts are back"), the confirmation.
- **Update run banner**: where it is, what stopped it.

### Events and evidence

`host_events` gains `update_requested`, `update_prepared`, `update_waiting`, `update_applying`, `update_done`, `update_failed`, `update_rolled_back`, `update_cancelled`, `update_not_returned`, each with the update's identifier, versions, cause and — replaced in redacted exports — the operator. The evidence export lists a host's updates.

## Increment C

### `PUT /api/hosts/:hostId` — gains `runnerImage`

```jsonc
{ "runnerImage": "ghcr.io/<owner>/<image>:<tag>" }     // null: use the pool's default
```

`409 not_drained` unless every offering of that host is drained. `400 invalid_image` by `isValidImageRef`. An image equal to the default is stored as none. On change: the host's `image`, `architecture` and `too_many_failures` holds are released and the image is verified on that host before anything starts (unchanged machinery).

### `PUT /api/settings` — `runnerImage` (the default)

Now `409 not_drained` naming only the hosts that **use the default** and are not drained.

### `PUT /api/hosts/:hostId/settings` — maximum and per-runner limits

```jsonc
// request
{ "maxRunners": 2, "cpus": 2, "memoryBytes": 7247757312 }      // cpus, memoryBytes: null for none
// 202
{ "requestId": "set_…", "state": "pending" }
```

| Status | `error` | When |
| --- | --- | --- |
| 400 | `invalid_request` | out of range (`maxRunners` 1–8; the existing bounds of `shared/resources.ts`) |
| 409 | `exceeds_measurement` | `maxRunners × cpus` exceeds the processors last reported, or `cpus`/`memoryBytes` exceed them for one runner, or `maxRunners × memoryBytes` exceeds memory less the reserve; `message` has the figures |
| 409 | `remote_settings_off` | the host does not accept settings from the dashboard; `message` has the command for the machine |
| 409 | `no_resource_report` | the worker is too old to report what it has |
| 409 | `out_of_contact` | |
| 409 | `request_pending` | an earlier request has not been answered |

The rule is `fitsMeasurement` of `shared/proposal.ts`, the same function on the server (against the last report) and on the host (against its own measurement, which is the one that counts): runners × processors each ≤ processors measured; runners × memory each ≤ memory measured less the reserve. It is stricter than what `running-man-worker resources` accepts when typed on the machine, where memory limits may together exceed the engine's (said as a note since 0.5.1): at the machine its owner may overcommit; from the dashboard nobody may.

### `POST /api/pairing` — gains `extraLabels`, `runnerImage`

Validated as on a host (008 FR-072; `isValidImageRef`), stored with the code, applied when it is redeemed.

### Snapshot

```jsonc
"settings": { "runnerImage": "…" },
"hosts": [ {
  "runnerImage": { "value": "…", "source": "default" | "host" },
  "resources": { "cpus": 4, "memoryBytes": 8201367552, "reportedAt": 0 } | null,
  "proposal": { "maxRunners": 1, "cpus": 4, "memoryBytes": 7247757312, "warning": null } | null,
  "maximum": { "value": 1, "setOn": "host", "known": true, "changeableHere": true },     // changeableHere: remote settings on, worker new enough
  "settingsRequest": { "id": "set_…", "requested": { … }, "by": "<operator>", "at": 0,
                       "state": "pending" | "applied" | "refused" | "superseded", "message": null } | null,
  "attention": [ { "code": "out_of_contact", "message": "Out of contact since 14:02", "severity": 1 } ]
} ],
"fleet": { "attentionCount": 2 }
```

`maximum.setOn` stays `"host"`: the value lives on the host; the dashboard asks.

### Dashboard

- **FleetTable** (two or more hosts): the columns of research R9; "Only those that need attention"; a row leads to its card.
- **HostCard**: measured processors and memory with their time; the limits in force; the proposal with "Use this"; the form for maximum, processors and memory; a pending or refused request with its message; where the dashboard cannot change them, why and the command; the image in use, whether the default or the host's own, and its form (while drained); hardening and the process limit, read-only, with "changed on the host".
- **PairDialog**: extra labels; a runner image (empty: the pool's default).

### Attention codes (in order of severity)

`out_of_contact`, `update_not_returned`, `held` (with the hold's own code), `update_rolled_back`, `update_failed`, `version_behind`, `version_ahead`, `cannot_self_update`, `setting_refused`, `limits_not_carried`, `runners_not_isolated`, `inventory_unknown`.
