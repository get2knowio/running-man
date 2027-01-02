# Research: Scale Sets for Every Kind of Runner, With No Standing Runners

Written 2027-01-02 against `main` at 0.15.2, and revised the same day with the owner's answers to the eight questions of the first draft (spec.md, Clarifications, second session) and with what was REPORTED for 0.15.2 (013 evidence, the sixth run). **Nothing was executed against GitHub by this project.** What is known of GitHub comes from 011's research (its sources are listed there) and from runs the operator REPORTED; each is cited by its evidence file. What is said of Running Man was read in the code at that revision, with the file named.

Words: **runner type**, or type = operating system, measured architecture, class: what a runner is. **Request** = what a job asks for by the scale set it names: operating system, architecture, and container, sandbox or any. **Kind** = what a host offers, its offering key `<os>/<arch>/<method>`. **Place** = an organization's runner group. **The number** = the capacity a scale set sends with each poll.

## R1 — What is deployed, as read in the code

| # | Fact | Where |
| --- | --- | --- |
| 1 | A target's mode is one of `registration`, `beside`, `scale_set`, stored **per target**, not per kind. `scale_set` is refused: `409 not_in_this_release`, "Serving an organization through its scale set alone is not built yet." | `src/core/scale-sets.ts` (`changeTargetMode`); `targets.mode`, migration 12 |
| 2 | A scale set can be created for a container kind only; any other kind is refused with `422 kind_not_yet`. The name comes from a table keyed by method: none for `docker-container` and `tart-vm`, `-sbx` for `sbx-sandbox`, `-vm` for `proxmox-vm` | `src/core/scale-sets.ts` (`createScaleSet`, the suffix table) |
| 3 | Scale sets are planned **per kind**: `runScaleSetStep` groups the sets by `offering`, and `planScaleSets` sees the hosts' free slots of that one kind | `src/core/scale-set-plan.ts`, `shared/scale-plan.ts` |
| 4 | The free slots of a kind on a host are what the capacity step found for that host offering: the launches its plan allows, less those the standing runners take, plus those kept back for an assigned job | `src/core/capacity.ts` (the block that writes `core.scaleSets.room`), `src/core/scale-set-room.ts` (`roomNow`) |
| 5 | **A host's limit is divided between its kinds by fixed numbers.** Each kind has a wanted number; `allocate(hostMax, offerings)` hands the host's limit out in the order those numbers were set, "so that an offering never takes a slot another was already given"; `loweredTargets` lowers a kind's wanted number when the kinds together want more than the host allows | `shared/capacity.ts` |
| 6 | Standing runners fill what they are given: a served target with no maximum asks for as many as the kind may hold (`askedInAll`), and the allocation's third step "keeps the pool full". Each served target keeps a minimum of one idle runner on each host offering | `shared/allocation.ts` |
| 7 | 5 and 6 together are the owner's complaint: a slot given to the sandbox kind holds a standing sandbox runner, and no ordinary job can use it. |  |
| 8 | A host or kind that cannot start a runner now (drained, draining for an update, held, making room for a test, out of contact, not yet checked after a start) gives neither free slots nor its runners to the number | `src/core/scale-set-room.ts` (`mayStartNow`, `runnersToCount`), 011 FR-021 as amended |
| 9 | An assigned job with no runner comes before a standing runner of **its kind** on a host (`owedOfKind`) | `src/core/capacity.ts`, `src/core/scale-set-room.ts` |
| 10 | The host for a scale-set runner is the one with the most free slots of the kind | `shared/scale-plan.ts` |
| 11 | The sandbox method makes and validates its sandbox in `ready`, which the worker's run loop calls **before** it claims the launch; the claim is where the one-job configuration is obtained, and for a scale set's runner the claim also reads the count of assigned jobs again | 013 `contracts/launch-method.md` §5.3, §6; `src/core/claim.ts` (`scaleSetClaimRefusal`, `scaleSetRegistration`) |
| 12 | A launch must be claimed within two minutes unless its kind says otherwise | `src/db/runners.ts` (`LAUNCH_TTL_MS`), `shared/offerings.ts` (`launchTtlMs`) |
| 13 | The cloud switch reads and writes **one repository variable, in the first repository connected**, and only on the operator's request: "Nothing here writes on a tick, a restart or a setting change" | `src/core/cloud-switch.ts` |
| 14 | The variable's value is a JSON list of 1 to 10 labels, which a workflow hands whole to `runs-on`. "Own runners" is normally **the variable not existing**: the workflow's own literal after `||` then names the standing runners' labels. A value that an own label set contains is recognised as "own, explicit" | `shared/cloud.ts` (`parseVariableValue`, `stateOfValue`), `docs/cloud-runners.md` |
| 15 | The heartbeat is dispatched only while a host has "at least one runner idle and online in GitHub" | `docs/availability-heartbeat.md`, `src/core/heartbeat.ts` |
| 16 | After an update of a host's worker the host counts as back when a runner appears on it, or the operator presses "Go on" | 009 increment B; #262 |
| 17 | Each host reports, per kind, the most of it at once and the memory each runner is given, and the machine's own memory. "Reported by the host; shown, never decided on" | `shared/resources.ts` (`Reserved`, `reservedSum`, `RESERVED_SHARE` 0.75) |

## R1a — What the run of S-21 showed of the complaint (REPORTED 2027-01-02)

