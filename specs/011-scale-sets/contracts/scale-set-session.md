# Contract: A Scale Set's Session — States, Loop, Grants and Recovery

One session per scale set, held by the server. This is the only place where the order of calls matters. Wire calls are in [github-port.md](./github-port.md); sources in [research.md](../research.md).

## 1. States of a scale set

Derived in this order; the first that applies is shown.

| State | When | Runners may start | Reported capacity |
| --- | --- | --- | --- |
| `removing` | The operator asked to remove it | no | 0 |
| `held` | A guard failed (§3): the set, its group, its App or a member is not as Running Man left it | no | 0 |
| `unreachable` | GitHub has not answered for this place (shared with the target's own state) | no | — (no poll succeeds) |
| `taking_over` | Creating a session was answered `conflict` | no | — |
| `connecting` | No session yet, or the last one was lost | no | — |
| `no_host` | Connected, and no host offering its kind can take a job now | no | 0 |
| `paused` | The operator paused the account | no | 0 |
| `listening` | Connected, a host of its kind can take a job | yes | per §4 |

`held` never clears by itself except for the causes marked "clears" in §3.

## 2. The loop (one per scale set, never concurrent with itself)

```text
start:
  guards (§3) pass?                      else → held
  if a session id is remembered:  closeSession(remembered)      # gone counts as done
  openSession(owner = "running-man-<instance id>")
      conflict → taking_over, wait 30 s, retry (no limit; shown with since-when)
  remember session id; lastMessageId = 0
  reconcile(session.statistics)                                   # §6
loop:
  capacity = reportedCapacity()                                   # §4
  message = nextMessage(lastMessageId, capacity)                  # ≤ 2 min
      failure → backoff (1 s … 60 s, jitter); 3 failures in a row or a refused refresh → drop session, go to start
  if message:
      in one database transaction: record(message)                # §5, idempotent
      acknowledge(message.messageId)                              # after the commit, never before
      lastMessageId = message.messageId
  grant()                                                         # §4, also runs when a slot frees or a host changes
stop (server shutdown, pause of the whole server, removal):
  closeSession; forget session id
```

- A message is acknowledged only after its record is committed. A crash in between means the message arrives again; `record` must give the same result twice.
- A scale set's loop touches only its own rows. A loop that throws is restarted with backoff; it never stops another (FR-040).
- At most 32 loops. Creating a scale set beyond that is refused with the ceiling as the reason.

## 3. Guards: "as Running Man left it"

Checked when the loop starts, every 60 seconds, and **again at claim, immediately before a one-job configuration is asked for**. A failed guard at claim fails that launch as "never launched" and nothing is registered.

| Guard | Read | Fails when | Clears |
| --- | --- | --- | --- |
| The scale set | `getScaleSet(id)` | gone; its name, its runner group id or its labels differ from the record | operator: "Create again" or "Remove" |
| Group identity (organization) | `findRunnerGroupId(name)` against the target's recorded REST group id | differ, or the name is not unique | operator |
| The runner group (organization) | the existing read of 0.7.0 (visibility `selected`, no public repositories, no workflow restriction, exactly the served members) | any difference | the existing "Put back" |
| Members private | the existing listing | a served repository is public | by itself, once it is removed from the served list (existing rule) |
| The App and installation | the existing target state | suspended, removed, permission withdrawn | by itself when GitHub answers again and the group reads as recorded |
| The job's repository | at `record`: `ownerName/repositoryName` of the message is a served repository of this scale set's target | it is not | — the job is refused: never acquired, never granted, recorded as `refused_repository`, and the set becomes `held` (a job from outside the boundary reached it) |

## 4. Capacity and grants

> **Revised 2026-12-29 (research.md R21).** This section and §5, §6 were written for a job that is *announced* and then taken. A job can also be **assigned directly**: its first message is `assigned`, there is nothing to acquire, and its request id may be 0. Then `reportedCapacity` is the only gate, the "acquire on grant" row below does not apply, `record` cannot be keyed on the request id, and recovery has nothing to acquire again. What stays as written: `reportedCapacity`, the count check at claim, everything about sessions and guards. The rest is restated in T017 after the spike's rerun.

`reportedCapacity(set)` = 0 unless `listening`; otherwise `live(set) + free slots of its kind on hosts that can take a job now`, never above the account's maximum less the account's other live runners.

`grant()` calls the pure `planGrants` ([data-model.md](../data-model.md)) for the set's kind over **all** scale sets of that kind and applies its result in order:

| Policy | Step for each (set, request id, host) |
| --- | --- |
| **acquire on grant** (default) | 1. mark the job `granting` (committed) → 2. `acquireJobs([id])` → 3. if returned: in one transaction mark `acquired` and insert the runner row (`requested`, bound to host, `request_id` unique); if not returned: mark `lost` (somebody else has it, or it is gone) |
| **acquire all** (fallback, one constant, chosen after L-07) | every `available` job is acquired when recorded, up to the reported capacity; the grant then only inserts the runner row |

After that the existing machinery takes over: the host's next poll is answered `start`; it measures, claims; the claim runs the guards of §3 and the count check below, asks for the one-job configuration, and returns it once.

**Count check at claim**: `live runners of the set (starting, online, busy) < assigned jobs in the last statistics + jobs acquired since`. When it fails the launch ends as `not_needed` (the job went away) and nothing is registered.

## 5. `record(message)` — idempotent by request id

| Message | Effect |
| --- | --- |
| `available` | Upsert a job row `available` with its queue time (unless the repository guard refuses it). |
| `assigned` | The job row becomes `assigned` (it may already be `acquired`: both mean "ours, waiting for a runner"). |
| `started` | The job row becomes `running`, with the runner's GitHub id and name; the runner row of that name becomes busy and gets the job's repository, run and job ids — **the record of which job each runner ran**. A runner name we do not know is recorded as `unknown_runner` and raises a finding. |
| `completed` | The job row becomes `completed` with result and finish time; minutes are counted from `runnerAssignedAt` to `finishedAt`. With result `canceled` and no runner: the job goes back to `available` if GitHub announces it again, otherwise it is closed; a runner row still `requested` for it is cancelled through the existing `stop`. |
| statistics | Stored on the scale set with the time read. |

The runner that ran job J need not be the one started for J: GitHub gives a waiting job to any idle runner of the set. Counts, not pairs, are what must match.

## 6. Recovery

| After | Found | Done |
| --- | --- | --- |
| Restart or lost session | job rows `granting` | `acquireJobs` again (safe twice), then as §4 step 3 |
| | job rows `acquired`/`assigned` without a live runner row | eligible for a grant again |
| | runner rows of the set that the host no longer has | ended by the existing host reconciliation; their job rows become eligible again |
| | statistics `assigned` greater than local waiting + running | shown as "N jobs assigned that Running Man has no record of"; one runner is granted per missing job as slots allow (they are ours: nobody else holds the session) |
| | statistics `assigned` smaller | local rows older than the session's first message with no `started` are closed as `gone` |
| A runner online with nothing to take | registered and no `started` within 120 s while `assigned ≤ busy` | `removeScaleSetRunner` (GitHub refuses if a job began), then `stop` on its host |
| A host away with a job running | as 0.8.x | the job row follows the runner row's end; nothing is re-run by Running Man |

## 7. A job assigned when no host can take it

- With **acquire on grant** it cannot be assigned by us: it stays *available* at GitHub, counted and shown with its age as "waiting for a free slot" or, in `no_host`, "no host of this kind is in contact".
- With **acquire all**, or when the host granted a job leaves before starting it: the job is *assigned* and waits; it is granted to the next free slot. GitHub cancels the assignment and queues it again, up to three times with growing delays; it then arrives as `available` again and is treated as new. The dashboard shows "assigned, waiting — GitHub has re-queued it N times".
- In every case GitHub's own limit applies: a job that waits 24 hours is ended by GitHub. Running Man never cancels a job.

## 8. Required tests (against `FakeGitHub`, controllable clock, stand-in workers)

1. A message redelivered after a crash between commit and acknowledge changes nothing.
2. A crash after `acquireJobs` and before the commit: one runner starts, not two, not none.
3. Two sets, one slot: grants alternate by the rule; a burst of 20 in one set does not delay the other's first job by more than one grant.
4. `assigned` drops while a launch is in flight: the claim is refused, nothing is registered.
5. A second session answers `conflict`: `taking_over`, retried, connected when the first is closed; the other sets never notice.
6. Each guard of §3 failing: nothing is acquired or registered for that set; others continue; the dashboard sentence names the difference.
7. A job of a repository outside the target's served list: refused, the set is held.
8. The queue token expires mid-poll: refreshed once, no message lost or doubled.
9. The admin token is within 60 s of expiry: exchanged before the next call; two concurrent calls make one exchange.
10. Request ids above 2^53 survive record → acquire → started unchanged.
11. Shutdown closes every session; start after a kill closes the remembered one first.
12. No one-job configuration, admin token, queue token or registration token appears in the database, the log or an error (the existing redaction guard, extended).
