# Set up the Mac worker

The worker is one program you start by hand in a terminal on the Mac. It runs in
the foreground until you stop it. It only makes outbound HTTPS calls to your
Running Man server; nothing needs to reach the Mac.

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
server uses a private certificate authority. The pairing is stored in
`~/.config/running-man/worker.json`, readable only by you.

## 4. Run

```sh
running-man-worker run
```

The dashboard shows the Mac as **in contact**. **Start one runner** now runs one
disposable container for one job.

- **Stop:** press Ctrl-C. An active runner container is removed and reported first.
- **Status:** `running-man-worker status`.
- **Unpair:** choose **Unpair** in the dashboard (this revokes the credential),
  then `running-man-worker unpair` on the Mac (this deletes the local file).

## What it does with Docker

Only `context inspect`, `info`, `image inspect`, `pull --platform linux/arm64`,
`run`, `ps` and `rm -f`. No host paths or sockets are mounted and nothing is
privileged. The runner's one-job configuration is passed to the container in its
environment, so it is visible to the job and to anyone who can run
`docker inspect` on your Mac while it runs.

Jobs run in an ordinary container: use this only for a private repository whose
contributors you trust.

## Not yet

Running as a background service, starting at login, surviving sleep and storing
the credential in the Keychain are not part of this release.
