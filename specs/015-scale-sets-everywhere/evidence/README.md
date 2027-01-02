# Validation Evidence

**Nothing is built and nothing is accepted.** This file holds the live checks of each increment, as rows to be filled. **Every row is LIVE VALIDATION PENDING.** No simulated row may stand in for a live one.

The lab these rows are written for: **one organization**; a scratch repository in it with a workflow of one job that sleeps for a given time and takes its `runs-on` as an input; **host A** with a limit of 2 that offers the container kind and the sandbox kind; **host B** with a limit of 1 that offers the container kind. No row needs a second organization; "What one organization cannot show" says what still does.

Rules for every run, as in 011's evidence: write what was seen, with times; a row reported by the operator and not observed by this project says **REPORTED, not verified by us** and stays pending; name no account, repository, person or host ("one organization", "a scratch repository", "host A"); no token, key or one-job configuration; `bun scripts/scan-evidence.ts specs/*/evidence` before committing. If GitHub ends or cancels a job where a row expects it to go on, stop and report it.

| What | Where | Status |
| --- | --- | --- |
| The rows below | this file | all LIVE VALIDATION PENDING |
| The steps for each row | [../quickstart.md](../quickstart.md) part B | written; not run |
| A report per increment | `live-run-<date>-<increment>.md` in this directory | not yet written |

## Increment A — what is deployed (0.15.2), before anything is built

These are 011's rows, made on the lab; what is seen is written into 011's evidence as well.

| Id | What is to be observed | 011's row | Status |
| --- | --- | --- | --- |
| NA-01 | **A number below the runners that live.** A scale-set job (sleep 300) runs on a host that is the only one of its kind; the host is drained. The row says capacity reported 0 with 1 busy; **the job goes on and succeeds**. A second job queued meanwhile stays queued at GitHub, unassigned, also in the instant the first ends; after Resume it is assigned and started within about fifteen seconds | S-21 | **LIVE VALIDATION PENDING** |
| NA-02 | The same under an update of the host's worker from the dashboard, under the rule as amended on 2027-01-01: the job queued during the drain is **not** assigned until the host is back (on 2027-01-01, before the amendment, it was REPORTED as assigned at the instant the running job ended) | S-09, S-10 | **LIVE VALIDATION PENDING** |
| NA-03 | What the run of 2027-01-01 left for one organization: Remove with an idle registered runner; `SCALE_SETS` switched off with a scale set left; an organization that stops being served (on a scratch organization or repository only); "Update all" on a host that only scale sets use | S-14, S-16, S-17, S-20 | **LIVE VALIDATION PENDING** |
| NA-04 | With `LOG_LEVEL=debug`: for three jobs, when GitHub's message that the job started reached the server, and whether the poll open at that moment had been ended early to send a new number (#310) | — | **LIVE VALIDATION PENDING** |

## Increment B — scale set only, for the container type

