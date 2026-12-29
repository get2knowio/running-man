VERDICT (AGAINST A LOCAL STAND-IN — NOT AN OBSERVATION OF GITHUB): GO — the four deciding checks passed (L-01, L-05, L-13, L-18). 16 of 20 passed, 0 failed, 1 not determined, 1 not applicable in this flow, 2 not run.

# Scale set spike report

**Produced against a local stand-in, which is written from the same reading of GitHub's client as the code under test. It shows that the script and the calls hold together. It observes nothing about GitHub.**

- Started: 2026-12-29T23:02:45.167Z; lasted 0 minutes.
- What was tested: one organization (`<org>`), one private repository in the spike's own runner group (`<repo-in-group>`), one private repository outside it (`<repo-outside>`).
- Client: `actions/scaleset` read at commit `8acc0ce`; requests built by `shared/scale-set-wire.ts`.
- How the first job reached the scale set: it was ASSIGNED DIRECTLY (JobAssigned with no JobAvailable before it); no acquire call was made for it.
- How the second job reached it: it was ASSIGNED DIRECTLY (JobAssigned with no JobAvailable before it).
- Messages: 7 job message(s) delivered (JobAssigned × 3, JobStarted × 1, JobCompleted(succeeded) × 1, JobCompleted(canceled) × 2); 0 acquire call(s) made; latest totals: available 0, acquired 0, assigned 0, running 0, registered 0, busy 0, idle 0; 3 different job id(s) among them. Each is listed under "Messages" below.
- Cleanup: everything the run created was removed.

This report holds shapes, counts, timings, the protocol's own message type names and result words. It holds no account, repository, person or host name, no id that identifies them, no address, no token and no one-job configuration.

## Checks

Deciding checks are marked **[GO/NO-GO]**.

### L-01 **[GO/NO-GO]** — PASS

Permissions and plan: this App obtains an admin connection and creates a scale set in a runner group of its own.

- Organization permission "Self-hosted runners": write. Repository "Administration": write; "Actions": read; "Metadata": read.
- Registration token and admin connection obtained; the exchange took 1 request(s) (more than one: a new registration token was not usable at once).
- Created with the name as its only label: 1 label(s) came back, group as asked: yes, updates disabled: yes. Read back by id and by name: the same set.

### L-02 — PASS

The admin token's lifetime, and that the exchange can be repeated.

- The admin token ends 60 minutes after it is issued.
- A second exchange straight after the first succeeded.

### L-03 — PASS

Whether the service accepts a plain User-Agent and bodies without the Go encoder's extras.

- exchange with a plain User-Agent: accepted; create without createdOn: accepted; session without the nil session id: accepted. The plain forms are accepted.

### L-04 — PASS

The magnitude of request ids and run ids.

- Request id: 1 digit(s), the value 0, below 2^53. Run id: 11 digit(s), below 2^53. A request id of 0 names no job: nothing can be keyed on it, and an acquire call could not name this job.

### L-05 **[GO/NO-GO]** — PASS

The long poll from this stack: held, answered 202, over a reused connection and over fresh ones.

- As they come (the runtime may reuse the connection): 3 polls answered "nothing" after 0, 0, 0 s. On connections of their own: 2 polls answered "nothing" after 0, 0 s. The runtime does not say which connection a request used; only the timings are observed.
- Held and answered 202 both ways.

### L-06 — PASS

What a reported capacity of 0 does to a waiting job.

- With capacity 0 for 0.002 minutes: no job message; totals available 0, acquired 0, assigned 0, running 0, registered 0, busy 0, idle 0. Then with capacity 1 for 0.002 minutes: JobAssigned at 0 s; totals available 0, acquired 0, assigned 1, running 0, registered 0, busy 0, idle 0. Nothing of the job was visible while capacity 0 was reported, in messages or totals; it came once capacity 1 was reported (JobAssigned).

### L-07 — NOT APPLICABLE

How a job reaches the scale set: announced to be taken, or assigned directly; and where it is announced, whether it is announced again and can be taken later.

