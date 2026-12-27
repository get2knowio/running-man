# Running capacity

You say how many runners your Mac should keep ready. Running Man starts them,
replaces each one after its job, and takes them away again when you ask.

## The controls

- **Start** keeps runners ready. Each runner takes one job and is then removed
  and replaced by a new one with a new name.
- **Capacity** is how many runners to keep, from 1 up to the Mac's local maximum.
  A higher number starts more. A lower number removes idle runners first; a
  running job is never interrupted to get there.
- **Drain** takes the idle runners away and lets running jobs finish. Nothing is
  replaced. Jobs queued afterwards wait in GitHub.
- **Resume** restores the capacity you had.
- **Stop** ends one runner, abandoning its job if it has one (you are asked
  first). While the pool is started a stopped runner is replaced.

The server saves what you asked for. A reload, a restart of the server or a
restart of the worker changes nothing about it.

## The local maximum

How much the Mac lends is decided on the Mac, and only there:

```sh
running-man-worker limit      # show it (1 until you set it)
running-man-worker limit 2    # allow two runners at once, from 1 to 8
```

The running worker picks the change up by itself. The server refuses a capacity
above it, and the worker refuses a start above it too. Lowering it lowers the
saved capacity at once and removes idle runners; raising it never raises the
capacity again.

It is a limit on the number of runners. What each of them is given (CPUs,
memory, processes) is a separate setting on the Mac, unlimited until you set it:
see [what each runner is given](mac-worker.md#what-each-runner-is-given). The
host card shows both. Disk is not limited.

## Can runners reach each other?

Each runner gets its own container and its own network. Whether two runners can
still reach each other over the network depends on the Mac's container engine:
some engines route between their networks. Running Man does not guess from the
engine's name. With every check the worker measures it: it starts two throwaway
containers from the runner image on two networks and tries to connect from one
to the other. Any answer, a refused connection included, means the other
container was reached. Only silence means the engine keeps them apart.

| Result | Meaning | What you see |
| --- | --- | --- |
| isolated | No answer across networks, while the same attempt within one network was answered. | Nothing. |
| not isolated | The other container answered. | A warning wherever more than one runner is wanted or chosen. |
| unknown | The probe could not be run or read. | A quieter note in the same places. |
| not measured | The worker has not reported it: before its first check, or a worker that does not measure it. | The same quieter note. |

The result **limits nothing**. Any capacity up to the local maximum is accepted
whatever was measured, and nothing is lowered or refused because of it. The
warning says what it means for you: on this Mac, jobs that run at the same time
can open network connections to each other, so use more than one runner only for
workflows you trust. One runner at a time has nothing to be kept apart from.

The dashboard shows the result and what the probe saw under **Runner
isolation** on the Mac's card. On the Mac, `running-man-worker check` and
`running-man-worker status` show it, and `running-man-worker limit <n>` repeats
the warning when `n` is more than 1. It is measured again after every
reconciliation (worker start, wake, contact or engine restored) and whenever the
image is checked, not for each runner. Switching the Docker context to another
engine while the worker runs is not noticed until the next of those; restart
the worker, or run `running-man-worker check`, after such a switch.

## What the pool says

| Status | Meaning |
| --- | --- |
| not started | Start has not been used. |
| starting | Fewer runners are ready than wanted. A reason is shown when nothing can be started. |
| idle | The wanted number of runners are ready. |
| busy | At least one runner is running a job. |
| needs action | GitHub says the repository may no longer be served. See below. |
| failing | Runners could not be started. The reason and the time of the next attempt are shown. The delay grows from 10 seconds to 5 minutes; changing the capacity, Drain or Resume clears it. |
| draining | Drain was asked for. The list says what is still awaited. |
| drained | GitHub and the Mac have both confirmed that nothing is left. |
| offline | The Mac has not been heard from for a minute. |

## What a runner says

`starting`, `idle`, `busy`, `draining`, `offline`, `failed` or `finished`. How
the **runner** ended and what the **job** concluded are shown separately: a
runner can finish normally after a job that failed, and the job result is
`unknown` until GitHub has named the job.

## What "offline" does and does not tell you

It says that the server has not heard from the Mac. It does not say that the
runners stopped: a job may still be running there. So while the Mac is offline
the pool is never shown as drained, no runner is reported as removed, and a
runner whose container was never confirmed gone keeps its slot. When the Mac
returns it reports what is really there. If a slot stays held, use
**Retry cleanup**, or run `docker rm -f <runner name>` on the Mac.

## When the repository is no longer private or reachable

Running Man checks about once a minute that the repository is still private and
that the GitHub App may still manage its runners. When GitHub says no:

- idle runners, and runners still starting, are withdrawn;
- a job that is already running finishes;
- nothing is replaced, and the pool shows **needs action** with the reason.

Make the repository private again, or give the GitHub App its access back.
Runners then start again by themselves within about a minute, at the capacity
you had. To use another repository instead, **Drain** first. If you do not want
runners to come back, **Drain** as well.

Two limits to know. A runner can still take a job in the minute before the change
is noticed, and that job runs to its end; **Stop** ends it. And when the App has
lost its permissions, GitHub may refuse to remove a runner: the dashboard then
names it, and **Stop** removes it from the Mac.

If GitHub does not answer at all, idle runners stay. Not knowing is not a no.
After 5 minutes without an answer nothing new is started. A renamed repository
needs no action: idle runners are replaced under its new name.

## Changing the repository, label or image

Drain first. These, and unpairing, are refused while the pool is started or any
runner is left.

A Mac that is not coming back can never confirm a drain. To unpair it, **Drain**,
then **Stop** each runner that is still listed. A runner stopped while the Mac is
out of contact is given up a few minutes later, and then **Unpair** is available.
GitHub must also have confirmed that each runner's registration is removed; if it
could not be reached, use **Retry cleanup** on that runner first. What may stay on
that Mac is a container that can take no new job.

## Updating from one runner per click

Updating the server starts nothing by itself. Update the worker too: an older
worker is limited to one runner and can never confirm a drain.
