# running-man

Keep disposable, native **linux/arm64** GitHub Actions runners ready on your own
Apple Silicon Mac from a web dashboard, for one trusted private repository.

The paired Mac is a **runner host**: it runs Linux ARM64 jobs in Docker. It does
not run macOS jobs.

## How it fits together

- **Server** (one Docker container): the dashboard; holds the GitHub App credential and decides. It has no access to any container engine.
- **Mac worker** (one executable): makes outbound HTTPS calls to the server, measures that the Mac and image are natively ARM64, and runs the container with the Mac's own Docker.
- A runner is registered with GitHub only after those measurements pass, takes one job, and is removed. While the pool is started, a new one takes its place.
- You choose how many runners to keep, up to a limit set on the Mac, and can **Drain** and **Resume** ([capacity](docs/capacity.md)).
- From 0.5.2, optionally, an [availability heartbeat](docs/availability-heartbeat.md): while a runner is idle, Running Man dispatches one small workflow you name, about every ten minutes, so that a router in your repository can tell that the self-hosted runners are alive. Off by default; it needs the App permission "Actions: Read and write", which allows more than the heartbeat uses.
- From 0.5.1 each runner container is hardened by default (no new privileges, no capabilities, a process limit), and the Mac's owner can give each runner its own CPUs and a memory limit with no swap. **`sudo` no longer works in a job unless hardening is turned off on the Mac** ([what each runner is given](docs/mac-worker.md#what-each-runner-is-given)).
- After the Mac sleeps, or anything restarts, it asks the Mac what is really there before starting anything, and says when a job was interrupted. Nothing is re-run ([recovery](docs/recovery.md)).
- This release is deliberately small: one operator, one repository, one Mac.
- It is for **trusted workflows only**: a container, hardened or not, is not a sandbox for untrusted code.

## Get started

The [operator guide](docs/operator-guide.md) goes from a clean machine to complete removal. In short:

1. [Install the server](docs/deploy/standalone.md) with Docker Compose.
   Optional: [notes for deploying on Hola](docs/deploy/hola.md). Running Man does not require it.
2. [Set up the Mac worker](docs/mac-worker.md).
3. Add the [proof workflow](docs/proof-workflow/running-man-arm64.yml) to your repository, and try the [negative test](docs/negative-test.md).
4. To run more than one at once, raise the Mac's limit and follow the [two-slot test](docs/two-slot-test.md).

**Status: not yet qualified — see the [qualification report](specs/004-sleep-recovery-qualification/evidence/qualification-report.md).** The [qualification procedure](docs/qualification.md) has not been carried out.

## Cloud runners and spend

From 0.5.0 the dashboard can send the new jobs of the connected repository to
GitHub's hosted runners or to another provider's, and back, and reports what
that cost against a budget. It does so by setting and removing one Actions
variable that your workflows read in `runs-on`; own runners are the state in
which the variable does not exist. See [docs/cloud-runners.md](docs/cloud-runners.md).

- The switch is a routing aid, **not a security boundary**: a workflow can name
  a cloud label directly. A change affects only jobs queued afterwards.
- It needs one more App permission, "Variables: Read and write", which covers
  every Actions variable of the repositories the App is installed on. Running
  Man reads, sets and removes only the one variable. It can be added to an
  existing App without re-creating it, and everything else works without it.
- Destinations, labels, rates and budgets are what you declare. No provider is
  built in.
- Spend figures lag, every figure is shown with its basis (reported, entered by
  hand, estimate or unknown), and the budget action is not a cap.
- A read-only token for GitHub's billing figures and a credential for a usage
  address may be stored: encrypted with `APP_SECRET`, write-only, never logged.

**Status: not yet accepted — see the [acceptance report](specs/006-cloud-runners/evidence/acceptance-report.md).** No live check has been carried out.

## Environment variables

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `APP_URL` | Yes | — | Browser-visible `https://` URL of the dashboard (GitHub App callbacks). |
| `APP_SECRET` | Yes | — | Stable random secret that encrypts the GitHub App private key and any stored usage credential at rest. |
| `WORKER_URL` | No | `APP_URL` | URL the Mac uses to reach the server; embedded in pairing tokens. Must be `https://` (loopback `http://` allowed for development). |
| `FORWARD_AUTH_ENABLED` | Yes | `false` | Must be `true` to trust the proxy-injected operator identity. Otherwise every operator route is refused. |
| `FORWARD_AUTH_HEADER` | No | `Remote-User` | Header carrying the operator identity. |
| `FORWARD_AUTH_SECRET` | No | unset | When set, operator requests must also carry this value, or the identity header is ignored. |
| `FORWARD_AUTH_SECRET_HEADER` | No | `X-Forward-Auth-Secret` | Header carrying the shared secret. |
| `GITHUB_APP_PUBLIC` | No | `false` | Set `true` before creating the App if it must be installable beyond its owner. |
| `PORT` | No | `3000` | Listen port. |
| `DATA_DIR` | No | `/app/data` | Directory holding the SQLite database. |
| `LOG_LEVEL` | No | `info` | `debug`, `info`, `warn` or `error`. |

The cloud switch added no environment variable.

Your proxy must authenticate the operator for everything except `/worker/v1/` and
`/health`, strip client-supplied identity headers, and be the only path to the app.

## Development

```sh
bun install
bun tsc --noEmit && bun test                      # server, worker, shared, integration
cd frontend && bun run build && bun run lint && bun run test
bun run build:worker                              # dist/running-man-worker (darwin-arm64)
```

A [dev container](https://containers.dev/) is included.

Layout: `src/` server, `worker/` Mac program, `shared/` rules both sides agree on,
`frontend/` dashboard, `specs/` design documents.
