# Research: Take Jobs Through Runner Scale Sets, With No Idle Runners

**Feature**: `011-scale-sets` · **Date**: 2026-12-29, revised 2026-12-30 · **Nothing in this document was tried against GitHub by its writers.** Every statement about GitHub is marked **CONFIRMED** (read in a primary source, named with file and line), **UNVERIFIED** (not found in a source; the live check that settles it and the fallback are given) or, since R22, **REPORTED** (told to us by the operator about a live run whose report file we have not read). "CONFIRMED" means *confirmed by reading the source*, never *observed*. R22 lists what the run of 2026-12-30 was reported to show, and **R25 what the full run of the same day was reported to show and what was changed for it**; R23 is increment B re-planned against it.

## Sources and how far each can be trusted

| Key | Source | Read as | Trust |
| --- | --- | --- | --- |
| **[S]** | `github.com/actions/scaleset`, commit `8acc0ce` (2026-12-25), cloned whole | GitHub's own Go client for the scale set API, MIT, "Public Preview" | What the client *sends and accepts* is certain. What the service *does* is known only where the client's comments or README say so. |
| **[A]** | `github.com/actions/actions-runner-controller`, commit `a8d2b33` (2026-12-29); depends on [S] `v0.5.0` (`go.mod:9`) | The reference user of [S] | Shows which calls a production user makes and in what order. |
| **[A93]** | The same repository at tag `gha-runner-scale-set-0.9.3` (`cmd/ghalistener/listener/listener.go`, `github/actions/client.go`), fetched from `raw.githubusercontent.com` | The listener before it moved into [S] | Used for one fact [S] no longer shows: the handling of 409 on session creation. |
| **[D]** | `github/docs`, branch `main`, files under `content/actions/…`, fetched from `raw.githubusercontent.com` on 2026-12-29 | GitHub's documentation sources | Normative for what GitHub promises; written for Actions Runner Controller (ARC), not for third-party clients. |
| **[RM]** | This repository at `main` (0.8.1, schema 9) | What exists | Certain. |

Not reachable: the `github/docs` repository through the GitHub API (refused for this session; the raw files were reachable, so nothing was lost but directory listings). `docs.github.com` was not tried. No REST reference for the scale set calls was found in [D]; **there is none that we have read**.

Line numbers of [S] refer to commit `8acc0ce`. Paths of [D] are relative to `content/actions/`.

---

# Part 1 — What GitHub's sources say

## R1 (a) — Every HTTP call

Two hosts are involved. **GitHub's REST API** (`api.github.com`) is used only to obtain credentials. Everything else goes to the **Actions service**, whose base URL is not fixed: it is returned by the token exchange.

### R1.1 Credentials: three steps from an App to an admin token — CONFIRMED [S]

| # | Call | Request | Response | Source |
| --- | --- | --- | --- | --- |
| 1 | `POST https://api.github.com/app/installations/{installation_id}/access_tokens` | `Authorization: Bearer <app JWT>`, `Content-Type: application/vnd.github+json`, no body | `201` `{ "token", "expires_at" }` | `client.go:993-1029`. Running Man already makes this call (`src/github/credentials.ts`). |
| 2 | `POST https://api.github.com/orgs/{org}/actions/runners/registration-token` (organization) · `/repos/{owner}/{repo}/actions/runners/registration-token` (repository) · `/enterprises/{e}/actions/runners/registration-token` (enterprise) | `Authorization: Bearer <installation token>`, `Content-Type: application/vnd.github.v3+json`, empty body | `201` `{ "token", "expires_at" }` | `client.go:936-985`, paths `client.go:1107-1124` |
| 3 | `POST https://api.github.com/actions/runner-registration` | `Authorization: RemoteAuth <registration token>`, `Content-Type: application/json`, body `{ "url": "<config URL>", "runner_event": "register" }` — the config URL is `https://github.com/{org}` or `https://github.com/{owner}/{repo}`, written without HTML escaping | `2xx` `{ "url": "<Actions service base URL>", "token": "<admin token, a JWT>" }` | `client.go:1037-1105` |

- The scope (organization, repository, enterprise) is read from the config URL's path: one segment is an organization, `enterprises/x` an enterprise, two segments a repository (`config.go:47-70`). The API host for `github.com` is `api.github.com` (`config.go:75-97`).
- Step 3 is retried on `401` and `403` as well as on the usual failures, because "a freshly minted registration token is not always usable immediately" (`client.go:1075-1078`).
- **Admin token lifetime**: not a constant in the client. The expiry is read from the JWT's `exp` claim without verifying the signature (`client.go:1132-1149`), and the three steps are repeated when the token is within 60 seconds of it (`client.go:1193-1207`, refresh `client.go:1151-1191`). **The lifetime itself is UNVERIFIED** (the design reads `exp` and needs no number; the spike records it — L-02).
- The registration token's lifetime is whatever `expires_at` says; the client does not reuse it (a new one per refresh).
- Every request carries a `User-Agent` that is a JSON object: `{"system","version","commit_sha","scale_set_id","subsystem","build_version","build_commit_sha","kind":"scaleset"}` (`client.go:181-193`, `326-331`, `common_client.go:466-474`). Whether the service requires that shape is **UNVERIFIED** (L-03; fallback: send exactly that shape with `system: "running-man"`).

### R1.2 Actions service calls with the admin token — CONFIRMED [S]

All of these: URL = `<service base URL>` joined with the path, **query `api-version=6.0-preview` added when absent** (`client.go:379-404`); headers `Content-Type: application/json`, `Authorization: Bearer <admin token>`, `User-Agent` as above (`client.go:349-370`). Paths: `_apis/runtime/runnerscalesets`, `_apis/runtime/runnergroups/`, `_apis/distributedtask/pools/0/agents` (`client.go:22-26`).

| Purpose | Method and path | Request | Success | Source |
| --- | --- | --- | --- | --- |
| Find a scale set by name in a group | `GET _apis/runtime/runnerscalesets?runnerGroupId={id}&name={name}` | — | `200` `{ "count", "value": [RunnerScaleSet] }`; count 0 = none, >1 is an error | `client.go:432-468` |
| List a group's scale sets | `GET _apis/runtime/runnerscalesets?runnerGroupId={id}` | — | `200` same shape | `client.go:471-500` |
| Get by id | `GET _apis/runtime/runnerscalesets/{id}` | — | `200` RunnerScaleSet, or JSON `null` | `client.go:502-524`, README:376 |
| Create | `POST _apis/runtime/runnerscalesets` | RunnerScaleSet: `name`, `runnerGroupId`, `labels: [{ "type": "System", "name" }]`, `RunnerSetting: { "disableUpdate": bool }` | `200` RunnerScaleSet with `id` | `client.go:614-648`; label defaults `client.go:592-611`; ARC sends `disableUpdate: true` ([A] `controllers/actions.github.com/autoscalingrunnerset_controller.go:1072-1079`) |
| Update | `PATCH _apis/runtime/runnerscalesets/{id}` | partial RunnerScaleSet (ARC sends only `runnerGroupId`, or only `name`) | `200` RunnerScaleSet | `client.go:651-684`; [A] same file `:1144`, `:1181` |
| Delete | `DELETE _apis/runtime/runnerscalesets/{id}` | — | `204` | `client.go:686-704` |
| Runner group by name | `GET _apis/runtime/runnergroups/?groupName={name}` | — | `200` `{ "count", "value": [{ "id", "name", "size", "isDefaultGroup" }] }` | `client.go:527-559`, `types.go:69-79` |
| List runner groups | `GET _apis/runtime/runnergroups/` | — | `200` same shape | `client.go:565-588` |
| One-job runner configuration | `POST _apis/runtime/runnerscalesets/{id}/generatejitconfig` | `{ "name", "workFolder" }` (ARC sends the name only: [A] `ephemeralrunner_controller.go:871-873`) | `200` `{ "runner": { "id", "name", "runnerScaleSetId" }, "encodedJITConfig" }` | `client.go:809-841`, `types.go:93-96`, `152-161` |
| Get runner | `GET _apis/distributedtask/pools/0/agents/{runnerId}` | — | `200` `{ "id", "name", "runnerScaleSetId" }` or `null` | `client.go:844-868` |
| Find runner by name | `GET _apis/distributedtask/pools/0/agents?agentName={name}` | — | `200` `{ "count", "value": [...] }` | `client.go:871-907` |
| Remove runner | `DELETE _apis/distributedtask/pools/0/agents/{runnerId}` | — | `204`; a busy runner answers `JobStillRunningException` | `client.go:910-929`, `errors.go:309-310` |

The RunnerScaleSet as returned: `id`, `name`, `runnerGroupId`, `runnerGroupName`, `labels`, `RunnerSetting`, `createdOn`, `runnerJitConfigUrl`, `statistics` (`types.go:81-91`).

Details a reimplementation must copy, each **UNVERIFIED as to whether the service insists on it** (the spike sends what Go sends and then tries the plainer form — L-03):

- Go's encoder sends `createdOn` as the zero time `"0001-01-01T00:00:00Z"` and always sends `"RunnerSetting"` (capital R, no `omitempty`) on create and update (`types.go:87-88`).
- A response body may begin with a UTF-8 byte order mark, which the client strips before decoding (`client.go:1128-1130`, `common_client.go:134`).

### R1.3 The message session — CONFIRMED [S]

| Purpose | Method and URL | Request | Success | Source |
| --- | --- | --- | --- | --- |
| Create a session | `POST _apis/runtime/runnerscalesets/{id}/sessions` (admin token, `api-version` query) | `{ "ownerName": "<any name for this listener>" }` | `200` `{ "sessionId" (UUID), "ownerName", "runnerScaleSet", "messageQueueUrl", "messageQueueAccessToken", "statistics" }` | `session_client.go:44-71`, `types.go:124-131`; the owner is the hostname in the example (`examples/dockerscaleset/main.go:130-137`) |
| Refresh the session's queue token | `PATCH _apis/runtime/runnerscalesets/{id}/sessions/{sessionId}` (admin token) | no body | `200` session with a new `messageQueueAccessToken` | `session_client.go:81-102` |
| Delete the session | `DELETE _apis/runtime/runnerscalesets/{id}/sessions/{sessionId}` (admin token) | — | `204` | `session_client.go:74-77` |
| Get a message (long poll) | `GET <messageQueueUrl>` exactly as returned, plus `?lastMessageId={n}` **only when n > 0** | `Accept: application/json; api-version=6.0-preview`, `Authorization: Bearer <messageQueueAccessToken>`, `X-ScaleSetMaxCapacity: <int ≥ 0>`, `User-Agent` | `200` one message · `202` nothing arrived · `401` the queue token expired: refresh the session, repeat once | `session_client.go:147-196`, header name `client.go:40` |
| Acknowledge a message | `DELETE <messageQueueUrl path>/{messageId}` | `Authorization: Bearer <messageQueueAccessToken>` | `204`; `401` → refresh, repeat once | `session_client.go:219-251` |
| Acquire jobs | `POST <service base URL>/_apis/runtime/runnerscalesets/{id}/acquirejobs?api-version=6.0-preview` | body: a JSON array of `runnerRequestId` numbers; `Authorization: Bearer <messageQueueAccessToken>` (the queue token replaces the admin token on this one call) | `200` `{ "count", "value": [acquired ids] }`; `401` → refresh, repeat once | `session_client.go:282-317`, `types.go:119-122` |

- **Long poll timing**: the service answers at once when messages wait, otherwise holds the request "up to ~50 seconds", then answers `202` (README:93-97). The client allows one attempt 2 minutes (`http_client.go:73`), other calls 5 minutes (`http_client.go:62`). "Poll again immediately after handling each response" (README:101).
- **Acknowledgement**: an unacknowledged message is delivered again on the next poll (README:105-108). The listener acknowledges only after its handler succeeded, and does not let a shutdown cancel the acknowledgement (`listener/listener.go:169-180`).
- **Last message id**: "Omitting this (or passing 0) returns the first available message, potentially causing reprocessing" (README:110-112). The listener starts each run at 0 (`listener/listener.go:151`). Whether ids continue across sessions is **UNVERIFIED** (L-09; the design starts each session at 0 and makes every handler idempotent, so either answer is safe).
- **Queue token lifetime**: not stated; the client reacts to `401` (`session_client.go:190-191`). **UNVERIFIED** number, not needed.

### R1.4 Errors, retries and limits — CONFIRMED [S]

- Error body: `{ "typeName": "...", "message": "..." }` (`errors.go:205-208`), possibly `text/plain`. Three type names are recognised by substring: `AgentExistsException` (a runner of that name exists), `AgentNotFoundException`, `JobStillRunningException` (`errors.go:304-313`). Status `400`, `401`, `404`, `409` map to bad request, unauthorized, not found, conflict (`errors.go:327-338`). Failures carry the headers `ActivityId` and `X-GitHub-Request-Id` for a support request (`common_client.go:16-19`).
- Default retry: transport errors, `429` and `5xx` except `501`, up to 4 times, 1 s to 30 s with jitter; a rate-limited `403` is not retried except in step 3 above (`http_client.go:254-256`, `304-330`, `395-397`; README:259).
- A rate-limited response is any `429`, or a `403` carrying `Retry-After`, `X-RateLimit-Remaining: 0` or a "secondary rate" message (`errors.go:83`, `106-108`; README:261). The same classification Running Man already uses (`src/github/client.ts`, `isRateLimited`).

### R1.5 Can all of this be done from Bun and TypeScript? — yes, with five things to mind

Nothing in the client needs Go. It is HTTP/1.1-compatible JSON over TLS with bearer tokens. What a TypeScript implementation must not get wrong:

1. **64-bit ids.** `runnerRequestId` and `workflowRunId` are `int64` (`types.go:49`, `55`), and acquire sends request ids back as JSON numbers. `JSON.parse` rounds integers above 2^53. The design reads these fields as decimal strings with a small lossless tokenizer and writes the acquire body from those strings. Whether real ids ever exceed 2^53 is **UNVERIFIED**; the spike records the magnitudes (L-04), and the lossless path is built regardless.
2. **A message's `body` is a string holding a JSON array** (`types.go:98-103`, `client.go:721-726`): two decodes.
3. **Byte order mark** before JSON (above).
4. **The long poll needs an explicit time limit** of its own (2 minutes) and must not share the 20-second limit of `src/github/credentials.ts`. Bun's `fetch` accepts an abort signal; its default limits are **UNVERIFIED** here and are not relied on.
5. **The `RemoteAuth` authorization scheme and the JSON `User-Agent`** are plain header strings.

The Go transport forces HTTP/2 and pings silent connections (`http_client.go:103-110`). Whether the service's long poll behaves over HTTP/1.1 keep-alive as Bun's `fetch` uses it is **UNVERIFIED** (L-05; nothing in the protocol depends on HTTP/2; fallback: a new connection per poll).

**Nothing was found that cannot reasonably be done from Bun/TypeScript.**

## R2 (b) — Messages, statistics, acquiring, and a job nobody takes