- The first job was ASSIGNED DIRECTLY (JobAssigned with no JobAvailable before it), 0 s after asking; totals available 0, acquired 0, assigned 1, running 0, registered 0, busy 0, idle 0.
- No acquire call was made for it: it was assigned without being announced.
- Its first message carried 1 label(s); queue time present: yes; scale set assign time present: yes.
- NOT APPLICABLE IN THIS FLOW: the second job was assigned directly. It was never announced, so there was nothing to leave untaken and nothing to take late.
- Its request id is 0: an acquire call would have nothing to name, and none was made.

### L-08 — NOT DETERMINED

A job assigned to the scale set and given no runner: what GitHub does, and when.

- Assigned and watched for 0 minutes with no runner: JobAssigned at 0 s; nothing was taken back; totals available 0, acquired 0, assigned 1, running 0, registered 0, busy 0, idle 0. Run again with a longer --wait-assigned for the full picture.

### L-09 — PASS

Message ids across sessions, and a new session's first totals.

- First session's totals: available 0, acquired 0, assigned 0, running 0, registered 0, busy 0, idle 0.
- Last message id of the earlier session: 1 digit(s). First message id of the new session: 1 digit(s) — ids CONTINUE across sessions. The new session's first totals: available 0, acquired 0, assigned 0, running 0, registered 0, busy 0, idle 0. The job that waited while nobody listened: reached the new session within 2 minutes (JobAssigned at 0 s).

### L-10 — NOT RUN

Several labels: which ways of naming a scale set match (optional).

- Optional; run with --labels.

### L-11 — NOT RUN

A personal account's private repository can have a scale set (optional).

- Optional; run with --personal-repo.

### L-12 — PASS

The runner group id of the Actions service equals the REST id.

- The two ids are equal.

### L-13 **[GO/NO-GO]** — PASS

The boundary: a job of a repository outside the runner group is never announced.

- Nothing was announced in 0.002 minutes; totals stayed available 0, acquired 0, assigned 0, running 0, registered 0, busy 0, idle 0.

### L-14 — PASS

A second session on one scale set, and how long an abandoned session blocks.

- A second session while the first is open: conflict (status 409, type name of 33 characters).
- 0.002 minute(s) after a session was abandoned, a new one was still refused (conflict (status 409, type name of 33 characters)); closing the abandoned one by its remembered id let a new one open at once.

### L-15 — PASS

Rate-limit headers of the Actions service, and what the REST allowance was charged.

- Rate-limit headers on 5 Actions service answers: none.
- Around the one-job configuration, the REST allowance went down by 1 (one REST listing was made in between).
- Over the whole run the installation's REST allowance went down by 11 (same reset window: yes), while the spike made 25 polls and 54 Actions service requests in all, 8 REST requests for the credential exchange, and a handful of REST reads. A running server on the same installation spends from the same allowance.

### L-16 — PASS

What a job shows while its scale set has no listener.

- With a listener connected and no runner for the job: queued / waiting for a runner.
- With the scale set in place and no listener for 0.002 minutes: queued / waiting for a runner.

### L-17 — PASS

What a job shows when it names a scale set that was deleted.

- 0.002 minutes after naming a scale set that was deleted: queued / waiting for a runner.

### L-18 **[GO/NO-GO]** — PASS

A job on the stock image: the one-job configuration starts a runner that takes one job and is gone.

- One-job configuration received 0 s after the job reached the scale set: 320 characters (not shown, not stored). It belongs to the scale set, not to a job: GitHub gives the runner whichever job of the set waits.
- Started 0 s after the job reached the scale set, on the runner the configuration registered; request id equal to the first message's: both are 0, which says nothing; taken back before it started: 0 time(s). Ended: result succeeded, 0 s from runner assignment to finish. Totals available 0, acquired 0, assigned 0, running 0, registered 0, busy 0, idle 0. Messages since the runner was asked for: 2.
- After the job the runner's registration is gone.

### L-19 — PASS

Whether a message's job id is the REST job id.

- The message's job id is not a number (36 characters); REST lists 1 job(s) for the run; NONE has that id.

