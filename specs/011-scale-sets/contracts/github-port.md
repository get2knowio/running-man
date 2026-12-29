# Contract: What the Server Asks of GitHub for Scale Sets (additions to 0.8.1's `GitHubPort`)

Additions only. Every call of `specs/010-several-repositories/contracts/github-port.md` stays as it is and keeps serving targets in registration mode. Sources are in [research.md](../research.md) R1, with file and line; **[S]** is `actions/scaleset` at commit `8acc0ce`.

## Principles

1. **One implementation, behind the port.** `src/github/scale-sets.ts` implements `ScaleSetPort` with `fetch`; `src/github/fake.ts` implements the same interface in memory. Nothing in `src/core/` builds a URL or reads a header.
2. **Credentials stay in the process.** The installation token comes from the existing `CredentialStore`. The registration token, the admin token and the queue token are held in memory only, per place and per session, never written to the database, a log, an event or the evidence export.
3. **The one-job configuration** is returned to the caller of `generateScaleSetJitConfig` and to nobody else; it is never logged and never part of an error.
4. **A failure is an answer.** Calls return `GitHubResult<T>` as today, with one more failure, `conflict`.
5. **No call can widen a boundary.** There is no call that moves a scale set to another runner group after creation, and none that touches a scale set whose id Running Man did not record.
6. **Numbers that may exceed 2^53 are strings**: `requestId`, `runId`.

## Types

```ts
/** Where a scale set lives: the same `Place` 0.7.0 uses — an organization (with its runner group) or a repository. */
type ScaleSetPlace = Place;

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
  statistics: ScaleSetStatistics;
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
  statistics: ScaleSetStatistics;
  jobs: JobMessage[];
}

type ScaleSetFailure = GitHubFailure | "conflict";
```

## `ScaleSetPort`

| Call | Wire ([research.md](../research.md) R1) | Notes |
| --- | --- | --- |
| `findRunnerGroupId(place, groupName)` → `number \| null` | `GET {svc}/_apis/runtime/runnergroups/?groupName=…` | Organization only. More than one match is `conflict`. Compared with the REST group id the target recorded; a difference refuses the scale set. |
| `findScaleSet(place, runnerGroupId, name)` → `ScaleSetInfo \| null` | `GET {svc}/_apis/runtime/runnerscalesets?runnerGroupId=…&name=…` | Only to find whether a name is taken. A set found this way is never adopted. |
| `getScaleSet(place, id)` → `ScaleSetInfo \| null` | `GET {svc}/_apis/runtime/runnerscalesets/{id}` | JSON `null` is "gone". |
| `createScaleSet(place, { name, runnerGroupId })` → `ScaleSetInfo` | `POST {svc}/_apis/runtime/runnerscalesets` body `{ "name", "runnerGroupId", "labels": [{ "type": "System", "name": <name> }], "RunnerSetting": { "disableUpdate": true } }` | The only label is the name. For a repository place `runnerGroupId` is 1 (the default group). |
| `deleteScaleSet(place, id)` | `DELETE {svc}/_apis/runtime/runnerscalesets/{id}` → `204` | Already gone counts as done. |
| `openSession(place, scaleSetId, owner)` → `ScaleSetSession` | `POST {svc}/_apis/runtime/runnerscalesets/{id}/sessions` body `{ "ownerName" }` → `200` | `409` → `conflict`. |
| `closeSession(place, scaleSetId, sessionId)` | `DELETE {svc}/_apis/runtime/runnerscalesets/{id}/sessions/{sessionId}` → `204` | Needs only the admin token, so a session remembered from before a crash can be closed. Gone counts as done. |
| `nextMessage(session, { lastMessageId, maxCapacity, signal })` → `ScaleSetMessage \| null` | `GET {messageQueueUrl}[?lastMessageId=n when n>0]`, `Accept: application/json; api-version=6.0-preview`, `Authorization: Bearer <queue token>`, `X-ScaleSetMaxCapacity: n` → `200` message · `202` null | Limit 2 minutes per attempt. `401` → refresh the session (`PATCH …/sessions/{sessionId}`, no body) and repeat once, inside the port. |
| `acknowledge(session, messageId)` | `DELETE {messageQueueUrl path}/{messageId}` → `204` | Not cancellable by shutdown. `401` handled as above. |
| `acquireJobs(session, requestIds: string[])` → `string[]` | `POST {svc}/_apis/runtime/runnerscalesets/{id}/acquirejobs` body `[id, id, …]` written from the digit strings, `Authorization: Bearer <queue token>` → `200` `{ "count", "value" }` | Returns the ids GitHub says were acquired. Acquiring twice is safe. |
| `generateScaleSetJitConfig(place, scaleSetId, { name })` → `JitRegistration` | `POST {svc}/_apis/runtime/runnerscalesets/{id}/generatejitconfig` body `{ "name", "workFolder": "_work" }` → `200` `{ "runner": { "id", "name", "runnerScaleSetId" }, "encodedJITConfig" }` | Same result type as today's `generateJitConfig`. `AgentExistsException` → `conflict`. |
| `getScaleSetRunner(place, runnerId)` → `{ id, name, scaleSetId } \| null` | `GET {svc}/_apis/distributedtask/pools/0/agents/{id}` | Existence only; no status is returned. |
| `removeScaleSetRunner(place, runnerId)` → `"removed" \| "busy"` | `DELETE {svc}/_apis/distributedtask/pools/0/agents/{id}` → `204` | `JobStillRunningException` → `"busy"`; gone counts as removed. Anything else throws and permits nothing. |