- **Envelope** — CONFIRMED: `{ "messageId": int, "messageType": "RunnerScaleSetJobMessages", "body": "<JSON array as a string>", "statistics": {...} }`; any other `messageType` is an error (`types.go:98-103`, `client.go:706-714`).
- **Job messages** — CONFIRMED (`types.go:14-62`): `messageType` is `JobAvailable`, `JobAssigned`, `JobStarted` or `JobCompleted`. All carry `runnerRequestId`, `repositoryName`, `ownerName`, `jobId` (a **string**), `jobWorkflowRef`, `jobDisplayName`, `workflowRunId`, `eventName`, `requestLabels`, `queueTime`, `scaleSetAssignTime`, `runnerAssignTime`, `finishTime`. `JobAvailable` adds `acquireJobUrl`; `JobStarted` adds `runnerId`, `runnerName`; `JobCompleted` adds `result`, `runnerId`, `runnerName`. Unknown types are skipped (`client.go:767-768`). There is no separate "statistics" message: statistics ride on every message and on the session.
- **Statistics** — CONFIRMED (`types.go:133-141`): `totalAvailableJobs`, `totalAcquiredJobs`, `totalAssignedJobs`, `totalRunningJobs`, `totalRegisteredRunners`, `totalBusyRunners`, `totalIdleRunners`. `totalAssignedJobs` is "the total number of jobs assigned to your scale set, including both jobs waiting for a runner and jobs already running" and is the number to scale to; a response holds at most 50 messages, so messages must not be counted (README:42-47).
- **Corrected by R21 (2026-12-29):** the items below describe a job that is *announced*. A job can also be assigned to the scale set directly, with `JobAssigned` as its first message and nothing to acquire; by the first live run as reported, and by third-party reports, that is what github.com does. Read R21 before relying on anything here about acquiring.
- **Is acquiring mandatory?** — CONFIRMED for a job that was announced: "Every JobAvailable the implementation wants must be passed to Client.AcquireJobs, or the job stays unassigned" (`listener/listener.go:111-112`). "Acquiring an already acquired job is a no-op" (`examples/dockerscaleset/scaler.go:33-35`). ARC acquires every available job it is told of ([A] `cmd/ghalistener/scaler/scaler.go:143-153`). GitHub's architecture page says the listener "checks whether it can scale up to the desired count. If it can, the Runner ScaleSet Listener acknowledges the message" ([D] `concepts/runners/actions-runner-controller.md:33`).
- **Not stated anywhere — UNVERIFIED**: whether a `JobAvailable` that was acknowledged but **not** acquired is announced again; whether it can still be acquired minutes later; whether an available job is offered to another matching scale set or runner meanwhile. **L-07** settles it. The design's choice between "acquire when a slot is granted" and "acquire everything" depends on it (R12).
- **An assigned job no runner takes** — partly CONFIRMED: "Jobs may appear multiple times as `JobAssigned` followed by `JobCompleted` (with `result: "canceled"`). This occurs when a job is assigned to your scale set but not acquired by a runner in time—GitHub cancels the assignment and requeues the job. This can happen up to 3 times with incremental delays" (README:114-118). The architecture page says "After 24 hours the Actions Service unassigns the job if no runner accepts it" ([D] `concepts/runners/actions-runner-controller.md:35`), and the limits page gives self-hosted "Job queue time: 24 hours … before it is automatically cancelled" ([D] `reference/limits.md:43`). **The delays, and what happens after the third time, are UNVERIFIED** (L-08). Design consequence: a job is never failed quickly by GitHub for want of a runner; the worst case is a wait bounded by 24 hours.
- **What `X-ScaleSetMaxCapacity` does** — CONFIRMED as intent: it "allows the backend to assign jobs accurately and avoid creating backlogs your scale set cannot fulfill" (README:49). Whether a value of 0 stops assignment entirely is **UNVERIFIED** (L-06).

## R3 (c) — Labels

- CONFIRMED: the name is the label: "You create a scale set with a name, which also serves as the label workflows use to target it (e.g., `runs-on: my-scale-set`)" (README:15); when no labels are given the client sends the name as the only label (`client.go:600-611`).
- CONFIRMED (documentation, github.com included: the page is versioned `fpt: '*'`): "A runner scale set can have more than one label, and workflows can target it by its name or by its labels in `runs-on`. Support for multiple labels was added in Actions Runner Controller 0.14.0" ([D] `concepts/runners/runner-scale-sets.md:20`); "specify the labels as an array in the `runs-on` key" with the example `runs-on: [linux, gpu, private-network]` ([D] `how-tos/manage-runners/use-actions-runner-controller/use-arc-in-a-workflow.md:52-68`). GitHub Enterprise Server needs 3.18 and a feature flag, on by default from 3.21 (README:187-202): which implies, without saying, that github.com has it.
- CONFIRMED: when labels are given, the name is **not** added to them by the client (`client.go:600-611`, `examples/dockerscaleset/config.go:130-141`).
- **UNVERIFIED**: whether `runs-on: [self-hosted, <name>]` matches a scale set (no source mentions `self-hosted` together with scale sets); whether a job naming a subset of a scale set's labels matches; which wins when a registered runner and a scale set both match. **L-10.** Fallback, and the design's default: a scale set carries **its name as its only label**, and a workflow writes `runs-on: <name>`. That is the oldest and most-documented form.
- CONFIRMED: names are unique within a runner group, not across groups ([D] `use-arc-in-a-workflow.md:48`; `client.go:613`).

## R4 (d) — Scope, permissions, runner groups

- CONFIRMED: scale sets exist at repository, organization and enterprise level (README:15; `client.go:1107-1124`).
- CONFIRMED: a GitHub App cannot authenticate for enterprise-level runners ([D] `how-tos/manage-runners/use-actions-runner-controller/authenticate-to-the-api.md:21`). Out of scope here anyway.
- CONFIRMED (documentation, for ARC): the App needs repository "Administration: Read and write" — "only required when configuring … to register at the repository scope. It is not required to register at the organization scope" — plus "Metadata: Read-only", and organization "Self-hosted runners: Read and write" (same file, lines 25-38). **These are exactly the permissions Running Man 0.7.0 already asks for** ([RM] `src/github/client.ts:219-224`): no new permission is expected. UNVERIFIED that nothing more is needed in practice (L-01, L-11).
- **A personal account's repository** — the client treats `https://github.com/{owner}/{repo}` the same whoever the owner is (`config.go:58-67`) and asks `/repos/{owner}/{repo}/actions/runners/registration-token`, which Running Man already obtains for personal repositories. The documentation speaks only of an App "owned by an organization" (same file, line 25). **UNVERIFIED** whether the service creates a scale set for a personal account's repository (L-11). Fallback: such an account stays on the 0.7.x registration, which this feature keeps.
- CONFIRMED: a scale set belongs to exactly one runner group ("runner scale sets can belong to only one runner group at a time", [D] `concepts/runners/runner-scale-sets.md:20`), named at creation by `runnerGroupId` (`types.go:84`); "You can use runner groups to control which organizations or repositories have access to your runner scale sets" ([D] `how-tos/manage-runners/use-actions-runner-controller/deploy-runner-scale-sets.md:207-214`); "GitHub matches jobs to your scale set based on the label and runner group policies, just like regular self-hosted runners" (README:17).
- The group is **read** exactly as 0.7.0 reads it: through the REST runner-group calls of `specs/010-several-repositories/contracts/github-port.md`. The Actions service's own group listing returns only `id`, `name`, `size`, `isDefaultGroup` (`types.go:69-74`) — no visibility, no members.
- **UNVERIFIED**: that the `id` the Actions service gives for a group equals the REST runner group id (L-12; the design looks the group up by name through the Actions service and refuses when the ids differ or the name is not unique); that the group's repository restriction is enforced for a scale set as it is for a registered runner (L-13 — the security boundary, the first check to run on an organization).

## R5 (e) — Sessions, concurrency, limits

- **One listener per scale set** — CONFIRMED indirectly: ARC 0.9.3 treats `409 Conflict` on session creation as "the existing session might not have been cleaned up" and retries every 30 seconds, up to 10 times ([A93] `cmd/ghalistener/listener/listener.go:19`, `241-256`); for two clusters GitHub says "each runner scale set must be assigned to a distinct runner group" under one name ([D] `deploy-runner-scale-sets.md:1268`). **UNVERIFIED**: the exact status and body today, and how long an abandoned session blocks a new one (L-14). The design deletes a remembered session before creating one, so it does not depend on the answer.
- **How many sessions one process may hold** — not stated. ARC runs one listener process per scale set; the Go transport is tuned for "a long poll open per scale set alongside regular API traffic" (`http_client.go:111-113`). **UNVERIFIED** (L-15). The design caps itself at 32 sessions, each one open connection.
- **Rate limits** — CONFIRMED: only steps 1 and 2 of R1.1 go to the REST API and are counted there; "Runner registrations: 1500 runners / 5 minutes / repository/org/enterprise" ([D] `reference/limits.md:40`). **UNVERIFIED**: whether Actions service calls (polls, configurations) count against the installation's REST allowance or have a limit of their own (L-15; the spike reads `X-RateLimit-*` headers on every response and the REST allowance before and after).

## R6 (f) — What a workflow job sees

- CONFIRMED for self-hosted runners in general: "If GitHub doesn't find an online and idle runner that matches the job's `runs-on` labels and groups, then the job will remain queued until a runner comes online. If the job remains queued for more than 24 hours, the job will fail" and "the job does not immediately fail at the time of queueing" ([D] `reference/runners/self-hosted-runners.md:66-70`, `119`).
- **Scale set exists, no listener connected** — no source says. By R2 the job is announced to the set and waits to be acquired; nothing fails. **UNVERIFIED** (L-16): expected "queued, up to 24 hours".
- **Scale set does not exist (or was deleted)** — the general statement above applies to a label nobody serves: queued, then failed after 24 hours. **UNVERIFIED** for a name that was a scale set (L-17).
- **Consequence for Routing 01** (R17): a scale set does **not** give automatic fallback to hosted runners. A job sent to a scale set whose hosts are away waits. Routing 01's variable is still needed for availability; what changes is that its signal becomes exact and free.

## R7 (g) — Status, licence, support

- CONFIRMED: "Status: **Public Preview** – While the API is stable, interfaces and examples in this repository may change" (README:3). The preview is of the *client*; the API under it is the one ARC has used in production since its 0.x "runner scale set" mode.
- CONFIRMED: MIT (`LICENSE`; README:428). The README invites reimplementation: "Treat this repo as reference documentation to design an API integration in another language" and "Copilot can also help you translate this Go code into your language of choice" (README:136-141). **Reimplementing its wire knowledge is permitted**; where code is translated rather than re-derived, the MIT notice is kept in the file and in `THIRD_PARTY_NOTICES`.
- CONFIRMED: the stated audience is "platform teams, integrators, and infrastructure providers" building "their own custom autoscaling solutions" (README:5). Support is "limited to" the repository's issues (`SUPPORT.md`). **There is no published API reference and no stated compatibility promise beyond "the API is stable"**; the `api-version` is `6.0-preview`. That is a standing risk (plan.md, R-1).
- UNVERIFIED: that every plan may use scale sets on private repositories (no source restricts it; L-01 is the first thing the spike does).

## R8 (h) — The one-job configuration and the stock runner image

- CONFIRMED by source: GitHub's own example starts `ghcr.io/actions/actions-runner:latest` with the command `/home/runner/run.sh` and the environment variable `ACTIONS_RUNNER_INPUT_JITCONFIG=<encodedJITConfig>` (`examples/dockerscaleset/scaler.go:148-156`, `config.go:31-33`); "The supported runner image is … `actions-runner`" ([D] `concepts/runners/actions-runner-controller.md:171`).
- [RM] the worker already passes the configuration in exactly that variable to that image family (`worker/docker.ts:28`, `:136-139`) and does nothing with a runner's labels. **No worker change is expected.** UNVERIFIED until a job runs (L-18).

## R9 — What is unverified, in one place

| # | Unverified | Live check | If it is otherwise |
| --- | --- | --- | --- |
| U1 | An ordinary organization's App with today's permissions may create a scale set | L-01 | The feature stops at the spike; the 0.7.x registration stays. **REPORTED as passing, 2026-12-29 and 2026-12-30 (R22).** |
| U2 | Admin token lifetime; that reading `exp` is enough | L-02 | Refresh on every `401` as well (built anyway). |
| U3 | The service accepts requests without Go's exact body and header shapes | L-03 | Send Go's shapes (zero `createdOn`, `RunnerSetting`, JSON User-Agent). |
| U4 | Magnitude of `runnerRequestId` | L-04 | None needed: lossless handling is built. **R21:** it may be 0 for every directly assigned job; then it identifies nothing, and jobs are known by `jobId`. **REPORTED 2026-12-30: the request id is 0; run ids have 11 digits (R22).** |
| U5 | The long poll works from Bun's `fetch` over a reused connection | L-05 | A connection per poll; if that fails too, stop and report: it would be the one thing not doable from this stack. **REPORTED as passing, both runs (R22).** |
| U6 | `X-ScaleSetMaxCapacity: 0` stops assignment | L-06 | Do not acquire; the gate is acquisition, not the header. **R21: where jobs are assigned directly there is no acquisition and this header is the only gate. If it does not hold a job back, nothing does, and the design of grants has no lever: report and stop.** |
| U7 | A job left available can be acquired later, and is announced again | L-07 | Acquire everything up to the reported capacity, as ARC does; fairness then orders runner starts only (R12). **R21: the question arises only where a job is announced. L-07 first records which way the job came; assigned directly, it ends "not applicable in this flow".** |
| U21 | **Which way a job reaches a scale set on github.com: announced, or assigned directly** (R21) | L-07, and the message lines of every step | Both are handled in the spike and are to be handled in increment B. **REPORTED 2026-12-30 by message name: assigned directly, on one organization, twice (R22).** |
| U22 | After some minutes without a session, waiting jobs are assigned when a session opens again (a third party reports they are not, R21) | L-16 in part (3 minutes, one job); a longer check is owed before B is accepted | Restart handling of R16 needs a way to make GitHub look again; none is known. |
| U8 | Delays and end state of an assigned job with no runner | L-08 | Wording only: the dashboard says what was observed. **R21: more than wording where jobs are assigned directly — it is how long the server has to get a runner up before GitHub takes the job back, and how often it may fail to.** |
| U9 | Message ids across sessions | L-09 | None: handlers are idempotent. |
| U10 | `self-hosted`, label subsets, precedence against registered runners | L-10 | Name-only scale sets (the default). |
| U11 | A personal account's repository can have a scale set | L-11 | Personal accounts stay on registration. |
| U12 | Actions service group id equals REST group id | L-12 | Map by name; refuse on mismatch (built anyway). |
| U13 | **The runner group's repository restriction holds for a scale set** | L-13 | Organization scale sets are disabled by one constant; repository-level scale sets only. **REPORTED as passing, both runs: one job, three minutes each (R22).** |
| U14 | Conflict on a second session; how long a dead session blocks | L-14 | Wait and retry every 30 s, shown as "taking over". |
| U15 | Sessions per process; how polls and configurations are rate-limited | L-15 | Lower the cap; back off per session. |
| U16 | Job with no listener: queued | L-16 | If it fails instead, Routing 01 becomes urgent and the dashboard warns before a server stop. |
| U17 | Job naming a deleted scale set: queued then failed | L-17 | Wording in the removal dialog. |
| U18 | The configuration starts a runner in the unchanged image; one job; then gone | L-18 | A worker change, stated and versioned (none is expected). **REPORTED as passing, 2026-12-30 (R22).** |
| U19 | `jobId` in messages is the id the REST API gives a job | L-19 | The record keeps both; the link to the job page is built from the run id. **REPORTED 2026-12-30: it is not; 36 characters. The REST job is found by the runner's name (R23.4).** |
| U20 | Runners of a scale set appear in the REST runner list | L-20 | Not relied on: the Actions service calls are used. **REPORTED 2026-12-30: they are in the list. What that means for today's machinery is R23.5.** |

---

# Part 2 — Decisions

## R10 — Implementation approach: TypeScript in the server (owner decision)

**Decided by the owner on 2026-12-29: "prefer making the calls directly from the server, no go helper".**

| Option | For | Against |
| --- | --- | --- |
| **1. The calls in TypeScript, behind the GitHub port, `FakeGitHub` extended** (chosen) | One process, one language, one image, one test style (injected port, in-memory fake, controllable clock). Credentials never leave the process that already holds them. About fifteen calls, all plain JSON. | We own the wire knowledge of a preview API with no reference: every call is traced to source (R1) and proven by increment A's live spike before anything is built on it. Drift must be watched (plan.md R-1). |
| 2. A Go sidecar on the official client | GitHub's own code talks to GitHub; drift is absorbed by a dependency bump. | A second language, toolchain and build in a Bun project; a larger image; a private protocol between two processes that must carry App credentials or admin tokens and one-job configurations across a process boundary (each a new place for the rule "never stored, logged or on a command line" to be broken); two things to supervise and restart; the fake would have to stand in for the sidecar rather than for GitHub, so the tests would prove less. Workers are unaffected either way, so it buys nothing on hosts. |
| 3. Wait for a REST reference or a stable client | No risk of drift. | No date exists. The owner's first priority (stop overages across several accounts with few hosts) is paid for every week by standing idle runners divided between accounts. The 0.7.x registration stays as the fallback per account, so adopting now is reversible. |

