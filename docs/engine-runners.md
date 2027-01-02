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

> **Experimental. Not validated live.** Everything in this chapter was built and tested against a
> scripted stand-in for `sbx`. What `sbx` really does is taken from one operator's reports of version
> 0.57.0 on one Mac. There, on 0.15.1, real jobs were reported to run to their end and pass in a
> sandbox (2027-01-01 and 02) — reported, and not observed by this project. On 0.15.2 two more
> were reported to pass with their logs visible (2027-01-02), reported likewise. The checks that decide
> whether a job may start are made on your Mac, by your worker, every time — and while any of them
> has not been measured true there, nothing is started. The by-hand checklist is
> `specs/013-engine-runners/evidence/acceptance-sbx-mac.md`: no row of it is accepted; the rows a
> report answers say so, and the rest of each, and every other row, is pending.

## What it is, and when you want it

An ordinary Running Man runner is a container, hardened: no privileges, no access to a container
engine. A job in it cannot run `docker build` or `docker run`, and Running Man never mounts the
host's Docker socket into a runner or starts a privileged one to make it work.

**So a job that builds container images needs this kind, and today only an Apple Silicon Mac
offers it.** No Linux host does yet: the planned kinds there are issues, not features
([which kind such a job needs](./operator-guide.md#jobs-that-need-a-container-engine)).

An **engine runner** is for those jobs. Each one runs in a small virtual machine of its own — a
*sandbox* — made by `sbx`, with a container engine inside it. The job builds and runs containers
there. The sandbox is made for one runner, serves one job and is removed.

| | Container runner | Engine runner |
| --- | --- | --- |
| Offering | `linux/arm64/docker-container` | `linux/arm64/sbx-sandbox` |
| Where | any host | an Apple Silicon Mac |
| A job gets | a container | a virtual machine with its own container engine |
| `docker build` in a job | no | yes |
| Labels | `self-hosted, linux, ARM64, docker-container, <host label>, <extra labels>` | `self-hosted, linux-sandbox, ARM64, sbx-sandbox, <host label>-sandbox` |
| Maximum at once | the host's | its own, **0 until you set it** |

The server never talks to `sbx`, to any container engine or to a hypervisor. Only the worker on the Mac does.

**What a job gets in there**, as reported by the operator from a workflow that probes the engine
inside a sandbox (2027-01-02, `sbx` 0.57.0; not verified by us): `runc`, cgroup v2 with a private
cgroup namespace, seccomp and no-new-privileges in a container, and memory limits that work as set —
a container over its `--memory` is killed (`OOMKilled`, in under a second), and its `memory.max`
reads what was asked for. A container with no network, a read-only root, every capability dropped,
a limit of processes and another user runs; an image is built offline and runs. **One thing is not
as on an ordinary Docker host: the sandbox's engine does not enforce a swap limit.** With
`--memory 64m --memory-swap 64m` a container's `memory.swap.max` reads `max`, not `0`, and
`docker info` warns "No swap limit support". The sandbox has no swap at all (`/proc/swaps` is
empty), so nothing is swapped and the memory limit is the whole limit; but **a job that asserts
that `memory.swap.max` is `0` fails there**. Nothing in Running Man sets or changes this.

## Routing a job to one

```yaml
jobs:
  image:
    runs-on: [self-hosted, linux-sandbox, ARM64]
    steps:
      - uses: actions/checkout@v4
      - run: docker build -t app .
```

- `runs-on: [self-hosted, linux-sandbox, ARM64]` — any host of yours that offers engine runners.
- `runs-on: [self-hosted, <host label>-sandbox]` — one particular host. A host labelled `rm-studio`
  registers its engine runners with `rm-studio-sandbox`.

`linux-sandbox` names the **kind** — a throwaway machine with a container engine of its own — and
not the tool that makes it: a host that makes such machines another way would register its runners
with the same label, so a workflow does not change with the host. A host whose own label with
`-sandbox` would be longer than 64 characters, or would be `sbx-sandbox` itself (a host labelled
`sbx`), gets no label of its own for this kind: its engine runners can be asked for by the kind only.

An engine runner carries **neither `linux` nor the host's own label nor its extra labels**. A job
that says `runs-on: [self-hosted, linux, ARM64]`, or names a host's label, is not given an engine
runner, and a job that names `linux-sandbox` is not given one of Running Man's containers. For that
to hold, no host's own or extra label may be `linux-sandbox`, `sbx-sandbox`, or end in `-sandbox`;
pairing and renaming refuse such a label.

Two things this does **not** cover:

- **A job that asks for less.** `runs-on: self-hosted` and `runs-on: [self-hosted, ARM64]` name
  nothing an engine runner lacks, so GitHub may give such a job to an engine runner (or to any
  other self-hosted ARM64 runner). Give every workflow `linux` or a host's label beside
  `self-hosted`, and `linux-sandbox` only where an engine runner is meant.
- **Runners that are not Running Man's.** A self-hosted runner somebody registered by hand with the
  label `linux-sandbox` is given these jobs too. Running Man keeps the label apart among its own
  runners only.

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
   The setting takes effect only when the daemon restarts, so its value alone does not show what
   the running daemon does. The worker therefore treats it as necessary and not as proof: at every
   check it also looks, from inside a test sandbox, for an agent's variable or socket, and holds
   the kind if it finds one. Keep `SBX_SSH_AGENT_SOCK` out of the environment the worker is
   started with: the tool knows that name, nothing documents it, and the kind is held while it is
   set. (On the Mac this was tried on, forwarding was never seen to work at all, on or off. So
   what the worker does besides — removing `SSH_AUTH_SOCK` from every `sbx` command it runs — is
   cheap and stays, and is not known to be a second line of defence.)
4. **Store no credential in the tool.** `sbx secret ls --global` and `sbx secret ls` must list
   nothing: the tool's proxy would add a stored credential to a job's requests. For now that
   includes a credential stored for one sandbox of your own: the tool's list was only ever seen
   empty, so this release cannot tell the two kinds apart and holds on either.

**Running Man makes none of these changes for you, and never will.** The worker reads these
settings; it does not write a setting, a preset, a rule that is not scoped to one of its own
sandboxes, or a stored credential. It does not use `sudo`, and nothing here asks you to weaken a
protection of macOS.

## Turning it on

```sh
running-man-worker engine sbx enable --runner-sha256 <64 hex characters>
running-man-worker engine sbx template        # once: saves the runner as a template (about a minute)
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
- `--runner-sha256` is the SHA-256 of `actions-runner-linux-arm64-<x.y.z>.tar.gz` exactly as the
  runner's release page states it; `--runner-version <x.y.z>` names another version than 2.339.1,
  the one this was reported to work with. **The digest is always yours to give**: this release
  pins none. The download is used only if its digest is that one.
- `engine sbx template` saves a template with that runner inside: it makes one sandbox of its own,
  downloads and verifies the runner there, takes the two download rules away again, stops the
  sandbox, saves it as `running-man-runner:<x.y.z>` and removes the sandbox. From then on every
  sandbox is made from the template in about two seconds (as reported) and **the worker downloads
  nothing into it**. `engine sbx template --remove` goes back and removes the
  template, with `sbx template rm <name> --force` — and nothing else. The tool lists an image of its own beside
  yours, `sandbox-kit-assembled` under a tag of its own choosing: it was reported (2027-01-01) to be the tool's cache of the stock image a sandbox is made from, which comes back whenever a sandbox is made. **The worker never removes it**, whenever it appeared: it removes only a template it saved itself. `--remove` says how many such images the tool lists; `check` counts them and never judges them. **Each rebuild of the template was reported (2027-01-02) to leave one more of them** — five on one Mac after five. They are the tool's, they take disk, and nothing of Running Man needs an old one: you may remove them by hand with the tool's own command if you wish. The tool's help was reported (2027-01-02, `sbx` 0.57.0; not verified by us) to give `sbx template rm TAG|DIGEST|ID`, which removes one image, and `sbx template prune --dry-run`, which only previews; nobody has reported either run on such an image — `sbx template rm <repository:tag> --force` was reported to work for the worker's own template only. **Do not run `sbx template prune --all` on a host that serves this kind**: its help says that it also removes unused tagged images, including saved templates, and that could take the worker's own template. Later the same day one such image was left of the five, with the template's own image id; the worker's log shows no removal, and what removed the other four is not known (issue #330).
  **If the command fails after it made its sandbox, it removes that sandbox, and says what is left.** It lists the tool's images before it makes anything and again afterwards. An image of the tool's own that is new is named and left in place; anything else that is new is named and left to you, with the command to remove it; a list that cannot be read is said to be unread, never taken for empty. Where a step failed on an answer of the tool's, the command prints the exact `sbx` command, its exit status and what it printed — shortened in the middle if it is long, never at the front — and asks you to report it: several of these steps (`sbx template save`, how the list shows a saved template) have never been seen by this project.
  The template is looked for in `sbx template ls` as `running-man-runner` or `docker.io/library/running-man-runner` with exactly its tag, and is used only while it has the id and digest it was saved with. If a save succeeds and the list does not show it there — how the tool lists a saved template was never reported — the command says exactly that, records nothing, and prints what is new in the list for you to remove. A template
  is used only with the runner it was saved with: record another runner with `enable` and the
  template goes out of use (the command says so) until you save one again. `engine sbx template`
  refuses while the tool already holds a template of that name, and says which of two cases it is.
  Recorded on this host: it is the one in use. **Not recorded on this host** — a template of the
  worker's name that it did not see saved, as `engine disable sbx` left one behind through 0.15.0:
  the worker cannot know what is in it, so it never takes it over. In both cases
  `engine sbx template --replace` removes that one name (`sbx template rm <name> --force`, and the
  list read again to see it gone) and saves a fresh one; `--remove` removes a template of that name
  that is not recorded as well, and says that it was not recorded. Neither touches a
  `sandbox-kit-assembled` image — the tool was reported (2027-01-01) to list a second one, with the
  template's own id, once a sandbox was made from the template: it is the tool's, and is counted
  only. No `sbx` command has to be typed by hand for any of this. Without a template each sandbox downloads and verifies the runner
  itself before anything is registered at GitHub.
- `--empty-folder` and `--wildcards none` bring back two earlier variants: a sandbox that is given
  an empty folder of its own, and an allow list written out name by name — with no pattern at
  all, GitHub's storage as 140 exact names, which **can go stale**
  ([below](#what-a-job-may-connect-to)).
- `limit --offering linux/arm64/sbx-sandbox <0-8>` is the most engine runners at once on this Mac.
  It is **0 until you set it**, so turning the kind on starts nothing. It counts inside the host's
  own maximum (`running-man-worker limit`), never on top of it. `--clear` removes it.
- `check` then makes the full check described below, with stand-in sandboxes (one; two where your
  maximum for the kind is above 1), and says what it found.

Then, on the dashboard, the Mac's card shows a second kind, "Linux ARM64 engine runner (Docker
Sandboxes)", with its own Start, Drain and number wanted.

Each sandbox may use up to its memory size of the Mac's memory (an idle one was reported to use
about 0.8 GB). `check` prints the sum for your maximum. It refuses nothing and does not compare the
sum with the Mac's memory or with what its container runners are given: that is yours to add up.

## Held: why nothing starts, and what to do

An engine offering is **held** whenever one of its gates was not measured true: at the last full
check, in what the worker reads of the tool every minute, or in a sandbox it made for a job. Held means: shown, with the reason, and no job is ever given a runner of it. The host's container
runners are not affected.

| Shown as | What it means | What you do, on the Mac |
| --- | --- | --- |
| `host_agent_forwarded` | SSH agent forwarding is on, a socket path is set, `SBX_SSH_AGENT_SOCK` is in the worker's environment, or a setting could not be read (no output is not "off") | `sbx settings set ssh.agentForwardingEnabled false`, then `sbx daemon restart`; leave `ssh.agentSocketPath` unset |
| `host_agent_reachable` | inside a sandbox under test the agent's variable was set, or a socket was found whose name looks like an agent's, or one that answers as an agent — on any filesystem of the sandbox, `/run`, `/tmp` and `/dev/shm` included | do not use this kind on this host; report what `check` says |
| `host_credential_injectable` | a credential is stored in the tool — for all sandboxes or for one, which this release cannot tell apart yet — or the list could not be read | `sbx secret ls --global` and `sbx secret ls`; remove each |
| `separation_not_measured` | the test did not prove anything — its control did not arrive before or again after, an answer from inside a sandbox could not be read, the listener could not have received a test, no program to listen with was found inside a test sandbox of a full check or its own address could not be read there, the rule a sandbox was given for one port of this Mac during its test could not be seen to be taken away again (or a test sandbox is still there), or the runner program in a sandbox is not ARM64's | `running-man-worker check` says which step did not succeed |
| `separation_failed` | data sent from inside a sandbox under test arrived where it must not | do not use this kind on this host; report it |
| `engine_tool_missing`, `engine_tool_too_old`, `engine_tool_not_usable` | `sbx` is not where it was recorded (or is not a program only you can change), is too old, or what it prints cannot be read | install or update it, `sbx diagnose`, then `running-man-worker engine sbx enable` |
| `engine_daemon_down` | the Docker Sandboxes daemon is not running for the worker's account | `sbx daemon start` — the worker never starts it for you |
| `engine_sign_in_needed` | `sbx` is not signed in | `sbx login` |
| `engine_policy_not_set` | no network policy is set, or it could not be read | `sbx policy init deny-all` |
| `engine_egress_not_limited` | the policy does not deny by default on the network; or it holds another network rule than `default-deny-all` and those of this host's own sandboxes (a rule of your own for all sandboxes); or an entry that is neither a network nor a filesystem one, or whose sort cannot be read; or a name on no list answered from a sandbox under test; or that could not be measured | `sbx policy ls` shows every rule; the preset must be the one `sbx policy init deny-all` sets, and a rule of your own for all sandboxes has to go (`sbx policy --help` gives the command) or the kind stays held |
| `virtualisation_unavailable` | the account cannot use hardware virtualisation | `sbx diagnose` |
| `template_missing` | no Actions runner is named, or the recorded template is not among the tool's | `engine sbx enable --runner-sha256 …`; `engine sbx template` |
| `inner_engine_missing`, `host_engine_reachable`, `host_path_mounted`, `secret_channel_unavailable` | found by the test in a sandbox under test | `running-man-worker check` says what was seen |
| `launches_failing` | three launches of an engine runner in a row failed on this host | `running-man-worker service logs` says what the last one met; then `running-man-worker check` |
| `label_collision` | a host — any host — carries `linux-sandbox`, `sbx-sandbox`, `proxmox-vm` or a label ending in `-sandbox`: its ordinary runners would be given jobs that ask for an engine runner. Held on every host until it is gone | drain the host that is named, then edit it: take the label out of its extra labels, or give it another label of its own |

You can run `running-man-worker check` by hand while the service runs: the service leaves a test
sandbox alone until it is five minutes old, and removes an older one as cut short.

The dashboard and `running-man-worker check` give the reason and the command in full. Beside a
reason the dashboard shows only fixed sentences; what a tool actually printed, and paths of your
Mac, stay in the worker's log on the Mac (`running-man-worker service logs`) and in `check`'s
output.

The sentences speak of "a sandbox under test". That is either of two: a stand-in sandbox of a full
check, or a sandbox that was made for a job, tested before it was given its runner. Which it was,
the dashboard's line "Each sandbox, before its runner" says: a finding made in a job's own sandbox
is counted there as failed, with its reason and its time; one that is not counted there was made by
a full check. Three things are only ever said of "a test sandbox", which is a full check's stand-in
and never a job's: that one could not be made, that one of an earlier check is still there, and
what was found of the listener started inside one (nothing of the worker's is started inside a
sandbox a job runs in).

## Every sandbox is validated before it is given a runner

Nothing a job runs in is taken on trust from an earlier test. (Until 0.14.1 it was: stand-in
sandboxes were tested every five minutes, and a job was started in a *different* sandbox on a test
up to fifteen minutes old. The owner's decision of 2027-01-01 replaced that.)

**What happens when a job starts.** The worker makes the sandbox for that job and, before it asks
the server for the one-job configuration — so before anything is registered at GitHub — measures
*that* sandbox:

1. the machine: ARM64, and its page size;
2. the container engine inside: there, usable, and not this Mac's own;
3. what is shared into it: nothing of this Mac's but `/etc/resolv.conf`, read-only;
4. no SSH agent: not in the environment, and no socket that is or answers as one;
5. that a value handed over on standard input arrives whole (the way the configuration will go in);
6. that a runner in it can be asked about;
7. **by data, that there is no way back to this Mac**: a control value that must arrive, sent first
   and again last, and between them values that must not — at a port of the Mac's loopback that no
   rule allows, and at the Mac's own network address with and without the proxy. For the control
   the sandbox is allowed one port of this Mac's loopback for a moment; that rule is taken away
   with `--force` and *seen* to be gone — the tool says so, and a value sent afterwards does not
   arrive — before anything else is allowed or fetched;
8. the runner program: present, and ARM64's, read where it will run;
9. with its whole allow list in place: a name on the list answers, and a name on no list does not.

Only a sandbox for which every one of these is as required is claimed for and handed its
configuration. Each request inside is cut off after 2 seconds and each command after 15, so the
test by data waits at most 8 seconds for the four values that must not arrive; its listeners are
closed the moment the last one was read (135 seconds is only their ceiling).

**How long it takes** is said by the worker itself, one line for each step
(`running-man-worker service logs`): fixed words and seconds, nothing a tool printed.

```text
<runner>: sandbox step: made, 2.1 s
<runner>: sandbox step: machine, 0.4 s
<runner>: sandbox step: engine, 0.6 s
<runner>: sandbox step: mounts, 0.3 s
<runner>: sandbox step: ssh agent, 1.2 s
<runner>: sandbox step: standard input, 0.3 s
<runner>: sandbox step: runner can be asked about, 0.3 s
<runner>: sandbox step: data to this host, 9.0 s
<runner>: sandbox step: runner program read, 0.3 s
<runner>: sandbox step: 27 of 27 allowed name(s), 4 command(s), 2.0 s
<runner>: sandbox step: outgoing connections, 2.5 s
<runner>: its sandbox passed validation: 11 steps, 19.0 s in all. The launch is claimed now.
```

The numbers above are an illustration of the form, not a measurement. What was **reported** from
real jobs (not verified by this project): on 2027-01-01, from launch to "Verified", 36.5 seconds
without a template and 33.6 with one; on 2027-01-02 (worker 0.15.1, four launches with a
template), all the steps of making a sandbox ready took 36.0 to 37.6 seconds, of which the 46
names the allow list then had — one command for each name — took 18.6 to 20.8 seconds, and
the "ssh agent" step 6.4 seconds every time (acceptance row B-58). On 0.15.2 the same day
(three launches with a template), all the steps took 20.9 to 21.5 seconds, of which the allow
list — 27 names in 4 commands — took 1.8 to 1.9 seconds; the "ssh agent" step, 6.6 seconds in
the launch that was reported step by step, is the longest of a launch now.

**The allow list is made in few commands since.** The tool's help was reported to say that one
`sbx policy allow network` takes "a comma-separated list" of names, so the worker gives it up to
40 names in one command — one command for the 25 names of the default list — and asks the tool
after each whether the last name of it is allowed. The two patterns of the list go first, each in
a command of its own: whether the tool takes a pattern as one of several is not known. **The form was reported taken on one Mac** (2027-01-02, `sbx` 0.57.0; not verified by us), in the
times above; the worker's count of commands includes the question it asks afterwards, so the
default list reads `4 command(s)`. **The tool keeps such a command as one rule for each name,
each with an id of its own** — nothing in a rule says it came with others — and a pattern as it
was written, so `sbx policy ls` lists 27 rules of its own for a job's sandbox (as reported). If the tool does not take it — it refuses the command, or does not
say afterwards that the name is allowed — the worker allows each name by a command of its own,
as before, for that launch and every later one until it starts again or a full check finds
otherwise; the line above then reads `27 command(s)`, and the log says once what the
tool did, beginning "Engine runners (sbx-sandbox): the tool did not take several names of the
allow list in one command" and ending with the exact text to report. `running-man-worker check`
tries the form on its stand-in and says what it found in a line of its own ("a job's allow list
is made with several names in one command"); a FAIL there holds nothing. Without a template
there are two more lines: the two names the download needs, a command each, and "runner
downloaded and verified".

**What a failure looks like.** The sandbox is removed — seen to be gone, and tried again until it
is — and was handed nothing. GitHub was asked for nothing, so the job simply stays queued there.
The kind is held on this Mac with the finding's own reason (the table above), the worker's log says
once what was found (`running-man-worker service logs`), and the dashboard shows it:

```text
Each sandbox, before its runner   tested: 41 passed, 1 failed since the worker started. The last
                                  that failed, <time> (host_path_mounted), was removed and given
                                  no runner; nothing was asked of GitHub for it.
```

It stays held until a full check has passed. No timer lifts it, because no timer makes sandboxes:
find out what was wrong, then run `running-man-worker check` on the Mac. The running service sees
that and makes its own full check within seconds; if that passes, the kind opens and the queued job
is served. Three launches in a row that fail for another reason — a sandbox that cannot be made, a
download that fails — hold it the same way (`launches_failing`), and are lifted the same way.

**One automatic re-check.** So that a fault that has passed does not leave jobs waiting for you,
the worker makes **one** full check of such a hold by itself: five minutes or more after the hold
began (counted in the Mac's running time, not while it sleeps), and only while the kind is turned on
and its maximum is above 0. This covers a hold that began with a sandbox that failed its validation,
with `launches_failing`, or with a test sandbox that could not be removed. If it passes, the kind
opens and the queued job is served. If it does not, the kind stays held and **nothing more is tried
by itself** for that hold — not at ten minutes, not ever: run `running-man-worker check` once the
cause is put right. The log says it once ("this is the one automatic full check of the hold"), and
the dashboard's line adds "One automatic re-check of a hold was made, <time>; no other is made for
that hold." A hold that comes later, after this one was lifted, has one of its own.

**When the full check runs.** The full check is the one with stand-in sandboxes, made and removed.
It measures everything above in a stand-in and, where your maximum for the kind is above 1, also
whether one sandbox can send data to another — between *two* stand-ins, because measuring it needs
a listener started inside the other sandbox, and nothing of the worker's is ever started inside a
sandbox a job runs in. With a maximum of 1 (or 0) there is no neighbour: one stand-in is made and
"Another job's sandbox" reads **not applicable: one sandbox at a time**, which holds nothing. The
full check is made:

- when the worker starts (so also after every update of the worker: the kind comes back by
  itself, with no command — but an update withdraws its idle runner first and the kind is held
  until that check has passed. On one Mac it had no runner for about 2 minutes 46 seconds
  (reported, 2027-01-02; not verified by us), and a job for a sandbox waits that long. **Update
  the worker when no sandbox job is due**);
- when the kind is turned on (`engine sbx enable`), also again;
- when you run `running-man-worker check` (the command makes its own, and the running service then
  makes one too);
- when the version of `sbx` changes, the template or the runner you recorded changes, or the
  maximum crosses between 1 and 2;
- when anything the worker reads of the tool changes, for the better or the worse.

- once for a hold, five minutes or more after it began, as said above ("One automatic re-check").

It is **not** made by the clock — not every five minutes, and never while the maximum is 0 and
nothing can start. What the worker reads without making anything stays on its timers: the tool's
settings, network policy and stored credentials about every 60 seconds, and the tool's version,
daemon, `diagnose`, sandboxes and template about every 5 minutes. Anything among them that turns
unsafe holds the kind at the next report, and a runner that was about to start is refused before
anything is registered at GitHub; the settings and the policy are read again at the launch itself.
A hold of this sort lifts by itself once the reading is good again (the worker then makes a full
check). A job that is already running is not stopped by a hold.

A host whose worker is 0.14.1 or older keeps the earlier rule — stand-ins every five minutes, no
job on a test older than fifteen — and the dashboard says so on its card until it is updated.

## What is measured, and what is not

At a full check the worker makes its stand-in sandboxes — two where two may run at once, else one —
and removes them again; the same test by data is made in every job's own sandbox, without the
parts that need the other sandbox. `sbx` answers every
network connection a sandbox opens, including to destinations it blocks, so "the connection opened"
proves nothing. The test therefore sends **data**:

- a value that **must arrive** at a listener the worker opened for the purpose (the control) —
  sent first, and sent again last;
- values that **must not arrive**: at a port of the Mac's loopback address that no rule allows —
  and, between two stand-ins, at the port that only the *other* test sandbox was allowed and at a
  listener inside the other test sandbox; and
- two more, at the Mac's own network address with and without a proxy. No control can be sent to
  that address, so nothing arriving there proves nothing; these two can only show that data *did*
  cross.

The listener inside the other test sandbox is started with whatever that sandbox's image holds:
`python3` first, then `socat`, then `nc`; and the sandbox's own address is read with `python3`,
then `ip`, then from `/etc/hosts`, then with `hostname`. The image was reported (2027-01-01) to
hold `python3` and `socat` and neither `nc` nor `hostname`. `check` says which one it used, in a
line of its own:

```text
PASS  a listener inside the neighbouring sandbox, and that sandbox's own address: listening with python3; the address read from python3
```

Whatever listens reads at most 256 bytes of a connection, answers nothing, and ends by itself
after two minutes. That it really hears is not taken on trust: the sandbox sends a value to its
own listener before and after the other sandbox tries it, and both must be heard. Where no
program to listen with is found, or no address can be read, or the listener did not hear its own
sandbox, that line reads `FAIL` and names what was missing, "Another job's sandbox" reads **not
measured**, and the kind is held (`separation_not_measured`) — it is never counted as "not
reached".

Only when the control arrived both times and none of the others did is a job said to be kept
apart — and "did not arrive" counts only while the listener could have received it: one that was
closed, or kept busy by something else, says "cannot tell". If a control does not arrive, or a
listener cannot tell, nothing was proved, the finding reads **not measured**, and the kind is held.

The dashboard shows each finding as one of three values — not reached, reached, not measured — and
never rounds "not measured" up. (The neighbour has a fourth, "not applicable: one sandbox at a
time", on a host whose maximum for the kind is 1 or 0. Raise the maximum and it is measured.)

**Not measured, and said so:**

- **Your local network.** The worker has nothing listening on your other machines, so it cannot
  tell whether a job can reach them. It is shown as "not measured", never as "not reached". Treat a
  job as able to reach what the tool's policy allows.
- **Whether a job survives a restart of the worker.** A sandbox left by an earlier worker is found
  again by its name and kept while its runner is alive, but that a job comes through a restart has
  not been observed on a Mac.
- **Sleep.** What a sleeping Mac does to a sandbox and its job has not been observed, and by the
  owner's choice (2026-12-31) it will not be tested. Keep a Mac that serves jobs awake
  ([how](./mac-worker.md#keep-a-serving-mac-awake)).
- **How long a sign-in lasts** for a service that nobody logs in to.

## What a job may connect to

A job's sandbox is given rules for what is on its allow list and for nothing else. The list has
two parts: 27 entries in all. The first is what GitHub itself needs, 6 entries — four names and
two patterns, one for its Actions service and one for its storage of logs, artifacts and caches:

```
github.com
api.github.com
codeload.github.com
release-assets.githubusercontent.com
*.actions.githubusercontent.com
*.blob.core.windows.net
```

The second is **what a typical image build fetches**: Docker Hub, GitHub's container registry and
the common package registries — and the package source the sandbox's own image is set up with. It
is on every job's list by the owner's decisions (2027-01-01), 21 names, each written out in full —
no pattern among them:

```
# Docker Hub: pulling images
registry-1.docker.io
auth.docker.io
production.cloudfront.docker.com
# GitHub's container registry: pulling images
ghcr.io
pkg-containers.githubusercontent.com
# npm packages
registry.npmjs.org
# Python packages (PyPI)
pypi.org
files.pythonhosted.org
# Debian and Ubuntu packages (apt)
deb.debian.org
security.debian.org
archive.ubuntu.com
security.ubuntu.com
ports.ubuntu.com
# Alpine packages (apk)
dl-cdn.alpinelinux.org
cdn.alpinelinux.org
# Go modules
proxy.golang.org
sum.golang.org
# Rust crates
crates.io
static.crates.io
index.crates.io
# The sandbox image's own package source (apt in the sandbox itself)
dhi.io
```

`running-man-worker engine allow --list` prints both parts on the Mac, and what you added.

**What the second part means, plainly.**

- **Every job of this kind can reach every one of these hosts** — whichever repository it is from,
  and whether or not it builds anything.
- **A job can therefore send data to them.** They are other people's services that take uploads:
  npm and PyPI accept a package from whoever holds a token for an account there, and so do the
  container registries and crates.io. A job would have to hold such a token — its own, or one it
  was given as a secret — and anything a job can read it can then publish there. The list keeps a
  job from the rest of the internet; it does not keep a job's data in.
- **Log storage is a pattern, and it is open too** (below): `*.blob.core.windows.net` is every
  storage account of that cloud, not GitHub's alone.
- **The list cannot be narrowed on one host.** There is no setting that takes a name of the
  release off; `engine allow` only adds. If a host must not reach these, do not serve the kind
  from it.
- **A private registry is added by its name**, on the Mac, like any other:
  `running-man-worker engine allow registry.example.com` — and every name it sends a download on
  to (a registry often serves layers from a second host: `engine blocked` shows it after the first
  job that needed it). A registry on your own network cannot be added: a name that leads to a
  private address is refused (below).

**What was checked, and what was not.** These names were not tried from inside a sandbox: the kind
has not been run live.

- *Observed* on 2027-01-01, by anonymous fetches made for this list from outside any sandbox: a
  pull of three public images from Docker Hub asked `registry-1.docker.io`, was sent to
  `auth.docker.io` for its token, and had every layer sent on to
  `production.cloudfront.docker.com`; a pull from `ghcr.io` had its layer sent on to
  `pkg-containers.githubusercontent.com`; npm served a package from `registry.npmjs.org` itself;
  PyPI's index named `files.pythonhosted.org` for every file; `proxy.golang.org` and
  `sum.golang.org` answered for a module; `index.crates.io` names `static.crates.io` for
  downloads and `crates.io` for its API.
- **NOT VERIFIED — the Debian, Ubuntu and Alpine archives** (`deb.debian.org`,
  `security.debian.org`, `archive.ubuntu.com`, `security.ubuntu.com`, `ports.ubuntu.com`,
  `dl-cdn.alpinelinux.org`). They are the names those distributions' images are configured with
  (`ports.ubuntu.com` is where Ubuntu serves ARM64 from) and could not be tried from where the list
  was written. Whether one of them sends a download on to a mirror under another name was not seen.
  *Reported* from the first real jobs (2027-01-01, not verified by this project): Debian's packages
  were fetched from inside a job.
- **NOT VERIFIED — the two names added after the first real jobs** (`cdn.alpinelinux.org`,
  `dhi.io`; the owner's decision of 2027-01-01). Both are names a real job was *reported* to have
  asked for and been refused: `apk`, in a `docker build` of an Alpine base, asked
  `cdn.alpinelinux.org`; and `dhi.io` is the package source the sandbox's own image is set up
  with, so `apt-get update` in the sandbox itself failed without it. Nobody has seen either answer
  from inside a sandbox, and whether either sends a download on to a further name was not
  reported. `dhi.io` is a registry of Docker's: like the others on this list it may take an upload
  from whoever holds a token for it.
- **NOT VERIFIED — plain HTTP.** `apt` fetches from the Debian and Ubuntu archives over plain HTTP
  (port 80) unless an image is set up otherwise. The worker's rules are **by host name only**: it
  gives the tool a name, never a port or a scheme, and cannot ask for "only HTTPS". *Reported* from
  the first real jobs (2027-01-01, not verified by this project): Debian's packages were fetched
  over plain HTTP under such a rule. So a job may talk to these hosts unencrypted. Which ports a
  rule for a bare name covers beyond that was not reported; where one is refused, `engine blocked`
  shows the name with the port.
- **That the list is complete** for your builds is not claimed. A registry that moves its downloads
  to another host breaks pulls until that host is added: `engine blocked` names it.

**What that is worth, and on what conditions.** The worker makes these rules; it is Docker's tool
that enforces them. A job is kept from everything else only while all of this holds, and the kind
is held when the worker sees that one of them does not:

- the tool's own policy denies by default on the network, **and holds no other rule** for the
  network. A rule of your own for all
  sandboxes — an "allow" you once made with `sbx policy allow network <name>`, a wide preset —
  applies to a job's sandbox as well, so the kind is held (`engine_egress_not_limited`) while
  `sbx policy ls` shows any network rule that allows and is not a rule of one of this
  host's own sandboxes, or an entry that is neither a network nor a filesystem one, or no network
  rule for all sandboxes that denies everything. The filesystem
  rules a clean installation has do not hold the
  kind: the worker does not interpret them, see below. A rule of one sandbox is read as the first
  real jobs reported the tool to list it (2027-01-01, not seen by this project: `scope` and
  `applies_to` as `sandbox:<name>`, the plain name in `sandbox_id`); before that report a job's
  own rules held the kind. A rule in a shape this release does not recognise holds too — say so
  in an issue if it holds a host that has only its own;
- a name on no list was seen not to answer from a sandbox under test (measured at every full check, and in every job's own sandbox before its runner);
- the tool matches a name as the connection claims it. A job can reach any address that an allowed
  name shares, and whoever answers under an allowed name; and what it does with other protocols
  than the ones its proxy carries was not measured by this project.

Whether a job can reach this Mac or its neighbours **past** the tool's proxy is measured by the
test below for the paths it tries, and no test of this project decides it in general.

**The `*`** stands for one label of a name — the part between two dots — and never for a dot: it
covers `broker.actions.githubusercontent.com` and not `a.b.actions.githubusercontent.com`. Under
that domain, which is GitHub's, it matches any such name, also ones GitHub has not made yet. The
list has two patterns and takes no other; the second is not under a domain of GitHub's (next).

**Log storage is on the list by one pattern, `*.blob.core.windows.net`** — the owner's decision
of 2027-01-02 ("Yes, use the wildcard"). GitHub stores job logs, step summaries, artifacts and
caches in storage accounts named `productionresultssa<number>.blob.core.windows.net`, and which
one a job uses is GitHub's choice. The list held those accounts by exact name before, and kept
going stale: it held number 4 only, and a job was given number 9 and lost its log (reported,
2027-01-01); it then held 0 to 19, and a job of 200 seconds was given number 30, passed, and had
no log at GitHub (reported, 2027-01-02).

**What the pattern opens: every storage account of that cloud, anybody's.** `blob.core.windows.net`
is not GitHub's alone; anyone can register an account there, and a job can connect to it and send
data to it. That was accepted because `github.com`, the registries and npm on the same list are
already as open a way out, and because this kind is for trusted workflows only. **Reported taken, on one Mac**
(2027-01-02, `sbx` 0.57.0; not verified by us): `running-man-worker check` said "the tool takes
the patterns of a job's allow list" of both patterns, the tool stored this one as it was
written, and two jobs' logs were then visible at GitHub. No other version of the tool was
reported. If a tool refuses it, no job starts: each launch fails with "a name of the allow
list could not be allowed for the sandbox" and the tool's own words in
`running-man-worker service logs`, and `running-man-worker check` says so in a line of its own
("the tool takes the patterns of a job's allow list"). Report it, and use the mode below meanwhile.

**If you want it strict: `engine sbx enable --wildcards none`.** No pattern is then on the list.
GitHub's Actions service is written out as six names, and its storage as 140 exact names:
`productionresultssa<number>` for each number from 0 to 19, from 30 to 49 and from 100 to 199 — the
accounts GitHub's meta endpoint (`https://api.github.com/meta`) was reported by the operator to
name on 2027-01-02 (its answer was not received, and this project compared nothing: compare it
yourself). The list is then 171 entries. **These names can go stale**: when GitHub sends a job to
an account that is not among them, the job passes **and has no log** — or loses its artifacts or
cache. The line to look for is on the Mac's card and in `running-man-worker check`: "Outgoing:
… what looks like GitHub's log storage … blocked in the last jobs. A job's log may be missing."
(Names blocked before a change of the list still count, so after an update this line may be
about jobs from before it: issue #333.)
`running-man-worker engine blocked` then shows the exact name, as a plain host; compare it with
[GitHub's own list](https://docs.github.com/en/actions/hosting-your-own-runners/managing-self-hosted-runners/about-self-hosted-runners#communication-between-self-hosted-runners-and-github)
and allow it with `engine allow` by that exact name if it is there. Other patterns for storage,
such as `productionresultssa*`, are not accepted in either mode.

**The filesystem policy is not interpreted.** The tool's own policy also holds **filesystem** rules, and by default — as reported from a Mac running 0.57.0 with nothing of Running Man's on it — they **allow every path, to read and to write** (`filesystem:read` and `filesystem:write`, resources `**`). The worker does not interpret them and holds nothing on them: `check` prints them as they are. They are not what keeps a job from this Mac's files. What does is that a sandbox is **given no folder** — the worker passes none when it makes one — and that this is then **read from inside**: the list of what is shared in, in a test sandbox at every check and in every job's sandbox before its runner starts, may hold only `/etc/resolv.conf`, read-only. If that list ever shows anything else, nothing is started.

**`release-assets.githubusercontent.com` is on the list by the owner's decision**, by its exact
name. It is the host GitHub serves the files of public releases from, so actions that download a
tool from a release work (`setup-node` and its kind). What it means: a job can fetch any public
release file of any repository. It is also where the runner itself comes from when no template is
saved.

Not on the list, and blocked (a blocked request is answered with 403): every other registry and
package source (`quay.io`, `gcr.io`, `mcr.microsoft.com`, `public.ecr.aws`, Maven Central, RubyGems,
`nodejs.org`, a distribution's other mirrors, …), your own network — everything you do not add.

```sh
running-man-worker engine allow --list          # every name, and where it comes from
running-man-worker engine allow registry.example.com
running-man-worker engine blocked               # what the last jobs were not allowed to reach
```

`engine allow` takes whole names only. It refuses anything with a `*`; `localhost`; addresses; a
name of one label; a name that ends in `.local`, `.localhost`, `.internal`, `.lan`, `.home`,
`.home.arpa` (anything under `.arpa`), `.corp`, `.intranet`, `.private` or `.localdomain`; and a
name that leads, **when you run the command**, to an address of this Mac or of a private network.
That last look is made once: it is not repeated, and whoever runs the name's DNS can point it
elsewhere afterwards — allow only names whose owner you trust with that. Other names your own
network gives this Mac are not recognised by the command. A rule is always scoped to one sandbox of the worker's own: the worker
never adds a rule that applies to your other sandboxes.

**A job can pass and have no log** — with `--wildcards none`, where storage is listed by exact
names. If GitHub stores a job's log under a name that is not on the list, the tool blocks the upload, the job still succeeds, and its
log is missing; so are its artifacts and caches. The dashboard says so on the kind's row —
"connections to what looks like GitHub's log storage were blocked in the last jobs. A job's log may
be missing." — and `engine blocked` names what was blocked. It does not call such a name GitHub's
and does not print the command to allow it: that it is GitHub's is for you to check.

## What a runner's record says

The record of an engine runner shows "Launcher ended with …" instead of an exit code. `sbx` can end
with 0 when the runner was refused or the job failed, so nothing in Running Man reads a result from
it. Whether the job passed is what GitHub says, shown as the job's result.

## Each job's sandbox

- One sandbox per runner, named `rm-<mark of this host>-<the runner's id in hexadecimal>` (the
  tool takes no underscore in a name, and an id has one), removed when its runner has
  ended. The worker asks the tool for its list of sandboxes (`sbx ls --json`), which includes
  yours, and reads from it the names and states only; it runs no other command on a sandbox
  without its own mark, so yours are never stopped, removed, entered or given a rule by it. The
  same goes for `sbx policy ls`, `sbx secret ls` and `sbx template ls`: read whole, names and
  counts used, nothing of yours changed.
- A sandbox counts as gone only when two listings, a pause apart, both leave it out — one listing
  that does is also what a daemon that is restarting may print. A runner counts as ended only when
  its program was seen not to be running twice in a row. Until then nothing of it is removed.
- A sandbox is made with **no folder of the Mac's**: created with no path, then started (reported
  to share nothing but `/etc/resolv.conf`, read-only). The worker does not take that on trust: at
  every check, and for every job's sandbox before its runner starts, it reads from inside what is
  shared, and anything else — or that file writable — holds the kind or stops that launch. What this reads
  is the kind of each mount (a shared folder, a network filesystem, a `fuse` one). A disk of the
  Mac's attached to the machine as a block device would look like a disk of the machine's own and
  **cannot be seen this way**. With
  `--empty-folder` each sandbox is instead given one folder made for that runner alone: new,
  empty, readable only by the worker's account, inside the worker's own state directory, deleted
  once the sandbox is seen to be gone.
- A rule the worker takes away from a sandbox — the two download rules of the sandbox a template is
  made in, and the one rule each sandbox is given for a port of this Mac during its test (a check's stand-ins, and every job's own sandbox before it is given its runner) — is removed with `sbx policy rm network --sandbox <name> --resource <target> --force` (without `--force` the tool keeps
  the rule when there is no terminal; and with the target as a bare word `sbx` 0.57.0 refuses the command, as reported on 2027-01-01 — worker 0.14.1 and before sent it so) and then asked about with `sbx policy check network … --json`.
  Only the tool's explicit "not allowed" counts as removed: its JSON answer with `"allowed": false`,
  at exit status 0 or 1. (The tool was reported, 2027-01-01, to exit with 1 when the answer is "not
  allowed"; worker 0.14.0 took that status for a failure, so it could confirm no removal at all —
  `engine sbx template` stopped there, and every check held the kind.) Any other status, no JSON,
  no such field, or status 1 beside `"allowed": true` is "not seen to be gone": that sandbox is not
  used, and a check holds the kind — and the line says the removal as it was run, its status and
  what it printed, then the question and its answer, for you to report. Where every test of a check
  passed and only this clean-up failed, the hold says exactly that on the host ("The test of
  separation passed, but what it set up could not be seen to be taken away again"); it holds all the
  same.
- The one-job configuration from GitHub is handed to the sandbox on standard input, once. On the
  Mac it is never an argument, an environment variable, a file or a line in a log. **Inside the
  sandbox** the launcher reads it and exports it to the runner's own process as
  `ACTIONS_RUNNER_INPUT_JITCONFIG` — that is how the runner takes it. Whether the runner then keeps
  it out of the environment of a job's steps has not been observed by Running Man. The
  configuration cannot register a second runner, but it holds this runner's own credentials for
  as long as its job runs: a step that could read it could act as this runner towards GitHub until
  the job is over.
- The worker runs `sbx` only in the exact forms it builds itself — reading the installation, making
  one sandbox in one fixed shape, running one of its own fixed scripts in it, allowing a name for
  that sandbox, removing it — and only for sandboxes that carry this host's mark. Any other form is
  refused in code before a process is started.
- `SSH_AUTH_SOCK`, `GH_TOKEN`, `GITHUB_TOKEN` and every `SBX_*` and `DOCKER_*` variable are removed
  from the environment of every `sbx` command the worker runs. Inside a sandbox the tool sets a
  `GH_TOKEN` of its own — a placeholder, not a token of yours (reported) — and the launcher unsets
  it, with `GITHUB_TOKEN` and `SSH_AUTH_SOCK`, before the runner starts.

## Turning it off, and removing the worker

Drain the kind on the dashboard, wait until no runner of it is left, then:

```sh
running-man-worker engine disable sbx
```

It refuses while a sandbox of this host is still there, and while it cannot list the sandboxes at
all: a list that cannot be read is not an empty one. It changes nothing of Docker Sandboxes
itself: settings you changed stay as you set them, and **a template you saved stays in the tool**.
The worker keeps its record of that template (its name, the runner in it, its id and digest; in
`engine-sbx-template.json` beside its other files) and says so. `engine sbx enable` takes it back
— with the runner it was saved with, unless you name another — and it is used only while the tool
still lists it with that id and digest. To have the template removed instead, run
`engine sbx template --remove` before you turn the kind off. (Through 0.15.0 the record was lost
here and the template stayed: on such a host `engine sbx enable --runner-sha256 …`, then
`engine sbx template --replace` or `--remove`.)

`running-man-worker remove` deletes the worker's files, the folders above among them, but does not
yet look for sandboxes. Run `engine disable sbx` first.