From 011's evidence, `live-run-2027-01-02-s21.md`; the operator's account, not verified by us. Before the check the Mac, with a limit of 2, held one standing container runner and one sandbox runner, and the scale set of the organization, beside them, reported 0 and said "no free slot". To give it a slot the operator drained the sandbox kind and set the container kind to 2, by hand; afterwards both were put back. The sandbox kind was without a runner for 7 minutes 51 seconds and the container kind without a standing runner for 4 minutes 54 seconds. This is R1's rows 5 to 7 seen on a real host: a slot held by a standing runner of one kind is of no use to anything else. Increment B takes the standing runners away; increment D lets the slot they leave serve either kind.

The same run is what increment A's first row asked for: a job ran on for 3 minutes 31 seconds while its scale set reported 0, and succeeded; the job queued meanwhile was assigned 0.3 seconds after the number rose again. One organization, one host, one run, the Drain button; not an update of a worker.

## R2 — "Scale set only", per organization and type

**Decision.** The position is kept per organization **and type**: standing only, beside, scale set only.

*Why per type.* The mode of 011 is per target. A target keeps standing runners on every host offering (R1, 6), so a per-target "scale set only" would withdraw the standing sandbox runners on the day the container type moves, before a sandbox scale set exists. Per type lets increment B move the container type and increment C the sandbox type, each on its own evidence. The set "any" (R11) has no position: it keeps no standing runner, and takes what the positions of the two types leave open.

*Alternatives rejected.* (a) Per target, as stored today: forces both types at once. (b) A standing minimum of 0 and a maximum of 0 on the target: it is how the allocation would express it, and the allocation's maximum is per target too, and allows 1 to 8, not 0. (c) Removing standing runners for everybody with one server setting: an upgrade must change nothing (FR-019).

**What "scale set only" does to the allocation.** For the host offerings of that type the target is "not serving": the existing allocation then withdraws "everything that is not running a job", registration first, and adds nothing (`shared/allocation.ts`, the `not_serving` withdrawal). No new mechanism is needed to withdraw; what is new is that the answer differs by type.

**The order of a move that loses no job.**

