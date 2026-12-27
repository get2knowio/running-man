# Set up the Mac worker

The worker is one program on the Mac. Run it in a terminal, or install it as a
login service. It only makes outbound HTTPS calls to your Running Man server;
nothing needs to reach the Mac.

A paired Mac is a runner host for **Linux ARM64 jobs in Docker**. It does not
run macOS jobs: a workflow that asks for `macos-*` will not be picked up.

A Mac is one kind of host. You can pair several Macs, and Linux machines beside
them ([runner hosts](./hosts.md), [Linux worker](./linux-worker.md)): one worker
per machine, many machines. A Mac that is not Apple Silicon is refused. Each
host's maximum is set on that host, with `running-man-worker limit`.

## Prerequisites

- An Apple Silicon Mac, awake and logged in while it should take work.
- A local Docker-compatible engine with the `docker` command on `PATH` (Docker
  Desktop, OrbStack or Colima), running Linux natively on ARM64.
- A Running Man server with a connected repository
  ([installation](./deploy/standalone.md)).

## 1. Get the worker

Download `running-man-worker` from a
[release](https://github.com/get2knowio/running-man/releases), or build it from a
checkout with [Bun](https://bun.sh/) (this works on any machine):

```sh
bun install --frozen-lockfile
bun run build:worker        # writes dist/running-man-worker
```

Put it on your `PATH`:

```sh
chmod +x running-man-worker
sudo mv running-man-worker /usr/local/bin/
# A downloaded file is quarantined by macOS; remove that if it refuses to run.
xattr -d com.apple.quarantine /usr/local/bin/running-man-worker 2>/dev/null || true
```

## 2. Check the Mac

```sh
running-man-worker check
```

Each line shows one check and what was measured; the last says what this Mac
offers (`Offers: linux/arm64/docker-container`), which is what it reports to the
server. It pulls the default runner
image if it is absent, so the first run takes a while. Do this before your first
start: a start must be claimed within 2 minutes, including any pull. If you set a
different runner image in the dashboard, check it with `--image <ref>`.

## 3. Pair

In the dashboard choose **Pair a runner host** — you may give the host a name
and a label there; left empty, it takes the Mac's own name and a free label —
then paste the command it shows:

```sh
running-man-worker pair 'rmpair1....'
```

The code works once and expires after 10 minutes. Add `--ca-cert <file>` if your
server uses a private certificate authority. The command prints the label this
host's runners carry. A Mac that is already paired with this server is refused,
naming the host it is paired as: unpair that one first.

The host token is kept in your login Keychain (service
`io.get2know.running-man.worker`); the rest of the pairing is in
`~/.config/running-man/worker.json`, readable only by you. If the Keychain cannot
be used, pairing stops without spending the code. To keep the token in that file
instead, pair with `--token-store file`. It is never chosen for you. A token left
in the file by an earlier version moves to the Keychain the next time the worker
runs.

## 4. Run

```sh
running-man-worker run
```

The dashboard shows this host as **in contact**, with what it offers. **Start**
on its card now keeps disposable runners ready on it, each for one job
([capacity](./capacity.md)). Other hosts are not affected by anything done here.

Before starting anything, the worker and the server compare what is really on the
Mac with the server's records ([recovery](./recovery.md)). Containers that are
still wanted are kept and watched again; leftovers are removed.

- **Stop:** press Ctrl-C. Every runner container is removed and reported first,
  including one that is running a job. To let jobs finish, **Drain** first.
- **Status:** `running-man-worker status` shows the pairing, where the token is
  kept, the last contact and reconciliation, outcomes still to be sent, the limit,
  the containers present and the service.
- **Limit:** `running-man-worker limit [<1-8>]` sets the most runners this Mac
  runs at once. It is 1 until you raise it, and only this command changes it.
- **Clean up:** `running-man-worker cleanup [--yes]` lists every container and
  network carrying Running Man's label and, after asking, removes them. It needs no
  server. Stop the worker first.
- **Unpair:** choose **Unpair** on this host's card (this revokes its credential),
  then `running-man-worker unpair` on the Mac (this deletes the local files and
  the Keychain item).

## Run as a login service

```sh
running-man-worker service install     # from a terminal where `docker` works
running-man-worker service status
running-man-worker service logs -n 50
running-man-worker service stop        # removes its runners first
running-man-worker service start
running-man-worker service uninstall   # also deletes its logs; keeps the pairing
```

This is a per-user LaunchAgent: no administrator rights. It starts at login, is
restarted after a crash, and records the directory `docker` was found in, so
install it again if that moves. If it cannot do anything (not paired, or the
credential is refused) it stops and `service status` says why. The log is
`~/Library/Logs/running-man/worker.log`. It does not keep the Mac awake.

## What it does with Docker

Only `context inspect`, `info`, `image inspect`, `pull --platform linux/arm64`,
`run`, `ps` and `rm -f`, plus six more:

- `network create` and `network rm`: one network per runner. Whether that keeps
  concurrent job containers from reaching each other depends on the engine,
  which is why it is measured (below);
- `network ls`: to find networks left over from an earlier run;
- `top`: to see whether a job is executing before removing an idle runner;
- `wait`: to watch a container again after the worker restarts;
- `inspect`: to read the address of the isolation probe's own container.

### The isolation probe

With every check (`running-man-worker check`, and the checks `run` makes after
it starts, wakes or reconnects) the worker measures whether two runners could
reach each other. It creates two networks named `rm-probe-…`, starts one idle
container from the verified runner image on the first (it ends by itself after a
minute), and tries a TCP connection to it for three seconds, once from the same
network and once from the other. A connection or a "connection refused" means
reachable; no answer means kept apart. Everything it made is removed again, by
id, also when the probe fails. Probe containers and networks carry the label
`running-man.probe`, never the runner label: they are not runners, hold no
slot and are never reported as one. Whatever a probe that was cut short leaves
behind is removed by the next probe (after five minutes) and by
`running-man-worker cleanup`. The probe mounts nothing, is not privileged and
is given no credential.

`check` prints the result as `INFO`, `WARN` or `NOTE`, never as `FAIL`, and its
exit code does not depend on it. `status` shows the latest result and when it
was measured. `limit <n>` with `n` above 1 prints a warning when the latest
result is "not isolated", and a note when there is none or it could not be
measured; the limit is set either way. See
[capacity.md](capacity.md#can-runners-reach-each-other).

No host paths or sockets are mounted and nothing is privileged. The runner's
one-job configuration is passed to the container in its
environment, so it is visible to the job and to anyone who can run
`docker inspect` on your Mac while it runs.

Jobs run in an ordinary container: use this only for a private repository whose
contributors you trust.


Outside Docker it runs `security -i` (the token goes in on standard input, never
as an argument), `launchctl` and `id -u` for the service, and `uname -s` to
confirm which operating system it is on.

From 0.6.0 the same program is also built for Linux. On a Mac it runs the same
commands and prints the same lines as 0.5.0, plus the `Offers:` line of `check`
and `status` and the label line of `pair`.
