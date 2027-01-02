# Scale sets (experimental)

From 0.13.0, Running Man can serve
organizations through **runner scale sets** beside the standing runners it keeps
today, and several organizations' scale sets of one kind share the hosts' free
slots. It is off unless you switch it on.

> **Experimental. Not validated live.** Every test of this passes against a
> stand-in for GitHub's Actions service that we wrote ourselves. What is known
> of the real service comes from reading GitHub's own listener and from four
> runs **reported by the operator, not verified by us** (three of a test
> script, and on 2027-01-01 the first of Running Man itself, with one
> organization); see
> [the evidence](../specs/011-scale-sets/evidence/README.md). **Do not put work
> that matters on a scale set yet.** Each sentence below that rests on something
> not measured says so, with "Not measured:", and each that rests on the
> operator's account says "Reported:".

## What it is

Today a host keeps runners registered and waiting for each account it serves. A
slot held for one account cannot run another account's job until the runner is
withdrawn and another registered.

A scale set turns that round. Running Man holds one connection (a *session*) to
GitHub for the scale set and keeps **no runner** for it. When a job names the
scale set, GitHub assigns it and tells Running Man; only then is one runner
registered, for that one job, on a free slot. When the job ends the slot is
free for anyone.

What is built is deliberately small:

- **one** scale set of a kind for each **organization** that is served from a
  runner group; several organizations may each have one of the same kind, and
  then they share the free slots ([Several organizations on the same
  slots](#several-organizations-on-the-same-slots));
- **beside** the organization's standing runners, which stay exactly as they
  are;
- nothing new on a host: the worker and its protocol are unchanged, and no
  worker upgrade is needed;
- the calls are made by the server. Long-lived GitHub credentials stay on the
  server; a runner's one-job configuration goes to its host in the answer to
  that host's own claim, as it does today, and is not stored or logged.

## The workflow line

A workflow uses the scale set by naming it, alone:

```yaml
runs-on: running-man-linux-arm64
```

The name follows from the kind of runner and from nothing else: not from the
account, a host, the runner group, or anything random. **It is the same word in
every organization**, so one workflow file works wherever it is copied.

| Kind of runner | Name |
| --- | --- |
| Linux arm64 in a container | `running-man-linux-arm64` |
| Linux x64 in a container | `running-man-linux-x64` |
| macOS arm64 in a Tart machine, when it is offered | `running-man-macos-arm64` |
| Linux in a sandbox, when it is offered | `running-man-linux-arm64-sbx`, `running-man-linux-x64-sbx` |
| Linux in a Proxmox machine, when it is offered | `running-man-linux-arm64-vm`, `running-man-linux-x64-vm` |

The ending comes from this table and from nowhere else. For a way of running
that is not in it, no name is made up: creating a scale set is refused, because
a name cannot be changed once workflows use it.

**Only the two container kinds can be created in this release** (the others: #280). A
[macOS guest](./macos-jobs.md) and a [sandboxed runner](./engine-runners.md)
are kinds Running Man starts today, with standing runners, and each is held and
counted by measurements of its own: at most two macOS guests on a Mac, room
made for a test guest, a hold the host itself names. No scale set has been run
with either, so creating one is refused by name (`kind_not_yet`), the form does
not offer those kinds, and the names in the table are kept for them. Their
standing runners are served exactly as without scale sets, on the same hosts.

If two installations of Running Man would serve the same organization, set
`SCALE_SET_NAME_PREFIX` on one of them; the prefix goes in front
(`lab-running-man-linux-arm64`). It is one setting for the whole installation
and has no value by default.

Do not combine the name with other labels. *Not measured:* whether GitHub
matches a scale set on more than its name; `runs-on: [self-hosted, running-man-linux-arm64]`
is not expected to reach it.

A scale set of that name that Running Man did not create is never adopted,
changed or deleted. If one exists in the organization's runner group, yours is
shown as **held** with the reason; remove the other at GitHub and use *Create
again*, or remove yours.

## What you do at GitHub

Nothing beyond what serving the organization from a runner group already
needed ([several repositories](./several-repositories.md#the-permission-an-organization-target-needs)):

- **The App's organization permission "Self-hosted runners: Read and write"**,
  granted and approved on the installation. A scale set is created, listened
  to and removed with a registration token of the organization, which that
  permission gives; no further permission is requested, and no personal token
  is used. An App that already serves the organization from its runner group
  has it.
- **The organization's runner group**, which Running Man created and whose
  repositories you chose by ticking them. The scale set is created **in that
  group**, so the group's list of repositories is what restricts which jobs
  can reach it. You do not create a group, a scale set or a runner at GitHub by
  hand, and should not change the one Running Man made: a scale set whose
  name, labels or group were changed there is held.
- **The workflow line**, in each workflow you move (below).

*Not measured:* whether an organization's plan must offer runner groups for a
scale set beyond what it already needs for the group itself.

## Turning it on for one organization

1. **Switch it on.** Set `SCALE_SETS=true` in the server's environment and
   restart the server. Nothing changes yet: no scale set exists, and every
   account is served as before. The dashboard gains a *Scale sets* section.
2. **Leave room.** A scale-set runner needs a free slot of its kind, and
   standing runners are given slots first; none is ever withdrawn or moved to
   make room. On the dashboard, set the **Maximum** of the accounts that share
   the host so that their standing runners do not fill it. On a host that may
   hold four runners, with two accounts at a maximum of one each, two slots are
   left.
3. **Create the scale set.** In *Scale sets*, choose the organization and the
   kind of runner and press *Create a scale set*. This creates it at GitHub in
   the organization's runner group, which already restricts it to the
   repositories you serve. It does not listen yet.
4. **Start listening.** Open its row and press *Start listening, beside
   standing runners*. The page says what that does before it does it.
5. **Move one workflow.** Change one job's `runs-on` to the line above, in a
   workflow whose failure costs nothing, and run it.

What you should see: the row's *GitHub counts* go to "1 assigned", a runner
appears in *Runners* with the repository and workflow under *For*, the job
runs, and the runner is gone when it ends.

## Several organizations on the same slots

Each organization gets its own scale set of the kind, under the same name, in
its own runner group. They share whatever slots of that kind the standing
runners leave free.

**The rule, decided by the owner on 2026-12-31** (it replaces the rule of the
day before, which is kept as an option, below):

> **Free slots are offered to every organization at once. A job that GitHub
> has assigned is never left waiting while a slot of its kind is free.**

In full:

- **Every scale set of the kind is told of every free slot**, capped by its own
  organization's maximum where one is set. Nothing turns and nothing is handed
  over: a job that names the scale set is given by GitHub at once and its
  runner started, whichever organization it belongs to.
- **So a free slot can be given away twice.** When the slots are full or nearly
  so, two organizations can each be assigned a job for the same slot: both were
  told it was free, and each queued a job before the lower number reached
  GitHub. **One runs. The other waits, assigned, with no runner.** This is
  accepted, and is the price of not taking turns.
- **The job that waits is started first when a slot of its kind frees**: before
  any standing runner that is due, and before anything is offered to anybody
  again. Where several wait, the one that has waited longest is first, across
  organizations, one for each organization in a round. The slot is looked at
  again at the moment the runner is started and at the moment a number is sent.
- **If no slot frees in time, GitHub takes the job back.** *Reported* from the
  run of 2026-12-30 with one organization, and **not verified** with two: an
  assigned job with no runner is taken back after 300 seconds and queued
  again; this happens for three assignments in all, and after the third the
  job stays assigned. Whether a taken-back job is given again at once or held
  until room is reported is **not measured** (S-05). Running Man starts no
  runner for a job that has been taken back, and counts it as the same job
  when it is given again.
- **Nothing stands ready.** No runner is kept for a scale set (the owner's
  decision of 2026-12-30: by demand only); a job waits the time a runner takes
  to start, about ten seconds for a container (*reported*). Standing runners
  of accounts served the old way keep their minimum.
- **The number is still lowered when slots fill**, with the next poll, and a
  held poll is ended early to send it. But nothing waits for that number to
  arrive: a standing runner is not held back for it, and a poll that fails or
  is limited by GitHub keeps no slot idle.

**What you see.** A scale set's row and the home page say it in so many words:

| The row says | It means |
| --- | --- |
| on offer | GitHub has been told of a free slot for it: its next job is given and started at once |
| job assigned, waiting for a slot · *1 job assigned and waiting for a slot · oldest 40 s* | GitHub gave it a job that has no runner; it is first for the next slot that frees |
| *needs a look*: 1 job given to it 2 min ago with no runner started | a job has been given for longer than `SCALE_SET_ASSIGNED_NOTICE_SECONDS` (60) and no host has started a runner for it; also at the top of the home page. Not said of a job whose runner is starting or busy |
| *needs a look*: Waited for a slot; GitHub took it back once | no slot freed in time, and GitHub took the job back; the count is how often. Of a job that waits now it is shown until the job runs. Of a job that has not come again it is shown until the next job of the scale set starts, for a day at most, or until you press **Seen** on the row. (A run cancelled while its job waited with no runner looks the same; one cancelled while its runner was already starting is not shown) |
| no free slot · 2 other organizations | every slot of the kind is taken; its jobs wait queued at GitHub, unassigned |
| organization at its maximum | its organization has as many runners as its maximum allows |

A job that names the scale set and has waited more than two minutes is said at
the top of the home page. While it waits only behind the scale set's own
running job, it is said there in plain words, "behind a job of its own scale
set", and is not counted among what needs a look: the wait ends when that job
does. That is so while all of this holds: the scale set is listening; no job
has been given to it without a runner, none waits for a slot and none was
taken back; the row says "no free slot" or "organization at its maximum"; and
every runner of a scale set on a slot of the kind is this scale set's own and
busy (at its organization's maximum, only its own are looked at). A standing
runner does not count either way: its slot is not the scale set's to have.
When one of these is not so, the job is counted and the strip is amber, as for
any other job that waits.

Each row whose slots are shared has a line *How slots are shared* that says
which rule is in force and what it means, and the row's *More* describes that
rule and no other.

**What the row counts as running.** *Jobs here* counts a job as running from
the moment its runner is busy on its host, and says so while GitHub's own
message that the job started has not come ("as its runner reports").
*Reported* from the run of 2027-01-01: that message came about 40 seconds
after the job had started. *GitHub counts*, in the row's line, is GitHub's own
number and changes only with its messages.

When no host can start a runner of the kind at all, the scale set's state is
**no host** instead, with the reason where there is one that ends by itself or
by one action: **no host: draining for an update**, or **no host: its kind is
held** ([Hosts that are updated, held or testing](#hosts-that-are-updated-held-or-testing)).

On the home page, an organization's block shows its scale set as one more way
in, beneath its runner group: the name, the same words, and its runners.

**What it does not give you: fairness at a busy pool.** When a job ends,
GitHub gives its scale set the next job it has queued **in the same instant**:
the number reported for a scale set counts the runners it has (on every host
that can start another: see
[Hosts that are updated, held or testing](#hosts-that-are-updated-held-or-testing)), so
GitHub sees room the moment the job is over. That job is then assigned, and is
started first. So an organization that always has another job queued tends to
keep its slot. An organization whose job is already assigned and waiting is
served in the order of waiting; one whose jobs are still queued at GitHub,
unassigned, is served when a slot is free and reported. Nothing is ever
stopped to make room.

**Standing runners.** A standing runner of an account served the old way is
given its slot before any scale set is *offered* one, and an idle standing
runner is never withdrawn or moved to make room for a scale set's job. The one
thing that comes before a standing runner is a job that GitHub has already
assigned and that has no runner: it has the slot. When standing runners fill
the hosts, every scale set of the kind reports no room, its jobs wait queued
at GitHub, and its line says **no free slot**. The remedy is to lower the
*Maximum* of the accounts that hold the slots.

**A maximum for an organization.** Open the scale set's row: *Maximum for
(organization)* takes a number from 1 to 64, or nothing for none (the
default). It is the most live runners the organization may have over all
hosts and kinds, **standing runners counted**. At or above it, nothing is
offered to the organization's scale sets and no runner is started for them; a
running job is never stopped. It does not stop the organization's standing
runners, which have the *Maximum* of their own row. So an organization with
one standing runner and a maximum of 1 gets nothing through its scale set.
(`PATCH /api/accounts/{installationId}` with `{"maxRunners": 3}` or `null`.)

**What it asks of GitHub.** With the default rule nothing is handed over, so a
held poll is ended early only when the number of free slots changes. With room
for everybody that is about 72 polls an hour for each scale set against the
stand-in, as for one alone. *Not counted:* an hour of the default rule with
fewer slots than organizations. *Not measured:* what the Actions service
allows. A service that answers an empty poll at once, instead of holding it
for about 50 seconds, is not asked in a tight loop: the next poll waits a
second, then two, four, up to thirty, and the wait starts over with the first
real message.

### The stricter option: `SCALE_SET_OFFER=one_at_a_time`

This was the default for one day (the owner's decision of 2026-12-30: "a free
slot is never promised to two organizations at once"). It is kept, **off by
default: stricter, slower, and with the known gaps below.** Choosing it is said
in the server's log at start and on every scale set's row.

What it does: while there are at least as many free slots as organizations,
each has one on offer. When there are fewer, the free slots go round in turns
of about ten seconds (`SCALE_SET_OFFER_TURN_SECONDS`); the organization whose
turn it is has the slot on offer, and a job of another organization stays
queued at GitHub until its turn. A handover takes two steps: the lower number
is sent first, and the next organization's number is raised only after the
poll that carried it was answered. A standing runner that is due a slot which
is on offer waits one pass for the lower number. A job waits at most
⌈(*N* − *F*) / *F*⌉ turns of fifteen seconds for a slot that is free (*N*
organizations, *F* free slots). It asks more of GitHub: two organizations and
one free slot nobody uses, 362 polls in the hour instead of 145; four and one,
648; four and three, 1,442.

`SCALE_SET_YIELD=in_turn` belongs to this option and to no other: a job GitHub
gave on the slot its scale set's last job ended on gives way, once, to each
organization not served since. With any other rule it is ignored, and the
server's log says so at start.

**Known gaps, not closed.** With this option the promise can still be broken,
without anything saying so at that moment:

1. **A lower number that does not arrive is given up on after a time** (#256). The
   promise to the first organization is taken to be over when the poll that
   lowers its number has failed for 60 seconds (2 seconds after a poll that
   was answered), and when its session has not been heard from for two
   minutes. GitHub may still hold the higher number then, and the slot is
   offered to the next organization.
2. **Across a restart** (#257). A server that was killed left its number standing at
   GitHub. The new server takes that number to stand only until it has closed
   the old session or has been up for a minute; a job GitHub assigned while
   the server was down is known only from the new session's first totals, and
   a slot can be offered to another organization before they are read.

3. **A job assigned in the very answer to the lowering poll** (#256). The option
   takes a lower number to count from the moment its poll is answered. If
   GitHub counts it only *with* that answer, it can assign one more job under
   the old number in the same answer. *Not measured.* The stand-in plays both;
   against the stricter of the two the option's promise does not hold and
   `SCALE_SET_YIELD=in_turn` does not make the organizations alternate (every
   job still runs, and none spends more than one assignment).

What happens then is what the default accepts all the time: two organizations
assigned for one slot, one waits, and is started first. Choose
`one_at_a_time` only if an assignment with no runner costs you more than the
wait for a turn, and read the three gaps as part of the choice. `turns` and
`all_then_turns` are two further rules that were weighed; they are tested and
are not recommended.

### Before two organizations share slots for real

Everything above is tested against a stand-in we wrote. **None of it has been
run against GitHub with two organizations. Every check below is LIVE VALIDATION PENDING.** (#259)
*Reported:* on 2027-01-01 the operator made those of the checks that one
organization can show (S-02, S-04, S-10, S-15, S-18 and S-19 came out as
expected; S-09 and S-12 in part; S-05, S-06 and S-13 did not arise); what was
reported is in [the evidence](../specs/011-scale-sets/evidence/live-run-2027-01-01.md),
and it changes no check's status. Before a
second organization's scale set carries work that matters, make these checks,
in this order, on two organizations you own, each with a scratch repository
and a workflow of one job that sleeps (the length is given with each step) and
says `runs-on: running-man-linux-arm64`. Use one host and set it so that
**exactly one slot is free** once the standing runners stand (its capacity,
and each account's *Maximum*). Leave `SCALE_SET_OFFER` unset (the default)
unless a step says otherwise. Write down what you see, with times, in
`specs/011-scale-sets/evidence/` as the runbook there says, and scan it before
committing. Each step names the row it fills in
[the evidence](../specs/011-scale-sets/evidence/README.md).

1. **S-01, one slot, two organizations, nothing queued.** Create a scale set
   for each organization and set both *beside*. Watch the two lines for two
   minutes. Expected: **both** say *on offer*, and stay so. Note the request
   ids of any refused poll in the server's log; expected: none.
   *(With `one_at_a_time`: one says* on offer*, the other* waiting its turn*,
   and they change places about every 15 to 20 seconds.)*
2. **S-02, a job for one of them.** Start B's workflow (sleep 30). Expected:
   the job is assigned and a runner appears within about fifteen seconds; A's
   line changes to *no free slot · 1 other organization* while it runs, and
   back to *on offer* after. Neither row shows "taken back".
3. **S-03, a job for each at the same moment: two organizations assigned for
   one slot.** Start both workflows within a second of each other (sleep 120).
   Write down which of these you see:
   (a) one runs and the other's row says *job assigned, waiting for a slot ·
   1 job assigned and waiting for a slot*. This is the case the default
   accepts. Expected then: when the first ends (two minutes), the other is
   started **within one pass, about ten seconds**, before the standing runners
   change in any way; neither row shows "taken back"; write down how long it
   waited;
   (b) one runs and the other shows queued at GitHub with **nothing assigned**
   on its row: the lower number reached GitHub before the second job did.
   Repeat a few times; write down how often each happens.
4. **S-04, a queue behind a busy slot.** Start A's workflow three times and
   B's once, all within a few seconds (sleep 60). Write down the order in
   which the four run. Expected, as built: no fairness is promised (see "What
   it does not give you"); if B's job was assigned in the first instant it
   runs second, otherwise it may run last. It is not a fault either way.
5. **S-05, nothing frees: the take-back and the re-queue.** Start both
   workflows within a second of each other with **sleep 420** (seven minutes),
   and repeat until you see case (a) of S-03. Leave it. Expected at about 300
   seconds: the waiting row says *Waited for a slot; GitHub took it back
   once*, and the top of the home page says the same. Write down: the time of
   the take-back; whether the row then shows a job assigned again at once
   (GitHub gives a taken-back job again whatever number was reported) or
   nothing assigned (GitHub holds it like a new job); that **no runner was
   started for it**; and that when the first job ends the waiting one runs.
6. **S-06, the count of assignments.** Only if S-05 showed the job given again
   at once: repeat S-05 with **sleep 960** (sixteen minutes). Expected:
   "took it back" once at about 5 minutes and twice at about 10; after that
   the row says the job is on its third assignment and that GitHub will not
   offer it again. When the first job ends, write down whether the runner
   that starts gets the job. If it does not, cancel the run at GitHub.
7. **S-07, a stop of more than ten minutes with jobs of both.** Stop the
   server. Start each organization's workflow twice (sleep 30). Wait eleven
   minutes. Start the server. Expected: the four jobs run one at a time. If
   none is assigned within two minutes, start one more workflow of each and
   write down whether that brings the others.
8. **S-08, only with `SCALE_SET_OFFER=one_at_a_time`, and only if you mean to
   use it.** Set it and restart; the log says at start what the option is and
   names its gaps. Repeat S-01 (turns) and S-03 (expected: case (b) only).
   With `SCALE_SET_YIELD=in_turn` as well, repeat S-04 with sleep 60 and write
   down the order.
9. **S-09, an update's drain with nothing running.** The host's worker must be
   behind the server (a host that says **Update** on its card). With both
   lines *on offer*: press **Update**, choosing to drain first. Expected:
   within one pass both lines say *no host: draining for an update*; the
   standing runners leave; the host updates; when its card says it is back
   both lines say *on offer* again. Start B's workflow (sleep 30) while the
   host is drained: at GitHub it shows queued the whole time, B's row shows
   **nothing assigned**, and it runs after the update.
10. **S-10, an update's drain under a running job, and under a job just
    given.** Start A's workflow (sleep 300); when it runs, press **Update**
    with a drain. Expected: the job runs to its end; the host's card says it
    waits for one job; the host is switched only after. Then repeat S-09 and
    start A's workflow in the same moment as the drain: if the job was
    assigned before the drain took effect, A's line says *no host: draining
    for an update* with one job waiting for a slot; write down how long the
    update took, and that **the job was started before the standing runners
    that left with the drain were all back**. If the update took longer than
    five minutes, write down what A's row said at five minutes.
11. **S-11, a kind that is held.** Only when a host's card shows the kind
    **held** by itself; do not break a host to make one. Before clearing it,
    write down what both lines say. Expected while held: *no host: its kind is
    held*, and a job started for A stays queued at GitHub. Cleared: both lines
    say *on offer* again and the job runs.
12. **S-12, a job that waits across a restart of the server.** Reach case (a)
    of S-03 with sleep 240. While one job runs and the other waits, restart
    the server. Expected: within a pass of the new server's first poll the
    waiting row says again *1 job assigned and waiting for a slot*, and when
    the first job ends the waiting one is started first. Write down what the
    row said between the restart and that first poll.
13. **S-13, a standing runner that is due at the same moment.** Reach case (a)
    of S-03 with sleep 120, then raise the *Maximum* and the minimum of an
    account served the old way by one, so that a standing runner is due.
    Expected: when the first job ends, the waiting job gets the slot and the
    standing runner is started only when the next slot frees.
14. **S-14, Remove with an idle runner.** Start A's workflow and cancel the
    run at GitHub the moment a runner appears, so that the runner is online
    with no job. Press *Remove* on A's scale set. Expected: within about two
    minutes the runner is gone from the host and from GitHub's runner list,
    the scale set is gone from the organization's settings at GitHub, and the
    row is gone.
15. **S-15, back to standing runners with an idle runner.** As S-14, but press
    *Go back to standing runners only*. Expected: the runner is withdrawn
    within about two minutes; the scale set stays at GitHub, and the row says
    *not listening*.
16. **S-16, switched off with a scale set still there.** With a scale set
    created and nothing running: set `SCALE_SETS` back and restart. Expected:
    the log at start names the scale set that is left at GitHub; the top of
    the home page says it is still there and how to remove it; no runner of
    it is left on the host; at GitHub the scale set exists and has no session
    (a job that names it stays queued). Set `SCALE_SETS=true`, restart, and
    press *Remove*.
17. **S-17, an organization that stops being served.** On a scratch
    organization with a scale set: stop serving its repositories. Expected:
    the scale set's row says *being removed*; at GitHub the scale set
    disappears first, and the runner group "Running Man" only after it. If the
    row still says *being removed* after ten minutes, write down what it says.
18. **S-18, the addresses GitHub answers with.** Run with `LOG_LEVEL=debug` for
    one job and write down, from the proxy or firewall in front of the server
    if you have one, **the host names** the server connected to for the scale
    set (not the paths). Expected: `api.github.com` and names under
    `actions.githubusercontent.com`, and nothing else. If a scale set's row
    says *GitHub's answer named an address ... that is not https on a host of
    GitHub's*, write down the host it names: the reviewed list in
    `shared/scale-set-wire.ts` rests on GitHub's documentation, not on a
    measurement, and that host is what it is missing.
19. **S-19, the poll that is held.** With nothing queued, count the lines
    `scale_set_call` for a poll in one minute of the debug log. Expected: one
    or two, each answered after about 50 seconds. More than a handful means
    GitHub does not hold an empty poll as reported; the row then still works,
    with polls at most every thirty seconds.
20. **S-20, "Update all" and a host that scale sets leave empty.** With a host
    on which no standing runner is due (only a scale set uses it) and nothing
    running: press **Update all**. Expected, as built: after its update that
    host is waited for until a runner appears on it or you press **Go on**,
    because an empty host looks the same as one that has not come back to
    work. Write down what its card says, and press **Go on**.
21. **S-21, a number below the runners that live.** One organization is
    enough. With one host of the kind: start a job (sleep 300), and while it
    runs press **Drain** on the host (or update its worker), then start a
    second job. Expected: the row says *no host*, *Capacity reported* 0 with 1
    busy; **the running job goes on and succeeds**; the second job stays
    queued at GitHub, with nothing assigned on the row, also in the moment the
    first ends; after **Resume** (or the update) it is assigned and started
    within about fifteen seconds. *Reported* (2027-01-02, release 0.15.2, one
    organization, one host, the **Drain** button; not verified by us): the
    running job went on for 3 minutes 31 seconds at a number of 0 and
    succeeded, and the second job was assigned 0.3 seconds after the number
    rose again. *Not measured:* the same under an update of the host's worker,
    and with a longer job. If the running job is cancelled by GitHub here,
    stop and report it.

Until S-01 to S-03 are written down as seen, treat two organizations on the
same slots as an experiment. S-05 and S-06 decide what a job that gets no slot
costs; S-12 and S-13 are the rule this design rests on. S-09 to S-11 and S-21
are to be made before a host that scale sets use is updated from the dashboard
with work that matters on it. S-21 has been reported for the **Drain** button
only (2027-01-02; not verified by us): make it once more with **Update**.

## Hosts that are updated, held or testing

A scale set is offered a slot only on a host where a runner of its kind could
be started **at that moment**. The plan reads this itself each time, and does
not wait for the host's next pass.

**A host drained for an update of its worker**
([Update a host's worker from the dashboard](./hosts.md#update-a-hosts-worker-from-the-dashboard)).
From the moment the drain begins, and until the worker is back on the new
version:

- no scale-set runner is started on it, and its slots are offered to nobody.
  The lower number goes to GitHub with the next poll; on a host that was the
  only one of its kind, every scale set of the kind then says **no host:
  draining for an update**, and its jobs wait queued at GitHub, unassigned;
- a scale-set runner that **has a job** there finishes it. It is never told to
  stop, and the host is not switched while it runs, exactly as for a standing
  runner. Standing runners without a job are withdrawn as for any update;
- **that runner is no longer in the number GitHub is sent**, from the moment
  the drain begins. GitHub gives a scale set its next queued job in the
  instant one of its jobs ends, for as long as the number it holds covers
  that runner; on a host that starts nothing that job would be assigned with
  nowhere to run. So the scale set's row can say *Capacity reported* 0 while
  one of its runners is busy. *Reported* from the run of 2027-01-01, before
  this was so: a job queued during an update's drain was assigned at the
  moment the running job ended and waited 54 seconds for the update (#298).
  *Reported* for a drain by the **Drain** button (2027-01-02, release 0.15.2,
  one organization, one host; not verified by us): a job ran on for 3 minutes
  31 seconds while its scale set reported 0, and succeeded. *Not measured:*
  that the same holds for the drain of an update (check S-21);
- when the update is over the slots are offered again, and a job that waited
  through it, assigned, is started before the standing runners that left with
  the drain are all back.

What a drain can do is what a full pool does by default: **a job GitHub gave
in the instant before the drain began has no slot.** It
waits, assigned, for the update; it holds nothing on the host, so the update
goes on; and it is started first when the host is back. An update normally
takes a minute or two, well inside the five minutes GitHub is reported to leave
such a job. A job that is queued later, during the drain, is not given: not
while the running job goes on, and not in the instant it ends. With several
hosts of the kind, the runners and free slots of the hosts that can start a
runner are reported as before, and a job is started there at once. *Not
measured:* any of this against GitHub with two organizations; checks S-09,
S-10 and S-21. With `SCALE_SET_OFFER=one_at_a_time`, the one organization that
had the slot on offer is sent its lower number when the drain begins, and
nobody else is offered anything meanwhile.

**"Update all" and an empty host.** After an update a host counts as back at
work when a runner appears on it. A host on which no standing runner is due,
because only scale sets use it, has none until a job comes: "Update all" waits
on it until you press **Go on** on its card. Nothing is wrong with the host
(S-20; #262).

**A kind that is held on its host** (the host's card says why: its image, its
architecture, a permission, too many failed starts) offers no slot and has no runner
started on it until the hold is cleared. Where that leaves no host, the line
says **no host: its kind is held**. Check S-11.

**The same for every host that starts nothing**: one you drained or stopped,
one that is out of contact, and every host in the first seconds after the
server starts, until it has been checked. Its free slots are not offered and
its scale-set runners are not in the number reported; a job that runs there
finishes.

**The runner image** is the one in *Settings → Runner image*, for every runner:
a scale-set runner is started from the same image as the standing runners
beside it ([runner image](./runner-image.md)), with the same limits and the
same CPU hints, by the same worker. Its one-job configuration reaches the host
in the answer to the host's own claim, as a standing runner's does, and from
there the container's environment; it is not stored, logged or put on a
command line.

**If the server was down**, a job GitHub assigned meanwhile, or one that was
waiting for a slot when the server stopped, is known again when the new
session's first totals are read, and is then first for a slot as before. Until
that first answer (normally a few seconds after the start) the server does not
know of it, and a standing runner that is due in that moment can take a slot
that frees. *Not measured:* how long the first answer takes against GitHub
(S-12; #258).

## Going back

- **One workflow:** change its `runs-on` back. Nothing else is needed.
- **The organization:** open the scale set's row and press *Go back to standing
  runners only*. The session is closed and no runner is started for it any
  more; a job that is running finishes; a runner of it that is registered and
  has no job is withdrawn after about two minutes. Standing runners were never
  touched. The scale set stays at GitHub: a workflow that still names it waits
  there with nobody to take its jobs.
- **Remove it:** press *Remove*. A job that is running finishes first; a runner
  with no job is withdrawn; then the session is closed and the scale set
  deleted at GitHub, and the row goes. If GitHub does not let it be deleted,
  the row stays and says, after ten minutes, since when and why; it is asked
  again by itself (ending it by hand: #261). A workflow that still names the scale set then waits with
  nobody to take its jobs, so change the workflows first.
- **An organization that stops being served** (its repositories unticked, or
  the organization removed): its scale sets are removed first, as by *Remove*,
  and its runner group at GitHub is deleted only when they are gone. Until
  then the organization's row says it is being removed.
- **Switch the feature off:** *Remove* each scale set, wait until its row is
  gone, and only then set `SCALE_SETS` back and restart. **If you switch off
  with scale sets still there**, the server does what must not be left: it
  closes a session it had left open, withdraws their runners that have no job,
  and lets a running job finish. It does **not** delete the scale sets at
  GitHub (a switch may be set back the next minute, and deleting would break
  every workflow that names one). It says so: in the log at start, and at the
  top of the home page, with each scale set that is left and what to do (set
  `SCALE_SETS=true` again, *Remove* each, then switch off). A job that names
  such a scale set meanwhile waits at GitHub with nobody to take it. An
  organization that stops being served while the switch is off keeps its
  runner group at GitHub, because the scale set is in it; that is written to
  the organization's record.

With the switch off and no scale set recorded, the server asks GitHub exactly
what the release before asked, and stores exactly what it stored; a test holds
it to that. A setting of scale sets that cannot be read (a typing mistake in a
`SCALE_SET_...` variable) does not stop a server whose switch is off: it is
ignored, with one warning in the log. With the switch on it stops the start,
as any setting does.

## Upgrading to 0.13.0, the release that carries this

**0.13.0** has **one stored-data change (12)**. It adds four tables
and nine columns for scale sets and changes no row; with `SCALE_SETS` unset
nothing reads or writes them. A database it has touched is not opened by an
earlier server (0.12.0 knows change 11 and refuses, changing nothing), so going
back means restoring the copy of the data taken before the upgrade. **Server
first**, workers whenever: nothing a host sends or is sent changes, and no
worker needs updating for scale sets. If you created scale sets and then go
back to an earlier release, *Remove* each one first and wait until its row is
gone: an earlier server knows nothing of them, so one that is left stays at
GitHub with nobody listening and nothing saying so.

## What to know before relying on it

"Reported" below means: told to us by the operator about a run against GitHub
on 2026-12-30, whose report we have not read. It is not something we verified.

- **A job waits when no slot is free**, and nothing makes room for it. *Reported:*
  while Running Man tells GitHub it has no room, GitHub keeps the job queued
  and gives it the moment room is reported. So such a job normally waits **at
  GitHub**, shown there as queued, and the scale set's row shows nothing
  assigned. The home page counts it among the jobs waiting, because that count
  is read from the repository's own job list.
- **A job does not move to a GitHub-hosted runner by itself.** The cloud switch
  acts on the standing runners' label, not on a scale set's name.
- **Not everything that waits is visible on the scale set's row.** Running Man
  is told of a job when GitHub assigns it. A job GitHub has queued for the scale set and not assigned is not shown
  there.
- **The number Running Man reports is the slots that are free for the scale
  set at the moment the poll is sent, plus the runners it already has on
  hosts that can start another.** A runner on a host that is draining, held,
  stopped or out of contact is left out, so the number can be lower than the
  runners that live. By
  default the same free slot is reported to every organization's scale set, so
  the numbers over all scale sets can add up to more than the free slots; and
  a number already at GitHub stays there until the next poll is answered. A slot that frees is reported at once: the request being held is
  ended and sent again (`SCALE_SET_RENEW_POLL`, on; with it off a freed slot
  can wait up to about 50 seconds to be used).
- **A job that was given to the scale set and gets no runner is the one thing
  to watch for.** By default it happens whenever two organizations are given
  a job for one slot, and it can when a host drops out between the assignment
  and the start. *Reported:* GitHub takes
  such a job back after 5 minutes and gives it again at once if there is room,
  under a new id; it does this for **three assignments in all, and after the
  third nothing more was seen to happen** — the job stayed where it was, and
  the run showed "queued" at GitHub the whole time. Running Man therefore:
  - counts it as **one job** throughout, "taken back and given again" once or
    twice, never as two or three jobs and never as a cancelled one;
  - reports no room for it while no slot is free, so that, if GitHub holds a
    taken-back job like a new one (*not measured*), its remaining assignments
    are not spent on nothing;
  - says so on the scale set's row and at the top of the home page once a job
    has been assigned for `SCALE_SET_ASSIGNED_NOTICE_SECONDS` (60) with no
    runner started, and says it louder on the third assignment: **GitHub will
    not offer the job again; free a slot of that kind, or cancel the run.**
    "No runner started" is what Running Man itself knows: no host has taken
    the launch of a runner for it. A job whose runner is starting, or is busy
    while GitHub's message that it started is still on its way, is not said
    to have none; the time is counted from when the server recorded the
    assignment;
  - tells a job that went away while its runner was already starting from one
    that went away with no runner. GitHub sends the same message for a job it
    takes back and for a run its user cancels, so the message cannot say
    which; only the second is shown as "Waited for a slot; GitHub took it
    back", and that lapses: with the next job of the scale set that starts,
    after a day, or when you press **Seen**
    (`POST /api/scale-sets/{id}/acknowledge`).

  *Not measured:* whether a runner that starts after the third assignment is
  still given the job. Until that is known, treat the third assignment as the
  last chance. *Not measured:* whether GitHub also holds back a job it has
  *taken back* while no room is reported, as it holds a new one; and what it
  does with an assigned job when a lower number is reported under it. The
  stand-in plays each both ways and the tests pass both; steps S-05 and S-06
  above are how to find out.
- **A host that asks for its runner late** usually finds the job given again
  and gets its runner. Only if GitHub shows no job for it at that moment is it
  refused (`SCALE_SET_CLAIM_AFTER_TAKE_BACK=refuse`, the default): the launch
  ends and the next assignment starts another, which costs about ten seconds
  for a container. With `register` the runner is registered and waits, and is
  withdrawn after two minutes if nothing comes. `refuse` is kept as the
  default because registering on a guess holds a slot for a job that may have
  been cancelled, and gains nothing in the one case that matters, the third
  assignment, where the runner is registered under either value.
- **A runner nobody needs is withdrawn after two minutes** (`SCALE_SET_IDLE_WITHDRAW_SECONDS`),
  through the scale-set interface and never as a standing runner would be. A
  runner of a scale set that no longer listens (removed, back to standing
  runners only, switched off) is withdrawn even when that setting is 0.
- **Where the server sends its tokens.** The address of the Actions service
  and of a session's message queue come from GitHub's answers. They are used
  only when they are `https` on the configured GitHub host or under
  `actions.githubusercontent.com` (on GitHub Enterprise Server: the instance's
  own host only), and no request follows a redirect. Anything else is refused
  before a token is sent: the row says *held*, with the host that was named.
  *Not measured:* the list rests on GitHub's documentation of what a runner
  must reach; the reported runs recorded no host names (S-18).
- **If the server stops**, jobs wait at GitHub. When it starts it opens a new
  session, reads how many jobs GitHub has assigned and starts a runner for
  each that has none. *Reported:* a job queued for three minutes while nobody
  listened was assigned at once when a session opened. *Not measured:* the
  same after a longer stop with several jobs waiting. A time of more than
  `SCALE_SET_GAP_NOTICE_SECONDS` (60) with nobody listening is written to the
  scale set's record.
- **If the server is killed**, its session stays open at GitHub. *Reported:*
  it would shut a new one out for longer than a minute, and closing it by its
  id frees the scale set at once. The server remembers the id of its session
  (an identifier; no token or address is stored) and closes it first when it
  starts again, so a restart after a crash listens at once.
- **Run one server.** If a second Running Man is started on the same data by
  mistake, it takes the session over; the first then says "another Running Man
  process uses this server's data", starts nothing for the scale set and does
  not fight for the session. Stop one of them. A second installation with its
  own data on the same organization is shut out and says "taking over" until
  the other stops; give one of them a `SCALE_SET_NAME_PREFIX` instead.
- **The counts GitHub sends are shown as GitHub's.** Runners are started from
  one of them only, the number of jobs assigned. *Reported:* a session opened
  while a job waited for its runner counted one busy runner although none
  existed.
- *Not measured:* what the Actions service allows in requests per hour. Against
  the stand-in, one scale set makes about 180 requests an hour to it at rest
  and with three jobs, whatever the number of repositories. *Reported, as a
  note only:* during the 46 minutes of the run the organization's ordinary
  GitHub allowance fell by 141 requests — the server's own included, since it
  was at work the whole time. That says nothing about the Actions service.
- *Not measured:* which labels GitHub's own runner list shows for a scale
  set's runner. Running Man shows the scale set's name.
- **Personal accounts and repositories served on their own** cannot have a
  scale set in this release (*Not measured:* whether GitHub allows one for a
  personal account at all).
- **An organization is always served beside its standing runners.** Serving it
  through its scale set alone, with no standing runner, is not built (#265).

## When it says "held"

A held scale set starts nothing until someone has looked.

| It says | What happened | What to do |
| --- | --- | --- |
| a scale set of this name already exists, and Running Man did not create it | somebody else's scale set has the name | remove the other at GitHub and *Create again*, or *Remove* yours |
| GitHub no longer has this scale set | it was deleted at GitHub | *Create again*, or *Remove* |
| no longer as Running Man created it | its name, labels or runner group were changed at GitHub | *Create again*, or *Remove* |
| the runner group is not the one it was created in | the organization's group changed | check the group at GitHub, then *Clear the hold* |
| a job from outside the served repositories reached it | the runner group lets in a repository you do not serve | check the group's repositories at GitHub, then *Clear the hold* |
| GitHub answered in a way this release does not understand | the interface is a preview and may have changed | go back to standing runners only; *Clear the hold* to try again |
| GitHub's answer named an address ... that is not https on a host of GitHub's | an answer pointed the server somewhere else; nothing was sent there | check what stands between the server and GitHub (a proxy, DNS), then *Clear the hold*; if the host named is GitHub's, report it |
| GitHub did not remove an unused registration | a runner is left at GitHub | remove the runner at GitHub, then *Clear the hold* |

## Settings

All on the server; see [the environment contract](../specs/002-first-arm64-job/contracts/env.md).

| Variable | Default | Stands in for |
| --- | --- | --- |
| `SCALE_SETS` | off | the feature |
| `SCALE_SET_NAME_PREFIX` | none | — |
| `SCALE_SET_IDLE_WITHDRAW_SECONDS` | `120` (`0`: never) | whether GitHub lets an idle registration be removed, and when it is safe to |
| `SCALE_SET_CLAIM_AFTER_TAKE_BACK` | `refuse` | what a late runner does when GitHub shows no job for it (see above for why `refuse`) |
| `SCALE_SET_RENEW_POLL` | `true` | — (reported: the number is acted on at once, so a change is sent at once) |
| `SCALE_SET_ASSIGNED_NOTICE_SECONDS` | `60` (`0`: never) | how long a job may be assigned with no runner started before the dashboard says so |
| `SCALE_SET_GAP_NOTICE_SECONDS` | `60` | what GitHub does with jobs queued while nobody listens |
| `SCALE_SET_OFFER` | `all` | — (the owner's decision of 2026-12-31: free slots are offered to every organization at once, and an assigned job is never left waiting while a slot is free). `one_at_a_time` is the stricter option, with known gaps ([above](#the-stricter-option-scale_set_offerone_at_a_time)); `turns` and `all_then_turns` are tested alternatives; with one organization all four are the same |
| `SCALE_SET_OFFER_TURN_SECONDS` | `10` (1 to 600) | only with a rule that takes turns: how long ending a held poll and one answer take at GitHub (reported: at once) |
| `SCALE_SET_YIELD` | `never` | only with `SCALE_SET_OFFER=one_at_a_time`, ignored with a warning otherwise. `in_turn`: a job given on the slot its scale set's last job ended on gives way once to organizations not served since. Rests on what GitHub does with a job taken back while no room is reported, which is not measured |