### L-20 — PASS

Whether a scale set's runner is in the REST runner list.

- Read back through the Actions service before it started: there.
- The REST list of the runner group holds 1 runner(s); the scale set's runner is IN it.

## Also observed

- The first job's message names its owner and repository: the ones asked for.
- Cancelling a job that reached the scale set and has no runner sends: JobCompleted(canceled) at 0 s; totals afterwards available 0, acquired 0, assigned 0, running 0, registered 0, busy 0, idle 0.
- Removing a registration no runner ever used: removed.
- A waiting job that is cancelled sends: JobCompleted(canceled) at 0 s; totals afterwards available 0, acquired 0, assigned 0, running 0, registered 0, busy 0, idle 0.

## Messages

Every message the scale set's queue delivered and every acquire call made, in order: seconds from the start of the run, the step, the capacity that poll reported, how many digits the message id has, the type, which job of this run it is about (numbered in the order their job ids were first seen: the same number means the same job id), how many digits the request id has (and whether it is 0), the result word, whether a runner is named, and the totals that came with it. Where one message held several entries, each has a line. No job, repository or runner is named.

- +0 s, step 9, capacity 1 reported | message id of 1 digit(s) | JobAssigned, job #1, request id of 1 digit(s), the value 0, below 2^53 | totals: available 0, acquired 0, assigned 1, running 0, registered 0, busy 0, idle 0
- +0 s, step 11, capacity 1 reported | message id of 1 digit(s) | JobStarted, job #1, request id of 1 digit(s), the value 0, below 2^53, runner: the spike's | totals: available 0, acquired 0, assigned 0, running 0, registered 0, busy 0, idle 0
- +0 s, step 11, capacity 1 reported | message id of 1 digit(s) | JobCompleted(succeeded), job #1, request id of 1 digit(s), the value 0, below 2^53, runner: the spike's | totals: available 0, acquired 0, assigned 0, running 0, registered 0, busy 0, idle 0
- +1 s, step 12, capacity 1 reported | message id of 1 digit(s) | JobAssigned, job #2, request id of 1 digit(s), the value 0, below 2^53 | totals: available 0, acquired 0, assigned 1, running 0, registered 0, busy 0, idle 0
- +1 s, step 14, capacity 1 reported | message id of 1 digit(s) | JobCompleted(canceled), job #2, request id of 1 digit(s), the value 0, below 2^53, runner: none | totals: available 0, acquired 0, assigned 0, running 0, registered 0, busy 0, idle 0
- +1 s, step 15, capacity 1 reported | message id of 1 digit(s) | JobAssigned, job #3, request id of 1 digit(s), the value 0, below 2^53 | totals: available 0, acquired 0, assigned 1, running 0, registered 0, busy 0, idle 0
- +1 s, step 16, capacity 1 reported | message id of 1 digit(s) | JobCompleted(canceled), job #3, request id of 1 digit(s), the value 0, below 2^53, runner: none | totals: available 0, acquired 0, assigned 0, running 0, registered 0, busy 0, idle 0

## Steps

- 1. Read what the installation may do, and that both repositories are private — 0 s
- 2. The credential exchange, twice — 0 s
- 3. A runner group of the spike's own, and its id as the Actions service gives it — 0 s
- 4. Create the scale set, read it back by id and by name — 0 s
- 5. The plain forms: a plain User-Agent, no zero createdOn, no nil session id — 0 s
- 6. Open a session, then a second one on purpose — 0 s
- 7. Long poll with nothing queued: three times as they come, then twice on connections of their own — 0 s
- 8. The boundary: a job from the repository outside must not be announced (0.002 minutes) — 0 s
- 9. A job from the repository in the group reaches the scale set — 0 s
- 10. A one-job configuration at once, and a runner started from it on the stock image — 0 s
- 11. The job starts and ends on that runner; the runner is gone afterwards — 0 s
- 12. A second job, left alone: 0.002 minutes reporting capacity 0, then 0.002 reporting 1 — 0 s
- 13. The second job gets no runner for 0.002 more minutes — 0 s
- 14. The second job is cancelled — 0 s
- 15. Nobody listens for 0.002 minutes while a job waits — 0 s
- 16. A registration that is never used is removed; the waiting job is cancelled — 0 s
- 17. A session that is not closed, 0.002 minute(s) on — 0 s
- 18. The scale set is deleted; a job names it for 0.002 minutes — 0 s

