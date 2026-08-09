# Implementation Plan: GitHub Actions Runner Management Web App

**Branch**: `001-runner-management-ui` | **Date**: 2026-08-09 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/001-runner-management-ui/spec.md`

## Summary

running-man is a full-stack web application that provisions, monitors, scales, and deprovisions GitHub Actions self-hosted runner containers from a browser UI. It runs as a Docker container itself, communicates with Docker hosts (local socket or remote TCP/TLS) via the Docker Engine API, and calls the GitHub REST API to mint registration tokens and query runner status. Pool definitions are persisted in an embedded SQLite database. Status updates are streamed to the browser via Server-Sent Events. The app ships as a multi-arch (`amd64`/`arm64`) Docker image deployable via a single `docker compose up -d`.

## Technical Context

**Language/Version**: TypeScript 5.x on Bun 1.x (runtime, test runner, package manager, SQLite)

**Primary Dependencies**:
- `hono` — lightweight HTTP router running on Bun.serve()
- `@octokit/rest` — GitHub REST API client (token minting, runner status)
- `dockerode` — Docker Engine API client (container lifecycle, log streaming)
- `react` 19 + `vite` 8 — frontend SPA build
- `react-router-dom` 7 — client-side SPA routing (login guard, page navigation)
- `@tailwindcss/vite` 4 — utility-first CSS, zero config
- `bun:sqlite` — built-in SQLite, zero external deps

**Storage**: `bun:sqlite` embedded SQLite database, persisted in a Docker named volume (`running-man-data`)

**Testing**: `bun test` (built-in Bun test runner)

**Target Platform**: Linux Docker container (`linux/amd64`, `linux/arm64`); home lab servers, NAS devices, Raspberry Pi 5, Mac with OrbStack

**Project Type**: Full-stack web application (Bun/Hono backend + React/Vite SPA frontend, served from same process)

**Performance Goals**:
- Runner status freshness ≤ 15 seconds (SC-002)
- Scale-up complete (runners online in GitHub) ≤ 90 seconds (SC-003)
- First-load UI ≤ 2 seconds on LAN
- `docker compose up` to UI accessible ≤ 30 seconds (SC per US6)

**Constraints**:
- Zero external service dependencies (no Redis, Postgres, message broker)
- Multi-arch image: `linux/amd64` + `linux/arm64`
- Single `docker compose up -d` install
- All application routes protected by trusted forward auth; GitHub access uses
  a dynamically created GitHub App installation
- Max 20 runners per pool (hard limit, enforced API + UI)
- `runner_workdir` on remote hosts is operator-managed (running-man does not create it)

**Scale/Scope**: Home lab / small team — ~10 pools, ≤ 20 runners/pool = ~200 runner containers maximum; GitHub API polling across all pools must stay within rate limits

## Constitution Check

*Constitution is an unfilled template — no project-specific gates apply. Standard quality gates enforced:*

- ✅ No external runtime service dependencies introduced
- ✅ Single deployable unit (one Docker image, one compose service)
- ✅ All secrets via environment variables, never committed to source
- ✅ Persistent state in a Docker named volume, not bind-mounted host paths
- ✅ Multi-arch build required (amd64 + arm64)

## Project Structure

### Documentation (this feature)

```text
specs/001-runner-management-ui/
├── plan.md              ← this file
├── research.md          ← Phase 0 decisions
├── data-model.md        ← SQLite schema + entity relationships
├── quickstart.md        ← end-to-end validation guide
├── contracts/
│   ├── api.md           ← REST API + SSE contract
│   └── env.md           ← Environment variable contract
└── tasks.md             ← Phase 2 output (speckit-tasks)
```

### Source Code (repository root)

```text
src/                        # Backend — Bun + Hono
├── db/
│   ├── schema.ts           # SQLite migrations + PoolRow type (exists)
│   └── pools.ts            # CRUD helpers (exists)
├── docker/
│   └── client.ts           # getDockerClient() factory (exists)
├── github/
│   └── client.ts           # getOctokit(), mintRegistrationToken(), listRunners()
├── routes/
│   ├── pools.ts            # /api/pools CRUD
│   ├── runners.ts          # /api/pools/:id/runners, /start, /scale, /drain, /deprovision
│   ├── logs.ts             # /api/pools/:id/runners/:slot/logs  (SSE)
│   └── status.ts           # /api/pools/:id/status  (SSE)
├── middleware/
│   └── auth.ts             # Bearer token gate
├── runner/
│   └── provisioner.ts      # Container launch, slot management, drain logic
└── server.ts               # Bun.serve() entry point, Hono app, static file serving

frontend/                   # React 19 + Vite 8 + Tailwind CSS v4
├── src/
│   ├── components/
│   │   ├── PoolCard.tsx
│   │   ├── RunnerRow.tsx
│   │   ├── LogDrawer.tsx
│   │   └── StatusBadge.tsx
│   ├── pages/
│   │   ├── Dashboard.tsx
│   │   ├── NewPool.tsx
│   │   └── Login.tsx
│   ├── hooks/
│   │   ├── usePoolStatus.ts   # SSE consumer
│   │   └── usePools.ts        # REST fetch + mutations
│   └── api/
│       └── client.ts          # typed fetch wrapper
└── vite.config.ts

Dockerfile                  # Multi-stage: build frontend → bundle backend → minimal image
compose.yaml                # Production compose (running-man service + named volume)
compose.dev.yaml            # Dev override: hot reload, volume mounts
.env.example                # All required + optional env vars documented
```

**Structure Decision**: Full-stack web application (Option 2 variant). Bun serves both the REST/SSE API and the compiled React frontend as static files from the same process — no separate web server or reverse proxy needed for home lab deployment.

## Complexity Tracking

No constitution violations. No justified complexity exceptions required.
