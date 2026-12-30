# Engine runners (Docker Sandboxes on a Mac)

> **Docker's terms are accepted for now; not for commercial or multi-tenant use until re-read.**
> This kind of runner uses Docker's `sbx` program ("Docker Sandboxes"), which you use under Docker's
> terms, not Running Man's. As reported on 2026-12-29, the owner of this project read the Docker
> Subscription Service Agreement and the Platform Services terms, both dated 2026-12-09, and accepted
> them **"for now", until there are paying customers** — for the owner's own use on the owner's own
> machines. Before any commercial use or any multi-tenant use (a paying customer, a second
> organisation's jobs, a hosted offering, a public repository's jobs) the terms must be read again as
> they then stand. Until they are, do not use this kind that way. The terms can change without Running
> Man changing. Your own use is yours to judge against the terms as you read them.

> **Not validated live.** Everything in this chapter was built and tested against a scripted
> stand-in for `sbx`. What `sbx` really does is taken from one operator's report of version 0.57.0 on
> one Mac. The checks that decide whether a job may start are made on your Mac, by your worker, every
> time — and while any of them has not been measured true there, nothing is started. The by-hand
> checklist is `specs/013-engine-runners/evidence/acceptance-sbx-mac.md`; every row of it is pending.

## What it is, and when you want it

An ordinary Running Man runner is a container, hardened: no privileges, no access to a container
engine. A job in it cannot run `docker build` or `docker run`, and Running Man never mounts the
host's Docker socket into a runner or starts a privileged one to make it work.

An **engine runner** is for those jobs. Each one runs in a small virtual machine of its own — a
*sandbox* — made by `sbx`, with a container engine inside it. The job builds and runs containers
there. The sandbox is made for one runner, serves one job and is removed.

| | Container runner | Engine runner |
| --- | --- | --- |
| Offering | `linux/arm64/docker-container` | `linux/arm64/sbx-sandbox` |
| Where | any host | an Apple Silicon Mac |
| A job gets | a container | a virtual machine with its own container engine |
| `docker build` in a job | no | yes |
| Labels | `self-hosted, linux, ARM64, docker-container, <host label>, <extra labels>` | `self-hosted, linux-engine, ARM64, sbx-sandbox, <host label>-engine` |
| Maximum at once | the host's | its own, **0 until you set it** |

The server never talks to `sbx` or to any container engine. Only the worker on the Mac does.

## Routing a job to one

```yaml
jobs:
  image:
    runs-on: [self-hosted, linux-engine, ARM64]
    steps:
      - uses: actions/checkout@v4
      - run: docker build -t app .
```

- `runs-on: [self-hosted, linux-engine, ARM64]` — any host of yours that offers engine runners.
- `runs-on: [self-hosted, <host label>-engine]` — one particular host. A host labelled `rm-studio`
  registers its engine runners with `rm-studio-engine`.

An engine runner carries **neither `linux` nor the host's own label nor its extra labels**. A job
that says `runs-on: [self-hosted, linux, ARM64]`, or names a host's label, is never given an engine
runner, and a job that names `linux-engine` is never given a container. For that to hold, no host's
own or extra label may be `linux-engine`, `sbx-sandbox`, or end in `-engine`; pairing and renaming
refuse such a label.

A complete example is [`proof-workflow/running-man-engine.yml`](./proof-workflow/running-man-engine.yml).

## Before you turn it on

On the Mac, as the account the worker runs as:

1. **Install Docker Sandboxes** (`brew install docker/tap/sbx`), version 0.57.0 or later, and sign
   in: `sbx login`.
2. **Set a network policy that denies by default**: `sbx policy init deny-all`. With no policy, or
   with one that allows by default, the list of allowed names would restrict nothing, and the kind
   is held (`engine_policy_not_set`, `engine_egress_not_limited`).
   **Start the daemon** if it is not running: `sbx daemon start`. The worker asks whether it runs
   and never starts it itself — a daemon the worker started would carry the worker's environment.
3. **Turn SSH agent forwarding off**:

   ```sh
   sbx settings set ssh.agentForwardingEnabled false
   sbx daemon restart
   ```

   and leave `ssh.agentSocketPath` unset. `sbx` forwards the account's SSH agent into sandboxes
   unless this is off, and has no switch for one sandbox alone: a job could have your agent sign as
   you. **What it costs:** no sandbox of that account, your own included, can use your SSH agent
   for Git or commit signing until you set it back. If you need that, run the worker as a separate
   macOS account that has no SSH agent worth protecting, and make the settings there.
4. **Store no credential for all sandboxes.** `sbx secret ls --global` must list nothing: the tool's
   proxy would add such a credential to a job's requests. Store a credential you need for your own
   sandbox alone (`--sandbox <name>`).

**Running Man makes none of these changes for you, and never will.** The worker reads these
settings; it does not write a setting, a preset, a rule that is not scoped to one of its own
sandboxes, or a stored credential. It does not use `sudo`, and nothing here asks you to weaken a
protection of macOS.

## Turning it on

