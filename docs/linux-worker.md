# Set up the Linux worker

The worker is one program on the Linux machine. It only makes outbound HTTPS
calls to your Running Man server; nothing needs to reach the machine. It runs
runners with that machine's own Docker.

A Linux host offers **Linux runners in a container, of the machine's own
architecture**: x64 on an x86-64 machine, ARM64 on an ARM64 machine. Nothing is
run under emulation.

> The Linux worker has not yet been run on a real machine under `systemd`: check
> A-12 of the [acceptance report](../specs/008-runner-host-pool/evidence/acceptance-report-a.md)
> is pending. Its measurements are tested against output recorded from a real
> x86-64 machine and, for ARM64, against output written by hand from the
> kernel's documented format.

## The short way: one command (from 0.8.0)

On the dashboard choose **Pair a runner host**, then paste the line it shows into a
terminal on the machine, **as yourself** — not as root, and without opening a shell
as another user:

```sh
d=$(mktemp -d) && curl -fsSL -o "$d/install.sh" https://github.com/get2knowio/running-man/releases/download/v<version>/install.sh \
  && echo "<sha256 of install.sh>  $d/install.sh" | sha256sum -c - >/dev/null \
  && RUNNING_MAN_SUMS=<sha256 of SHA256SUMS> RUNNING_MAN_PAIR='<pairing code>' sh "$d/install.sh"
```

| Part | Does |
| --- | --- |
| `d=$(mktemp -d)` | a private temporary directory |
| `curl … install.sh` | fetches the setup script of your server's version **from this project's GitHub release**. Your Running Man server sends nothing that is run |
| `echo "<sha256>  …" \| sha256sum -c -` | checks the script against the SHA-256 your server states; the script runs only if it matches |
| `RUNNING_MAN_SUMS=…` | the SHA-256 of the release's `SHA256SUMS` as your server's image has it: the worker must match the release **and** your server |
| `RUNNING_MAN_PAIR='…'` | the one-time pairing code. The script hands it to the worker on standard input. It is never an argument of any program and is never printed. The line itself, like any typed line, stays in your shell's history, with a code that has been used by then; the dialog's **Without the code in the command** asks for the code on the machine instead |
| `sh "$d/install.sh"` | runs the script |

What then happens, in fourteen numbered steps it prints as it goes:

1. **As you, with no administrator rights**: the script measures the machine (operating system,
   processor, `systemd`), picks the worker built for it — `running-man-worker-linux-x64` where the
   processor has AVX2, `running-man-worker-linux-x64-baseline` where it does not,
   `running-man-worker-linux-arm64` on ARM64 — downloads it and `SHA256SUMS`, verifies both, and
   runs the verified worker once.
2. The worker says what it needs administrator rights for, and **asks once** (`sudo`).
3. **As the administrator**: it creates a user of its own, `running-man`, which cannot log in, and
   adds it to the `docker` group; puts the program in `/opt/running-man`; installs a `systemd`
   service that starts at boot.
4. **As `running-man`**: it asks the container engine what the machine has, pairs, and sets the
   limits it proposes from that measurement — never more than the machine has.

> **The `docker` group is root.** Anyone who can use Docker on a machine can take control of that
> machine. The worker's user is in that group because starting runners needs it. Use the machine
> for runners only, and treat the `running-man` user as you would treat root. You are **not** added
> to the group.

Run the same line — or just `running-man-worker setup` — again at any time: it repairs what is
missing and never pairs twice. A refusal leaves nothing half-installed and says why.

**A machine that was paired by hand** keeps its pairing; setup moves it to the service user. Run
`running-man-worker setup` (the 0.8.0 worker, no code) **as the user that paired it**, and drain
the host first: setup refuses while a runner is running there, because the worker is stopped for
the move. If a unit named `running-man-worker.service` is there and the pairing is not in your own
home, setup refuses rather than pair the machine a second time, and says what to do. An earlier
program at `/usr/local/bin/running-man-worker` is left where it is and named; remove it and run
setup again, so that the name starts the managed program.

Afterwards:

```sh
sudo -u running-man running-man-worker status      # the pairing is that user's
sudo running-man-worker service status             # or: systemctl status running-man-worker
sudo running-man-worker service logs               # or: journalctl -u running-man-worker
```

