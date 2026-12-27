# Runner hosts

A **runner host** is a machine that runs your runners. Running Man manages
whatever has registered with it: any number of hosts (up to 16), each paired by
a signed-in operator with a one-time command. Nothing can register by itself.

Each host has a name, a label of its own, a maximum set on the host, and a set
of **offerings** its worker measured: what kind of runner it can run.

> Not yet accepted on real machines: see the
> [acceptance report](../specs/008-runner-host-pool/evidence/acceptance-report-a.md).
> Every live check in it is still pending.

## What a host can be

| Machine | Worker | Offers |
| --- | --- | --- |
| Apple Silicon Mac with a local container engine | [Mac worker](./mac-worker.md) | Linux ARM64 runners in a container |
| Linux on ARM64 with Docker | [Linux worker](./linux-worker.md) | Linux ARM64 runners in a container |
| Linux on x86-64 with Docker | [Linux worker](./linux-worker.md) | Linux x64 runners in a container |

The limits:

- **A remote Linux machine needs the Linux worker installed on it.** The server
  never reaches into a machine and never talks to a container engine.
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
   `running-man-<n>`).
2. Run the command it shows, once, on that machine. It expires after 10 minutes
   and works one time. Asking for another command makes the previous one stop
   working.
3. Run `running-man-worker check`, then `running-man-worker run` (or install the
   service: [Mac](./mac-worker.md#run-as-a-login-service),
   [Linux](./linux-worker.md#run-it-under-systemd)).

The host appears on the dashboard with what it measured. Hosts that are already
paired are not touched by this.

A name or a label that another host has is refused, and so is a label that means
something to GitHub (`self-hosted`, `linux`, `macOS`, `windows`, `ARM64`, `ARM`,
`X64`) or to Running Man (`docker-container`, `tart-vm`). You can rename a host
at any time on its card. Its label can be changed only while that host is
drained, because runners that are registered keep the labels they were
registered with.

## Labels: how a workflow asks for a host

Every runner carries exactly five labels:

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
| Linux ARM64, on any host that offers it | `[self-hosted, linux, ARM64]` |
| Linux x64, on any host that offers it | `[self-hosted, linux, X64]` |
| any Linux runner of yours | `[self-hosted, linux]` — only for a job that does not care about the architecture |
| what 0.5.0 documented | `[self-hosted, linux, ARM64, <label>]` — still reaches the same host |

Each host's card shows the first two lines with its own labels filled in. The
proof workflows: [ARM64](./proof-workflow/running-man-arm64.yml),
[x64](./proof-workflow/running-man-x64.yml),
[any host](./proof-workflow/running-man-any.yml).

**When several idle runners carry every label a job names, GitHub chooses among
them. Running Man does not choose, and does not predict.** How GitHub chooses has
not yet been observed with this product: do not rely on an order, a rotation or
a preference. If a job must run on a particular host, name that host's label.

`[self-hosted]` alone matches every self-hosted runner of the repository,
including ones Running Man did not start. Do not use it.

**When no host offers what a job names**, the job waits in GitHub's queue.
The dashboard lists it under jobs waiting, marked **No host offers this**.
Running Man cannot serve it and cannot move it; change the workflow, or pair a
host that offers it.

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
the hosts that are not. The image must have a build for each host's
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
- The dashboard's addresses changed with it (`/api/hosts/<id>/…`); a script that
  called `/api/host` or `/api/capacity` must be updated.

## With the cloud switch

"Own runners" means every host's. A job counts as asking for your own runners
when at least one host offers every label it names. Savings are shown in total
and per host, by the record of the runner that ran each job. See
[cloud runners](./cloud-runners.md#several-hosts).
