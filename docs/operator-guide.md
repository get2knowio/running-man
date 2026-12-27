# Operator guide

From a clean machine to a working installation, and back to nothing. You need
one machine to run runners on — an Apple Silicon Mac, or a Linux machine with
Docker — and one private GitHub repository you administer. More machines can be
paired later ([chapter 13](#13-several-hosts)); none is required. A public
address and a cloud service are not needed, and neither is any particular
hosting platform.

The chapters below are written for a first host that is a Mac. For a Linux host,
read "the Mac" as "the host" and follow [the Linux worker](./linux-worker.md) in
place of chapters 3 and 4; everything else is the same.

> The installation described here has **not yet been qualified** on real
> hardware: see the [qualification report](../specs/004-sleep-recovery-qualification/evidence/qualification-report.md).
> Several hosts at once have **not yet been accepted** either: see the
> [acceptance report](../specs/008-runner-host-pool/evidence/acceptance-report-a.md).

## 1. Install the server

Follow [Install with Docker Compose](./deploy/standalone.md). To run the server on
the Mac itself, follow its [single-machine](./deploy/standalone.md#single-machine-server-and-worker-on-the-same-mac)
chapter. An optional recipe for one hosting platform is in
[deploy/hola.md](./deploy/hola.md); nothing here depends on it.

## 2. Connect GitHub

In the dashboard: **Settings → Create and install GitHub App**, install it on the
private repository, and select that repository. GitHub should show exactly these
repository permissions:

| Permission | Level | Why |
| --- | --- | --- |
| Administration | Read and write | GitHub offers no narrower permission for registering, listing and removing self-hosted runners. |
| Actions | Read | To find which job a runner took and how it ended. Nothing is ever started, cancelled or re-run. |
| Metadata | Read | Required of every App; used to check that the repository is still private. |
| Variables | Read and write | For the cloud switch: one Actions variable is read, set and removed. See [chapter 12](#12-cloud-runners-and-spend). |

The App's private key stays on the server.

## 3. Pair the runner host

A runner host is a machine you pair. An Apple Silicon Mac runs Linux ARM64 jobs
in Docker, not macOS jobs. Install the worker and pair it (**Pair a runner
host** in the dashboard, where you may give the host a name and a label):
[Mac worker](./mac-worker.md), steps 1 to 3. The server and each worker should
be the same version; the dashboard shows both for every host.

Replacing a self-hosted runner you already have? Give the host the label your
workflows already use — as its own label, or as an extra label that several
hosts share — and they need no change:
[reuse its label](./mac-worker.md#replacing-an-existing-self-hosted-runner-reuse-its-label).

## 4. Start the worker after login

```sh
running-man-worker service install
```

The worker then starts at each login and after a crash, with no terminal. It
needs you to be logged in and the container engine to be running; set the engine
to start at login too. Details: [Mac worker](./mac-worker.md#run-as-a-login-service).

## 5. Prove it

Add [running-man-arm64.yml](./proof-workflow/running-man-arm64.yml) to
`.github/workflows/` on the repository's default branch, choose **Start** on the
host's card, and run the workflow in GitHub. It passes only on native linux/arm64
(for an x86-64 Linux host use [running-man-x64.yml](./proof-workflow/running-man-x64.yml)).
Then try the [negative test](./negative-test.md). For a real build, add
[running-man-build.yml](./proof-workflow/running-man-build.yml) with its sample.

## 6. Capacity and draining

[Running capacity](./capacity.md): **Start**, the number of runners, the host's own
limit, **Drain** and **Resume** — each of them per host.

## 7. Sleep, and what it does to a job

Running Man does **not** change the Mac's sleep or power behaviour. It does not
keep the Mac awake, not even while a job runs.

While the Mac sleeps, nothing on it runs. A job pauses, and GitHub hears nothing
from its runner. After a short sleep the job may carry on; after a long one
GitHub gives the job up, and Running Man shows it as **job interrupted**. It is
never run again for you. If a job must finish, keep the Mac awake yourself (for
example with `caffeinate -is` in a terminal, or your energy settings).

Everything else about interruptions: [Recovery](./recovery.md).

## 8. Unpair or revoke

| | Unpair | Revoke |
| --- | --- | --- |
| When | Planned: moving on, or retiring the Mac | The Mac is lost, or you no longer trust it |
| Allowed | When that host is not started and nothing of it is left | Always |
| Effect | That host's credential ends | That host's credential ends at once, it stops, its idle runners are withdrawn |
| Other hosts | Not affected | Not affected |
| A running job | There is none | Is interrupted |
| Containers on the Mac | Already removed | Stay until removed on the Mac |

Both are on the host's card and act on that host only. To unpair: **Drain** it,
choose **Unpair**, then run `running-man-worker unpair` on the Mac. After revoking, run on the Mac, if you still have it:

```sh
running-man-worker service uninstall
running-man-worker cleanup
running-man-worker unpair
```

## 9. Removing a leftover by hand

Running Man removes only what it has a record of. It recognises its own like this:

- **In GitHub** — a runner named `rm-<host>-<random>` whose name or id is on this
  server's records.
- **On a host** — containers and networks labelled `running-man.runner` whose
  runner is on this server's records **for that host**.

Something that looks like its own but has no record is listed on that host's
card under **Not ours — not touched** and left alone. To remove one yourself:

- **Dashboard:** on a runner, **Stop**, or **Retry cleanup** if it is held.
- **GitHub:** *Settings → Actions → Runners* on the repository, then remove the
  disconnected (offline) runner. GitHub refuses while it is running a job.
- **Mac:** `running-man-worker cleanup` lists every labelled item and asks before
  removing them. Or one at a time:

  ```sh
  docker ps -a --filter label=running-man.runner
  docker rm -f <container id>
  docker network ls --filter label=running-man.runner
  docker network rm <network id>
  ```

## 10. Upgrade

Upgrade the server and every worker to the same release, server first.

1. **Drain** each host and wait for **drained**.
2. Server: [upgrade or re-apply](./deploy/standalone.md#upgrade-or-re-apply).
3. On each Mac: replace the `running-man-worker` binary, then
   `running-man-worker service install` again. On each Linux host: replace the
   binary and `systemctl restart running-man-worker`.
4. **Resume** each host.

Coming from 0.2, which has no **Drain**: instead of step 1, wait until no runner
is active and stop the worker with Ctrl-C. After step 3, click **Start**.

A worker older than 0.4.0 is given nothing to start by a newer server, and the
dashboard says it must be updated. Its token moves from the file into the
Keychain the first time the new worker runs.

Coming to 0.5.1: **`sudo` stops working in jobs.** Every runner the new worker
starts is hardened: no new privileges, no capabilities, at most 4096 processes.
The default image runs as an ordinary user and relied on `sudo` for anything
that needs root, such as `sudo apt-get install`. If your jobs need that, either
use an image that already contains what they install, or run
`running-man-worker hardening off` on the host before you resume. Nothing else
changes until you set it: CPU and memory stay unlimited unless you run
`running-man-worker resources`. Both are set on each host for that host alone,
on a Mac and on a Linux host alike, and each host's card shows its own. See
[what each runner is given](./mac-worker.md#what-each-runner-is-given)
([on Linux](./linux-worker.md#what-each-runner-is-given)). The
server has no new setting and its database is not migrated. The server and the
worker can be upgraded in either order: an older worker simply does not report
its limits, and the host card says "not reported"; an older server ignores what
a newer worker reports.

Coming to 0.5.0: the upgrade changes nothing in GitHub and nothing on the Mac,
and the worker protocol is unchanged. No variable is created and no destination
exists until you define one. The App of an earlier release lacks the permission
for the cloud switch; add it in GitHub without re-creating the App, as
[chapter 12](#12-cloud-runners-and-spend) describes. Until then everything else
works as before.

Coming to 0.6.0: nothing needs doing. Your paired Mac becomes the pool's one
host, with its name, label, capacity, runners and history; the upgrade writes
nothing to GitHub and nothing on the Mac. A 0.5.0 worker keeps working against
the 0.6.0 server. Runners carry a fifth label (`docker-container`); the four of
0.5.0 are still among them. The label moved from **Settings** to the host's
card, and the dashboard's addresses for scripts changed
([upgrading from 0.5.0](./hosts.md#upgrading-from-050)).

## 11. Remove everything

In this order:

1. Dashboard: for every host, **Drain**, wait for **drained**, then **Unpair**.
2. On each Mac (for a Linux host: [remove](./linux-worker.md#remove)):

   ```sh
   running-man-worker service uninstall   # the LaunchAgent and its logs
   running-man-worker cleanup             # anything left in Docker
   running-man-worker unpair              # local state and the Keychain item
   sudo rm /usr/local/bin/running-man-worker
   rm -rf ~/.config/running-man ~/Library/Logs/running-man
   security find-generic-password -s io.get2know.running-man.worker   # should find nothing
   ```

3. GitHub: check *Settings → Actions → Runners* lists no Running Man runner. Then
   uninstall the App from the repository and delete it (*Settings → Developer
   settings → GitHub Apps*). Remove the workflows you added.
4. Server host: [remove the server](./deploy/standalone.md#remove).

## 12. Cloud runners and spend

By default every job runs on your own runners and nothing goes anywhere else.
When you need more capacity you can send the **new** jobs of the connected
repository to GitHub's hosted runners or to another provider's, see which is on
and since when, and switch back. The full guide is
[cloud-runners.md](./cloud-runners.md); in short:

1. **Move a workflow** to the line Settings shows under *The line in a
   workflow*. It reads one Actions variable and falls back to your own runners'
   labels. [Moving an existing workflow](./cloud-runners.md#moving-an-existing-workflow).
2. **Grant the permission** "Variables: Read and write" to the App, without
   re-creating it. [The permission](./cloud-runners.md#the-permission).
3. **Define destinations** in Settings: a name, labels, the architecture as you
   declare it, optionally a rate and a budget.
   [Destinations](./cloud-runners.md#destinations).
4. **Switch** on the dashboard, with a switch-back time.
   [Switching](./cloud-runners.md#switching).
5. **Set budgets and usage sources** in Settings and read the **Spend** page.
   [Spend](./cloud-runners.md#spend).

What to keep in mind:

- The switch is **routing, not a security boundary**: a workflow can name a
  cloud label directly.
- A change affects only **jobs queued afterwards**. Running Man cannot move,
  cancel or re-run a job.
- The dashboard shows what GitHub holds, never what was last asked for. A
  change made in GitHub directly is shown and followed, not undone.
- **Spend figures lag**, and the budget action is **not a cap**.
- A destination's architecture is **declared by you, not measured**.
- Never create an organization variable with the switch variable's name.
- This release covers one connected repository and the account that owns it.

**Status: not yet accepted** — see the
[acceptance report](../specs/006-cloud-runners/evidence/acceptance-report.md).
No live check has been carried out.

## 13. Several hosts

Running Man manages whatever has registered with it. A machine registers only
when a signed-in operator pairs it; there is no open enrolment. The full guide
is [hosts.md](./hosts.md); in short:

1. **Pair another host.** **Pair a runner host** on the dashboard, with a name
   and a label for it, then the one-time command on that machine. A Mac:
   [Mac worker](./mac-worker.md). A Linux machine, x86-64 or ARM64:
   [Linux worker](./linux-worker.md), including the `systemd` unit. Up to 16
   hosts; a machine that is already paired is refused.
2. **Offerings.** Each host reports what its worker measured it can run: Linux
   ARM64 in a container, or Linux x64 in a container. Nothing is decided from a
   name or a label, and nothing runs under emulation. An offering this release
   does not know is shown as not supported and never started.
3. **Labels.** Every runner carries `self-hosted`, its operating system, its
   architecture, `docker-container` and its host's label. A workflow asks for
   one host by that host's label (`[self-hosted, <label>]`), for a kind on any
   host (`[self-hosted, linux, ARM64]` or `[self-hosted, linux, X64]`), or for
   any Linux runner (`[self-hosted, linux]`).
   [The table](./hosts.md#labels-how-a-workflow-asks-for-a-host).
4. **Two hosts under one label.** Drain each host, choose **Rename or
   relabel** on its card, give both the same **extra label** (say `team-ci`),
   and resume. A job with `runs-on: [self-hosted, team-ci]` is taken by
   whichever has an idle runner; drain one and the other goes on serving it.
   Up to 8 extra labels per host; a host's own label stays unique and still
   means that host alone. If the hosts measured different architectures — a Mac
   and an x64 server — the job lands on **either**: it must not depend on the
   architecture, or it names it too (`[self-hosted, team-ci, X64]`), or it
   checks `RUNNER_ARCH` in its first step. Both cards warn about it.
   [Extra labels](./hosts.md#extra-labels-several-hosts-under-one-label).
5. **When hosts share labels, GitHub chooses** among the idle runners that
   carry every label a job names. Running Man does not choose and does not
   predict, and how GitHub chooses has not yet been observed with it. Name a
   host's label when it matters where a job runs.
6. **Per-host rules.** Capacity, Drain and Resume, holds, loss of contact,
   recovery, Unpair and Revoke each act on one host; the others keep serving.
   The repository and the runner image are the same for every host and change
   only while all are drained.

The limits: a remote Linux machine needs the Linux worker installed on it; a
Mac that is not Apple Silicon is still refused; one worker per machine, many
machines; a host's maximum is set on that host.

**Status: not yet accepted** — see the
[acceptance report](../specs/008-runner-host-pool/evidence/acceptance-report-a.md).
No live check has been carried out.
