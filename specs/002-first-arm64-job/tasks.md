# Tasks: First Native Linux ARM64 Job on a Paired Mac

**Input**: Design documents in `specs/002-first-arm64-job/` — [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Tests**: Included. The spec's requirements on refusal, single-use claims, cleanup and "no registration on refusal" are only meaningful if test-backed.

**Phase order**: Stories are built in dependency order, not strict priority order. US1 (P1, the real job) cannot run until a repository is connected (US3, P2) and a Mac is paired (US4, P2), and it embeds the verification of US2 (P1). So: US3 → US4 → US2 → US1 → US5.

**Conventions**: `[P]` = different files, no dependency on an unfinished task. Tests are co-located (`foo.test.ts` beside `foo.ts`) except the integration test. Dependencies are injected (`GitHubPort`, `CommandRunner`, `Clock`); do not use `mock.module`.

---

## Phase 1: Setup

- [X] T001 Remove the retired pool/engine code and its tests: `src/db/pools.ts`, `src/docker/`, `src/runner/`, `src/routes/{pools,runners,status,status-stream,logs,settings}.ts` (and `*.test.ts` beside them); remove their mounts from `src/server.ts` so the server still boots with `/health`, `/auth`, `/github-app` (FR-039, research R11)
- [X] T002 Remove `dockerode` and `@types/dockerode` from `package.json`, add scripts `build:worker` (`bun build --compile --target=bun-darwin-arm64 worker/main.ts --outfile dist/running-man-worker`) and keep `test`; refresh `bun.lock`; add `dist/` to `.gitignore`
- [X] T003 [P] Widen the test root in `bunfig.toml` to cover `src/`, `shared/`, `worker/`, `tests/` (not `frontend/`), and include `shared/`, `worker/`, `tests/` in `tsconfig.json`
- [X] T004 [P] Remove the Docker socket mount and `DOCKER_SOCKET` from `compose.yaml`, `compose.dev.yaml`, `.env.example` and `Dockerfile` comments; add the new variables from `contracts/env.md` to `.env.example`
- [X] T005 [P] Delete retired frontend files `frontend/src/pages/NewPool.tsx`, `frontend/src/components/{PoolCard,RunnerRow,LogDrawer}.tsx`, `frontend/src/hooks/{usePools,usePoolStatus}.ts` and their tests; remove their routes from `frontend/src/main.tsx` so the frontend still builds

---

## Phase 2: Foundational (blocks every story)

- [X] T006 Create `src/config.ts`: the single reader of environment variables in `contracts/env.md` (validated, typed, testable via an injected env object) with tests in `src/config.test.ts`
- [X] T007 Add versioned migrations to `src/db/schema.ts` (`PRAGMA user_version`): migration 1 = existing tables, migration 2 = drop `pools`, create `settings`, `hosts`, `pairing_codes`, `runners`, `runner_events`, `security_events` with the partial unique indexes in `data-model.md`; tests in `src/db/schema.test.ts` (fresh DB, upgrade from a v1 DB containing a `pools` row)
- [X] T008 [P] Create `shared/protocol.ts`: request/response types for `contracts/worker-api.md`, the `rmpair1.` pairing-token encode/decode, and error codes; tests in `shared/protocol.test.ts`
- [X] T009 [P] Create `shared/labels.ts`: validation for `data-model.md` `settings.deployment_label`, label-set builder, and runner name generator for `data-model.md` `runners.name`; tests in `shared/labels.test.ts`
- [X] T010 [P] Create `src/db/events.ts`: append/read helpers for `runner_events` and `security_events` with a redaction guard that rejects any detail containing a key named like a secret; tests in `src/db/events.test.ts`
- [X] T011 Adapt `src/middleware/auth.ts`: read config from `src/config.ts`; when `FORWARD_AUTH_SECRET` is set require the secret header (constant-time compare) before trusting the identity header; tests in `src/middleware/auth.test.ts` covering no header, header without secret, wrong secret, correct secret, forward-auth disabled (FR-002, research R3)
- [X] T012 Define `GitHubPort` in `src/github/client.ts` (listPrivateRepos, getRepo, checkRunnerAccess, generateJitConfig, getRunner, deleteRunner, findJobForRunner) with the Octokit implementation, repository-scoped only; add `src/github/fake.ts` (in-memory fake used by tests) and unit tests for the fake's behaviours in `src/github/fake.test.ts`
- [X] T013 [P] Add tests for `src/github/credentials.ts` in `src/github/credentials.test.ts`: encrypt/decrypt round trip, wrong `APP_SECRET` fails, private key never returned by status (FR-010)
- [X] T014 Create `src/core/snapshot.ts`: build the dashboard snapshot in `data-model.md` and an in-process publish/subscribe for SSE (adapted from the deleted status multiplexer); tests in `src/core/snapshot.test.ts` (snapshot contains no secret fields)
- [X] T015 Restructure `src/server.ts` into `createApp(deps)` returning one Hono app with two sub-apps — operator (`/api`, `/github-app`, `/auth`, with operator auth) and worker (`/worker/v1`, without it) — plus `/health` and static/SPA; export a `start()` used by the container entry; test in `src/server.test.ts` that operator middleware is not on `/worker/v1` and that an operator identity header on `/worker/v1/poll` yields `401`

**Checkpoint**: `bun tsc --noEmit && bun test` green; frontend builds.

---

## Phase 3: User Story 3 — Connect one trusted private repository, once (P2, prerequisite)

**Goal**: Operator connects GitHub once and selects one private repository; it persists.
**Independent test**: With the fake GitHub, connect, list, select a private repo, restart (new app instance on same DB) → still selected; public repo and missing access are refused.

- [X] T016 [P] [US3] Create `src/db/settings.ts`: singleton accessors for `data-model.md` `settings.repo_id`, `settings.repo_full_name`, `settings.deployment_label`, `settings.runner_image` with the "only while no runner is non-terminal" rule; tests in `src/db/settings.test.ts`
- [X] T017 [US3] Fix the GitHub App manifest in `src/routes/github-app.ts` to request `administration: write`, `actions: read`, `metadata: read`; add a test in `src/routes/github-app.test.ts` asserting the manifest permissions and that callbacks require operator auth (research R6)
- [X] T018 [US3] Implement `GET /api/github/repos`, `PUT /api/github/repo`, `PUT /api/settings`, `GET /api/state`, `GET /api/events` in `src/routes/api.ts` per `contracts/operator-api.md`, including private-only (FR-011) and runner-access check (FR-009); tests in `src/routes/api.github.test.ts` (unauthenticated refused, public repo `422`, missing access `422` with what is missing, selection persists across app instances)
- [X] T019 [P] [US3] Frontend: `frontend/src/context/AppStateContext.tsx` (snapshot over SSE, replaces `PoolStatusContext`), `frontend/src/components/ConnectionCard.tsx` and the repository picker + trusted-workflows notice in `frontend/src/pages/Settings.tsx`; tests in `frontend/src/components/ConnectionCard.test.tsx`

---

## Phase 4: User Story 4 — Pair the Mac as the only machine allowed to launch (P2, prerequisite)

**Goal**: One Mac is paired through a single-use, expiring code; only it holds a credential for the worker channel.
**Independent test**: Create a code, redeem it once with host facts → host appears; second redeem, expired code, second host, and a bad token are refused and recorded.

- [X] T020 [P] [US4] Create `src/db/pairing.ts` and `src/db/hosts.ts` implementing `data-model.md` `pairing_codes.expires_at`, `pairing_codes.used_at`, `hosts.token_hash`, `hosts.revoked_at`, `hosts.last_seen_at` (atomic redeem, one un-revoked host); tests in `src/db/pairing.test.ts` and `src/db/hosts.test.ts`
- [X] T021 [US4] Create `src/middleware/worker-auth.ts` (bearer token → host, updates last-seen, records `worker_bad_token`) with tests in `src/middleware/worker-auth.test.ts`
- [X] T022 [US4] Implement `POST /api/pairing` and `DELETE /api/host` in `src/routes/api.ts`, and `POST /worker/v1/pair` (with the in-process rate limit) and `POST /worker/v1/poll` (long poll returning `none` for now) in `src/routes/worker.ts`, per the contracts; tests in `src/routes/pairing.test.ts` (10-minute expiry with injected clock, single use, second host `409`, unauthenticated operator refused, token returned once and stored only as a hash, unpair revokes)
- [X] T023 [P] [US4] Worker scaffolding: `worker/exec.ts` (`CommandRunner` + Bun.spawn implementation, never logs env), `worker/state.ts` (`~/.config/running-man/worker.json`, mode `0600`), `worker/client.ts` (https-only, loopback exception flag, optional CA file); tests in `worker/state.test.ts` and `worker/client.test.ts` (refuses `http://` non-loopback)
- [X] T024 [US4] Worker host facts and `pair` / `status` / `unpair` / `--version` commands in `worker/facts.ts` (host section only) and `worker/main.ts` per `contracts/worker-cli.md`; tests in `worker/pair.test.ts` using a fake `CommandRunner` and an in-process server
- [X] T025 [P] [US4] Frontend: `frontend/src/components/HostCard.tsx` and `frontend/src/components/PairDialog.tsx` (shows the one-time command and expiry, unpair with confirmation, in-contact indicator); tests in `frontend/src/components/HostCard.test.tsx`

---

## Phase 5: User Story 2 — Refuse anything that is not native ARM64 (P1)

**Goal**: One measured, shared definition of "native ARM64" that fails closed with a named reason.
**Independent test**: Table of recorded command outputs → each refusal case yields its distinct code and observed value; all-pass yields pass.

- [X] T026 [P] [US2] Create `shared/verification.ts`: the facts type and `evaluate(facts)` returning pass or reasons, implementing every row of research R7 (codes `host_not_apple_silicon`, `worker_translated`, `engine_remote`, `engine_not_arm64`, `image_missing_arm64`, `image_not_arm64`, `runner_binary_not_arm64`, `emulation_required`, `check_incomplete`); table-driven tests in `shared/verification.test.ts` including "labels/names are never consulted" and missing/garbled facts
- [X] T027 [US2] Complete `worker/facts.ts` (engine, image incl. `docker pull --platform linux/arm64` when absent, runner-binary probe) and `worker/docker.ts` (only the invocations allowed by `contracts/worker-cli.md`); tests in `worker/facts.test.ts` from recorded outputs: Intel host, translated worker, remote `tcp://` context, `DOCKER_HOST` set to remote, amd64 engine, amd64-only image (pull fails), local amd64 image, x86_64 runner binary, command failure
- [X] T028 [US2] Worker `check [--image] [--json]` command in `worker/main.ts` printing one line per check with observed value; exit code 3 on any refusal; test in `worker/check.test.ts`

---

## Phase 6: User Story 1 — Run one real job on the Mac from a click (P1) 🎯 MVP

**Goal**: Start one runner → verified → claimed → online → busy → finished → cleaned up, visible live.
**Independent test**: `tests/integration/e2e.test.ts` passes for the positive and the negative path.

- [X] T029 [P] [US1] Create `src/db/runners.ts` implementing the state machine in `data-model.md` (`runners.state`, `runners.launch_expires_at`, `runners.launch_claimed_at`, `runners.labels`, `runners.runner_os`, `runners.runner_arch`, `runners.execution_method`, one non-terminal runner) with guarded transitions and event writes; tests in `src/db/runners.test.ts`
- [X] T030 [US1] Create `src/core/start.ts`: start (guards: repo selected and accessible, host paired and in contact, none active; issues the 2-minute launch ticket; **no GitHub registration call**), stop (waiting immediately; busy requires `confirmBusy`), retry-cleanup; tests in `src/core/start.test.ts`
- [X] T031 [US1] Create `src/core/claim.ts`: validate caller host, ticket unclaimed/unexpired (atomic), re-evaluate facts with `shared/verification.ts`, on pass mint JIT via `GitHubPort` and return it once, on fail record refusal; tests in `src/core/claim.test.ts` asserting zero `generateJitConfig` calls on refusal, `409` on second claim, `410` after expiry, `403` wrong host, security events written, JIT never stored (FR-014, FR-015, FR-022)
- [X] T032 [US1] Create `src/core/reconciler.ts`: always-on tick that advances `starting→waiting→busy` from GitHub runner status, correlates the job, expires unclaimed tickets, fails runners whose container never starts, flags contact lost / fails `host_lost`, and performs registration retirement after exit (404 = retired); tests in `src/core/reconciler.test.ts` with injected clock incl. "resumes after restart from DB state"
- [X] T033 [US1] Wire operator routes `POST /api/runners`, `GET /api/runners/:id`, `POST /api/runners/:id/stop`, `POST /api/runners/:id/cleanup` in `src/routes/api.ts` and worker routes `poll` (deliver `start`/`stop`/`cleanup` once), `POST /worker/v1/runners/:id/claim`, `POST /worker/v1/runners/:id/events` in `src/routes/worker.ts`; start the reconciler in `src/server.ts`; tests in `src/routes/runners.test.ts`
- [X] T034 [US1] Create `worker/loop.ts` and the `run` command in `worker/main.ts`: poll → facts → claim → `docker run` by image id with the JIT config in the child environment only → report start/exit → `docker rm -f` + verify-empty → report cleanup; handles `stop`, `cleanup`, Ctrl-C; tests in `worker/loop.test.ts` asserting the exact docker argv (no mounts, no socket, no `--privileged`, `--platform linux/arm64`, runs by image id) and that the JIT value appears in no argv, log line or event body (FR-028, FR-032)
- [X] T035 [US1] Create `tests/integration/e2e.test.ts`: in-process server (fake GitHub, injected clock) + worker loop (fake `CommandRunner`): (a) pair → start → claim → online → busy → exit → cleanup → finished, no replacement runner; (b) amd64-only image → failed with image reason and zero JIT calls; (c) second start while active `409`; (d) stop while waiting; (e) cleanup partially fails then retry succeeds; (f) a second start after a finished run re-runs every check (FR-021); (g) the flow passes unchanged when the server process reports a non-ARM architecture (FR-007: nothing reads the server's own architecture)
- [X] T036 [P] [US1] Create `src/core/evidence.ts` and `GET /api/runners/:id/evidence` per the redaction rules in `data-model.md`; tests in `src/core/evidence.test.ts` asserting no token-like strings and the four separate facts host / OS / architecture / execution method (FR-033, FR-034, FR-037)
- [X] T037 [P] [US1] Frontend: `frontend/src/components/RunnerCard.tsx` (Start one runner, state badge, reason, host and image, stop with busy confirmation, retry cleanup), `frontend/src/pages/RunnerRecord.tsx` (verification table, timeline, download evidence), rewrite `frontend/src/pages/Dashboard.tsx`, adapt `frontend/src/components/StatusBadge.tsx`; tests in `frontend/src/components/RunnerCard.test.tsx` (disabled while active with explanation, each state rendered, live update from a snapshot event)

**Checkpoint**: quickstart section A is fully green.

---

## Phase 7: User Story 5 — Install the server repeatably and set up the Mac quickly (P3)

**Goal**: Written, repeatable procedures with no dependency on Hola.
**Independent test**: `docker compose -f deploy/compose.yaml config` validates; docs contain every step of quickstart sections B and C.

- [X] T038 [P] [US5] Create `deploy/compose.yaml` and `deploy/Caddyfile`: app (no published port, no socket) behind Caddy providing TLS, operator authentication that injects `Remote-User` plus the shared secret header and strips client copies, and an unauthenticated route for `/worker/v1/` and `/health`; persistent data volume
- [X] T039 [P] [US5] Write `docs/deploy/standalone.md`: prerequisites, install, upgrade/re-apply (state preserved), proxy requirements from `contracts/env.md`, using a private CA with the worker's `--ca-cert`
- [X] T040 [P] [US5] Write `docs/deploy/hola.md`: optional recipe mapping generic variables to Hola's contract from research R10 (manifest `auth` block with `bypassPaths` and `identitySecretEnv`, no sidecar, no privileged grant); state clearly that the catalog entry lives in another repository
- [X] T041 [P] [US5] Write `docs/mac-worker.md` (prerequisites, get/build the worker, `check`, pair, `run`, stop, unpair), `docs/proof-workflow/running-man-arm64.yml` (the workflow from the source prompt) and `docs/negative-test.md` (quickstart section C)
- [X] T042 [US5] Rewrite `README.md` for the new product shape (what it is, architecture in five lines, links to the docs above, environment table from `contracts/env.md`, no Hola-specific claims) and fix `frontend/src/pages/Login.tsx` copy accordingly
- [X] T043 [US5] Update CI: `.github/workflows/test.yml` adds `bun run build:worker`; `.github/workflows/publish.yml` adds the frontend test step and uploads `dist/running-man-worker` as a release asset

---

## Phase 8: Polish

- [X] T044 Confirm `specs/002-first-arm64-job/evidence/README.md` still states LIVE VALIDATION PENDING for both proofs (do not claim live results), and record in it the automated test counts from the final run
- [X] T045 [P] Grep the tree for leftovers: `pools`, `dockerode`, `DOCKER_SOCKET`, `docker.sock` outside `specs/001-*` and historical notes; remove or reword
- [X] T046 [P] Add structured log lines (respecting `LOG_LEVEL`) for start, claim outcome, state changes, cleanup and security events in `src/core/*.ts`, with a test in `src/core/logging.test.ts` that no log line contains a JIT config or token
- [X] T047 File GitHub issues for anything deferred during implementation (for example: Keychain storage for the host token, macOS service install, updating the `try-hola/apps` catalog entry) and list their numbers at the bottom of this file
- [X] T048 Run the full gate: `bun install --frozen-lockfile && bun tsc --noEmit && bun test && bun run build:worker && (cd frontend && bun run build && bun run lint && bun run test)` and record counts

---

## Dependencies

- Phase 1 → Phase 2 → everything else.
- US3 (T016–T019) and US4 (T020–T025) are independent of each other after Phase 2.
- US2 (T026–T028) needs only Phase 2 plus T023 (worker scaffolding).
- US1 (T029–T037) needs US3, US4 and US2.
- US5 (T038–T043) docs can start after Phase 2; T042/T043 after US1.
- Polish after all stories.

## Parallel examples

- After Phase 2: T016+T019 (US3), T020+T023+T025 (US4) and T026 (US2) can run together — all different files.
- Within US1: T029, T036 and T037 in parallel; T030→T031→T032→T033 sequential (shared `src/routes/*.ts` and core dependencies); T034 parallel with T030–T033; T035 last.
- US5: T038–T041 all parallel.

## Implementation strategy

MVP = Phases 1–6 (everything needed for quickstart section A). Phase 7 makes it installable by someone else; Phase 8 closes out. Live validation (quickstart B and C) is a post-merge operator activity and stays marked pending until performed.

---

## Deferred work filed as issues (T047)

- [#13](https://github.com/get2knowio/running-man/issues/13) Store the Mac worker's host token in the macOS Keychain
- [#14](https://github.com/get2knowio/running-man/issues/14) Run the Mac worker as a login service
- [#15](https://github.com/get2knowio/running-man/issues/15) Update the Running Man entry in try-hola/apps to the new shape
- [#16](https://github.com/get2knowio/running-man/issues/16) Record live validation evidence for the first native ARM64 job
