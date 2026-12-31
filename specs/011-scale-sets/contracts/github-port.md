# Contract: What the Server Asks of GitHub for Scale Sets (additions to 0.8.1's `GitHubPort`)

Additions only. Every call of `specs/010-several-repositories/contracts/github-port.md` stays as it is and keeps serving targets in registration mode. Sources are in [research.md](../research.md) R1, with file and line; **[S]** is `actions/scaleset` at commit `8acc0ce`.

**The port itself is unchanged by the re-plan of 2026-12-30** (research.md R22, R23): it carried both ways a job can arrive already. What changed is how it is used, and three things a caller must know — "As reported by the live runs" below.

## Principles

1. **One implementation, behind the port.** `src/github/scale-sets.ts` implements `ScaleSetPort` with `fetch`; `src/github/fake.ts` implements the same interface in memory. Nothing in `src/core/` builds a URL or reads a header.
2. **Credentials stay in the process.** The installation token comes from the existing `CredentialStore`. The registration token, the admin token and the queue token are held in memory only, per place and per session, never written to the database, a log, an event or the evidence export.
3. **The one-job configuration** is returned to the caller of `generateScaleSetJitConfig` and to nobody else; it is never logged and never part of an error.
4. **A failure is an answer.** Every call returns `ScaleSetResult<T>`: `{ ok: true, value }` or a refusal `{ ok: false, failure, status, activityId?, requestId?, retryAfterMs?, typeName? }`. The failures are those of `GitHubResult` and two more: `conflict`, and `unexpected` (an answer that could not be read as what the call returns: wrong status, wrong envelope, a body that is not the type). No call throws, `removeScaleSetRunner` included; a refusal permits nothing.
5. **No call can widen a boundary.** There is no call that moves a scale set to another runner group after creation, and none that touches a scale set whose id Running Man did not record.
6. **Numbers that may exceed 2^53 are strings**: `requestId`, `runId`.

## Types

```ts
/** Where a scale set lives: the same `Place` 0.7.0 uses — an organization (with its runner group) or a repository — with the installation that answers for it. */
type ScaleSetPlace = Place & { installationId: number };

interface ScaleSetInfo {
  id: number;
  name: string;
  runnerGroupId: number;
  runnerGroupName: string | null;
  /** Names only; every label is sent with type "System". */
  labels: string[];
  disableUpdate: boolean;
  createdOn: string | null;
}

interface ScaleSetStatistics {
  available: number;   // totalAvailableJobs
  acquired: number;    // totalAcquiredJobs
  assigned: number;    // totalAssignedJobs
  running: number;     // totalRunningJobs
  registered: number;  // totalRegisteredRunners
  busy: number;        // totalBusyRunners
  idle: number;        // totalIdleRunners
}

/** Held in memory by the session's owner. Never stored except `sessionId`. */
interface ScaleSetSession {
  sessionId: string;
  scaleSetId: number;
  /** `null` when GitHub sent none: the Go type holds a pointer (`types.go`). */
  statistics: ScaleSetStatistics | null;
  /** Opaque to core: the queue URL and token live inside the port. */
  handle: symbol;
}

interface JobMessageBase {
  requestId: string;          // runnerRequestId, decimal digits
  ownerName: string;
  repositoryName: string;
  jobId: string;
  workflowRef: string;
  displayName: string;
  runId: string;              // workflowRunId, decimal digits
  eventName: string;
  requestLabels: string[];
  queuedAt: number | null;    // queueTime; null for Go's zero time
  assignedAt: number | null;  // scaleSetAssignTime
  runnerAssignedAt: number | null;
  finishedAt: number | null;
}
type JobMessage =
  | (JobMessageBase & { type: "available" })
  | (JobMessageBase & { type: "assigned" })
  | (JobMessageBase & { type: "started"; runnerId: number; runnerName: string })
  | (JobMessageBase & { type: "completed"; runnerId: number; runnerName: string; result: string });

interface ScaleSetMessage {
  messageId: number;
  /** `null` when the message carried none (a pointer in the Go type). */
  statistics: ScaleSetStatistics | null;
  jobs: JobMessage[];
  /** How many entries of the body had a type this release does not know. */
  skipped: number;
}

type ScaleSetFailure = GitHubFailure | "conflict" | "unexpected";
```

