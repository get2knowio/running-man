# Tasks: GitHub Actions Runner Management Web App

**Input**: Design documents from `specs/001-runner-management-ui/`

**Prerequisites**: plan.md ✅ | spec.md ✅ | research.md ✅ | data-model.md ✅ | contracts/ ✅ | quickstart.md ✅

**Tech Stack**: Bun 1.x · TypeScript · Hono · Dockerode · @octokit/rest · React 19 · Vite 8 · Tailwind CSS v4 · bun:sqlite

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel with other [P] tasks in the same phase
- **[Story]**: User story this task belongs to (US1–US6)
- Exact file paths are included in every task description

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Establish the project skeleton, tooling, and build pipeline so all subsequent phases have a consistent foundation.

- [ ] T001 Rename/remove generated `index.ts` stub and verify `tsconfig.json` `include`/`exclude` are correct for `src/` backend only; confirm `frontend/` has its own `tsconfig.json`
- [ ] T002 Create `data/` directory with `.gitkeep`; add `data/` to `.gitignore` (SQLite volume mount target, never committed)
- [ ] T003 [P] Create `.env.example` with all variables from `specs/001-runner-management-ui/contracts/env.md` (GITHUB_TOKEN, AUTH_SECRET, PORT, DATA_DIR, DOCKER_SOCKET, LOG_LEVEL)
- [ ] T004 [P] Create `compose.yaml` (production) with `running-man` service, `/var/run/docker.sock` bind-mount, `running-man-data` named volume, `healthcheck`, `restart: unless-stopped`, and env var pass-through
- [ ] T005 [P] Create `compose.dev.yaml` override for local development: mounts `src/` and `frontend/src/` for hot reload, exposes Vite dev server port 5173
- [ ] T006 Create multi-stage `Dockerfile`: stage 1 `frontend-builder` (bun install + vite build in `frontend/`), stage 2 `backend-deps` (bun install --production), stage 3 final `oven/bun:1-alpine` copying `frontend/dist/`, `node_modules/`, `src/`; add `HEALTHCHECK CMD wget -qO- http://localhost:3000/health || exit 1`
- [ ] T007 [P] Update `frontend/vite.config.ts` to use `@tailwindcss/vite` plugin and configure API proxy to `http://localhost:3000` for dev mode
- [ ] T008 [P] Replace generated Tailwind CSS import in `frontend/src/index.css` with Tailwind v4 `@import "tailwindcss"` directive; delete placeholder styles from `frontend/src/App.css`
- [ ] T009 Add `scripts` to root `package.json`: `"dev:backend"`, `"dev:frontend"`, `"build"` (runs frontend build then checks backend types), `"start"` (`bun src/server.ts`)

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core backend infrastructure that every user story depends on. No user story can begin until this phase is complete.

**⚠️ CRITICAL**: Complete all tasks in this phase before starting Phase 3+

- [ ] T010 Verify `src/db/schema.ts` matches `specs/001-runner-management-ui/data-model.md` exactly (columns, CHECK constraints, defaults); add `CHECK(desired_count BETWEEN 1 AND 20)` constraint if missing
- [ ] T011 Verify `src/db/pools.ts` CRUD helpers include all new columns (`docker_host`, `docker_tls_*`); add `listPools`, `getPool`, `createPool`, `updatePool`, `deletePool` if any are missing
- [ ] T012 [P] Create `src/middleware/auth.ts`: Hono middleware that reads `Authorization: Bearer {token}` header, compares to `process.env.AUTH_SECRET`, returns `{error:"Unauthorized"}` with HTTP 401 if missing or wrong; skip check for `GET /health`
- [ ] T013 [P] Verify `src/docker/client.ts` `getDockerClient()` factory handles all three connection modes (local socket, remote TCP plain, remote TCP+TLS) per `specs/001-runner-management-ui/research.md` Decision 4; add `pingDockerHost()` if missing
- [ ] T014 [P] Create `src/github/client.ts`: export `getOctokit()` (returns `@octokit/rest` Octokit instance using `process.env.GITHUB_TOKEN`), `mintRegistrationToken(pool: PoolRow): Promise<string>` (POST to org or repo endpoint based on `target_type`), `listRunners(pool: PoolRow): Promise<GitHubRunner[]>` (GET org or repo runners), `deleteRunner(pool: PoolRow, runnerId: number): Promise<void>`
- [ ] T015 Create `src/server.ts`: Bun.serve() entry point; mount Hono app at `/api/*`; serve `frontend/dist/` as static files at `/`; return `index.html` for all unmatched non-API routes (SPA fallback); wire auth middleware to all `/api/*` routes except `/health`; export `GET /health` returning `{status:"ok",version:process.env.npm_package_version ?? "dev"}`

