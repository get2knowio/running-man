# Contract: Worker API — changes for recovery

Extends [002's worker API](../../002-first-arm64-job/contracts/worker-api.md) and [003's changes](../../003-mac-capacity-control/contracts/worker-api.md). Path prefix (`/worker/v1`), bearer authentication, `pair`, `claim` and the events endpoint are unchanged unless listed. JSON in, JSON out; body limit 16 KiB, except `reconcile` and its `result`, which allow 64 KiB (the journal holds up to 200 entries). Nothing here ever carries a launch configuration.

## Authentication after revocation

A request with the token of a revoked host gets `401 {"error":"unauthorized"}` exactly as an unknown token does (no information is given to the caller), and is recorded as `worker_revoked_token`. This applies to every endpoint below and to `claim`.

## `POST /worker/v1/poll` — changes

Request adds one field to 003's body:

| Field | Meaning | Server behaviour |
| --- | --- | --- |
| `sessionId` | Random, at least 128 bits, generated when the worker process starts | If it differs from the session of the last completed reconciliation, or the host's `reconcile_state` is `required`, the answer is `resync` |

Response adds two commands:

- `200 { "command": "resync" }` — reconcile now (below). Sent alone: while a reconciliation is required, no other command is derived. A worker that does not know it (older than 0.4.0) receives nothing else, and so starts nothing.
- `200 { "command": "check", "imageRef": "…" }` — run every native-ARM64 check for this image and post the facts to `/worker/v1/checks`. Sent after a completed reconciliation, after the configured image changes, and after **Retry now**. Re-sent after 30 s while no result has arrived.