Polls: 25; shortest 0 s, median 0 s, longest 0 s.

## Calls

Every kind of request made, with what came back: statuses, header names, and the shape of the body (member names and types; never a value).

### registration-token

- `POST /orgs/{org}/actions/runners/registration-token` on the REST API; 4 request(s), 0 of them repeats.
- Statuses: 201 × 4. Time: 0–1 ms.
- Header names: content-length, content-type, date.
- Body at 201: {"token":"string (36)","expires_at":"string (24)"}

### runner-registration

- `POST /actions/runner-registration` on the REST API; 4 request(s), 0 of them repeats.
- Statuses: 200 × 4. Time: 0–1 ms.
- Header names: content-length, content-type, date.
- Body at 200: {"url":"string","token":"string (217)"}

### runner-group-by-name

- `GET _apis/runtime/runnergroups/?groupName` on the Actions service; 2 request(s), 0 of them repeats.
- Statuses: 200 × 2. Time: 1–2 ms.
- Header names: activityid, content-length, content-type, date, x-github-request-id.
- Body at 200: {"count":"integer (1 digits)","value":["1 × ",{"id":"integer (1 digits)","name":"string","size":"integer (1 digits)","isDefaultGroup":"boolean"}]}

### create-scale-set

- `POST _apis/runtime/runnerscalesets` on the Actions service; 2 request(s), 0 of them repeats.
- Statuses: 200 × 2. Time: 0–1 ms.
- Header names: activityid, content-length, content-type, date, x-github-request-id.
- Body at 200: {"id":"integer (3 digits)","name":"string","runnerGroupId":"integer (1 digits)","runnerGroupName":"string","labels":["1 × ",{"type":"string (6)","name":"string"}],"RunnerSetting":{"disableUpdate":"boolean"},"createdOn":"string (24)","runnerJitConfigUrl":"string","statistics":{"totalAvailableJobs":"integer (1 digits)","totalAcquiredJobs":"integer (1 digits)","totalAssignedJobs":"integer (1 digits)","totalRunningJobs":"integer (1 digits)","totalRegisteredRunners":"integer (1 digits)","totalBusyRunners":"integer (1 digits)","totalIdleRunners":"integer (1 digits)"}}

### scale-set

- `GET _apis/runtime/runnerscalesets/{id}` on the Actions service; 1 request(s), 0 of them repeats.
- Statuses: 200 × 1. Time: 0–0 ms.
- Header names: activityid, content-length, content-type, date, x-github-request-id.
- Body at 200: {"id":"integer (3 digits)","name":"string","runnerGroupId":"integer (1 digits)","runnerGroupName":"string","labels":["1 × ",{"type":"string (6)","name":"string"}],"RunnerSetting":{"disableUpdate":"boolean"},"createdOn":"string (24)","runnerJitConfigUrl":"string","statistics":{"totalAvailableJobs":"integer (1 digits)","totalAcquiredJobs":"integer (1 digits)","totalAssignedJobs":"integer (1 digits)","totalRunningJobs":"integer (1 digits)","totalRegisteredRunners":"integer (1 digits)","totalBusyRunners":"integer (1 digits)","totalIdleRunners":"integer (1 digits)"}}

### scale-set-by-name

