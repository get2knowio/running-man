# Runner hosts

A **runner host** is a machine that runs your runners. Running Man manages
whatever has registered with it: any number of hosts (up to 16), each paired by
a signed-in operator with a one-time command. Nothing can register by itself.

Each host has a name, a label of its own, a maximum set on the host, and a set
of **offerings** its worker measured: what kind of runner it can run.

> Not yet accepted on real machines: see the
> [acceptance report](../specs/008-runner-host-pool/evidence/acceptance-report-a.md).
> Every live check in it is still pending.

**Several accounts (0.7.0).** A host's capacity is one pool for every account
and repository you serve: each keeps a small minimum on the host and the rest
goes where jobs wait. Labels stay per host. See
[several repositories](./several-repositories.md).

## What a host can be

| Machine | Worker | Offers |
| --- | --- | --- |
| Apple Silicon Mac with a local container engine | [Mac worker](./mac-worker.md) | Linux ARM64 runners in a container |
| Linux on ARM64 with Docker | [Linux worker](./linux-worker.md) | Linux ARM64 runners in a container |
| Linux on x86-64 with Docker | [Linux worker](./linux-worker.md) | Linux x64 runners in a container |

An x86-64 machine without AVX2 (`grep -c avx2 /proc/cpuinfo` prints `0`: an
older CPU, or a virtual machine given a generic CPU type) needs the worker's
**baseline** build, `running-man-worker-linux-x64-baseline`
([which x64 build](./linux-worker.md#1-get-the-worker)).

The limits:

- **A remote Linux machine needs the Linux worker installed on it.** The server
  never reaches into a machine and never talks to a container engine or a
  hypervisor.
- **A Mac that is not Apple Silicon is still refused.**
- **One worker per machine, many machines.** A machine that is already paired is
  refused a second pairing, by its hardware identity.
- **A host's maximum is set on that host** (`running-man-worker limit <n>`),
  never in the dashboard.
- Nothing runs under emulation. A host offers only runners of its own measured
  architecture, with an engine and an image of that same architecture.
- macOS jobs are not run by this release. A host that reports an offering this
  release does not know is shown with it marked **not supported by this
  release**, and nothing is started for it.

What a host offers is decided by measurement on the machine, never from its
name, its label or an image's name.

## Pair another host

1. On the dashboard choose **Pair a runner host**. Give it a **name** (or leave
   it empty to use the name the machine gives itself) and a **label** (or leave
   it empty: the first host gets the default label, later ones the next free
   `running-man-<n>`). From 0.6.1 the dialog also takes **extra labels**
   ([below](#extra-labels-several-hosts-under-one-label)): a host that should
   join others under a shared label then carries it from its first runner on,
   and need not be drained again to get it.
2. Paste the one line it shows into a terminal on that machine, **as yourself** (from 0.8.0).
   It expires after 10 minutes and works one time; asking for another makes the previous one
   stop working. The line fetches the setup script from this project's GitHub release, checks
   it against the SHA-256 your server states, and runs it. The script picks and verifies the
   worker for that machine, and the worker installs itself, pairs, sets limits from what the
   machine has, and installs its service — on Linux after asking for your password once, on a
   Mac without. What each part of the line does: [Linux](./linux-worker.md#the-short-way-one-command-from-080),
   [Mac](./mac-worker.md#the-short-way-one-command-from-080).
3. Nothing else: the host is running. Later: **Update** on the host in the dashboard
   ([below](#update-a-hosts-worker-from-the-dashboard)), or `running-man-worker update` on the
   machine, moves it to your server's version, verified; `running-man-worker remove` takes it away
   again.

On Linux the worker runs as a user of its own, `running-man`, in the `docker` group. **Anyone who
can use Docker on a machine can take control of it**: use a runner host for runners only.

By hand — a worker that is already on the machine, or a machine without `systemd` — the dialog
shows `running-man-worker pair` and the code to paste when it asks
([Mac](./mac-worker.md#3-pair), [Linux](./linux-worker.md#3-pair)). The code is never typed after
the command: from 0.8.0 the worker refuses `running-man-worker pair '<code>'` without using the
code, because an argument can be read by other users of the machine and stays in the shell's
history. A server older than 0.8.0 still shows that line; with a 0.8.0 worker, run
`running-man-worker pair` and paste only the code. Then then `check`, and `run` or the
service ([Mac](./mac-worker.md#run-as-a-login-service), [Linux](./linux-worker.md#4-run-it-under-systemd)).

The host appears on the dashboard with what it measured. Hosts that are already
paired are not touched by this.

A name or a label that another host has is refused, and so is a label that means
something to GitHub (`self-hosted`, `linux`, `macOS`, `windows`, `ARM64`, `ARM`,
`X64`) or to Running Man (`docker-container`, `tart-vm`). You can rename a host
at any time on its card. Its label can be changed only while that host is
drained, because runners that are registered keep the labels they were
registered with. The same holds for its [extra labels](#extra-labels-several-hosts-under-one-label).

## Update a host's worker from the dashboard

*From 0.12.0. Not yet run on a real host: see the acceptance report of
`specs/009-host-setup`.*

The Hosts list shows each worker's version, with **behind** beside it when it is older than your
server. Open the host: under **Worker** there is **Update to <your server's version>**.

**What happens when you press it.** Nothing happens unless someone presses it: a newer server
updates no host by itself. Your server then tells that host's worker two things, the version and
the checksum of its worker at that version, and nothing else. The worker fetches that version from
this project's GitHub release itself, checks it against the release's published checksums *and*
against the checksum your server stated, runs it once to see that it starts, and only then
switches to it and restarts. Your server sends no program and no address, and cannot.

**No job is ended by an update, and the host is drained and resumed for you.** If the host has
runners, the dialog names it and asks which you want:

- **Drain, update and resume** (the usual one). What then happens, in order:
  1. *Fetching, verifying.* The worker fetches the version, checks it and tries it while the host
     goes on serving. Nothing is given up yet: an update that cannot be installed (a checksum that
     does not match, a release it cannot reach) ends here and costs no runner.
  2. *Draining for an update.* Your server stops giving that host new runners and withdraws its
     idle ones. A runner with a job is told nothing, and its job finishes however long it takes.
     The host's card says "Draining for an update to 0.x.y — waiting for 1 job, for 12 min", with
     a link to the job.
  3. *Restarting.* When the host holds no runner at all, of any kind it offers, it is told to
     switch, and comes back on the new version.
  4. *Resuming.* The host is served again exactly as you had it: the same number of runners of
     each kind.
- **Update when idle**: the host goes on serving and updates only if it ever has no runner at
  all. With runners kept ready that may never come; the waiting update offers **Drain, then
  update** to change your mind.

**This drain is not your Drain.** It is kept with the update, not in the host's capacity: your
target, **Drain** and **Resume** are not used for it and not changed by it. A host you had drained
or stopped before the update is still drained or stopped after it. If you change the capacity while
the update runs, what you set is what is served afterwards.

**How long it waits, and how to cancel.** There is no time limit on waiting for jobs: a job is
never ended for an update, and a limit could only cancel the update of exactly the hosts whose
jobs are long. The card shows the wait, and after 30 minutes the home page's "needs a look" strip
says it too. **Cancel the update and resume now** ends it at once: the host is given runners again
as before, and nothing was installed. You can cancel until the host has been told to switch (the
cancellation is kept in the database: a server restarted in between still tells the worker to drop
what it fetched). After that the dashboard says it is too late: the host either comes back on the
new version (**done**) or puts the previous version back by itself and says why. Either way it is
served again as before.

**If something interrupts it:**

| What happens | What the dashboard shows | What to do |
| --- | --- | --- |
| The server restarts, at any point | The same state as before: the update, its drain and its turn are in the database. The time the server was not running is not counted as a host's silence: each 15-minute limit below starts again when the server does, so a host is given up on only after the running server has not heard of it for the whole 15 minutes. Until the host's first contact with the restarted server its card says "not in contact since…" with that later time | Nothing. An update of all hosts goes on where it was |
| The host goes out of contact while it fetches | "failed" after 15 minutes; it was never drained | Ask again when it is back |
| The host goes out of contact while it is drained | At once: "not in contact since…, cancelled at…", also on the home page. After 15 minutes the update is cancelled, and the next host's update no longer waits for this one. An update of all hosts stops there and names the host | Nothing for the host: when it returns it is served as before. **Cancel** does the same sooner. Start "update all" again for the rest |
| The host is updated, or its update ended, and it goes out of contact before it has a runner again | The next host is no longer kept waiting for it. An update of all hosts stops there and says so | Nothing for the host: it is served as you asked when it returns. Start "update all" again for the rest |
| The host does not come back after it was told to switch | "did not come back" in red after 15 minutes, with what to look at on the machine. Nothing is started on it meanwhile | Look at the machine; **Stop waiting for it** serves it again on whatever version it reports |
| The worker restarts in the middle, or what it fetched is removed on the machine | The worker is told to fetch the version again, once, and the card says so. A host that was already drained **stays drained** meanwhile, so the drain is not wasted. If it cannot be fetched again within 15 minutes, or is gone a second time: "failed", with the cause, and the host is served as before. Nothing was switched | Nothing; ask again if it failed |
| The host is updated on the machine while its update here waits | "done: found on that version; the server installed nothing" | Nothing |
| The host did not come back, and is then in contact on the version it had without saying why | After a minute of that: "failed: in contact again on the version it had; its worker has not said why". It is served as before | Look at `running-man-worker update status` on the machine; ask again |
| The host is drained and in contact, and does not switch | The card says why: the jobs it waits for, "cannot read what this host holds: <kind>" (it is not switched on a guess), or "the worker is not ready" | Usually nothing. For a kind that cannot be read, look at that kind on the host |
| The new version does not hold | "put back", with the cause; the previous version runs | Nothing; the host is served as before |
| The switch fails on the machine before the new worker was ever started | "failed: the host could not switch to the new version … Nothing was switched and nothing was put back; the host serves on the version it had". It is not shown as "put back": the host never left its version. (A server older than this reads the same answer as "put back: the new worker did not start") | Ask again; if it fails the same way, look at the worker's log on the machine |
| The host's worker is newer than your server, and its release sets a version floor above your server's version | **Update** with "go back" is refused at once: "…is the lowest version a host may be moved to, set by a release that fixes a vulnerability in the worker". Nothing is asked of the host | Update your server to that version or later instead |

**One host at a time.** Two hosts are never drained for an update at once, however the updates
were started. A second host is fetched and verified, and then goes on serving ("waits its turn")
until the first is back **and has a runner again**. If the first is back and no runner can be
started on it (say GitHub is not answering), the home page says so after 10 minutes, and **Go on
without waiting** lets the next host begin. The same is said, and offered, when the first host's
update failed or was cancelled and no runner comes back. A host that goes out of contact after its
update ended is not waited for at all.

**What a drained host reads as.** Each kind of runner on it reads **updating** ("Draining for an
update of this host's worker…", then "…is restarting on…"), not "starting" and not your Drain. In
the availability card the host "cannot take a job now — draining for an update of its worker", not
"every runner is busy".

**If it does not come back within 15 minutes** the host says so in red, with what to look at on
the machine (`running-man-worker update status`, and the service's status). Nothing is started on
it while it is waited for. The previous version is still on the machine, and the worker puts it
back by itself when the new one does not start or does not reach your server. **Stop waiting for
it** records the update as failed and serves the host again on whatever version it then reports.

**Update all that are behind** (beside "Pair a runner host") first shows what it would do: the
hosts in order, idle ones first, and the ones it leaves out with the reason. It then takes one
host at a time, draining each for its update and resuming it, and begins the next only when the
one before is back and has a runner again. If one fails, does not come back, or is lost from
contact, the run stops there, names that host, and leaves the rest as they are; it can be started
again. While it runs, its banner says which host it is at and what it waits for, and offers **Go
on without waiting** whenever that is a host whose update has ended.

**From the machine instead.** `running-man-worker update --drain` on the host asks your server for
this same operation, for that host: [Linux guide](./linux-worker.md#update). It appears on the
host's card like one started here, marked "asked on the machine itself", and is cancelled the same
way. A host may ask for this three times in an hour; after that it is refused until the hour is
over, and an operator can still start it here.

**A host with more than one kind of runner** (containers and engine runners, say) is drained of
all of them: the worker restarts for an update, so every kind is waited for. A runner that outlives
a worker restart, such as a sandbox, is still a runner of that host and is waited for like any
other; no kind is exempt today. That includes a Mac's macOS guests: a guest with a job is waited
for, and a **test guest** that the worker is making, which your server does not list, is waited for
by the worker itself: it answers that the host holds something, and is asked again half a minute
later until it does not.

**A host that cannot be updated from here says why, with the one line to run on it:**

| The host says | Run on the machine |
| --- | --- |
| "too old to be updated from here" (a worker before 0.8.0 has no update command) | the setup line shown; it keeps the pairing |
| "does not take the instruction from the dashboard yet": every worker that has the `update` command and does not say that it takes the instruction, which is 0.8.0 up to 0.11.1 (0.11.1 included). Your server cannot drain and resume such a host for the update either, and the card says so: drain it yourself first, and resume it afterwards | `running-man-worker update --to <version>`, **as the account the worker runs as** (on Linux `sudo -u <that account>` before it; the setup command calls it `running-man` unless you chose otherwise). Such a worker does not say which account that is, so the dashboard does not guess. Once, and after that it can be updated from here |
| it was installed by hand, or its service is not the one setup installs | the setup line: it moves the host to the managed install and keeps the pairing |
| the worker may not replace its own program | the `sudo chown -R <account>: <directory>` line shown. What a host reports is put into that line only when it is the directory setup installs into (`/opt/running-man` on Linux, `~/Library/Application Support/running-man` on a Mac) and an ordinary account name; for anything else, or where it reports neither, the host shows no command and says to give the directory it is installed in to the account the worker runs as. The worker is given no administrator rights and asks for none |
| this server has no checksums (it was not built from a release) | `running-man-worker update --to <version>` |

A host that runs a **newer** version than your server is not touched by "update all"; its own
button reads "Take back to", asks again, and only then tells the worker that an older version is
meant. A worker refuses an older version otherwise.

Who asked for which update, and how it ended, is kept with the host and is in its evidence export
(the operator's name replaced, as everywhere in an export).

## Labels: how a workflow asks for a host

Every runner carries five labels, and after them its host's
[extra labels](#extra-labels-several-hosts-under-one-label), if you gave it any:

| # | Label | From |
| --- | --- | --- |
| 1 | `self-hosted` | always |
| 2 | `linux` | the operating system the runner runs, as measured |
| 3 | `ARM64` or `X64` | the architecture, as measured |
| 4 | `docker-container` | how it is run |
| 5 | the host's label | what you chose when pairing |

A job goes to a runner that carries **every** label the job names:

| To run on | `runs-on` |
| --- | --- |
| one named host | `[self-hosted, <that host's label>]` |
| any host that has an extra label | `[self-hosted, <extra label>]` — whichever of them has an idle runner |
| Linux ARM64, on any host that offers it | `[self-hosted, linux, ARM64]` |
| Linux x64, on any host that offers it | `[self-hosted, linux, X64]` |
| any Linux runner of yours | `[self-hosted, linux]` — only for a job that does not care about the architecture |
| what 0.5.0 documented | `[self-hosted, linux, ARM64, <label>]` — still reaches the same host |

Each host's card shows the first lines with its own labels filled in. The
proof workflows: [ARM64](./proof-workflow/running-man-arm64.yml),
[x64](./proof-workflow/running-man-x64.yml),
[any host](./proof-workflow/running-man-any.yml).

**When several idle runners carry every label a job names, GitHub chooses among
them. Running Man does not choose, and does not predict.** How GitHub chooses has
not yet been observed with this product: do not rely on an order, a rotation or
a preference. If a job must run on a particular host, name that host's label.

`[self-hosted]` alone matches every self-hosted runner of the repository,
including ones Running Man did not start. Do not use it.

## Extra labels: several hosts under one label

A host's own label names that host alone. To have **two or more hosts serve the
same label** — a Mac and a Linux server in the lab both taking the jobs of
`runs-on: [self-hosted, team-ci]` — give each of them the same **extra label**:

For a host you are about to pair, type them in the pairing dialog (from 0.6.1):
the same rules and the same messages apply as on a card, they are checked again
when the host pairs, and the dialog shows them with the command. For a host that
is already paired:

1. **Drain** the host and wait until nothing of it is left. A newly paired host
   that was never started is already drained.
2. On its card choose **Rename or relabel** and type the label under **Extra
   labels** (several are separated by spaces; up to 8 per host). Save.
3. Do the same on every other host that should serve the label.
4. **Resume** the hosts. From now on each runner is registered with its five
   labels and the extra ones, and each card shows the line
   `Any host with team-ci: runs-on: [self-hosted, team-ci]`.

A job that asks for `[self-hosted, team-ci]` is then taken by whichever of those
hosts has an idle runner; two such jobs at once run one on each when each has an
idle runner. Drain one host and the others go on serving the label. As always,
GitHub chooses among the idle runners that qualify; Running Man does not.

**Hosts of different architectures under one label.** A Mac measures ARM64; a
typical Linux server measures x64. If both have the extra label, GitHub gives a
job that names only that label to **any** idle runner with it, of **either**
architecture. The cards of both hosts say so in a warning. Such a job must not
depend on the architecture: no downloaded binary for one architecture, no cache
keyed without it, no image built for one platform. A job that does depend on it
should either name the architecture too —

```yaml
runs-on: [self-hosted, team-ci, X64]
```

— or check it in its first step and fail clearly:

```yaml
- run: test "$RUNNER_ARCH" = ARM64 || { echo "needs ARM64, got $RUNNER_ARCH"; exit 1; }
```

What an extra label may be: 1–64 letters, digits, `.`, `_` or `-`, starting with
a letter or digit. It is refused when it is a label Running Man assigns itself
(`self-hosted`, `linux`, `macOS`, `windows`, `ARM64`, `ARM`, `X64`,
`docker-container`, `tart-vm`), a name of GitHub's own runners (`ubuntu-…`,
`macos-…`, `windows-…`), a label of one of your cloud destinations, or **any
host's own label** — so that `[self-hosted, <a host's label>]` always means that
host and no other. For the same reason a host's own label cannot be a label that
some host has as an extra one. A host that is given a new own label may keep the
old one as an extra label in the same change, so workflows that name the old
one still reach it.

The cloud switch understands extra labels: a variable value or a workflow
fallback such as `["self-hosted","team-ci"]` counts as your own runners, and a
queued job that names an extra label is listed with the hosts that could take it
rather than as "no host offers this". In redacted exports extra labels are
withheld like a host's own label, unless you ask for labels.

**Not yet tried against GitHub**: that a job naming a shared extra label is
served as described is shown against stand-ins only (checks A-20 to A-23 of the
[acceptance report](../specs/008-runner-host-pool/evidence/acceptance-report-a.md)).

**When no host offers what a job names**, the job waits in GitHub's queue.
The dashboard lists it under jobs waiting, as asked for something no host
offers, with **No host offers this: what it means** below the list.
Running Man cannot serve it and cannot move it; change the workflow, or pair a
host that offers it.

## A host with more than one kind of runner

A host may offer several kinds of runner at once. Each kind (an *offering*: the
operating system the job sees, the architecture, and how the runner is run) is
measured by the worker on the machine, and each has its own card inside the
host's card: its own number to keep ready, Start, Drain and Resume, its own
state and its own reason when it is held. A Linux host has one kind; an
Apple Silicon Mac can have up to three: its containers, its engine runners
(below, and [engine-runners.md](./engine-runners.md)) and, once its owner
turns them on, macOS jobs in virtual machines
([macos-jobs.md](./macos-jobs.md) — built, and not yet run on a real Mac).
The rules here hold for any number of kinds, and are tested with a stand-in
second kind as well.

- **One maximum, shared.** The host's maximum (`running-man-worker limit <n>`)
  bounds all its kinds together: the numbers you ask for may not add up to more.
  Asking for more is refused, and the refusal says how many the other kinds
  have. Nothing is divided in advance: a kind you have not started takes
  nothing from the others.
- **When the maximum is lowered** on the host, the kind whose number you
  changed most recently gives way first, one at a time, and none is lowered
  below one. If even one each is too many, the kinds are served in the order
  you first set them and the rest wait, saying that the host "allows N in all,
  and its other offerings have the rest". Raising the maximum raises nothing.
- **A kind may have a maximum of its own**, reported by the host and set
  there with `running-man-worker limit --offering <kind> <n>` — one command
  for every kind, each with its own ceiling (macOS guests: 0 to 2, because
  macOS itself runs no more; `running-man-worker limit --offering
  macos/arm64/tart-vm <n>`). It caps that kind only.
- **Drain and Resume on one kind** leave the others serving. **Drain this
  host** drains them all; **Resume this host** resumes those you had started
  and that can be started now.
- **A hold is one kind's.** An image that fails its check, a start that is
  backing off, a method that cannot place a runner: the other kinds go on. A
  container engine that is down holds the kinds that are run in a container
  and no other. Each kind is checked separately, one at a time, before its
  first start and whenever the host is reconciled with.
- **Labels.** Every runner of the host carries the host's label and extra
  labels whatever it runs, so on such a host `[self-hosted, <host label>]`
  alone can be given to any of its kinds. Name the kind as well:
  `[self-hosted, <os>, <ARCH>, <method>, <host label>]`. The card shows the
  line for each kind under "This host only". No two kinds can carry labels that
  a job could not tell apart: the operating system, architecture and method
  labels differ, and a release that would add a kind breaking that fails its
  own tests.
- **When what runs one kind cannot answer** (its container engine is stopped,
  say), only that kind is held: it says that the host cannot reach what runs
  it, nothing is started for it, and its runners are shown as they were last
  known — neither forgotten nor declared gone — until it answers again and
  they are settled. The host's other kinds go on starting, replacing and
  draining. A machine that has no container engine at all still offers and
  serves its other kind.
  A worker asked to start again for an update while one kind cannot be
  listed counts that kind's runners as it last saw them and waits; it never
  takes "cannot be listed" for "holds none". To start it again regardless,
  ending what it holds, use `running-man-worker service stop` and then
  `service start`.
- **Recovery** asks the host what is really there once, for all its kinds
  that can answer; until it has answered nothing is started for any of them. Counts, savings and
  the runner list name the kind of every runner.

A worker older than the kind it is asked for declines the start, without
taking the launch ticket; nothing is started in another way instead.

## Engine runners: a second kind on a Mac

An Apple Silicon Mac can offer a second kind of runner beside its containers: **engine runners**
(`linux/arm64/sbx-sandbox`), where a job gets a virtual machine of its own with a container engine
inside, for jobs that run `docker build` or `docker run`. They are asked for with
`runs-on: [self-hosted, linux-sandbox, ARM64]`, or on one host with
`runs-on: [self-hosted, <host label>-sandbox]`. An engine runner carries neither `linux` nor the
host's own or extra labels, so a job that names `linux` or a host's label is not given one. **A
job that names neither is**: `runs-on: self-hosted` and `runs-on: [self-hosted, ARM64]` match an
engine runner like any other self-hosted ARM64 runner, because GitHub gives a job to any runner
that has every label it asks for. Give every workflow at least `linux` or a host's label beside
`self-hosted`. No host's label may be `linux-sandbox`, `sbx-sandbox` or end in `-sandbox`. The kind is off until the Mac's owner turns it
on, has a maximum of its own that starts at 0, and is **held** — shown with the reason, serving
nothing — whenever one of its safety checks was not measured true. It uses Docker's `sbx` under
Docker's terms: accepted for now; not for commercial or multi-tenant use until re-read. It has not
been validated live. Everything about it: [engine-runners.md](./engine-runners.md).

## Each host on its own

Every rule of [capacity](./capacity.md) and [recovery](./recovery.md) holds for
each host separately:

- **Start, Drain, Resume and the number to keep ready** are per host (per
  offering, when a host has more than one). Draining one host leaves the others
  serving.
- **A host out of contact** stops only its own launches. When it returns it is
  asked what is really there before anything is started on it; the others are
  not held back while it is away.
- **A hold** (an image the host cannot run natively, an engine that is down, a
  failed start backing off) is that host's. The others keep launching.
- **After the server restarts**, each host is reconciled with as it reports,
  in whatever order they report.
- **Unpair** and **Revoke** act on one host. The others stay paired and serving.

Two things are the same for every host: the **repository** and the **runner
image**. They can be changed only while every host is drained; the refusal names
the hosts that are not. Until you name one, the image is the
[runner image](./runner-image.md) of the server's own release, which moves with
the server. The image must have a build for each host's
architecture: a host it has no build for is held with a reason, and the others
go on. Losing access to the repository stops every host.

An interrupted job is shown with its host and the cause. It is never re-run and
never moved to another host.

## Upgrading from 0.5.0

Nothing needs doing. The one paired Mac becomes the pool's one host with the
name and the label it had, its capacity, its runners and its history. The
upgrade writes nothing to GitHub and nothing on the Mac.

- A runner now carries five labels instead of four; the four of 0.5.0 are among
  them, so every existing workflow still reaches the same host.
- A 0.5.0 worker keeps working against a 0.6.0 server. It does not report
  offerings, so it is taken to offer the one thing it could run — Linux ARM64 in
  a container — and its card says the offering was not reported by the worker.
  Upgrade it when convenient; the dashboard shows both versions.
- The label is no longer in **Settings**: each host's label is on its card.
- **A label that is reserved from 0.6.0.** A host's own label may no longer be
  one Running Man gives to every runner of a kind (`self-hosted`, `linux`,
  `macOS`, `windows`, `ARM64`, `ARM`, `X64`, `docker-container`, `tart-vm`). If
  yours was one of these before the upgrade, it is **kept as it was**: nothing
  is renamed, because your workflows name it. From 0.6.1 the host's card says so
  with a warning. Such a host answers to every job meant for that whole kind of
  runner. When your workflows name another label, drain the host and give it a
  label of its own with **Rename or relabel**.
- The dashboard's addresses changed with it (`/api/hosts/<id>/…`); a script that
  called `/api/host` or `/api/capacity` must be updated.

## With the cloud switch

"Own runners" means every host's. A job counts as asking for your own runners
when at least one host offers every label it names. Savings are shown in total
and per host, by the record of the runner that ran each job. See
[cloud runners](./cloud-runners.md#several-hosts).
