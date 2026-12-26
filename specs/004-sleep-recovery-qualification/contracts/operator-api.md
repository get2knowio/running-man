# Contract: Operator API — changes for recovery and qualification

Extends [002's operator API](../../002-first-arm64-job/contracts/operator-api.md) and [003's changes](../../003-mac-capacity-control/contracts/operator-api.md). Authentication, error shape, the JSON content-type rule and every route not listed are unchanged. Environment variables are unchanged ([002 env.md](../../002-first-arm64-job/contracts/env.md)): this feature adds none.

## New

| Method & path | Purpose | Success | Notable errors |
| --- | --- | --- | --- |
| `POST /api/host/revoke` `{ confirm: true, confirmBusy?: boolean }` | **Revoke** the paired Mac at once, in any state | `200 Snapshot` | `400 confirm_required` (no `confirm: true`) · `409 confirm_busy_required { busy: [runnerName] }` (a job is running and `confirmBusy` is not `true`) · `409 host_not_paired` |
| `POST /api/capacity/retry` | **Retry now**: clear a hold and allow one launch attempt | `200 Snapshot` | `409 no_hold` · `409 host_not_paired` |
| `GET /api/evidence/qualification?since=<ms>&includeRepo=0|1` | Redacted records for a qualification run ([data-model.md](../data-model.md)) | `200` JSON, `Content-Disposition: attachment` | `409 host_not_paired` only when no host was ever paired |

### `POST /api/host/revoke` semantics

- Takes effect before the response is sent: the Mac's credential is refused from then on, the pool is set to not started, and every launch not yet claimed is cancelled without a GitHub call.
- Withdrawal of the Mac's own registrations starts immediately and is retried in the background; the response does not wait for GitHub. A registration GitHub reports as running a job is left, shown under `lastRevocation.outstanding`, and retried every minute.
- Accepted while the Mac is offline and while GitHub is unreachable.
- Not reversible. The Mac must be paired again; a new pairing starts not started with capacity 1 (003).
- Idempotent: revoking when no Mac is paired returns `409 host_not_paired` and changes nothing.
- Never reports a container on the Mac as removed.

### `POST /api/capacity/retry` semantics

- Clears the hold, resets the launch back-off, requests a fresh preflight, and allows exactly one launch attempt once the launch gate is open. If that attempt fails with a hold-class reason, the hold returns at once.
- Repeating it while the attempt is in flight changes nothing.
- Does not start a runner itself (003: no operator route does).

## Changed

| Method & path | Change |
| --- | --- |
| `GET /api/state`, `GET /api/events` | Snapshot additions per [data-model.md](../data-model.md): `versions`, `host.reconcile`, `host.lastCheck`, `host.isolation` (003 FR-036: `{ result, observed, at }` or `null`; shown as a warning next to the capacity control when more than one runner is wanted and the result is `not_isolated`, as a note when `unknown` or `null`), `capacity.hold` / `desired` / `confirmed` / `agreement`, `counts`, `contactEpisodes`, `unrecognised`, `lastRevocation`; pool statuses `reconciling` and `needs_action` |
| `PUT /api/capacity` (003) | Unchanged contract. Accepted in every contact state; while the Mac is offline or reconciling the snapshot's `agreement` is `unconfirmed`. A request that changes the desired state does **not** clear a hold (003 cleared the back-off this way); only **Retry now**, a relevant settings change, or the condition changing does |
| `PUT /api/settings`, `PUT /api/github/repo` | Changing the runner image or the repository clears a matching hold and requests a preflight |
| `DELETE /api/host` (**Unpair**) | Unchanged: 003's condition (drained and confirmed empty) still applies. The error message now points to **Revoke** for a Mac that cannot be drained |
| `GET /api/runners/:id` | Record gains `job.interrupted`, `lastConfirmedAt`, `adopted` |
| `GET /api/runners/:id/evidence`, `GET /api/capacity/evidence` | Unchanged; interrupted-job fields are included, links redacted as before |
| `POST /api/runners/:id/cleanup` | For a runner of a revoked host, retries the registration and answers with the steps to finish on the Mac (as 002 does for an unpaired host, `src/core/start.ts:127-133`) |

## Not added (by decision)

- No route re-runs, restarts or re-queues a job (spec FR-025). The dashboard links to GitHub.
- No route removes an unrecognised registration or container (spec FR-013).
- No route changes the Mac's power behaviour, its local maximum (003) or its service.

## Guarantees

- No response contains a GitHub token, a JIT config, a host token, a pairing code after its first display, or the encrypted key.
- Revocation needs no cooperation from the Mac.
- The snapshot never shows a runner's container as removed, or the pool as drained, for a host that is offline, reconciling or revoked, unless the Mac confirmed it after the fact (003 FR-025).
- `counts` never substitutes one side for another: when the latest GitHub listing or Mac inventory is missing or older than the last change it describes, that side is `null` and `agree` is `null`.