- `GET _apis/runtime/runnerscalesets?runnerGroupId&name` on the Actions service; 5 request(s), 0 of them repeats.
- Statuses: 200 × 5. Time: 0–1 ms.
- Header names: activityid, content-length, content-type, date, x-github-request-id.
- Body at 200: {"count":"integer (1 digits)","value":["1 × ",{"id":"integer (3 digits)","name":"string","runnerGroupId":"integer (1 digits)","runnerGroupName":"string","labels":["1 × ",{"type":"string (6)","name":"string"}],"RunnerSetting":{"disableUpdate":"boolean"},"createdOn":"string (24)","runnerJitConfigUrl":"string","statistics":{"totalAvailableJobs":"integer (1 digits)","totalAcquiredJobs":"integer (1 digits)","totalAssignedJobs":"integer (1 digits)","totalRunningJobs":"integer (1 digits)","totalRegisteredRunners":"integer (1 digits)","totalBusyRunners":"integer (1 digits)","totalIdleRunners":"integer (1 digits)"}}]}
- Body at 200: {"count":"integer (1 digits)","value":"[] (empty)"}

### create-session

- `POST _apis/runtime/runnerscalesets/{id}/sessions` on the Actions service; 6 request(s), 0 of them repeats.
- Statuses: 200 × 4, 409 × 2. Time: 0–1 ms.
- Header names: activityid, content-length, content-type, date, x-github-request-id.
- Body at 200: {"sessionId":"string (36)","ownerName":"string","runnerScaleSet":{"id":"integer (3 digits)","name":"string","runnerGroupId":"integer (1 digits)","runnerGroupName":"string","labels":["1 × ",{"type":"string (6)","name":"string"}],"RunnerSetting":{"disableUpdate":"boolean"},"createdOn":"string (24)","runnerJitConfigUrl":"string","statistics":{"totalAvailableJobs":"integer (1 digits)","totalAcquiredJobs":"integer (1 digits)","totalAssignedJobs":"integer (1 digits)","totalRunningJobs":"integer (1 digits)","totalRegisteredRunners":"integer (1 digits)","totalBusyRunners":"integer (1 digits)","totalIdleRunners":"integer (1 digits)"}},"messageQueueUrl":"string","messageQueueAccessToken":"string (43)","statistics":{"totalAvailableJobs":"integer (1 digits)","totalAcquiredJobs":"integer (1 digits)","totalAssignedJobs":"integer (1 digits)","totalRunningJobs":"integer (1 digits)","totalRegisteredRunners":"integer (1 digits)","totalBusyRunners":"integer (1 digits)","totalIdleRunners":"integer (1 digits)"}}
- Body at 409: {"typeName":"string (33)","message":"string"}

### delete-session

- `DELETE _apis/runtime/runnerscalesets/{id}/sessions/{sessionId}` on the Actions service; 4 request(s), 0 of them repeats.
- Statuses: 204 × 4. Time: 0–1 ms.
- Header names: activityid, date, x-github-request-id.
- Body at 204: "empty"

### delete-scale-set

- `DELETE _apis/runtime/runnerscalesets/{id}` on the Actions service; 2 request(s), 0 of them repeats.
- Statuses: 204 × 2. Time: 1–1 ms.
- Header names: activityid, date, x-github-request-id.
- Body at 204: "empty"

### get-message

