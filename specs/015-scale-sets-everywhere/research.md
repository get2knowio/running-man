# Research: Scale Sets for Every Kind of Runner, With No Standing Runners

Written 2027-01-02 against `main` at 0.15.2. **Nothing was executed against GitHub by this project.** What is known of GitHub comes from 011's research (its sources are listed there) and from runs the operator REPORTED; each is cited by its evidence file. What is said of Running Man was read in the code at that revision, with the file named.

Words: **type** = operating system, measured architecture, class. **Kind** = what a host offers, its offering key `<os>/<arch>/<method>`. **Place** = an organization's runner group. **The number** = the capacity a scale set sends with each poll.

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

## R2 — "Scale set only", per organization and type

**Decision.** The position is kept per organization **and type**: standing only, beside, scale set only.

*Why per type.* The mode of 011 is per target. A target keeps standing runners on every host offering (R1, 6), so a per-target "scale set only" would withdraw the standing sandbox runners on the day the container type moves, before a sandbox scale set exists. Per type lets increment B move the container type and increment C the sandbox type, each on its own evidence.

*Alternatives rejected.* (a) Per target, as stored today: forces both types at once. (b) A standing minimum of 0 and a maximum of 0 on the target: it is how the allocation would express it, and the allocation's maximum is per target too, and allows 1 to 8, not 0. (c) Removing standing runners for everybody with one server setting: an upgrade must change nothing (FR-019).

**What "scale set only" does to the allocation.** For the host offerings of that type the target is "not serving": the existing allocation then withdraws "everything that is not running a job", registration first, and adds nothing (`shared/allocation.ts`, the `not_serving` withdrawal). No new mechanism is needed to withdraw; what is new is that the answer differs by type.

**The order of a move that loses no job.**