**Checkpoint**: Foundation complete — user story phases can now be started in parallel where noted.

---

## Phase 3: User Story 6 — Install in Home Lab (Priority: P1) 🎯 First Deliverable

**Goal**: A working `docker compose up -d` install with health check and login wall — the shell that all other features will live inside.

**Independent test**: `quickstart.md` Scenario 1 — health returns `{"status":"ok"}`, login page renders, dashboard shows empty state.

- [ ] T016 [US6] Create `frontend/src/pages/Login.tsx`: form with a single password input; on submit, store token in `sessionStorage` as `auth_token`, redirect to `/`; display error on 401
- [ ] T017 [US6] Create `frontend/src/api/client.ts`: typed `apiFetch(path, options?)` wrapper that reads `auth_token` from `sessionStorage`, sets `Authorization: Bearer` header, redirects to `/login` on 401
- [ ] T018 [US6] Create `frontend/src/pages/Dashboard.tsx`: shell layout with top nav ("🏃 Running Man", "+ New Pool" button placeholder), empty-state message when no pools exist, `<Outlet>` for future pool cards
- [ ] T019 [US6] Wire React Router in `frontend/src/main.tsx`: `/login` → `Login`, `/` → `Dashboard` (guarded — redirect to `/login` if no `auth_token` in sessionStorage)
- [ ] T020 [US6] Verify `Dockerfile` multi-stage build produces working image: `docker build -t running-man:local .` succeeds; `docker run --rm -p 3000:3000 -e AUTH_SECRET=test running-man:local` serves UI and `/health` returns 200
- [ ] T021 [US6] Verify `compose.yaml` works end-to-end per `quickstart.md` Scenario 1: `docker compose up -d`, health check passes, login page accessible, auth rejection returns 401 (Scenario 8)

---

## Phase 4: User Story 1 — Define and Launch a Runner Pool (Priority: P1)

**Goal**: Operator can define a pool, click Launch, and see runners come online in GitHub.

**Independent test**: `quickstart.md` Scenario 2 — 2 runners provisioned and online in GitHub within 90 seconds.

**Depends on**: Phase 2 (foundation), Phase 3 (UI shell)

- [ ] T022 [US1] Create `src/routes/pools.ts`: implement all pool CRUD routes per `contracts/api.md` — `GET /api/pools`, `POST /api/pools` (validate desired_count 1–20, target format), `GET /api/pools/:id`, `PUT /api/pools/:id`, `DELETE /api/pools/:id` (reject if containers running); register on Hono app in `src/server.ts`
- [ ] T022a [US1] Add `POST /api/pools/:id/test-connection` to `src/routes/pools.ts` per `contracts/api.md`: call `pingDockerHost(pool)`, return `{reachable: true, docker_version}` on success or `{reachable: false, error: string}` on failure (never throw 500); register on Hono app — **must be implemented before NewPool form UI (T026)**
- [ ] T023 [US1] Create `src/runner/provisioner.ts`: implement `provisionPool(pool: PoolRow): Promise<ProvisionResult>` — call `mintRegistrationToken()`, write token to `/tmp/running-man-token-{poolId}-{slot}`, call `dockerode.createContainer()` with labels (`running-man.pool_id`, `running-man.slot`, `running-man.managed=true`, `com.docker.compose.container-number`), bind-mounts (`runner_workdir`, docker socket, token file), env vars per earlybird-runner pattern, restart policy `unless-stopped`; call `.start()`; clean up token file after container starts
- [ ] T024 [US1] Create `src/routes/runners.ts`: implement `POST /api/pools/:id/start` — look up pool, call `provisionPool()` for each missing slot up to `desired_count`, return `{started, already_running, message}`; register on Hono app
- [ ] T025 [US1] Create `frontend/src/hooks/usePools.ts`: `usePools()` hook using `apiFetch` — returns `{pools, loading, error, refetch, createPool, deletePool}`
- [ ] T026 [P] [US1] Create `frontend/src/pages/NewPool.tsx`: multi-field form (name, target type radio, target, runner URL, count 1–20, labels, group, image, workdir, disable_update toggle); "Docker Host" section with local/remote toggle — shows TCP URL field + optional TLS path fields when remote selected; "Test Connection" button calls `POST /api/pools/:id/test-connection` and shows result inline; on submit calls `createPool()`, redirects to Dashboard on success
- [ ] T027 [P] [US1] Add pool cards to `frontend/src/pages/Dashboard.tsx`: render one `<PoolCard>` per pool from `usePools()`; show pool name, target, desired count, "Launch" button that calls `POST /api/pools/:id/start`; show provisioning feedback (loading state, success/error toast)
- [ ] T028 [P] [US1] Create `frontend/src/components/PoolCard.tsx`: displays pool name, target type badge (org/repo), runner URL, desired count, Docker host indicator (local/remote); action buttons: "Launch", "Scale", "Drain", "Deprovision" (stubbed for now); "Edit" and "Delete" links

