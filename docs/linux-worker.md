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
  (1 to 8), not in the dashboard.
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
`running-man-worker-linux-x64` or `running-man-worker-linux-arm64` — and check
it against `SHA256SUMS` from the same release:

```sh
sha256sum -c SHA256SUMS --ignore-missing
sudo install -m 0755 running-man-worker-linux-x64 /usr/local/bin/running-man-worker
```

Or build all three from a checkout with [Bun](https://bun.sh/), on any machine:
`bun install --frozen-lockfile && bun run build:worker`.

## 2. Check the machine

As the user that will run the worker:

```sh
running-man-worker check
```

Each line is one check and what was measured: the machine, the worker process,
the engine, the image, the runner program inside it. The last line says what
this machine **offers**. It pulls the runner image if it is absent, so the first
run takes a while.

## 3. Pair

On the dashboard choose **Pair a runner host**, set a name and a label if you
want to, and paste the command it shows:

```sh
running-man-worker pair 'rmpair1....'
```

Add `--ca-cert <file>` if your server uses a private certificate authority.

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

## Commands

| Command | Does |
| --- | --- |
| `running-man-worker check [--image <ref>] [--json]` | Measures the machine and says what it offers |
| `running-man-worker pair '<token>'` | Pairs this machine, once |
| `running-man-worker run` | Serves until stopped |
| `running-man-worker status` | Pairing, last contact, the maximum, what it offers |
| `running-man-worker limit [<1-8>]` | Shows or sets this host's maximum |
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