Options go in `RUNNING_MAN_SETUP_ARGS`, before `sh`: `--max <1-8>`, `--cpus <n>`, `--memory <size>`
in place of the proposal, `--account <name>` for another user name, `--json` for one record a step.
`RUNNING_MAN_CA_CERT=<file>` names a private certificate authority. If you would rather not have
the code in the line you paste, the dialog has a form without it: the worker then asks for the
code and does not show it.

The pasted line puts the code in the environment of the script's own process, which you and root
can read while it runs; it is not in any program's arguments, so other users' `ps` does not show it.
It works once and expires after ten minutes.

**No `systemd`, or you want to do it by hand?** The numbered sections below still work.

### Update

```sh
sudo -u running-man running-man-worker update            # to your server's version
sudo -u running-man running-man-worker update --drain    # the same, and the server drains and resumes the host
sudo -u running-man running-man-worker update status
sudo -u running-man running-man-worker update rollback
```

`update` downloads the worker of that version from the GitHub release, checks it against the
release's `SHA256SUMS` and against the checksum your server was built with, runs it once, and
switches only while the host holds no runner (`--wait` waits). The running worker then starts again
by itself, at its next contact with the server, **and not while it holds a runner**: no runner is
ended for an update or for `update rollback`; it says that it is waiting. The previous version is
kept: if the new worker does not start three times, or is not accepted by the server within
minutes of its start, the previous one is put back by itself. `--to <x.y.z> [--sha256 <hex>]` names
a version by hand. The server never sends the worker or an address to fetch it from.

**On a host that is serving, add `--drain`** (from 0.12.0). Without it nothing has changed:
`update` refuses while the host holds a runner, and `update --wait` waits until it holds none at
all, idle ones included. An idle runner is replaced as soon as it is withdrawn, so on a serving
host that moment does not come unless you drain the host in the dashboard first and resume it
afterwards. With `--drain` the command fetches, verifies and tries the version as always, and then
asks **your server** to do the rest, exactly as **Update** in the dashboard does: the server stops
giving the host new runners and withdraws idle ones, a job in progress finishes and is never ended,
the service switches when the host holds none, and the server serves the host again as before. The
command itself changes nothing on the machine and gives up no runner on its own authority; the
update shows on the host's card, where it can be cancelled. `--drain --wait` stays until it has
ended and says what it waits for. It works for your server's own version only (leave `--to` out),
and it needs a server that can do it: the command asks the server first, before it fetches
anything, and an older server is said to be that, with nothing fetched and nothing changed.

| You type | What happens |
| --- | --- |
| `update` | To your server's version, checked against the release and your server's checksum. Refuses while the host holds a runner |
| `update --wait` | The same, and waits until the host holds no runner |
| `update --drain` | The same version; your server drains the host, the service switches, your server resumes it |
| `update --drain --wait` | The same, and stays until it has ended |
| `update --to <x.y.z> [--sha256 <hex>]` | A version you name. Refused when it is below the version floor (below) |
| `update --from <directory>` | Takes the worker and `SHA256SUMS` from a directory you carried to the host, for a host that cannot reach the release. Checked the same way |
| `update --drain --from <directory>` | **Refused, and nothing is changed.** With `--drain` the running service fetches the version from the release itself, so the carried files would be verified and thrown away, and the service's own fetch fails on exactly such a host. Instead: **Drain** the host in the dashboard, run `update --from <directory> --wait`, and **Resume** it afterwards |
| `update rollback` | Back to the version before, while the new one is not yet confirmed. Refused when that version is below the version floor |

**A version floor.** A release that fixes a vulnerability in the worker can set a floor: the lowest
version a host may be moved to. A worker refuses `update --to` a version below the floor of its
own release, and below the one your server's release states (it asks your server, where the host
is paired); it refuses an instruction from the dashboard to go below it; and `update rollback`
refuses to go back below it and says to update forward instead. Each refusal names the floor. No
release has set one so far. One thing a floor does not stop: a new version that does not start, or
does not reach your server, is still put back **by itself** to the version before, whatever that
version is. A host that does not serve is not better than one that serves on the older version,
and `update status` and the host's card say that it happened.