---

## Phase 5: User Story 2 — Monitor Runner Status (Priority: P1)

**Goal**: Dashboard shows live per-runner status (online/offline/busy) auto-updating via SSE.

**Independent test**: `quickstart.md` Scenario 3 — stopping a container appears as offline on dashboard within 15 seconds.

**Depends on**: Phase 4 (runners must exist to monitor)

- [ ] T029 [US2] Create `src/runner/status.ts`: implement `getPoolStatus(pool: PoolRow): Promise<PoolStatus>` — call `docker.listContainers({all:true, filters:{label:['running-man.pool_id='+pool.id]}})`, call `listRunners(pool)`, merge by slot number into `RunnerInstance[]`, build `PoolStatus` aggregate; handle Docker host unreachable and GitHub API errors independently (set `docker_host_reachable`/`github_reachable` flags, populate `error` field) without throwing
- [ ] T030 [US2] Create `src/routes/status.ts`: implement `GET /api/pools/:id/runners` (one-shot snapshot) and `GET /api/pools/:id/status` (SSE stream) per `contracts/api.md`; SSE handler sets up a `setInterval` every 5 seconds calling `getPoolStatus()`, writes `event: status\ndata: {JSON}\n\n` to response stream; cleans up interval on connection close; register on Hono app
- [ ] T031 [US2] Create `frontend/src/hooks/usePoolStatus.ts`: `usePoolStatus(poolId: string)` hook — opens `EventSource` to `/api/pools/${poolId}/status` with auth header (via URL param or cookie fallback since EventSource doesn't support custom headers natively — use short-lived token query param: `?token={AUTH_SECRET}`); parses `status` and `error` events; updates React state; reconnects on close; cleans up on unmount
- [ ] T032 [P] [US2] Create `frontend/src/components/RunnerRow.tsx`: displays slot number, container name, `<StatusBadge>` for container status, `<StatusBadge>` for GitHub status, busy indicator (spinning icon when `github_busy=true`), uptime from `container_started_at`; "Logs" button (stub for Phase 8)
- [ ] T033 [P] [US2] Create `frontend/src/components/StatusBadge.tsx`: colored pill component — green/online, red/offline, yellow/busy, grey/stopped, orange/exited; accepts `status` string prop
- [ ] T034 [US2] Update `frontend/src/components/PoolCard.tsx` to use `usePoolStatus()` — replace static desired_count display with live `{online}/{total} online, {busy} busy` summary; render `<RunnerRow>` for each runner in `poolStatus.runners`; show pool-scoped error banner when `poolStatus.error` is set; show Docker host unreachable warning when `docker_host_reachable=false`

---

## Phase 6: User Story 3 — Scale a Pool (Priority: P2)

**Goal**: Operator can increase or decrease desired_count; scale-up starts new runners, scale-down stops idle runners only.

**Independent test**: `quickstart.md` Scenario 4 — scale 2→4 shows 4 online; scale back 4→2 shows 2 online without disrupting existing runners.

**Depends on**: Phase 4 (provisioner), Phase 5 (status for busy-check)

- [ ] T035 [US3] Add `scalePool(pool: PoolRow, newCount: number): Promise<ScaleResult>` to `src/runner/provisioner.ts`: if scaling up, provision missing slots (reuse `provisionPool` slot logic); if scaling down, call `getPoolStatus()` to identify idle slots from the top down, stop idle containers (`docker.getContainer(id).stop()`), skip busy containers (log a warning); return `{previous_count, new_count, started, stopped, skipped_busy}`
- [ ] T036 [US3] Add `POST /api/pools/:id/scale` to `src/routes/runners.ts` per `contracts/api.md`; validate `desired_count` 1–20; call `scalePool()`; also update `pools.desired_count` in SQLite via `updatePool()`
- [ ] T037 [US3] Add scale UI to `frontend/src/components/PoolCard.tsx`: replace "Scale" stub button with an inline `+`/`-` control showing current desired_count; clicking calls `POST /api/pools/:id/scale`; disable `-` when count is 1; disable `+` when count is 20; show spinner during in-flight request

---

## Phase 7: User Story 4 — Drain and Deprovision (Priority: P2)

**Goal**: Operator can gracefully drain (stop containers, keep registrations) or fully deprovision (delete registrations + containers).

**Independent test**: `quickstart.md` Scenario 5 — after deprovision, zero containers and zero GitHub registrations remain.

**Depends on**: Phase 4 (provisioner), Phase 5 (status for busy-check), Phase 6 (scale patterns)

- [ ] T038 [US4] Add `drainPool(pool: PoolRow, options: {timeoutMinutes: number, force: boolean}): Promise<DrainResult>` to `src/runner/provisioner.ts`: stop all non-busy containers immediately; for busy containers, poll `getPoolStatus()` every 10 seconds until they finish or `timeoutMinutes` expires, then force-stop; return `{stopped_immediately, waited_and_stopped, force_stopped, message}`
- [ ] T039 [US4] Add `deprovisionPool(pool: PoolRow, options: {force: boolean}): Promise<DeprovisionResult>` to `src/runner/provisioner.ts`: call `drainPool({force})` first, then for each container call `docker.getContainer(id).remove()`, then for each `github_runner_id` call `deleteRunner(pool, id)`; return `{deregistered, containers_removed}`
- [ ] T040 [US4] Add `POST /api/pools/:id/drain` and `POST /api/pools/:id/deprovision` to `src/routes/runners.ts` per `contracts/api.md`; wire to `drainPool()` and `deprovisionPool()` respectively
- [ ] T041 [US4] Wire "Drain" and "Deprovision" buttons in `frontend/src/components/PoolCard.tsx`: "Drain" opens a confirmation dialog with a numeric timeout input (default: 30, label: "Wait up to N minutes for busy runners") and calls `POST /api/pools/:id/drain` with `{timeout_minutes: N}` (FR-009 requires this to be configurable per operation); "Deprovision" shows a separate confirmation dialog before calling `POST /api/pools/:id/deprovision`; on deprovision success, remove pool card from UI (call `deletePool()` from `usePools`)

---

## Phase 8: User Story 5 — Multi-Host Docker Support (Priority: P2)

**Goal**: Pools can target remote Docker hosts (TCP ± TLS); connection test available during pool creation; remote pools behave identically to local pools.

**Independent test**: `quickstart.md` Scenario 6 — `test-connection` returns `reachable: true` with Docker version for a remote host.

**Depends on**: Phase 4 (provisioner uses docker client), Phase 5 (status uses docker client)

- [ ] T042 [US5] *(API endpoint already implemented in T022a)* Add remote Docker host indicator to `frontend/src/pages/NewPool.tsx`: ensure the "Test Connection" button in the Docker Host section is wired to `POST /api/pools/:id/test-connection` (T022a) and displays the returned `docker_version` or error inline; confirm the TLS path fields are shown/hidden correctly based on the local/remote toggle
- [ ] T043 [US5] Add runner log streaming: create `src/routes/logs.ts` with `GET /api/pools/:id/runners/:slot/logs` SSE endpoint — look up container by pool_id + slot label, call `docker.getContainer(id).logs({follow:true, stdout:true, stderr:true, tail:100})`, demux Docker multiplexed stream, write `event: log\ndata: {slot, stream, line}\n\n` per line; handle container-not-found with `event: error`; register on Hono app
- [ ] T044 [P] [US5] Create `frontend/src/components/LogDrawer.tsx`: slide-in panel (fixed right side, full height); opens via "Logs" button on `RunnerRow`; connects `EventSource` to `/api/pools/:id/runners/:slot/logs?token=...`; renders log lines in monospace with stdout/stderr color distinction; auto-scrolls to bottom; "Close" button disconnects EventSource
- [ ] T045 [P] [US5] Wire "Logs" button in `frontend/src/components/RunnerRow.tsx` to open `<LogDrawer poolId={poolId} slot={slot} />`; pass pool and slot as props

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: Production readiness, error handling completeness, UX refinement.

**Depends on**: All previous phases

- [ ] T046 Add GitHub API rate-limit awareness to `src/github/client.ts`: check `x-ratelimit-remaining` header on responses; if remaining < 10, log a warning and skip the next poll cycle for that pool rather than failing with an error
- [ ] T047 [P] Add token expiry guard to `src/runner/provisioner.ts`: GitHub registration tokens expire after 1 hour; if provisioning takes >55 minutes (unlikely but possible for large pools), mint a fresh token for remaining slots
- [ ] T048 [P] Create `frontend/src/components/Toast.tsx` and a `useToast()` hook: shows success/error/info toasts with auto-dismiss (3s success, 8s error); wire to all async actions in PoolCard (launch, scale, drain, deprovision)
- [ ] T049 [P] Add empty and loading states to `frontend/src/pages/Dashboard.tsx`: skeleton placeholder cards while pools are loading; "No pools yet — click + New Pool to get started" empty state with illustrated prompt
- [ ] T050 [P] Add a `Settings` page at `frontend/src/pages/Settings.tsx`: shows current `GITHUB_TOKEN` scope (masked, read from `GET /api/settings`); shows running-man version; links to docs; add `GET /api/settings` endpoint in `src/routes/` returning `{version, github_token_scopes?: string[]}`
- [ ] T051 Verify multi-arch Docker build: `docker buildx build --platform linux/amd64,linux/arm64 -t running-man:local --load .` succeeds (or `--push` to a local registry); confirm `oven/bun:1-alpine` base image supports both platforms
- [ ] T052 [P] Write `bun test` smoke tests in `src/__tests__/`: `auth.test.ts` (middleware rejects missing/wrong token, passes correct token), `pools.test.ts` (CRUD round-trip on an in-memory DB), `github.test.ts` (mintRegistrationToken constructs correct API path for org vs repo)
- [ ] T053 Update `README.md`: add Installation section (prerequisites, clone, .env setup, `docker compose up -d`), Usage section (create pool, launch, monitor), Architecture diagram (ASCII), links to `contracts/api.md` and `contracts/env.md`

---

## Dependency Graph

```
Phase 1 (Setup)
    └── Phase 2 (Foundation)
            ├── Phase 3 (US6 — Install) ──────────────────────────────► Phase 9 (Polish)
            │       └── Phase 4 (US1 — Launch) ───────────────────────► Phase 9
            │               ├── Phase 5 (US2 — Monitor) ──────────────► Phase 9
            │               │       ├── Phase 6 (US3 — Scale) ────────► Phase 9
            │               │       └── Phase 7 (US4 — Drain) ────────► Phase 9
            │               └── Phase 8 (US5 — Multi-Host) ───────────► Phase 9
            │
            (Phase 8 depends on Phase 4 provisioner + Phase 5 status client)
```

**Can be parallelized once Phase 2 is complete**:
- Phase 3 (US6) frontend shell work can proceed alongside Phase 4 (US1) backend work
- Phase 6, 7, and 8 can all begin once Phase 5 is complete
- All [P]-marked tasks within a phase can run in parallel

---

## Implementation Strategy (MVP First)

**MVP (Phases 1–4)**: Install, auth, pool CRUD, provision — delivers a working runner launcher.
- Validates the hardest integration risk (GitHub token minting + Docker container launch) first.
- Phases 3 + 4 together = US6 + US1 = the two most critical P1 stories.

**Increment 2 (Phase 5)**: Live status dashboard — makes the provisioned runners observable.

**Increment 3 (Phases 6 + 7)**: Scale + drain/deprovision — completes the full lifecycle.

**Increment 4 (Phase 8)**: Multi-host + log streaming — differentiating features.

**Increment 5 (Phase 9)**: Polish, tests, README — production-ready release.
