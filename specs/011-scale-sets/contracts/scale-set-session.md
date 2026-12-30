# Contract: A Scale Set's Session — States, Loop, Starts, Capacity and Recovery

One session per scale set, held by the server. This is the only place where the order of calls matters. Wire calls are in [github-port.md](./github-port.md); sources in [research.md](../research.md).

**Re-planned on 2026-12-30** (research.md R22, R23). The first version of this contract was written for a job that is *announced* and then taken, with a runner bound to the job's request id. By both live runs as reported, GitHub **assigns** a job directly, with the request id 0 and nothing to take. This version is written for that, and keeps the announced way as one small branch. §4 to §9 are new; §1 to §3 changed in the places marked.

**Not measured, and used here**: what a reported capacity of 0 does and how fast a raised one is acted on (L-06); when and how often an assigned job without a runner is taken back (L-08); what happens to jobs that waited while nobody listened (L-16). Each place that leans on one says so.

## 1. States of a scale set

Derived in this order; the first that applies is shown. "Reported capacity" never goes below the scale set's live runners, so "live" in the table is 0 when nothing of it runs.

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
2. **Capacity.** Each set's number is stored (`capacity_reported`) and, where it changed, its poll is renewed (§2).

**The rule that prevents a surplus is the count** (FR-019): starts are planned so that `live + starts ≤ assigned`, and **the claim checks it again** — `live runners of the set that are registered or about to be (starting, online, busy, and this one) ≤ assigned in the last totals`. A claim that fails it ends as `not_needed` (the job went away) and nothing is registered. Then the guards of §3, then `generateScaleSetJitConfig`, returned once.

**A runner is started for the scale set, never for a job.** GitHub gives a waiting job of the set to any idle runner of it. Which job a runner ran is written when `JobStarted` names the runner (§5).

**An announced job** (`JobAvailable`; not seen on github.com in either live run): its request id is taken with `acquireJobs` at once, as GitHub's own listener does, provided its repository is served. From then on it is an assigned job: it shows in the totals, and nothing else in this contract treats it differently. No acquire call is ever made for a job that arrived assigned.

**How free slots are offered to several scale sets of one kind** is the `offer` input of `planScaleSets`: `"all"`, `"turns"` or `"all_then_turns"` (research.md R23.3). It is a server setting, not a constant, and **its default is the owner's decision after L-06 and L-08**. With one scale set of a kind the three are the same.

## 5. `record(message)` — idempotent by the message's job id and the message's type

| Message | Effect |
| --- | --- |
| `JobAssigned` | Upsert the job row by `(scale set, jobId)`: `assigned`, with repository, run id, workflow, display name, queue and assignment times (the repository guard of §3 applies). A row that was `taken_back` becomes `assigned` again with `take_backs + 1`. |
| `JobAvailable` | Upsert the job row as arrived `announced`, with its request id; the loop takes it (§4). |
| `JobStarted` | The job row becomes `running`, with the runner's GitHub id and name and `runner_id` = the runner row of that name. That runner row gets the job's repository, run id, workflow and job name — **the record of which job each runner ran, and what the "For" column shows**. It does **not** change the runner's state: the reconciler does, from the host and the listing, as today. A runner name the server does not know is recorded as `unknown_runner` and raises a finding. |
| `JobCompleted` | The job row becomes `completed` with result and finish time; minutes are counted from `runnerAssignTime` to `finishTime`. With result `canceled` and no runner named: `taken_back` (GitHub took the assignment back, or its user cancelled the job; §7). It ends no runner. |
| totals | Stored on the scale set with the time read. |

- Idempotent: the same message twice leaves the same rows; `take_backs` is raised only by a `JobAssigned` whose assignment time is later than the one stored.
- The request id is stored as received and used for nothing but `acquireJobs`.
- **The REST job** (its id, its page, its conclusion) is found by the existing correlation: the runner's name among the jobs of the run `JobStarted` named — one REST request per job (research.md R23.4). It fills the runner row as today and `rest_job_id` on the job row.

## 6. Recovery

There is no half-done step to finish: nothing is taken, and a runner row is either written or not.

| After | Found | Done |
| --- | --- | --- |
| Restart or lost session | the first totals of the new session | They are the truth. `plan()` starts runners for `assigned − live` as slots allow. |
| | totals `assigned` greater than the job rows the server holds as `assigned` or `running` | Shown as "N jobs assigned that Running Man has no record of"; they get runners like any other (they are ours: nobody else holds the session). Their rows appear with `JobStarted`. |
| | totals `assigned` smaller than those rows | Rows `assigned` with no `JobStarted`, older than the session, are closed as `gone`. |
| | runner rows of the set that the host no longer has | Ended by the existing host reconciliation; the set is owed again by the count. |
| | a job that ended while the server was down, its `JobCompleted` never delivered | The runner's end comes from the host and the listing as today; the job's conclusion from the correlation; if neither, "end not reported" (FR-045). |
| A gap in which nobody listened | jobs queued meanwhile | **Not known what GitHub does** (L-16 not run; a third party reports they are not assigned when a session opens again until something else happens, research.md R21). The server does what the totals say and shows the gap; a live check of its own is owed (research.md R19, item 11). |
| A runner online with nothing to take | registered and no `JobStarted` within 120 s | `removeScaleSetRunner` (GitHub refuses if a job began), then `stop` on its host. **Never the REST removal.** |
| A launch not claimed | the host was told to start and has not claimed within 2 minutes | The existing rule ends it as never launched; the set is owed again; the next free slot of the kind on any host gets the start. |
| A host away with a job running | as 0.8.x | Nothing is re-run by Running Man. If no `JobStarted` came and the host stays away past the existing limit, the row is ended and the set is owed again. |

## 7. A job assigned when no runner can be started for it

- It happens when a host disappears between the assignment and the start, when an account is at its maximum, in the race for the last free slot, and under the `"all"` offer whenever two accounts' jobs wait for one slot.
- The job is *assigned* and waits. The scale set is owed and is started for before any slot is offered to anybody.
- GitHub takes the assignment back (`JobCompleted` with `canceled`, no runner) and gives the job again, "up to 3 times with incremental delays" (GitHub's client, research.md R2). **After how long, how the delay grows and what follows the third time are not measured (L-08).** The row counts them (`take_backs`) and the dashboard shows "assigned, waiting for a runner — taken back N times".
- A runner that comes up after its assignment was taken back takes the job when it is assigned again, or another job of the set, or is withdrawn after 120 s (§6).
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