**From the dashboard** (from 0.12.0): the same update, begun with the **Update** button
on the host instead of on the machine: [Hosts](./hosts.md#update-a-hosts-worker-from-the-dashboard).
The worker does the same steps as the same unprivileged user. It then fetches only from this
project's GitHub release: an update the server asked for does not read `RUNNING_MAN_RELEASE_BASE`,
and refuses a version older than the one running unless the dashboard said that an older one is
meant. A worker older than that release (0.8.0 up to 0.11.1) does not take the button yet: run
`update --to <version>` above once.

A mirror of the release is named for one command, in that command's environment, and the worker
says that it fetches from there; `sudo` does not pass your environment on, so write it after it:
`sudo -u running-man env RUNNING_MAN_RELEASE_BASE=https://… running-man-worker update`. Nothing
remembers the address.

### Remove

```sh
sudo running-man-worker remove
```

Drains the host, waits for its job, unpairs it at the server, stops the service, and removes the
program, the service, the pairing, the runner images the worker used and the `running-man` user —
and nothing else: not Docker, not its group, not other containers. `--now` does not wait: it names
the running jobs and asks before ending them. `--keep-images` leaves the images.

When the server cannot be asked — it is unreachable, or the host was already revoked there — the
worker looks at the machine instead: with no runner running it goes on, and says that the host is
still to be revoked in the dashboard; with one running it stops and names it, and only `--now`
with the typed confirmation ends it.

## Limits

- **A remote Linux machine needs this worker installed on it.** The server never
  talks to a container engine or a hypervisor.
- **No job that builds container images, yet.** A runner here is a container
  with no engine socket and no privileged mode, by design; `docker build` in a
  job has nothing to talk to. No Linux host offers an engine kind today:
  [which kind such a job needs](./operator-guide.md#jobs-that-need-a-container-engine).
- **One worker per machine, many machines.** A machine is identified by
  `/etc/machine-id`, which never leaves it (only a hash does). A machine that is
  already paired is refused. Two machines cloned from one image share a machine
  id; give each its own (`systemd-machine-id-setup`) before pairing.
- **A host's maximum is set on that host**, with `running-man-worker limit <n>`
  (1 to 8), not in the dashboard. So is what each runner is given
  ([below](#what-each-runner-is-given)).
- The engine must be **local** (a Unix socket; no `DOCKER_HOST` pointing
  elsewhere) and of the **machine's own architecture**.
- The worker does not install or manage a service on Linux. The `systemd` unit
  below does that.
- A Mac that is not Apple Silicon is still refused; that is unchanged, and this
  page is about Linux only.

**By hand, nothing limits a runner's CPUs or memory until you say so.** Without
`resources`, a job sees every CPU of the machine, and a tool that sizes itself
from the CPU count starts that many workers in every runner at once. The one
command above proposes and sets both; by hand, set it after pairing, as the
user the worker runs as ([what each runner is given](#what-each-runner-is-given)):

```sh
running-man-worker resources --cpus 4 --memory 8g     # for each runner
```

## Prerequisites

- Linux on x86-64 or ARM64 with `systemd` (for the unit below; `run` works
  without it).
- Docker Engine, with the `docker` command on the `PATH` of the user that runs
  the worker, and that user allowed to use it.
- A Running Man server with a connected repository
  ([installation](./deploy/standalone.md)).

Whoever may use Docker on a machine controls that machine. Run the worker as a
user of its own, on a machine you would trust with the workflows you run.

## 1. Get the worker

Download the one for the machine's architecture from a
[release](https://github.com/get2knowio/running-man/releases) —
`running-man-worker-linux-x64` (or `-x64-baseline`, see below) or
`running-man-worker-linux-arm64` — and check
it against `SHA256SUMS` from the same release:

```sh
sha256sum -c SHA256SUMS --ignore-missing
sudo install -m 0755 running-man-worker-linux-x64 /usr/local/bin/running-man-worker
```

**Which x64 build.** `running-man-worker-linux-x64` needs a CPU with AVX2,
which x86-64 processors have had since about 2013. On a machine without it the
program stops at once with `Illegal instruction` and prints nothing else. Ask
the machine:

```sh
grep -c avx2 /proc/cpuinfo
```

`0` means no AVX2: install `running-man-worker-linux-x64-baseline` instead, the
same worker built for any x86-64 CPU (from 0.6.1). Anything else is the number
of CPUs that have it, and the ordinary build is the one to use.

A **virtual machine** has the CPU its hypervisor shows it, not the one the
hardware has. A generic virtual CPU type (for example QEMU's `qemu64` or
`kvm64`, or `x86-64-v2`) hides AVX2 on hardware that has it, and the count is
`0`. Either use the baseline build, or give the virtual machine the host's CPU
type (`host`) or one of the `x86-64-v3` level or newer. The count above, taken
inside the virtual machine, is what decides; the name of the hardware does not.

The two builds behave the same; the baseline one may be a little slower at the
worker's own work, which is small, and makes no difference to the jobs: those
run in the runner's container, not in the worker. The ARM64 build has no such
split.

Or build all of them from a checkout with [Bun](https://bun.sh/), on any machine:
`bun install --frozen-lockfile && bun run build:worker`.

## 2. Check the machine

As the user that will run the worker:

```sh
running-man-worker check
```

Each line is one check and what was measured: the machine, the worker process,
the engine, the image, the runner program inside it. Then come the user the
image runs as, what each runner is given, what this machine **offers**
(`Offers: linux/x64/docker-container`), and last the verdict. It pulls the runner image if it is absent, so the first
run takes a while.

## 3. Pair

On the dashboard choose **Pair a runner host**, set a name and a label if you
want to, open **A worker that is already on the machine**, run the command it shows, and
paste the code when the worker asks. The code is not shown as you paste it and is never
part of a command line:

```sh
running-man-worker pair
```

Add `--ca-cert <file>` if your server uses a private certificate authority. From a
script, pipe the code in instead: `running-man-worker pair --code-stdin < file-with-the-code`.

**The code is never typed after the command.** From 0.8.0
`running-man-worker pair '<code>'` — the form of releases before 0.8.0 — is refused before
anything is sent: an argument can be read by other users of the machine while the
command runs, and is kept in the shell's history. The worker does not use the code
and does not repeat it; treat that code as exposed and ask the dashboard for a new
command, which makes the old one stop working. `setup` refuses a code typed after
it the same way. A server older than 0.8.0 still shows the old line in its dialog:
with a 0.8.0 worker, run `running-man-worker pair` and paste only the code (the
part that begins `rmpair1.`).

**Pair as the user the worker will run as.** The credential is stored in the
home of whoever runs `pair`, and `run` reads it from the home of whoever runs
`run`. If the service runs as `runningman`, open a shell as that user first:

```sh
sudo -iu runningman
running-man-worker check
running-man-worker pair
```

Paired as yourself or as root, the service finds no pairing and says the machine
is not paired. From 0.6.1 `pair` also refuses, **without using up the pairing
command**, when the container engine refuses the user who runs it
([troubleshooting](#troubleshooting)); the same command then works as the right
user until it expires.

**Serving the same label as another host.** To have this machine take the jobs
a Mac (or another runner you are replacing) already serves under one label,
give both hosts that label as an **extra label** on their cards — **Rename or
relabel**, while the host is drained; a host that was just paired and never
started is. A job asking `[self-hosted, <that label>]` is then taken by
whichever host has an idle runner. An x86-64 server and an Apple Silicon Mac
under one label means such a job runs on **either architecture**: it must not
depend on it, or must name it too, or must check `RUNNER_ARCH`.
[Extra labels](./hosts.md#extra-labels-several-hosts-under-one-label).

The host's credential is kept in a file only its owner can read:
`~/.config/running-man/worker.json` (under `$XDG_CONFIG_HOME` when that is set).
There is no Keychain on Linux; `--token-store keychain` is refused. Protect that
user's home directory accordingly.

## 4. Run it under systemd

`/etc/systemd/system/running-man-worker.service`:

```ini
[Unit]
Description=Running Man worker
After=network-online.target docker.service
Wants=network-online.target
Requires=docker.service

[Service]
User=runningman
Group=runningman
SupplementaryGroups=docker
ExecStart=/usr/local/bin/running-man-worker run
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Use the user you paired as: the pairing lives in that user's home. Then:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now running-man-worker
systemctl status running-man-worker
journalctl -u running-man-worker -f        # what it is doing
```

On a host set up with `running-man-worker setup` the unit is written for you and
`sudo running-man-worker service …` manages it. Where there is no `systemd` it says so and changes nothing.

After the unit, the engine or the machine restarts, the worker tells the server
what is really there before anything is started, exactly as on a Mac
([recovery](./recovery.md)). A job that was running when the machine went down
is shown as interrupted; it is never re-run.

## What each runner is given

Exactly as on a Mac, and with the same commands: every runner container is
started **hardened** (`--security-opt no-new-privileges`, `--cap-drop ALL`,
`--pids-limit 4096`), and you can give each runner CPUs of its own and a memory
limit with no swap. It is set on this host, for this host alone; the dashboard
shows it on this host's card and cannot change it.

```sh
running-man-worker hardening                          # show it
running-man-worker hardening off                      # sudo works in jobs again; the process limit stays
running-man-worker resources                          # show the limits
running-man-worker resources --cpus 4 --memory 8g     # for each runner
running-man-worker resources --pids 8192
running-man-worker resources --clear                  # no CPU or memory limit, 4096 processes
running-man-worker resources --cpu-hints off          # or on: see below
```

**A CPU limit changes what a job may use, not what the system says it has.**
`nproc` and CPU affinity say the limit; `/proc/cpuinfo`, Python's
`os.cpu_count()` and `psutil.cpu_count()` still count every CPU of the machine.
So a runner with a CPU limit is also given that number as
`PYTEST_XDIST_AUTO_NUM_WORKERS`, which `pytest -n auto` reads before it counts
anything, and as `PYTHON_CPU_COUNT`, which makes `os.cpu_count()` say it in
Python 3.13 and later (an older Python ignores it). A workflow's own `env:` wins; `resources --cpu-hints off` turns it
off on this host; `resources`, `status` and `check` say `CPU hints: on (4)` or
`off`. What is on the list and what is not, why, and what a workflow can do for
any other tool (`make -j"$(nproc)"`):
[jobs that count CPUs](./mac-worker.md#jobs-that-count-cpus).

**With hardening on, `sudo` does not work in a job.** A Linux host's first
worker is 0.6.0, so this is how it starts. Use an image that already contains
what your jobs install ([the runner image, and adding to it](./runner-image.md)),
or turn hardening off on this host.

The runner's home directory, `/home/runner`, is closed to group and others
before the runner starts, exactly as on a Mac: GitHub's image leaves it `0777`,
and tools such as jsii refuse a cache below it
([the runner's home directory](./mac-worker.md#the-runners-home-directory)).

What differs from a Mac:

- The values are kept in `~/.config/running-man/resources.json` (under
  `$XDG_CONFIG_HOME` when that is set), beside the pairing and readable only by
  its owner. Set them as the user the unit runs as. If the file cannot be read,
  no runner is started until it is set again or deleted.
- What the engine has (`docker info`: `NCPU`, `MemTotal`) is the machine itself,
  not a virtual machine. With `--cpus`, each runner is pinned to its own range
  of the machine's CPUs: slot 0 has the first `n`, slot 1 the next, and so on.
  Slots are this host's own; another host's runners have nothing to do with
  them.
- The container is started for the platform this machine measured,
  `linux/amd64` or `linux/arm64`.

A memory limit is enforced by the kernel and is not told to the job; a tool
that reads the machine's total memory plans for more than its runner may use:
[jobs that size themselves from memory](./operator-guide.md#jobs-that-size-themselves-from-memory).

A start the limits do not allow is declined before GitHub is asked for a
registration, and the dashboard shows why on this host's offering
(`runner_limits: …`). Everything else — what is refused and when, how slots are
chosen, jobs that count CPUs — is in the
[Mac guide](./mac-worker.md#what-each-runner-is-given), and applies here
unchanged. Like the Linux worker as a whole, this has not yet been run on a real
engine.

## Troubleshooting

**`permission denied while trying to connect to the docker API` —
`[engine_not_permitted]`.** Reported by the operator from a Linux host, where
`check` was run as a user outside the `docker` group. The engine is running and
does not let this user use it. Before 0.6.1 `check` showed this as
`[check_incomplete]` with a general refusal; from 0.6.1 `check`, `pair` and
`run` name it and say what to do, and the host's card on the dashboard shows the
same sentence while the worker's service is refused. One of:

- **Run the command as the user the worker runs as**, who is allowed:
  `sudo -iu <service user>`, then `running-man-worker check`. This is the usual
  answer when you logged in as yourself and the service has a user of its own.
- **Let this user use the engine**: `sudo usermod -aG docker <user>`, then start
  a new login (a group is taken up at login; `newgrp docker` does it for one
  shell), and for the service `sudo systemctl restart running-man-worker`. In
  the unit above, `SupplementaryGroups=docker` does this for the service without
  changing the user. Remember that whoever may use Docker controls the machine:
  give it to the worker's own user, not to everyone.

The worker goes on running while it is refused, and starts runners once the
engine accepts it; nothing has to be restarted on the server. A 0.6.0 server
shows the same refusal of a 0.6.1 worker as `check_incomplete`, as before.

**`Illegal instruction` as soon as the worker starts.** The CPU, or the virtual
CPU, has no AVX2: use the [baseline build](#1-get-the-worker).

**The service says the machine is not paired.** It was paired as another user:
[pair as the user the worker runs as](#3-pair).

**`The service gave up` in `status` or `service status`.** On a managed host the
worker's program could not be started, again and again: `systemd` started it
every 5 seconds, and after 20 starts within 10 minutes it stops trying
(`start-limit-hit`), so that a program that cannot start is not started for ever.
While it is still trying, the same two commands say `The service keeps failing`
with how often it was started again. In both cases:

1. `sudo running-man-worker service logs` shows what each start said. The usual
   causes are a program that was damaged or removed under `/opt/running-man`, a
   disk that is full, and a CPU without AVX2 (`Illegal instruction`, above).
2. Put that right. If it is the program, run the setup command again: it repairs
   what is missing and keeps the pairing.
3. `sudo running-man-worker service start`. It clears the failed state first; a
   plain `systemctl start` is refused with "Start request repeated too quickly"
   until `sudo systemctl reset-failed running-man-worker` was run.

A host whose service gave up is shown on the dashboard as a host that lost
contact; nothing on the server has to be changed for it to come back. A unit
installed by 0.12.0 or earlier has no such bound, and keeps starting the program
every 5 seconds: `sudo running-man-worker service install` (or the setup
command) writes the new unit, and restarts the service once to use it, so do it
while the host holds no job.

**The worker under the service does not find `docker`, and in your shell it
does.** The managed unit names the `PATH` the service has:
`/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, and after them
the directory in which `docker` was found when the service was installed, where
that is none of these (`/snap/bin`, say). Your shell may have more. See what the
unit has with `systemctl show running-man-worker -p Environment`. If `docker`
was installed or moved after the setup, run `sudo running-man-worker service
install` from a shell that finds it: the unit is written again with that
directory. (Under `sudo` the `PATH` is the one `sudo` is configured to give,
`secure_path`; a directory that is not in it is not found there either.)

## Commands

| Command | Does |
| --- | --- |
| `running-man-worker check [--image <ref>] [--json]` | Measures the machine and says what it offers. With no `--image`, a paired host checks the image its server starts runners from, and says which it checked |
| `running-man-worker setup` | Installs, pairs and starts the service; run again, repairs ([the short way](#the-short-way-one-command-from-080)) |
| `running-man-worker update [--to <x.y.z>] [--sha256 <hex>] [--wait] [--drain]` · `update status` · `update rollback` | Moves a managed host to a published version, verified (`--drain`: asks the server to drain the host for it and resume it); says what happened; goes back |
| `running-man-worker remove [--now] [--keep-images]` | Drains, unpairs and removes what setup made |
| `sudo running-man-worker service install\|uninstall\|start\|stop\|status\|logs` | The `systemd` service of a managed host |
| `running-man-worker pair` | Pairs this machine, once; asks for the code, or reads it from standard input with `--code-stdin`. A code typed after `pair` (or after `setup`) is refused and not used |
| `running-man-worker run` | Serves until stopped |
| `running-man-worker status` | Pairing, last contact, the maximum, what each runner is given, what it offers |
| `running-man-worker limit [<1-8>]` | Shows or sets this host's maximum |
| `running-man-worker resources [--cpus <n>] [--memory <size>] [--pids <n>]` | Shows or sets what each runner on this host is given |
| `running-man-worker resources --clear` | Removes the CPU and memory limits |
| `running-man-worker resources --cpu-hints on\|off` | Whether a runner with a CPU limit is told the number in `PYTEST_XDIST_AUTO_NUM_WORKERS` and `PYTHON_CPU_COUNT` (on by default) |
| `running-man-worker hardening [on\|off]` | Shows or sets whether runners are hardened (on by default) |
| `running-man-worker activity [--json]` | Prints the CPU, memory and engine disk this machine would report, and how each was measured ([activity.md](./activity.md)); sends nothing |
| `running-man-worker cleanup [--yes]` | Lists and removes containers and networks marked as Running Man's |
| `running-man-worker unpair` | Forgets the pairing on this machine |

## Remove

A host set up with the one command: `sudo running-man-worker remove` ([above](#remove)). By hand:

1. Dashboard: **Drain** the host, wait for **drained**, then **Unpair** it.
2. On the machine:

   ```sh
   sudo systemctl disable --now running-man-worker
   sudo rm /etc/systemd/system/running-man-worker.service && sudo systemctl daemon-reload
   running-man-worker cleanup
   running-man-worker unpair
   sudo rm /usr/local/bin/running-man-worker
   rm -rf ~/.config/running-man
   ```

The other hosts are not affected.
