# Security

## Reporting a problem

Please do not put the details of a vulnerability in a public issue. Open an issue that says only that you have a security report and how to reach you, or contact the maintainer through their GitHub profile, and the details can then be shared privately. GitHub private vulnerability reporting is not enabled on this repository at the time of writing.

The maintainer, [@pofallon](https://github.com/pofallon), acknowledges every report within 7 days. Once a report is confirmed, we share a plan for the fix; we do not promise a fix date. We follow a 90-day coordinated-disclosure window.

## Supported versions

**Status: pre-1.0.** The latest release and `main` are supported. Older releases get no backports.

Security fixes ship in a new release on the latest supported line. We do not backport them unless a table here says so.

Running Man has tagged `0.1.x` releases and no `1.0`, which is why it is pre-1.0 rather than pre-release. The `0.2` line replaces the `0.1` design (server-launched runner pools through a Docker socket) with the one described below; `0.1.x` will not receive fixes once `0.2.0` is released.

## Security model

Running Man has two parts: a **server** (one container: dashboard, API, SQLite database) that holds the GitHub credential and decides, and a **Mac worker** (one command-line program) that pairs with the server and runs disposable GitHub Actions runner containers, one job each, with the Mac's own Docker. This release is a pilot for **trusted workflows in one private repository**.

### What Running Man trusts

- **The operator.** Anyone the deployment authenticates as an operator has full control. There is one role.
- **The reverse proxy in front of the server.** Running Man has no login of its own. It trusts an identity header (`FORWARD_AUTH_HEADER`) injected by an authenticating proxy, and refuses every operator route unless `FORWARD_AUTH_ENABLED=true`. The proxy must terminate TLS, strip client-supplied copies of that header, and be the only network path to the app. If the app is reachable directly, anyone can forge the header. Setting `FORWARD_AUTH_SECRET` narrows this: operator requests must then also carry a shared secret that only the proxy knows.
- **The server host and its data directory.** Whoever can read `DATA_DIR` and `APP_SECRET` can recover the GitHub App private key.
- **The paired Mac and its user account.** The worker runs as that user, drives that user's Docker, and stores its host token in that user's login Keychain.
- **GitHub**, and the **runner image** the operator selects. The image's contents run on the Mac.
- **The workflows in the connected repository and everyone who can push to it.** A job is arbitrary code.

### What it protects, and from whom

- **The long-lived GitHub credential, from the Mac, the job and the browser.** The GitHub App private key stays on the server, encrypted at rest. The Mac only ever receives a single-use, one-job runner configuration.
- **Runner launches, from anything that is not the paired Mac.** The worker channel (`/worker/v1/`) is authenticated by the app with a per-host bearer token issued at pairing. Pairing codes are single-use and expire after 10 minutes; a launch ticket is single-use, expires after 2 minutes, and can only be claimed by the paired host. Refused attempts are recorded.
- **Operator actions, from the worker channel.** Operator identity headers are never honoured on `/worker/v1/`, and the worker token grants nothing on operator routes.
- **The "native ARM64" claim, from misconfiguration.** Architecture is measured on the Mac (host, engine, image, runner binary) and re-evaluated by the server. A start that fails verification makes no GitHub registration call.
- **Concurrent runners' files and credentials, from each other, to the extent a container allows.** Each runner has its own container and shares no mounts; none holds another's one-job configuration. Each also has its own network, but whether that keeps them apart **on the network** depends on the Mac's container engine: see "Concurrent runners on the network" below.
- **The Mac owner's share, from the server.** The number of runners at once is limited by a setting on the Mac that no server or dashboard action can change, and the worker enforces it itself. From 0.5.1 the owner can also give each runner whole CPUs of its own (`--cpus` and a `--cpuset-cpus` range that no other runner slot shares), a memory limit with no swap, and a process limit; these too are set on the Mac only, and the worker refuses to start a runner the engine cannot give them to. Nothing is limited until the owner sets it, except processes (4096). Disk is not limited, and none of this protects against a tampered worker.
- **The Mac, from a repository that stops being private.** A public repository cannot be connected, and every launch checks again. About once a minute the server also checks that the repository is still private and still accessible to the GitHub App; if GitHub says it is not, runners without a job are withdrawn and none is started until a check passes. This leaves a window: a job can still be taken until the change is noticed, up to about a minute, and longer while GitHub does not answer, while it refuses to remove the runner, or while the server is not running. A job that has started is allowed to finish.
- **The server host, from runner workloads.** The server has no access to any container engine, on its own host or on the Mac.
- **The Mac's files and Docker, from the job container, to the extent a container allows.** The job container gets no bind mounts, no Docker socket, no `--privileged`, and neither the host token nor the server URL. From 0.5.1 it is also started with `--security-opt no-new-privileges`, `--cap-drop ALL` and `--pids-limit`, unless the Mac's owner turns the first two off for jobs that need `sudo` (`running-man-worker hardening off`). The worker passes no `--user`: the user is the image's own, read from the image and shown by `check`, with a warning when it is root. The default image runs as the non-root user `runner`.

### What it does not protect against

- **Untrusted workflows.** Isolation is a container on the Mac's Docker engine. Dropping capabilities and privilege escalation narrows what a job can do inside it; it does not make the container a sandbox, and a kernel or engine flaw is still a way out.
- **A runner image that runs as root, with hardening off.** The job is then root in the container with Docker's default capabilities. `check` and the worker's log say so; nothing refuses it. Do not connect a repository whose contributors you do not trust; public repositories are refused.
- **Concurrent runners on the network, on an engine that routes between its networks.** Some container engines let a container on one user-defined network reach a container on another. On such an engine a job can open connections to whatever another job running at the same time listens on. Running Man does not prevent this and does not limit the number of runners because of it. It **measures** it: with each check the worker starts two throwaway containers on two networks and tries to connect from one to the other. An answer of any kind, a refused connection included, means reachable; only silence means kept apart. The result is shown in the dashboard and by `running-man-worker check` and `status`, and a warning is shown wherever more than one runner is asked for while the result is "can reach each other" (a quieter note while it could not be measured). The decision is the operator's: run one runner at a time, or more than one only for workflows that are trusted not to interfere with each other. The measurement is of the engine as it was at the last check, with the worker's own probe; it is not a guarantee about every protocol or about a later change of engine settings.
- **A malicious or compromised Mac user, or a tampered worker.** The server re-evaluates the facts the worker reports, but it cannot verify that they were measured honestly. A local Docker socket that forwards to a remote engine also looks local.
- **The job reading its own runner credential.** While the runner runs, its one-job configuration is in the container's environment, visible to the job and to `docker inspect` on the Mac. It is useless after that job.
- **A direct network path to the server that bypasses the proxy**, unless `FORWARD_AUTH_SECRET` is set.
- **Denial of service.** The pairing endpoint is reachable without sign-in and has one global rate limit, so flooding it can block pairing.
- **Supply-chain compromise of the runner image or of dependencies.** Images are not pinned by digest by default.

### Where secrets and credentials live

| Secret | Where | Protection |
| --- | --- | --- |
| GitHub App private key | Server, SQLite under `DATA_DIR` | AES-256-GCM, key derived from `APP_SECRET` |
| `APP_SECRET`, `FORWARD_AUTH_SECRET` | Server environment | Supplied by the operator; never stored by the app |
| GitHub installation tokens | Server memory | Short-lived; never written to disk |
| Read-only GitHub token for billing figures (optional, supplied by the operator) | Server, SQLite under `DATA_DIR` | AES-256-GCM, key derived from `APP_SECRET`; write-only: never returned by the API, never logged, never in a change record or in evidence |
| Credential for a destination's usage address (optional) | Server, SQLite under `DATA_DIR` | The same; sent as a bearer token to that one `https` address only |
| Host token | Mac, the login Keychain; or `~/.config/running-man/worker.json` (mode `0600`) if paired with `--token-store file` | Encrypted by macOS at rest, or a plain file; the server stores only its SHA-256 hash |
| Pairing codes | Server, hashed | Single use, 10 minutes |
| One-job runner configuration | One HTTPS response, then the runner container's environment | Never stored, logged, or placed on a command line by Running Man |
| Operator session cookie | Browser | `HttpOnly`, `SameSite=Lax`; created only from a proxy-authenticated request |

The redacted evidence exports (one runner, or the pool) omit tokens and masks the repository name and host identifier. It keeps the runner name, which contains a short form of the Mac's hostname.

The Keychain keeps the token out of files, backups of the home directory and command lines. It does not protect it from software running as the same user: that software can ask the Keychain for it, or drive the same Docker. Keychain storage has not yet been verified on a real Mac.

**If a Mac is lost or no longer trusted**, use **Revoke** in the dashboard. The token is refused from then on, the pool stops and idle runners are withdrawn. A job already running on that Mac is beyond the server's reach until GitHub gives it up; containers stay on the Mac until removed there.

**What Running Man will change** is limited by one ownership rule: a GitHub runner, container or network must match a record on this server. A name or a label alone is never enough.

### The cloud switch

From 0.5.0 Running Man can set and remove one Actions repository variable that workflows read in `runs-on`.

- **It is a routing switch, not a security boundary.** A workflow can name any runner label directly, and anyone who can change the repository's variables in GitHub can change where new jobs go. Running Man shows such a change; it does not prevent or undo it.
- **The permission is broader than the use.** "Variables: Read and write" lets the App create, change and delete every Actions variable of the repositories it is installed on. Running Man reads, writes and removes only the one configured variable of the connected repository. Variables are not secrets, and the permission gives no access to secrets.
- **Optional, opt-in only:** the organization permission "Administration: Read-only", for reading an organization's billing usage through the App. It also lets the App read other organization settings. It is never in the App's default permissions.
- **A cloud destination runs your jobs on machines that are not yours.** What a job can reach there, and who can see it, is decided by GitHub or that provider, not by Running Man.
- **A usage address is fetched by the server.** Only a signed-in operator can enter one; it must be `https`, redirects are not followed, the answer is limited in size and time and parsed as data, and only the kind of a failure is ever shown. The server refuses an address that is itself or its own link — `localhost`, loopback, link-local (where a cloud host's metadata service lives), unspecified and multicast addresses — both as written and as the name resolves just before the request. Private addresses are allowed on purpose: what produces the document runs on a machine of the operator's. An operator can therefore still point it at another host the server can reach on its network, and a name that changes what it resolves to between the check and the request is not caught, so the operator is trusted with that, as with everything else in Settings.
- **An App installation is used only after an operator accepts it.** Someone else installing a public App gains nothing in this Running Man.
- The redacted cloud evidence export omits credentials, usage addresses and GitHub's error text, replaces operator identities, and withholds destination, account and repository names unless asked for.

### The availability heartbeat

From 0.5.2, and only when an operator turns it on, Running Man dispatches one workflow file of the connected repository while a runner of its pool is idle ([docs/availability-heartbeat.md](docs/availability-heartbeat.md)).

- **The permission is much broader than the use.** Dispatching needs "Actions: Read and write". That permission also lets the App re-run, cancel and delete workflow runs, dispatch any workflow that has a `workflow_dispatch` trigger, and disable or enable workflows, in every repository it is installed on. GitHub offers nothing narrower. Running Man dispatches the one named workflow, and makes no other request that the permission adds; a test reads the list of requests the server can make and fails if another appears.
- **An App created by 0.5.2 or later requests this permission from the start**, whether or not the heartbeat is ever turned on. An App created earlier keeps "Actions: Read-only" until its owner changes it. Either way the owner can set it to Read-only in GitHub; only the heartbeat stops working.
- **Whoever holds the App's credential holds that permission.** The private key stays on the server, encrypted under `APP_SECRET`. Protect dispatchable workflows that deploy or release with a condition on the actor or, better, an environment with required reviewers.
- **The file name is not free text in a URL.** It must be a plain file name ending `.yml` or `.yaml` (letters, digits, `.`, `_`, `-`); it is checked when saved, when read back from storage, and again before each request. The ref is checked the same way.
- **The heartbeat workflow runs on your runner like any job.** Give it `permissions: {}` and one `echo`. Anyone who can change that file on the ref changes what runs every interval; that is true of every workflow in a trusted repository.
- Only a signed-in operator can change the setting, and each change is recorded with who made it.

### How to verify a release

Releases publish a container image to `ghcr.io/get2knowio/running-man` and attach the worker binary to the GitHub release. **Neither is signed, and no checksums or build provenance are published yet.** What you can do today:

- Pull the image by digest rather than by tag, and record the digest you deployed.
- Build the worker from source at the release tag (`bun run build:worker`) instead of downloading it.
