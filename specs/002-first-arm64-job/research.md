# Research: First Native Linux ARM64 Job on a Paired Mac

**Date**: 2026-12-24 · **Spec**: [spec.md](./spec.md)

Sources: a read-through of this repository at `4fd1fb9` (anchors below are `file:line` at that commit), and a read-through of the public `try-hola/hola` and `try-hola/apps` repositories on 2026-12-24 for the optional Hola notes. Items marked **verify in implementation** rest on documentation knowledge that could not be exercised from the planning environment and must be confirmed by a test or by live validation.

## R1 — Product shape: server decides, Mac executes

- **Decision**: Two programs in one repository. The **server** (existing Bun + Hono app, one container) holds the GitHub App credential, owns all state, and never talks to a container engine. The **worker** (new, a single Bun-compiled executable for `darwin-arm64`) runs on the Mac, makes outbound HTTPS calls to the server only, and drives the Mac's local Docker CLI.
- **Rationale**: FR-006/FR-031 forbid any container-engine control channel on the server. An outbound-only worker needs no inbound exposure of the Mac and works behind NAT/sleepy laptops.
- **Alternatives considered**: Remote Docker over TCP/TLS (what `src/docker/client.ts:1-57` supports) — rejected, it is exactly the "public Docker API" the spec rules out. Docker-in-Docker beside the server (what the current Hola catalog package does) — rejected, runs on the server's architecture, not natively on the Mac. GitHub scale sets / GARM / Tart — out of scope for a one-runner MVP; revisit for multi-host.

## R2 — No built-in dependency on Hola

- **Decision**: The server is a plain Dockerized app configured only by environment variables. Nothing in code names Hola. Deployment on Hola is a documented recipe (`docs/deploy/hola.md`) that sets generic variables. The reference install (`docs/deploy/standalone.md`) uses ordinary Docker Compose with a small reverse proxy.
- **Rationale**: Explicit user decision (spec Clarifications, 2026-12-24).
- **Consequence**: The existing README/`.env.example` mentions of Hola as a first-class target are reworded to "any forward-auth proxy"; the Hola-specific header default belongs in the Hola recipe, not in code.

## R3 — Operator authentication

- **Decision**: Keep the existing trusted-identity-header model (`src/middleware/auth.ts:76-151`): the app is reachable only through an authenticating reverse proxy that injects `FORWARD_AUTH_HEADER`. Add one generic hardening option: when `FORWARD_AUTH_SECRET` is set, operator requests must also carry that value in `FORWARD_AUTH_SECRET_HEADER` (default `X-Forward-Auth-Secret`), compared in constant time; otherwise the identity header is ignored. Operator identity is **never** read on `/worker/*`.
- **Rationale**: Works with Authelia, Authentik, oauth2-proxy, Caddy `forward_auth`/`basic_auth`, and Hola without app changes. The shared-secret option closes the "someone reaches the container directly and forges the header" hole on deployments that can inject one.
- **Kept as is**: the session cookie that `useForwardAuthSession` sets. It is only ever created from a proxy-authenticated request, and `EventSource` relies on it.
- **Alternatives considered**: Built-in password login — rejected for this release (spec assumption: no own login). Native OIDC — more code than the MVP needs; revisit if a deployment cannot do forward auth.

## R4 — Worker channel: one port, a path the proxy does not gate, app-enforced credentials

- **Decision**: Worker endpoints live under `/worker/v1/` on the same listener. The deployment's proxy routes that prefix to the app **without** operator sign-in; the app authenticates every worker call itself. Transport encryption is the proxy's TLS: the worker refuses any server URL that is not `https://`, except loopback with an explicit `--allow-insecure-loopback` flag used by tests and local development. For private CAs (Caddy `tls internal`, self-signed), the worker accepts `--ca-cert <file>` at pairing and stores it.
- **Rationale**: One listener keeps the container simple and matches how proxies and Hola work (R10). TLS at the proxy is the standard, reviewable way to get "authenticated, encrypted" (FR-013) without inventing cryptography.
- **Credentials**: pairing redeems a single-use code (R5) for a random 256-bit host token, returned once; the server stores only its SHA-256. Every later call sends `Authorization: Bearer <token>`. Unpairing deletes the hash.
- **Abuse limits**: `/worker/v1/pair` is rate-limited in-process (10 attempts per minute overall) because it is reachable without sign-in; codes are 160-bit random, so guessing is not the risk — log noise and CPU are.
- **Alternatives considered**: A second TLS listener with a server-generated self-signed certificate pinned through the pairing token — more moving parts (certificate generation, SAN handling, a second published port that Hola forbids). mTLS — heavier than the pilot needs. Tailscale path — experimental on Hola and adds a dependency.

