# Contract: Operator API — changes for capacity control

Extends [002's operator API](../../002-first-arm64-job/contracts/operator-api.md). Authentication, error shape (`{ "error": "<code>", "message": "<human text>" }`), the JSON content-type rule and every route not listed here are unchanged.

## New

| Method & path | Purpose | Success | Notable errors |
| --- | --- | --- | --- |
| `PUT /api/capacity` `{ enabled?: boolean, target?: number }` | Set desired state. The one request behind **Start**, **Resume**, **Drain** and the capacity control | `200 Snapshot` | `400 invalid_request` (neither field, or wrong types) · `422 invalid_target` (not a whole number 1–8) · `422 above_local_maximum { max }` · `409 host_not_paired` · `409 repo_not_selected` (only when `enabled: true`) |
| `GET /api/capacity/evidence?since=<ms>` | Redacted pool evidence for the two-slot test ([data-model.md](../data-model.md)); `host.runnerIsolation` is the Mac's latest measured result (`isolated`, `not_isolated`, `unknown`) or `null` | `200` JSON, `Content-Disposition: attachment` | `409 host_not_paired` |

### `PUT /api/capacity` semantics

| Dashboard action | Body |
| --- | --- |
| **Start** (pool never started) | `{ "enabled": true }` |
| Change capacity | `{ "target": n }` |
| **Drain** | `{ "enabled": false }` |
| **Resume** | `{ "enabled": true }` |

- **Declarative and idempotent**: the body states what should be true. Sending the same body again, or from another tab, returns `200` with the same snapshot, writes no event and changes nothing (FR-010).
- **Starts nothing itself**: the response never contains a newly created runner. Runners appear afterwards, through the snapshot stream, as the control step closes the gap.
- `target` is validated against the Mac's last reported local maximum (1 if it has never reported one). On `422 above_local_maximum` nothing is saved; `max` is the limit and the message says it is set on the Mac with `running-man-worker limit`.
- `target` is **not** validated against the measured isolation between runners (FR-036): any value up to the local maximum is accepted whether the Mac reported `isolated`, `not_isolated`, `unknown` or nothing. The snapshot carries `host.isolation`, from which the dashboard warns.
- `target` may be changed while drained; it changes what **Resume** restores (FR-007).
- `enabled: false` is accepted in every state, including while the Mac is offline or GitHub is unreachable (FR-011).
- `enabled: true` and `target` are accepted while the Mac is offline; the snapshot then reports status `offline` and nothing starts until contact resumes.
- `enabled: true` does not call GitHub. Lost repository access shows up as pool status `needs_action`, not as a refused request.
- Both fields may be sent together; `target` is applied first.
- A request that changes the desired state clears the launch back-off (FR-020). A request that changes nothing does not, so repeated clicks cannot cause repeated launch attempts. To retry at once, Drain and Resume.

## Changed

| Method & path | Change |
| --- | --- |
| `GET /api/state`, `GET /api/events` | Snapshot shape per [data-model.md](../data-model.md): `capacity`, `runners[]`, extended `host`; `activeRunner` removed |
| `PUT /api/github/repo`, `PUT /api/settings`, `DELETE /api/host` | `409 runner_active` is joined by `409 capacity_enabled` ("Drain the pool first"). Both must be clear: pool not enabled **and** no runner occupying a slot (FR-035). `DELETE /api/host` differs in two ways, both part of FR-035 or needed for it. It is also refused (`409 runner_active`) while the GitHub registration of any ended runner of this Mac is not confirmed removed, whether or not the Mac is in contact. And while the Mac is **out of contact**, ended runners whose container is unconfirmed do not block it (FR-035, user decision), because a lost Mac could otherwise never be replaced; the pool must still be not enabled, and every registration recorded as removed. A runner that has not ended always blocks it: the operator stops it, and it is given up after 2 minutes without contact. What can be left behind is therefore a container on that Mac without a registration, which can take no new job |
| `/github-app/new?recreate=1`, `/github-app/created` | Refused with `409 capacity_enabled` or `409 runner_active` while the pool is enabled or a runner has not ended. An unconfirmed container does not block replacing the App: a new App may be what it takes to remove a registration |
| `POST /api/pairing` (indirect) | Pairing a Mac also creates its `capacity` row: not enabled, target 1 |
| `GET /api/runners/:id` | Record gains start cause, retirement, process exit code, and `job: { known: false }` instead of `null` |
| `POST /api/runners/:id/cleanup` | Same contract; the request is now saved with the runner and survives a server restart |
| `POST /api/runners/:id/stop` | Unchanged contract (FR-034). While the pool is started the stopped runner's slot is refilled |

## When the repository can no longer be served (FR-042)

- `capacity.status` is `needs_action` while the pool is enabled, the Mac is in contact and GitHub's last answer was that the repository is not private, not reachable or not manageable. `capacity.sentence` and `capacity.hold.reason` state what happened, what to do, how many jobs may still finish, and any runner whose withdrawal GitHub has not confirmed. While the Mac is offline the status is `offline` and `hold.reason` still says it. `github.accessOk` is `false`; `null` (not known) withdraws nothing.
- `enabled` and `target` do not change. No request is needed to recover: the status clears, and runners start, when a check passes (at most about a minute after the repository is put right).
- `retireReason` can be `repository_untrusted` or `repository_renamed`. `recentChanges` can hold `access_lost` and `access_restored`.

## Removed

| Method & path | Replaced by |
| --- | --- |
| `POST /api/runners` (**Start one runner**, 002 FR-023) | `PUT /api/capacity { "enabled": true }` |

## Guarantees

- No response contains a GitHub token, a JIT config, a host token or the encrypted key (as in 002).
- No operator route creates a GitHub registration; registration still happens only inside a successful claim.
- There is no route that sets or overrides the Mac's local maximum (FR-012).
- The snapshot never reports `status: "drained"`, and never reports a runner's container as removed, unless the conditions in [research.md](../research.md) R6 were met by a report that arrived after the fact it confirms (FR-025).
