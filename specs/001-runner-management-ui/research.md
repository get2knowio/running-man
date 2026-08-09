# Research: GitHub Actions Runner Management Web App

**Phase 0 — All decisions resolved from design sessions and prior art (earlybird-runner)**

---

## Decision 1: Runtime — Bun over Node.js

**Decision**: Bun 1.x as the sole runtime (backend server, package manager, test runner, SQLite)

**Rationale**: Bun provides built-in SQLite (`bun:sqlite`), a fast HTTP server (`Bun.serve`), and a test runner (`bun test`) — eliminating three separate dependencies (better-sqlite3, express/fastify, jest/vitest). Native TypeScript execution means no separate `tsc` build step for the backend. Critical for a home lab app where operator experience starts with `docker compose up -d`, not a complex toolchain.

**Alternatives considered**:
- Node.js 22 + better-sqlite3 + Express: More mature ecosystem but requires more dependency management; SQLite bindings add native compilation complexity in Docker multi-arch builds.
- Deno: Similar zero-dep appeal but smaller ecosystem for dockerode and Octokit.

---

## Decision 2: HTTP Router — Hono

**Decision**: Hono 4.x on top of `Bun.serve()`

**Rationale**: Hono is purpose-built for edge/Bun runtimes with first-class TypeScript support and near-zero overhead. It handles routing, middleware chaining (critical for the auth bearer-token gate on all routes), and streaming responses (SSE). Under 15KB gzipped.

**Alternatives considered**:
- Raw `Bun.serve()` with manual routing: viable but middleware composition becomes verbose.
- Elysia: Bun-native, but less mature; Hono has wider adoption and more community patterns for SSE.

---

## Decision 3: GitHub API — Octokit.js `@octokit/rest`

**Decision**: `@octokit/rest` v22

**Rationale**: The official GitHub REST API client with full TypeScript types. Key methods used:
- `POST /orgs/{org}/actions/runners/registration-token` — mint short-lived token
- `POST /repos/{owner}/{repo}/actions/runners/registration-token` — same for repos
- `GET /orgs/{org}/actions/runners` — list org runners (online/offline/busy status)
- `GET /repos/{owner}/{repo}/actions/runners` — same for repos
- `DELETE /orgs/{org}/actions/runners/{runner_id}` — permanent deregister

**Rate limit strategy**: GitHub REST API allows 5,000 requests/hour for authenticated PATs. With ≤200 runners across ≤10 pools and 15-second SSE polling, worst case is ~240 status API calls/hour — well within limits. Implement a per-pool status cache with a 10-second TTL to avoid redundant calls when multiple browser tabs are open.

**Alternatives considered**:
- GraphQL API: More efficient for bulk queries but runner management endpoints are REST-only.
- Direct `fetch`: Viable but loses type safety and auth header management.

---

## Decision 4: Docker Client — Dockerode

**Decision**: `dockerode` 5.x

**Rationale**: The de-facto Node.js/Bun Docker Engine API client. Supports Unix sockets (local), TCP with TLS (remote), and has full TypeScript types via `@types/dockerode`. Key operations:
- `docker.createContainer()` + `.start()` — provision runner
- `docker.listContainers({ filters })` — discover managed runners by label
- `docker.getContainer(id).inspect()` — get running state
- `docker.getContainer(id).logs({ follow: true, stdout: true, stderr: true })` — stream logs
- `docker.getContainer(id).stop()` / `.remove()` — drain/deprovision

**Remote host connection modes** (already implemented in `src/docker/client.ts`):
- `null` docker_host → Unix socket at `/var/run/docker.sock`
- `tcp://host:port` + TLS paths → mutual TLS (`https` protocol, reads PEM files)
- `tcp://host:port` without TLS → plain HTTP (LAN/tunnel only)

**Alternatives considered**:
- Docker SDK via shell exec: fragile, hard to stream logs cleanly.
- `docker-modem` directly: lower-level, no benefit over dockerode.

---

## Decision 5: Frontend — React 19 + Vite 8 + Tailwind CSS v4

**Decision**: React 19 SPA, bundled by Vite 8, styled with Tailwind CSS v4 (via `@tailwindcss/vite` plugin)

**Rationale**: React 19 with concurrent features handles the SSE-driven live updates gracefully. Vite 8 produces optimized static assets that Bun serves directly from the same process — no separate static server or reverse proxy. Tailwind v4 CSS-first configuration removes the `tailwind.config.js` file entirely. The compiled `dist/` from the frontend build is embedded in the Docker image.

**Build pipeline**:
1. `bun run --cwd frontend build` → `frontend/dist/`
2. Bun backend serves `frontend/dist/` as static files at `/`
3. All unmatched routes return `index.html` (SPA client-side routing)

**Alternatives considered**:
- HTMX + server-rendered HTML: Simpler, but SSE-driven status cards with per-runner busy state and log drawers need fine-grained reactive updates — React's component model is cleaner.
- Next.js/Remix: Overkill for a single-operator home lab tool; adds SSR complexity.