## `ScaleSetPort`

| Call | Wire ([research.md](../research.md) R1) | Notes |
| --- | --- | --- |
| `connect(place, { fresh? })` → `{ expiresAt }` | the credential exchange below | Makes (or, with `fresh`, repeats) the exchange without any other call. The spike uses it; the session loop need not. |
| `findRunnerGroupId(place, groupName)` → `number \| null` | `GET {svc}/_apis/runtime/runnergroups/?groupName=…` | Organization only. Only an entry whose name is exactly the one asked counts (the exact match is ours; [S] takes the single entry returned and treats none as an error). More than one match is `conflict`. Compared with the REST group id the target recorded; a difference refuses the scale set. |
| `findScaleSet(place, runnerGroupId, name)` → `ScaleSetInfo \| null` | `GET {svc}/_apis/runtime/runnerscalesets?runnerGroupId=…&name=…` | Only to find whether a name is taken. A set found this way is never adopted. |
| `getScaleSet(place, id)` → `ScaleSetInfo \| null` | `GET {svc}/_apis/runtime/runnerscalesets/{id}` | JSON `null` is "gone". |
| `createScaleSet(place, { name, runnerGroupId })` → `ScaleSetInfo` | `POST {svc}/_apis/runtime/runnerscalesets` body `{ "name", "runnerGroupId", "labels": [{ "type": "System", "name": <name> }], "RunnerSetting": { "disableUpdate": true }, "createdOn": "0001-01-01T00:00:00Z" }` | The only label is the name. `createdOn` with Go's zero time is what [S] sends (`types.go`: the field has no `omitempty` that a `time.Time` honours); it is sent until L-03 shows the service does not mind its absence. The spike alone may pass further `labels` (L-10). For a repository place `runnerGroupId` is 1 (the default group). |
| `deleteScaleSet(place, id)` | `DELETE {svc}/_apis/runtime/runnerscalesets/{id}` → `204` | Already gone counts as done. |
| `openSession(place, scaleSetId, owner)` → `ScaleSetSession` | `POST {svc}/_apis/runtime/runnerscalesets/{id}/sessions` body `{ "sessionId": "00000000-0000-0000-0000-000000000000", "ownerName" }` → `200` | The nil `sessionId` is what [S] sends (a UUID is an array, which `omitempty` never omits); sent until L-03 shows otherwise. `409` → `conflict`. |
| `abandonSession(session)` | none | Forgets the queue URL and token without telling GitHub: what a crash does. The spike uses it (L-14). |
| `closeSession(place, scaleSetId, sessionId)` | `DELETE {svc}/_apis/runtime/runnerscalesets/{id}/sessions/{sessionId}` → `204` | Needs only the admin token, so a session remembered from before a crash can be closed. Gone counts as done. |
| `nextMessage(session, { lastMessageId, maxCapacity, signal, freshConnection? })` → `ScaleSetMessage \| null` | `GET {messageQueueUrl}[lastMessageId=n added when n>0; the whole query is then written again, sorted by name, as Go's `url.Values.Encode` does]`, `Accept: application/json; api-version=6.0-preview`, `Authorization: Bearer <queue token>`, `X-ScaleSetMaxCapacity: n` → `200` message · `202` null | Limit 2 minutes per attempt. `401` → refresh the session (`PATCH …/sessions/{sessionId}`, no body) and repeat once, inside the port. |
| `acknowledge(session, messageId)` | `DELETE {messageQueueUrl path}/{messageId}{the queue URL's own query, kept}`, `Content-Type: application/json`, `Authorization: Bearer <queue token>` → `204` | Not cancellable by shutdown. `401` handled as above. |
| `acquireJobs(session, requestIds: string[])` → `string[]` | `POST {svc}/_apis/runtime/runnerscalesets/{id}/acquirejobs` body `[id, id, …]` written from the digit strings, `Authorization: Bearer <queue token>` → `200` `{ "count", "value" }` | Returns the ids GitHub says were acquired. Acquiring twice is safe. |
| `generateScaleSetJitConfig(place, scaleSetId, { name })` → `JitRegistration` | `POST {svc}/_apis/runtime/runnerscalesets/{id}/generatejitconfig` body `{ "name", "workFolder": "_work" }` → `200` `{ "runner": { "id", "name", "runnerScaleSetId" }, "encodedJITConfig" }` | Same result type as today's `generateJitConfig`. `AgentExistsException` → `conflict`. |
| `getScaleSetRunner(place, runnerId)` → `{ id, name, scaleSetId } \| null` | `GET {svc}/_apis/distributedtask/pools/0/agents/{id}` | Existence only; no status is returned. |
| `findScaleSetRunner(place, name)` → `{ id, name, scaleSetId } \| null` | `GET {svc}/_apis/distributedtask/pools/0/agents?agentName=…` | Exact name only. For removing a registration whose id was not recorded. |
| `removeScaleSetRunner(place, runnerId)` → `"removed" \| "busy"` | `DELETE {svc}/_apis/distributedtask/pools/0/agents/{id}` → `204` | `JobStillRunningException` → `"busy"`; gone counts as removed. Anything else is a refusal and permits nothing. |

