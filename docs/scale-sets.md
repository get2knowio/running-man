# Scale sets (experimental)

From the release that carries spec 011's first two slices, Running Man can serve
organizations through **runner scale sets** beside the standing runners it keeps
today, and several organizations' scale sets of one kind share the hosts' free
slots. It is off unless you switch it on.

> **Experimental. Not validated live.** Every test of this passes against a
> stand-in for GitHub's Actions service that we wrote ourselves. What is known
> of the real service comes from reading GitHub's own listener and from three
> runs **reported by the operator, not verified by us**; see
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
a name cannot be changed once workflows use it. Only the two container kinds
can be created in this release.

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
runners leave free. The rule was decided by the owner on 2026-12-30:

> **A free slot is never promised to two organizations at once.**

In full:

- **While there are at least as many free slots as organizations with a scale
  set of the kind**, each has one on offer all the time. A job that names the
  scale set is given by GitHub at once and its runner started. Nothing turns,
  and nothing more is asked of GitHub than for one scale set alone.
- **When there are fewer**, the free slots go round in turns of about ten
  seconds (`SCALE_SET_OFFER_TURN_SECONDS`). The organization whose turn it is
  has the slot on offer; a job of another organization stays queued at GitHub,
  untouched, until its turn. The slot passes on only if nobody used it.
- **An organization that already has a job assigned and no runner for it is
  started for first**, before anything is offered to anybody. That job has
  three assignments and five minutes each (*reported*), so it is not kept
  waiting behind an offer.
- **A handover takes two steps.** The organization that gives the slot up is
  sent its lower number first; only when GitHub has that is the next
  organization's number raised. What GitHub has been told over all scale sets
  never exceeds the free slots.
- **Nothing stands ready.** No runner is kept for a scale set (the owner's
  decision of 2026-12-30: by demand only); a job waits the time a runner takes
  to start, about ten seconds for a container (*reported*). Standing runners
  of accounts served the old way keep their minimum.

**How long a job can wait for its turn.** With *N* organizations and *F* free
slots, *F* smaller than *N*, a slot nobody uses is on offer to each
organization again within ⌈(*N* − *F*) / *F*⌉ turns, a turn being the ten
seconds plus one pass of the planner (five seconds): 15 seconds for two
organizations and one slot, 45 for four and one, 15 for four and two. A job
queued at any moment is given and its runner started within that time plus two
passes (10 seconds) in every test against the stand-in. This is the bound for
slots that are **free**. A slot that is busy is busy until its job ends;
nothing is ever stopped to make room.

**What it does not give you, as built: a turn at a busy pool.** When a job
ends, GitHub gives its scale set the next job it has queued **in the same
instant** — the number reported for a scale set is never lower than the runners
it has, so GitHub sees room the moment the job is over, before Running Man can
say anything. That job is then "already assigned", and is started first. So
**an organization that always has another job queued keeps its slot, and an
organization without a runner waits until the first one's queue is empty.**
With two organizations and one free slot, six jobs each queued at the same
moment run as six of one and then six of the other. No job is lost and none
spends an assignment; the waiting jobs sit queued at GitHub.