## R5 — Pairing

- **Decision**: Operator clicks **Pair a Mac**; server creates a pairing code (160-bit random, stored hashed, valid 10 minutes, one use) and shows a single copy-paste command: `running-man-worker pair '<token>'`, where the token is `rmpair1.` + base64url JSON `{ "url": "<WORKER_URL or APP_URL>", "code": "<code>" }`. The worker measures host facts, posts them with the code, and stores `{ url, hostId, token, caCert? }` in `~/.config/running-man/worker.json` with mode `0600`.
- **One host**: a pairing code cannot be created while an un-revoked host exists (FR-017).
- **Alternatives considered**: Typing a short numeric code — worse entropy and needs the URL separately. macOS Keychain for the host token — better, deferred to MVP 03 with the service install.

## R6 — Launch configuration = GitHub just-in-time runner configuration, minted at claim time

- **Decision**: Use GitHub's just-in-time runner configuration for a repository (`POST /repos/{owner}/{repo}/actions/runners/generate-jitconfig`). It yields a one-job (ephemeral) runner credential and the runner id. The server mints it **only inside a successful claim**:
  1. `POST /api/runners` creates the runner row (`requested`) and a launch ticket (`launch_id`, expires in 2 minutes).
  2. The worker picks up the start command on its next poll, runs the native-ARM64 checks, and calls `claim` with the ticket and the measured facts.
  3. The server re-evaluates the facts with the same pure function the worker uses. On pass it marks the ticket claimed (atomic compare-and-set), calls GitHub, and returns the JIT config in that one response. On fail it records the refusal and calls nothing.
- **Rationale**: Satisfies FR-014/FR-015 (single-use, expiring, paired-host-only) and FR-022 (a refused start never creates a registration — the JIT call creates the runner record immediately, so it must come after verification). JIT also removes the registration-token + `config.sh` step and guarantees one job (FR-025).
- **Failure handling**: if the GitHub call fails after the ticket is marked claimed, the runner goes to `failed` with the GitHub error; the operator starts again. If the worker never reports a container start within 2 minutes of claim, the reconciler deletes the registration and fails the runner.
- **GitHub App permissions**: runner endpoints for a repository need **Administration: read & write**; job correlation needs **Actions: read**; plus **Metadata: read**. The current manifest requests `actions: write` (`src/routes/github-app.ts:49-52`), which is not sufficient. The manifest is corrected; an App created by an earlier version must be re-created (documented). **Verify in implementation** against GitHub's REST reference; FR-009's access check (a harmless `GET .../actions/runners`) makes a wrong permission visible in the dashboard instead of at first start.
- **Alternatives considered**: Registration token + `config.sh --ephemeral` (the earlier design, `src/github/client.ts:28-48`) — two steps, a longer-lived token on the Mac, and the stock image has no entrypoint that performs it.

## R7 — Native ARM64 verification (FR-018 to FR-022)

Measured by the worker on every start, evaluated identically by worker and server (`shared/verification.ts`), recorded verbatim on the runner.

| Check | How it is measured | Pass condition | Refusal code |
| --- | --- | --- | --- |
| Host is Apple Silicon | `sysctl -n hw.optional.arm64`, `uname -m`, `sysctl -n machdep.cpu.brand_string` | `1`, `arm64` | `host_not_apple_silicon` |
| Worker is native | `sysctl -n sysctl.proc_translated`, `process.arch` | `0`, `arm64` | `worker_translated` |
| Engine is local | `docker context inspect --format '{{json .}}'` endpoint host; `DOCKER_HOST` env | endpoint is `unix://…`; `DOCKER_HOST` unset or `unix://…` | `engine_remote` |
| Engine is native ARM64 Linux | `docker info --format '{{json .}}'` → `Architecture`, `OSType` | `aarch64`/`arm64`, `linux` | `engine_not_arm64` |
| Image has linux/arm64 | `docker image inspect` → `Os`, `Architecture`, `Id`, `RepoDigests`; if absent, `docker pull --platform linux/arm64` first | `linux`, `arm64` | `image_missing_arm64` (pull fails / no manifest) or `image_not_arm64` |
| Runner program is ARM64 | one throwaway `docker run --rm --platform linux/arm64 --network none --entrypoint /bin/sh <image-id>` printing `uname -m` and bytes 18–19 of `/home/runner/bin/Runner.Listener` (ELF `e_machine`) | `aarch64`, `b7 00` | `runner_binary_not_arm64` |
| No emulation | implied: image must be exactly `arm64`, in-container `uname -m` must be `aarch64`, and the worker never passes any other `--platform` | all of the above | `emulation_required` |
| Any command fails or output is unparseable | — | — | `check_incomplete` (names the check) |

