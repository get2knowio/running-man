# Contract: A Scale Set's Session — States, Loop, Starts, Capacity and Recovery

One session per scale set, held by the server. This is the only place where the order of calls matters. Wire calls are in [github-port.md](./github-port.md); sources in [research.md](../research.md).

**Re-planned on 2026-12-30** (research.md R22, R23). The first version of this contract was written for a job that is *announced* and then taken, with a runner bound to the job's request id. By both live runs as reported, GitHub **assigns** a job directly, with the request id 0 and nothing to take. This version is written for that, and keeps the announced way as one small branch. §4 to §9 are new; §1 to §3 changed in the places marked.

**Not measured, and used here**: what a reported capacity of 0 does and how fast a raised one is acted on (L-06); when and how often an assigned job without a runner is taken back (L-08); what happens to jobs that waited while nobody listened (L-16). Each place that leans on one says so.

## 1. States of a scale set

Derived in this order; the first that applies is shown. **"Live" in the table, since 2027-01-01 (issue #298): the scale set's runners that have not ended and that stand on a host where another runner of its kind could be started at that moment** — in contact, found able by its last capacity step, and not drained, stopped, held or held for an update of its worker since. A runner on any other host finishes its job and is not counted, so the reported capacity can be below the runners that live (0 with one busy, on a host that is the only one of its kind and is draining). ASSUMED, not measured: a number below the jobs GitHub has already assigned ends none of them (evidence S-21).

| State | When | Runners may start | Reported capacity |
| --- | --- | --- | --- |
| `removing` | The operator asked to remove it, or its target went back to `registration` | no | live |
| `held` | A guard failed (§3): the set, its group, its App or a member is not as Running Man left it | no | live |
| `unreachable` | GitHub has not answered for this place (shared with the target's own state) | no | — (no poll succeeds) |
| `taking_over` | Creating a session was answered `conflict` | no | — |
| `connecting` | No session yet, or the last one was lost | no | — |
| `no_host` | Connected, and no host offering its kind can take a job now | no | live |
| `paused` | The operator paused the account | no | live |
| `listening` | Connected, a host of its kind can take a job | yes | per §4 |

A scale set whose target is in mode `registration` has no loop at all.

`held` never clears by itself except for the causes marked "clears" in §3.

## 2. The loop (one per scale set, never concurrent with itself)

```text
start:
  guards (§3) pass?                      else → held
  if a session id is remembered:  closeSession(remembered)      # gone counts as done
  openSession(owner = "running-man-<instance id>")
      conflict → taking_over, wait 30 s, retry (no limit; shown with since-when)
  remember session id; lastMessageId = 0
  store session.statistics; plan()                                # §4, §6: the first totals are the truth after any gap
loop:
  capacity = the capacity plan() last gave this set               # §4
  message = nextMessage(lastMessageId, capacity)                  # ≤ 2 min; ended early when the capacity changes (below)
      failure → backoff (1 s … 60 s, jitter); 3 failures in a row or a refused refresh → drop session, go to start
  if message:
      in one database transaction: record(message)                # §5, idempotent; stores the totals
      acknowledge(message.messageId)                              # after the commit, never before
      lastMessageId = message.messageId
      for each JobAvailable in it: acquireJobs([its request id])  # §4 "an announced job"
  plan()                                                          # §4; also runs when a slot frees, a host changes, a runner ends
stop (server shutdown, removal, the target back to registration):
  closeSession; forget session id
```

- A message is acknowledged only after its record is committed. A crash in between means the message arrives again; `record` must give the same result twice.
- **When `plan()` gives a set a capacity other than the one its held poll carries, that poll is ended and a new one is made at once.** The number reaches GitHub only with a poll. An answer lost by ending a poll is delivered again. A set's capacity is not changed more often than once a second.
- A scale set's loop touches only its own rows. A loop that throws is restarted with backoff; it never stops another (FR-040).
- At most 32 loops. Creating a scale set beyond that is refused with the ceiling as the reason.
- The message's totals may be absent (research.md R20, 6): the last totals seen stand.

## 3. Guards: "as Running Man left it"

Checked when the loop starts, every 60 seconds, and **again at claim, immediately before a one-job configuration is asked for**. A failed guard at claim fails that launch as "never launched" and nothing is registered.

| Guard | Read | Fails when | Clears |
| --- | --- | --- | --- |
| The scale set | `getScaleSet(id)` | gone; its name, its runner group id or its labels differ from the record | operator: "Create again" or "Remove" |
| Group identity (organization) | `findRunnerGroupId(name)` against the target's recorded REST group id | differ, or the name is not unique | operator |
| The runner group (organization) | the existing read of 0.7.0 (visibility `selected`, no public repositories, no workflow restriction, exactly the served members) | any difference | the existing "Put back" |
| Members private | the existing listing | a served repository is public | by itself, once it is removed from the served list (existing rule) |
| The App and installation | the existing target state | suspended, removed, permission withdrawn | by itself when GitHub answers again and the group reads as recorded |
| The job's repository *(changed)* | at `record`: `ownerName/repositoryName` of the message is a served repository of this scale set's target | it is not | — the job is recorded as `outside`; **it cannot be refused: it is already assigned.** No runner is started for the set, it becomes `held` (a job from outside the boundary reached it) and reports no more than what runs. An announced job from outside is not taken. Cleared by the operator. |

## 4. Starts and capacity

Words, per scale set: **assigned** = GitHub's last `totalAssignedJobs` (jobs waiting for a runner or running); **live** = its runner rows that are not ended (`requested`, `verifying`, `starting`, `online`, `busy`); **owed** = `max(0, assigned − live)`.

`plan()` calls the pure `planScaleSets` ([data-model.md](../data-model.md)) for the set's kind over **all** scale sets of that kind, and applies its result:

1. **Starts.** For each (set, host), in order: insert a runner row — `requested`, on that host, with `scale_set_id` and a name of the server's own — in one transaction with `last_started_at`. Nothing is asked of GitHub. From there the existing machinery takes over: the host's next poll is answered `start`; it measures and claims.
2. **Capacity.** Each set's number is stored (`capacity_reported`) and, where it changed, its poll is renewed (§2). **The hard rule (research.md R25.3): the number is the set's live runners plus the free slots it is offered — `max(live, min(live + offered, room))` — and never counts jobs that are assigned and have no slot.** **What is sent (research.md R29.1, issue #298): of the live runners, only those on a host where another could be started now (§1), plus the offered slots that are free at the moment of sending.** GitHub gives a scale set its next queued job in the instant one of its jobs ends, for as long as the number covers that runner; a runner on a host that starts nothing must therefore not be in it, from the moment the host stops starting runners and not from the moment the runner ends. Starts and the claim still count every live runner. REPORTED 2026-12-30: 0 holds every job back and shows none in the totals; 1 brings a waiting job in the same poll. So the number must never promise a slot that is not free, and a freed slot must be sent at once.

**The rule that prevents a surplus is the count** (FR-019): starts are planned so that `live + starts ≤ assigned`, and **the claim checks it again** — `live runners of the set that are registered or about to be (starting, online, busy, and this one) ≤ assigned in the last totals`. A claim that fails it ends as `not_needed` (the job went away) and nothing is registered. Then the guards of §3, then `generateScaleSetJitConfig`, returned once.

**A runner is started for the scale set, never for a job.** GitHub gives a waiting job of the set to any idle runner of it. Which job a runner ran is written when `JobStarted` names the runner (§5).

**An announced job** (`JobAvailable`; not seen on github.com in either live run): its request id is taken with `acquireJobs` at once, as GitHub's own listener does, provided its repository is served. From then on it is an assigned job: it shows in the totals, and nothing else in this contract treats it differently. No acquire call is ever made for a job that arrived assigned.

**How free slots are offered to several scale sets of one kind** is the `offer` input of `planScaleSets`. **Since 2026-12-31 the default is `"all"`** (research.md R28): every scale set that is served and owed nothing is told of every free slot, capped by its account's maximum; an assigned job with no runner is started before any standing runner and before anything is offered; the number is looked at again when it is sent (`capacityToSend`). `"one_at_a_time"` (the owner's decision of 2026-12-30: never one free slot to two organizations) is the stricter option, and what the rest of this paragraph describes; `"turns"` and `"all_then_turns"` (research.md R23.3) are tested alternatives. It is the server setting `SCALE_SET_OFFER`. The rule of `one_at_a_time` works on what GitHub was last sent (`reported`), not on what was planned: Σ max(0, reported − live) over the scale sets of a kind never exceeds the free slots; a handover lowers one number before it raises another; an organization with a job assigned and no runner is started for before anything is offered (research.md R26). With one scale set of a kind the four are the same.

## 5. `record(message)` — idempotent by the message's job id and the message's type

**One job, several ids (research.md R25.2; REPORTED 2026-12-30: a new `jobId` with every assignment).** A job row is stored under the first id its messages carried. A `JobAssigned` or `JobStarted` under an id not seen before, of the same scale set, run id, job display name and repository as a row that is `taken_back`, belongs to that row (the oldest such): the id is kept as an alias (`scale_set_job_ids`) and becomes the row's `current_job_id`. A message whose id is one of a row's ids and not its current one is of an assignment that is over, and changes nothing. Looking a job up by any of its ids finds the one row. A run id of 0 or absent joins nothing. Where a message carries no job id at all, `run:<run id>:<display name>` stands for it.

| Message | Effect |
| --- | --- |
| `JobAssigned` | Upsert the job row by `(scale set, jobId)`: `assigned`, with repository, run id, workflow, display name, queue and assignment times (the repository guard of §3 applies). A row that was `taken_back` becomes `assigned` again with `take_backs + 1`. |
| `JobAvailable` | Upsert the job row as arrived `announced`, with its request id; the loop takes it (§4). |
| `JobStarted` | The job row becomes `running`, with the runner's GitHub id and name and `runner_id` = the runner row of that name. That runner row gets the job's repository, run id, workflow and job name — **the record of which job each runner ran, and what the "For" column shows**. It does **not** change the runner's state: the reconciler does, from the host and the listing, as today. A runner name the server does not know is recorded as `unknown_runner` and raises a finding. |
| `JobCompleted` | The job row becomes `completed` with result and finish time; minutes are counted from `runnerAssignTime` to `finishTime`. With result `canceled` and no runner named: `taken_back` (GitHub took the assignment back, or its user cancelled the job; §7). It ends no runner. The event `taken_back` written with it carries the row's key (`job`) and `waited`: `runner` when a host had already started a runner for the job (as many runners started and named by no job record as there are jobs assigned), else `slot` (§7, issue #299). |
| totals | Stored on the scale set with the time read. |

- Idempotent: the same message twice leaves the same rows, and so does every message of an earlier assignment; `take_backs` is raised only by a `JobAssigned` under a new id (joined as above), or under the same id with an assignment time later than the one stored.
- **Field names** are those REPORTED from the live runs (`messageType`, `repositoryName`, `ownerName`, `jobWorkflowRef`, `requestLabels`, `scaleSetAssignTime`, `jobId`, `runnerAssignTime`, `finishTime`, `jobDisplayName`, `workflowRunId`, `eventName`, `queueTime`, `runnerRequestId`; `runnerId` and `runnerName` on started and completed). Any may be absent: an absent `runnerRequestId` is 0, except in an announcement, where it is the id to send back and its absence is refused.
- **"For" needs no request**: `JobStarted` fills the runner row's repository, run, workflow and job name, and the page of the run is linked from `workflowRunId` until the job's own page is known.
- The request id is stored as received and used for nothing but `acquireJobs`.
- **The REST job** (its id, its page, its conclusion) is found by the existing correlation: the runner's name among the jobs of the run `JobStarted` named — one REST request per job (research.md R23.4). It fills the runner row as today and `rest_job_id` on the job row.

## 6. Recovery

There is no half-done step to finish: nothing is taken, and a runner row is either written or not.

| After | Found | Done |
| --- | --- | --- |
| Restart or lost session | the first totals of the new session | **`assigned` is the truth; nothing else in them is used.** `plan()` starts runners for `assigned − live`, where `live` is the server's own runner rows. REPORTED 2026-12-30: a reopened session's first totals said assigned 1 **and busy 1** with no runner in existence — so GitHub's `busy`, `running`, `idle` and `registered` are stored and shown and enter no decision. |
| A process that died without closing its session | the session's id, stored with the scale set | Closed by that id before a new one is opened (REPORTED: an abandoned session still blocks after a minute; closing it by its id frees the scale set at once). The id is an identifier, not a credential: nothing can be read or closed with it alone. A clean stop closes the session and forgets the id. |
| Two processes on the same data | the stored id is not the one this process opened | Another process opened a session after this one did. This one does **not** close it (the two would close each other's for ever): it asks every 30 seconds, is refused, starts nothing, and shows `taking_over` with "another Running Man process uses this server's data". |
| | totals `assigned` greater than the job rows the server holds as `assigned` or `running` | Shown as "N jobs assigned that Running Man has no record of"; they get runners like any other (they are ours: nobody else holds the session). Their rows appear with `JobStarted`. |
| | totals `assigned` smaller than those rows | Rows `assigned` with no `JobStarted`, older than the session, are closed as `gone`. |
| | runner rows of the set that the host no longer has | Ended by the existing host reconciliation; the set is owed again by the count. |
| | a job that ended while the server was down, its `JobCompleted` never delivered | The runner's end comes from the host and the listing as today; the job's conclusion from the correlation; if neither, "end not reported" (FR-045). |
| A gap in which nobody listened | jobs queued meanwhile | REPORTED 2026-12-30 (L-16): one job, queued for 3 minutes with nobody listening, was assigned at once when a session opened. A longer gap with several jobs is not measured (a third party reports such jobs are not assigned until something else happens, research.md R21; a live check is owed, R19 item 11). The server does what the totals say and shows the gap. |
| A runner online with nothing to take | registered and no `JobStarted` within 120 s | `removeScaleSetRunner` (GitHub refuses if a job began), then `stop` on its host. **Never the REST removal.** |
| A launch not claimed | the host was told to start and has not claimed within 2 minutes | The existing rule ends it as never launched; the set is owed again; the next free slot of the kind on any host gets the start. |
| A host away with a job running | as 0.8.x | Nothing is re-run by Running Man. If no `JobStarted` came and the host stays away past the existing limit, the row is ended and the set is owed again. |

## 7. A job assigned when no runner can be started for it

- It happens when a host disappears between the assignment and the start, when an account is at its maximum, in the race for the last free slot, and under the `"all"` offer whenever two accounts' jobs wait for one slot.
- The job is *assigned* and waits. The scale set is owed and is started for before any slot is offered to anybody.
- GitHub takes the assignment back (`JobCompleted` with `canceled`, no runner) and gives the job again. **REPORTED 2026-12-30 (L-08): after 300 seconds; again at once while a capacity of 1 is reported; under a new job id each time; three assignments in all; after the third the job stayed assigned for the 15 minutes it was watched, and its run showed "queued" at GitHub throughout.** Not measured: whether a runner that registers after the third assignment is given the job; whether a job that was taken back is held by a capacity of 0.
- **So this is never a normal state.** By the hard rule of §4 a job taken back for want of a slot is not asked for again until a slot is free. The row counts the take-backs, as one job (§5).
- **"No runner started" is what Running Man itself knows, not what GitHub has said so far** (issue #300; REPORTED 2027-01-01: `JobStarted` reached the server about 40 seconds after the job began). A runner counts as started for a waiting job when a host has taken its launch (`starting`, `waiting`, `busy`), it has not ended or been told to leave, no job record names it, and — if it is online with no job — it has been so for less than the notice time. The runners so counted are taken to be for the jobs assigned first. A job whose runner is busy is shown as running from then, marked as not yet confirmed; `JobStarted` confirms it and says which job it is. A launch no host has taken is not a runner started.
- **It is a finding.** A job assigned for longer than `SCALE_SET_ASSIGNED_NOTICE_SECONDS` (60; 0: never) with no runner started (as above), counted from when the server recorded the assignment: once per assignment an event `no_runner` and a log line; on the scale set's line the sentence and the reason no runner was started; an entry in the home page's strip. From the third assignment: an event `last_assignment` at once, and the sentence says GitHub will not offer the job again — free a slot of the kind or cancel the run.
- A runner that comes up after its assignment was taken back finds the job assigned again and registers for it under either value of `SCALE_SET_CLAIM_AFTER_TAKE_BACK`. Only when GitHub's count shows no job for it does the setting decide: `refuse` (default; the launch ends and the next assignment starts another) or `register` (for a job taken back in the last 15 minutes; the runner then waits, and is withdrawn after 120 s if nothing comes, §6).
- **"Waited for a slot; GitHub took it back" lapses** (issue #299; REPORTED 2027-01-01: it was shown, falsely and without end, after a run was cancelled as its runner started). The take-backs of a job that is assigned now are shown until it runs. A job that was taken back and has not been given again is shown only while: no runner had been started for it when the assignment ended (`waited: slot`); no job of the scale set has started since; it is less than 24 hours old; and the operator has not marked it as seen (`POST /api/scale-sets/{id}/acknowledge`, the event `take_backs_acknowledged`). The job's record is not changed by any of these, so a job that is given again is still the same job with its count.
- GitHub's own limit applies: a job that waits 24 hours is ended by GitHub. Running Man never cancels a job.

## 8. One owner per fact, beside today's machinery

A scale set's runner is in GitHub's REST runner list (reported 2026-12-30), so the parts that exist today see it. This table is binding (research.md R23.5):

| Fact | Owner | Must not |
| --- | --- | --- |
| A runner's state and its end | The reconciler, from the host's reports and the place's listing, as today | Be changed by a message |
| Which job a runner ran | `record(JobStarted)` | Be guessed from a label or a name |
| The job's REST id, page and conclusion | The existing correlation by runner name | Be looked for by the message's job id |
| Removing a scale-set runner's registration | `removeScaleSetRunner` | Go through the REST removal, for any row with `scale_set_id` |
| Standing runners, their minimum, surplus | `allocate`, for rows without `scale_set_id` only | Count, top up or withdraw a row with `scale_set_id` |
| A host offering's used slots | One count over all live runners | Count a scale-set runner twice, or not at all |
| A registration nobody owns ("unrecognised") | The existing stray detection; a scale-set runner's row exists before its registration does, and is matched by name | Report a scale-set runner as a stray |
| Demand for standing runners | `waitingFor`, for labels hosts carry | Register a standing runner because a job naming a scale set waits |
| A job's minutes in a sum | `job_observations` where the observer has the job, else the scale-set job row | Sum a job from both |

## 9. Required tests (against `FakeGitHub`, controllable clock, stand-in workers)

Each in both ways a job can arrive (the stand-in's `flow`), unless it says otherwise.

1. A message redelivered after a crash between commit and acknowledge changes nothing, including `take_backs`.
2. The server killed between any two of: totals stored, runner row written, host told, claim, configuration returned — one runner per assigned job, never two, never none once a slot is free.
3. Two sets of one kind, one slot, both owed: starts alternate by the rule; a burst of 20 in one set does not delay the other's first owed job by more than one start.
4. `assigned` drops while a launch is in flight (the job was cancelled or taken back): the claim is refused by the count, nothing is registered.
5. An assignment taken back and given again while the runner is starting: the runner takes the job; one row, `take_backs` 1.
6. The capacity changes while a poll is held: the poll is renewed with the new number; no message is lost or doubled.
7. Each offer rule with two and three sets: `"all"` may assign two jobs for one slot and the second is started first when a slot frees; `"turns"` never offers one slot twice and passes an unused offer on after the dwell; `"all_then_turns"` switches when the pool fills and back after an idle round.
8. A second session answers `conflict`: `taking_over`, retried, connected when the first is closed; the other sets never notice.
9. Each guard of §3 failing: nothing is started or registered for that set; it reports no more than what runs; others continue; the dashboard sentence names the difference.
10. A job of a repository outside the target's served list arrives assigned: no runner, the set is held.
11. The queue token expires mid-poll: refreshed once, no message lost or doubled. The admin token within 60 s of expiry: exchanged before the next call; two concurrent calls make one exchange.
12. A request id of 0 on every job, and request ids above 2^53 on announced jobs, change nothing in what is started; an announced id survives record → acquire unchanged.
13. §8, row by row: with a standing runner and a scale-set runner on one host offering, `allocate` neither counts nor withdraws the scale-set runner; the REST removal is never called for it (the request log); the stray detection reports nothing; a waiting scale-set job registers no standing runner; a job seen by both the observer and the messages is summed once.
14. After a gap with the stand-in set to assign waiting jobs on reconnect, and set not to: in the first every job is served; in the second nothing is started, and the dashboard shows the gap.
15. Shutdown closes every session; start after a kill closes the remembered one first.
16. No one-job configuration, admin token, queue token or registration token appears in the database, the log or an error (the existing redaction guard, extended).
17. *(2027-01-01, #298)* A host that stops starting runners while a job of the scale set runs on it, with one host and with two: the number sent no longer counts that runner; a job queued meanwhile is not assigned when the running one ends; the other host's runners and free slots are reported as before; the number returns when the host starts runners again.
18. *(2027-01-01, #299, #300)* A run cancelled while its runner was starting shows no take-back, also after a restart; a take-back with no runner is shown and lapses with the next start, after 24 hours, and on the operator's word; a job whose runner is busy counts as running and raises no finding while `JobStarted` stays away; a launch no host takes still raises the finding.