1. Standing only → **beside**: create the scale set, start listening. Nothing else changes (011).
2. Move the workflows. Either edit `runs-on` to the scale set's name, one workflow at a time; or, where the lines read the switch's variable, write the scale set's name as the variable's own value (R7), which moves every such line at once and back again.
3. Watch: the confirmation page shows how many jobs of the last seven days asked for standing runners of the type, per repository, from the job observer's record of what each job asked for.
4. **Scale set only.** Idle standing runners of the type are withdrawn, registration first. GitHub may give a standing runner a job in the instant before its registration is removed; such a runner is then busy, is left alone, finishes, and is not replaced (today's rule for any withdrawal).
5. A job that still asks for the standing labels after that finds nobody. It is not lost: it waits at GitHub (24 hours, GitHub's documentation). The job observer sees it as asking for "something no host offers"; FR-013 turns that into a sentence that names the cause and the action.

**Back.** To beside: the target serves again for the allocation, which registers standing runners as slots allow; nothing is asked of the scale set. To standing only: 011's path (FR-047 there).

**The heartbeat trap.** In "scale set only" no runner stands idle, so the heartbeat's third condition (R1, 15) never holds and it is never dispatched. A repository whose workflows route by the heartbeat would then send every job to the paid fallback, silently, which is the opposite of the owner's first goal. Hence FR-015: the move is refused while the heartbeat is on for a repository of the organization. Such a repository moves after increment E, or turns the heartbeat off and writes the variable by hand.

**An empty host is a healthy host.** With nothing standing, every host is empty at rest. Two places in the product read "no runner yet" as "not ready": a host's card (#323 reports one such card) and the wait after an update (R1, 16; #262). Both become wrong for every host, not for a rare one; FR-017 brings #262 into increment B.

**What is not changed.** Reconciliation, stray detection, host recovery and the REST runner list see a scale set's runner as they do today (011 R23.5). The job observer keeps running (FR-018).

## R3 — Types, classes, names

**A type is `<os>/<arch>/<class>`.** The class follows from the method by a fixed table, which is the product's existing grouping of kinds (`kindOf` in `shared/offerings.ts`: container, engine, guest):

| Method | Class | Type key | Scale set name |
| --- | --- | --- | --- |
| `docker-container` | container | `linux/arm64/container`, `linux/x64/container` | `running-man-linux-arm64`, `running-man-linux-x64` |
| `sbx-sandbox` | sandbox | `linux/arm64/sandbox` | `running-man-linux-arm64-sandbox` |
| `proxmox-vm` (013 increment C; not built) | sandbox | `linux/arm64/sandbox`, `linux/x64/sandbox` | the same names: `…-arm64-sandbox`, `running-man-linux-x64-sandbox` |
| `tart-vm` | macOS guest | `macos/arm64/guest` | `running-man-macos-arm64`, kept, not created |
| anything else | — | none | none: refused |

*Why one set for every method of the sandbox class.* The owner, 2027-01-01: the label `linux-sandbox` "in the generic sense to apply to all of that class"; and #280, as amended that day: "before any workflow uses one, rename them to follow the class (for example `running-man-linux-arm64-sandbox`)". With direct assignment the only thing that tells the server what a job needs is which scale set it was assigned to (011 R23.2), so a set per method would make a workflow name the method. One set per class keeps the workflow line when a host uses another method.

*What it costs.* `scale_sets` is keyed by target and offering today, and the plan groups by offering. Both move to the type (data-model.md). No scale set of a second method exists, and none was ever created under `-sbx` or `-vm` (R1, 2), so nothing is renamed at GitHub.

*The architecture* in the type is the one in the host's offering key, which the host measured and the server judged (`judge`, `hostArch`). No name or label is read for it.

**A new host joins by measurement.** A host reports its offerings; each maps to a type; the plan for that type includes the host from its next capacity step. Nothing is created per host. Where the type is new, creating the scale sets is a write at GitHub in each organization's runner group, and nothing is written to GitHub unasked anywhere in the product; so it is offered, with one confirmation for all organizations (FR-008).

## R4 — A host's slots, shared by its kinds

**Today** (R1, 5): fixed division. **Decision:** a slot is held for a kind only as far as standing runners of that kind are kept there; the rest of the host's limit is open to every kind of the host, each up to its own maximum.

For one host with limit *L*; for each kind *k*: maximum *m<sub>k</sub>* (the operator's number, capped by the host's own maximum for the kind; 0 when the kind cannot be started there now), occupied *o<sub>k</sub>* (its runners that hold a slot), standing *s<sub>k</sub>* (what the allocation asks there for targets that keep standing runners of that type; 0 when none does):

- held for *k*: *h<sub>k</sub>* = max(*o<sub>k</sub>*, min(*m<sub>k</sub>*, *s<sub>k</sub>*)), the standing part handed out in the order the numbers were set, never past *L* in sum (today's rule, applied to the standing part only);
- open: *F* = max(0, *L* − Σ *h<sub>k</sub>*);
- usable by *k* now: *u<sub>k</sub>* = min(*m<sub>k</sub>* − *h<sub>k</sub>*, *F*), never below 0; plus, inside *h<sub>k</sub>*, what the standing runners of *k* leave free, as today.

A type's free slots on the host are the sum of *u<sub>k</sub>* over its kinds there, capped by *F*. The number of a scale set is its counted runners plus its type's free slots over all hosts (FR-024). When every kind keeps standing runners with no maximum, *s<sub>k</sub>* fills *m<sub>k</sub>* and *F* is 0: exactly today. When the maximums add up to *L*, *u<sub>k</sub>* never overlaps: no slot is shared, which is how an operator opts out (FR-031).

**What is reported when one open slot could serve two types.** Three ways, the same three 011 weighed across organizations (R23.3, R25.7, R28):

| | (a) Tell every scale set that could use it | (b) Fixed division | (c) Turns between types |
| --- | --- | --- | --- |
| A slot idles while a job of another type waits | never | always: the complaint | for a turn |
| A job assigned with no slot | in the race for the last open slot: the window is the time a lowered number takes to reach GitHub | never by this | never by design; 011 found three gaps in it (#256, #257) |
| What it asks of GitHub | a held poll is ended when the number changes | nothing more | more polls (011 R26.6) |

**Decision: (a)**, as the owner chose across organizations on 2026-12-31 ("I personally don't care whether the same slot is offered to two orgs"). It is put to the owner as question 1 because the words were about organizations.

*The worst case*, with its sources, is in spec.md. Two things soften it. First, the window is short: the server ends the held poll and sends the lower number the moment a slot is taken (`SCALE_SET_RENEW_POLL`), and the number was REPORTED to act at once (L-06). Second, a job that waits assigned is first for the next slot it can use, across types (FR-025; R1, 9 extended from "its kind" to "any kind whose slot it can use").

*What is different from organizations.* A sandbox job and an ordinary job cannot use every slot alike: host B runs no sandbox. So "the next slot that frees" may be one the waiting job cannot use. FR-027 (below) keeps flexible slots free where it can, and FR-025 orders by who has waited longest among those that *can* use the slot.

**Which host.** Today: the most free slots of the kind. With shared slots that sends an ordinary job to host A (two open slots) while host B's one slot, which only ordinary jobs can use, stays free; a sandbox job arriving next then finds host A full. **Decision:** the host whose free slot the fewest other types could use, then the most free slots (FR-027). On the lab: ordinary jobs fill host B first. This is a part of #271.

**The lowering of wanted numbers** (`loweredTargets`) stays for a kind that keeps standing runners and stops applying to the sum across kinds: the sum may exceed *L* by design, and *L* is held at each start and claim (FR-026).

## R5 — Memory

A host reports what each runner of a kind is given and what the machine has (R1, 17). A container runner may be given 12 GiB and a sandbox 4 GiB, so "two runners" is 24, 16 or 8 GiB depending on the mix.

| | (a) Count runners; show and warn | (b) Memory decides |
| --- | --- | --- |
| Rule | host limit and kind maximums; the card shows the most memory any allowed mix takes | a runner is started, and a slot reported, only while the memory given to live runners plus the new one fits a budget |
| What it needs | the sizes, already reported | a budget that means the same on every host. It does not today: container runners on a Mac live inside the engine's own machine, whose memory bounds them; sandboxes take the Mac's memory beside it; sizes may be absent ("no limit") |
| Risk | an operator raises a maximum past what fits; the card warns | a number sent to GitHub that depends on figures the product has so far only shown |

**Decision: (a).** The operator can already express every safe mix with counts: on a host where two container runners do not fit, the container maximum is 1 and the sandbox maximum 2 under a limit of 2. What changes with shared slots is that the worst case is no longer "every kind at its maximum" (`reservedSum`) but "the worst mix the limit allows"; FR-029 recomputes the warning for that. (b) is issue text 1.

## R6 — The sandbox scale set

**What does not change.** The order on the host: make the sandbox, validate it, and only then claim (R1, 11). A sandbox that fails is removed and handed nothing; nothing was registered. The kind's holds, its one automatic re-check, its template, its maximum. The worker and its protocol: the launch of a scale set's runner reaches the host as any launch does, and the claim is the server's (`src/core/claim.ts`), which already handles a scale set's runner. **Expected: no worker change** (FR-039); increment C's first task proves it with a stand-in host that reports the sandbox kind.

**What changes, because the job is assigned before its sandbox exists.**

| | Standing sandbox runner (today) | Sandbox scale set |
| --- | --- | --- |
| When the sandbox is made | ahead of any job | after GitHub assigned the job |
| What the job waits | nothing: the runner is idle | the launch: REPORTED 36.0 to 37.6 s to make a sandbox ready (2027-01-02, before the allow rules were given in few commands; since: NOT MEASURED), plus the runner connecting |
| What a failed validation costs | nothing at GitHub; "the job stays queued" | the job stays **assigned**, with 300 s (REPORTED) until GitHub takes it back |
| What a hold does | no runner is offered | the host leaves the number at once (R1, 8); with no other host the set reports no room and new jobs stay queued, unassigned |

**The time budget.** Against the 300 seconds REPORTED for the take-back: about 37 s to ready (REPORTED), a claim, and the runner's start (for a container REPORTED as about 5 s from launch to job started). Expected under a minute; NOT MEASURED through a scale set (check NC-02). The product's own bound is tighter than GitHub's: a launch not claimed in 120 s ends (R1, 12), the host is passed over for ten minutes where another has room, and the next launch is delayed 5 s, 10 s … 5 min (`src/core/scale-set-plan.ts`). FR-036 shows the times and warns at 150 s.

**A failed validation on an assigned job.** Another able host: the plan starts the runner there in its next pass (011 story 5, scenario 6). The only host: the kind is held, so the set reports no room; the job waits assigned; the dashboard says so after 60 s (011's notice); GitHub takes it back at about 300 s; with no room reported it is ASSUMED to stay queued (NOT MEASURED, 011 S-05, this feature's ND-04); the worker's one re-check comes five minutes or more after the hold began (013); if it passes, the number rises and the job is assigned again. Cost: one of three assignments, and at least five minutes. Making that re-check sooner when a job is known to be assigned would need the server to tell the worker, which is a change of the worker interface; issue text 3.

**A cancelled job.** The claim reads the count again; with no job for it the claim is refused, the sandbox removed (`SCALE_SET_CLAIM_AFTER_TAKE_BACK=refuse`, 011). About 37 s of work is thrown away; nothing is registered.

**The template.** REPORTED on 2027-01-01: 36.5 s without a template, 33.6 s with one. The difference is small on those two figures, so a host without a template is served and marked (FR-038), not excluded.

**Nothing kept warm.** The owner's decision of 2026-12-30: by demand only, "to be looked at again for a kind that boots a machine". A sandbox at under a minute of 300 s does not force it; #270 stays open for a kind whose start is long.

## R7 — Routing by the switch

### R7.1 How a job reaches a scale set

By the scale set's name, alone after `runs-on` (011 R3: "the name is the label"; REPORTED in four runs). GitHub's documentation says a scale set may carry several labels and be targeted by them; whether that holds for a scale set made by these calls, and whether `[self-hosted, <name>]` matches, is NOT MEASURED (011 L-10, #269). **Nothing here uses labels on a scale set.** So `runs-on: [self-hosted, linux-sandbox, ARM64]` keeps reaching standing sandbox runners only, and a job reaches the sandbox scale set only when its line yields that set's name.

### R7.2 What the switch writes today, and the one thing that must change for the list

Today (R1, 14): a list of labels, or nothing for "own". With no standing runners, "nothing" sends a job to the line's literal, which names labels nobody carries. So for a place whose ordinary type is in "scale set only", own runners are written explicitly as `["running-man-linux-arm64"]` (011 FR-055, R17; #279). The workflow line in use today,

```yaml
runs-on: ${{ fromJSON(vars.RUNNING_MAN_RUNS_ON || '["self-hosted","linux","ARM64","<host label>"]') }}
```

hands that list to `runs-on` unchanged. **No edit is needed for ordinary jobs** (SC-012). NOT MEASURED: that a list holding one scale set's name matches as the bare name does (check NE-01; every REPORTED run wrote the name alone).

What an operator should still change when next editing the file is the literal after `||`. It is used when the variable is absent: a pull request from a fork, a variable somebody removed. It should name the scale set. Until it does, such a job waits and is shown (FR-013).

### R7.3 Why a list cannot carry two classes, and what the variable becomes

A line hands the whole value to `runs-on`. A list is one label set: every label must be on the runner. There is no value of a list that sends one job to the ordinary scale set and another to the sandbox scale set. #294 says the same of standing runners.

The owner: "don't introduce a second variable. Either fix runs-on or finish the automatic routing." So the one variable's shape grows:

```json
{ "linux_arm64": ["running-man-linux-arm64"], "linux_arm64_sandbox": ["<fallback label>"] }
```

and a job picks its entry:

```yaml
runs-on: ${{ fromJSON(vars.RUNNING_MAN_RUNS_ON || '{}').linux_arm64_sandbox || 'running-man-linux-arm64-sandbox' }}
```

The keys are the type with underscores, so that an expression can name them with a dot. The literal after the last `||` is the own scale set's name: own runners stay the safe state, as 006 decided.

**Existing repositories.** The map is written only for a place the operator moved to it (FR-041). Every other place keeps the list, and its lines keep working unchanged. **The one-time change**, for a repository that wants its container-engine jobs routed: each job's `runs-on` line is replaced by the line the dashboard shows for its type. **Why it is unavoidable:** a line that hands the whole value to `runs-on` can be told one thing, and two classes need two.

**Editing one workflow at a time.** The new lines are written to work under both forms: with the list still in the variable, `.linux_arm64_sandbox` on a list is expected to yield nothing, and the line falls to the own scale set's name. NOT MEASURED (check NE-08): GitHub's documentation of expressions says a missing property yields an empty value; it was not tried on a list. So the order is: edit the lines, see them run under the list, then move the place to the map.

**A possible way to need no flag day at all.** `runs-on` also accepts a mapping with `group` and `labels`. If GitHub accepts a mapping that carries further keys, the map could hold `labels` for the ordinary type and unedited lines would keep working under it. NOT MEASURED (check NE-10), and the design does not rest on it: if NE-10 passes, the map gains that key and FR-044's warning goes.

*Alternatives rejected.* A second variable (the owner's word). A router job that asks the server (the server is not reachable from a hosted runner in every installation, and it is a workflow again). Labels on the scale set so that `[self-hosted, linux-sandbox, ARM64]` reaches it (NOT MEASURED, and a standing runner and a scale set would then both match). One scale set for both classes (a sandbox for every ordinary job: FR-001).

### R7.4 The automatic rule

The owner's recorded decisions for automatic routing (#151): one repository routing variable; to the fallback after no host could serve for about 2 minutes and back after one could for about 5, both settable; every change recorded with its reason; a manual choice always wins; a value Running Man did not write is never overwritten without asking; requests stay within the budget shared with the job observer.

**"Can take a job", per place and type:** the place's scale set of the type is listening and not held, and at least one host could start a runner of the type at this moment (`startsRunnersNow`, R1, 8), or is draining for an update of its worker that began less than ten minutes ago. It reads memory and stored data only (FR-050; 011 FR-057).

*Not "a slot is free".* A full pool would flip to the paid fallback on every burst: the owner's first goal is to stop paying for overages. A job at a full pool waits (question 2; issue text 2 for an overflow after a set wait).

*An update is not an absence.* One update was REPORTED to take about 3 min 50 s. With the 120 s rule it would send jobs to the fallback for the rest of the update and five minutes after. Jobs queued during an update are held back by a number of 0 and assigned after it, by the rule as amended on 2027-01-01 (011 FR-021); that rule has not been seen against GitHub, and S-21 is the check. Ten minutes bounds an update that hangs.

*After a restart of the server* the hosts are unchecked for some seconds (REPORTED: about 6 s). Time in which the answer is not known counts toward neither threshold.

**What it writes.** In the list form: the place's ordinary type only (one list). In the map form: each type's entry. One write per change, then one reading (006's rule). At most six automatic changes per place in an hour: with thresholds of 2 and 5 minutes a host that flaps could cause about eight; the seventh is not made and the place says why.

**What it cannot do.** Flip while the server is down (question 8; issue text 5). Move a job that is already queued. Reach a pull request from a fork.

### R7.5 Where the variable lives

The switch writes one repository's variable (R1, 13). Writing every served repository is feature 014's increment C: one organization variable limited to the runner group's repositories, a repository's own variable overriding it, designed and not built, confirmed by the owner on 2026-12-31 (#141). **This feature does not build a second way to reach many repositories.** Increment E defines the value and the rule and applies them where the switch acts today, which the lab can check at once; #141 then carries the same value to every repository with one write per organization. The routing state is keyed by a place key so that 014's places can take it over (data-model.md).

## R8 — The increments, and what one organization can show

The lab: one organization; host A (limit 2, container and sandbox); host B (limit 1, container).

| | Needs | A second organization? |
| --- | --- | --- |
| A | what is deployed | no |
| B | A's S-21 seen | no |
| C | B; the sandbox kind passing its checks on host A | no |
| D | B and C | no |
| E | B; a fallback the operator is willing to use for two scratch jobs | no |

**Something the lab gains with increment D.** 011's rows S-03, S-05, S-06, S-12 and S-13 need "an assigned job that waits for a slot", and with one organization and one kind GitHub did not assign beyond the number (REPORTED 2027-01-01). Two scale sets of *different types* that share host A's second slot are, to GitHub, two scale sets told of one slot. So one organization can produce the double assignment, the take-back and the waiting job across a restart (ND-02 to ND-06). What they do not show is two *installations'* tokens and two runner groups at once; 011's rows stay pending for that.

## R9 — What in the code surprised, or contradicts a document

1. **The mode is per target** (R1, 1), while the guide and 011's spec speak of a scale set "of a kind" being "beside". With one creatable kind nobody could tell.
2. **A host's limit is divided, not shared** (R1, 5). `docs/scale-sets.md` says several organizations "share whatever slots of that kind the standing runners leave free"; true, and "of that kind" is the whole limitation.
3. **The switch acts on one repository** (R1, 13). 011's FR-055 and R17 read as if giving the variable the scale set's name served "a scale-set account"; it serves one repository until #141.
4. **The heartbeat would route every job to the fallback** for a repository in "scale set only" (R2). No document says so.
5. **`docs/scale-sets.md` still lists `-sbx` and `-vm` names**, and #280 says to rename them; the code's table has them (R1, 2).
6. **011's spec names three positions and the API accepts the third word** (`scale_set`) only to refuse it.
7. **"Update all" waits on an empty host** (#262) is documented as a rare case; with this feature it is every host.
8. **GitHub's documentation says a scale set can carry several labels** (011 R3), and the design has never tried it. If it held, the sandbox scale set could answer to the standing runners' label set and no line would change; it is NOT MEASURED and was not built on.

## R10 — Deferred, to be filed as issues (never as inline markers)

This session may not write to GitHub. The texts are in the report that accompanies this feature; tasks.md lists their titles.

1. Limits counted in memory: start and report by a memory budget per host (R5).
2. Routing: send a type's jobs to the fallback after a job has waited a set time at a full pool (R7.4).
3. Sandbox kind: make the one automatic re-check sooner when a job is already assigned to the scale set (R6).
4. Routing: an entry for "any architecture of mine", for jobs that do not need one (the owner's fleet of mixed hosts).
5. Routing: a signal a workflow can read that the server itself is down (R7.4).

Existing issues this feature closes or changes when built: #265 (increment B); #262 (increment B); #280 (increment C for the sandbox; the macOS guest stays); #279, #294 and #151 (increment E, with #141 for every repository); #271 in part (increment D); #309 (increment A, the one-organization part). Left open and named where they bear: #259, #258, #267, #269, #270, #276, #281, #308, #310, #311.