---

## Decision 6: Status Streaming — Server-Sent Events (SSE)

**Decision**: SSE via Hono's streaming response helpers

**Rationale**: SSE is a one-way server→browser push mechanism over a standard HTTP connection. Advantages over WebSockets for this use case:
- Works through HTTP proxies and reverse proxies (Nginx, Traefik, Caddy) without special config
- Native browser `EventSource` API — no client library needed
- Auto-reconnect built into the browser EventSource spec
- Per-pool status endpoint (`GET /api/pools/:id/status`) pushes a JSON blob every ~5 seconds containing all runner states for that pool

**Polling strategy inside the server**: A background Bun timer per active SSE connection polls Docker + GitHub APIs at 10-second intervals, merges the results, and writes to the SSE stream. Connections are cleaned up on `EventSource.close()`.

**Alternatives considered**:
- WebSockets: Bidirectional, more complex, overkill for status-only push.
- Client-side polling: Simple but causes N×M API calls (N browsers × M pools) vs. server-side polling that deduplicates across all connected clients.

---

## Decision 7: Authentication — Shared-Secret Bearer Token

**Decision**: Single `AUTH_SECRET` env var; Hono middleware validates `Authorization: Bearer <token>` on all API routes; UI stores token in `sessionStorage` after login

**Rationale**: Home lab single-operator use case. No user database, no sessions, no OAuth complexity. The login page accepts the secret and stores it client-side. The Hono middleware rejects any request without the correct header with HTTP 401. `sessionStorage` (not `localStorage`) means the token is cleared when the browser tab is closed.

**Security properties**:
- Token never logged server-side
- HTTPS recommended (operator responsibility, typically handled by home lab reverse proxy like Traefik/Nginx)
- No brute-force protection needed at this scale (home lab, not internet-exposed)

**Alternatives considered**:
- HTTP Basic Auth: Browser-native but poor UX (browser dialogs), no way to "log out".
- Cookie-based session: Requires CSRF protection, session storage — unnecessary complexity.

---

## Decision 8: Container Provisioning Pattern

**Decision**: Follows earlybird-runner's pattern exactly, adapted for programmatic launch via dockerode

**Key invariants** (from earlybird-runner analysis):
1. Registration token written to a temp file (`/tmp/running-man-token-{poolId}-{slot}`), bind-mounted read-only into the container at `/run/secrets/github_runner_token`
2. `RUNNER_SLOT` env var set explicitly (replaces compose container-number label detection)
3. `RUNNER_URL` = pool's `runner_url` (full GitHub URL)
4. `RUNNER_WORKDIR` = pool's `runner_workdir` — path on the **target Docker host** (not running-man host)
5. `/var/run/docker.sock` bind-mounted into each runner (needed for container jobs)
6. Container restart policy: `unless-stopped` — survives host reboots
7. On re-start of a previously registered container, the entrypoint detects `.runner` file and skips re-registration

**Container naming**: `rm-{shortPoolId}-{slot}` where `shortPoolId` = first 8 chars of pool UUID

**Labels applied to each runner container**:
```
running-man.pool_id={poolId}
running-man.slot={slot}
running-man.managed=true
com.docker.compose.container-number={slot}   # for entrypoint compat
```

**Discovery**: `docker.listContainers({ all: true, filters: { label: ['running-man.managed=true'] } })` finds all managed runners across all pools.

---

## Decision 9: Docker Image + Deployment

**Decision**: Multi-stage Dockerfile; `linux/amd64` + `linux/arm64` via Docker Buildx; published to GHCR as `ghcr.io/{owner}/running-man:{version}`

**Build stages**:
1. `FROM oven/bun:1-alpine AS frontend-builder` — `bun install && bun run build` in `frontend/`
2. `FROM oven/bun:1-alpine AS backend-builder` — `bun install --production` in root
3. `FROM oven/bun:1-alpine` — copy `frontend/dist/`, production `node_modules/`, `src/`; set `HEALTHCHECK`; `CMD ["bun", "run", "src/server.ts"]`

**compose.yaml** (production):
```yaml
services:
  running-man:
    image: ghcr.io/{owner}/running-man:latest
    ports: ["3000:3000"]
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - running-man-data:/app/data
    environment:
      GITHUB_TOKEN: ${GITHUB_TOKEN}
      AUTH_SECRET: ${AUTH_SECRET}
      DATA_DIR: /app/data
    restart: unless-stopped
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://localhost:3000/health"]
      interval: 30s
      timeout: 5s
      retries: 3

volumes:
  running-man-data:
```

**Alternatives considered**:
- `node:20-alpine` base: Larger image; Bun's alpine image is ~90MB vs Node's ~130MB.
- Distroless: Bun doesn't have official distroless; alpine is the minimal supported base.
