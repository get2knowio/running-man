# Implementation Plan: First Native Linux ARM64 Job on a Paired Mac

**Branch**: `claude/modest-rubin-z0lev0` (feature directory `002-first-arm64-job`) | **Date**: 2026-12-24 | **Spec**: [spec.md](./spec.md)

## Summary

Turn Running Man from "a server that launches runner pools through a Docker socket" into "a server that holds the GitHub credential and decides, plus a Mac worker that verifies and executes". The server stays a single standalone Docker container (Bun + Hono + SQLite + React) with no container-engine access and no dependency on Hola. A new single-file worker for Apple Silicon pairs with the server, long-polls it, proves native linux/arm64 from measurements, claims a single-use launch configuration (a GitHub just-in-time runner config minted only after the proof passes), runs exactly one disposable runner container with the Mac's own Docker CLI, and cleans up. The pool features are retired.

## Technical Context

**Language/Version**: TypeScript 5 on Bun 1.x (server, worker, shared); React 19 + Vite (frontend)

**Primary Dependencies**: Hono 4, `@octokit/rest` 22, `bun:sqlite`; frontend: react-router 7, Tailwind 4. Removed: `dockerode`, `@types/dockerode`. No new runtime dependencies.

**Storage**: SQLite file under `DATA_DIR`, versioned migrations via `PRAGMA user_version`

**Testing**: `bun test` (server, worker, shared, integration); Vitest + Testing Library (frontend); `bun tsc --noEmit`; oxlint (frontend)

**Target Platform**: Server — Linux container, `linux/amd64` and `linux/arm64`. Worker — macOS on Apple Silicon (`bun build --compile --target=bun-darwin-arm64`). Job runner — `linux/arm64` container on the Mac.

**Project Type**: Web service + SPA + companion CLI in one repository

**Performance Goals**: Start click → runner online in GitHub < 2 min with image present (SC-002); cleanup < 1 min after job end (SC-003); dashboard reflects state changes within ~5 s

**Constraints**: Server never touches a container engine; long-lived GitHub credentials never leave the server; worker channel is HTTPS-only with app-enforced bearer credentials; architecture established by measurement only; no dependency on Hola; one host, one runner at a time

**Scale/Scope**: 1 operator, 1 repository, 1 paired Mac, 1 active runner; runner history kept indefinitely for now

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

`.specify/memory/constitution.md` is still the unfilled Spec Kit template, so the project has ratified no principles and there are no gates to evaluate. **Result: PASS (vacuous)**, before and after design. Working rules adopted for this feature in the absence of a constitution: every functional requirement that can be tested without live hardware gets an automated test; dependencies are injected rather than module-mocked; deferred work becomes GitHub issues, not inline TODOs.

## Project Structure

### Documentation (this feature)

```text
specs/002-first-arm64-job/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── operator-api.md
│   ├── worker-api.md
│   ├── worker-cli.md
│   └── env.md
├── evidence/
│   └── README.md          # LIVE VALIDATION PENDING until sections B/C of quickstart are run
└── tasks.md               # created by /speckit-tasks
```

### Source Code (repository root)