```sh
running-man-worker engine sbx enable \
  --runner-version <x.y.z> --runner-sha256 <64 hex characters>
running-man-worker limit --offering linux/arm64/sbx-sandbox 1
running-man-worker service stop && running-man-worker service start
running-man-worker check
```

- `engine sbx enable` records where `sbx` is (its absolute path, as your shell finds it — a login
  service does not search for it; `--sbx-path <file>` names it yourself; the path Homebrew gives
  you stays the same across upgrades, and what it leads to is looked at again at every check: a
  program of your account or the system's that nobody else can write), the size of a sandbox
  (`--cpus`, default 2; `--memory-mb`, default 4096) and the Actions runner to use. It prints the
  constraint on Docker's terms, what it read of the tool's settings, and what holds the kind, if
  anything does.
- `--runner-version` and `--runner-sha256` name the Actions runner each sandbox downloads: the
  version, and the SHA-256 of `actions-runner-linux-arm64-<x.y.z>.tar.gz` exactly as the runner's
  release page states it. A sandbox uses the download only if its digest is that one. This release
  does not name a version itself.
- `limit --offering linux/arm64/sbx-sandbox <0-8>` is the most engine runners at once on this Mac.
  It is **0 until you set it**, so turning the kind on starts nothing. It counts inside the host's
  own maximum (`running-man-worker limit`), never on top of it. `--clear` removes it.
- `check` then makes the test described below, with two sandboxes, and says what it found.

Then, on the dashboard, the Mac's card shows a second kind, "Linux ARM64 engine runner (Docker
Sandboxes)", with its own Start, Drain and number wanted.

Each sandbox may use up to its memory size of the Mac's memory (an idle one was reported to use
about 0.8 GB). `check` prints the sum for your maximum. It refuses nothing and does not compare the
sum with the Mac's memory or with what its container runners are given: that is yours to add up.

## Held: why nothing starts, and what to do

An engine offering is **held** whenever one of its gates was not measured true at the last check.
Held means: shown, with the reason, and no job is ever given a runner of it. The host's container
runners are not affected.

| Shown as | What it means | What you do, on the Mac |
| --- | --- | --- |
| `host_agent_forwarded` | SSH agent forwarding is on, a socket path is set, or either setting could not be read (no output is not "off") | `sbx settings set ssh.agentForwardingEnabled false`, then `sbx daemon restart`; leave `ssh.agentSocketPath` unset |
| `host_agent_reachable` | an SSH agent was reached from inside a test sandbox although forwarding is off | do not use this kind on this host; report what `check` says |
| `host_credential_injectable` | a credential is stored for all sandboxes, or the list could not be read | `sbx secret ls --global`; remove each, or store it for one sandbox |
| `separation_not_measured` | the test did not prove anything — its control did not arrive before or again after, an answer from inside a sandbox could not be read, the listener could not have received a test — or the last test is older than fifteen minutes | `running-man-worker check` says which step did not succeed |
| `separation_failed` | data sent from inside a test sandbox arrived where it must not | do not use this kind on this host; report it |
| `engine_tool_missing`, `engine_tool_too_old`, `engine_tool_not_usable` | `sbx` is not where it was recorded (or is not a program only you can change), is too old, or what it prints cannot be read | install or update it, `sbx diagnose`, then `running-man-worker engine sbx enable` |
| `engine_daemon_down` | the Docker Sandboxes daemon is not running for the worker's account | `sbx daemon start` — the worker never starts it for you |
| `engine_sign_in_needed` | `sbx` is not signed in | `sbx login` |
| `engine_policy_not_set` | no network policy is set, or it could not be read | `sbx policy init deny-all` |
| `engine_egress_not_limited` | the policy does not deny by default, or a name on no list answered from a test sandbox, or that could not be measured | `sbx policy ls`; it must be the preset `sbx policy init deny-all` sets |
| `virtualisation_unavailable` | the account cannot use hardware virtualisation | `sbx diagnose` |
| `template_missing` | no Actions runner is named | `engine sbx enable --runner-version … --runner-sha256 …` |
| `inner_engine_missing`, `host_engine_reachable`, `host_path_mounted`, `secret_channel_unavailable` | found by the test in a sandbox | `running-man-worker check` says what was seen |
| `launches_failing` | three launches of an engine runner in a row failed on this host | `running-man-worker service logs` says what the last one met; then `running-man-worker check` |
| `label_collision` | a host — any host — carries `linux-engine`, `sbx-sandbox`, `proxmox-vm` or a label ending in `-engine`: its ordinary runners would be given jobs that ask for an engine runner. Held on every host until it is gone | drain the host that is named, then edit it: take the label out of its extra labels, or give it another label of its own |

The dashboard and `running-man-worker check` give the reason and the command in full. After you
change something, `running-man-worker check` measures again at once; otherwise the worker reads the
settings again about every 30 seconds, and the server asks for a whole new check of the kind
every 5 minutes, held or not: a job is started only on a test that is less than fifteen minutes
old, and the settings and the network policy are read again at the launch itself. Beside a reason
the dashboard shows only fixed sentences; what a tool actually printed, and paths of your Mac, stay
in the worker's log on the Mac (`running-man-worker service logs`) and in `check`'s output.
A hold is also noticed *between* checks: if you turn forwarding back on while the
kind is serving, the next report holds it, and a runner that was about to start is refused before
anything is registered at GitHub. A job that is already running is not stopped by that.

