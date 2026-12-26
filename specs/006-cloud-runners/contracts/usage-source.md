# Contract: Usage Sources

Where a destination's *reported* usage and spend come from. One port, three implementations, none specific to a provider (FR-001, FR-039; research R3, R5).

## The port (`src/usage/port.ts`)

```text
UsageSource.read(destination, period, now) →
    { ok: true,  reading: UsageReading }
  | { ok: false, failure: 'unreachable' | 'refused' | 'not_permitted' | 'malformed'
                        | 'inconsistent' | 'currency' | 'wrong_period' | 'too_large' }

UsageReading = {
  period:        'YYYY-MM',            // must equal the period asked for
  appliesAt:     milliseconds,         // when the figures applied
  minutes:       integer ≥ 0,
  valueMicros:   integer ≥ 0,          // listed value before any allowance
  billedMicros:  integer ≥ 0 | null,   // null = not reported
  coveredMicros: integer ≥ 0 | null,
  byCategory:    [{ name, minutes, valueMicros, billedMicros | null }] | null,
  byRepository:  [{ name, minutes, valueMicros }] | null,   // null = not reported by this source
  byWorkflow:    [{ name, minutes, valueMicros }] | null
}
```

A source never returns an estimate. A failure never becomes a reading of zero (FR-048). A source is never called more often than once a minute, and each destination's source is read at least once an hour (FR-045).

## `github_billing` — the GitHub-hosted destination

| | |
| --- | --- |
| Account | The owner of the connected repository; its kind (`Organization` / `User`) as GitHub reports the installation. |
| Credential | `cloud_settings.github_usage_via`: `none` (the source is not read at all — spend "unknown"), `installation` (organizations only), or `token` (supplied). |
| Request | Billing usage for the period's year and month ([github-port.md](./github-port.md)). |
| Counted | Items whose product is Actions and whose unit is minutes, minus categories the operator excluded. Uncounted categories are still listed, marked as not counted. |
| Mapping | `minutes` = Σ quantity · `valueMicros` = Σ gross amount · `billedMicros` = Σ net amount · `coveredMicros` = Σ discount amount · `byCategory` = per SKU · `byRepository` = per repository name · `byWorkflow` = `null` (GitHub's interface does not report it). |
| Rejected as `inconsistent` | An item whose gross − discount differs from net by more than one micro-dollar per item, or any negative figure. |
| Basis shown | reported — "GitHub billing, account `<name>`". |
| `appliesAt` | The time of the reading: GitHub's interface gives no "as of" time. |

A credential route is shown as working only after a reading through it has succeeded.

## `manual` — figures the operator enters

`POST /api/cloud/destinations/:id/readings` with minutes, value, optionally billed amount, and the time the figures applied to (not in the future, within the current period). Stored with basis **entered** and the operator's identity. The latest entry of a period represents the destination until a newer one is entered; it is marked old after 6 hours like any reading.

## `http_json` — a neutral format over `https`

The server makes `GET <usage_url>?period=YYYY-MM` with `Accept: application/json` and, when a credential is stored, `Authorization: Bearer <credential>`.

- `https` only; no redirect is followed; 20-second timeout; a body over 256 KB is `too_large`.
- Never the server itself or its own link: `localhost`, loopback, link-local, unspecified and multicast addresses are `refused`, as written (also when saving the destination) and as the name resolves just before the request. Private addresses are allowed: the document is produced on a machine of the operator's.
- The address is entered by the signed-in operator and by nobody else. The response body is parsed as data and never rendered as markup.
- Expected body (`shared/usage-format.ts`):

```json
{
  "format": "running-man-usage/1",
  "period": "2026-12",
  "as_of": "2026-12-26T18:00:00Z",
  "currency": "USD",
  "minutes": 1240,
  "value": 3.10,
  "billed": 0.00,
  "covered": 3.10,
  "by_category":   [{ "name": "4vcpu-arm", "minutes": 1240, "value": 3.10 }],
  "by_repository": [{ "name": "owner/repo", "minutes": 1240, "value": 3.10 }],
  "by_workflow":   [{ "name": "ci.yml", "minutes": 900, "value": 2.25 }]
}
```

| Field | Rule |
| --- | --- |
| `format` | exactly `running-man-usage/1`, else `malformed` |
| `period` | equals the period asked for, else `wrong_period` |
| `as_of` | a time not in the future (5 minutes' tolerance), else `malformed` |
| `currency` | exactly `USD`, else `currency` |
| `minutes` | integer ≥ 0 |
| `value` | number ≥ 0, at most 6 decimal places; converted to micro-dollars once |
| `billed`, `covered` | optional; same rule |
| `by_*` | optional; at most 200 entries each; names at most 200 characters; a breakdown whose values sum to more than `value` + 1 cent is `inconsistent` |
| anything else | ignored |

Basis shown: reported — "usage address of `<destination>`".

**What produces this document is not Running Man's concern**, and nothing that produces it ships with Running Man. The guide's Blacksmith example sketches a small script the operator would run on a machine of their own; it is marked **unverified** because no Blacksmith interface could be read when this was written (research R5).

## `none`

Nothing is read. The destination's spend is "unknown — not reported" and only the estimate is shown.

## The estimate (not a source)

Computed by `shared/spend.ts`, never stored as a reading: observed job minutes for the destination in the connected repository this period × the destination's declared rate. Always shown with the word "estimate", the rate, the minutes, and "connected repository only" (FR-040).

## Credentials

Both kinds — the supplied GitHub token and an `http_json` bearer — are: accepted only over the operator API; tried once before being kept; encrypted at rest with the method used for the App's key; never returned by any interface (the API reports only that one is configured, who saved it and when, and for a GitHub token what GitHub reported about its scopes); never logged; never in a change record or in evidence; removable at any time (FR-046, FR-047).
