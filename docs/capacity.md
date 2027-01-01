# Running capacity

For each runner host you say how many runners it should keep ready. Running Man
starts them, replaces each one after its job, and takes them away again when you
ask.

**Everything on this page is per host.** Each host's card on the dashboard has
its own Start, capacity, Drain and Resume, its own maximum, its own status and
its own holds; what you do to one host changes nothing on another
([runner hosts](./hosts.md)). The page says "the Mac" where it describes a host
that is a Mac; a Linux host behaves the same.

## The controls

- **Start** keeps runners ready. Each runner takes one job and is then removed
  and replaced by a new one with a new name.
- **Capacity** is how many runners to keep on that host, from 1 up to the host's
  own maximum.
  A higher number starts more. A lower number removes idle runners first; a
  running job is never interrupted to get there.
- **Drain** takes that host's idle runners away and lets its running jobs
  finish. Nothing is replaced there. Other hosts keep serving; jobs that only
  the drained host could take wait in GitHub.
- **Resume** restores the capacity you had.
- **Stop** ends one runner, abandoning its job if it has one (you are asked
  first). While its host is started a stopped runner is replaced.

The server saves what you asked for. A reload, a restart of the server or a
restart of the worker changes nothing about it.

A host that offers more than one kind of runner has these controls for each
kind, and **Drain this host** / **Resume this host** for all of them at once.
The kinds share the host's maximum: the server refuses a capacity that, added to
the host's other kinds, would exceed it. In this release every host offers one
kind.

## The local maximum

How much a host lends is decided on that host, and only there. It is shown on
the host's card as "set on this host" and cannot be changed in the dashboard:

```sh
running-man-worker limit      # show it (1 until you set it)
running-man-worker limit 2    # allow two runners at once, from 1 to 8
```

A kind with a maximum of its own has it beside the host's: macOS guests on a
Mac are allowed with `running-man-worker limit --offering macos/arm64/tart-vm
<0-2>`, which starts at 0 ([macos-jobs.md](./macos-jobs.md)). The host's
maximum still bounds all kinds together.

The running worker picks the change up by itself. The server refuses a capacity
above it, and the worker refuses a start above it too. Lowering it lowers the
saved capacity at once and removes idle runners; raising it never raises the
capacity again.

Where a host runs [more than one kind of runner](hosts.md#a-host-with-more-than-one-kind-of-runner),
the maximum is the most of all kinds together: each kind's card shows its own
share and the total, a capacity that would take the sum above it is refused,
a kind you raise while another is still draining is accepted and its card says
how many start as the draining runners finish (the host is never asked for
more than its maximum, and no runner is ended to make room),
and lowering the maximum lowers the kind you changed last first, never below
one.

It is a limit on the number of runners. What each of them is given (CPUs,
memory, processes) is a separate setting on that host, unlimited until you set
it: see [what each runner is given](mac-worker.md#what-each-runner-is-given)
(the same commands on a [Linux host](linux-worker.md#what-each-runner-is-given)).
Each host card shows both for its own host. Disk is not limited.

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
| drained | GitHub and the host have both confirmed that nothing is left. |
| offline | The host has not been heard from for a minute. |

A host's card can also say that an offering is **no longer offered** (the host
stopped reporting it: its idle runners are withdrawn like in a drain, a running
job is left alone, and what you had set is kept for when it is offered again) or
**not supported by this release** (nothing is ever started for it).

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
- nothing is replaced, and every host shows **needs action** with the reason.
  This is the one stop that applies to all hosts at once: they serve the same
  repository.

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

## Changing the repository, the image or a label

The repository and the runner image are the same for every host: drain **every**
host first. The change is refused while any host is started or any runner is
left, and the refusal names the hosts. The image needs a build for each host's
architecture; a host it has no build for is held, and the others go on.

A host's label is its own, changed on its card (**Rename or relabel**) while
that host is drained. Unpairing a host needs only that host drained.

A Mac that is not coming back can never confirm a drain. To unpair it, **Drain**,
then **Stop** each runner that is still listed. A runner stopped while the Mac is
out of contact is given up a few minutes later, and then **Unpair** is available.
GitHub must also have confirmed that each runner's registration is removed; if it
could not be reached, use **Retry cleanup** on that runner first. What may stay on
that Mac is a container that can take no new job.

## Updating from one runner per click

Updating the server starts nothing by itself. Update the worker too: an older
worker is limited to one runner and can never confirm a drain.