- `GET {messageQueueUrl}` on the Actions service; 25 request(s), 0 of them repeats.
- Statuses: 202 × 18, 200 × 7. Time: 0–43 ms.
- Header names: activityid, content-length, content-type, date, x-github-request-id.
- Body at 202: "empty"
- Body at 200: {"messageId":"integer (1 digits)","messageType":"string (25)","body":{"string holding JSON":["1 × ",{"messageType":"string (11)","runnerRequestId":"digits (1)","repositoryName":"string","ownerName":"string","jobId":"string (36)","jobWorkflowRef":"string","jobDisplayName":"string","workflowRunId":"digits (11)","eventName":"string (17)","requestLabels":["1 × ","string (17)"],"queueTime":"string (24)","scaleSetAssignTime":"string (24)","runnerAssignTime":"string (20)","finishTime":"string (20)"}]},"statistics":{"totalAvailableJobs":"integer (1 digits)","totalAcquiredJobs":"integer (1 digits)","totalAssignedJobs":"integer (1 digits)","totalRunningJobs":"integer (1 digits)","totalRegisteredRunners":"integer (1 digits)","totalBusyRunners":"integer (1 digits)","totalIdleRunners":"integer (1 digits)"}}
- Body at 200: {"messageId":"integer (1 digits)","messageType":"string (25)","body":{"string holding JSON":["1 × ",{"messageType":"string (10)","runnerId":"integer (4 digits)","runnerName":"string","runnerRequestId":"digits (1)","repositoryName":"string","ownerName":"string","jobId":"string (36)","jobWorkflowRef":"string","jobDisplayName":"string","workflowRunId":"digits (11)","eventName":"string (17)","requestLabels":["1 × ","string (17)"],"queueTime":"string (24)","scaleSetAssignTime":"string (24)","runnerAssignTime":"string (24)","finishTime":"string (20)"}]},"statistics":{"totalAvailableJobs":"integer (1 digits)","totalAcquiredJobs":"integer (1 digits)","totalAssignedJobs":"integer (1 digits)","totalRunningJobs":"integer (1 digits)","totalRegisteredRunners":"integer (1 digits)","totalBusyRunners":"integer (1 digits)","totalIdleRunners":"integer (1 digits)"}}
- Body at 200: {"messageId":"integer (1 digits)","messageType":"string (25)","body":{"string holding JSON":["1 × ",{"messageType":"string (12)","result":"string (9)","runnerId":"integer (4 digits)","runnerName":"string","runnerRequestId":"digits (1)","repositoryName":"string","ownerName":"string","jobId":"string (36)","jobWorkflowRef":"string","jobDisplayName":"string","workflowRunId":"digits (11)","eventName":"string (17)","requestLabels":["1 × ","string (17)"],"queueTime":"string (24)","scaleSetAssignTime":"string (24)","runnerAssignTime":"string (24)","finishTime":"string (24)"}]},"statistics":{"totalAvailableJobs":"integer (1 digits)","totalAcquiredJobs":"integer (1 digits)","totalAssignedJobs":"integer (1 digits)","totalRunningJobs":"integer (1 digits)","totalRegisteredRunners":"integer (1 digits)","totalBusyRunners":"integer (1 digits)","totalIdleRunners":"integer (1 digits)"}}

### acknowledge

- `DELETE {messageQueueUrl}/{messageId}` on the Actions service; 7 request(s), 0 of them repeats.
- Statuses: 204 × 7. Time: 0–3 ms.
- Header names: activityid, date, x-github-request-id.
- Body at 204: "empty"

### generate-jit-config

- `POST _apis/runtime/runnerscalesets/{id}/generatejitconfig` on the Actions service; 2 request(s), 0 of them repeats.
- Statuses: 200 × 2. Time: 0–0 ms.
- Header names: activityid, content-length, content-type, date, x-github-request-id.
- Body at 200: {"runner":{"id":"integer (4 digits)","name":"string","runnerScaleSetId":"integer (3 digits)"},"encodedJITConfig":"string (320)"}

### runner

- `GET _apis/distributedtask/pools/0/agents/{id}` on the Actions service; 2 request(s), 0 of them repeats.
- Statuses: 200 × 1, 404 × 1. Time: 0–0 ms.
- Header names: activityid, content-length, content-type, date, x-github-request-id.
- Body at 200: {"id":"integer (4 digits)","name":"string","runnerScaleSetId":"integer (3 digits)"}
- Body at 404: {"typeName":"string (52)","message":"string"}

### remove-runner

- `DELETE _apis/distributedtask/pools/0/agents/{id}` on the Actions service; 1 request(s), 0 of them repeats.
- Statuses: 204 × 1. Time: 1–1 ms.
- Header names: activityid, date, x-github-request-id.
- Body at 204: "empty"

### runner-by-name

- `GET _apis/distributedtask/pools/0/agents?agentName` on the Actions service; 4 request(s), 0 of them repeats.
- Statuses: 200 × 4. Time: 0–1 ms.
- Header names: activityid, content-length, content-type, date, x-github-request-id.
- Body at 200: {"count":"integer (1 digits)","value":"[] (empty)"}