## What is measured, and what is not

At every check the worker makes two test sandboxes and removes them again. `sbx` answers every
network connection a sandbox opens, including to destinations it blocks, so "the connection opened"
proves nothing. The test therefore sends **data**:

- a value that **must arrive** at a listener the worker opened for the purpose (the control) —
  sent first, and sent again last;
- values that **must not arrive**: at a port of the Mac's loopback address that no rule allows, at
  the port that only the *other* test sandbox was allowed, and at a listener inside the other test
  sandbox; and
- two more, at the Mac's own network address with and without a proxy. No control can be sent to
  that address, so nothing arriving there proves nothing; these two can only show that data *did*
  cross.

Only when the control arrived both times and none of the others did is a job said to be kept
apart — and "did not arrive" counts only while the listener could have received it: one that was
closed, or kept busy by something else, says "cannot tell". If a control does not arrive, or a
listener cannot tell, nothing was proved, the finding reads **not measured**, and the kind is held.

The dashboard shows each finding as one of three values — not reached, reached, not measured — and
never rounds "not measured" up.

**Not measured, and said so:**

- **Your local network.** The worker has nothing listening on your other machines, so it cannot
  tell whether a job can reach them. It is shown as "not measured", never as "not reached". Treat a
  job as able to reach what the tool's policy allows.
- **Whether a job survives a restart of the worker.** A sandbox left by an earlier worker is found
  again by its name and kept while its runner is alive, but that a job comes through a restart has
  not been observed on a Mac.
- **Sleep.** What a sleeping Mac does to a sandbox and its job has not been observed.
- **How long a sign-in lasts** for a service that nobody logs in to.

## What a job may connect to

A job's sandbox may connect only to the names on its allow list: GitHub, GitHub's Actions service
and its log storage. Everything else is blocked by the tool. That includes the registries a build
pulls from. The runner itself is downloaded before the list is applied, while the sandbox may reach
only `github.com` and `release-assets.githubusercontent.com` — two names that are on a job's list
anyway.

```sh
running-man-worker engine allow --list          # every name, and where it comes from
running-man-worker engine allow registry-1.docker.io
running-man-worker engine blocked               # what the last jobs were not allowed to reach
```

`engine allow` takes whole names only: it refuses anything with a `*`, `localhost`, names of the
Mac itself and addresses. A rule is always scoped to one sandbox of the worker's own: the worker
never adds a rule that applies to your other sandboxes.

**A job can pass and have no log.** If GitHub starts storing logs under a name that is not on the
list, the tool blocks the upload, the job still succeeds, and its log is missing. The dashboard
says so on the kind's row — "connections to GitHub's log storage were blocked in the last jobs. A
job's log may be missing." — and `engine blocked` names what was blocked, so that you can allow it.

## What a runner's record says

The record of an engine runner shows "Launcher ended with …" instead of an exit code. `sbx` can end
with 0 when the runner was refused or the job failed, so nothing in Running Man reads a result from
it. Whether the job passed is what GitHub says, shown as the job's result.

## Each job's sandbox

- One sandbox per runner, named `rm-<mark of this host>-<runner id>`, removed when its runner has
  ended. The worker touches only sandboxes with its own mark; your own are never listed, stopped or
  removed by it.
- `sbx` shares a folder of the Mac with every sandbox it makes. The worker gives it one made for
  that runner alone: new, empty, readable only by the worker's account, inside the worker's own
  state directory, and deleted with the sandbox. It is refused if it already exists, is not empty,
  is a link, or is not the account's own. Nothing else of the Mac is shared.
- The one-job configuration from GitHub is handed to the sandbox on standard input, once. On the
  Mac it is never an argument, an environment variable, a file or a line in a log. **Inside the
  sandbox** the launcher reads it and exports it to the runner's own process as
  `ACTIONS_RUNNER_INPUT_JITCONFIG` — that is how the runner takes it. Whether the runner then keeps
  it out of the environment of a job's steps has not been observed by Running Man; the
  configuration is for one job and is spent once the runner has registered.
- The worker runs `sbx` only in the exact forms it builds itself — reading the installation, making
  one sandbox in one fixed shape, running one of its own fixed scripts in it, allowing a name for
  that sandbox, removing it — and only for sandboxes that carry this host's mark. Any other form is
  refused in code before a process is started.
- `SSH_AUTH_SOCK`, `GH_TOKEN` and `GITHUB_TOKEN` are removed from the environment of every `sbx`
  command the worker runs.

## Turning it off, and removing the worker

Drain the kind on the dashboard, wait until no runner of it is left, then:

```sh
running-man-worker engine disable sbx
```

It refuses while a sandbox of this host is still there, and while it cannot list the sandboxes at
all: a list that cannot be read is not an empty one. It changes nothing of Docker Sandboxes
itself: settings you changed stay as you set them.

`running-man-worker remove` deletes the worker's files, the folders above among them, but does not
yet look for sandboxes. Run `engine disable sbx` first.