- Labels, tags, names and operator input are never consulted (FR-020). The image is always run by the **image id** that was inspected, so the thing verified is the thing executed.
- **Host identity**: SHA-256 of the hardware UUID (`ioreg -rd1 -c IOPlatformExpertDevice`), plus hostname, model identifier (`sysctl -n hw.model`), chip string and macOS version. The raw UUID never leaves the Mac.
- **Verify in implementation**: exact `docker context inspect` JSON shape across Docker Desktop, OrbStack and Colima; the runner binary path in the default image.

## R8 — Running the one disposable runner

- **Decision**: `docker run --rm --name <runner-name> --platform linux/arm64 --label running-man.runner=<id> -e ACTIONS_RUNNER_INPUT_JITCONFIG <image-id> /home/runner/run.sh`, with the JIT config supplied through the child process environment (never on the command line, never written to disk or logs).
- **Workspace and cleanup**: no bind mounts and no volumes; the job workspace lives in the container's writable layer and is destroyed with it by `--rm`. After exit the worker runs `docker rm -f` (idempotent) and confirms `docker ps -a --filter label=running-man.runner=<id>` is empty, then reports. The server then deletes the GitHub registration (a 404 means the ephemeral runner already removed itself — success).
- **Not given to the job container**: Docker socket, host token, server URL, any mount of the Mac's filesystem (FR-032).
- **Default image**: `ghcr.io/actions/actions-runner:latest` (multi-platform, published by GitHub). Operator may change it in Settings; the same checks apply.
- **Verify in implementation**: that the runner honours `ACTIONS_RUNNER_INPUT_JITCONFIG`; fall back to `run.sh --jitconfig "$VAR"` evaluated inside the container (`sh -c`) so the value still never appears in `docker inspect` args on the host command line.
- **Alternatives considered**: Bind-mounted work directory (earlier design, `src/runner/provisioner.ts:160-163`) — needs separate cleanup and exposes host paths. Mounting the Docker socket for container jobs — forbidden.

## R9 — Runner state, liveness and job correlation

- **States** (stored): `requested → verifying → starting → waiting → busy → finished`, with `failed` reachable from any non-terminal state. The dashboard shows `requested`/`verifying`/`starting` as "starting" and the four spec states otherwise.
- **Who moves state**: worker events move `requested → verifying → starting` and report container exit; an always-on server **reconciler** (5-second tick while a runner is active, independent of browser subscribers — the current poller only runs while a browser is connected, `src/runner/status-poller.ts:25`) polls `GET /repos/{o}/{r}/actions/runners/{id}` to see `online` (→ `waiting`) and `busy` (→ `busy`).
- **Job correlation** (best effort, FR-034): when `busy` is first seen, list the repository's in-progress workflow runs and their jobs and match `runner_name`; store run id, job id, URL and, after exit, the conclusion. Not found is recorded as "unknown", never guessed.
- **Lost contact**: the worker long-polls; `last_seen_at` older than 60 seconds marks the host "not in contact". Start is refused while the host is not in contact. An active runner whose host is not in contact is shown with a "contact lost" flag; if GitHub also reports it gone or offline for 2 minutes, the runner fails with `host_lost` and the registration is retired from the server side.
- **Server restart**: all of the above is database state; the reconciler resumes on boot.
- **Live updates**: reuse the SSE writer pattern (`src/runner/status-multiplexer.ts`), re-keyed from per-pool to one application snapshot.

## R10 — Hola's actual contract (for the optional recipe only)

Confirmed by reading `try-hola/hola` and `try-hola/apps` on 2026-12-24:

- **Packaging**: a Compose file plus a manifest. No host `ports:`; Traefik routes to `manifest.ingress.port`. Bind mounts only under `${HOLA_APP_DATA}`; no named volumes; no host socket; `privileged` needs declared consent. Images must be pinned (tag and digest for the catalog); `linux/amd64` is required.
- **Operator sign-in**: `auth.mode: "forward-auth"` gates the whole host behind Authentik's outpost. Injected headers include `X-authentik-username`; client-supplied copies are stripped. `auth.forwardAuth.identitySecretEnv` makes the proxy add `X-Hola-Identity-Secret` on gated routes.
- **Machine clients**: `auth.forwardAuth.bypassPaths` routes listed prefixes straight to the app with no gate; the app must authenticate them. Catalog precedents: hindsight (`/v1/`, `/mcp`), navidrome (`/rest/`).
- **Mapping to this design** (configuration only): `FORWARD_AUTH_HEADER=X-authentik-username`, `FORWARD_AUTH_SECRET_HEADER=X-Hola-Identity-Secret`, `FORWARD_AUTH_SECRET=${IDENTITY_SECRET}`, `bypassPaths: ["/worker/v1/"]`, `APP_URL=https://${HOLA_APP_HOST}`. The Docker-in-Docker sidecar and its `privileged` grant in the current catalog package are no longer needed.
- **Open on the operator's side**: whether the Mac trusts the Hola host's certificate depends on how that host's domain/TLS is set up (Let's Encrypt via DNS-01 → trusted; self-signed → use `--ca-cert`). Updating the `try-hola/apps` catalog entry is a separate change in a different repository and is not part of this feature.