Because there is no helper to fall back on, R1 is the contract, and **increment A is a spike with tests whose only purpose is to prove R1 from this stack on one account**.

## R11 — What a scale set is in Running Man

- **One scale set per served place and per kind of runner.** A *place* is what 0.7.0 calls a target: an organization (with its runner group) or one repository of a personal account. A *kind* is an offering key as hosts measure it (`linux/arm64/docker-container`, [RM] `shared/offerings.ts`). The operator creates it for an **account** and a kind, with a name; for an organization that is one scale set in Running Man's runner group; for a personal account it is one repository-level scale set per served repository, all under the same name. Rejected: one scale set per label set as hosts carry them today — it would bring host labels and extra labels into `runs-on` again and tie a set to particular hosts.
- **Labels**: the name only (R3). The kind is not expressed as labels in this release; it decides which hosts may be granted the job.
- **How host offerings map**: a host offering whose key equals the scale set's kind can take its jobs. Nothing is read from a label or a name; architecture stays a measurement.
- **Warm runners**: none. A warm runner belongs to one account again.

## R12 — The grant: what replaces allocation and observation

> **Superseded by R23 (2026-12-30).** Kept as the record of the first design. `planGrants`, "acquire on grant" and the binding of a runner to a request are not built; R23.3 says what is.

For a target in scale-set mode there are no standing runners, so `shared/allocation.ts` (which moves standing runners between targets) and the job observer (which polls for waiting jobs and for what a runner ran) have nothing to do. They **stay, unchanged, for targets still in registration mode**. Replacing them for scale-set targets:

| 0.7.x | Scale-set mode |
| --- | --- |
| Job observer polls runs and jobs to find waiting jobs | `JobAvailable` messages and `statistics` say what waits, with queue times, at no REST cost |
| `allocate` assigns standing runners to targets | **`planGrants`** (new, pure, `shared/grants.ts`) decides which waiting job gets which free slot |
| A runner is registered ahead of demand and reconciled by REST listing | A runner row is created when a job is granted; its registration is minted at claim; `JobStarted` and `JobCompleted` say what it ran |
| Savings from observed jobs | Savings from `JobCompleted` (repository, run, times, result) |

**`planGrants`** — one call per kind, pure, fuzz-tested:

- *Input*: the hosts offering the kind, each with its free slots and busy count; per scale set: its account, whether it may be served now, the account's maximum, its live runners, its waiting jobs oldest first (request id, queue time).
- *Rule*: rounds. In each round every account that still has a waiting job and is under its maximum gets at most one slot; accounts take their turn in the order of their oldest waiting job (ties: least recently granted, then a stable order). Rounds repeat until no slot is free or nothing waits. A slot is taken from the host with the most free slots of that kind (ties: fewest busy, then stable order).
- *Output*: an ordered list of (scale set, request id, host), and for each scale set the capacity to report on its next poll.
- *Properties tested*: never more grants than free slots per host; never more runners for an account than its maximum; never more than one grant per request id; an account with a waiting job gets a slot no later than the round after it first waits, however many jobs another account has; a scale set that may not be served gets nothing; deterministic.

**Superseded in part by R21 (2026-12-29).** Everything in this section that speaks of *waiting jobs seen by the server* and of *acquiring when a slot is granted* holds only where GitHub announces jobs. Where it assigns them directly, the lever is the reported capacity alone, waiting jobs may be invisible, and a runner is not bound to a request id. R21 lists the eight consequences; `planGrants` is re-planned in T017 after the rerun.

**Acquire on grant (default), acquire all (fallback).** By default a job is acquired only when `planGrants` gives it a slot, so "assigned" always means "a slot is reserved" and GitHub's assignment timers never run against an empty pool. This rests on U7. If L-07 shows a late acquire does not work, one constant switches to ARC's proven behaviour — acquire every announced job up to the reported capacity — and `planGrants` orders runner starts among acquired jobs instead. Both paths are specified in `contracts/scale-set-session.md` and tested against the fake.

**Reported capacity** (`X-ScaleSetMaxCapacity`) per scale set: its live runners plus the free slots of its kind on hosts that can take a job now, capped by the account's maximum; 0 when the scale set is held, its account is not serving, or no host of the kind can take a job.

**Mixed mode on one host offering.** Registration targets keep their standing minimum; a scale-set grant may use any free slot and, when none is free, displaces a standing idle runner above a registration target's minimum (the existing withdrawal of an idle runner). `allocate` is given the offering's capacity less the slots held or granted to scale-set jobs.

## R13 — Worker protocol: no change

The existing sequence already has the right shape ([RM] `src/core/claim.ts`): the server answers a poll with `start`; the host measures and claims; **the server mints the registration at claim** and returns it once. For a scale-set runner the mint is `generatejitconfig` on the scale set instead of the REST call. `StartRunner.labels` carries the scale set's name (the worker does not use labels). The minimum worker version does not change; a 0.8.x worker works. A contract test freezes the wire.

## R14 — Data model and migration 10

> **Revised by R23 (2026-12-30).** No `runners.request_id`; the job table is keyed by the message's job id (data-model.md). `main` has since used 0.9.0, 0.9.1 and stored-data change 10 for other features: increment B takes **the next free release and change number when it starts**, after `main` is merged into this branch.

New: `scale_sets`, `scale_set_jobs`, `scale_set_events`; `targets.mode`; `runners.scale_set_id` and `runners.request_id` (data-model.md). Nothing existing is rewritten: every target starts in `registration` mode and the upgrade writes nothing to GitHub. **Downgrade guard**: schema 10 cannot be opened by 0.8.x ([RM] `src/db/schema.ts`, `DatabaseNewerError`). Going back to 0.8.x means restoring the copy of the data directory taken before the upgrade; scale sets created meanwhile stay at GitHub and are listed in the upgrade notes with how to delete them. The spike (increment A) adds **no** migration, so trying it costs no downgrade.

## R15 — Budget

Per scale set: one open long poll (about 1.2 requests a minute when idle, on the Actions service); one credential exchange per admin-token lifetime, shared by all scale sets of a place (two REST requests); one group read per 60 s per organization, as today; one configuration per job. With the ceiling of 16 targets and up to 4 kinds the design caps at 32 sessions. The REST cost of a scale-set account is **lower** than a registration account's: no run and job listings, no runner listings.

## R16 — Restart and crash recovery

> **Revised by R23.9 (2026-12-30).** Nothing is acquired again and no runner is tied to a request id; after any restart, runners are started up to GitHub's count.

- **Session ownership**: the session id is remembered (it is an identifier; deleting it needs the admin token). On a clean stop the session is deleted. On start, a remembered session is deleted first, then a new one is created; `409` is retried every 30 s and shown as "taking over".
- **R21:** "acquired again" below applies to an announced job only. For a directly assigned job there is nothing to acquire: after a restart the totals say how many jobs are assigned and runners are started for those that have none. A third party reports that jobs which waited through a gap without a session are not assigned when one opens again (R21, U22).
- **No job left to nobody**: a job that was granted but whose acquisition was not recorded is acquired again (a no-op when it already was). A job acquired with no runner row gets one. The new session's statistics are compared with the local record and a difference is shown, never silently corrected by starting runners.
- **No runner twice for one job**: a runner row is tied to one request id under a unique index, written in the same transaction as the grant; a start is refused at claim when the scale set's live runners would exceed its assigned jobs.
- **Orphans**: a runner whose job was cancelled before it started is stopped through the existing `stop`; one that is registered and idle past a grace period with no job to take is removed (`DELETE …/agents/{id}`, refused by GitHub while a job runs) and stopped on its host. Hosts reconcile as today.

## R17 — The cloud switch, the heartbeat and Routing 01

- **Cloud switch**: unchanged. It writes a variable; "own runners" for a scale-set account is the one-element list holding the scale set's name.
- **Heartbeat**: not offered for scale-set accounts. Its question ("can my runners take a job?") is answered by the server directly; a tick would cost a runner start each time.
- **Routing 01** is **still needed, smaller, and should follow this feature**. Still needed: by R6 a job sent to a scale set waits, it does not fall back. Smaller: the signal "a host of this kind can take a job and the session is connected" exists in the server with no workflow, no dispatcher and no polling; the backlog (`totalAvailableJobs`, oldest queue time) is exact (**R21: not where jobs are assigned directly — `totalAvailableJobs` may then always be 0, and jobs beyond the reported capacity may not be visible at all**). Its remaining work is the variable, the anti-flap rule and the manual override, as the owner decided on 2026-12-27. If L-16 shows a job *fails* without a listener, Routing 01 moves ahead of increment D.

## R18 — Increments

| | What | Release |
| --- | --- | --- |
| **A** | The spike: the wire calls of R1 in TypeScript behind the port, the fake, and a script that proves them on one organization. No migration, no dashboard, no behaviour change. | 0.8.2 (or unreleased) |
| **B** | Scale sets for accounts: create, session, grants, runners, records, savings, guards, recovery, the dashboard; registration untouched beside it | 0.9.0, migration 10 |
| **C** | Moving an account between the two ways and back; mixed mode on one host; acceptance on two accounts | 0.9.x |
| **D** | The cloud switch and budgets for scale-set accounts; what Routing 01 needs from this | with Routing 01 |

## R20 — The source read again before building increment A (2026-12-29)

The nine files of `actions/scaleset` this design cites were fetched again at commit `8acc0ced65508aed4ca45198d90dcb72ba010bd8` and at `main`. **`main` is still that commit; nothing moved (T002).** Every path, query parameter, header and body that `shared/scale-set-wire.ts` builds was checked against them; the line numbers R1 cites were spot-checked and hold. Where the summary above was incomplete or differs from the source, the source won and the contract was corrected:

| # | The design said | The source says | What was done |
| --- | --- | --- | --- |
| 1 | A session is created with `{ "ownerName" }` | Go sends `{"sessionId":"00000000-0000-0000-0000-000000000000","ownerName":…}`: a UUID is an array, which `omitempty` never omits | Sent as Go sends it. Whether the service minds the plain form is L-03. |
| 2 | The create body has name, group, labels, `RunnerSetting` | Go also sends `"createdOn":"0001-01-01T00:00:00Z"`; `disableUpdate` has `omitempty` (absent when false) | Sent as Go sends it; plain form tried by L-03. |
| 3 | Acknowledge is `DELETE {queue path}/{id}` | The queue URL's own query is kept, and `Content-Type: application/json` is sent | Built so. |
| 4 | `lastMessageId` is added when above 0 | Adding it re-encodes the whole query of the queue URL sorted by name (`url.Values.Encode`); queries of service URLs are sorted too | Built so: the bytes on the wire are Go's. |
| 5 | The exchange body is the JSON object | It ends with a line feed (`Encoder.Encode`), and HTML escaping is off | Built so. |
| 6 | A message carries statistics | `Statistics` is a pointer in the message and in the session: it may be `null` or absent | `statistics: … \| null` in the types; the session loop must keep the last totals it saw. |
| 7 | The exchange is repeated "once on any `401`" | Go repeats it only when fewer than 60 seconds remain, never on a `401` | Kept as **our addition**, named as such in the contract. |
| 8 | The poll's retry belongs to the session loop | Go retries the poll inside its client, like every call | Kept as **our choice** (the loop owns backoff and shutdown), named as such. |
| 9 | `findRunnerGroupId` returns `null` for no match | Go treats a count of 0 as an error, and takes the one entry without comparing names | Ours returns `null` and requires the exact name. |
| 10 | The registration token is asked for like any REST call | No `Accept` header; `Content-Type` is exactly `application/vnd.github.v3+json`; no body | Built so. |

Additions to the contract that building needed: the failure `unexpected`; every call answers with a result and none throws; `connect`, `abandonSession`, `findScaleSetRunner`; optional further `labels` on create and `freshConnection` on a poll, both for the spike alone.

**What the source does not settle stays a named risk, each with the check that captures it** (R9 unchanged): whether the service accepts the plain forms (L-03); whether Bun's `fetch` holds the poll (L-05); what a capacity of 0, an untaken job and an assigned job without a runner lead to (L-06 to L-08); message ids across sessions (L-09); label matching (L-10); personal accounts (L-11); the runner group id (L-12); **the boundary (L-13)**; a dead session (L-14); rate limits (L-15); what a workflow run shows (L-16, L-17); the stock image (L-18); job ids and the REST runner list (L-19, L-20).

One thing found while building, about this repository and not GitHub: `shared/scrub.ts` masks a JSON Web Token only in part when it stands alone (its payload; the header and a short signature can remain), and does not know the `RemoteAuth` scheme. Increment A changes nothing a running installation does, so `scrub.ts` is as it was; the port never puts a token or a body into a log line, a refusal or an error (tested), and the spike's report is built from shapes only. Making the scrub know both is listed in R19.

## R21 — How a job reaches a scale set: announced to be taken, or assigned directly (2026-12-29)

**Why this was read.** The first live run of the spike stopped with "no job was announced" while five job messages had arrived ([evidence/spike-run-2026-12-29.md](./evidence/spike-run-2026-12-29.md), REPORTED by the operator, not verified by us). By their lengths they were `JobAssigned` and `JobCompleted` with `canceled`, and none was `JobAvailable`. R2 and R12 had read the protocol as "a job is announced, the listener takes it with an acquire call, then it is assigned". That is one of two ways, and by every sign not the one github.com uses today.

**Sources.** `actions/scaleset` [S] at `8acc0ced65508aed4ca45198d90dcb72ba010bd8` (still `main`), with its whole history and tags v0.1.0 to v0.5.0; `actions/actions-runner-controller` [A] at `a8d2b334f2b55a04949c7d7017b049d157917d26`, and its tag `gha-runner-scale-set-0.9.3`; GitHub's documentation source [D], `content/actions/concepts/runners/actions-runner-controller.md`. Issue reports in `actions/scaleset` were read **as their opening texts only**: the answers under them, where a maintainer would confirm or correct, could not be fetched from here. They are third-party reports and are marked [I].

### CONFIRMED by source

1. **Runners are started from the totals, never from a message.** "Scaling signal: The API responds with how many runners your scale set needs online (`statistics.TotalAssignedJobs`)" ([S] `README.md:18`; also `:40-47`). The example starts `min(maxRunners, minRunners + count)` runners from that number ([S] `examples/dockerscaleset/scaler.go:57-61`, `:68-92`). ARC does the same: `HandleDesiredRunnerCount(ctx, w.latestStatistics.TotalAssignedJobs)`, with the last totals kept for a poll that returns nothing ([A] `cmd/ghalistener/scaler/scaler.go:135-181`, line 173); so did 0.9.3 (`cmd/ghalistener/listener/listener.go:150`, `:217`) and the listener before it (`cmd/githubrunnerscalesetlistener/autoScalerService.go:123`, `:204`).
2. **Nobody acts on `JobAssigned`.** Today's ARC never reads its `JobAssignedMessages`; 0.9.3 only logs "Job assigned message received"; the listener before it only logs (`autoScalerService.go:152-162`). A listener that scales to the totals needs no job message at all to start a runner.
3. **An acquire call is made only for the ids of `JobAvailable` messages** ([S] `examples/dockerscaleset/scaler.go:33-44`: "Acquire first so jobs are assigned as early as possible … acquiring an already acquired job is a no-op"; [A] `scaler.go:143-154`; 0.9.3 `listener.go:191-198`). "Every JobAvailable the implementation wants must be passed to Client.AcquireJobs, or the job stays unassigned" ([S] `listener/listener.go:111-112`). No source calls acquire for a job that arrived as `JobAssigned`.
4. **GitHub's client was first published with no acquire call at all.** In [S], the first commit (`e4a017c`, 2026-02-03) and the tags **v0.1.0 and v0.2.0** contain neither `AcquireJobs` nor a `JobAvailable` type. Both came with commit `22bae1217e2048c4187352e0be5481edd758f863`, "Restore job acquisition flow (#90)", of 2026-04-14 (six files, 401 lines added). The README still describes the whole flow without it: "Job assignment: GitHub assigns a pending job to any idle runner in the scale set" ([S] `README.md:15-21`, `:27-35`). A client that never acquires was, for two releases, GitHub's own published way to run a scale set; that is only possible where jobs are assigned without being taken.
5. **A job assigned and given no runner is taken back and assigned again.** "Jobs may appear multiple times as `JobAssigned` followed by `JobCompleted` (with `result: "canceled"`). This occurs when a job is assigned to your scale set but not acquired by a runner in time—GitHub cancels the assignment and requeues the job. This can happen up to 3 times with incremental delays. Each attempt generates new messages" ([S] `README.md:114-118`). This is the sequence the operator's lengths fit. And: "After 24 hours the Actions Service unassigns the job if no runner accepts it" ([D] line 35).
6. **A runner belongs to the scale set, not to a job.** The one-job configuration is asked of the scale set under a name the listener invents ([S] `examples/dockerscaleset/scaler.go:134-143`); "GitHub assigns a pending job to any idle runner in the scale set" (README:20). Which job a runner got is learned from `JobStarted` (`runnerId`, `runnerName`).
7. **The announce-and-take way is still documented**: "the Actions Service … sends a 'Job Available' message", the listener "checks whether it can scale up to the desired count. If it can, [it] acknowledges the message" ([D] lines 31-33; [A] `docs/gha-runner-scale-set-controller/README.md:12-14`). Both ways are in today's client and in today's ARC.

