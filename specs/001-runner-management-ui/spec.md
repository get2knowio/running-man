# Feature Specification: GitHub Actions Runner Management Web App

**Feature Branch**: `001-runner-management-ui`

**Created**: 2026-08-09

**Status**: Draft

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Define and Launch a Runner Pool (Priority: P1)

A home lab operator wants to stand up self-hosted GitHub Actions runners for their organization without manually running shell scripts or editing compose files. They open the running-man web UI, provide a GitHub target (org or repo URL), choose how many runners they want, set labels and optional runner group, and click provision. The system obtains a registration token from GitHub, starts the runner containers, and shows each runner come online.

**Why this priority**: This is the core value of the product — without provisioning, nothing else matters.

**Independent Test**: Can be fully tested by creating one pool targeting a real or mock GitHub org/repo and watching containers start and register. Delivers a working pool of self-hosted runners with no manual shell work.

**Acceptance Scenarios**:

1. **Given** no pools exist, **When** the user fills in the pool creation form and clicks "Launch", **Then** the system mints a GitHub runner registration token, starts the requested number of containers, and each runner appears as "online" in GitHub within 60 seconds.
2. **Given** a pool is being created targeting a GitHub org, **When** the user submits the form, **Then** the runners are registered at the org level and can be used by any repo in that org.
3. **Given** a pool is being created targeting a specific repo, **When** the user submits the form, **Then** the runners are registered only for that repository.
4. **Given** a pool creation is submitted with invalid GitHub credentials or an inaccessible target, **When** token minting fails, **Then** the UI shows a clear error and no containers are started.

---

### User Story 2 - Monitor Runner Status (Priority: P1)

An operator wants to see at a glance which runners are healthy, which are busy executing jobs, and which have gone offline — across all their pools from a single dashboard.

**Why this priority**: Operational visibility is required before any other management action (scale, drain, deprovision) makes sense.

**Independent Test**: Can be tested independently by starting containers and observing the dashboard update to reflect runner status without any provisioning interaction.

**Acceptance Scenarios**:

1. **Given** one or more pools are running, **When** the operator opens the dashboard, **Then** each pool shows a summary (e.g., "3/3 online, 1 busy") and each individual runner shows its name, online/offline status, and idle/busy state.
2. **Given** a runner is executing a GitHub Actions job, **When** the dashboard refreshes, **Then** that runner is marked as "busy" and the operator cannot accidentally drain it.
3. **Given** a runner container crashes or stops unexpectedly, **When** the dashboard next refreshes, **Then** that runner is shown as "offline" and visually distinguished from healthy runners.
4. **Given** the dashboard is open, **When** runner state changes, **Then** the display updates automatically without requiring a manual page refresh.

---

### User Story 3 - Scale a Pool Up or Down (Priority: P2)

An operator has a pool of 2 runners but a burst of CI jobs is queued. They want to temporarily add more runners, then scale back down when the burst is over.

**Why this priority**: Scaling is a key operational need but requires provisioning (P1) to already work.

**Independent Test**: Can be tested by starting a pool at count 2, scaling to 4, verifying new runners come online, then scaling back to 2 and verifying containers stop without disrupting running jobs.

**Acceptance Scenarios**:

1. **Given** an existing pool of N runners, **When** the operator increases desired count to M (M > N), **Then** M − N new containers are started and registered without disrupting the existing N runners.
2. **Given** an existing pool of N runners with none busy, **When** the operator decreases desired count to M (M < N), **Then** N − M containers are stopped gracefully and their GitHub registrations go offline.
3. **Given** an existing pool where some runners are busy, **When** the operator scales down, **Then** busy runners are not stopped; only idle runners are stopped to satisfy the new count.

---

### User Story 4 - Drain and Deprovision a Pool (Priority: P2)

An operator wants to permanently remove a pool of runners — stopping all containers and cleaning up their GitHub registrations — without leaving stale entries in GitHub.

**Why this priority**: Clean teardown is essential for operational hygiene but is less urgent than getting runners running.

**Independent Test**: Can be tested by provisioning a pool, then running deprovision and verifying no containers remain and no runner entries remain in GitHub.

**Acceptance Scenarios**:

1. **Given** a pool with all idle runners, **When** the operator clicks "Deprovision" and confirms, **Then** each runner's GitHub registration is deleted via the GitHub API and each container is stopped and removed.
2. **Given** a pool where some runners are busy, **When** the operator initiates deprovision, **Then** the system waits for busy runners to finish their current job before removing them (with a configurable timeout).
3. **Given** a pool is drained (containers stopped, registrations offline but not deleted), **When** the operator restarts the pool, **Then** the same registrations are reused and runners come back online without re-registering.