| Id | What is to be observed | Status |
| --- | --- | --- |
| NB-01 | **The move.** The organization is "beside" for Linux ARM64 containers with one standing runner busy (sleep 180) and at least one idle. "Scale set only" shows, before the confirmation, the scale set's line and the jobs of seven days that asked for standing runners. After it: the idle runner is gone from GitHub and from its host within about two minutes; the busy one finishes and is not replaced | **LIVE VALIDATION PENDING** |
| NB-02 | **Nothing stands.** With no job queued, read the runner group's runners at GitHub every minute for ten minutes: none of that type. Both hosts' cards say "ready" with their free slots | **LIVE VALIDATION PENDING** |
| NB-03 | **A job runs.** Ten jobs naming `running-man-linux-arm64`, one after another (sleep 10). For each: the time from assigned to its runner being started, and to the job started. Expected: a runner being started within 30 seconds (median) | **LIVE VALIDATION PENDING** |
| NB-04 | **A job that still names the standing labels.** Queue one. Expected: it stays queued; within two minutes of being seen the home page says it asks for standing runners this organization no longer keeps and offers the way back. Cancel the run, or go back (NB-05) and see it run | **LIVE VALIDATION PENDING** |
| NB-05 | **Back, under a running job.** With a scale-set job running (sleep 180) and one queued: "Keep standing runners again". Expected: standing runners appear; the running job succeeds; the queued one runs. Then to "scale set only" again with a job running: it succeeds | **LIVE VALIDATION PENDING** |
| NB-06 | **A restart with nothing standing.** With one job running and one queued at GitHub: restart the server. Expected: the running job is counted throughout and succeeds; the queued one runs next; write down what the row said between the restart and the first poll | **LIVE VALIDATION PENDING** |
| NB-07 | **An update of a host on which nothing stands.** "Update all" with no job running. Expected: each host is updated and counted as back without "Go on"; a job queued during it stays unassigned and runs after | **LIVE VALIDATION PENDING** |
| NB-08 | **The second host joins by what it measured.** With host B stopped, the scale set reports 1 (host A's container slot). Start host B. Expected: the number rises by 1 within a pass, with no action at GitHub; two jobs queued together run one on each host | **LIVE VALIDATION PENDING** |
| NB-09 | **The heartbeat refuses the move**, where the lab uses it: with the heartbeat on for the repository, "scale set only" is refused with the reason. Otherwise: not applicable, and say so | **LIVE VALIDATION PENDING** |

## Increment C — the sandbox scale set

| Id | What is to be observed | Status |
| --- | --- | --- |
| NC-01 | **Created, and a job runs**, beside the standing sandbox runner. Create the sandbox scale set; queue a job naming `running-man-linux-arm64-sandbox` that builds and runs a container. Expected: the job passes; in the worker's log on host A the sandbox is made and "verified" **before** "The launch is claimed"; the sandbox is gone within a minute of the job's end | **LIVE VALIDATION PENDING** |
| NC-02 | **What a start takes.** Ten such jobs one after another. For each, from the row and the worker's log: assigned → launch taken by the host → sandbox ready → claimed → job started. Expected: started within 90 seconds of assigned (median); none taken back. (For scale: making a sandbox ready was REPORTED at 36.0 to 37.6 s on 2027-01-02, before the allow rules were given in few commands) | **LIVE VALIDATION PENDING** |
| NC-03 | **A hold.** Only when host A's card shows the sandbox kind held by itself; do not break a host to make one. Expected while held: the row says "no host: its kind is held", number 0; a job queued stays queued at GitHub, unassigned; when the hold lifts it is assigned and runs | **LIVE VALIDATION PENDING** |
| NC-04 | **A maximum of 0.** Set the sandbox kind's maximum to 0 on host A. Expected: as NC-03, with the reason "at a maximum of 0"; back to 1: the queued job runs | **LIVE VALIDATION PENDING** |
| NC-05 | **A sandbox that fails validation for an assigned job.** Only if it arises by itself. Write down: what the row said and when; whether GitHub took the job back at about 300 s; whether the job was given again before room was reported; when the worker's one re-check came; whether the job then ran | **LIVE VALIDATION PENDING** |
| NC-06 | **No ordinary job in a sandbox.** Fill every container slot (sleep 300), leave the sandbox slot free, queue one more ordinary job. Expected: it waits; no sandbox is made on host A (its worker's log shows none); it runs in a container when a slot frees | **LIVE VALIDATION PENDING** |
| NC-07 | **A run cancelled while its sandbox is being made.** Queue a sandbox job and cancel the run about ten seconds after it is assigned. Expected: the claim is refused, the sandbox removed, nothing registered at GitHub; the row does not say "took it back" | **LIVE VALIDATION PENDING** |
| NC-08 | **Scale set only, for the sandbox type.** After NC-01 and NC-02: move it. Expected: the standing sandbox runner leaves; at rest no sandbox exists on host A and none of that type is registered; a sandbox job still runs | **LIVE VALIDATION PENDING** |
| NC-09 | **The macOS guest is refused by name**, where a host offers it: creating its scale set answers with the reason and the issue. Otherwise: not applicable | **LIVE VALIDATION PENDING** |

## Increment D — a host's slots shared by its kinds

Host A: limit 2; container maximum raised to 2; sandbox maximum 1. Both types "scale set only".

| Id | What is to be observed | Status |
| --- | --- | --- |
| ND-01 | **The complaint, answered.** Three ordinary jobs queued together (sleep 120), no sandbox job: two run on host A and one on host B. Then one ordinary job running on host A and a sandbox job queued: one of each runs on host A | **LIVE VALIDATION PENDING** |
| ND-02 | **Two types told of one slot.** One ordinary job running on host A and host B busy, so that one slot is open and both scale sets report it. Start a sandbox job and an ordinary job within a second of each other (sleep 120). Write down which is seen: (a) one runs and the other's row says "job assigned, waiting for a slot"; (b) one runs and the other stays queued at GitHub with nothing assigned. Repeat ten times; write down how often each | **LIVE VALIDATION PENDING** |
| ND-03 | **The waiting job is first.** In case (a) of ND-02: when a slot it can use frees, the waiting job is started within one pass (about ten seconds), before anything else; neither row shows "taken back"; write down how long it waited | **LIVE VALIDATION PENDING** |
| ND-04 | **Nothing frees: the take-back.** Case (a) with sleep 420. Expected at about 300 s: the waiting row says GitHub took the job back once. Write down the time; **whether the job is then given again at once or held while no room is reported**; that no runner was started for it; that it runs when a slot frees. (This is what 011's S-05 asks, seen with two types of one organization) | **LIVE VALIDATION PENDING** |
| ND-05 | **A waiting job across a restart.** Case (a) with sleep 240; restart the server while one runs and the other waits. Expected: the waiting row says so again within a pass of the first poll, and the job is started first when a slot frees | **LIVE VALIDATION PENDING** |
| ND-06 | **A standing runner due at the same moment**, where the lab keeps any standing runner (for example a repository served on its own): case (a), then make one due. Expected: the waiting job gets the slot. Otherwise: not applicable | **LIVE VALIDATION PENDING** |
| ND-07 | **The host that is chosen.** With both hosts idle, one ordinary job: it runs on host B. Ten times; write down the host each time | **LIVE VALIDATION PENDING** |
| ND-08 | **The card.** Host A's card says how many slots are open, that one is shared between its kinds, and the most memory its limits allow at once against what it has. With the container maximum back at 1: "no slot is shared" and the number to raise | **LIVE VALIDATION PENDING** |

## Increment E — routing by the switch

A fallback the operator is willing to run two scratch jobs on. The repository is the one the switch acts on.

| Id | What is to be observed | Status |
| --- | --- | --- |
| NE-01 | **Today's line, no edit.** The workflow reads the variable as 006's guide says. With the container type "scale set only": the variable holds the list with the scale set's name, and the job runs on an own host. (Also what is NOT MEASURED until then: that a list holding one scale set's name matches as the bare name does) | **LIVE VALIDATION PENDING** |
| NE-02 | **To the fallback.** Automatic routing on, a fallback chosen. Stop both hosts. Expected after 120 s: the variable holds the fallback's labels; the record says why, with since when no host could serve. A job queued then runs on the fallback | **LIVE VALIDATION PENDING** |
| NE-03 | **And back.** Start a host. Expected after 300 s of it being able: the variable holds the scale set's name again; the next job runs on an own host. Write down both times | **LIVE VALIDATION PENDING** |
| NE-04 | **A full pool is not an absence.** Keep every slot busy for an hour with jobs queued behind them. Expected: 0 automatic changes; the queued jobs wait and run | **LIVE VALIDATION PENDING** |
| NE-05 | **An update is not an absence.** Update host B's worker with host A stopped. Expected: no change of the variable; a job queued meanwhile runs after the update | **LIVE VALIDATION PENDING** |
| NE-06 | **A choice made by hand holds.** Pin the type to the fallback with both hosts able; wait ten minutes: no change. Release: it returns by the rule | **LIVE VALIDATION PENDING** |
| NE-07 | **A value changed outside.** Edit the variable at GitHub by hand. Expected: within the next reading the place says "changed outside Running Man", nothing is written, and taking over is one confirmed action that shows the value found | **LIVE VALIDATION PENDING** |
| NE-08 | **The per-type lines under the list.** With the list still written, a workflow with the per-type lines: the ordinary job and the sandbox job each reach their own scale set. (NOT MEASURED until then: that an entry read from a list is empty and the line falls to its literal) | **LIVE VALIDATION PENDING** |
| NE-09 | **The map.** Move the place to the map. Hold or stop the sandbox kind and keep the container kind served. Expected after 120 s: the sandbox entry holds the sandbox fallback, the container entry the own name; a sandbox job runs on the fallback and an ordinary job on an own host | **LIVE VALIDATION PENDING** |
| NE-10 | **A mapping with further keys.** On a scratch workflow only: a `runs-on` given a mapping with `labels` and one more key. Write down whether the job starts. Nothing is built on it; if it starts, the map gains `labels` and unedited lines keep working under it | **LIVE VALIDATION PENDING** |
| NE-11 | **A re-run.** Change the variable between a job's first attempt and its re-run; write down which labels the re-run asks for (006's check C-13) | **LIVE VALIDATION PENDING** |
| NE-12 | **A line that was not edited, under the map.** On a scratch workflow: today's line while the map is written. Write down what GitHub does with the job, so that the confirmation's sentence is what is seen | **LIVE VALIDATION PENDING** |

## What one organization cannot show

011's rows S-01, S-03, S-05, S-06, S-07, S-12 and S-13 are written for two organizations and stay LIVE VALIDATION PENDING (#309, #259). ND-02 to ND-06 show how GitHub treats two scale sets told of one slot, with two types of one organization. They do not show two installations and two runner groups at once, and no row of 011 changes its status because of them.

## What the simulated suite will and will not show

It will show that positions, starts, numbers, the division and sharing of a host's slots, the order for a sandbox, and the routing rule do what the contracts say, against stand-ins this project wrote. It cannot show that GitHub treats a number, an assignment, a take-back or a `runs-on` expression as the stand-ins do. That is what the rows above are for.