### Only consistent with the operator's lengths, or reported by third parties — NOT confirmed by GitHub

- **On github.com a job is assigned directly and `JobAvailable` is not sent** ([I] `actions/scaleset` issue 107, 2026-06-02: never a `JobAvailable`, also with two scale sets carrying the same label; acquire then does nothing). The operator's run fits; no GitHub source says it.
- **A directly assigned job carries `runnerRequestId: 0`** ([I] issue 107). The operator's report has "one digit", which fits and does not prove it.
- **The reported capacity is what holds a job back, and a job held back is invisible**: with `X-ScaleSetMaxCapacity: 0` a matching queued job produced no message and `totalAssignedJobs` stayed 0; with 1 and no runner, `JobAssigned` came and the total was 1, without any acquire call ([I] issue 133, 2026-09-30).
- **The announce-and-take way is that of GitHub Enterprise Server, or of an older service**: on GHES 3.19.1 jobs stayed available until the acquire call was put back ([I] issue 75, 2026-02-19; this is what led to #90).
- **After a few minutes without a session, waiting jobs are not assigned when a session opens again**, until something else happens in the organization (another job queued, a runner coming online); such jobs failed after about 23 hours with "The job was not acquired by Runner of type scale-set even after multiple attempts" ([I] issue 162, 2026-12-26, open). If true this bears directly on restarts (R16) and on L-16.
- Message ids of nine digits ([I] issue 131).

### UNKNOWN — no source, no report

- **What makes the service announce a job instead of assigning it.** Nothing states the condition. Running Man must therefore handle both, on every scale set, at any time.
- Whether an acquire call for a directly assigned job does harm. The reference never makes one; neither do we.
- After how long an assignment is taken back, how the delay grows, and what follows the third time (L-08).
- Whether the request id of a directly assigned job is 0 in every message of that job, including `JobStarted` and `JobCompleted` (L-04, and each message line of the spike).
- Whether one free runner may be given a job other than the one whose assignment made us start it (by 6 it may; then "which job this runner is for" is not ours to decide).

### What this changes — in the spike, now

- `scripts/scale-set-spike.ts` takes a job either way: announced → taken at once with an acquire call; assigned → no acquire call; in both a one-job configuration is asked for at once and the runner started. The deciding checks are settled first (steps 1–11). L-06, L-07 and L-08 are asked of a second job afterwards: L-06 and L-08 mean the same in both ways; **L-07 is "not applicable in this flow" where nothing is announced**, never a pass.
- Every message has a redacted line with its type by name; a stop prints what was seen.
- `src/github/fake-actions.ts` plays both ways (`flow`), with a request id of 0 or a real one for a directly assigned job (`directRequestIds`), take-back and re-assignment with a growing delay. **That an acquire call for a directly assigned job is answered as a no-op is ASSUMED in the stand-in** ([I] 107), and the spike never relies on it.

### What this changes — in the design of increment B (to be confirmed by the rerun, then re-planned in T017)

Stated plainly: **the design's central mechanism, "take a job only when a slot is free for it" (R12, decision 5), exists only where jobs are announced.** Where they are assigned directly there is nothing to take, and:

1. **The gate is the reported capacity, not the acquire call.** What stops GitHub from assigning a job to a scale set that has no slot is the number sent with each poll (FR-021). U6 was written the other way round ("the gate is acquisition, not the header"); L-06 now carries the weight L-07 carried.
2. **Waiting jobs may be invisible.** If a capacity of 0 hides them ([I] 133; L-06 measures it), the server does not know that an account has jobs waiting, how many, or since when, unless it has told GitHub there is room. `planGrants`' input "waiting jobs, oldest first, with request id and queue time" (R12) does not exist in that case, nor does FR-029's "jobs waiting and the age of the oldest", nor R17's "the backlog is exact".
3. **Fair turns move from jobs to capacity.** The server cannot choose which waiting job gets a slot; it can only choose how many jobs each scale set may be assigned. One free slot offered to two accounts' scale sets at once can lead to two assigned jobs and one runner: the second waits *assigned*, with GitHub's take-back clock running (5). Offering it to one account at a time is safe and may leave a slot idle while another account's job waits unseen. Which of the two, or a rotation, is a decision for the owner once L-06 and L-08 are measured.
4. **A runner is not bound to a job request.** FR-018, the unique index on `runners.request_id` (R14) and "at most one grant per request id" cannot stand where the request id is 0 for every job, and by 6 the runner serves the scale set. What holds instead is the count: live runners of a scale set never exceed `totalAssignedJobs` (FR-019, which is exactly the reference's rule and is kept). A job is identified by its `jobId` (a string) and run id; which runner ran it comes from `JobStarted`.
5. **Assignment clocks start without us.** A job is assigned the moment capacity allows, not when a host is chosen. The runner must be started promptly, and the path from "totals went up" to "a host claims" must not wait on anything slow.
6. **A job from outside the served repositories cannot be "not taken"** (FR-017, FR-034): it is already assigned when we hear of it. What remains is to start no runner, report capacity 0 and hold the scale set. L-13 is what must keep such a job from arriving at all.
7. **Recovery** (R16) cannot "acquire again". After a restart the totals say how many jobs are assigned; runners are started for assigned jobs that have none. The stall reported in [I] 162 is a named risk for every restart and needs its own live check before increment B is accepted.
8. **Both ways stay built.** `acquireJobs` stays in the port; a `JobAvailable` is taken, up to the reported capacity, as the reference does ("acquire all" of the session contract). "Acquire on grant" is no longer the default; whether it is kept at all, for a service that announces, is decided after the rerun.

Requirement by requirement: spec.md "Revision after the first live run"; task by task: tasks.md "Revision after the first live run".

## R22 — The second live run against the readings (2026-12-30)

**What this rests on.** The operator's account of one run with `--deciding-only` ([evidence/spike-run-2026-12-30.md](./evidence/spike-run-2026-12-30.md)). **REPORTED by the operator, not verified by us**: the run's report file is not in this repository. In this document a statement about GitHub is now one of four things: **CONFIRMED** (read in a source), **REPORTED** (told to us by the operator about a live run, with the date), **UNVERIFIED** (neither), or, once a report file is committed and read, OBSERVED. Nothing here is OBSERVED yet.

| Reading | Was | Now |
| --- | --- | --- |
| U1, U5, U13, U18 — the four deciding: an App may create a scale set in a runner group; the long poll works from Bun; the group's restriction holds; the stock image runs one job from a one-job configuration | UNVERIFIED | **REPORTED as passing, 2026-12-30** (U1, U5, U13 also on 2026-12-29). U13 rests on one job and three minutes each time. |
| U21 — which way a job arrives | inferred from lengths | **REPORTED 2026-12-30 by message name**: `JobAssigned` first, no `JobAvailable`, 0 acquire calls. Two runs, one organization. That it is always so is still not established; both ways stay handled. |
| U4 — id magnitudes | UNVERIFIED | **REPORTED**: request id **0** on the directly assigned job; run id of 11 digits. Message ids not reported. Whether `JobStarted` and `JobCompleted` carry 0 too: not reported. |
| U19 — the message's job id against REST | UNVERIFIED | **REPORTED: not the same.** The message's `jobId` is a string of 36 characters; the REST job id is a number. A message cannot be joined to a REST job by id. |
| U20 — the runner in the REST list | UNVERIFIED, "not relied on" | **REPORTED: it is there.** So everything that lists runners through REST today sees a scale set's runner. Whether the two ids agree: not reported. |
| R8 — launch | read from the example | **REPORTED**: the job started 10 seconds after it was assigned, on a runner a script started in the stock image. |
| U6, U7 (the rest), U8, U9, U10, U11, U14 (in full), U15, U16, U17, U22 | UNVERIFIED | **UNVERIFIED still: not run.** |

**What stands of R21.** All of "CONFIRMED by source". Of "only consistent with…": direct assignment and the request id 0 are now REPORTED for our own account as well; the rest (capacity 0 hides a job, the stall after a gap) is as it was. Consequence 1 to 8 of R21 are no longer "to be confirmed by the rerun" as far as they follow from direct assignment; R23 builds on them.

**Two corrections to earlier sentences.**

- R9, U20 said "Not relied on: the Actions service calls are used." With the runner in the REST list, the question is not whether we rely on it but **what of today's machinery acts on it without being asked** (R23.5).
- R9, U19 said "The record keeps both; the link to the job page is built from the run id." A link to the *run* can be built from the run id; the REST *job* must be found another way (R23.4).

## R23 — Increment B re-planned (2026-12-30, task T017)

Written against R21 and R22. **Everything that depends on a number nobody has measured says so, with the check.** The owner's standing decisions are kept: the calls are made by the server itself, long-lived credentials stay on the server, the one-job configuration is never stored or logged, the server never talks to a container engine.

### R23.1 The mechanism, in five sentences

1. GitHub **assigns** jobs to a scale set; the server is not asked and takes nothing.
2. The only thing the server says to GitHub about how many jobs a scale set may be given is **the capacity on each poll**.
3. The server starts runners **from the totals**: for each scale set, as many as GitHub counts as assigned less those it already has, as GitHub's own listener does (R21, 1).
4. A runner belongs to its **scale set**, not to a job; GitHub gives it one, and `JobStarted` says which.
5. An announced job (`JobAvailable`), should one ever come, is taken at once up to the reported capacity and from then on is an assigned job like any other. "Take a job only when a slot is free" is **dropped**.

Words used from here on, per scale set: **assigned** = GitHub's `totalAssignedJobs` (waiting for a runner or running); **live** = its runner rows that are not ended; **owed** = assigned − live, never below 0: jobs GitHub has given us that have no runner yet; **offer** = how many free slots the scale set is told it may use; **capacity** = what is sent with the poll.

### R23.2 One scale set per what

**One scale set per place and kind**, as R11: an organization's runner group × one offering kind; for a personal account one repository × one kind. Not one per label set, not one for several kinds.

- *Why per kind*: with direct assignment the only thing that tells the server what a job needs is **which scale set it was assigned to**. A scale set serving two kinds would get jobs the server cannot tell apart.
- *Why per place and not shared by accounts*: a scale set lives in one runner group of one account and is listened to with that account's App. There is no scale set across accounts. "One pool" is made by the server giving capacity to several scale sets from the same slots.
- *Labels*: the name only, until L-10 is run. "Kind × labels" is therefore just "kind" in this release.
- *Personal accounts*: not in increment B until L-11 is run (an optional check, not run). They stay on registration, which is kept.
- *How many*: organizations × kinds, at most 32. A home fleet with two organizations and two kinds holds four sessions.

### R23.3 Starting runners, and the capacity to report

Both come from one pure function, `planScaleSets` (`shared/scale-plan.ts`, replacing the `planGrants` of R12), called per kind whenever totals change, a slot frees, a host changes or a runner ends.

**Starts.** While a slot of the kind is free and some serving scale set is owed a runner: one start per account per round; accounts in the order of how long they have been owed (the assignment time of the oldest job assigned and not started, from its `JobAssigned`; where no message was seen, the time the totals first showed it); ties to the account least recently started for, then a stable order. An account's maximum is respected. The host is the one with the most free slots of the kind. **Never more live runners for a scale set than its assigned jobs** — the count, FR-019 — and checked again at claim.

**Capacity.** *(Superseded by R25.3 after the full run: `capacity = max(live, min(live + offer, room))` — the jobs already assigned no longer raise it.)* As first planned: `capacity = max(live, assigned) + offer` for a scale set that may be given jobs, capped by the account's maximum; `live` for one that may not (held, paused, being removed, no host of its kind in contact) — which is 0 when nothing of it runs. Never below `live`: what telling GitHub a number below the running jobs does is unmeasured and there is no reason to find out in production.

**A change of capacity reaches GitHub only with a poll.** A poll is held up to about 50 seconds. So when a scale set's capacity changes, its loop ends the held poll and polls again with the new number. An answer lost that way is delivered again (R1.3). How quickly GitHub acts on the new number is part of L-06.

**Offer — the open decision.** With one scale set of a kind there is nothing to decide: `offer` = the free slots. With several accounts' scale sets on the same slots:

| | (a) To all at once | (b) In turns | (c) **Recommended: (a) while slots are free, (b) once the pool has been full** |
| --- | --- | --- | --- |
| Rule | Every serving scale set of the kind is offered every free slot. | Each free slot is offered to one scale set at a time, the least recently served first; if nothing is assigned within a dwell time *D*, the offer passes to the next. | While no scale set is owed and the pool has not just been full: (a). From the moment the pool is full or a scale set is owed with no slot: every freed slot goes first to an owed scale set (a start, in the order above), otherwise it is offered in turns as (b). Back to (a) after one whole round of turns in which nobody used a slot. |
| A slot idles | Never. | Up to *D* for each other account that has nothing to run, every time a slot frees: with *k* accounts, up to (*k*−1) × *D*. | Only while the pool is contended, as (b). |
| A job assigned with no slot | Whenever two accounts have jobs waiting and a slot frees: up to *k*−1 jobs per freed slot. Each then waits, **assigned, with GitHub's take-back running**, for the next slots; they are served first and in turn. | Never by our doing (only when a host disappears between assignment and start). | Only in the short race when two accounts' jobs arrive for the last free slots within one poll's time. Such a job is owed and gets the next slot. |
| What a job taken back costs its user | **Not measured (L-08).** Known: GitHub cancels the assignment and assigns the job again, "up to 3 times with incremental delays" (R2). By the operator's reading of the run of 2026-12-29, more than once within about ten minutes; no times were reported. Not known: the delays, whether a slot that frees during a delay can be used for that job, and **what happens after the third time**. One third-party report has jobs failing after about 23 hours with "not acquired … even after multiple attempts" (R21). If the third time ends in a stall, a job that waited behind three ten-minute jobs of another account may hang until somebody else's job stirs the queue. | Nothing. | At most one take-back, and only for a job caught in the race. |
| What the wait costs otherwise | Nothing beyond waiting for a slot. | (*k*−1) × (*D* + the time GitHub takes to act on a capacity raised from 0, **L-06**) in the worst case, before a job that was waiting unseen is assigned. With three accounts and *D* = 20 s, about a minute. | As (a) when there is room; as (b) when there is not. |
| Fair turns | Yes, by the order of starts among owed scale sets. The waiting is seen. | Yes, by the order of offers. The waiting of others is not seen. | Yes, both ways. |
| Simplicity | The simplest: no dwell, no mode. | A dwell timer and a turn order. | Both, plus the switch between them. |

*(Both numbers were REPORTED on 2026-12-30; the decision is laid out again with them in R25.7.)* **The recommendation is (c), and it is provisional.** It never exposes a user's job to GitHub's take-back for longer than a slot takes to free, and it pays for that with idle seconds only while several accounts compete. **It needs two numbers before it is built as the default:**

- **L-06**: that a capacity of 0 holds a job back at all, and how long GitHub takes to assign a job that was already waiting once the capacity goes from 0 to 1. If that takes minutes, or needs something else to happen in the organization, **turns do not work and (a) is the only choice**. If 0 does not hold a job back, capacity is no lever, every waiting job of every account is assigned at once, and the server can order starts but cannot keep any job from the take-back: report and decide again.
- **L-08**: the take-back times and what follows the third. If a job taken back is simply assigned again whenever there is room, with no end state worse than waiting, **(a) is good enough and simpler**, and should be chosen.

`planScaleSets` takes the policy as an input (`"all" | "turns" | "all_then_turns"`), all three are fuzz-tested, and the first slice (R23.9) has one scale set and never reaches the question.

### R23.4 Which job is which: the key of a job record, and the link to REST

Three ids are in play: the message's `jobId` (36 characters, REPORTED not to be the REST id), the message's `runnerRequestId` (REPORTED as 0), and the REST job id (a number, in no message).

- *(Corrected by R25.2: REPORTED on 2026-12-30, the `jobId` is new with every assignment. The record keeps its first id as its key and holds later ids as aliases.)* **The job record is keyed by scale set and the message's `jobId`.** It is the one id every message of a job carries. The request id is stored as received and identifies nothing. *Assumed, to be seen in the L-08 part of the remaining run* (the spike numbers jobs by this id, so a job that is taken back and assigned again shows as the same number if the id is stable): that the `jobId` stays the same through a take-back. If it does not, the record's take-back count is wrong and nothing else is; the fallback is to join attempts by run id and job display name for display only.
- **The REST job is found by the runner's name, with the run id from the message as the hint: the existing `correlate()`.** `findJobsForRunners(place, [runner name], [run id])` asks GitHub for the jobs of that one run and takes the job whose `runner_name` is ours: **one REST request per job**, and it returns the REST job id, the job's address and its conclusion. This is the path that fills the dashboard's job row today, unchanged.
- **Why not run id + job name.** The job's display name is not a key: two legs of a matrix or a called workflow can show the same name, and a re-run keeps the run id. A runner's name is invented by the server, is unique, and an ephemeral runner runs exactly one job, so runner ↔ job is one to one. Run id + display name still needs the same REST request to reach the REST job id. It is kept for **display** only.
- **What needs no REST at all**: the runner table's "For" column (main, 0.9.0) needs the repository, the workflow and an address. `JobStarted` carries the owner and repository, `jobWorkflowRef`, the job's display name (which the job observer does not keep) and the run id; the address of the *run* is built from them. So "For" is filled the moment the job starts, from the message, and the link is refined to the job's own page when `correlate()` has answered.
- **Why keep the REST join at all**: (1) the job's own page and its conclusion when the server was down while the job ended and the message is gone ("end not reported", FR-045, then has a second source); (2) **not counting a job twice** where the job observer also sees it (R23.5); (3) the cloud view and spend keep working on one kind of job id.
- Run ids of 11 digits are far inside what a number holds exactly; R19 item 9 stays filed and is not urgent.

### R23.5 The runner is in the REST list: what still sees it, and what must not handle it twice

Because a scale set's runner is an ordinary entry in the organization's runner list (REPORTED), today's machinery sees it **without being changed**. That is mostly a gift. One owner per fact:

| Today's part | Sees a scale-set runner | Rule in increment B |
| --- | --- | --- |
| Reconciler: the runner's life (`starting`, `online`, `busy`, ended), from the host's reports and the place's REST listing | Yes. Its row is in `runners` with `scale_set_id`; the listing has it by name, and by id if the ids agree. | **Stays the only owner of a runner's state.** A message never changes a runner's state. `JobStarted` and `JobCompleted` write the job record and the runner's job fields, nothing else. |
| Stray detection: a registration with a name like ours and no record ("unrecognised") | Yes. | The runner row is written **before** the one-job configuration is asked for (it is, at the start), so the registration always has an owner. Matching is by name until it is known that the id from the one-job configuration call is the REST id; then by id as today. |
| Withdrawal and retire: removing a registration through REST | Would try. | **A scale-set runner's registration is removed through the Actions service only** (`removeScaleSetRunner`; GitHub refuses while a job runs). The REST removal is never called for a row with `scale_set_id`. Exactly one path. Removing an idle scale-set registration live is step 16 of the spike: not run. |
| `registration_gone`: ending a runner GitHub no longer lists | Yes, and correct: an ephemeral runner leaves the list when its job ends. | Unchanged. `JobCompleted` does **not** end the runner; the host's `container_exited` and the listing do, as today. |
| Allocation (`allocate`, the standing minimum, surplus withdrawal, withdrawing idle runners of a host out of contact) | Would count it as a standing runner of the target and might withdraw it as surplus while it waits for its job. | **Skips every row with `scale_set_id`**: not counted toward a target's minimum, never surplus. Its slot is counted as used in the offering's allowance, once. An idle scale-set runner is withdrawn only by the rule of FR-033. |
| Job observer (run and job listings, per repository) | Sees the job, with `runs-on: <name>`, and attributes it to our runner by the runner id. | Kept running in increment B (R23.7). **Spend counts a job once**: where the observer runs for a repository its record is the one that is summed, and the scale-set record adds only what the observer lacks. Labels: a scale set's name is one of "our own" labels, so the job is not shown as asking for something nobody serves. |
| Demand (`waitingFor`: waiting jobs that a host's labels could serve) | Sees the waiting job; no host carries the scale set's name as a label. | **Not counted as demand for standing runners.** A waiting scale-set job must not cause a standing runner to be registered. |
| Drain, holds, capacity, recovery of a host | Yes. | Unchanged, counted over both ways. |
| `correlate()` | Yes. | Used as it is (R23.4), given the run id from `JobStarted`. |

**What changes for the reconciler's cost**: it lists a place every 5 seconds while a runner with a GitHub id is active there. With standing runners that is always; with a scale set it is only while a job's runner lives. Not listing at all for scale-set runners (their start and end are in the messages and the host's reports) and sweeping for strays every few minutes instead is a later saving, filed as an issue (R19).

### R23.6 What replaces pre-registered idle runners — and the owner's "small standing minimum"

The owner chose, for the allocation of 0.7.0: "By demand, with a small standing minimum". Under scale sets **nothing is registered until a job is assigned**, so a job's wait is: GitHub assigning it (not measured), plus the launch — the server noticing (the poll answers at once), the host being told on its next poll, its measurement and claim, the one-job configuration, the container or sandbox starting, the runner connecting. REPORTED on 2026-12-30: **10 seconds** from assigned to started for a container started by a script. A kind that clones or boots a machine takes as long as the clone and boot take; nobody has timed that against GitHub's take-back.

Is a standing minimum possible? Three forms:

| Form | Possible | What it costs | Judgement |
| --- | --- | --- | --- |
| **A registered, idle runner of a scale set** — GitHub's own listener does this ("minimum runners": it keeps `minimum + assigned` runners, R21, 1) | Yes by the source. A one-job configuration can be asked for with no job assigned (the spike's step 16 does; not run live). How long an unused one stays valid is not known. | The slot belongs to **one account** again while it idles — the thing this feature removes. An idle registration is visible at GitHub (SC-002 no longer holds for that scale set). FR-033 (withdraw an idle runner after two minutes) needs an exception. | **Not built.** It is the old model inside the new one. It could be offered later per scale set ("keep one ready") for an account that wants no start-up wait and accepts the slot. |
| **A warm, unregistered sandbox**: a container or machine started and waiting, given its one-job configuration when a job is assigned | In principle. It belongs to no account, so it does not break the pool. | **A worker change**: today the configuration enters with the container's start, in its environment. Handing it to something already running is a new step on the host, and FR-051 freezes the worker interface for this feature. For a container it would save a second or two of ten. | **Not built for containers.** For a kind whose start is long (a cloned machine), it is the right form, and it is the worker's own business; filed as an issue, to be decided when the start time of such a kind has been measured against L-08. |
| **None** | Yes. | Every job waits the launch time. | **The design's default.** |

**So: by demand only, with no standing minimum, for scale-set targets.** This revises the owner's earlier choice for those targets and is therefore an owner decision (plan.md). Registration targets keep their standing minimum exactly as today. What would overturn it: L-08 showing GitHub takes a job back sooner than a host can have a runner up — then every job would lose one of its three assignments to the launch, and one of the first two forms becomes necessary for that kind.

### R23.7 From today's polling to scale sets: per target, and back

The switch is **per target** (an organization with its runner group), not per account, and has three positions:

| Position | Scale set | Standing runners, allocation, observer for the target | For |
| --- | --- | --- | --- |
| `registration` (default; every target after an upgrade) | none listens | as today | — |
| `beside` | exists and listens; is given the free slots of its kind | **as today, untouched** | trying a scale set on one workflow while every other workflow keeps its `runs-on`; the first slice is this |
| `scale_set` | exists and listens | no standing runner is registered for the target; idle ones are withdrawn, busy ones finish; the observer keeps running | after the workflows have been changed |

- **Forward**: `registration` → `beside` (create the scale set; nothing else changes) → change `runs-on` in one workflow to the scale set's name and watch it → change the others → `scale_set`. Where a repository already takes its `runs-on` from the cloud switch's variable, changing the variable's own-runners value moves all its workflows at once and back again (T050, brought forward as an option).
- **Back**: from either position to `registration` in one action: the scale set is given no new jobs, running jobs finish, the session is closed, standing runners are registered again. The scale set stays at GitHub until removed, and **jobs still naming it wait**; the dashboard says how many and says so before the action.
- **This replaces FR-046's "never both"** and increment C's two transient modes: `beside` is a position one may stay in. A slot is never counted twice; that is what the rule of R23.5 for allocation ensures.
- **The upgrade** leaves every target in `registration` and writes nothing to GitHub, as before. A server-wide setting (`SCALE_SETS`, off unless set) keeps the routes, the loops and the dashboard's section away entirely until the owner turns it on.

### R23.8 What the server asks of GitHub less often

**Estimates from reading the code** (`TICK_MS` 5 s, the observer's 60 s and 5 minutes, the group watch's 60 s, on this branch and on `main`), for an hour in which no job runs. **Not measured**; SC-012 measures it in acceptance. REST requests against the installation's allowance (5,000 an hour at least):

| Per hour, idle | Today (registration, a standing runner in each place) | Scale set, as increment B builds it | Later (issues) |
| --- | --- | --- | --- |
| Runner listing | 720 per place, as long as a registered runner exists there | **0** while no job runs; 720 × the part of the hour in which a scale-set runner is alive | about 12 (a sweep for strays every 5 minutes) |
| Runner group watch (an organization) | about 180 | about 180 (the same reads; they are the guards) | — |
| Job observer, per installation | about 130, however many repositories (each is looked at less often) | about 130 (kept) | 0 if the owner turns it off for scale-set targets |
| Credential exchange | — | 2 to 3 per admin-token lifetime (lifetime not known to us) | — |
| **One organization, 1 repository** | **about 1,030** | **about 310** | about 200 |
| **One organization, 3 repositories** | about 1,030 (one group, one listing) | about 310 | about 200 |
| **One organization, 10 repositories** | about 1,030 | about 310 | about 200 |
| Personal account, 1 / 3 / 10 repositories, each its own place | about 850 / 2,300 / 7,300 — the last is more than an installation has | not in increment B (L-11) | — |

Per job: one one-job configuration (today a REST request; for a scale set a request to the Actions service) and one correlation request (R23.4), as today when the run id is known.

**Beside REST**: one long poll per scale set, about 72 an hour when idle, plus one acknowledgement per message, to the Actions service. Whether those count against the REST allowance or have a limit of their own is L-15: not run or not reported.

**In words**: within one organization the saving is the five-second runner listing, about two thirds of the idle requests, and it does not grow with repositories because an organization is already one place. The larger saving of this feature is not requests: it is that no slot is held by an idle runner of one account.

### R23.9 Failure modes

| What happens | What GitHub does (how sure) | What the server does | Shown |
| --- | --- | --- | --- |
| **The session is lost** (network, an error, the queue token refused) | Runners that are running are unaffected. Jobs assigned meanwhile: not known whether their messages are kept for a new session (L-09). | Backoff; after three failures in a row the session is closed by its remembered id and opened again. The first totals of the new session are the truth: runners are started up to `assigned − live`. Nothing is taken again, nothing is acquired. | "connecting", since when. |
| **Nobody listened for a while** (server down, a long outage) | A job queued meanwhile stays queued (expected; **L-16 not run**). A third party reports such jobs are **not** assigned when a session opens again until something else happens in the organization, and failed after about 23 hours (R21, U22). | As above. Nothing known makes GitHub look again. A check of its own is owed (R19 item 11); until it is run, the dashboard warns before a planned stop when jobs wait, and the acceptance run has a row for it. | "N jobs may have waited while the server was away" when the totals differ from the record. |
| **An assigned job gets no runner for 24 hours** | "After 24 hours the Actions Service unassigns the job" and a self-hosted job that waits 24 hours is cancelled (CONFIRMED by source). Before that: taken back and assigned again, up to three times (L-08 not run). | Never cancels a job. Starts a runner whenever a slot of the kind is free. | The job with its age, how often GitHub has taken it back, and the sentence about 24 hours. |
| **The server restarts while a job runs** | Nothing. The runner is on its host. | Runner rows are in the database; hosts reconcile as today. The session is taken over (remembered id closed first; `conflict` retried every 30 s). `JobCompleted` for a job that ended meanwhile may be lost: the runner's end comes from the host and the listing as today, and the job's conclusion from `correlate()` (R23.4); if neither, "end not reported". | "taking over" if GitHub still holds the old session. |
| **The server is killed between "totals went up" and "runner row written"** | The job stays assigned. | On start the totals say `assigned`, the database says `live`: the difference is started. No state "half taken" exists any more. | — |
| **The host goes silent after it was told to start** (before its claim) | The job stays assigned; the take-back clock runs. | The existing rule: a launch not claimed within 2 minutes is failed as never launched. The scale set is owed again and the next free slot of the kind, on any host, gets the start. Nothing was registered. | The job as "assigned, waiting for a runner". |
| **The host goes silent after its claim** (a runner may be registered, a job may have begun) | If the job began, it runs or is lost with the host, as for any self-hosted runner. | As 0.8.x: nothing is re-run by Running Man. If no `JobStarted` came and the host stays out of contact past the existing limit, the row is ended, the scale set is owed again and a runner is started elsewhere. If the first runner then appears after all there is one runner too many for a while: it is withdrawn after two minutes idle (FR-033), or takes the scale set's next job. | The host as out of contact, as today. |
| **A job was assigned and then cancelled by its user** | `JobCompleted` with `canceled`, the totals drop. | A launch not yet claimed is refused at claim by the count. A runner already registered idles and is withdrawn after two minutes. | — |
| **Two accounts' jobs assigned for one slot** (the race of R23.3) | The second waits assigned. | It is owed; it gets the next slot before anything is offered to anybody. | "assigned, waiting for a free slot", with the take-back count. |
| **A job from outside the served repositories is assigned** | Should not happen (L-13 REPORTED as passing). | No runner is started for the scale set, it is held and reports no more than what runs. It cannot be refused. | "A job from outside the boundary reached this scale set." |
| **An answer this release does not understand** | — | That scale set is held; no other is touched; the target can go back to `registration` in one action. | The sentence of FR-041. |

### R23.10 What the dashboard shows

- **Scale sets**, one line each: the account and kind; the name with **the `runs-on` line to copy**; its state in one sentence with one action; **"GitHub has given it N jobs: R running, W waiting for a runner"** with the age of the oldest and why it waits (no free slot, the account's maximum, no host of this kind in contact, paused, held); how often GitHub has taken a waiting job back; the capacity it is reporting now; listening since.
- **What it cannot show, said plainly**: jobs that wait at GitHub and have not been given to the scale set are not visible to the server. While the pool is full the line reads "more jobs may be waiting at GitHub; they are not shown to us until a slot is free". If L-06 shows the totals do count them, the sentence goes.
- **Runners**: scale-set runners are in the runners table like any other. The "For" column says, for one that is starting, the scale set's name (quietly); for a busy one, the repository, workflow and job from `JobStarted`, linked to the run, and to the job once it is found.
- **A scale set's jobs**: repository, workflow, job, assigned, started, finished, result, runner, host, taken back how often.
- **The target**: its position (`registration`, `beside`, `scale_set`), both `runs-on` lines and which are live, and the way back.
- **Hosts**: runners per offering, by way.
- **Spend**: unchanged in increment B; it comes from the observer and the billing readings as today.

### R23.11 What can be built now, and what waits for the remaining run

See plan.md "What the remaining live run must answer" for the ranking and "The first buildable slice".

## R24 — Slice B1 as built (2026-12-30)

**Nothing here was tried against GitHub.** Slice B1 was built and tested against the stand-in only; every statement about GitHub below keeps the mark it had (CONFIRMED by source, REPORTED, UNVERIFIED).

**R24.1 The name (owner's decision, 2026-12-30: "use the same scale set name in every org").** The name, which is the only label and the whole `runs-on` value, is derived from the kind of runner and from nothing else: `running-man-<os>-<arch>` and a short suffix from a fixed table (none for a container on Linux and for the Mac's machines, `-sbx` for a sandbox, `-vm` for a Proxmox machine; a way of running the table does not hold has no name and no scale set is created for it — R25.9, which replaces the first build's "method appended"), `darwin` written `macos`; an optional prefix for the whole installation (`SCALE_SET_NAME_PREFIX`, none by default). It never contains the account, a host, the runner group or anything random, so one workflow line is valid in every organization. Consequences taken: an operator cannot choose a name; two organizations hold scale sets of the same name, so a scale set is known inside by (target, name) and by GitHub's id and never by its name alone; a scale set of our name that we did not create (ours is the one whose id GitHub returned at creation) is **neither adopted nor deleted** — ours is recorded without an id and held (`name_in_use`) until a person removes the other and asks for ours again. UNVERIFIED and unchanged: that GitHub scopes a scale set's name to its runner group (U-numbered in R9; the stand-in assumes it), and that it matches on the name alone (L-10).

**R24.2 An enterprise-level scale set.** One scale set registered at the enterprise, reaching every organization of it through an enterprise runner group, would make "the same name everywhere" one scale set and one session instead of one per organization. GitHub's own controller is documented as accepting an enterprise address as well as an organization's or a repository's; **not read again for this slice and not tried**. It needs an enterprise account, a credential with enterprise scope that a GitHub App installation on an organization does not carry, and a boundary (which organizations and repositories may use it) that Running Man does not manage today. **Deferred**: R19 item 18.

**R24.3 The change number.** 12, since `main` after release 0.12.0 was merged (R27): `main`'s 11 is the worker's update, and scale sets follow it with no number left free. (First taken as 13 behind two empty placeholders; never released, and no database was written with it: data-model.md.) No release number is taken by this slice.

**R24.4 What building it found.**

1. *The id REST gives a scale-set runner is not relied on anywhere.* It is REPORTED that the runner is in the REST list; whether its id there is the id the one-job configuration call returned is UNVERIFIED (R19 item 17). Three places read REST by the id held and would have been wrong if the ids differ: whether a runner that exited had run its job, whether a runner being stopped is busy, and the listing match. Each now goes by the runner's name or asks the scale-set interface. The stand-in can give the two different ids, and a test fails for each place with its guard taken out.
2. *A count that is one message behind.* A host says its runner has ended before the message that the job completed has been read; GitHub's last count then still includes that job, and a runner started on it would be one too many. The count used for starting is the last count less the jobs whose runner has ended here and that the count still includes.
3. *An announced job has a state of its own* (`announced`) between being told of it and its being assigned: taking it can fail, and a restart in between must take it again and not start a runner for it.
4. *How long nobody listened, after a crash.* A killed process leaves no "lost at". The time GitHub last answered a poll is stored (`last_heard_at`) and the gap counted from there.
5. *Standing runners get slots first.* The scale set is offered the slots of its kind that the standing allocation leaves. In "beside" the operator leaves room by the accounts' maximum; nothing is withdrawn to make it (plan.md decision 5 said so; this is how it is done).
6. *Two guards are belt and braces*: a job that names the scale set would not be counted as demand for standing runners anyway (its label is none of theirs, and creation refuses a name that is a host's label), and an idle scale-set runner would not be counted as standing by for a standing job (its label is none of the job's). Both are kept and neither has a test that fails without it.
7. *Switching the feature off with a scale-set runner still registered* leaves that registration at GitHub, because with the switch off the server does not talk to the Actions service at all. The guide gives the order: go back, let the runners end, remove, then switch off.

**R24.5 Requests, against the stand-in, in one simulated hour.** With the switch off, and with it on and no scale set: the same REST requests at the same moments and the same rows stored as `main` at 441f9f9, for 1, 3 and 10 repositories (693, 1388 and 1437 requests); run again on 2026-12-30 in a checkout of `main` at 656f5fc (0.9.2), with the same counts and the same traces. With one scale set for the organization and three of its jobs in the hour, each account held to one standing runner: REST 1457 against 1397 without it (3 repositories) and 1485 against 1451 (10), the difference being listings while its runners live; and 185 requests to the Actions service whatever the number of repositories — 81 polls, 9 acknowledgements, 84 reads of the scale set (the guard, once a minute and at each claim), 3 one-job configurations, 3 runner reads, 3 removals, 2 registration tokens. What the Actions service allows is UNVERIFIED (L-14).

## R25 — The full live run against the readings, and what it changes (2026-12-30)

**REPORTED by the operator; not verified by us.** The third run, the first through all eighteen steps, is recorded in [evidence/spike-run-2026-12-30-full.md](./evidence/spike-run-2026-12-30-full.md): VERDICT GO, 17 of 20 passed, 0 failed, 0 not determined, 1 not applicable (L-07), 2 not run (L-10, L-11). Its report file is not in this repository. Everything in this section that speaks of GitHub is REPORTED and no more; everything that speaks of Running Man was built and tested against the stand-in, whose **default play is now this report** (`src/github/fake-actions.ts`; every other behaviour is still a setting away, and still tested). Nothing was validated live by us.

### R25.1 What the run settles, as reported

| Question (where it was open) | Reported | What we had assumed | Consequence |
| --- | --- | --- | --- |
| Is the capacity a gate (L-06; R23.3 "it needs two numbers") | **Yes, and at once.** Capacity 0 for 5 minutes: no message, every total 0. Capacity 1: assigned "0 s" later. | Assumed a gate; the delay unknown. | The capacity is the lever. Ending the held poll when the capacity changes (`SCALE_SET_RENEW_POLL`, on by default) is **the right default, and is what makes a freed slot usable at once**: without it a freed slot would wait for the held poll to run out, up to about 50 seconds. A job GitHub holds back is in no message and no total: the server cannot see it through the scale set at all (the job observer sees it, queued, through REST). |
| What happens to an assigned job with no runner (L-08) | Canceled at **300 s**; assigned again **at once** (2 s, then 0 s) with capacity 1; canceled at 600 s; assigned a third time; **then nothing for 15 minutes — it stayed assigned** until its run was cancelled. **Each assignment under a new job id.** The run showed "queued" at GitHub throughout. | A take-back with a growing delay, the same job id, and an unknown end. | Three assignments, and after the third no further chance was seen. R25.2 and R25.3. |
| The job id across a take-back (R23.4, "assumed") | **New each time.** | Stable. | The job record cannot be keyed on it alone. R25.2. |
| Nobody listening (L-16) | Queued for 3 minutes; assigned at once when a session opened. | As assumed. | Unchanged. |
| A session nobody closed (L-14) | Still blocks after 1 minute; closing it by its id frees the scale set at once. | Assumed to expire "after a while". | The session's id must outlive the process. R25.5. |
| A reopened session's first totals | **assigned 1 and busy 1, with no runner.** | That `busy` counts runners. | `busy`, `running`, `idle` and `registered` from GitHub are shown and never computed with. R25.4. |
| Which REST job (L-19, R23.4) | The 36-character id is not the REST id. `workflowRunId` finds the run in REST. | As planned. | `correlate()` as built: within that run, the job whose `runner_name` is ours. R25.6. |
| The field names | As listed in the evidence file. | As read from the Go client. | They are the names `shared/scale-set-wire.ts` reads; each may be absent. |
| A job that names a deleted scale set (L-17) | Stays queued. | As assumed. | The guide's warning before removal stands. |
| The runner in REST (L-20) | In the list of the group; gone after the job. | As reported before. | Unchanged. Its labels there: not measured. |
| Rate (L-15) | The installation's REST allowance fell by 141 in 46 minutes, **the server's own requests included**. | — | A note, not a measurement: it says nothing about what the Actions service counts, and the server was serving real jobs meanwhile. |

### R25.2 One job, several ids (changes R23.4)

A job record is still stored under the first job id its messages carried. A later id is an **alias** of it (`scale_set_job_ids`), and the record remembers the id of its present assignment (`current_job_id`).

- **When a new id is joined to an existing record**: a `JobAssigned` (or a `JobStarted`, should the assignment's message be lost) under an id not seen before, of the **same scale set, run id, job display name and repository** as a record that is in the state `taken_back`. The oldest such record takes it. Nothing else joins: a record that is assigned or running is another job (two legs of a matrix with one name are two records, each joined to its own later ids in the order they were taken back); another run, name or repository is another job; a run id of 0 joins nothing.
- **No time limit on the join.** A canceled completion and the next assignment came 0 to 2 seconds apart in the run — with a capacity of 1 reported. With the capacity a gate, the next assignment waits for as long as the server reports no room, which can be long. So "within seconds" would be wrong exactly when it matters.
- **What that costs**: a job cancelled by its user while it waited, and **re-run** (the same run id, the same name), is joined to the cancelled record and counted as "taken back once". It is the same job to its user, so the record is not wrong; its take-back count is one too high. Accepted.
- **Messages of an assignment that is over change nothing**: every message carries its assignment's id, and one that is not the record's present id is ignored. So a late or repeated `JobCompleted(canceled)` of the first assignment cannot take the third one back.
- **What the dashboard counts**: one job. "Waiting" on the scale set's line is records, not messages. The home page, the Availability card and Activity count waiting jobs from the job observer's REST reading, where the job is one queued job throughout — and, found while testing this, **they did not count it at all** after the merge with the landscape page: the one classification of what a job asks for did not know a scale set's name. It does now (`askContext`), with scale sets on. Spend is untouched: a job that never ran has no minutes.

### R25.3 Never leave a job assigned without a runner (changes R23.3)

Before this run a job assigned with no slot "waited, assigned, with GitHub's take-back running" and that was a cost. Now it is a hazard: **three assignments, then the job stays assigned and nothing more was seen to happen**, while its run shows "queued" to its user. Whether a runner that registers after the third assignment is given the job was **not measured**.

1. **The hard rule.** The capacity a scale set reports is the runners it holds plus the slots that are actually free for it right now: `capacity = max(live, min(live + offered, room))`. It was `max(live, assigned) + offer`; the `assigned` is gone. A job that is assigned and has no slot no longer raises the number, so GitHub is never told there is room that is not there, and a job taken back for want of a slot is **not given again until a slot frees** — it waits queued, with its remaining assignments unspent. (That GitHub holds back a job that was *taken back* while 0 is reported, as it holds back a new one, is our reading of L-06 and was not measured: the capacity was 1 throughout the take-backs of the run.)
2. **The count is looked at again at the claim**, as before: a runner told to start registers only if GitHub still counts more assigned jobs than the scale set has runners.
3. **A finding, because the user cannot see it.** A job assigned for longer than `SCALE_SET_ASSIGNED_NOTICE_SECONDS` (60; 0 switches it off) with no runner started is written to the scale set's history once per assignment, logged, shown on the scale set's line with the reason no runner was started, and listed in the strip at the top of the home page. On the **third assignment** it is said at once and louder: GitHub will not offer the job again; free a slot of the kind or cancel the run.
4. **`SCALE_SET_CLAIM_AFTER_TAKE_BACK` stays `refuse`.** The setting decides what a runner does that comes to register when GitHub's count shows no job for it. With assignments following a take-back at once, that moment is now rare: a late runner usually finds the job assigned again and passes the count, **and nothing is refused** (tested). The setting bites only in the seconds between a take-back and the next assignment, when the server reports no room, or when the job was really cancelled. `register` would then register a runner for a job that may never come: it holds a slot idle until the idle withdrawal (two minutes), and in the real-cancel case that is all it does. `refuse` costs one more launch, about ten seconds for a container. And the one case where registering late might rescue a job — after the third assignment — is not this setting's case at all: there the count still shows the job, so the runner registers under either value. `register` is now limited to jobs taken back in the last 15 minutes, so that an old record cannot justify a registration.

### R25.4 The totals are shown, not believed (R23.3, R24.4 item 2)

Runners are started for `assigned − runners the server holds for the scale set`, as before, and the only number taken from GitHub is `assigned`. `running`, `busy`, `idle` and `registered` are stored and shown as GitHub's and enter no decision. The reported case is a test: a restart while a job is assigned and has no runner, the new session's first totals saying assigned 1 and busy 1 — the runner is started. A second test writes totals that claim everything is in hand; the runner is started all the same.

### R25.5 The session's id is kept, and whose it is (R16)

The id of the open session is stored with the scale set (`scale_sets.session_id`). **It is an identifier, not a credential**: with it alone a poll is refused (the queue's token is needed) and so is a close (the admin token is needed); the queue's address and both tokens are held in memory only and are never stored. Tested.

- **A clean stop** closes the session and forgets the id.
- **A crash** leaves the session at GitHub, where (REPORTED) it would block a new one for longer than a minute. The next start closes it by the remembered id and then opens its own: no waiting, no refusal on the way.
- **Two servers on one set of data, by mistake.** The second closes the first's session by the remembered id and opens its own — it cannot tell a live predecessor from a dead one. Found while writing this test: the first would then have closed the second's session in turn, and so on for ever, each start of a job at the mercy of which one held the session that second. Now a process remembers which session it opened itself; an id in the data that replaced its own was written by another process, and **is not closed**. The first server asks for a session every 30 seconds, is refused, starts nothing for the scale set, and says on the dashboard that another Running Man process uses its data ("Run one server only"). One runner is started per job, by the one that listens.
- **Two installations on one organization, by mistake** (separate data). The second knows no session id, is refused, closes nothing, and says another listener holds the scale set.

### R25.6 Which job is which, with the reported names (R23.4)

Unchanged in substance, now with the names as reported. `JobStarted` names the runner (`runnerName`, `runnerId`): the server's own runner row of that name, started for that scale set, is the job's runner. "For" is filled from that message with no request: `ownerName`/`repositoryName`, the workflow file from `jobWorkflowRef`, the job's name from `jobDisplayName`, and — new — a link to the run built from `workflowRunId`, replaced by the job's own page once the REST job is found. The REST job is the one whose `runner_name` is that runner's among the jobs of run `workflowRunId`: one request, and right for a run of several jobs (tested with two jobs of one run). Every field may be absent: a message without `runnerRequestId` is read as request id 0; an announcement (`JobAvailable`) without one is still refused, because there the id is what must be sent back.

### R25.7 Sharing slots between organizations: decision 3, with numbers (replaces the "provisional" of R23.3)

**Decided by the owner on 2026-12-30: (c), and built in slice B2 — R26 says how.** The text below is the case as it was put to the owner, kept as written.

The numbers: the gate is immediate (0 s); a job assigned with no runner has 300 seconds; it gets three assignments; after the third, nothing. With *k* organizations sharing the slots of one kind:

| | (a) Offer every free slot to all at once | (b) In turns | (c) **Recommended: never offer one slot twice** |
| --- | --- | --- | --- |
| Rule | Every organization's scale set reports every free slot. | Each free slot is offered to one organization at a time for a dwell *D*, then the next. | While there are at least as many free slots as organizations: each has one on offer, all the time. When there are fewer: the free slots go round in turns of *D*, and an organization that already has a job assigned and no runner is served first. The sum of what is offered never exceeds what is free. |
| When there is room | A job is assigned at once. | A job waits for its organization's turn: up to (*k*−1) × *D*. | A job is assigned at once. |
| When the pool is full and several wait | Every time a slot frees, **every** waiting organization is given a job at once (0 s) and one gets the slot. Each of the other *k*−1 jobs has spent one of its three assignments and sits assigned. If no slot frees for it within 300 s it is taken back, and the next freed slot does the same again. With jobs longer than five minutes and three organizations, a job can lose three times: **then it is in the state nobody has measured — assigned for good, "queued" to its user.** | One organization is given a job; the others' jobs stay queued at GitHub, untouched. | As (b). |
| A slot idles | Never. | *D* for each organization in turn that has nothing to run. | Only when there are fewer free slots than organizations, and then as (b). |
| How long is *D* | — | The gate answered in 0 s, so *D* need only cover ending the held poll and one answer: **10 seconds** is ample. (R23.3 feared minutes; that fear is gone.) | The same. |
| Worst extra wait for a job, 3 organizations | None, until the third lost race. | 20 s, always, even with the pool empty. | None with room; 20 s when the pool is tight. |

**The recommendation is (c).** In plain words: *a free slot is promised to one organization at a time.* What a user would see: with room in the pool, their job starts in about the time a runner takes to start — ten seconds for a container, as reported. With the pool tight and other organizations waiting too, their job may sit "queued" up to about ten seconds per other organization longer before it is taken, and it is then started at once. What they would never see by our doing: a job that shows "queued" for ever because it was given three times to a pool that had no slot for it. (a) is simpler and never idles a slot, and it was the right choice had a take-back cost nothing; at three assignments and an unmeasured end it is not. (b) alone pays 20 seconds on every job for a danger that exists only when the pool is tight.

(c) is the hard rule of R25.3 carried across organizations. It differs from the `all_then_turns` policy that is in `planScaleSets` today in one point: that one offers every free slot to all while nobody is owed, and so still has the race for the *last* free slot. Building (c) means a fourth policy, or changing that one. One refinement worth having and not designed here: the job observer sees queued jobs that name a scale set, through REST, about once a minute — the turn could go first to an organization known to have one, instead of blindly round.

What is still not measured and bears on this: whether a job that was taken back is held by a capacity of 0 like a new one (R25.3, 1); two scale sets competing for one slot against GitHub itself (R19 item 17); whether a late runner gets a job after its third assignment — if it does, (a)'s worst case is a long wait and not a stuck job, and (a) could be reconsidered.

### R25.8 "By demand, with a small standing minimum" (R23.6)

The owner's earlier preference was for a small number of runners kept ready. For scale sets R23.6 proposed none, and named what would overturn that: GitHub taking a job back sooner than a runner can be up. **REPORTED: 300 seconds to the take-back, and 10 seconds from assignment to a started job for a container** (started by a script on the operator's machine; through Running Man's own worker it is the same start plus the host's next poll, a few seconds — not timed live). So a container has thirty times the time it needs, and **no standing minimum is needed for the take-back's sake**. What a standing runner would buy is the ten seconds, and what it costs is a slot tied to one organization while it idles — the thing this feature is for. The proposal stands: **by demand only for scale-set targets; registration targets keep their standing minimum as today.** **Decided by the owner on 2026-12-30: yes, by demand only; to be looked at again for kinds that boot a machine.** For a kind that starts slowly (a cloned machine) the question is whether its start fits into 300 seconds with room to spare; none is offered through a scale set yet, and R19 item 13 stands.

### R25.9 The name (replaces the scheme of R24.1; settles R19 item 19)

Owner, 2026-12-30: `running-man-linux-arm64` for a container, `running-man-macos-arm64` for the Mac, `running-man-linux-arm64-sbx` for a sandbox. The name is `<prefix>running-man-<os>-<arch><suffix>`, `darwin` written `macos`, and the suffix comes from a fixed table and from nowhere else:

| Way of running | On | Suffix |
| --- | --- | --- |
| `docker-container` | Linux | none |
| `tart-vm` | macOS | none |
| `docker-sandbox` | Linux | `-sbx` |
| `proxmox-vm` | Linux | `-vm` |
| anything else, or one of these on another system | | **no name: creating the scale set is refused** (`no_name_for_kind`) |

A name cannot be changed once workflows use it, so none is made up from what a host happens to report. The first build appended the method's full name; no scale set of a second method was ever created, so nothing is renamed. `-vm` for Proxmox is our choice by the same pattern, not the owner's word; it is in the table so that the name exists before the kind does, and the owner may change it until then.

## R27 — Brought up to `main` after release 0.12.0 (2026-12-31)

`main` moved from the 0.10.1 era to past 0.12.0 while this branch stood: a server-wide runner image that follows the release (#120, #125), CPU hints (#123), the macOS guest kind (#121, #127, #130), and the update of a host's worker from the dashboard with a drain (#128). Merged, not rebased. Built and tested against the stand-in only; nothing here was run against GitHub.

**R27.1 The change number is 12.** `main`'s 11 is the worker's update. The two empty placeholders are gone and scale sets follow directly. No database has the old numbering (data-model.md).

**R27.2 A host drained for an update.** The capacity step already treats such a host as drained (`updateHold`), so what it leaves for scale sets is nothing: no free slot, not available. Two things were missing and are built. (a) The plan for scale sets used what each host's capacity step had found up to 30 seconds earlier; a drain that begins between that step and the plan (an operator's press, another host's update ending) would have had a runner started on the draining host and its slot promised. The plan now reads the host itself, at the instant it plans, by everything a start is held to (`mayStartNow`: desired state, a hold, a test guest's room, the launch gate, which closes for an update). (b) The reason was not said: every scale set of the kind read "no host". It now says the host is drained for an update, or that the kind is held. **Decided:** an update's drain is treated as any drain: an idle scale-set runner whose job has not started is withdrawn through the scale-set interface, a busy one finishes and the update waits for it (`unfinished` counts every runner of the host), and a job given in the instant before the drain waits, assigned, for the update and is started first afterwards. It is not moved to another organization's turn and holds nothing on the host. **Not built:** telling GitHub a lower number *before* the drain is granted (a two-step drain), which would close the instant in which a job can be given under it; the instant is the same one a host dropping out has (R26.4).

**R27.3 The macOS guest and the sandboxed runner.** Both are kinds since this branch was written, each with gates of its own (`hasOwnGates`), the guest with a ceiling of two per Mac and room made for a test guest. **Decided: no scale set for either in this release.** Creation is refused by name (`kind_not_yet`), before anything is asked of GitHub; the form offers container kinds only. The name table now uses the keys those kinds were built with (`macos/arm64/tart-vm`, `linux/arm64/sbx-sandbox`; it had `darwin` and `docker-sandbox`, written before they existed), so the agreed names are kept for them. Mechanically the plan would respect the ceiling (it is in the host's share), the test room and a hold (all three make the offering unavailable to it), but none of that has been run for a scale set, and a guest takes longer to start than a container against the five minutes an assigned job has.

**R27.4 A held kind** (a hold on the offering, or one a kind's own measurements name) offers no slot: it did not before either, by way of the capacity step; it now does not from the instant of the hold.

**R27.5 The runner image, the launch and CPU hints.** A scale-set runner is launched by the same function as a standing one and carries the server-wide image; the one-job configuration is in the answer to the host's claim only; the launch script (#116) and CPU hints (#123) are the worker's and see no difference. Nothing to build; one assertion added to the wire test. The spike script keeps GitHub's own runner image by name, as its runbook and every reported run have it.

**R27.6 Time the server was not running** (`Core.startedAt`, #128). Looked at for every timer of scale sets. One had the defect: a promise left standing by a server that was killed (its session stays open at GitHub with the number last sent) was taken to stand for 60 seconds *of wall clock* since it was last heard, so after a longer stop it counted for nothing at once, and the slot could be promised to another organization while the dead session still held it — for as long as closing that session took or failed. It is now counted from this process's start at the earliest. The others are either kept in memory only (the guards' minute, the idle-withdraw time, take-over retries, the room's freshness), or measure something GitHub's own clock ran through while the server was down and so should count it (how long a job has been assigned with no runner, the gap with nobody listening), or only pass a turn on (a turn's ten seconds: after a stop the offer goes to whoever was served longest ago, which promises nothing twice).

**R27.7 Deferred from this merge** (to be filed as issues): scale sets for the macOS guest kind and for the sandboxed kind; a two-step drain for an update (lower the numbers, then drain); the live checks S-09 to S-11; the account maximum does not yet stop standing runners (R26.7 item 3), which matters more now that an update's restore fills a host with standing runners first.

## R19 — Deferred, to be filed as issues (never as inline markers)

1. Public repositories through a scale set with a per-job check (issue #26 stands; add what R2 showed: messages do not say who triggered a run). — #278 (and #26)
2. Several labels on a scale set, after L-10. — #269
3. Warm runners per account. — #270
4. Choosing a host by anything but free capacity. — #271
5. Watching `actions/scaleset` for wire changes (a scheduled comparison of the pinned commit with `main`). — #272
6. Removing repository "Administration" from an organization App that uses scale sets only. — #273
7. Routing 01 re-scoped per R17. — #279
8. *(Done on 2026-12-31, R28.3.)* **Scrub: a bare JSON Web Token and the `RemoteAuth` scheme.** `shared/scrub.ts` should mask a three-part token whole and treat `RemoteAuth <token>` as it treats `Bearer <token>` (found in increment A, R20). Belongs to increment B, where the server first holds such tokens.
9. **Run ids above 2^53 in `listRunJobs`.** The REST call takes a JavaScript number; if L-04 shows run ids that large, the comparison of L-19 and any later use needs a string form. — #274
10. ~~Increment B's grant re-planned around the reported capacity~~ Done on 2026-12-30 as R23; no issue needed.
11. **A live check of a restart after a gap without a session** (R21, U22): several jobs queued while nobody listens for ten minutes or more, then a session opened; are they assigned without anything else happening in the organization. Not in the spike (its L-16 waits three minutes with one job). — #259
12. **Read the maintainers' answers under `actions/scaleset` issues 75, 107, 133 and 162** (R21): they could not be fetched when R21 was written, and may confirm or correct what is marked as third-party report. — #272
13. **A warm, unregistered sandbox for kinds that start slowly** (R23.6): the host keeps one started and hands it the one-job configuration when a job is assigned. A worker change of its own; decided when such a kind's start time has been measured against L-08. — #270
14. **"Keep one ready" per scale set** (R23.6): a registered idle runner, as GitHub's own listener's minimum. Only if the owner asks for it. — #270
15. **No REST runner listing for scale-set runners** (R23.5, R23.8): their start and end come from messages and host reports; a sweep for strays every few minutes instead of a listing every five seconds while a job runs. — #275
16. **The job observer for scale-set targets** (R23.5, R23.8): whether it can be turned off for a target in `scale_set`, and what the cloud view and spend then read instead. — #276
17. **Checks the spike does not make** (R23.3, R23.5): two scale sets of one kind competing for one slot; lowering the capacity while a job is assigned and has no runner; whether the runner id from the one-job configuration call is the REST runner id; how long an unused one-job configuration stays valid. With item 11, these are the additions to `scripts/scale-set-spike.ts` before increment B is accepted for several accounts. — #259
18. **An enterprise-level scale set** (R24.2): one scale set and one session for every organization of an enterprise, in place of one per organization. Needs an enterprise credential and a boundary Running Man does not manage; to be read in GitHub's documentation and tried before it is designed. — #277
19. ~~The short form of a method in a scale set's name~~ Settled by the owner on 2026-12-30 and built as a fixed table (R25.9); no issue needed.
20. ~~Reconcile stored-data changes 11 and 12~~ Done when `main` after 0.12.0 was merged (R27): scale sets are stored-data change 12, straight after `main`'s 11; no issue needed.
21. **The scale-set guard reads the scale set once a minute** (R24.5): 60 of the 185 hourly requests to the Actions service. Whether that is too many is decided with L-14; reading it only before a start would be the cheaper form. — #275
22. *(Done in slice B2: a second organization's scale set of the same kind is created like the first, and they share the slots; R26.)*
23. **Whether a runner that registers after a job's third assignment is given the job** (R25.3, R25.7). Not measured in the full run; "in the repeat". Until it is, the third assignment is treated as the last chance, and said so on the dashboard. The stand-in plays it both ways (`lateRunnerGetsStuckJob`). — #259
24. **Which labels REST shows for a scale set's runner** (L-20, second half). Not measured; "in the repeat". Nothing built depends on it: the dashboard shows the scale set's name as the runner's label from its own record. — #259
25. **L-10 (label matching) and L-11 (a personal account's repository)**: not run in any of the three runs. Item 2 and FR-level support for personal accounts wait on them. — #259 (and #269 for labels)
26. **Whether a job that was taken back is held by a reported capacity of 0**, as a new job is (R25.3). The capacity was 1 throughout the take-backs of the full run. An addition to the spike, with item 17. — #259
27. *(Done in slice B2 as the policy `one_at_a_time`; R26.)* Still open from it: giving the turn first to an organization the job observer has seen a queued job for (only an organization whose job was taken back gets its turn first). — #268

## R26 Slice B2 as built: several organizations on the same slots (2026-12-30)

Built against the stand-in only. Nothing here was run against GitHub.

### R26.1 The rule

The owner's decision (R25.7 (c)): a free slot is never promised to two organizations at once. In `planScaleSets` it is the policy `one_at_a_time`, the default of `SCALE_SET_OFFER`; `all`, `turns` and `all_then_turns` remain as tested alternatives (the scale-plan tests compare all four, and with one scale set all four give the same).

- **What "promised" means.** GitHub acts on the number it was last sent, not on the one planned. For each scale set the planner is given `reported`: the capacity standing at GitHub. `exposure = max(0, reported − live)` is what GitHub may still give that scale set a job for. The rule is on that: **Σ exposure ≤ free slots**, at every instant.
- **Enough for all** (free slots, less those kept for jobs already assigned, ≥ organizations that could use one): each has one on offer, all the time, and what is left over goes round too. Nothing turns.
- **Fewer**: the scale set holding an offer keeps it for one turn (`SCALE_SET_OFFER_TURN_SECONDS`, 10) and then the next has it: an organization with a job taken back since its last turn first (it is known to have one waiting), then the one whose last turn or start is longest ago.
- **A handover is two steps.** The plan lowers the loser's number; the next organization's is raised only out of what is not promised any more, which is the case once the lower number has been sent. A lower number counts as not yet standing for 2 seconds (`OFFER_HANDOVER_MS`), so that a job GitHub gave against the higher number in the same moment is read first. A scale set whose session is lost keeps its promise for 60 seconds (`OFFER_STALE_MS`) and is then taken to stand for nothing; so is one whose held session has had no answer for 120 seconds (`OFFER_UNHEARD_MS`), so that a scale set in trouble does not hold a slot from everybody for ever. *All three numbers are ours, not measured; in those two cases GitHub may still hold the old number, and the rule can be broken until the session is back.*
- **An organization with a job already assigned and no runner is started for first**, oldest first, before anything is offered; a slot it needs is kept from the offers.
- **Standing runners**: given their slots first, as before; none is withdrawn or moved for a scale set. New: a standing runner due a slot that is promised to a scale set is started one pass later, after the lower number has gone out (`capacity.ts`, `withheld`). Without this Running Man itself broke the rule each time a standing runner was replaced late.

### R26.2 The bound

*N* organizations, *F* free slots, *F* < *N*, nobody using them: each organization has a slot on offer again within ⌈(*N* − *F*) / *F*⌉ × (turn + one pass) = that many × 15 s with the defaults. Tested: the longest time without the offer never exceeded that plus one pass (the pass on which the lower number goes out), and a job queued at any moment of the round was running within the bound plus two passes, with no assignment taken back (2, 3 and 4 organizations with one slot; 4 with two).

### R26.3 What building it showed: no turn at a busy slot

The capacity reported for a scale set is never below its live runners (R25.3). So at the instant a job ends, GitHub sees capacity 1 and nothing running, and gives the same scale set its next queued job — before any message has reached the server. That job is then assigned, and the rule starts assigned jobs first. **Under sustained demand the organization holding a slot keeps it, and one without a runner waits for that queue to empty.** Tested and stated, not hidden: two organizations, one slot, six jobs each run as six and six. Nothing is lost and no assignment is spent.

`SCALE_SET_YIELD=in_turn` (built, off): a job given on a slot its own scale set's last job ended on, and not on an offer, gives way once to each organization that has not been served since that scale set's last start. The other organization is offered the slot (two steps, as ever), runs one job, and the job that gave way is started next. Tested: equal shares, never more than two starts of others between two of one's own (one with a single slot). Its cost is the reason it is off: the job that gives way sits assigned with no runner. Past 300 s it is taken back (one of three assignments), and then it matters whether a taken-back job is held by a capacity of 0 and what a late runner gets — R19 items 23 and 26, not measured. It remains the owner's decision (spec.md, open decision 12).

### R26.4 What can still break the promise

A host lost, or an operator lowering what a host may hold, between GitHub's assignment and the start. The job is assigned with no slot; it is first for the next free slot; the dashboard says "job assigned, waiting for a slot", and after `SCALE_SET_ASSIGNED_NOTICE_SECONDS` what B1 already says. An account's maximum lowered in that same moment keeps the job waiting too, by the operator's own doing.

### R26.5 Not measured, and played both ways by the stand-in

| Question | Stand-in setting | Default (assumed) | Tested both ways |
| --- | --- | --- | --- |
| Is a job that was taken back held by a capacity of 0, like a new one? | `capacityHoldsTakenBackJobs` | yes | yes: held, it waits unassigned and its organization has the next turn; not held, it is assigned again, is started first when a slot frees, and reaches its third assignment after 600 s |
| What becomes of an assigned job when a lower capacity is reported under it? | `capacityLoweredUnderAssigned` | it stays assigned | yes: stays, or is taken back at once |
| Does a runner that starts after the third assignment get the job? | `lateRunnerGetsStuckJob` | yes | yes |
| Are jobs queued through a gap of more than ten minutes assigned when sessions open again? | `assignAfterGap` | yes | yes, with two organizations and two jobs each |
| Two scale sets, one slot, a job each | — | the second stays queued, unassigned | one way only: it follows from the capacity being an immediate gate (reported) |

The live checks that settle them are S-01 to S-08 in docs/scale-sets.md, rows of the same names in evidence/README.md (S-09 to S-11, added with R27, are about hosts that are updated or held).

### R26.6 Requests (SIMULATED)

One hour, a poll held 50 s and renewed only on a change. With room for all: 72 polls per scale set, as alone. A turn that ends costs two polls. Two organizations, one free slot, idle: 362 polls (360 of them renewals) against 145 with room. Four, one slot, idle: 648 (431 renewals). Four, three slots, idle: 1,442 — every scale set is renewed every ten seconds. Under load (a one-minute job of each every five minutes, one slot): 302 polls for two (24 jobs), 387 for four (48 jobs); no assignment taken back in any. What the Actions service allows is not measured (L-15); the turn length trades these numbers against the bound of R26.2.

### R26.7 Deferred from slice B2

1. Mode `scale_set` (no standing runner for an organization): T064, not built. — #278 (and #26) — #265
2. Pausing an account (the `paused` member of `PATCH /api/accounts`): not built; the columns exist. — #269 — #266
3. The account maximum applied to standing runners. — #270 — #267
4. The spike script's additions (T062): the checks are written as operator steps S-01 to S-08 instead, made with Running Man itself; no script. — #271 — #259
5. Free slots shared over hosts and both ways with drains and holds (T030) is covered for one host in the integration tests; two hosts are covered by the pure planner's tests only. — #272 — #264
6. The turn going first to an organization the job observer has seen a queued job for. — #273 — #268

## R28 The owner relaxed the one-slot promise (2026-12-31)

**Decision, typed by the owner on 2026-12-31, after an independent review of slices B1 and B2:** the owner does not need "a free slot is never promised to two organizations at once". The rule of R26 stays in the code as an option and is no longer the default. Nothing above is rewritten: R25 and R26 say what was decided and built on 2026-12-30, and this entry says what holds from here.

### R28.1 The default: `SCALE_SET_OFFER=all`

Free slots are offered to every scale set of the kind at once: each is told of the free slots of its kind, capped by its own account's maximum. No turns and no handover on the default path. The consequence is accepted and said plainly in `docs/scale-sets.md` and on the row: on a full pool two organizations can each be assigned a job for one slot; one runs; the other waits as assigned.

**The rule that carries the design: an assigned job is never stranded while a slot of its kind is free.** Built as:

- an assigned job with no runner is started before any standing runner and before any new offer. A standing runner that is due does not take a slot while an assigned job of that kind waits, unless free slots elsewhere cover the job (`owedOfKind`, `src/core/scale-set-room.ts`; `src/core/capacity.ts`). The slot it leaves stays in the host's room, so the plan that runs after the host's capacity step in the same pass starts the job;
- order among waiting jobs: the scale set that has been owed longest first, across organizations, one for each organization in a round (`owedSince`; the order `planScaleSets` already had);
- looked at again at the moment of the start (`roomNow`, read with nothing awaited) and at the moment a number is sent (`capacityToSend`: never more than the runners that live plus what is free at that instant);
- across a restart the waiting job is known again from the new session's first totals. **Open (#258):** until that first answer the server does not know of it, and a standing runner due in that moment can take a slot that frees (issue text 03);
- across a drain, an update's drain and a held kind: the job waits and is first afterwards. A scale set whose state is `no_host` counts as owed for this, since the host that comes back has its capacity step before the scale sets are planned;
- the number is still lowered when places fill, and a held poll is ended to send it; nothing waits on its arrival and no slot is held back because a lowering poll failed or was limited.

What GitHub does with the job that waits is **REPORTED, not verified, and reported for one organization only** (run of 2026-12-30, R20): taken back after 300 seconds, three assignments in all, after the third it stays assigned. Whether a taken-back job is assigned again at once whatever number was reported is not measured; the stand-in plays both (`capacityHoldsTakenBackJobs`), and the suite of the default covers both.

### R28.2 `one_at_a_time` is kept as an option, with known gaps that are not closed

Kept because it is built and tested, and because an operator for whom an assignment with no runner is costly may prefer turns. Off by default; choosing it is said in the log at start and on every row. `SCALE_SET_YIELD=in_turn` is tied to it and ignored, with a warning, under any other rule. The review's findings S1 and S2 are **not fixed** for it, by the owner's decision, and are documented as known gaps:

- S1 (#256): the promise is given up on timers while GitHub may still hold the higher number: 60 seconds after a lowering poll that fails (`OFFER_STALE_MS`), 2 seconds after one that was answered (`OFFER_HANDOVER_MS`), two minutes after a session was last heard (`OFFER_UNHEARD_MS`);
- S2 (#257): across a restart, a job assigned while the server was down is known only from the new session's first totals, and a slot can be offered to another organization before they are read.

- a third (#256), found when the stand-in was made stricter (a lower number counts only when the poll that carried it is answered, `lowerCapacityCounts`): GitHub may assign one more job in the very answer to the lowering poll. Against that stand-in the fuzzed test of the promise fails and `in_turn` does not alternate. The option's suites run with the earlier model (`arrival`), and one test says what still holds under the stricter one. Not measured.

`turns` and `all_then_turns` stay as tested alternatives; nothing was removed from the planner, because `one_at_a_time` uses all of what served the strict default.

### R28.3 What the same review found and what was done (not about sharing)

- S4: an idle registered runner of a scale set that no longer listens (Remove; back to registration; switched off) is withdrawn, so Remove ends. **Decided: switching off leaves the scale sets at GitHub** (a switch may be set back; deleting breaks workflows) and leaves nothing held on hosts: sessions closed, idle runners withdrawn, busy ones finish, and the operator is told what is left and how to remove it.
- S5: an organization that stops being served has its scale sets removed first and its runner group deleted only when they are gone; visible after ten minutes, restart-safe.
- S6: an address GitHub answers with is used only when it is `https` on the configured GitHub host or under a reviewed list of GitHub's suffixes (`ACTIONS_SERVICE_HOST_SUFFIXES`, one entry: `.actions.githubusercontent.com`, from GitHub's documentation of what a runner must reach — **not measured**: the reported runs recorded no host names). No request follows a redirect. A refusal is a hold on the row; no token is sent. The override for tests is an injected function; no setting reaches it.
- S7: an empty poll answered sooner than a second is followed by a wait that doubles to thirty seconds and starts over with a real message.
- Two claims that arrive together for one job that is left: exactly one passes (before, each counted the other and both were refused; found while writing the test for it).
- R19 item 8 is done: `RemoteAuth <token>` is scrubbed, and a three-part token standing alone is masked whole.
- Timers kept in memory read a clock that only goes forward (`Core.monotonic`, `performance.now()` in the server). `nextAttemptAt` stays on the wall clock: it is shown to the operator as a time.

### R28.4 Deferred from this round

1. `one_at_a_time`: the promise given up on timers, and a job assigned in the very answer to the lowering poll — #256
2. `one_at_a_time`: a slot offered twice across a restart — #257
3. The default rule: after a restart a waiting assigned job is unknown until the new session's first totals — #258
4. The live checks S-01 to S-20, with the open checks of R19 — #259
5. An hour of requests under the default rule with fewer slots than organizations — #260
6. An explicit "leave it at GitHub" for a removal GitHub will not complete — #261
7. "Update all" and a host that scale sets rightly leave empty — #262
8. `nextAttemptAt` is kept on the wall clock — #263
9. Integration tests of shared slots over two hosts — #264
10. Scale sets for the macOS guest kind and the sandboxed kind — #280
11. A two-step drain for an update of a host that scale sets use — #281

## R29 What the first run of Running Man itself on a scale set found (2027-01-01)

REPORTED by the operator, not verified by us: [evidence/live-run-2027-01-01.md](./evidence/live-run-2027-01-01.md). One organization, one scale set for Linux ARM64, one slot, the default rule, server and workers 0.13.0 and then 0.13.1. Nothing above is rewritten; this entry says what the run found, what was read in the code for each finding, and what holds from here. None of the answers has been run against GitHub.

### R29.1 A job assigned to a draining host (#298): the number no longer counts a runner on a host that starts nothing

**Found in the code, not inferred:** `capacityToReport` returned the scale set's live runners whenever it was not being served, and `capacityToSend` never went below them (R25.3, FR-021: "never less than its live runners"). So through a drain with one job running the poll carried 1. GitHub gives a scale set its next queued job in the instant one of its jobs ends (R26.3), before the host has reported the runner's end and before any message has been read: at that instant the 1 was still standing at GitHub. Nothing that happens here afterwards can take that assignment back. The guide had named this case and accepted it ("the same can happen once more when a job ends on a draining host"); the run showed what it costs: a job assigned for the rest of the drain, and GitHub's take-back if the drain outlasts five minutes.

**What holds now.** The runners in the number are those on a host where another runner of the kind could be started at this instant (`runnersToCount`, `startsRunnersNow`: the host's last capacity step found it able, and nothing has closed it since — the same reading `roomNow` gives for free slots). A host that is draining for an update, held, drained, stopped, out of contact or not yet checked after a start contributes neither free slots nor its runners. The lower number goes out when the host stops starting runners, so it is already at GitHub when the runner ends. Starts, the claim and the account's maximum still count every live runner. FR-021 is amended. This is way (c) of decision 12 in one narrow case: not to make a turn, but because the slot cannot be used.

**ASSUMED, not measured, and a change of course:** that GitHub ends no job that is already assigned or running when the number it is sent is below them. *(REPORTED since, by the operator on 2027-01-02 for 0.15.2, one organization, one host, the Drain button: a job ran on for 3 minutes 31 seconds at a number of 0 and succeeded; `evidence/live-run-2027-01-02-s21.md`; not verified by us; an update's drain was not run.)* R23.3 kept the number at the live runners precisely because "what telling GitHub a number below the running jobs does is unmeasured and there is no reason to find out in production". There is no other way to keep the next job from a host that starts nothing: while the job runs GitHub counts one assigned, and it gives the next the moment that count falls below the number it holds, so the number must be lower before the job ends. The run of 2027-01-01 is the reason to find out; until S-21 has been seen, a drain under a running scale-set job is the place to watch. The number's stated purpose is what may be assigned (R9); the stand-in plays an assigned job with no runner both ways (`capacityLoweredUnderAssigned`) and a running one as unaffected. Live check S-21.

**Left as it was:** a scale set that is held, paused or being removed still reports its live runners, so a job can still be assigned to it in the instant one of its jobs ends (R29.5, item 1). A job given in the instant *before* a drain begins still waits through it (#281).

### R29.2 A false, lasting "GitHub took it back" (#299)

**Found in the code:** a `JobCompleted` with `canceled` and no runner named makes the job row `taken_back` (contracts §5), for a take-back and for a run its user cancelled alike; the row's sentence counted every such row with no end but `closeAsGone` after 24 hours, and only while a loop ran. The run that was cancelled as its runner started produced exactly that message (a runner had been launched, and the job had not begun on it).

**The messages cannot tell the two apart**, as far as any report goes: both are `JobCompleted(canceled)` with no runner (evidence, the runs of 2026-12-30). What the messages carried on 2027-01-01 was not recorded. So what Running Man knows decides: **a job for which a host had already started a runner was not waiting for a slot**, whichever of the two it was. The state stays `taken_back` — a job that is given again must still be known as the same job (contracts §9, test 5) — and the event written with it says `waited: runner` or `slot`.

**The rule for what is shown.** Take-backs of a job that is assigned now: until it runs. A job taken back and not given again: only with `waited: slot`, and until the first of — the next job of the scale set that starts; 24 hours; the operator's **Seen** (`POST /api/scale-sets/{id}/acknowledge`). Worked out from the job rows and two kinds of event; nothing stored was changed and no column added. Events written before this carry no `waited` and count as `slot`: they lapse by the same rule.

### R29.3 "Running" forty seconds late, and a finding about a job that had its runner (#300)

**Found in the code:** the row's "running" and "waiting" were counts of job rows, and a row becomes `running` only with `JobStarted`; the finding "given … with no runner started" and its event counted rows in state `assigned` older than the notice time, and never looked at a runner. Its clock was right: it counts from when the server recorded the assignment. The report's "for 1 min, six seconds after the runner was busy" fits the job of S-10, which had waited 54 seconds for its host: 60 seconds after its assignment it had a busy runner and no `JobStarted` yet. Which job the operator saw it on was not reported.

**What holds now.** A runner counts as started for a waiting job when a host has taken its launch and no job record names it (contracts §7). A busy one makes a job "running, as its runner reports" until `JobStarted` names it. The finding is made only for jobs beyond those runners. A launch no host takes is still a finding, and so is a job that an idle runner has stood beside for longer than the notice time.

**Not known:** why `JobStarted` came about 40 seconds late. A poll that is open when a message arises was expected to bring it at once (L-05 reports the hold for an *empty* poll). One thing to look at in the next run: whether the poll open at that moment had been ended early here to send a new number, and whether GitHub then delivers to the ended request first.

### R29.4 The row's "More" (#301)

The text was written for `one_at_a_time` when that was the default and not changed with R28. It is now one paragraph for each rule, chosen by the rule the server reports with the scale set (`sharing.rule`).

### R29.5 Deferred from this round

Issue texts are in the pull request that carried this entry; none is filed from the code.

1. A scale set that is held, paused or being removed still reports its live runners.
2. Live check S-21, and the checks of 2027-01-01 that one organization could not show.
3. Why `JobStarted` arrives late.
4. A job that waits only because its scale set's one slot is busy turns the strip amber after two minutes: the owner's to decide.

