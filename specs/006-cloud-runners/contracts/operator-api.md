# Contract: Operator API (additions)

Additions to the operator API of 002–004. All routes are under the existing operator authentication (forward-auth or session); the operator's identity for the change record is the signed-in identity (`session.userId`). Errors use the existing shape `{ error, message, ...extra }`. Money is in micro-dollars (integers); times in milliseconds.

## New — cloud switch

| Route | Purpose |
| --- | --- |
| `GET /api/cloud` | The full cloud view: access level and permission comparison; state with its reading time; pending request; switch-back time; destinations (no addresses' credentials, no secrets); availability; unserved jobs; jobs not routed by the switch; warnings; the limits text keys; the latest 50 change-record entries. |
| `POST /api/cloud/refresh` | Read the variable now (and each usage source, at most once a minute per source). Returns the view. |
| `PUT /api/cloud/switch` | Choose a destination or own runners. |
| `PUT /api/cloud/switch-back` | Set, change or clear the switch-back time. |
| `GET /api/cloud/events?before=<id>` | Older change-record entries, 50 a page. |
| `GET /api/cloud/evidence?since=<ms>&includeNames=0\|1` | Redacted export (data-model "Redacted evidence"). |

### `PUT /api/cloud/switch`

```json
{ "target": "own" | "<destination id>",
  "shownReadingAt": 1798300000000,
  "switchBack": { "afterMinutes": 240 } | { "at": 1798314400000 } | null,
  "confirm": ["architecture_changes", "architecture_unstated", "replaces_unrecognised", "over_budget"] }
```

- `switchBack` is required (may be `null`, meaning the operator chose "no automatic switch-back") when `target` is a destination; ignored for `own`.
- Order of checks, first failure wins:

| Check | Error |
| --- | --- |
| A repository is connected and the installation in use has write access to variables | `409 cloud_permission_missing` with the permission comparison |
| `target` is `own` or a live destination | `404 unknown_destination` |
| `switchBack` within 5 minutes to 30 days | `400 invalid_switch_back` |
| The variable, read now, equals what was read at `shownReadingAt` | `409 state_changed` with the new view (recorded as `switch_refused`) |
| Every confirmation that applies is present in `confirm` | `409 confirmation_required` with `needed: [...]` and their details (both architectures and which is declared; the unrecognised value; the budget reached) |
| GitHub accepts the write | `502 github_unavailable` — recorded as `switch_unconfirmed`; the view shows the last reading |

- On success: `200` with the view. The view shows the new state only if the read-back confirmed it; otherwise `pending` is set and the state is still the last reading.
- Never: a write without the preceding read; a write of anything but the destination's labels; any call that touches a job.

### `PUT /api/cloud/switch-back`

`{ "afterMinutes": n } | { "at": ms } | null`. `409 not_applicable` when the state is own runners. Recorded as `switch_back_time_set` / `_cleared`.

## New — destinations, budgets, usage sources

| Route | Purpose |
| --- | --- |
| `POST /api/cloud/destinations` | Create. Body: `name`, `kind`, `labels`, `declaredArch`, optional `rateMicrosPerMinute`, `budgetMicros`, `included: { kind, value }`, `usageSource`, `usageUrl`. |
| `PUT /api/cloud/destinations/:id` | Update the same fields. |
| `DELETE /api/cloud/destinations/:id` | Soft removal. |
| `PUT /api/cloud/destinations/:id/credential` | `{ "credential": "…" }` for an `http_json` source: tried once, then stored. `DELETE` removes it. |
| `POST /api/cloud/destinations/:id/readings` | Enter figures by hand (`manual`): `minutes`, `valueMicros`, optional `billedMicros`, `appliesAt`. |
| `PUT /api/cloud/budget` | `totalMicros \| null`, `thresholds`, `action`, `comparisonDestinationId \| null`. |
| `PUT /api/cloud/github-usage` | `{ "via": "none" \| "installation" \| "token", "token"?: "…", "confirmBroadToken"?: true, "excludedSkus"?: [...] }`. |
| `PUT /api/cloud/variable-name` | `{ "name": "…" }` — only while the state is own runners. |
| `GET /api/cloud/spend?period=YYYY-MM` | The spend view for a period (current by default; the previous 12 available): per destination the representing figure with basis, source, reading time and `old`; budget and allowance left; breakdowns or "not reported by this source"; the estimate beside it; the total with `includesEstimate` / `incomplete`; thresholds crossed; own-runner jobs, minutes, saving, rate, `completeSince`. |

Validation errors are `422 invalid_destination` / `invalid_budget` / `invalid_usage_source` with `field` and a reason, per the constraints in [data-model.md](../data-model.md). Specific refusals:

| Situation | Error |
| --- | --- |
| Removing, or changing the labels of, the destination GitHub currently holds | `409 destination_in_use` |
| A second `github_hosted` destination, or a ninth provider | `409 destination_limit` |
| Labels equal to the own-runner labels or to another destination's | `422 invalid_destination`, `field: labels`, reason `not_distinct` |
| `via: "installation"` when the installation in use is not an organization's | `422 invalid_usage_source`, reason `personal_account` |
| A token GitHub reports as able to do more than read, without `confirmBroadToken` | `409 confirmation_required`, `needed: ["broad_token"]`, with the scopes reported |
| A token or credential whose trial reading fails | `422 credential_rejected` with the failure class; nothing stored |
| A manual reading in the future or outside the current period | `422 invalid_reading` |

Every successful change writes one change-record entry. No route ever returns a credential, a token, or the stored encrypted form.

## New — GitHub App installations

| Route | Purpose |
| --- | --- |
| `GET /api/github/installations` | Every installation as GitHub lists it now — id, account, account kind, repository selection, suspended — with: `inUse`, `accepted`, and the permission comparison (`granted` / `approval_pending` / `not_requested` / `not_applicable` per permission, grouped). Also the App: slug, owning account and its kind, `createdPublic` (`true` / `false` / `null` = not known here), and the links: install on another account; the installation's settings page (from GitHub's own `html_url`); the App's settings (constructed, marked "address not confirmed"). `readAt` on the whole. |
| `POST /api/github/installations/:id/accept` | Mark a listed installation as the operator's. Recorded. |
| `GET /github-app/install` | Redirect to GitHub's installation page for the existing App with a fresh state value. |