---

### User Story 5 - Manage Runners Across Multiple Docker Hosts (Priority: P2)

An operator runs Docker on multiple machines in their home lab — for example, a local OrbStack Mac and a remote Linux server. They want to manage runner pools on both hosts from a single running-man instance.

**Why this priority**: Multi-host is a key differentiator but pools on a single host are independently useful.

**Independent Test**: Can be tested by configuring two pools — one targeting the local Docker socket and one targeting a remote Docker host — and verifying both are managed from the same UI.

**Acceptance Scenarios**:

1. **Given** the operator is creating a pool, **When** they select "Remote Docker host" and provide a `tcp://host:port` address, **Then** the system connects to that host and launches containers there.
2. **Given** a remote pool with TLS credentials configured, **When** containers are provisioned, **Then** all Docker API communication uses mutual TLS.
3. **Given** a remote Docker host that is unreachable, **When** the operator tries to provision or view status, **Then** the UI shows a connectivity error specific to that pool rather than crashing the whole dashboard.
4. **Given** the operator clicks "Test Connection" during pool creation, **When** the host is reachable, **Then** the UI confirms connectivity and displays the Docker version on the remote host.

---

### User Story 6 - Install running-man in a Home Lab (Priority: P1)

A home lab operator wants to run running-man itself as a Docker container on their server with minimal setup — ideally a single `docker compose up -d` from a cloned repo or downloaded compose file.

**Why this priority**: If the app cannot be easily self-hosted, none of the other features are accessible.

**Independent Test**: Can be tested on a clean Linux VM with only Docker installed:
clone repo, copy `.env.example` to `.env`, set `APP_URL`, `APP_SECRET`, and forward
auth, run `docker compose up -d`, then create and install the GitHub App from Settings.

**Acceptance Scenarios**:

1. **Given** a machine with Docker and Docker Compose installed, **When** the operator runs `docker compose up -d` after setting the required env vars, **Then** the running-man UI is accessible on the configured port within 30 seconds.
2. **Given** running-man is running and the operator pulls a new image version, **When** they run `docker compose pull && docker compose up -d`, **Then** the app upgrades with all pool definitions preserved.
3. **Given** running-man is running on an `arm64` machine (e.g., Raspberry Pi 5, Apple Silicon), **When** the operator starts the container, **Then** the correct architecture image is used automatically.
4. **Given** running-man has been running with defined pools, **When** the container is restarted or recreated, **Then** all pool definitions are still present (persisted in a Docker volume).

---

### Edge Cases

- What happens when a GitHub registration token expires (1-hour window) before all containers have started?
- How does the system handle a Docker host that becomes unreachable mid-provisioning?
- What if a runner container exits immediately after starting (bad image, missing config)?
- What if the GitHub API rate limit is hit while polling runner status across many pools?
- How does the system handle a scale-down where all runners happen to be busy?
- What if the `runner_workdir` path does not exist on a remote Docker host?
- What happens if the running-man container itself is restarted while runners are mid-job?

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST allow operators to define runner pools specifying: GitHub target (org or repo URL), desired runner count (maximum 20 per pool), custom labels, optional runner group, Docker image (default: `ghcr.io/actions/actions-runner:latest`), and work directory path.
- **FR-002**: The system MUST support targeting either a GitHub organization or a specific repository per pool.
- **FR-003**: The system MUST automatically obtain a GitHub runner registration token when provisioning a new pool or expanding an existing one.
- **FR-004**: The system MUST launch runner containers on the configured Docker host (local socket or remote TCP) with the correct environment, bind mounts, and Docker socket access.
- **FR-005**: The system MUST assign each runner a stable, slot-based name (e.g., `prefix-1`, `prefix-2`) that persists across stop/start cycles to avoid stale GitHub registrations.
- **FR-006**: The system MUST display real-time status for each runner: container state (running/stopped/exited) combined with GitHub API status (online/offline/busy).
- **FR-007**: The system MUST automatically push runner status updates to the UI via Server-Sent Events (SSE) without requiring a manual page reload, satisfying the 15-second freshness target in SC-002.
- **FR-008**: The system MUST allow operators to scale a pool's desired count up or down without interrupting runners that are currently executing jobs.
- **FR-009**: The system MUST support graceful drain: stopping containers while skipping runners that are busy, with a default timeout of 30 minutes before forcing a stop. The timeout must be configurable per drain operation in the UI.
- **FR-010**: The system MUST support full deprovision: deleting GitHub runner registrations via the API and removing containers.
- **FR-011**: The system MUST support multiple pools simultaneously, each independently targeting different orgs, repos, or Docker hosts.
- **FR-012**: The system MUST support connecting to remote Docker hosts via TCP, with optional mutual TLS authentication.
- **FR-013**: The system MUST provide a connection test that verifies Docker host reachability before a pool is saved.
- **FR-014**: The system MUST persist all pool definitions in durable storage that survives container restarts and upgrades.
- **FR-015**: The system MUST be deployable as a Docker container via a single `docker compose up -d` command with no external service dependencies.
- **FR-016**: The system MUST provide a multi-architecture container image supporting at minimum `linux/amd64` and `linux/arm64`.
- **FR-017**: The system MUST stream runner container logs to the UI on demand.
- **FR-018**: The system MUST surface a clear, pool-scoped error when a remote Docker host is unreachable rather than degrading the entire dashboard.
- **FR-019**: The system MUST protect all UI routes and API endpoints with trusted
  forward authentication; direct requests without the proxy-injected identity
  header MUST be rejected.
