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

Where the proxy in front of the server signs operators in itself, and that
sign-in lapses while a dashboard is open, the dashboard says "You have been
signed out", stops asking, and loads itself again once. What to set at the
proxy, and what the dashboard does when the server is merely not reached, is in
[Behind a sign-in proxy](./deploy/standalone.md#behind-a-sign-in-proxy).

## 2. Connect GitHub

In the dashboard: **Settings → Create and install GitHub App**, install it on the
private repository, then **Dashboard → Add repositories** and tick it.

**If the repository belongs to an organization**, type the organization's name
under **Owned by organization** before you click (from 0.6.1). The App is then
created under that organization instead of under your own account. A private
App can be installed only on the account that owns it, so this is how the App
stays private and can still be installed on the organization. You must be
allowed to create Apps in the organization. Leave the field empty to create the
App under your own account. The same field is next to **Add another GitHub
App** (from 0.7.0), which adds an App beside the one you have and can be used
while runners run. An App is no longer re-created: see
[several repositories](./several-repositories.md).

GitHub should show exactly these repository permissions:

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

From 0.8.0 the dialog shows **one line to paste on the machine** that does all of
it — fetches the setup script from this project's GitHub release, checks it against
the SHA-256 your server states, installs and pairs the worker, and starts its
service: [Mac](./mac-worker.md#the-short-way-one-command-from-080),
[Linux](./linux-worker.md#the-short-way-one-command-from-080). On Linux it asks for
your password once and gives the worker a user of its own in the `docker` group;
anyone who can use Docker on a machine can take control of it, so use the machine
for runners only. To move a host to your server's version later:
**Update** on the host in the dashboard ([Hosts](./hosts.md#update-a-hosts-worker-from-the-dashboard);
from 0.12.0), or `running-man-worker update --drain` on that machine. Either way your server
drains the host for the update and resumes it: idle runners are withdrawn, a job in progress
finishes first and is never ended, and the host is then served exactly as you had it. Your own
**Drain** and **Resume** are not used for it. **Cancel the update** on the host's card ends it and
resumes at once, until the host has been told to switch.

**Set what each runner is given.** A host paired by hand has no CPU or memory
limit: a job sees every CPU of the engine, and a tool that sizes itself from the
CPU count starts that many workers. On the host:
`running-man-worker resources --cpus 4 --memory 8g`
([CPU, memory and processes](./mac-worker.md#cpu-memory-and-processes)). The one
line above sets both from what the engine has. The host's card shows what is
set under "Per runner".

A CPU limit changes what a job may use (`nproc`, CPU affinity), not what the
system says it has (`/proc/cpuinfo`, Python's `os.cpu_count()`,
`psutil.cpu_count()`): those still count every CPU of the engine. So a runner
with a CPU limit is also given the number as `PYTEST_XDIST_AUTO_NUM_WORKERS`,
which `pytest -n auto` reads first, and as `PYTHON_CPU_COUNT`, which makes
`os.cpu_count()` say it in Python 3.13 and later. A workflow's own `env:` wins, and
`running-man-worker resources --cpu-hints off` turns it off on a host. For any
other tool, size from `nproc` in the workflow
([jobs that count CPUs](./mac-worker.md#jobs-that-count-cpus)).

**The runner's home directory.** GitHub's runner image leaves `/home/runner`
writable by everyone, and some tools (jsii, for one) refuse a cache below such a
directory. The worker closes it to group and others before the runner starts,
with no added privilege; a job step can `chmod` it back
([details](./mac-worker.md#the-runners-home-directory)).

**The runner image.** Runners are started from Running Man's
[runner image](./runner-image.md) of the server's release: GitHub's runner
image plus `python3-venv`, `zstd`, `build-essential`, `xz-utils`, `zip`, `wget`, `rsync` and `file`. It is not a copy of a GitHub-hosted
runner. A job cannot install system packages while runners are hardened, so
what your jobs need beyond it goes into an image of your own, built on top of
it and named in **Settings → Runner image**
([adding to it](./runner-image.md#adding-to-it)).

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

What sleep does to a running job is **unmeasured**: no sleep test was run for
macOS guests or engine runners, and by the owner's choice (2026-12-31) none will
be. Keep a Mac that serves jobs awake
([Mac guide](./mac-worker.md#keep-a-serving-mac-awake)).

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

Coming to 0.15.2 from 0.15.1: no stored-data change. Update the server, then
every worker. On a host that has the sandbox kind on, run `check` afterwards:
its allow list now names GitHub's log storage by one pattern.

Coming to 0.15.1 from 0.15.0: no stored-data change. Only the sandbox kind
changes: update the server, then the worker of every host that has the kind
on. If the kind was turned off there before, run `engine sbx enable` and then
`engine sbx template --replace`.

Coming to 0.15.0 from 0.14.2: no stored-data change. Update the server, then
every worker. A host with the sandbox kind on needs the worker update before
that kind can start a runner; run `check` there afterwards. With scale sets
on, update a host under a scratch job first. See the deployment guide's
upgrade note for what changed.

Coming to 0.14.2 from 0.14.1: no stored-data change. It corrects the sandbox
kind after its second run on a real machine; update the server, then the
worker of every host that has the kind on, and run `engine sbx template` and
`check` there again. Nothing changes for a host that never turned the kind on.

Coming to 0.14.1 from 0.14.0: no stored-data change. It corrects the sandbox
kind after its first run on a real machine; update the server, then the worker
of every host that has the kind on, and run `engine sbx template` and `check`
there again. Nothing changes for a host that never turned the kind on.

Coming to 0.14.0 from 0.13.1: no stored-data change. Server first, then the
workers. The sandbox kind's label is now `linux-sandbox` (per host,
`<host label>-sandbox`) and its default allow list also reaches Docker Hub,
GitHub's container registry and the common package registries; a host that
has the kind on needs server and worker on 0.14.0 together. Nothing changes
for a host that never turned the kind on. See
[engine runners](./engine-runners.md).

Coming to 0.13.1 from 0.13.0: no stored-data change, and no worker has to be
updated. Only the dashboard's look changes: the project's colours, dark by
default, with a light theme behind the sun button in the header.

Coming to 0.13.0 from 0.12.0: **one stored-data change (12)**, which adds four
tables and nine columns for [runner scale sets](./scale-sets.md) (experimental,
off unless `SCALE_SETS` is set) and changes no row. A database it has touched is
not opened by an earlier server, so going back means restoring the copy of the
data taken before the upgrade. **Server first**, workers whenever: nothing a
host sends or is sent changes for scale sets, and with the switch unset the
server asks GitHub and stores exactly what 0.12.0 does. Scale sets were built
against a stand-in for GitHub and **not validated live**: leave the switch
unset unless you mean to try them.

No worker has to be updated for 0.13.0, and a worker of 0.12.0 keeps serving
and can be [updated from the dashboard](./hosts.md#update-a-hosts-worker-from-the-dashboard).
What a worker gains once it is updated, and lacks until then:

- `check` tests the image your server starts runners from (an older worker's
  `check` tests the default it was built with), warns of runners that have no
  CPU or memory limit, and prints one sum of what every kind of runner on the
  host reserves; the host's card shows that sum
  ([Mac guide](./mac-worker.md#cpu-memory-and-processes)).
- A runner with a CPU limit is given `PYTHON_CPU_COUNT` beside
  `PYTEST_XDIST_AUTO_NUM_WORKERS`.
- A switch to a new version that was never made is reported as that ("Nothing
  was switched and nothing was put back"); an older worker reports it as a
  roll-back, as before.
- `update --drain` asks your server whether it can drain before anything is
  fetched, and refuses `--from <directory>` with it
  ([Linux guide](./linux-worker.md#update)).
- The worker knows a version floor below which it is not moved or rolled back
  ([Releasing](./releasing.md)). 0.13.0 sets none.
- A Mac's worker reports the free space of the Mac's own volume, so a Mac
  under 10 GiB is marked low on space ([Activity](./activity.md)).

**A Linux host that is already set up keeps the `systemd` unit it has.**
`update` does not write the unit. The unit of 0.13.0 bounds its starts (20
within 10 minutes, then the service gives up and `status` says so) and names
its `PATH`; a host gets it when `sudo running-man-worker service install`, or
the setup command, is run again on it. That restarts the service once, so do
it while the host holds no job
([Linux guide](./linux-worker.md#troubleshooting)).

0.13.0 also **changes the runner image**
(`ghcr.io/get2knowio/running-man-runner:0.13.0`): it gains `zip`, `wget`,
`rsync` and `file`, and carries the list of its packages with their versions in
`/usr/share/running-man/packages.tsv`. Each host on the default image pulls it
at its next image check and starts nothing new until that check passes; an
image you named in **Settings → Runner image** stays. Its size with the four
packages has not been measured ([the runner image](./runner-image.md)).
[macOS guests](./macos-jobs.md) stay off until you turn the kind on on a Mac,
and have still not been run on one.

Two things read differently in the dashboard. With **one repository served**,
the spend total reads "at least" and names the repository while its
observation is behind, as it already did with several; the figure, and what a
budget acts on, are unchanged ([cloud runners](./cloud-runners.md)). And
behind a sign-in proxy, a page with a form asks `GET /api/session` once when a
form is typed in and nothing was answered for fifteen seconds, so that a lapsed
sign-in is said before you save
([standalone](./deploy/standalone.md#behind-a-sign-in-proxy)).

Coming to 0.12.0 from 0.11.1: **one stored-data change (11)**, which adds two tables
and two columns and changes no row; a database it has touched is not opened by an earlier
server, so going back means restoring the copy of the data taken before the upgrade. **Server
first**, workers whenever: the upgrade itself updates no host, holds none and starts or stops
nothing. Afterwards each host that is behind says so, and **Update** on its card (or **Update all
that are behind**) [drains it, updates it and resumes it](./hosts.md#update-a-hosts-worker-from-the-dashboard);
nothing happens until someone presses it. Every worker older than this release (0.8.0 up to
0.11.1) does not take that instruction yet: it has to be updated once on its machine first, as
its card says, and is not drained for that by the server: drain it yourself and resume it
afterwards. Workers that are not being updated are answered exactly as before.

0.12.0 also **changes the runner image**: it gains `build-essential` (a C and
C++ compiler and `make`) and `xz-utils`, for jobs that build a package from
source or unpack an xz archive. Each host on the default image pulls it at its
next image check (about 561 MB for linux/amd64, of which about 110 MB is new
where it has the 0.11.1 image) and starts nothing new until that check passes;
an image you named in **Settings → Runner image** stays. And a worker of this
release on a Mac can offer [macOS guests](./macos-jobs.md): that kind is off,
with a maximum of 0, until you turn it on on that Mac.

Coming to 0.11.1 from 0.11.0 (CPU hints): no migration, and server and
workers in either order. A worker of this release gives a runner **that has a
CPU limit** one more environment variable, `PYTEST_XDIST_AUTO_NUM_WORKERS`, set
to that limit, so `pytest -n auto` starts as many workers as the runner has
CPUs instead of as many as the engine has
([jobs that count CPUs](./mac-worker.md#jobs-that-count-cpus)). A job that set
the variable itself keeps its own value. A host with no CPU limit starts its
runners exactly as before. Turn it off on a host with
`running-man-worker resources --cpu-hints off`; while it is off, turn it on
again before going back to an older worker, which cannot read the file
otherwise. An older server ignores what the new worker says of hints, and a
card shows "CPU hints" only when both know of them.

Coming to 0.11.0, the first release that has a [runner image](./runner-image.md),
from an earlier one: no migration, and going back is starting the earlier
version on the same data. **The server's upgrade is what changes the image.**
If no image was ever named in **Settings → Runner image**, every host moves
from GitHub's runner image to Running Man's, which adds `python3-venv` and
`zstd`; an image you named stays. Each host pulls the new image (about 466 MB
for its architecture, less where it has GitHub's image of the same runner
version) during the check it is asked for after the server restarts, and
starts nothing until that check has passed. Workers need no update for it.
To keep GitHub's image as it is, name it by version in Settings while drained,
before or after: `ghcr.io/actions/actions-runner:2.339.1`.

Coming to 0.10.1 from 0.10.0 or 0.9.2: no migration, either order, and going
back is starting the earlier version on the same data. **Update the workers
too**: from 0.10.1 a runner's home directory is closed to group and others
before the runner starts. GitHub's runner image ships it open to everyone, and
tools that refuse a cache under such a directory failed in jobs that pass on
hosted runners. An open dashboard now notices a sign-in that has lapsed at a
proxy in front of it, stops asking, says so and reloads once; when the server
cannot be reached it asks less and less often and marks what it shows as old.

Coming to 0.10.0 from 0.9.2: no migration, and going back is starting 0.9.2
again on the same data. Server and workers go in either order; a worker of
0.9.0 or later needs no update and nothing about its containers changes. What
is new is in the worker: on an Apple Silicon Mac, a 0.10.0 worker can offer a
second kind of runner, an **engine runner**, where each job runs in its own
`sbx` sandbox with a container engine of its own. It is off until you run
`running-man-worker engine sbx enable` on that Mac, its maximum starts at 0,
and it is held, with the reason and the command shown on the host's row, until
every check passes. It is experimental: nothing of it has been validated
against a real `sbx` by the project, and the acceptance checklist is pending.
Host labels `linux-engine`, `sbx-sandbox`, `proxmox-vm` and any label ending in
`-engine` were reserved by that release; a host that already carries a reserved
label holds engine runners everywhere until the label is changed. **Changed
in 0.14.0**, before the kind was on anywhere: the kind's label is
`linux-sandbox` and a host's is `<host label>-sandbox`, so the reserved labels
are now `linux-sandbox`, `sbx-sandbox`, `proxmox-vm` and any label ending in
`-sandbox`; `linux-engine` and labels ending in `-engine` are ordinary labels
again, and no runner is registered with them. See
[engine runners](./engine-runners.md).

Coming to 0.9.2 from 0.9.1 (the whole landscape on the home page): no
migration, nothing on the worker interface, and going back is starting 0.9.1
again on the same data. Reload the dashboard afterwards. **Nothing changes in
what is served or where runners register; only the page does.** The dashboard
no longer shows one repository's name in its header: it counts hosts, runners,
and the repositories and accounts served, says in one strip what needs a look,
lists every runner under its host with the repository it works for, and every
account and repository with its waiting and running jobs. The word "primary"
is gone. The one repository the cloud switch, the budgets, GitHub's billing
figures and the heartbeat still act on is named where that matters ("The cloud
switch is kept in …"), and **Settings → Primary repository** is now
**Settings → Where the cloud switch is kept**: the same control, and a saved
link to its old address still opens it. A first repository is added with
**Add repositories** like any other. The cloud switch and Availability cards
are under **Cost and cloud** on the same page, opened when something there
needs a decision. A host's row no longer says "version differs" for a worker
on another patch of the same release; it still says when a worker is too old
to be given runners, or too old to measure its machine. See [several repositories](./several-repositories.md#the-dashboard-is-the-whole-landscape).
The card of waiting jobs is bounded and sorted by whom a job waits for: jobs
that asked for cloud runners are one line, not findings; identical asks are one
row; a finding can be hidden in the browser until it changes. The Activity
"jobs waiting" line says "at least N" where a repository could not be fully
read, instead of "not known". A runner that has ended but is still listed says
how it ended, then why it is still there.

Coming to 0.9.1 from 0.9.0: no migration, and going back is starting 0.9.0 again
on the same data. Reload the dashboard afterwards. Three things change. The
Activity graphs keep measurements that arrive late, so their lines stay whole on
a page left open. Spend, waiting jobs and savings now count **every repository
served**, so the month's figure can rise; a budget that only the wider count
carried past its amount is held until the count 0.9.0 kept would have reached
it, and changing the budget's amount ends the hold (see
[cloud-runners.md](cloud-runners.md)). A total that cannot be complete says "at
least". A host may now offer several kinds of runner; hosts with one kind, which
is every host today, behave as before. Workers need no update.

Coming to 0.9.0 from 0.8.x: a minor release **with a migration** (10). **Copy
`DATA_DIR` before upgrading the server**: the migration only adds three tables
and changes nothing that was there, but once it has run, 0.8.x refuses to open
the database, so going back means putting that copy back. Then upgrade the
server; the workers can follow in any order, or not at all. From 0.9.0 a worker
measures its machine's CPU and memory every 15 seconds and sends them with its
poll, and the server keeps an hour, a day and a week of that and of the
runners' states ([what each number means](./activity.md)). **A worker older
than 0.9.0 keeps working exactly as before** and its host reads "not reported"
for CPU and memory; nothing needs re-pairing. A 0.9.0 worker against an older
server is also fine: the server ignores what it does not know. The
dashboard's **Activity** panel draws it for all hosts or the ones you choose,
and `running-man-worker activity` shows a host's own measurements. The runners
table's **For** column now says, for a busy runner, which repository its job
comes from — with the workflow and a link once the server has seen them — and
for an idle one what it is registered for. A group's busy runner reads "not
known yet" for the few seconds until its job is found; that search now covers
every repository of the group, where before only the first was searched
promptly.

Coming to 0.8.3 from 0.8.2: only the web app changed. A host's row says what
its runners are before what the machine is, so a Mac reads "Linux ARM64 Docker ·
on macOS" and no longer as if it offered macOS runners. No migration, nothing
on the worker interface, and going back is starting 0.8.2 again.

Coming to 0.8.2 from 0.8.1: a patch, with **no migration** — the database stays
at migration 9, no copy of `DATA_DIR` is needed, and going back is starting
0.8.1 on the same data. Nothing on the worker interface changed: upgrade the
server and the workers in either order, or leave the workers. Nothing is moved
by the upgrade itself.

**Before going back to 0.8.1 once the primary repository is in a runner
group**, know what 0.8.1 does with that (tried with the 0.8.1 code against the
in-memory GitHub, not on GitHub): it serves the group and registers into it as
into any group, and it still registers nothing more when the group is changed
in GitHub. But while that group is the only thing served, 0.8.1 does **not
withdraw the idle runners already registered in a group that was changed**: a
fault of 0.8.1 that the primary repository's own row used to hide, fixed in
0.8.2. If you run 0.8.1 in that state and the group's row reads "changed",
press **Put the group back** or drain the hosts at once. And replacing a lone
primary repository in Settings under 0.8.1 leaves the earlier one served in
its group: untick it under **Add repositories**. Nothing takes a repository
out of a group and back to a row of its own; 0.8.1 has no need of that to
serve it.

What changes:

- **An organization served repository by repository can be moved into one
  runner group, the primary repository included.** If you added a second
  repository of your organization before the App had the organization
  permission "Self-hosted runners: Read and write", both are served on their
  own, with two runners per host kept ready instead of one. Each row now says
  so. Once an owner of the organization has granted the permission (Settings →
  GitHub App installations shows it as granted; Running Man asks GitHub every
  ten minutes and whenever Settings is opened), the rows offer **Move to a
  runner group**: press it, then **Move now**. Idle runners are exchanged for
  runners of the group; a running job finishes first. See
  [several-repositories.md](several-repositories.md#moving-an-organization-into-its-runner-group-082).
- **The primary repository can be in its organization's group.** "Primary"
  says what the cloud switch, the budgets, reported spend and the heartbeat
  act on. A repository served alone is served exactly as before. The primary
  repository's row has a link to where it is changed; changing it moves no
  runner.
- **The cloud switch says "Not known" at once** when the primary repository
  can no longer be reached, also right after a restart; what was read before
  is shown as an earlier reading. 0.8.1 showed that reading as the state for
  up to five minutes.
- **A host that went away while GitHub refuses or does not answer** no longer
  has each of its idle runners asked about every 15 seconds: the place is
  asked about by its listing, at most every 30 seconds (no answer) or five
  minutes (refused).

Coming to 0.8.1 from 0.8.0: a patch, with **no migration** — the database stays
at migration 9, no copy of `DATA_DIR` is needed, and going back is starting
0.8.0 on the same data. Nothing on the worker interface changed: upgrade the
server and the workers in either order, or leave the workers. What changes:

- **A repository is listed under the account that owns it.** If your first
  repository belongs to one account and your GitHub App is installed on
  another (the App was replaced under 0.6.x while the repository stayed
  connected), 0.7.0 and 0.8.0 listed it under the App's account. 0.8.1 lists
  it under its owner, with one line: "Reached through an App installed on
  <account>, which cannot see it." Nothing is rewritten in the database; the
  owner is read from the repository's name. An App installed on one account
  cannot be given a repository of another, so the way on is: **Choose
  repositories** on the dashboard and tick the repositories the App does
  reach (no drain needed); **Settings → Primary repository**, choose one of
  them, and confirm leaving the switch variable of the old repository as it
  is (it cannot be read there, so Running Man does not say what it holds);
  then **Choose repositories** again and untick the old one, which is
  listed there with the reason. Until then the cloud switch panel reads
  "Not known: the repository can no longer be reached", and a host that is
  held says the same three steps. The cloud switch, the budgets and reported
  spend act on the new primary repository from that moment, the budgets
  themselves unchanged; the heartbeat is set per repository and is off for
  the new one until you turn it on; the switch variable in the old
  repository is left as it is and no longer read. To keep the old
  repository instead, install an App on its owner (**Settings → Another
  GitHub App**), which is a separate matter from this upgrade.
- **The image has a build attestation** (see [releasing.md](./releasing.md)).
- On the dashboard, a host's slots are drawn as one meter, and a narrow
  screen shows a host's kind, system and architecture in full.

Coming to 0.8.0 from 0.7.0: **there is no migration.** The database stays at
migration 9, so no copy of `DATA_DIR` is needed for this upgrade, and going back
to 0.7.0 is starting the 0.7.0 server on the same data. Upgrade the server; the
workers can follow in any order, or stay. A worker older than 0.8.0 is served as
before: 0.8.0 adds two requests to the worker interface and one optional part to
a poll, and an older worker sends none of them. What to know:

- **Hosts that are paired stay as they are.** They keep their pairing, their
  labels and their capacity, they stay where the binary was put by hand, and
  step 3 above is still how they are upgraded. Such a host cannot replace its
  own program (`running-man-worker update` says so and changes nothing).
- **Moving a Linux host to the managed install is optional and is one command**,
  with no code: the worker of 0.8.0, `running-man-worker setup`, run on the host
  **as the user the host was paired as** (the `User=` of the unit you wrote),
  who must be able to use `sudo`. It keeps the pairing, moves it to the service
  account, puts the program in `/opt/running-man`, and replaces the unit.
  Drain the host first: setup refuses while a runner is running there, because
  the worker is stopped for the move. Run as anyone else, setup finds the unit
  and not the pairing, and refuses rather than pair the machine a second time;
  it says the two ways on. If the earlier program is at
  `/usr/local/bin/running-man-worker`, setup leaves it and says so; remove it
  and run `setup` again, so that the name starts the managed program. A unit
  you wrote under another name is yours to remove; setup does not look for
  it. [Linux hosts](./linux-worker.md) has the whole procedure.
- **New hosts** take the one line the pairing dialog shows. It needs a server
  that was built by the release workflow (the published image is); a server
  built from source shows the steps by hand instead and says why.
- **A 0.8.0 worker with a 0.7.0 server** pairs and runs. `setup` and `remove`
  ask the server two things 0.7.0 does not know; they say that the server is
  older and go on with what the machine itself can tell.
- The dashboard's pairing dialog changed; see the next paragraph if you pair
  by hand or from a script.

Coming to 0.8.0, pairing by hand: **the worker no longer takes the pairing code
as an argument.** `running-man-worker pair '<code>'`, the line every release before
0.8.0 showed, is refused by a 0.8.0 worker before anything is sent, with exit
code 2: an argument can be read by other users of the machine while the command
runs and stays in the shell's history, so the worker does not use the code, does
not repeat it, and says to ask the dashboard for a new command. The accepted
ways are `running-man-worker pair`, which asks for the code and does not show
it, `running-man-worker pair --code-stdin`, which reads it from standard input,
and `setup`, which takes it the same two ways. What this means between releases:

- **A server older than 0.8.0 with a 0.8.0 worker:** the dialog still shows
  `running-man-worker pair '<code>'`. Do not paste that line. Run
  `running-man-worker pair` and paste only the code — the part between the
  quotes, beginning `rmpair1.` — when it asks. (Add `--allow-insecure-loopback`
  or `--ca-cert <file>` if the line had them.)
- **A 0.8.0 server with an older worker:** the dialog shows
  `running-man-worker pair` and the code apart. A worker before 0.8.0 has no
  prompt and answers with its usage text; replace the worker first, or use the
  one line the dialog shows, which fetches the 0.8.0 worker.
- **A script that ran `pair '<code>'`** stops working with a 0.8.0 worker. Pipe
  the code instead: `running-man-worker pair --code-stdin`.
- Hosts that are already paired are not affected: nothing pairs again at an
  upgrade.

Coming to 0.7.0 from 0.6.x: upgrade the server; the workers can follow in any
order, or stay, because the worker interface did not change. **The database is
migrated on start (migration 9)**: the GitHub App moves, with its sealed key
unchanged, into a table that can hold several; the connected repository becomes
the first served repository and the **primary** one. Nothing is written to
GitHub, no host is paired again, and runners that were running go on. **Keep a copy
of `DATA_DIR` from before the upgrade if you may go back**: restoring that copy
is the only way back to 0.6.x.

What a 0.6.x server does if it is started on the migrated database, exactly:
it does **not** refuse it, because no release before 0.7.0 looks at how new a
database is. It finds no GitHub App (the App was moved to a table it does not
read), so it registers nothing and **shows the first-run screen, offering to
create a GitHub App**. **Do not create an App there.** Stop that server, then
either put the copy of `DATA_DIR` from before the upgrade back and start 0.6.x
on it, or start 0.7.0 again, which finds everything as it left it.

From 0.7.0 on this cannot happen silently again: a server started on a database
that a **newer** release has migrated **refuses to start**. It writes one line,
`database_newer`, naming the database's schema version and the one it knows,
and telling you to run the newer server or restore the copy of `DATA_DIR` taken
before the upgrade; it exits with status 1 and changes nothing in the database.
So from 0.7.0, going back across a release that migrates the database always
means restoring the copy taken before that upgrade, even when the migration
only adds something. What to know about 0.7.0 itself:

- With only that one repository served, everything behaves as in 0.6.x.
- **Re-create GitHub App is gone.** Add another App instead; the old address
  answers that it is gone.
- The repository you had stays registered at repository level, even when an
  organization owns it. Further repositories of an organization are served from
  a runner group, which needs one more permission on the App: see
  [several repositories](./several-repositories.md).
- If the App can no longer see the connected repository, the dashboard now says
  **App cannot see it** on the repository's row, with **Choose repositories**,
  instead of "waiting for GitHub to be reachable"; and it asks GitHub again at
  a growing interval instead of every few seconds.
- The cloud switch, budgets, reported spend and heartbeat keep acting on the
  primary repository only.

Coming to 0.6.2 from 0.6.1: only the web app's look changes (hosts as one
table of rows that open, long explanations behind a disclosure). No migration;
workers need no upgrade.

Coming to 0.6.1 from 0.6.0: a patch. Upgrade the server and the workers in
either order; a 0.6.0 worker works with a 0.6.1 server and the other way round.
**The database is migrated on start, by one added column** (`extra_labels` on
the pairing codes, with a default); nothing else is changed, nothing is written
to GitHub, and a 0.6.0 server can still open the database if you go back. No
environment variable is new. What you may notice:

- The availability heartbeat no longer stops for good on a passing 401, 403 or
  404; it waits and asks again, and stops only when GitHub says the workflow
  cannot be dispatched or does not find it twice in a row. A ref typed as
  `refs/heads/<branch>` is read as the branch; a tag is refused.
- Settings takes the organization that is to own the GitHub App, at creation
  and at re-creation; nothing changes for an App that exists.
- The pairing dialog takes extra labels; a label an earlier release let you
  choose and 0.6.0 reserved is shown with a warning on its host's card.
- Workers: the Linux x64 worker has a
  [baseline build](./linux-worker.md#1-get-the-worker) for CPUs without AVX2;
  an engine that refuses the worker's user is named (`engine_not_permitted`) with
  what to do; the worker's own probe containers are started with a process
  limit and no new privileges, the isolation probe's without capabilities; after `--cpus` is
  changed while runners are up, the next runner gets CPUs that nobody holds.
- On a Mac, replacing the binary can make macOS ask again whether the worker may
  use the [local network](./mac-worker.md#macos-asks-whether-the-worker-may-use-the-local-network).

Coming to 0.6.0, the [availability heartbeat](#14-availability-heartbeat) is
there and off: nothing about it changes anything until you turn it on. It has no
table of its own and no environment variable, and asks nothing of the worker.
No GitHub App requests the permission it needs, whether created by this release
or an earlier one: Settings names "Actions: Read and write" as optional, and
the App's owner adds it in GitHub only if the heartbeat is turned on.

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

A host set up with the one line (0.8.0): on the machine, `running-man-worker remove`
(`sudo running-man-worker remove` on Linux). It drains, waits, unpairs and removes
what setup made, and replaces steps 1 and 2 for that host.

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
- The switch acts on one repository, the first one connected. Waiting jobs,
  the spend estimate and the own-runner figures count **every repository
  served**, each from when it was first looked at; a total that cannot be
  complete reads "at least", is marked **incomplete** and names what is
  missing, a repository that is not being looked at included.
  [What is counted](./cloud-runners.md#what-is-counted).
- After an upgrade from 0.9.0 or earlier with several repositories served, the
  spend figure can rise without more being spent. A budget reached by that
  alone does not switch back at once: it waits until the figure, less what was
  only counted, reaches the budget, or until you change the budget. No other
  budget waits for it.
  [When more began to be counted](./cloud-runners.md#what-is-counted).
- With the first repository's GitHub App removed, no switch-back time and no
  budget can act: the dashboard says so.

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

### Jobs that need a container engine

A container runner has no container engine, and Running Man never mounts the host's Docker socket
into one. For a job that runs `docker build` or `docker run`, an Apple Silicon Mac can offer
**engine runners** (`runs-on: [self-hosted, linux-sandbox, ARM64]`): each job gets a virtual machine
of its own with an engine inside. The kind is turned on on the Mac, by its owner, and is held
whenever one of its safety checks was not measured true. It uses Docker's `sbx` under Docker's
terms — accepted for now; not for commercial or multi-tenant use until re-read — and has not been
validated live. See [engine-runners.md](./engine-runners.md).

**Which kind a job that builds container images needs**, said plainly:

| Where the job runs | What it can use today |
| --- | --- |
| A container runner, on any host (`docker-container`) | **None.** The runner has no engine socket and is never started privileged — by design, and that does not change. A step that runs `docker build`, `docker run` or `docker compose` has no engine to talk to and fails |
| An Apple Silicon Mac | The sandboxed engine kind, `runs-on: [self-hosted, linux-sandbox, ARM64]`, **where the Mac's owner has turned it on**. Built; not validated live |
| A Linux host | **Nothing yet.** Planned, each as an issue: Docker's `sbx` on one bare-metal Linux host, tried first (issue #150); a kind that makes a throwaway Incus (LXC) instance per job (issue #243); and the hypervisor method, a throwaway virtual machine per job (issue #149) |

Until a Linux kind exists, send such a job to a Mac's engine kind or to a cloud
destination ([cloud runners](./cloud-runners.md)); a job that names a kind no
host offers waits, it does not fail.

### Jobs that size themselves from memory

A memory limit on a runner (`running-man-worker resources --memory 8g`) is a
ceiling the kernel enforces, not a number the job is told. **What it does:**
when the processes of the runner's container together need more than the limit
— there is no swap on top — the kernel kills processes in that container.
**What it does not change:** what the system *says* it has. A tool that reads
total or free memory (`/proc/meminfo`, `free`) still sees the memory of the
whole container engine: the machine's on a Linux host, the engine's virtual
machine's on a Mac. So a tool that sizes its heap, its caches or its number of
workers from that figure plans for more than the runner may use.

**How it shows up:** a step that dies in the middle of a run with no error of
its own — typically exit code 137 (128 + 9: the process was killed with
`SIGKILL`) — or a test run whose workers disappear one by one. The other
runners and the host are not affected; that is what the limit is for.

**What a workflow can set for its own tools.** Give the tool its budget
yourself, below the runner's limit, in the workflow that knows what it runs:

```yaml
env:
  NODE_OPTIONS: --max-old-space-size=4096   # Node.js: V8's old-space limit, in MiB
  GOMEMLIMIT: 6GiB                          # Go: a soft limit for the memory the Go runtime manages
```

and run fewer things at once where each takes its own share: a lower `-j` for
`make`, fewer test workers. A soft limit such as `GOMEMLIMIT` makes the
runtime collect sooner; it does not stop a program that truly needs more.

**Running Man sets no memory variable**, by the owner's decision (2026-12-31).
The [CPU hint](./mac-worker.md#jobs-that-count-cpus) works because its variable
means one thing to one tool and a workflow's own value wins. Nothing like it
exists for memory: the variables that would do it are shared ones — `NODE_OPTIONS`
carries every other Node.js option a job sets — and a value from Running Man
would replace or be replaced by the job's own. So Running Man never sets
`NODE_OPTIONS` or any other shared variable; the lines above belong in the
workflow.

## 14. Availability heartbeat

Optional, and off unless you turn it on. If a workflow of yours decides between
your own runners and a paid fallback by asking "did the heartbeat workflow
succeed in the last N minutes?", Running Man can be what starts that heartbeat:
while at least one host is in contact, started and has an idle runner, it
dispatches the one workflow file you name, about once every interval. It is one
heartbeat for all the hosts together, not one for each. The full
guide is [availability-heartbeat.md](./availability-heartbeat.md); in short:

1. **Add the heartbeat workflow** to the default branch: a single job on
   `[self-hosted, <your label>]` that runs one `echo`, with `workflow_dispatch`.
   [The heartbeat workflow](./availability-heartbeat.md#the-heartbeat-workflow).
2. **Grant the permission** "Actions: Read and write" to the App, without
   re-creating it. No App has it until its owner adds it: Running Man does not
   request it when it creates an App.
   [The permission](./availability-heartbeat.md#the-permission-and-what-else-it-allows).
3. **Turn it on** in Settings → Availability heartbeat: the file name, the ref
   (empty for the default branch), the interval (5 to 60 minutes, default 10),
   and the **label** the workflow's job asks for. With the label set, only hosts
   whose runners carry it count; set it whenever your hosts do not all carry it
   — for instance when the job names an extra label only some hosts share.
   Without it Running Man may dispatch a heartbeat no runner can take, which
   then sits queued.
4. **Read the line** on the dashboard's Availability card: when it last
   dispatched and last saw a success, or why it is not dispatching.

What to keep in mind:

- **The permission allows more than the heartbeat uses**: re-running and
  cancelling runs, dispatching any workflow with a `workflow_dispatch` trigger,
  and disabling workflows. Running Man dispatches the one named workflow and
  nothing else. Guard your other dispatchable workflows against a bot actor.
- **Each heartbeat uses up one runner** for a few seconds, on whichever host
  GitHub hands it to, and that host replaces it. With a capacity of 1, a job
  that arrives at that moment waits for the replacement.
- It dispatches **only while some host has an idle runner**. One host is
  enough: drain one and the heartbeat goes on from another. When every runner
  is busy, or every host is drained or away, no heartbeat is sent, and that is
  the signal.
- **Saving the setting dispatches nothing by itself.** The next heartbeat is
  still one interval after the last success and the last dispatch.
- It **stops with a warning** when GitHub answers that the permission is
  missing (403), the workflow does not exist (404), or the workflow has no
  `workflow_dispatch` trigger (422).
- Your router's window should be at least twice the interval.

**Status: not checked against GitHub.** The heartbeat has been exercised
against an in-memory stand-in for GitHub and stand-in hosts only. No live
dispatch has been carried out, with one host or with several.