## Changed

| Route | Change |
| --- | --- |
| `GET /api/state` (and the event stream) | The snapshot gains `cloud` (data-model "Dashboard snapshot") and `github.installations` (count, and whether any permission is pending). No secret. |
| `GET /api/github/repos` | Lists private repositories of every **accepted**, not suspended installation; each entry gains `installationId` and `account`. |
| `PUT /api/github/repo` | Body gains `installationId` (default: the installation in use) and optional `leaveVariable: true`. Refused with `409 cloud_switch_on` when the switch in the repository being left is not on own runners and `leaveVariable` is absent; refused with `409 cloud_state_unknown` when that cannot be read, with the same override. On success the installation in use becomes `installationId`, and all cloud readings of the previous repository are cleared. Existing conditions (pool drained; private; runner access) unchanged. |
| `GET /github-app/new` | The manifest requests `actions_variables: write` in addition. Accepts `owner=<organization>` to register the App under an organization. Stores `created_public` and `created_owner`. Re-create conditions unchanged. |
| `GET /github-app/installed` | No longer replaces an installation that is in use: it verifies the installation belongs to this App (as today), marks it accepted, and sets it in use only when none is. Redirects to Settings. |

## Not added (by decision)

- No route that cancels, re-runs or moves a job, or that writes anything to GitHub other than the switch variable.
- No route that returns a stored credential.
- No route that changes the App's permissions or visibility — GitHub has no interface for it; Settings links to GitHub instead.
- No route for organization variables, and none that suspends or deletes an installation.
- No inbound endpoint for usage figures: sources are pulled or entered.

## Guarantees

1. Every state and figure in every response carries the time of the reading it rests on.
2. `GET` routes never contact GitHub or a usage source on the caller's behalf except `GET /api/github/installations` and `GET /api/github/repos`; everything else is served from the last readings.
3. With no write access to variables, no route writes to GitHub and every route of 0.4.0 behaves as in 0.4.0.
4. A response that includes a figure worked out by Running Man marks it `basis: "estimate"` with the rate and minutes used.

## Corrections made during implementation

1. **There is no CSRF header in this application** and none was added: operator requests are authenticated by the proxy's identity header exactly as in 0.4.0. Nothing in this feature depends on one.
2. **Errors not listed above**: `422 installation_not_accepted` (a repository of an installation the operator has not accepted), `404 unknown_installation`, `404 unknown_destination`, `409 not_applicable` (a switch-back time while new jobs go to own runners, or before the switch was ever read). `destination_limit` is `409`, as the table says.
3. **`PUT /api/cloud/variable-name`** is refused with `409 cloud_switch_on` unless the last reading is own runners, and with `409 cloud_state_unknown` when the state cannot be told; it is allowed when the switch has never been read (nothing can be on that Running Man put there).
4. **`PUT /api/github/repo`** takes `installationId` only to choose a repository of another accepted installation, and `leaveVariable: true` to leave a repository whose switch is not on own runners (`409 cloud_switch_on` or `409 cloud_state_unknown` without it). Leaving a repository is done by choosing another; `repoId: null` is `400`.
5. **`PUT /api/cloud/github-usage`**: moving away from `token` removes the stored token. One change-record entry is written per request: `credential_saved` when a token was stored, otherwise `usage_source_changed`.
6. **`/github-app/installed`**: with `setup_action=update` and no state of ours (GitHub's return after a permission was approved) it redirects to `/settings?github_app_updated=1` and acts on nothing. A further installation of an existing App redirects to `/settings?github_app_installed=1`; it is listed and not used until accepted.
7. **`GET /api/cloud/evidence`** takes `since` (milliseconds) and `includeNames=1`.
8. **Confirmations of a switch** are named by the server: the first request answers `409 confirmation_required` with `needed` and `details`, and the dashboard asks for exactly those. The dashboard does not compute them itself.