```text
shared/                         # imported by server and worker; no I/O
├── verification.ts             # facts type + evaluate(facts) -> pass | reasons[]   (+ .test.ts)
├── protocol.ts                 # worker API request/response types, pairing token codec (+ .test.ts)
└── labels.ts                   # label validation, runner name generation (+ .test.ts)

src/                            # server
├── server.ts                   # ADAPT: mounts operator app + worker app, starts reconciler
├── config.ts                   # NEW: one place that reads env (see contracts/env.md)
├── middleware/auth.ts          # ADAPT: optional shared secret; not applied to /worker
├── middleware/worker-auth.ts   # NEW: bearer host token -> host
├── db/schema.ts                # ADAPT: versioned migrations
├── db/{settings,hosts,pairing,runners,events}.ts   # NEW
├── github/credentials.ts       # KEEP (+ tests)
├── github/client.ts            # ADAPT: GitHubPort interface; JIT, get/delete runner, repos, job lookup
├── core/start.ts               # NEW: start/stop/cleanup use-cases
├── core/claim.ts               # NEW: claim use-case (verify -> mint JIT)
├── core/reconciler.ts          # NEW: always-on state reconciliation
├── core/snapshot.ts            # NEW: dashboard snapshot + SSE fan-out (from status-multiplexer)
├── core/evidence.ts            # NEW: redacted export
├── routes/{auth,github-app}.ts # KEEP / ADAPT (permissions, repo selection)
├── routes/api.ts               # NEW: operator API
├── routes/worker.ts            # NEW: worker API
└── (deleted) db/pools.ts, docker/, runner/, routes/{pools,runners,status,status-stream,logs,settings}.ts

worker/                         # Mac worker (compiled to one executable)
├── main.ts                     # CLI entry: pair | check | run | status | unpair
├── exec.ts                     # CommandRunner interface + Bun.spawn implementation
├── facts.ts                    # measures host/engine/image/runner-binary facts
├── docker.ts                   # the allowed docker invocations
├── client.ts                   # HTTPS client for /worker/v1 (https-only, optional CA)
├── state.ts                    # ~/.config/running-man/worker.json (0600)
└── loop.ts                     # poll -> verify -> claim -> run -> report -> cleanup

tests/integration/e2e.test.ts   # in-process server + worker loop with fakes

frontend/src/
├── pages/{Dashboard,Settings,RunnerRecord,Login}.tsx    # ADAPT / NEW
├── components/{ConnectionCard,HostCard,RunnerCard,PairDialog,StatusBadge}.tsx
├── context/AppStateContext.tsx                          # from PoolStatusContext
└── (deleted) pages/NewPool.tsx, components/{PoolCard,RunnerRow,LogDrawer}.tsx, hooks/usePools.ts

docs/
├── deploy/standalone.md        # repeatable install with Docker Compose + reverse proxy
├── deploy/hola.md              # optional recipe (configuration only)
├── mac-worker.md               # short Mac setup procedure
├── proof-workflow/running-man-arm64.yml
└── negative-test.md

deploy/
├── compose.yaml                # app + Caddy example (TLS, operator auth, /worker/v1 bypass)
└── Caddyfile
```

**Structure Decision**: Keep the existing single-package layout (`src/` server, `frontend/` SPA) and add two sibling roots: `shared/` for pure logic both sides must agree on (most importantly the verification verdict) and `worker/` for the Mac program. `bunfig.toml` test root widens from `src` to the repository root (excluding `frontend/`). `package.json` gains `build:worker` and `test` stays `bun test`.

## Design Notes

- **Trust boundary**: operator app and worker app are separate Hono instances mounted at `/api`,`/github-app`,`/auth` and `/worker/v1`. Operator middleware is never on the worker app and vice versa.
- **Secrets in memory only**: the JIT config exists in one HTTP response and one child-process environment. It is not a column, not an event, not a log line.
- **One verdict function**: `shared/verification.ts#evaluate` is the single definition of "native ARM64". The worker uses it to fail fast and print reasons; the server uses it to decide. A worker cannot talk the server into a registration.
- **Idempotent cleanup**: container removal and registration retirement are each safe to repeat and are tracked separately, so a partial failure is visible and retryable.
- **Operator-safe defaults**: with `FORWARD_AUTH_ENABLED` unset the operator API refuses everything, as today.
- **Migration**: migration 2 drops `pools`; an App created by an earlier version lacks runner permissions and must be re-created — surfaced by the access check with a clear message.

## Risks and how they are handled

| Risk | Handling |
| --- | --- |
| GitHub permission or JIT details differ from documentation knowledge | Access check surfaces it in the dashboard; `GitHubPort` isolates the calls; live validation (quickstart B) is the final proof and is explicitly marked pending. |
| `docker context inspect` shape differs across Docker Desktop / OrbStack / Colima | Facts parser is tolerant and returns `check_incomplete` with the raw observation rather than guessing; fixtures per engine can be added from `check --json` output. |
| Runner image layout changes (binary path, env-var input) | Path is a constant with a fallback probe; failure is a refusal with the observed value, not a silent pass. |
| Mac sleeps mid-run | Shown as contact lost, then failed with cleanup from the server side; full recovery is MVP 03. |
| Live proof cannot run in CI | Deterministic end-to-end test with fakes + written live procedure + pending marker. |

## Complexity Tracking

No constitution violations to justify.