`{svc}` is the Actions service base URL returned by the credential exchange; every `{svc}` request carries `?api-version=6.0-preview`, `Content-Type: application/json`, `Authorization: Bearer <admin token>` (except `acquireJobs`) and the `User-Agent` below. Query parameters are written sorted by name, as [S] writes them.

## As reported by the live runs (2026-12-29, 2026-12-30; REPORTED by the operator, not verified by us)

| Field or call | Reported | What a caller does |
| --- | --- | --- |
| `requestId` of a job message | **0** for a job that arrives assigned | Keys nothing on it. It is passed to `acquireJobs` for an announced job and used for nothing else. |
| `jobId` of a job message | A string of **36 characters**; **not** the REST job id | It is the key of the server's own job record. The REST job is found with the existing `findJobsForRunners(place, [runner name], [run id])`: one REST request. |
| `runId` | 11 digits | Kept as a digit string in the port's types (principle 6); it is passed to `findJobsForRunners` as a number, which holds it exactly at this size (research.md R19, item 9). |
| `acquireJobs` | **Never needed**: 0 calls in a run that ended with a finished job | Called only for the request id of a `JobAvailable`, at once. Never for a job that arrived assigned. |
| `nextMessage`'s `maxCapacity` | Not measured (L-06) | It is the only gate on what a scale set is given. A caller that changes it ends the held poll through `signal` and polls again. |
| A runner from `generateScaleSetJitConfig` | **Is in the organization's REST runner list** | The existing `listRunners` sees it. Its registration is removed with `removeScaleSetRunner` and **never** with the REST `removeRunner`. Whether `runner.id` here equals the REST runner's id was not reported: matching is by name until it is. |

## The credential exchange (inside the port, per place)

