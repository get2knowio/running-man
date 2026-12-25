# Contract: Worker API — changes for capacity control

Extends [002's worker API](../../002-first-arm64-job/contracts/worker-api.md). Path prefix (`/worker/v1`), authentication, `pair`, `claim` and the ordering guarantees are unchanged. Every change is additive, so a 002 worker keeps working against this server at one slot.

## `POST /worker/v1/poll` — request

```json
{
  "workerVersion": "0.3.0",
  "maxRunners": 2,
  "inventoryOk": true,
  "runners": [
    { "runnerId": "rnr_…", "container": "running" },
    { "runnerId": "rnr_…", "container": "absent" }
  ],
  "engine": {
    "measuredAgoMs": 4000,
    "facts": { "contextName": "desktop-linux", "endpoint": "unix:///…", "dockerHostEnv": null, "osType": "linux", "architecture": "aarch64", "serverVersion": "29.1.0" },
    "errors": []
  }
}
```

| Field | Meaning | Server behaviour |
| --- | --- | --- |
| `maxRunners` | The Mac owner's local maximum, read from the Mac's own settings before this poll | Integer 1–8 is stored. Missing → treated as 1. Any other value → treated as 1 and logged. If lower than the saved capacity, the capacity is lowered in the same transaction (FR-015) |
| `inventoryOk` | Whether listing the Mac's runner containers succeeded for this poll | `false` or missing → the inventory is stored as not usable and confirms nothing |
| `runners` | Every runner the Mac knows of or found: `running` = a container with that runner's label exists; `absent` = a launch is in progress with no container yet, or was just removed. Measured with the container engine, not remembered. At most 32 entries | Stored with arrival time. Used to send `stop` for containers of ended runners, and as the Mac's half of the drain confirmation |
| `engine` | Measured engine facts (same object as in `claim`) with the age of the measurement; sent whenever re-measured, at most every 30 s | Stored; the server computes availability itself from the facts. A worker-computed verdict is not accepted |
| `active` | 002 field | Still accepted from a 002 worker and converted to a one-entry `runners` with `inventoryOk: false`. Such a worker can therefore run one slot but can never confirm a drain: the pool stays `draining` with the stated reason that the Mac's worker must be updated to confirm |

The body limit stays 16 KiB.

## `POST /worker/v1/poll` — response

One command per response, as in 002. New command:

- `200 { "command": "retire", "runnerId": "…" }` — the server has already withdrawn this runner's registration from GitHub. Remove its container **unless a job is executing in it**. Sent again after 10 s while the runner has not ended; repeating it is harmless. A worker that reports no `maxRunners` (002) does not know `retire` and is sent `stop` instead; GitHub has already let the registration go, so no new job can be on it.

Existing commands are unchanged in shape: `none`, `start`, `stop`, `cleanup`. What changes is where they come from: each is derived from saved runner state on every poll rather than from an in-memory queue, so a server restart loses none of them ([research.md](../research.md) R7).

Order when several apply: `stop` → `retire` → `cleanup` → `start`. Removing things comes before starting things.

`start` is sent only while the runners the server counts as occupying slots are within `min(target, maxRunners)`. The Mac still decides for itself (below).

## `POST /worker/v1/runners/:id/events` — new bodies

- `{ "type": "declined", "reason": "local_limit" }` — the Mac will not start this runner because it is at its local maximum. Sent **instead of** `claim`. Accepted only while the runner is `requested` or `verifying`; the runner fails with `local_limit` and **no GitHub call is made**. The Mac counts when it receives `start` and again just before `claim`; it also declines when its engine cannot list the containers already there.
- `{ "type": "retire_declined", "reason": "job_running" | "cannot_tell" }` — answer to `retire`: a job is executing in the container, or the Mac could not determine that none is. The server treats the runner as busy and lets it finish (FR-022).

Existing bodies are unchanged. `container_exited.exitCode` is now also stored on the runner as its process outcome.

## `POST /worker/v1/runners/:id/claim`

Per runner, as in 002, with one check added between verification and registration: the server asks GitHub about the repository itself (one `getRepo` per claim), because the pool launches on an access check that can be minutes old. No registration is requested, and the runner ends `failed` with nothing to clean up, on:

- `409 repo_not_private` — the repository is no longer private.
- `409 runner_access_missing` — the App can no longer see it, or the server's last check already found the repository not to be served.
- `409 repo_renamed` — it has a new name; the next runner uses it. The old name may belong to another repository.
- `502 github_unavailable` — GitHub did not answer.

Additionally refused with `410 launch_expired` when the runner was retired between `start` and `claim`, which includes withdrawal because the repository may no longer be served (FR-042) (as it already is when stopped).

## Ordering guarantees (additions to 002's three)

4. The server withdraws a runner's registration **before** asking the Mac to remove its container, for retirements. If GitHub refuses the withdrawal because a job is running, the Mac is never asked.
5. The Mac never removes a container on `retire` while it can see a job executing in it.
6. The server never treats the absence of a poll as a report. A drain is confirmed only by an inventory with `inventoryOk: true` that arrived after the last runner ended.
7. The Mac never runs more runner containers than its `maxRunners`, whatever commands it receives.
