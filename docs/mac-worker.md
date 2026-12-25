# Set up the Mac worker

The worker is one program on the Mac. Run it in a terminal, or install it as a
login service. It only makes outbound HTTPS calls to your Running Man server;
nothing needs to reach the Mac.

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

Each line shows one check and what was measured. It pulls the default runner
image if it is absent, so the first run takes a while. Do this before your first
start: a start must be claimed within 2 minutes, including any pull. If you set a
different runner image in the dashboard, check it with `--image <ref>`.

## 3. Pair

In the dashboard choose **Pair a Mac**, then paste the command it shows:

```sh
running-man-worker pair 'rmpair1....'
```

The code works once and expires after 10 minutes. Add `--ca-cert <file>` if your
server uses a private certificate authority.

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

The dashboard shows the Mac as **in contact**. **Start** there now keeps
disposable runners ready, each for one job ([capacity](./capacity.md)).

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
- **Unpair:** choose **Unpair** in the dashboard (this revokes the credential),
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
`run`, `ps` and `rm -f`, plus five more:

- `network create` and `network rm`: one private network per runner, so
  concurrent job containers cannot reach each other;
- `network ls`: to find networks left over from an earlier run;
- `top`: to see whether a job is executing before removing an idle runner;
- `wait`: to watch a container again after the worker restarts.

No host paths or sockets are mounted and nothing is privileged. The runner's
one-job configuration is passed to the container in its
environment, so it is visible to the job and to anyone who can run
`docker inspect` on your Mac while it runs.

Jobs run in an ordinary container: use this only for a private repository whose
contributors you trust.


Outside Docker it runs `security -i` (the token goes in on standard input, never
as an argument), `launchctl` and `id -u` for the service.