1. Installation token: the existing `CredentialStore` (`POST /app/installations/{id}/access_tokens`).
2. `POST https://api.github.com/orgs/{org}/actions/runners/registration-token` or `/repos/{owner}/{repo}/actions/runners/registration-token`, `Authorization: Bearer <installation token>`, `Content-Type: application/vnd.github.v3+json`, no `Accept`, no body → `201` `{ token, expires_at }`.
3. `POST https://api.github.com/actions/runner-registration`, `Authorization: RemoteAuth <registration token>`, `Content-Type: application/json`, body `{ "url": "https://github.com/{org}" | "https://github.com/{owner}/{repo}", "runner_event": "register" }` followed by a line feed (Go's `Encoder.Encode`) → `{ url, token }`. Retried on `401`/`403` up to 4 times: a new registration token is not always usable at once.
4. The admin token's expiry is the `exp` claim of the JWT, read without verifying. The exchange is repeated when fewer than 60 seconds remain, and once on any `401` from `{svc}`. **The repeat on `401` is ours**: [S] repeats the exchange only before the expiry (`client.go`), never on a `401`.

One exchange serves every scale set of a place. Steps 2 and 3 are counted against the installation's request budget as two requests.

## `User-Agent`

`{"system":"running-man","version":"<release>","commit_sha":"","scale_set_id":<id or 0>,"subsystem":"server","build_version":"","build_commit_sha":"","kind":"scaleset"}` — the shape [S] sends (`client.go:181-193`, `326-331`). The spike (L-03) records whether a plain product token is accepted; until then this shape is sent.

## Decoding

- Strip a leading UTF-8 byte order mark before parsing any body.
- A message is `{ messageId, messageType: "RunnerScaleSetJobMessages", body, statistics }`; `body` is a **string** holding a JSON array. Any other `messageType` is a failure of that poll (not acknowledged). An unknown job `messageType` inside the array is skipped and counted.
- `runnerRequestId` and `workflowRunId` are read as digit strings by `parseBigIds` (pure, tested with values above 2^53); everything else by `JSON.parse`.
- Times are RFC 3339; a year below 1970 (Go's zero time) is `null`.
- An error body is `{ typeName, message }` or plain text. The message is kept, scrubbed, for the operator; the body is never logged whole.

## Failures

| Seen | Means |
| --- | --- |
| `401` from `{svc}` after one fresh exchange | `not_permitted` |
| `403` without a rate-limit sign, `404` | `not_permitted` / `gone` as today |
| `409` | `conflict` |
| `429`, or `403` with `Retry-After`, `X-RateLimit-Remaining: 0` or a "secondary rate" message | `rate_limited`, with the delay |
| Transport error, `5xx` except `501`, a poll that ran out of its 2 minutes | `unreachable`; retried up to 4 times, 1 s to 30 s with jitter, inside the port for every call but `nextMessage`, whose retry belongs to the session loop (a choice of ours: [S] retries the poll inside its client like any other call) |
| A status the call does not expect, a wrong envelope, a body that cannot be read | `unexpected`; nothing of the body is kept but its type name |

`ActivityId` and `X-GitHub-Request-Id` of a failed response are kept on the refusal for the operator to quote.

## Requests (what the design may spend)

| | Host | Per |
| --- | --- | --- |
| Credential exchange (2 requests) | REST | place, per admin-token lifetime |
| Runner group read (existing) | REST | organization, every 60 s and before each registration |
| Long poll | Actions service | scale set, about one every 50 s when idle |
| Acknowledge | Actions service | message |
| Configuration | Actions service | runner started |
| Acquire | Actions service | announced job only (none seen on github.com) |
| Finding the REST job by the runner's name within its run (existing call) | REST | job, once |
| A poll renewed because the capacity changed | Actions service | change of capacity, at most one a second per scale set |
| Scale set read | Actions service | scale set, every 60 s and before each registration |

## `FakeGitHub` (required behaviour)

Built as `src/github/fake-actions.ts`: a stand-in that speaks the wire (it answers `Request`s, in memory or on a local socket), with `FakeGitHub` implementing `ScaleSetPort` by running the real port over it, so that every simulated call passes through the same builders and decoders as a live one.

Models, per place: the exchange (a refusable registration token; an admin token with a settable lifetime); runner groups with the ids the REST fake already has, or deliberately different ones; scale sets with unique names per group; at most one session per scale set (`conflict` on a second) with a settable expiry; a message queue with ids, redelivery until acknowledged, at most 50 job messages per message, a queue token that can be expired; jobs that arrive assigned (the default, as the live runs reported) or announced, and move assigned → started → completed, with an assignment taken back and given again when no runner comes; for increment B also: a settable time before each take-back and a settable end after the third (waits, or fails), a settable delay before a raised capacity is acted on, and whether jobs that waited through a gap without a session are assigned when one opens (both answers), so that every unmeasured behaviour of GitHub is a knob and no test rests on one guess; acquisition refused for jobs outside the group's repositories; a capacity header that bounds assignment; one-job configurations that register a runner, refuse a duplicate name, and are consumed by one job; removal refused while busy; request ids above 2^53; a leading byte order mark; every request logged for the budget and "nothing was written" tests.

## What is never sent

A scale set with a label other than its name; a `runnerGroupId` other than the recorded group's; an update that changes a scale set's group; anything to a scale set Running Man did not create; any call for a repository that is not private.