- **FR-020**: The system MUST create and install a GitHub App through GitHub's
  manifest flow without requiring a pre-created OAuth App or GitHub PAT.
- **FR-021**: The system MUST persist the GitHub App private key encrypted at
  rest and use short-lived installation tokens for all GitHub runner operations.

### Key Entities

- **Runner Pool**: A named configuration that describes a set of GitHub Actions runners — their target (org/repo), count, labels, Docker host, and runner image. Persisted; the unit of management.
- **Runner Instance**: A live runner — one container plus its corresponding GitHub runner registration. Derived from Docker + GitHub API at runtime; not persisted.
- **Docker Host**: The Docker engine a pool's containers run on. Either the local Unix socket (default) or a remote TCP endpoint with optional TLS.
- **GitHub Target**: The org or repo a pool's runners are registered to. Determines the API path used for token minting and status queries.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: An operator with no prior knowledge of the tool can define a pool and have runners online in GitHub within 5 minutes of opening the UI for the first time.
- **SC-002**: The dashboard reflects accurate runner status (online/offline/busy) within 15 seconds of any state change.
- **SC-003**: A scale-up operation completes (new runners appear online in GitHub) within 90 seconds of the operator submitting the change.
- **SC-004**: Deprovisioning a pool leaves zero stale runner entries in GitHub and zero orphaned containers on the Docker host.
- **SC-005**: A fresh installation on a machine with Docker takes under 5 minutes from `git clone` (or compose file download) to the UI being accessible in a browser.
- **SC-006**: Pool definitions survive a running-man container restart with 100% fidelity — no manual re-entry required.
- **SC-007**: The dashboard remains fully functional for all pools on reachable hosts when one configured remote Docker host becomes unavailable.
- **SC-008**: The container image runs without modification on both `amd64` and `arm64` hosts.

## Assumptions

- The operator can create and install a GitHub App on each target account or
  organization.
- The Docker socket (local or remote) is accessible to running-man; for remote hosts, the operator is responsible for network reachability and TLS certificate provisioning.
- For remote Docker host pools, the `runner_workdir` path must already exist on the remote machine before provisioning; running-man will not create it remotely.
- Runner containers use an image compatible with `ghcr.io/actions/actions-runner` and the earlybird-runner entrypoint pattern (environment variables for config, registration token via file mount). The default image is `ghcr.io/actions/actions-runner:latest`; operators may pin a specific version per pool.
- One GitHub App installation authorizes the pools it manages; PATs and OAuth App
  credentials are not used.
- The initial target environment is a home lab or small team — multi-user access control and audit logging are out of scope for v1.
- Mobile browser support is not required; the UI targets desktop browsers.
- Running-man does not build runner images — it pulls pre-built images from a registry.

## Clarifications

### Session 2026-08-09

- Q: How is the running-man web UI protected from unauthorized access? → A:
  trusted forward auth injects the operator identity; direct UI and API requests
  without that identity are rejected.
- Q: What is the maximum number of runners per pool? → A: Hard limit of 20 runners per pool, enforced by both UI and API.
- Q: What is the default drain timeout before a forced stop? → A: 30 minutes (matching GitHub's default job timeout), configurable per drain operation in the UI.
- Q: Should runner status refresh use server-sent events or polling? → A: Server-Sent Events (SSE) for low-overhead, proxy-friendly real-time push from server to browser.
- Q: What is the default runner image when creating a new pool? → A: `ghcr.io/actions/actions-runner:latest`; operators may override per pool.
