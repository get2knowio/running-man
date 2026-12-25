# Recovery

What Running Man does when something is interrupted, and what the dashboard says
while it does it. These behaviours are tested against stand-ins only; they have
[not yet been observed](../specs/004-sleep-recovery-qualification/evidence/qualification-report.md)
on a real Mac.

## One rule: ask the Mac before doing anything

After the server starts, after the worker starts, and after contact is lost,
nothing is started until the Mac has reported what it really has and the leftovers
have been removed. Meanwhile the pool says **reconciling**. What you asked for
(Start, Drain, the number of runners) is kept throughout; the dashboard shows it
next to what the Mac has confirmed.

## What happens

| Interruption | While it lasts | Afterwards |
| --- | --- | --- |
| Mac sleeps | **offline** after 60 seconds; runners show their last known state and when | The worker notices the wake, reports, and keeps what survived |
| Network lost | As above | As above |
| Container engine stopped or restarted | Engine unavailable since a time; nothing is started | Jobs whose containers are gone are shown interrupted; leftovers are removed; runners are replaced |
| Server restarted | The dashboard is unavailable; the worker retries | Running jobs are not touched |
| Worker restarted or killed | **offline** if it takes over a minute | Containers still running are kept and watched again, not removed |

Timing:

- the worker retries a lost connection after 1 second, doubling to 30 seconds,
  for as long as it takes;
- it checks its clocks every 5 seconds, and 30 seconds of lost time counts as sleep;
- a Mac out of contact for **10 minutes** has its *idle* runners withdrawn from
  GitHub. A runner with a job is **never** withdrawn because the Mac is silent.

**Drain** works while the Mac is offline: it is carried out when the Mac returns,
before anything is started. The pool is never shown as drained on a guess.

## What Running Man will touch

Only what it has a record of:

- a GitHub runner whose id (or, for a start whose answer was lost, exact name) is
  on this server;
- a container or network carrying its label **and** matching a record for this Mac.

A name, a name prefix or a label alone is never enough. Anything else that looks
like its own is listed as **Not ours — not touched**, with what to do by hand.

## Interrupted jobs

A job is **interrupted** when Running Man saw its runner taken away from it: the
container disappeared, the Mac was revoked, or an operator stopped the runner.
It **may have been** interrupted when the runner is gone and GitHub has not said
how the job ended. A job that simply fails is not interrupted.

Running Man never re-runs or cancels anything. It links to the run, or to the
repository's runs when GitHub has not named the job; re-running is your decision,
in GitHub.

## Holds

When starting keeps failing for a reason retrying cannot fix, the pool says
**needs action** and stops trying.

| Held because | When | What to do |
| --- | --- | --- |
| The image is not a native ARM64 runner image | 3 identical failures, or a failed check | Choose an ARM64 image (or fix it), then **Retry now** |
| The Mac or engine is not native ARM64 | 3 identical failures, or a failed check | Use a local ARM64 engine on an Apple Silicon Mac, then **Retry now** |
| GitHub refuses, or the repository is public or unreachable | At once | Restore the App's access or make the repository private |
| 10 starts in a row failed, of any kind | After the tenth | Read the reason on the last runner, then **Retry now** |

Changing the runner image lifts an image hold. A permission hold lifts by itself
when a check passes again. **Retry now** allows one attempt: if it fails the same
way, the hold returns at once.

Before the first start after a reconnection, the Mac, the engine and the image are
checked again. If the image behind the same name has changed, the dashboard says
so and the new one is checked before it is used.

## Revoke

**Revoke** ends a pairing whatever state the Mac is in: see the
[operator guide](./operator-guide.md#8-unpair-or-revoke).
