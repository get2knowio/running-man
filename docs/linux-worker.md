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

## Limits

- **A remote Linux machine needs this worker installed on it.** The server never
  talks to a container engine.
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
want to, and paste the command it shows:

```sh
running-man-worker pair 'rmpair1....'
```

Add `--ca-cert <file>` if your server uses a private certificate authority.

**Pair as the user the worker will run as.** The credential is stored in the
home of whoever runs `pair`, and `run` reads it from the home of whoever runs
`run`. If the service runs as `runningman`, open a shell as that user first:

```sh
sudo -iu runningman
running-man-worker check
running-man-worker pair 'rmpair1....'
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

`running-man-worker service …` prints this pointer on Linux and changes nothing.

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
```

**With hardening on, `sudo` does not work in a job.** A Linux host's first
worker is 0.6.0, so this is how it starts. Use an image that already contains
what your jobs install, or turn hardening off on this host.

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

## Commands

| Command | Does |
| --- | --- |
| `running-man-worker check [--image <ref>] [--json]` | Measures the machine and says what it offers |
| `running-man-worker pair '<token>'` | Pairs this machine, once |
| `running-man-worker run` | Serves until stopped |
| `running-man-worker status` | Pairing, last contact, the maximum, what each runner is given, what it offers |
| `running-man-worker limit [<1-8>]` | Shows or sets this host's maximum |
| `running-man-worker resources [--cpus <n>] [--memory <size>] [--pids <n>]` | Shows or sets what each runner on this host is given |
| `running-man-worker resources --clear` | Removes the CPU and memory limits |
| `running-man-worker hardening [on\|off]` | Shows or sets whether runners are hardened (on by default) |
| `running-man-worker cleanup [--yes]` | Lists and removes containers and networks marked as Running Man's |
| `running-man-worker unpair` | Forgets the pairing on this machine |

## Remove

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
