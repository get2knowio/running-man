# running-man

Keep disposable, native Linux GitHub Actions runners ready on your own machines
from a web dashboard, for the trusted private repositories you choose, of one
GitHub account or several.

Each machine you pair is a **runner host**. An Apple Silicon Mac or an ARM64
Linux machine runs **linux/arm64** jobs in Docker; an x86-64 Linux machine runs
**linux/x64** jobs. Nothing is run under emulation, and no macOS job is run unless a Mac's owner turns that on (below).
The dashboard manages whatever has registered with it — and a machine registers
only when you pair it ([runner hosts](docs/hosts.md)).

## How it fits together

- **Server** (one Docker container): the dashboard; holds the GitHub App credential and decides. It has no access to any container engine or hypervisor: only workers run containers or virtual machines.
- **Worker** (one executable on each host, for macOS ARM64, Linux x64 or Linux ARM64): makes outbound HTTPS calls to the server, measures what its machine can run natively and reports it as the host's offerings, and runs the containers with that machine's own Docker.
- A runner is registered with GitHub only after the measurements for its host pass, takes one job, and is removed. While its host is started, a new one takes its place.
- Every runner carries five labels — `self-hosted`, the operating system, the architecture, `docker-container` and its host's own label — so a workflow can ask for one host, for a kind of runner on any host, or for any of them. When several runners qualify, GitHub chooses ([labels](docs/hosts.md#labels-how-a-workflow-asks-for-a-host)).
- Two or more hosts can serve one label: give each the same **extra label** on its card (while it is drained), and a job with `runs-on: [self-hosted, <that label>]` is taken by whichever has an idle runner. That is also how a second machine joins a label an existing runner already serves. If the hosts differ in architecture the job lands on either, so it must not depend on it ([extra labels](docs/hosts.md#extra-labels-several-hosts-under-one-label)).
- A job that needs a container engine (`docker build`, `docker run`) can be given an **engine runner** on an Apple Silicon Mac: a virtual machine of its own with an engine inside, asked for with `runs-on: [self-hosted, linux-sandbox, ARM64]`. Off until the Mac's owner turns it on; held, with the reason shown, whenever a safety check was not measured true; not validated live. It uses Docker's `sbx`: Docker's terms accepted for now; not for commercial or multi-tenant use until re-read ([engine runners](docs/engine-runners.md)).
- For each host you choose how many runners to keep, up to a limit set on that host, and can **Drain** and **Resume** it; the others keep serving ([capacity](docs/capacity.md)).
- An Apple Silicon Mac can also run **macOS jobs**, each in a throwaway virtual machine (Tart), beside its Linux containers: off until the Mac's owner turns it on, two guests at most, and for the owner's own development and testing only. Built and tested against a stand-in; not yet run on a real Mac ([macOS jobs](docs/macos-jobs.md)).
- From 0.6.0, optionally, an [availability heartbeat](docs/availability-heartbeat.md): while some host has an idle runner, Running Man dispatches one small workflow you name, about every ten minutes, so that a router in your repository can tell that the self-hosted runners are alive. Off by default; it needs the App permission "Actions: Read and write", which allows more than the heartbeat uses and which no App requests unless its owner adds it.
- From 0.5.1 each runner container is hardened by default (no new privileges, no capabilities, a process limit), on every host, and a host's owner can give each runner its own CPUs and a memory limit with no swap. It is set on each host, for that host alone, and shown on its card. **`sudo` no longer works in a job unless hardening is turned off on the host** ([what each runner is given](docs/mac-worker.md#what-each-runner-is-given); [on Linux](docs/linux-worker.md#what-each-runner-is-given)).
- Container runners are started from Running Man's [runner image](docs/runner-image.md): GitHub's own runner image at a pinned digest plus `python3-venv`, `zstd`, `build-essential` and `xz-utils`, published with each release for `linux/amd64` and `linux/arm64`, attested, and named by digest by the server of that release. It is not a copy of a GitHub-hosted runner; what your jobs need beyond it goes into an image you build on top and name in Settings, which no upgrade replaces.
- After a host sleeps, or anything restarts, the server asks that host what is really there before starting anything on it, and says when a job was interrupted. Nothing is re-run ([recovery](docs/recovery.md)).
- This release is deliberately small: one operator, one repository, up to 16 hosts.
- It is for **trusted workflows only**: a container, hardened or not, is not a sandbox for untrusted code.

## Get started

The [operator guide](docs/operator-guide.md) goes from a clean machine to complete removal. In short:

1. [Install the server](docs/deploy/standalone.md) with Docker Compose.
   Optional: [notes for deploying on Hola](docs/deploy/hola.md). Running Man does not require it.
2. Set up each host with the one line the dashboard shows under **Pair a runner host** (from 0.8.0): it fetches the setup script from this project's GitHub release, verifies it, installs and pairs the worker, and starts its service. What it does, and the way by hand: [Mac](docs/mac-worker.md), [Linux](docs/linux-worker.md). By hand, the worker asks for the pairing code (`running-man-worker pair`) or reads it from standard input (`pair --code-stdin`); from 0.8.0 it refuses a code typed as an argument, which is the line a server older than 0.8.0 shows ([upgrade notes](docs/operator-guide.md#10-upgrade)). Pairing more hosts: [runner hosts](docs/hosts.md).
   On Linux the worker runs as its own user in the `docker` group; anyone who can use Docker on a machine can take control of it, so use a runner host for runners only ([security](SECURITY.md)).
3. Add the proof workflow for what your host offers ([ARM64](docs/proof-workflow/running-man-arm64.yml), [x64](docs/proof-workflow/running-man-x64.yml)) to your repository, and try the [negative test](docs/negative-test.md).
4. To run more than one at once on a host, raise that host's limit and follow the [two-slot test](docs/two-slot-test.md).

**Status: not yet qualified — see the [qualification report](specs/004-sleep-recovery-qualification/evidence/qualification-report.md).** The [qualification procedure](docs/qualification.md) has not been carried out.

**Host setup, update and removal (0.8.0): not yet accepted — see the [acceptance report](specs/009-host-setup/evidence/acceptance-report-a.md).** No live check has been carried out on a real host under `systemd`, on a Mac, or against a published release.

**Several hosts (0.6.0): not yet accepted — see the [acceptance report](specs/008-runner-host-pool/evidence/acceptance-report-a.md).** No live check has been carried out: two real hosts have not been paired at once, the Linux worker has not run on a real machine, and how GitHub chooses among hosts that share labels has not been observed.

## Several repositories and accounts

From 0.7.0 one Running Man serves several private repositories of several accounts from the same hosts: a GitHub App per account, an organization's repositories from one runner group restricted to them, a personal account's repository on its own, and capacity that goes where jobs are waiting. Public repositories are never served. See [several repositories](docs/several-repositories.md).

**Status: not yet accepted — see the [acceptance report](specs/010-several-repositories/evidence/acceptance-report-a.md).** No live check has been carried out: runner groups, the organization permission and GitHub's behaviour with several Apps have not been observed.

## Cloud runners and spend

From 0.5.0 the dashboard can send the new jobs of one repository (the one the cloud switch is kept in) to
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
| `WORKER_URL` | No | `APP_URL` | URL the workers use to reach the server; embedded in pairing tokens. Must be `https://` (loopback `http://` allowed for development). |
| `FORWARD_AUTH_ENABLED` | Yes | `false` | Must be `true` to trust the proxy-injected operator identity. Otherwise every operator route is refused. |
| `FORWARD_AUTH_HEADER` | No | `Remote-User` | Header carrying the operator identity. |
| `FORWARD_AUTH_SECRET` | No | unset | When set, operator requests must also carry this value, or the identity header is ignored. |
| `FORWARD_AUTH_SECRET_HEADER` | No | `X-Forward-Auth-Secret` | Header carrying the shared secret. |
| `GITHUB_APP_PUBLIC` | No | `false` | Set `true` before creating the App if it must be installable beyond its owner. |
| `PORT` | No | `3000` | Listen port. |
| `DATA_DIR` | No | `/app/data` | Directory holding the SQLite database. |
| `LOG_LEVEL` | No | `info` | `debug`, `info`, `warn` or `error`. |

The cloud switch added no environment variable, and neither did the pool of hosts.

Your proxy must authenticate the operator for everything except `/worker/v1/` and
`/health`, strip client-supplied identity headers, and be the only path to the app.

## Development

```sh
bun install
bun tsc --noEmit && bun test                      # server, worker, shared, integration
cd frontend && bun run build && bun run lint && bun run test
bun run build:worker                              # dist/running-man-worker (darwin-arm64), -linux-x64, -linux-arm64
```

A [dev container](https://containers.dev/) is included.

Layout: `src/` server, `worker/` the program on each host (`worker/platform/` holds
what differs between macOS and Linux), `shared/` rules both sides agree on,
`frontend/` dashboard, `specs/` design documents.
