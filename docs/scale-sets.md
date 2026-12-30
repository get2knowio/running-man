# Scale sets (experimental)

From the release that carries spec 011's first slice, Running Man can serve one
organization through a **runner scale set** beside the standing runners it keeps
today. It is off unless you switch it on.

> **Experimental. Not validated live.** Every test of this passes against a
> stand-in for GitHub's Actions service that we wrote ourselves. What is known
> of the real service comes from reading GitHub's own listener and from two
> runs **reported by the operator, not verified by us**; see
> [the evidence](../specs/011-scale-sets/evidence/README.md). **Do not put work
> that matters on a scale set yet.** Each sentence below that rests on something
> not measured says so, with "Not measured:".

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
| another way of running, when one is offered | the method is appended, as in `running-man-macos-arm64-<method>` |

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

- **A job waits when no slot is free**, and nothing makes room for it. The row
  says "waiting for a runner" and why.
- **A job does not move to a GitHub-hosted runner by itself.** The cloud switch
  acts on the standing runners' label, not on a scale set's name.
- **Not everything that waits is visible.** Running Man is told of a job when
  GitHub assigns it. A job GitHub has queued for the scale set and not assigned
  is not shown.
- **A runner nobody needs is withdrawn after two minutes** (`SCALE_SET_IDLE_WITHDRAW_SECONDS`),
  through the scale-set interface and never as a standing runner would be.
- **If the server stops**, jobs wait at GitHub. When it starts it opens a new
  session, reads GitHub's counts and starts the difference. *Not measured:*
  whether GitHub assigns jobs that were queued while nobody listened as soon as
  a session opens. If it does not, they are picked up when the next job is
  queued, and until then nothing is started for them on a guess. A time of more
  than `SCALE_SET_GAP_NOTICE_SECONDS` (60) with nobody listening is written to
  the scale set's record.
- **If a runner cannot be started in time, GitHub takes the assignment back and
  assigns the job again later.** *Reported, not verified:* after about five
  minutes, and again a few minutes later. *Not measured:* the exact times, and
  what happens after the third time; the job may fail. A host that asks for its
  runner after the assignment was taken back gets none
  (`SCALE_SET_CLAIM_AFTER_TAKE_BACK=refuse`); with `register` it is registered
  and waits for the job to be assigned again.
- *Not measured:* whether GitHub holds a job back while the scale set reports
  no room. Running Man reports how many runners it can hold and never fewer
  than it has; if GitHub assigns more than that, the extra jobs are shown as
  waiting and get a runner as slots free.
- *Not measured:* how quickly GitHub acts on a raised number. A held request is
  ended and sent again when the number changes (`SCALE_SET_RENEW_POLL`).
- *Not measured:* what the Actions service allows in requests per hour. Against
  the stand-in, one scale set makes about 180 requests an hour to it at rest
  and with three jobs, whatever the number of repositories.
- **Personal accounts and repositories served on their own** cannot have a
  scale set in this release. Neither can a second organization have one of the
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
| `SCALE_SET_CLAIM_AFTER_TAKE_BACK` | `refuse` | what GitHub does with a job it took back |
| `SCALE_SET_RENEW_POLL` | `true` | whether a reported number counts only on a new request |
| `SCALE_SET_GAP_NOTICE_SECONDS` | `60` | what GitHub does with jobs queued while nobody listens |