1. Standing only → **beside**: create the scale set, start listening. Nothing else changes (011).
2. Move the workflows. Either edit `runs-on` to the scale set's name, one workflow at a time; or, where the lines read the switch's variable, write the scale set's name as the variable's own value (R7), which moves every such line at once and back again.
3. Watch: the confirmation page shows how many jobs of the last seven days asked for standing runners of the type, per repository, from the job observer's record of what each job asked for.
4. **Scale set only.** Idle standing runners of the type are withdrawn, registration first. GitHub may give a standing runner a job in the instant before its registration is removed; such a runner is then busy, is left alone, finishes, and is not replaced (today's rule for any withdrawal).
5. A job that still asks for the standing labels after that finds nobody. It is not lost: it waits at GitHub (24 hours, GitHub's documentation). The job observer sees it as asking for "something no host offers"; FR-013 turns that into a sentence that names the cause and the action.

**Back.** To beside: the target serves again for the allocation, which registers standing runners as slots allow; nothing is asked of the scale set. To standing only: 011's path (FR-047 there).

**The heartbeat trap.** In "scale set only" no runner stands idle, so the heartbeat's third condition (R1, 15) never holds and it is never dispatched. A repository whose workflows route by the heartbeat would then send every job to the paid fallback, silently, which is the opposite of the owner's first goal. Hence FR-015: the move is refused while the heartbeat is on for a repository of the organization. The same holds the other way round, so FR-075 refuses turning the heartbeat on for a repository of an organization that is already in "scale set only". Such a repository moves after increment F, or turns the heartbeat off and writes the variable by hand.

**An empty host is a healthy host.** With nothing standing, every host is empty at rest. Two places in the product read "no runner yet" as "not ready": a host's card (#323 reports one such card) and the wait after an update (R1, 16; #262). Both become wrong for every host, not for a rare one; FR-017 brings #262 into increment B.

**What is not changed.** Reconciliation, stray detection, host recovery and the REST runner list see a scale set's runner as they do today (011 R23.5). The job observer keeps running (FR-018).

## R3 — Types, requests, classes, names

**A runner type is `<os>/<arch>/<class>`.** The class follows from the method by a fixed table, which is the product's existing grouping of kinds (`kindOf` in `shared/offerings.ts`: container, engine, guest):

| Method | Class | Runner type |
| --- | --- | --- |
| `docker-container` | container | `linux/arm64/container`, `linux/x64/container` |
| `sbx-sandbox` | sandbox | `linux/arm64/sandbox` |
| `proxmox-vm` (013 increment C; not built) | sandbox | `linux/arm64/sandbox`, `linux/x64/sandbox` |
| `tart-vm` | macOS guest | `macos/arm64/guest` |
| anything else | — | none |

**A request is `<os>/<arch>/<container, sandbox or any>`**, and a scale set is for one organization and one request. This is the owner's answer 4 of 2027-01-02. Asked whether the sandbox set is one for every method, the owner said: "We need the ability for some jobs to run across sandbox and Docker runners, while other jobs to be able to specify the VM/sandbox runners"; and, put the three sets: "Three sets, VM and sandbox as one class".

| Request | Served by | Scale set name |
| --- | --- | --- |
| `linux/arm64/container`, `linux/x64/container` | the container type | `running-man-linux-arm64`, `running-man-linux-x64` |
| `linux/arm64/sandbox`, `linux/x64/sandbox` | the sandbox type, whatever the method | `running-man-linux-arm64-sandbox`, `running-man-linux-x64-sandbox` |
| `linux/arm64/any`, `linux/x64/any` | either type; a container when a container slot is free at the launch (R11) | `running-man-linux-arm64-any`, `running-man-linux-x64-any` |
| `macos/arm64/guest` | the macOS guest | `running-man-macos-arm64`, kept, not created |
| anything else | — | none: refused |

*Why one set for every method of the sandbox class.* The owner, 2027-01-01: the label `linux-sandbox` "in the generic sense to apply to all of that class"; #280, as amended that day: "before any workflow uses one, rename them to follow the class (for example `running-man-linux-arm64-sandbox`)"; and the answer above. With direct assignment the only thing that tells the server what a job needs is which scale set it was assigned to (011 R23.2), so a set per method would make a workflow name the method. One set per class keeps the workflow line when a host uses another method. A job cannot ask for a virtual machine in particular: not built, and not filed.

*Why a third set and not a rule on the first.* The first draft read the owner's earlier sentence ("We only added the sandbox so that we could have a build environment with Docker access") as "no ordinary job ever goes into a sandbox". The later sentence refines it: some jobs may, by their own choice. The choice has to be readable by the server, and the set a job names is the only thing the server is told of a job; so the choice is a set. Labels on one set would do it too, and whether a scale set answers to several labels is NOT MEASURED (011 L-10, #269).

*What it costs.* `scale_sets` is keyed by target and offering today, and the plan groups by offering. Both move to the request (data-model.md). No scale set of a second method exists, and none was ever created under `-sbx` or `-vm` (R1, 2), so nothing is renamed at GitHub. The cost of three sets where there was one is in R11.

*The architecture* in a type is the one in the host's offering key, which the host measured and the server judged (`judge`, `hostArch`). No name or label is read for it.

**A new host joins by measurement.** A host reports its offerings; each maps to a runner type; the plan for every request that type serves includes the host from its next capacity step. Nothing is created per host. Where the type is new, creating the scale sets is a write at GitHub in each organization's runner group, and nothing is written to GitHub unasked anywhere in the product; so it is offered, with one confirmation for all organizations (FR-008), the set "any" of that architecture among them (FR-067).

## R4 — A host's slots, shared by its kinds

**Today** (R1, 5): fixed division. **Decision:** a slot is held for a kind only as far as standing runners of that kind are kept there; the rest of the host's limit is open to every kind of the host, each up to its own maximum.

For one host with limit *L*; for each kind *k*: maximum *m<sub>k</sub>* (the operator's number, capped by the host's own maximum for the kind; 0 when the kind cannot be started there now), occupied *o<sub>k</sub>* (its runners that hold a slot), standing *s<sub>k</sub>* (what the allocation asks there for targets that keep standing runners of that type; 0 when none does):

- held for *k*: *h<sub>k</sub>* = max(*o<sub>k</sub>*, min(*m<sub>k</sub>*, *s<sub>k</sub>*)), the standing part handed out in the order the numbers were set, never past *L* in sum (today's rule, applied to the standing part only);
- open: *F* = max(0, *L* − Σ *h<sub>k</sub>*);
- usable by *k* now: *u<sub>k</sub>* = min(*m<sub>k</sub>* − *h<sub>k</sub>*, *F*), never below 0; plus, inside *h<sub>k</sub>*, what the standing runners of *k* leave free, as today.

A request's free slots on the host are the sum of *u<sub>k</sub>* over the kinds there that serve it, capped by *F*: for the container and the sandbox request the kinds of that one type, for the request "any" the kinds of both, so that an open slot either could fill is counted once (FR-063). The number of a scale set is its counted runners plus its request's free slots over all hosts (FR-024). When every kind keeps standing runners with no maximum, *s<sub>k</sub>* fills *m<sub>k</sub>* and *F* is 0: exactly today. When the maximums add up to *L*, *u<sub>k</sub>* never overlaps: no slot is shared, which is how an operator opts out (FR-031).

**What is reported when one open slot could serve several requests.** Three ways, the same three 011 weighed across organizations (R23.3, R25.7, R28):

| | (a) Tell every scale set that could use it | (b) Fixed division | (c) Turns between types |
| --- | --- | --- | --- |
| A slot idles while a job of another type waits | never | always: the complaint | for a turn |
| A job assigned with no slot | in the race for the last open slot: the window is the time a lowered number takes to reach GitHub | never by this | never by design; 011 found three gaps in it (#256, #257) |
| What it asks of GitHub | a held poll is ended when the number changes | nothing more | more polls (011 R26.6) |

**Decision: (a)**, as the owner chose across organizations on 2026-12-31 ("I personally don't care whether the same slot is offered to two orgs"), and across kinds of scale set on 2027-01-02. Asked "Do you accept one free slot being offered to several kinds of scale set at once?", with the worst case stated, the owner said: "Yes".

*The worst case*, with its sources, is in spec.md. Two things soften it. First, the window is short: the server ends the held poll and sends the lower number the moment a slot is taken (`SCALE_SET_RENEW_POLL`), and the number was REPORTED to act at once (L-06). Second, a job that waits assigned is first for the next slot it can use, across requests (FR-025; R1, 9 extended from "its kind" to "any kind whose slot it can use"). With three sets for each architecture one open slot is in up to three numbers for each organization, so the race has more takers; the window is the same.

*What is different from organizations.* A sandbox job and an ordinary job cannot use every slot alike: host B runs no sandbox. So "the next slot that frees" may be one the waiting job cannot use. FR-027 (below) keeps flexible slots free where it can, and FR-025 orders by who has waited longest among those that *can* use the slot.

**Which host.** Today: the most free slots of the kind. With shared slots that sends an ordinary job to host A (two open slots) while host B's one slot, which only ordinary jobs can use, stays free; a sandbox job arriving next then finds host A full. **Decision:** the host whose free slot the fewest other runner types could use, then the most free slots (FR-027). On the lab: ordinary jobs fill host B first, and so do the containers started for the set "any". This is a part of #271.

**The lowering of wanted numbers** (`loweredTargets`) stays for a kind that keeps standing runners and stops applying to the sum across kinds: the sum may exceed *L* by design, and *L* is held at each start and claim (FR-026).

## R5 — Memory

A host reports what each runner of a kind is given and what the machine has (R1, 17). A container runner may be given 12 GiB and a sandbox 4 GiB, so "two runners" is 24, 16 or 8 GiB depending on the mix.

| | (a) Count runners; show and warn | (b) Memory decides |
| --- | --- | --- |
| Rule | host limit and kind maximums; the card shows the most memory any allowed mix takes | a runner is started, and a slot reported, only while the memory given to live runners plus the new one fits a budget |
| What it needs | the sizes, already reported | a budget that means the same on every host. It does not today: container runners on a Mac live inside the engine's own machine, whose memory bounds them; sandboxes take the Mac's memory beside it; sizes may be absent ("no limit") |
| Risk | an operator raises a maximum past what fits; the card warns | a number sent to GitHub that depends on figures the product has so far only shown |

**Decision: (a)**, confirmed by the owner on 2027-01-02 ("Should limits be counted in runners, with a memory warning, for now?": "Yes"). The operator can already express every safe mix with counts: on a host where two container runners do not fit, the container maximum is 1 and the sandbox maximum 2 under a limit of 2. What changes with shared slots is that the worst case is no longer "every kind at its maximum" (`reservedSum`) but "the worst mix the limit allows"; FR-029 recomputes the warning for that. (b) is issue text 1.

## R6 — The sandbox scale set

**What does not change.** The order on the host: make the sandbox, validate it, and only then claim (R1, 11). A sandbox that fails is removed and handed nothing; nothing was registered. The kind's holds, its one automatic re-check, its template, its maximum. The worker and its protocol: the launch of a scale set's runner reaches the host as any launch does, and the claim is the server's (`src/core/claim.ts`), which already handles a scale set's runner. **Expected: no worker change** (FR-039); increment C's first task proves it with a stand-in host that reports the sandbox kind.

**What changes, because the job is assigned before its sandbox exists.**

| | Standing sandbox runner (today) | Sandbox scale set |
| --- | --- | --- |
| When the sandbox is made | ahead of any job | after GitHub assigned the job |
| What the job waits | nothing: the runner is idle | the launch: REPORTED 20.9 to 21.5 s to make a sandbox ready on 0.15.2 (2027-01-02, the sixth run, three launches; it was 36.0 to 37.6 s on 0.15.1), plus the runner connecting |
| What a failed validation costs | nothing at GitHub; "the job stays queued" | the job stays **assigned**, with 300 s (REPORTED) until GitHub takes it back |
| What a hold does | no runner is offered | the host leaves the number at once (R1, 8); with no other host the set reports no room and new jobs stay queued, unassigned |

**The time budget.** Against the 300 seconds REPORTED for the take-back: about 21 s to ready (REPORTED for 0.15.2: 20.9, 21.0 and 21.5 s, of which the allow list is 1.8 to 1.9 s since it is given as 27 names in 4 commands; the longest step is now "ssh agent" at 6.6 s), a claim, and the runner's start (for a container REPORTED as about 5 s from launch to job started). About a fourteenth of the 300 s. Expected under 40 s from assigned to started; NOT MEASURED through a scale set (check NC-02), and ten launches in a row were not reported (013's row B-58). The product's own bound is tighter than GitHub's: a launch not claimed in 120 s ends (R1, 12), the host is passed over for ten minutes where another has room, and the next launch is delayed 5 s, 10 s … 5 min (`src/core/scale-set-plan.ts`). FR-036 shows the times and warns at 150 s.

**A failed validation on an assigned job.** Another able host: the plan starts the runner there in its next pass (011 story 5, scenario 6). The only host: the kind is held, so the set reports no room; the job waits assigned; the dashboard says so after 60 s (011's notice); GitHub takes it back at about 300 s; with no room reported it is ASSUMED to stay queued (NOT MEASURED, 011 S-05, this feature's ND-04); the worker's one re-check comes five minutes or more after the hold began (013); if it passes, the number rises and the job is assigned again. Cost: one of three assignments, and at least five minutes. Making that re-check sooner when a job is known to be assigned would need the server to tell the worker, which is a change of the worker interface; issue text 3.

**A cancelled job.** The claim reads the count again; with no job for it the claim is refused, the sandbox removed (`SCALE_SET_CLAIM_AFTER_TAKE_BACK=refuse`, 011). About 21 s of work is thrown away; nothing is registered.

**An update of the host's worker.** REPORTED on 2027-01-02 (the sixth run, one update to 0.15.2): the sandbox kind was on during the update and came back with no command, after 2 minutes 46 seconds without a runner of that kind. Read in the code: a worker makes its full check when it starts, and until it has, the kind is held (`separation_not_measured`). For a scale set this is a hold like any other (R1, 8): the host leaves the sandbox set's number for that time, a sandbox job queued meanwhile stays queued at GitHub, unassigned, and the set "any" is served by containers (R11). It is under the ten minutes for which routing counts an update as able (R7.4).

**The template.** REPORTED on 2027-01-01: 36.5 s without a template, 33.6 s with one. The difference is small on those two figures, so a host without a template is served and marked (FR-038), not excluded.

**Nothing kept warm.** The owner's decision of 2026-12-30: by demand only, "to be looked at again for a kind that boots a machine". A sandbox at about 21 s of 300 s does not force it; #270 stays open for a kind whose start is long.

## R7 — Routing by the switch

### R7.1 How a job reaches a scale set

By the scale set's name, alone after `runs-on` (011 R3: "the name is the label"; REPORTED in four runs). GitHub's documentation says a scale set may carry several labels and be targeted by them; whether that holds for a scale set made by these calls, and whether `[self-hosted, <name>]` matches, is NOT MEASURED (011 L-10, #269). **Nothing here uses labels on a scale set.** So `runs-on: [self-hosted, linux-sandbox, ARM64]` keeps reaching standing sandbox runners only, and a job reaches the sandbox scale set only when its line yields that set's name.

### R7.2 What the switch writes today, and the one thing that must change for the list

Today (R1, 14): a list of labels, or nothing for "own". With no standing runners, "nothing" sends a job to the line's literal, which names labels nobody carries. So for a place whose container type is in "scale set only", own runners are written explicitly as `["running-man-linux-arm64"]` (011 FR-055, R17; #279). The workflow line in use today,

```yaml
runs-on: ${{ fromJSON(vars.RUNNING_MAN_RUNS_ON || '["self-hosted","linux","ARM64","<host label>"]') }}
```

hands that list to `runs-on` unchanged. **No edit is needed for ordinary jobs** (SC-012). NOT MEASURED: that a list holding one scale set's name matches as the bare name does (check NF-01; every REPORTED run wrote the name alone).

What an operator should still change when next editing the file is the literal after `||`. It is used when the variable is absent: a pull request from a fork, a variable somebody removed. It should name the scale set. Until it does, such a job waits and is shown (FR-013).

### R7.3 Why a list cannot carry several requests, and what the variable becomes

A line hands the whole value to `runs-on`. A list is one label set: every label must be on the runner. There is no value of a list that sends one job to the container set, another to the sandbox set and a third to the set "any". #294 says the same of standing runners.

The owner: "don't introduce a second variable. Either fix runs-on or finish the automatic routing." So the one variable's shape grows:

```json
{ "linux_arm64": ["running-man-linux-arm64"], "linux_arm64_sandbox": ["<fallback label>"], "linux_arm64_any": ["running-man-linux-arm64-any"] }
```

and a job picks its entry:

```yaml
runs-on: ${{ fromJSON(vars.RUNNING_MAN_RUNS_ON || '{}').linux_arm64_sandbox || 'running-man-linux-arm64-sandbox' }}
```

The keys are the request with underscores, the word `container` left out, so that an expression can name them with a dot. The owner, asked "May the variable hold an entry per runner type, with a one-time `runs-on` edit for Docker jobs that opt in?": "Yes". The literal after the last `||` is the own scale set's name: own runners stay the safe state, as 006 decided.

**Existing repositories.** The map is written only for a place the operator moved to it (FR-041). Every other place keeps the list, and its lines keep working unchanged. **The one-time change**, for a repository that wants its container-engine jobs routed: each job's `runs-on` line is replaced by the line the dashboard shows for its request. **Why it is unavoidable:** a line that hands the whole value to `runs-on` can be told one thing, and three requests need three.

**Which request the list speaks for.** The container request, unless the operator chose "any" for the place. Choosing it is the repository's opt-in, confirmed with the sentence that every job whose line reads the variable may then run in a sandbox (FR-069). The default cannot be "any": an unedited line would send a job into a sandbox that never asked for one, which is what FR-001 forbids; and a job that has never met the sandbox's allow list would start failing with no change of its own.

**Editing one workflow at a time.** The new lines are written to work under both forms: with the list still in the variable, `.linux_arm64_sandbox` on a list is expected to yield nothing, and the line falls to the own scale set's name. NOT MEASURED (check NF-08): GitHub's documentation of expressions says a missing property yields an empty value; it was not tried on a list. So the order is: edit the lines, see them run under the list, then move the place to the map.

**A possible way to need no flag day at all.** `runs-on` also accepts a mapping with `group` and `labels`. If GitHub accepts a mapping that carries further keys, the map could hold `labels` for the ordinary type and unedited lines would keep working under it. NOT MEASURED (check NF-10), and the design does not rest on it: if NF-10 passes, the map gains that key and FR-044's warning goes.

*Alternatives rejected.* A second variable (the owner's word). A router job that asks the server (the server is not reachable from a hosted runner in every installation, and it is a workflow again). Labels on the scale set so that `[self-hosted, linux-sandbox, ARM64]` reaches it (NOT MEASURED, and a standing runner and a scale set would then both match). One scale set for both classes and nothing else (a sandbox for every ordinary job, or none for a job that needs one: FR-001).

### R7.4 The automatic rule

The owner's recorded decisions for automatic routing (#151): one repository routing variable; to the fallback after no host could serve for about 2 minutes and back after one could for about 5, both settable; every change recorded with its reason; a manual choice always wins; a value Running Man did not write is never overwritten without asking; requests stay within the budget shared with the job observer.

**"Can take a job", per place and request:** the place's scale set of the request is listening and not held, and at least one host could start a runner that serves the request at this moment (for "any": a container or a sandbox) (`startsRunnersNow`, R1, 8), or is draining for an update of its worker that began less than ten minutes ago. It reads memory and stored data only (FR-050; 011 FR-057).

*Not "a slot is free".* A full pool would flip to the paid fallback on every burst: the owner's first goal is to stop paying for overages. A job at a full pool waits. The owner, asked "Should jobs wait when every slot is busy?": "Yes". Falling back after a set wait is issue text 2.

*An update is not an absence.* One update was REPORTED to take about 3 min 50 s, and after another the sandbox kind was REPORTED back after 2 min 46 s. With the 120 s rule it would send jobs to the fallback for the rest of the update and five minutes after. Jobs queued during an update are held back by a number of 0 and assigned after it, by the rule as amended on 2027-01-01 (011 FR-021); that rule was REPORTED on 2027-01-02 as holding for a drain by the Drain button (011 evidence, `live-run-2027-01-02-s21.md`); under an update's own drain it has not been seen, and NA-02 is the check. Ten minutes bounds an update that hangs.

*After a restart of the server* the hosts are unchecked for some seconds (REPORTED: about 6 s). Time in which the answer is not known counts toward neither threshold.

**What it writes.** In the list form: the one request the list speaks for (one list). In the map form: each request's entry. One write per change, then one reading (006's rule). At most six automatic changes per place in an hour: with thresholds of 2 and 5 minutes a host that flaps could cause about eight; the seventh is not made and the place says why.

**What it cannot do.** Flip while the server is down. The owner, asked "Do you accept that jobs wait while the server is down?": "Yes". It is said in the guide; no workflow-side check is built, and none is filed. Move a job that is already queued. Reach a pull request from a fork.

### R7.5 Where the variable lives

The switch writes one repository's variable (R1, 13). Writing every served repository is feature 014's increment C: one organization variable limited to the runner group's repositories, a repository's own variable overriding it, designed and not built, confirmed by the owner on 2026-12-31 (#141). **This feature does not build a second way to reach many repositories.** Increment F defines the value and the rule and applies them where the switch acts today, which the lab can check at once; the owner chose this order on 2027-01-02 ("Should routing be built for the first repository now, and the whole organization after?": "Yes"). #141 then carries the same value to every repository with one write per organization. The routing state is keyed by a place key so that 014's places can take it over (data-model.md).

## R8 — The increments, and what one organization can show

The lab: one organization; host A (limit 2, container and sandbox); host B (limit 1, container).

| | Needs | A second organization? |
| --- | --- | --- |
| A | what is deployed | no |
| B | A's S-21 seen (REPORTED 2027-01-02 for the Drain button) | no |
| C | B; the sandbox kind passing its checks on host A | no |
| D | B and C | no |
| E | D (its one plan and its number), and C (a sandbox can be made for a scale set's job) | no |
| F | F1: B, and a fallback the operator is willing to use for two scratch jobs. F2: C; its entry "any": E | no |
| G | B's rows seen for the container type, C's for the sandbox type | **yes: it adds one**, and 011's rows for two organizations are made with it |

**Something the lab gains with increment D.** 011's rows S-03, S-05, S-06, S-12 and S-13 need "an assigned job that waits for a slot", and with one organization and one kind GitHub did not assign beyond the number (REPORTED 2027-01-01). Two scale sets of *different requests* that share host A's second slot are, to GitHub, two scale sets told of one slot. So one organization can produce the double assignment, the take-back and the waiting job across a restart (ND-02 to ND-06). What they do not show is two *installations'* tokens and two runner groups at once; 011's rows stay pending for that, until increment G's first new organization (R12).

## R9 — What in the code surprised, or contradicts a document

1. **The mode is per target** (R1, 1), while the guide and 011's spec speak of a scale set "of a kind" being "beside". With one creatable kind nobody could tell.
2. **A host's limit is divided, not shared** (R1, 5). `docs/scale-sets.md` says several organizations "share whatever slots of that kind the standing runners leave free"; true, and "of that kind" is the whole limitation.
3. **The switch acts on one repository** (R1, 13). 011's FR-055 and R17 read as if giving the variable the scale set's name served "a scale-set account"; it serves one repository until #141.
4. **The heartbeat would route every job to the fallback** for a repository in "scale set only" (R2). No document says so.
5. **`docs/scale-sets.md` still lists `-sbx` and `-vm` names**, and #280 says to rename them; the code's table has them (R1, 2).
6. **011's spec names three positions and the API accepts the third word** (`scale_set`) only to refuse it.
7. **"Update all" waits on an empty host** (#262) is documented as a rare case; with this feature it is every host.
8. **The ceiling of 32 is the installation's, not an organization's.** `createScaleSet` counts every scale set the server holds (`SCALE_SET_CEILING`). The first draft of this spec's edge cases said "an organization reaches 32"; corrected.
9. **"GitHub offers scale sets to organizations only" is not what 011's research found.** It found the reference client treating a personal account's repository like any other, the documentation speaking only of an App "owned by an organization", and the check (L-11) not run: row U11, "UNVERIFIED". This feature keeps personal accounts and repositories served on their own on standing runners because it is NOT MEASURED, and says so (FR-021, FR-074).
10. **The first draft's contract gave a job record `claimedAt` in increment C while its data model said increment C stores nothing new.** Resolved: the column comes with increment B's change, with the one that says which kind served a job (data-model.md).
11. **The scale sets stay off unless `SCALE_SETS=true`** (the owner, stands), **and standing runners are to be deprecated** (the owner, 2027-01-02). Both hold until the last stage: taking the standing mode away needs scale sets on by default, which is the owner's decision at that release (FR-073).
12. **GitHub's documentation says a scale set can carry several labels** (011 R3), and the design has never tried it. If it held, the sandbox scale set could answer to the standing runners' label set and no line would change; it is NOT MEASURED and was not built on.

## R10 — Deferred, to be filed as issues (never as inline markers)

This session may not write to GitHub. The texts are in the report that accompanies this feature; tasks.md lists their titles.

1. Limits counted in memory: start and report by a memory budget per host (R5; the owner's answer 5).
2. Routing: send a request's jobs to the fallback after a job has waited a set time at a full pool (R7.4; the owner's answer 2).
3. Sandbox kind: make the one automatic re-check sooner when a job is already assigned to a scale set (R6).
4. Routing: an entry for "any architecture of mine", for jobs that do not need one (the owner's fleet of mixed hosts).
5. Standing runners for organizations: take the mode away (stage 3 of the deprecation; R12; the owner's answer 7).
6. Scale sets: after a job's end the number was REPORTED to go to 0 for one second and back to 1 (the run of S-21, 2027-01-02); find the cause, and what it does to a job queued in that second.

**Not filed, because the owner does not want them:** a workflow-side check that the server is down (answer 8); a scale set that asks for a virtual machine in particular (answer 4); a job that named the container set running in a sandbox (FR-001).

Existing issues this feature closes or changes when built: #265 (increment B); #262 (increment B); #280 (increment C for the sandbox; the macOS guest stays, and is a gate of text 5); #271 in part (increment D); #279, #294 and #151 (increment F, with #141 for every repository); #309 (increment A, the one-organization part; increment G for two organizations); #259 (increment G, the rows for two organizations). Left open and named where they bear: #258, #267, #269, #270, #276, #281, #308, #310, #311, #330, #333.

## R11 — The scale set "any"

The owner's answer 4: a job chooses a container only, a sandbox-class runner only, or either; for "either" the server "prefers a container slot and uses a sandbox only when no container slot is free".

**What the server knows.** GitHub tells a scale set how many jobs it has been assigned, and the server starts runners for that count (011 R23.2). It does not know which job a runner will be given. So nothing about a job can steer the choice except the set it named, and the choice belongs to a launch, not to a job.

| Question | Rule chosen | Why | The alternative, and why not |
| --- | --- | --- | --- |
| When is the class chosen? | When the server issues the launch (FR-060) | It is the last moment before something is started, so it uses the pool as it is | At the assignment: the server does not see an assignment before its next poll, and the pool may have changed by the launch |
| What is "a free container slot"? | A container kind on a host in contact that could start one more now: not held, below its maximum, the host below its limit, launches under way counted (FR-061) | It is what the plan already means by room (R4) | "Not busy": would count a held kind or a drained host |
| An open slot both classes could use | A free container slot | The owner's preference for a container | — |
| The number | Each free slot once: for a host, the lesser of what its container and sandbox kinds may still start together and its open slots (FR-063) | GitHub must not be told of two slots where one runner fits | The sum of both kinds: tells GitHub of room that is not there, and a job is assigned with no slot by design |
| The chosen class fails to start | No rule of its own: the job is still owed a runner, and the next launch is chosen afresh by the same rule (FR-062) | One rule, and no memory per job, which the server could not key anyway. What a failure changed steers the next choice: a failed validation holds the sandbox kind there (013); a launch not claimed passes its host over for ten minutes where another has room (`AVOID_HOST_MS`) | "Retry on the other class": a second rule that can contradict the first, for example a sandbox made while a container slot is free |
| The sandbox class cannot be started anywhere | Containers only, and the number counts container slots only; the row says so (FR-064) | The set keeps working through a hold or an update of the sandbox host | Reporting no room: "any" jobs would wait for a sandbox they do not need |
| A host offers one of the two | That one | Follows from the rule | — |
| A sandbox job and an "any" job want one sandbox slot | The sandbox job, whichever waited longer (FR-065) | The job that can only run there has nowhere else to go; it is one condition in the plan | Who waited longest: simpler, and leaves a sandbox job behind any number of "any" jobs |
| What the job sees | The set's name as the runner's only label, and the runner's name, which is made from its host's (`generateRunnerName`); nothing that names the class (FR-066) | A scale set's runner "answers to the scale set's name and to nothing else" (`src/core/start.ts`); anything more would cross the worker interface | A label or a variable for the class: a change on the host, and whether a scale set's runner may carry a further label is NOT MEASURED |
| How the operator sees which class served | Each job of the set says "in a container" or "in a sandbox" and the host; the row counts the last ten (FR-066) | The server chose it, so it knows | — |

**What still does not protect a sandbox job.** FR-065 is about a free sandbox slot. Once an "any" job runs in the only sandbox slot it runs to its end. And for a slot both classes can use, an "any" job takes it as a container and is then an ordinary job to the sandbox job: who waited longest decides, with the worst case the owner accepted in answer 1. An operator who wants more keeps the maximums adding up to the limit on that host (no slot is shared), or does not create the set "any".

**When does "any" reach a sandbox at all?** Only where a sandbox slot is free that a container may not use: the container kind at its maximum, held, or not offered on that host. On a host whose container maximum equals its limit, every open slot is a container slot, and "any" is the container set under another name there. On the lab, host A with a container maximum of 1 and a sandbox maximum of 1 is the setting in which it does something, and the setting of NE-02.

**A job must pass in both.** What differs, from 013 and the guide: the runner's image; in a sandbox, outgoing connections only to the names on the job's allow list (REPORTED 2027-01-02: 27 names), where a container has its host's network; the memory and processors given by default (R5); the start (4 s REPORTED from job to runner for a container; about 21 s REPORTED to make a sandbox ready); and a container engine of its own in a sandbox only. So the guide says: it is the job author's choice; run the job once on the sandbox set, the stricter of the two, and once on the container set; name "any" only when both passed; a job that needs a container engine names the sandbox set (FR-068).

**What three sets cost.** From 011's research (R11 there, and the reference client): each scale set holds one open poll, about 1.2 requests a minute on GitHub's Actions service while idle; the credential exchange is shared by the sets of an organization; nothing is asked of the REST API for an idle set. REPORTED: an empty poll is held about 50.5 s (S-19). The product holds at most 32 sessions (`SCALE_SET_CEILING`; 011 set it from 16 targets and a few kinds). How many sessions GitHub allows one process is not stated anywhere 011 looked: UNVERIFIED there (L-15), NOT MEASURED here. With three sets for each architecture: ten organizations on one architecture, or five on two, and the first draft's two sets would have allowed sixteen and eight. A slot that changes ends and sends again the held poll of every set that counts it: up to three for each organization.

**Created for every organization, or on request?** Created with the others (FR-067). For: the owner wants "the same scale set name in every org", and a workflow that names a set an organization lacks waits forever with nobody to say why until the dashboard is opened. Against: one more session for each organization and architecture. At the home fleet's size (a few organizations) the ceiling is far, and an idle session costs a poll. Each set can be removed by itself, and at the ceiling the sets "any" are left out first. The sandbox set is offered only where a host offers the sandbox class, as before: its jobs could only wait.

**Where it is built.** After D. It needs one plan over every request, so that one slot is not started for twice in a pass, and D's number. It needs C, because a sandbox has to be makeable for a scale set's job. It needs nothing of F or G.

## R12 — New organizations start with scale sets; standing runners are deprecated for organizations

The owner, asked "Should new organizations keep starting with standing runners for now?": "No, scale sets.  Over time we should deprecate standing runners."

**What "starts with scale sets" needs.** Adding an organization already creates its runner group (010). With `SCALE_SETS=true` the same confirmed step creates its scale sets and records "scale set only" for each runner type that can be served so; no standing runner is registered at any moment (FR-070). "Nothing is created at GitHub unasked" holds: the sets are named in the confirmation of adding the organization.

**Which types.** Those with a scale set in the table that a host offers, and whose own scale-set-only checks were seen: the container type after NB-01 to NB-08, the sandbox type after NC-01, NC-02 and NC-08. The list is in the release, not in a setting, so that the default cannot run ahead of the evidence. The macOS guest has no scale set (#280): a new organization's macOS jobs keep standing runners, and the page says why.

**FR-019 still holds.** An upgrade moves nobody. So whether an organization starts with scale sets is a fact about when and how it was added, stored with it (data-model.md), and the organizations that exist keep "no position recorded means standing".

**The two-organization rows.** 011's S-01, S-03, S-05, S-06, S-07, S-12 and S-13 were never run: the lab has one organization. The first organization added under the new default is the second on scale sets, and it starts with no work on it. So those rows are run with it, on scratch jobs, before anything that matters is moved there (FR-071; NG-02 to NG-08), and the guide's steps for adding an organization say so.

**The stages.** No dates; each is gated on rows (plan.md has the table).

1. *Default for new organizations* (built in G). Gate: NA-01; NB-01 to NB-08; for the sandbox type NC-01, NC-02, NC-08.
2. *Organizations that exist are moved by the operator*, one action each, and the dashboard says that standing runners for organizations are deprecated (built in G, switched on by the release after its gate). Gate: NG-02 to NG-08; and NF-01 to NF-05, because an organization whose repositories route by the heartbeat cannot move until routing exists (R2).
3. *The standing mode for organizations is removed* (not built here; issue text 5). Gates: stage 2 in a release; a scale set for the macOS guest (#280); 011's S-06 and S-07 measured (what becomes of a job after its third assignment, and of jobs queued through a long stop, matters more when there is no standing runner to fall back on); the owner's decision that scale sets are on by default and no longer experimental; and a decision on what an upgrade does with an organization that was not moved.

**What cannot be deprecated.** A personal account's repositories and a repository served on its own. They have standing runners and nothing else. 011's research: the reference client treats a personal account's repository like any other; GitHub's documentation speaks only of an App "owned by an organization"; the check (L-11) was not run in any of the three runs (row U11: UNVERIFIED). So this is NOT MEASURED, and the documents say "scale sets are for organizations served from a runner group" as a statement about Running Man, not about GitHub.
