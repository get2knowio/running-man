# Scale sets (experimental)

From the release that carries spec 011's first slice, Running Man can serve one
organization through a **runner scale set** beside the standing runners it keeps
today. It is off unless you switch it on.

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

This first slice is deliberately small:

- **one** scale set, for **one organization** that is served from a runner
  group, and **one** kind of runner;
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
  *taken back* while no room is reported, as it holds a new one.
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
  personal account at all). Neither can a second organization have one of the
  same kind: sharing free slots between two is the next slice.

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