`SCALE_SET_YIELD=in_turn` changes that: a job GitHub gave on the slot its scale
set's last job ended on gives way, once, to each organization that has not been
served since, and is started after them. Against the stand-in the
organizations then alternate (never more than two starts for others between two
of one's own; one with a single slot). The price: the job that gives way sits
assigned with no runner while the others run. If that takes longer than five
minutes GitHub takes it back, which spends one of its three assignments, and
what happens next rests on two things **not measured** (below). It is off by
default for that reason. Do not switch it on before the live checks.

**Standing runners come first, and are never moved.** A standing runner of an
account served the old way is given its slot before any scale set is offered
one, and an idle standing runner is never withdrawn or moved to make room for a
scale set's job. When standing runners fill the hosts, every scale set of the
kind reports no room, its jobs wait queued at GitHub (they are not assigned, so
they spend nothing), and its line says **no free slot**. The remedy is the one
of step 2 below: lower the *Maximum* of the accounts that hold the slots. One
thing is new: a standing runner that is due a slot which is at that moment
promised to a scale set waits until the lower number has reached GitHub — one
pass, a few seconds — so that the promise is never broken by Running Man's own
doing.

**What breaks the promise, and what happens then.** A host that drops out, or
an operator lowering what a host may hold, in the moment between GitHub giving
a job and its runner starting. The job is then assigned with no slot. The line
says **job assigned, waiting for a slot**; the job has the next free slot of
the kind before anybody else; and after a minute the row and the top of the
home page say so.

**What each line says.** While a scale set listens, its state is one of:

| The line says | It means |
| --- | --- |
| on offer | GitHub has been told a slot is free for it: its next job is given and started at once |
| waiting its turn · 2 other organizations | a slot is free and is another organization's for now |
| job assigned, waiting for a slot | GitHub gave it a job that has no runner yet; it is first for the next free slot |
| no free slot · 2 other organizations | every slot of the kind is taken |
| organization at its maximum | its organization has as many runners as its maximum allows |

On the home page, an organization's block shows its scale set as one more way
in, beneath its runner group: the name, the same words, and its runners.

**A maximum for an organization.** Open the scale set's row: *Maximum for
(organization)* takes a number from 1 to 64, or nothing for none (the
default). It is the most live runners the organization may have over all
hosts and kinds, **standing runners counted**. At or above it, nothing is
offered to the organization's scale sets and no runner is started for them; a
running job is never stopped. It does not stop the organization's standing
runners, which have the *Maximum* of their own row. So an organization with
one standing runner and a maximum of 1 gets nothing through its scale set.
(`PATCH /api/accounts/{installationId}` with `{"maxRunners": 3}` or `null`.)

**What it asks of GitHub.** Against the stand-in, in one hour: with room for
everybody, 72 polls for each scale set, as for one alone. A turn that ends
costs two polls (the lower number, then the higher one). Two organizations
and one free slot nobody uses: 362 polls in the hour instead of 145. Four
organizations and one free slot: 648 instead of about 290. Four organizations
and three free slots: 1,442, because three offers end every ten seconds. With
a one-minute job of each organization every five minutes on one free slot: 302
polls for two organizations, 387 for four. A longer turn
(`SCALE_SET_OFFER_TURN_SECONDS`) lowers these in proportion and lengthens the
wait above. *Not measured:* what the Actions service allows.

### Before two organizations share slots for real

Everything above is tested against a stand-in we wrote. **None of it has been
run against GitHub.** Before a second organization's scale set carries work
that matters, make these checks, in this order, on two organizations you own,
each with a scratch repository and a workflow of one job that sleeps (the
length is given with each step) and says `runs-on: running-man-linux-arm64`.
Use one host and set it so that **exactly one slot is free** once the standing
runners stand (its capacity, and each account's *Maximum*). Write down what you
see, with times, in `specs/011-scale-sets/evidence/` as the runbook there says,
and scan it before committing. Each step names the row it fills in
[the evidence](../specs/011-scale-sets/evidence/README.md).

1. **S-01, one slot, two organizations, nothing queued.** Create a scale set
   for each organization and set both *beside*. Watch the two lines for two
   minutes. Expected: one says *on offer*, the other *waiting its turn · 1
   other organization*, and they change places about every 15 to 20 seconds.
   Never both *on offer*. Note the request ids of any refused poll in the
   server's log; expected: none.
2. **S-02, a job for the one that is waiting.** At a moment when organization
   B's line says *waiting its turn*, start B's workflow (sleep 30). Expected:
   at GitHub the job shows queued; within about 25 seconds B's line says *on
   offer*, the job is assigned, a runner appears and the job runs. B's row
   must **not** show "taken back".
3. **S-03, a job for each at the same moment (the race for one slot).** Start
   both workflows within a second of each other (sleep 420, seven minutes).
   Expected: one runs. The other shows queued at GitHub for all seven minutes,
   its scale set's row shows **nothing assigned**, and its line says *no free
   slot · 1 other organization*. When the first ends the other starts.
   Neither row shows "taken back". **If the waiting one's row shows a job
   assigned while the first still runs, stop: GitHub does not hold a job back
   on a capacity of 0 as reported, and slots must not be shared.**
4. **S-04, a queue behind a busy slot.** Start A's workflow three times and
   B's once, all within a few seconds (sleep 60). Expected, as built: A's
   three run one after the other and B's after them (see "What it does not
   give you" above). Write down the order. This is the behaviour the owner is
   asked to accept or change; it is not a fault if it is as described.
5. **S-05, the capacity lowered under an assigned job.** With nothing running
   and A *on offer*: drain the host on the dashboard, and in the same moment
   start A's workflow (sleep 30). If the job was assigned before the drain
   took effect, A's line says *job assigned, waiting for a slot*. Leave it for
   six minutes. Write down what A's row says at 5 minutes: "taken back and
   given again once" with a job still assigned (GitHub gave it again although
   0 was reported), or nothing assigned (GitHub holds a taken-back job like a
   new one). Then resume the host. Expected either way: the job runs, and
   A is started for before B is offered anything. If the job was not assigned
   before the drain, repeat.
6. **S-06, a late runner after the third assignment.** Only if S-05 showed
   the job given again at 5 minutes: repeat S-05 and leave the host drained
   for sixteen minutes. Expected at GitHub: still queued. A's row says the
   job is on its third assignment. Resume the host. Write down whether the
   runner that starts gets the job. If it does not, cancel the run at GitHub.
7. **S-07, a stop of more than ten minutes with jobs of both.** Stop the
   server. Start each organization's workflow twice (sleep 30). Wait eleven
   minutes. Start the server. Expected: the four jobs run one at a time, none
   "taken back". If none is assigned within two minutes, start one more
   workflow of each and write down whether that brings the others.
8. **S-08, only with `SCALE_SET_YIELD=in_turn`, and only if you mean to use
   it.** Set it, restart, and repeat S-04 with sleep 60. Expected: A, B, A, A
   or A, B, A, A in some order with B second. Then repeat with sleep 420: the
   job that gives way sits assigned for seven minutes. Write down whether it
   was taken back, and what its row said afterwards.

Until S-01 to S-03 are written down as seen, treat two organizations on the
same slots as an experiment. S-05 and S-06 decide how bad the one breach is;
S-08 decides whether `in_turn` may be used.

## Going back

- **One workflow:** change its `runs-on` back. Nothing else is needed.
- **The organization:** open the scale set's row and press *Go back to standing
  runners only*. The session is closed and no runner is started for it any
  more; a job that is running finishes. Standing runners were never touched.
- **Remove it:** press *Remove*. The scale set is deleted at GitHub once its
  runners have ended. A workflow that still names it then waits with nobody to
  take its jobs, so change the workflows first.
- **Switch the feature off:** go back to standing runners only, wait until the
  scale set has no runner left, remove it, and only then set `SCALE_SETS` back
  and restart. With the switch off the server does not talk to the Actions
  service at all, so it could not remove a registration that was still there.

With the switch off, the server asks GitHub exactly what the release before
asked, and stores exactly what it stored; a test holds it to that.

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
- **The number Running Man reports is the slots that are really free for the
  scale set, plus the runners it already has.** It never reports room it does
  not have. A slot that frees is reported at once: the request being held is
  ended and sent again (`SCALE_SET_RENEW_POLL`, on; with it off a freed slot
  can wait up to about 50 seconds to be used).
- **A job that was given to the scale set and gets no runner is the one thing
  to watch for.** It should not happen in normal running; it can when a host
  drops out between the assignment and the start. *Reported:* GitHub takes
  such a job back after 5 minutes and gives it again at once if there is room,
  under a new id; it does this for **three assignments in all, and after the
  third nothing more was seen to happen** — the job stayed where it was, and
  the run showed "queued" at GitHub the whole time. Running Man therefore:
  - counts it as **one job** throughout, "taken back and given again" once or
    twice, never as two or three jobs and never as a cancelled one;
  - does not ask for it again while no slot is free, so that its remaining
    assignments are not spent on nothing;
  - says so on the scale set's row and at the top of the home page once a job
    has been assigned for `SCALE_SET_ASSIGNED_NOTICE_SECONDS` (60) with no
    runner started, and says it louder on the third assignment: **GitHub will
    not offer the job again; free a slot of that kind, or cancel the run.**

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
  through the scale-set interface and never as a standing runner would be.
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
  through its scale set alone, with no standing runner, is not built.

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
| `SCALE_SET_OFFER` | `one_at_a_time` | — (the owner's decision: a free slot is never promised to two organizations at once). `all`, `turns` and `all_then_turns` are the rules weighed before it, kept as tested alternatives; with one organization all four are the same |
| `SCALE_SET_OFFER_TURN_SECONDS` | `10` (1 to 600) | how long ending a held poll and one answer take at GitHub (reported: at once) |
| `SCALE_SET_YIELD` | `never` | `in_turn`: a job given on the slot its scale set's last job ended on gives way once to organizations not served since. Rests on what GitHub does with a job taken back while no room is reported, which is not measured |