Order when several apply (extends 003's): `resync` → `stop` → `retire` → `cleanup` → `check` → `start`.

`start` is additionally withheld while the launch gate is closed ([data-model.md](../data-model.md) "Launch gate") or a hold is set.

## `POST /worker/v1/reconcile`

The Mac says what it actually has; the server answers what to keep and what to remove. Called at every start of `run`, after the Mac notices it was asleep, after contact returns following at least 60 s without it, when the container engine stops or returns, and on `resync`.

Request:

```json
{
  "workerVersion": "0.4.0",
  "sessionId": "…",
  "cause": "wake",
  "gapMs": 1800000,
  "maxRunners": 2,
  "host":   { "hwOptionalArm64": "1", "unameM": "arm64", "procTranslated": "0", "processArch": "arm64", "chip": "Apple M2" },
  "engine": { "facts": { "contextName": "desktop-linux", "endpoint": "unix:///…", "dockerHostEnv": null, "osType": "linux", "architecture": "aarch64", "serverVersion": "29.1.0" }, "errors": [] },
  "inventoryOk": true,
  "containers": [
    { "runnerId": "rnr_…", "containerId": "3f2a…", "state": "running", "hostLabel": "host_…" },
    { "runnerId": "rnr_…", "containerId": "9b1c…", "state": "exited", "exitCode": 137, "hostLabel": null }
  ],
  "networks": [ { "runnerId": "rnr_…", "networkId": "5d0e…" } ],
  "launching": [ "rnr_…" ],
  "journal": [ { "runnerId": "rnr_…", "event": { "type": "container_exited", "exitCode": 0 }, "at": 1766650000000 } ]
}
```

| Field | Meaning |
| --- | --- |
| `cause` | `start` · `wake` · `contact_restored` · `engine_restored` · `engine_stopped` · `server_requested`, as measured by the worker. Shown on the dashboard as "reported by the Mac" |
| `gapMs` | How long the worker measured itself asleep or out of contact; informational. Durations shown to the operator are computed from the server's clock |
| `host`, `engine` | Fresh measurements, the same objects as in `claim`. Re-evaluated by the server; a worker-computed verdict is not accepted |
| `inventoryOk` | Whether listing containers and networks succeeded. `false` → the server concludes nothing from absences |
| `containers`, `networks` | **Every** item on the Mac carrying the `running-man.runner` label, measured now. At most 64 entries each |
| `launching` | Runner ids the worker is, at this moment, between `start` and a running container for. Empty after a worker restart |
| `journal` | Outcomes not yet acknowledged, oldest first, each in the shape the events endpoint accepts. At most 200, and at most 24 KiB of them: the worker sends anything older through the events endpoint first. From noticing a sleep until this request is answered, outcomes travel only here, so that they are not applied without the cause |

Response `200`:

```json
{
  "reconciliationId": "rec_…",
  "state": "in_progress",
  "decisions": [
    { "runnerId": "rnr_…", "action": "keep",   "reason": "registered and running" },
    { "runnerId": "rnr_…", "action": "remove", "reason": "runner ended: withdrawn_while_offline" },
    { "runnerId": "rnr_…", "action": "leave",  "reason": "no record of this runner" }
  ],
  "cancelled": [ "rnr_…" ],
  "journalAccepted": 1
}
```

- One decision per runner id found in `containers` or `networks`, by the table in [ownership.md](./ownership.md). `keep` → leave it running and watch it; `remove` → remove that runner's containers and networks, found by label; `leave` → do nothing.
- `cancelled` → launches the worker must abandon if it still holds their `start`.
- A worker older than 0.4.0 is never given `start`, but is still given `stop`, `retire` and `cleanup`.
- `state` is `waiting_for_engine` when `inventoryOk` was `false`: the server concluded nothing from absences and waits for the Mac to list its containers.
- `state` is `waiting_for_github` when GitHub could not be listed: decisions that need GitHub are `keep` for now and the worker should expect another `resync`.
- Errors: `400 invalid_request`; `401`; `413 body_too_large`.

## `POST /worker/v1/reconcile/:id/result`

```json
{
  "removed": [ { "runnerId": "rnr_…", "removed": true }, { "runnerId": "rnr_…", "removed": false, "detail": "docker rm failed: …" } ],
  "inventoryOk": true,
  "containers": [ { "runnerId": "rnr_…", "containerId": "3f2a…", "state": "running", "hostLabel": "host_…" } ],
  "networks": []
}
```

- `204`. The reconciliation is **complete** when every `remove` is reported removed and every `keep` is still present; the launch gate can then open (after the preflight). A failed removal leaves that runner needing cleanup and holding its slot (003), and does not keep the gate closed.
- `409 superseded` — a newer reconciliation exists for this host, or this one is already complete; recorded as `reconcile_replayed`. The body is ignored. Also when a new one has become due since this one began (the server restarted, or contact was lost again); that is not recorded as a replay.
- `404 unknown_reconciliation`; `403 wrong_host`.

## `POST /worker/v1/checks`

Body: `{ "imageRef": "…", "verification": { …the measured-facts object of 002's claim… }, "trigger": "requested" | "image_changed", "isolation"?: { "result": "isolated" | "not_isolated" | "unknown", "observed": "…" } }`

- `isolation` (003 FR-036, revised): whether two runners on this Mac could reach each other over the network, as the worker's probe measured it with this check. Sent only when the checks passed, because the probe runs the verified image. Left out otherwise, and by workers that do not measure it. When present and well-formed it replaces the host's stored measurement; when absent or malformed the stored one is kept and the check is processed as usual. It is recorded and shown, and **decides nothing**: no capacity is limited, lowered or refused because of it, whatever its value and also when it was never sent.

- `204`. The server stores the facts on the host and evaluates them itself. A failure sets a hold immediately ([data-model.md](../data-model.md) `capacity.hold_*`); a pass may clear one.
- `trigger: "image_changed"` is sent unprompted when the worker sees a different image id behind the last checked reference.
- This endpoint never returns a launch configuration and a passing check is never accepted in place of the facts in a `claim`.

## `POST /worker/v1/runners/:id/claim` — changes

Additionally refused, with nothing usable in the response:

- `409 reconcile_required` — the host's reconciliation is not complete for this `sessionId` (the request body gains `sessionId`), or no preflight has passed since. The runner is failed with `launch_abandoned`; no GitHub call.
- If the host is revoked while GitHub is answering: the registration just created is withdrawn and the response is `401` (recorded as `claim_after_revoke`).

## `POST /worker/v1/runners/:id/events` — changes

- Accepts `container_exited` with `exitCode: null` ("the container was gone when I looked; exit unknown").
- Accepts an optional `at` (the Mac's time of the fact) on every body, kept as a detail; ordering and durations still use the server's arrival time.
- New body `{ "type": "adopted", "containerId": "…" }` — the worker re-attached to a kept container after restarting.
- A journal entry delivered inside `reconcile` is applied exactly as if it had arrived here.

## Ordering guarantees (additions to 002's three and 003's four)

8. After a server start, after a loss of contact, and for a new worker session, the server derives no `start` and accepts no `claim` until a reconciliation for that session has completed and a preflight made since has passed. A poll already being held when that becomes due is answered `resync`.
9. The server names a runner id in a `remove` decision, or in `stop` / `retire` / `cleanup`, only when the ownership rule holds for it.
10. The Mac removes nothing at start-up on its own initiative; it removes only what a decision or command names, found through the label.
11. An outcome the Mac has recorded is delivered eventually, however long contact is lost; it is removed from the journal only on a `2xx` or `4xx` answer.
12. From the moment a host is revoked, no response to it contains a launch configuration.
