# Operator guide

From a clean machine to a working installation, and back to nothing. You need one
Apple Silicon Mac and one private GitHub repository you administer. A second
machine, a public address and a cloud service are not needed, and neither is any
particular hosting platform.

> The installation described here has **not yet been qualified** on real
> hardware: see the [qualification report](../specs/004-sleep-recovery-qualification/evidence/qualification-report.md).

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

The runner host is your Apple Silicon Mac. It runs Linux ARM64 jobs in Docker,
not macOS jobs. Install the worker and pair it (**Pair a runner host** in the
dashboard): [Mac worker](./mac-worker.md), steps 1 to 3. The
server and the worker should be the same version; the dashboard shows both.

Replacing a self-hosted runner you already have? Set the deployment label to the
label your workflows already use, and they need no change:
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
`.github/workflows/` on the repository's default branch, choose **Start** in the
dashboard, and run the workflow in GitHub. It passes only on native linux/arm64.
Then try the [negative test](./negative-test.md). For a real build, add
[running-man-build.yml](./proof-workflow/running-man-build.yml) with its sample.

## 6. Capacity and draining

[Running capacity](./capacity.md): **Start**, the number of runners, the Mac's own
limit, **Drain** and **Resume**.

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
| Allowed | When the pool is not started and nothing is left | Always |
| Effect | The credential ends | The credential ends at once, the pool stops, idle runners are withdrawn |
| A running job | There is none | Is interrupted |
| Containers on the Mac | Already removed | Stay until removed on the Mac |

To unpair: **Drain**, choose **Unpair**, then run `running-man-worker unpair` on
the Mac. After revoking, run on the Mac, if you still have it:

```sh
running-man-worker service uninstall
running-man-worker cleanup
running-man-worker unpair
```

## 9. Removing a leftover by hand

Running Man removes only what it has a record of. It recognises its own like this:

- **In GitHub** — a runner named `rm-<mac>-<random>` whose name or id is on this
  server's records.
- **On the Mac** — containers and networks labelled `running-man.runner`.

Something that looks like its own but has no record is listed on the dashboard
under **Not ours — not touched** and left alone. To remove one yourself:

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

Upgrade the server and the worker to the same release, server first.

1. **Drain** and wait for **drained**.
2. Server: [upgrade or re-apply](./deploy/standalone.md#upgrade-or-re-apply).
3. Mac: replace the `running-man-worker` binary, then
   `running-man-worker service install` again.
4. **Resume**.

Coming from 0.2, which has no **Drain**: instead of step 1, wait until no runner
is active and stop the worker with Ctrl-C. After step 3, click **Start**.

A worker older than 0.4.0 is given nothing to start by a newer server, and the
dashboard says it must be updated. Its token moves from the file into the
Keychain the first time the new worker runs.

Coming to 0.5.2: nothing changes until you turn the
[availability heartbeat](#13-availability-heartbeat) on. The database is not
migrated, there is no new environment variable, and the worker is unchanged, so
only the server needs upgrading. A GitHub App **created** by 0.5.2 requests
"Actions: Read and write" instead of Read-only; an existing App keeps what it
has, and Settings names the permission as optional.

Coming to 0.5.1: **`sudo` stops working in jobs.** Every runner the new worker
starts is hardened: no new privileges, no capabilities, at most 4096 processes.
The default image runs as an ordinary user and relied on `sudo` for anything
that needs root, such as `sudo apt-get install`. If your jobs need that, either
use an image that already contains what they install, or run
`running-man-worker hardening off` on the Mac before you resume. Nothing else
changes until you set it: CPU and memory stay unlimited unless you run
`running-man-worker resources`. See
[what each runner is given](./mac-worker.md#what-each-runner-is-given). The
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

## 11. Remove everything

In this order:

1. Dashboard: **Drain**, wait for **drained**, then **Unpair**.
2. Mac:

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

## 13. Availability heartbeat

Optional, and off unless you turn it on. If a workflow of yours decides between
your own runners and a paid fallback by asking "did the heartbeat workflow
succeed in the last N minutes?", Running Man can be what starts that heartbeat:
while the Mac is in contact, the pool is started and a runner is idle, it
dispatches the one workflow file you name, about once every interval. The full
guide is [availability-heartbeat.md](./availability-heartbeat.md); in short:

1. **Add the heartbeat workflow** to the default branch: a single job on
   `[self-hosted, <your label>]` that runs one `echo`, with `workflow_dispatch`.
   [The heartbeat workflow](./availability-heartbeat.md#the-heartbeat-workflow).
2. **Grant the permission** "Actions: Read and write" to the App, without
   re-creating it.
   [The permission](./availability-heartbeat.md#the-permission-and-what-else-it-allows).
3. **Turn it on** in Settings → Availability heartbeat: the file name, the ref
   (empty for the default branch) and the interval (5 to 60 minutes, default 10).
4. **Read the line** on the dashboard's Availability card: when it last
   dispatched and last saw a success, or why it is not dispatching.

What to keep in mind:

- **The permission allows more than the heartbeat uses**: re-running and
  cancelling runs, dispatching any workflow with a `workflow_dispatch` trigger,
  and disabling workflows. Running Man dispatches the one named workflow and
  nothing else. Guard your other dispatchable workflows against a bot actor.
- **Each heartbeat uses up one runner** for a few seconds, and the pool
  replaces it. With a capacity of 1, a job that arrives at that moment waits
  for the replacement.
- It dispatches **only while a runner is idle**. When every runner is busy, or
  the pool is drained, or the Mac is away, no heartbeat is sent, and that is
  the signal.
- It **stops with a warning** when GitHub answers that the permission is
  missing (403), the workflow does not exist (404), or the workflow has no
  `workflow_dispatch` trigger (422).
- Your router's window should be at least twice the interval.

**Status: not checked against GitHub.** The heartbeat has been exercised
against an in-memory stand-in for GitHub only. No live dispatch has been
carried out.