## R11 — Reuse decisions (FR-038)

Judged against one question: does it help an operator get one verified native ARM64 job with credentials kept on the server?

| Component | Decision | Why |
| --- | --- | --- |
| Hono server, static/SPA serving (`src/server.ts`) | **Keep** | Already the right shape for one container. |
| `Dockerfile`, CI (`.github/workflows/test.yml`) | **Adapt** | Drop socket assumptions; add worker build and tests. |
| GitHub App credential storage (`src/github/credentials.ts`) | **Keep** | AES-256-GCM at rest, installation tokens in memory — satisfies FR-010. Add tests (none today). |
| GitHub App manifest flow (`src/routes/github-app.ts`) | **Adapt** | Fix permissions (R6); add private-repository selection and an access check. |
| GitHub client (`src/github/client.ts`) | **Adapt** | Repository-only; add JIT config, get-runner, delete-runner by id, job lookup. Injected, not `mock.module`. |
| Forward-auth middleware (`src/middleware/auth.ts`) | **Adapt** | Add optional shared secret; never applied to `/worker/*`. |
| SQLite connection (`src/db/schema.ts`) | **Adapt** | Keep connection code; add versioned migrations (today it is only `CREATE TABLE IF NOT EXISTS`). |
| Pools: `src/db/pools.ts`, `src/routes/pools.ts`, `src/routes/runners.ts`, `src/routes/status.ts` | **Replace** | Pool/scale model is retired (FR-039). |
| Docker client and provisioner (`src/docker/client.ts`, `src/runner/provisioner.ts`) | **Remove from server** | Conflict with FR-006/FR-031/FR-032 (socket mount into job containers at `provisioner.ts:160-163`, `unless-stopped` restart at `:164`). Ideas reused in the worker: image presence check, remove-on-failure. |
| Status helper/poller (`src/runner/status-helper.ts`, `status-poller.ts`) | **Replace** | Reads Docker directly and only polls while a browser is subscribed. |
| SSE multiplexer and stream route (`status-multiplexer.ts`, `routes/status-stream.ts`) | **Adapt** | Keep the fan-out; change the payload to one app snapshot. |
| Container log streaming (`src/routes/logs.ts`, `LogDrawer`) | **Drop** | Needs engine access from the server; not required by the spec. |
| Frontend shell, CSS tokens, `apiFetch`, Login, `StatusBadge`, SSE provider | **Keep/adapt** | Sound and already tested. |
| Dashboard, Settings pages | **Adapt** | New content: connection, pairing, start, runner record. |
| `NewPool`, `PoolCard`, `RunnerRow`, `usePools` | **Replace** | Pool UI is retired. |
| `dockerode`, `@types/dockerode` dependencies | **Remove** | Server no longer talks to an engine; the worker shells out to the Docker CLI so it follows the Mac's active context exactly. |
| `compose.yaml`, `compose.dev.yaml` | **Adapt** | Remove the socket mount and `DOCKER_SOCKET`. |

## R12 — Testing approach

- **Server and worker**: `bun test` (already parallel across files). Dependencies are injected (GitHub client, clock, command runner) rather than `mock.module`, which leaks process-wide (noted in `src/routes/runners.test.ts`).
- **Worker checks**: table-driven tests feeding recorded command outputs for each refusal case in R7; no Docker needed in CI.
- **End to end without GitHub or a Mac**: an integration test starts the server in-process with a fake GitHub client and drives the worker's loop with a fake command runner through pair → start → claim → exit → cleanup, plus the negative path.
- **Frontend**: Vitest + Testing Library, as today.
- **Live validation**: cannot be performed from CI or the implementation environment (needs a real Mac, GitHub App and private repository). `evidence/README.md` ships marked **LIVE VALIDATION PENDING** for both the positive and the negative proof (FR-037), with the exact procedure in [quickstart.md](./quickstart.md).