`{svc}` is the Actions service base URL returned by the credential exchange; every `{svc}` request carries `?api-version=6.0-preview`, `Content-Type: application/json`, `Authorization: Bearer <admin token>` (except `acquireJobs`) and the `User-Agent` below.

## The credential exchange (inside the port, per place)

1. Installation token: the existing `CredentialStore` (`POST /app/installations/{id}/access_tokens`).
2. `POST https://api.github.com/orgs/{org}/actions/runners/registration-token` or `/repos/{owner}/{repo}/actions/runners/registration-token`, `Authorization: Bearer <installation token>` → `201` `{ token, expires_at }`.
3. `POST https://api.github.com/actions/runner-registration`, `Authorization: RemoteAuth <registration token>`, `Content-Type: application/json`, body `{ "url": "https://github.com/{org}" | "https://github.com/{owner}/{repo}", "runner_event": "register" }` → `{ url, token }`. Retried on `401`/`403` up to 4 times: a new registration token is not always usable at once.
4. The admin token's expiry is the `exp` claim of the JWT, read without verifying. The exchange is repeated when fewer than 60 seconds remain, and once on any `401` from `{svc}`.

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
| Transport error, `5xx` except `501`, a poll that ran out of its 2 minutes | `unreachable`; retried up to 4 times, 1 s to 30 s with jitter, inside the port for every call but `nextMessage`, whose retry belongs to the session loop |

`ActivityId` and `X-GitHub-Request-Id` of a failed response are kept on the refusal for the operator to quote.

## Requests (what the design may spend)

| | Host | Per |
| --- | --- | --- |
| Credential exchange (2 requests) | REST | place, per admin-token lifetime |
| Runner group read (existing) | REST | organization, every 60 s and before each registration |
| Long poll | Actions service | scale set, about one every 50 s when idle |
| Acknowledge | Actions service | message |
| Acquire, configuration | Actions service | granted job |
| Scale set read | Actions service | scale set, every 60 s and before each registration |

## `FakeGitHub` (required behaviour)

Models, per place: the exchange (a refusable registration token; an admin token with a settable lifetime); runner groups with the ids the REST fake already has, or deliberately different ones; scale sets with unique names per group; at most one session per scale set (`conflict` on a second) with a settable expiry; a message queue with ids, redelivery until acknowledged, at most 50 job messages per message, a queue token that can be expired; jobs that move available → acquired → assigned → started → completed; acquisition refused for jobs outside the group's repositories; a capacity header that bounds assignment; one-job configurations that register a runner, refuse a duplicate name, and are consumed by one job; removal refused while busy; request ids above 2^53; a leading byte order mark; every request logged for the budget and "nothing was written" tests.

## What is never sent

A scale set with a label other than its name; a `runnerGroupId` other than the recorded group's; an update that changes a scale set's group; anything to a scale set Running Man did not create; any call for a repository that is not private.
