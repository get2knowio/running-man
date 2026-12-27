# Research: A Pool of Runner Hosts, and the Dashboard's Own Host as One of Them

**Date**: 2026-12-26 · **Spec**: [spec.md](./spec.md)

This research was done **before** the design was fixed; the decisions in [plan.md](./plan.md), [data-model.md](./data-model.md) and [contracts/](./contracts/) follow from it.

## Sources and how far each can be trusted

| Tag | Source | How it was read |
| --- | --- | --- |
| **[code]** | This repository at `96e1523` (`main`, release 0.5.0, migration 6). Anchors are `file:line` at that commit. | Read directly. |
| **[spec]** | `specs/002-*` to `specs/006-*` in this repository. | Read directly. |
| **[rust]** | Branch `claude/worker-app-rust` at `0c1b66c` (feature 007, draft PR #43): `specs/007-worker-menu-bar-app/` and `app/`. | Read directly, read-only. |
| **[hola]** | `try-hola/hola`, branch `main` at `28cc9c6` (2026-12-26): `docs/ARCHITECTURE.md`, `docs/extending.md`, `docs/security/threat-model.md`, `docs/host-support.md`, `packages/shared/src/compose-validate.ts`, `packages/server/src/services/core/elevated-grants.ts`. | Fetched from `raw.githubusercontent.com`. |
| **[apps]** | `try-hola/apps`, branch `main` at `394ff8f` (2026-12-26): `README.md`, `docs/contributing/manifest-reference.md`, `docs/contributing/review-checklist.md`, `docs/qualification.md`, `schemas/manifest.schema.json`, `src/running-man/`, `src/gitea/`, `src/dozzle/`, `qualification/running-man.json`, `qualification/gitea.json`. | Fetched from `raw.githubusercontent.com`. |
| **[docs]** | `github/docs`, branch `main` at `4810584`: files under `content/actions/`. | Fetched from `raw.githubusercontent.com` (`docs.github.com` is blocked). |
| **[reg]** | The container registry's own answer for `ghcr.io/actions/actions-runner:latest`. | Anonymous manifest request, 2026-12-26. |
| **[know]** | Documentation knowledge about Docker, Docker-in-Docker, Sysbox, Podman and Linux control groups that could **not** be re-read from a source on the date. | Recalled, not read. Always marked secondary or unverified. |

`try-hola.com` and `www.try-hola.com` could **not** be reached from the planning environment (name resolution refused by the session's network policy), although the task expected them to be. Everything about Hola below therefore comes from its two public repositories — which include the validator's source code and the catalog's own Running Man bundle, stronger evidence than a documentation site — and not from the site.

Every fact carries one of three marks:

- **primary** — stated by the platform's or vendor's own repository or registry, or read in this repository's code.
- **secondary** — stated by a third party, recalled documentation knowledge, or inferred from primary statements without being stated.
- **unverified** — could not be confirmed from any source that could be read. Never relied on without a fallback or a measurement, and always has a row in an acceptance report.

Nothing here was **tried**. The planning environment had no container engine, no Hola host, no GitHub App and no second machine. Every behaviour the design depends on carries **LIVE VALIDATION PENDING** until an acceptance run says otherwise.

## R0 — What this feature stands on

- **[code] primary** — Release 0.5.0, migrations 1–6 (`src/db/schema.ts:20-357`). Exactly one un-revoked host is enforced by a unique index (`hosts_one_active`, `src/db/schema.ts:72`) and assumed by `getPairedHost` (`src/db/hosts.ts:125`). The worker interface is already scoped to a host by its credential (`findHostByToken`, `src/db/hosts.ts:156`), and capacity, holds, back-off, reconciliation and events are already keyed by `host_id` (`src/db/schema.ts:147-171`, `:196-232`). The single-host assumption lives mostly in *finding* the host, not in the rules.
- **[spec] primary** — 002 FR-033 already records, for each runner, "as separate facts: host identity, runner operating system, runner architecture, and execution method … so the same host can later offer a different OS or execution method" (`specs/002-first-arm64-job/spec.md:197`), and names the entity **Runner Offering** — "what a Host can provide, described by three independent facts" (`:214`). The columns exist: `runners.runner_os`, `runner_arch`, `execution_method` (`src/db/schema.ts:89-91`). This feature builds the host side of that.
- **[spec] primary** — 005 (paper only) planned "an offering is data", re-keying `capacity` by offering, `hosts.macos_max`, and `settings.macos_deployment_label` (`specs/005-macos-jobs/data-model.md:5-15`, `:41-44`, `:75`, `:86`; `plan.md:150-159`). It was written for one host.
- **[code] primary** — The patterns reused: ports with fakes (`GitHubPort`, `src/github/fake.ts`); the worker's fixed list of engine commands (`worker/docker.ts`); the host credential stored only as a hash (`src/db/hosts.ts:131-154`); append-only events through a redaction guard; evidence from an explicit field list (`src/core/evidence.ts`); the 5-second control tick (`src/core/reconciler.ts:35`); the credential scan (`scripts/scan-evidence.ts`).

## R1 — How the built-in worker reaches a container engine (research item 1)

### The options, with their security properties

| | Form | What it needs | What a compromise yields | Judgement |
| --- | --- | --- | --- | --- |
| a | **A worker container given the host's engine socket** | A bind mount of `/var/run/docker.sock` | The engine API is control of the host: create a container that mounts `/`, and you are root there. The worker — and anything that reaches the worker's socket — owns every container on the machine, **including the server and its data volume**. Job containers become siblings of the server on the host's engine and its networks. **[hola] primary**: "Control of the Docker engine is effectively root on the host" (`docs/security/threat-model.md:26`, `:59`). | **Rejected.** |
| a′ | The same behind a socket proxy with an allow-list | A proxy container holding the socket | A proxy can allow or refuse *endpoints*. The worker needs `containers/create` and `containers/start`; whoever may create a container may ask for a bind mount or `--privileged` in the request body, which endpoint allow-lists do not inspect **[know] secondary**. It narrows read access; it does not make create safe. Hola itself uses such a proxy only for a GET-only, redacted slice (**[apps] primary**, `src/dozzle/src/compose.yaml:5-24`). | Not sufficient on its own. |
| b | **A nested engine** (Docker-in-Docker) as a separate privileged service | `privileged: true` on the engine service | Job containers, images and networks live in an engine that holds nothing else; the worker's engine API cannot see or touch the server or other applications. But the engine container is privileged: root inside it can take the host **[know] secondary**. So the boundary between a job and the machine is *one* container wall (the job's, unprivileged, no mounts) plus whatever the kernel holds — an escape from a job container lands in a privileged container, from which the host is one step. | **Chosen** — the only form the Hola rules permit, and the same shape for Compose. |
| b′ | Rootless nested engine (`dind-rootless`) | Still `--privileged`, or loosened seccomp/AppArmor **[know] secondary**; the daemon runs as an unprivileged user in a user namespace | Stronger than (b) against a daemon compromise. **[apps] primary**: the Gitea bundle chose the root variant deliberately because the rootless image runs as UID 1000 and cannot write its bind-mounted state (`src/gitea/src/compose.yaml:67-70`). Loosened `security_opt` is refused on Hola (R1 below), so it would still be `privileged` there. | Documented as a hardening variant for Compose; not the tested form. **unverified**. |
| b″ | Sysbox runtime | The Sysbox runtime installed on the host and `runtime: sysbox-runc` | A nested engine without `privileged`, by user-namespace isolation **[know] secondary**. Needs a program installed on the host by hand; `runtime` is refused on Hola (**[hola] primary**, `compose-validate.ts`, "selects a non-default OCI runtime"). | Documented as an option for Compose; out of scope to support. |
| c | A remote engine over TLS or SSH | Another machine or VM with an engine, and a client credential | The boundary is that machine. This is what "pair a worker on another machine" already gives, with a narrower interface (the worker protocol instead of the whole engine API). | Not the built-in host; it is a paired host (increment A). |
| d | Rootless Podman in the worker container | User namespaces, `/dev/fuse` or similar; typically added devices or capabilities **[know] secondary** | Comparable to (b′). The worker's command list is `docker`; Podman's compatible CLI was never exercised. Added devices and capabilities are refused on Hola. | Not chosen. **unverified**. |
| e | **No engine in the application at all** — the worker installed on the machine (or in a VM on it) beside the application, and paired | A hand-installed program and a copied pairing command | The same as any paired host. The strongest option that still uses the server machine, especially in a VM. | This is increment A, and the fallback if the owner declines increment B (open decision 1, alternative A). |

### Hola: the platform's actual contract — **confirmed from primary sources, not exercised**

What a package may declare (all **primary** unless marked):

- **A package is a Compose file plus a manifest**, and may have several services. **[apps]** `README.md` "Layout"; the Gitea and Running Man bundles each ship a second service.
- **The host's engine socket is refused.** **[hola]** `docs/ARCHITECTURE.md:167-185`: bind sources must be literal paths under `${HOLA_APP_DATA}`; `use_api_socket` is refused; the deploy step re-checks the resolved mounts. **[apps]** `src/running-man/src/compose.yaml`: "Hola forbids any bind mount outside ${HOLA_APP_DATA} (the compose validator rejects a host socket mount)". **[apps]** review checklist: "No host ports, no host paths outside `${HOLA_APP_DATA}`, no Docker socket".
- **`privileged` is allowed only as a declared, consented grant.** **[apps]** `schemas/manifest.schema.json` `security.elevated[]`: type `privileged` "run the named `services` with `privileged: true` (e.g. a Docker-in-Docker sidecar). Hola (spec 012) refuses to start any privileged service that is not declared here AND consented to by an administrator, per service." **[hola]** `compose-validate.ts` `PRIVILEGED_UNDECLARED` (error) and `PRIVILEGED_SERVICE` (warning). **[hola]** `threat-model.md:63`: "Consented privilege is real privilege. A `privileged` app … can take over the host once you consent."
- **Everything else that widens a container is refused**: host and foreign namespaces (`pid`, `ipc`, `uts`, `cgroup`, `network_mode: host` or `container:`), `devices`, `device_cgroup_rules`, `cap_add`, `group_add`, any `security_opt` other than `no-new-privileges:true`, `userns_mode`, `sysctls`, `cgroup_parent`, `runtime`, `env_file`, `extends`, `volumes_from`, top-level `include`, named volumes, external networks, host ports. **[hola]** `docs/ARCHITECTURE.md:167-176`, `docs/extending.md:24-30`, `compose-validate.ts` (`NAMED_VOLUME_NOT_ALLOWED`, `NETWORK_EXTERNAL_NOT_ALLOWED`, `HOST_PORT_NOT_ALLOWED`, `SECURITY_OPT_NOT_ALLOWED`, `PRIVILEGED_KEY_NOT_ALLOWED`). So options a, a′, b″ and d are not available on Hola, and b′ gains nothing there.
- **A nested engine as a sidecar is an established pattern on Hola.** **[hola]** `docs/ARCHITECTURE.md:175-177`: "`privileged` is reported as a warning rather than refused: two shipped catalog apps run Docker-in-Docker sidecars precisely because the host socket is forbidden them." Those two are Gitea's runner and **Running Man's own catalog entry**, version 0.1.6 — the pool-based release from before 002 — which runs `docker:…-dind` privileged, shares its socket through a directory under `${HOLA_APP_DATA}` and declares `security.elevated: [{type: "privileged", services: ["running-man-dind"]}]` (**[apps]** `src/running-man/src/compose.yaml`, `manifest.json`). In that old entry the *server* holds the socket; this design gives it to a separate worker instead.
- **Optional services are Compose profiles the operator ticks at install**, and on newer Hola releases can change afterwards. **[apps]** `README.md` "Compose profiles (`profiles`)". The ingress service may not be profiled; nothing always-on may depend on a profiled service.
- **Networks.** Each application gets its own network; one service is the ingress service; the reverse proxy is attached to the application's default network; sibling services reach each other by service name (**[hola]** `docs/ARCHITECTURE.md:44-66`; **[apps]** `src/gitea/src/compose.yaml:75` "Internal service URL (no ingress for the runner; Traefik never sees it)"). **[hola]** `threat-model.md:69`: "Network isolation has not been validated on a real host."
- **Sign-in.** `auth.mode: "forward-auth"` with `identitySecretEnv` and `bypassPaths` — as `docs/deploy/hola.md` already records (**[code]**). Traffic between services inside the application does not pass the reverse proxy.
- **Architecture.** Hola hosts are x86-64 in every recorded run; "arm64: images are published … but no arm64 host has been run" (**[hola]** `docs/host-support.md:26`). Every image must publish `linux/amd64` (**[apps]** review checklist). So on Hola the local host will very probably measure x64 — the design measures and does not assume.
- **Resource limits.** Nothing in the validator's list of refused keys names `deploy.resources`, `mem_limit`, `cpus` or `pids_limit` — **secondary** (absence from a list); whether they are honoured is **unverified**.
- **Not exercised by anyone, including Hola.** Running Man's and Gitea's qualification records are "Community … Manifest and registry checks only. No qualification run on a disposable host has been recorded" with `install`, `privileges` and `resources` all `not-run` (**[apps]** `qualification/running-man.json`, `qualification/gitea.json`). So "a privileged nested engine starts and runs containers on a real Hola host" is **read, not observed**.

**Conclusion for Hola**: the contract is **confirmed** as to what a package may declare — nested engine via a declared privileged service is the only way, and the choice between "a nested engine and anything else" is made by the platform. What remains is a **gate on a real host** before the Hola recipe is called confirmed, with exactly these questions (acceptance checks H-01 to H-08):

1. Does a declared, consented privileged engine service start under Hola's default hardening, and can it run a container?
2. Can a second, unprivileged service reach that engine through a socket in a directory under `${HOLA_APP_DATA}` shared by the two services?
3. Can the worker service reach the ingress service by its service name on the application's network, without passing the reverse proxy?
4. Are the engine service's packet-filter rules (R5) accepted and effective inside its own network namespace there?
5. Are `cpus`, `mem_limit` and `pids_limit` on a service accepted and enforced?
6. Is a Compose profile that carries a privileged service consented to at install, and what does changing the profile afterwards do to consent?
7. Which actions restart the whole application (upgrade, restart, rollback, restore), taking the nested engine and its jobs down?
8. Is the application's data directory backed up while the engine's image store sits under it, and can the engine's store be excluded (`backupExclude`)?

### Standalone Compose

`compose.yaml` and `deploy/compose.yaml` today define the server (and the proxy) and nothing else; the server "has no access to any container engine" (**[code]** `deploy/compose.yaml:1-3`). **Decision**: the same shape as on Hola — a Compose **profile**, off by default, that adds two services: the built-in worker (the same image as the server with a different command, unprivileged, no data volume, no application secret) and its engine (privileged nested engine with its own storage). One form means one set of measurements and one acceptance run. Variants b′ and b″ are documented as options an operator may substitute for the engine service; the worker is told only where its engine's socket is and cannot tell the difference except by measurement — which it reports (FR-054).

### Decision and honest risk statement

- **Decision**: form (b) for both deployment forms: a **nested engine of its own**, reached by the built-in worker through a socket file in a directory shared by those two services only; the engine listens on no network address.
- **The server process stays away from every engine**: its container has no socket, no engine address and no privilege, and is not on the socket directory.
- **Risk, stated plainly**: the nested engine's container is privileged. A job that escapes its own container — by a flaw in the kernel or the container runtime — is root in a privileged container and can take the machine, including the server's data and the GitHub App's key. What this design adds on top of "hope there is no escape" is: no mount, no privilege and no socket in any job container; no route from a job to the engine, the server or private addresses, **measured**; an engine that holds nothing but jobs; trusted workflows of a private repository only. It does not add a second wall. An operator who needs one should pair a worker in a virtual machine instead (option e).

## R2 — Which worker runs on Linux (research item 2)

- **[code] primary** — Today's worker is built only for `bun-darwin-arm64` (`package.json:15`). Its macOS-specific parts are: host facts from `sysctl`, `ioreg`, `sw_vers` (`worker/facts.ts:43-76`); the credential in the login Keychain through `security` (`worker/keychain.ts`), with a private-file store already present as the other choice (`worker/credential.ts`, `worker/main.ts:126`, `:364`); `launchd` (`worker/service.ts:118-179`); wake detection by comparing clocks (`worker/wake.ts`, nothing macOS-specific in it). The loop, the client, the journal, the limits file, the engine command list, the isolation probe and the run lock (`worker/state.ts:56-67`, a SQLite exclusive lock) are not macOS-specific.
- **[code] primary** — The only platform ever named to the engine is the constant `PLATFORM = "linux/arm64"` (`worker/docker.ts:9`), and the native check is written for ARM64 only (`shared/verification.ts:10`, `:174-247`).
- **[rust] primary** — Feature 007 rewrites the engine in Rust behind five platform interfaces; its plan says: "Target Platform: … macOS on Apple Silicon, the only supported target … The engine and the test kit also build on Linux, for CI and the end-to-end suite only." 44 of 137 tasks are checked; it begins with a gate on a real Mac that has not been run; no Linux credential store or service manager is chosen; it is a draft (PR #43).
- **Decision**: **build today's TypeScript worker for Linux** (`bun-linux-x64`, `bun-linux-arm64`) with a Linux platform layer: host facts from `/proc`, `uname` and `/etc/os-release`; machine identity from `/etc/machine-id` (or, in the built-in worker, an identity generated once in its private storage); the credential in the existing private-file store; a documented `systemd` unit (the `service` command says where that is on Linux rather than managing it); the same clock comparison. The built-in worker is the same program run inside the server's image with a different command — it needs no second image and no compiled binary, because the image already carries the runtime.
- **Why not the Rust engine now**: it would put a draft with an unrun macOS gate and 93 open tasks on the critical path of both increments, and it still lacks exactly the Linux pieces this needs.
- **What choosing Rust first would cost**: waiting for 007's gate on a real Mac and its remaining tasks; then adding a Linux credential store and service integration there. **What it would give**: a 3 MB static binary instead of a ~60–100 MB compiled bundle for remote Linux hosts (**[rust] primary** for the 3.1 MB spike; the bundle size is **secondary**), and one implementation instead of two.
- **So the choice does not leak into the server**: everything this feature adds to the worker is expressed in [contracts/worker-api.md](./contracts/worker-api.md) and [contracts/worker-cli.md](./contracts/worker-cli.md), and the Linux layer is split along 007's five interfaces (host facts, credential store, service manager, wake detection, engine commands). When 007 lands, its engine implements the same contract and gains the same additions; the server cannot tell which worker it talks to, except by the version string.
- **The one-worker-per-machine lock is unchanged**: one worker per machine, many machines. "Multiple workers" means several machines each running one.

## R3 — Every place that assumes exactly one host (research item 3)

Inventory at `96e1523`. **52 places.**

**Stored data and its access**

1. `hosts_one_active` — unique index allowing one un-revoked host (`src/db/schema.ts:72`).
2. `settings.deployment_label` — one label for the installation (`src/db/schema.ts:53`; `src/db/settings.ts:5-41`, `:105-118`).
3. `capacity` — one row per host, no offering in the key (`src/db/schema.ts:147-159`).
4. `getPairedHost` — "the one un-revoked host" (`src/db/hosts.ts:125`), 40 call sites.
5. `createHost` — relies on the index to refuse a second host (`src/db/hosts.ts:130-154`).
6. `assertNoRunners`, `assertPoolDrained`, `assertUnpairable` — ask about all hosts at once, and the last gives up registrations of "the" host (`src/db/settings.ts:46-87`).
7. `MAC_LIMIT` — the actor name for a host's own maximum (`src/db/capacity.ts:32`, `:131-136`).
8. `pairing_codes` — carry no name or label for the host to be (`src/db/schema.ts:73-81`; `src/db/pairing.ts:16`).
9. `job_observations.own_runner` — the runner, with no host beside it (`src/db/schema.ts:330`; `src/db/jobs.ts:224-228`).

**Server core**

10. Start-up — `getPairedHost` after `markAllReconcileRequired` (`src/server.ts:36-37`).
11. The control tick — six uses of the one host (`src/core/reconciler.ts:58`, `:109`, `:142`, `:308`, `:317`, `:345`).
12. The capacity step and `setDesired` — act on the paired host (`src/core/capacity.ts:58`, `:205`, `:258`, `:274`).
13. `launchRunner` — labels from the one setting, literals for OS, architecture and method (`src/core/start.ts:19-29`; `src/db/runners.ts` `createRunner`), and `:88`.
14. `claimLaunch` — "unpaired" means "not the one host" (`src/core/claim.ts:114`).
15. `revokeHost(core, operator, …)` — takes no host (`src/core/revoke.ts:16-17`).
16. The snapshot — `hostView`, `capacityView`, `counts`, recovery, `poolFacts`, `buildSnapshot`, `settings.deploymentLabel` (`src/core/snapshot.ts:137`, `:219`, `:371`, `:426`, `:449`, `:456`, `:479`).
17. Evidence — pool and qualification exports for the one host (`src/core/evidence.ts:127`, `:174-176`).
18. Gate sentences — "this Mac" (`src/core/reconcile.ts:48-53`).
19. The early check — "native-ARM64" (`src/core/preflight.ts:1`), and the single definition of native as ARM64 (`shared/verification.ts:10`, `:25-28`, `:91-93`, `:174-247`).
20. Holds and back-off — per host already, but with no offering (`src/core/hold.ts`, `src/core/backoff.ts`).
21. `dispatch.nextCommand(core, pairedHost, …)` — already takes its host; the name and comment assume one (`src/core/dispatch.ts:2`, `:113`).

**Routes**

22. `POST /api/pairing` — refused while a host is paired (`src/routes/api.ts:252-253`).
23. `DELETE /api/host`, `POST /api/host/revoke` — singular (`src/routes/api.ts:265-281`).
24. `PUT /api/capacity`, `POST /api/capacity/retry`, `GET /api/capacity/evidence` — no host named (`src/routes/api.ts:289-323`).
25. `PUT /api/settings` — the deployment label (`src/routes/api.ts:234-240`).
26. `PUT /api/github/repo` — drained means the one host (`src/routes/api.ts:139`, `:208`).
27. `POST /worker/v1/pair` — refused while a host is paired; the label in the answer is the setting (`src/routes/worker.ts:115-128`), and `:220`.

**Shared**

28. `shared/labels.ts` — `FIXED_LABELS` with `ARM64` (`:7`), `buildLabels(deploymentLabel)` (`:23`), the default label `running-man-mac` (`:3`), the runner-name fallback `mac` (`:38`).
29. `shared/snapshot.ts` — one `host`, one `capacity`, one `counts` (`:243-250`), `settings.deploymentLabel` (`:242`).
30. `shared/protocol.ts` — `HostDescription` has no operating system (`:85-93`); `PairResponse.deploymentLabel` (`:104`); `PollRequest.maxRunners` "the Mac owner's" (`:114-128`); the check command is "native-ARM64" (`:205`).
31. `shared/reasons.ts` — fixes worded for a Mac and ARM64 (`:37-44`).
32. `shared/display.ts` — interruption causes worded for a Mac (`:200-208`).
33. `shared/capacity.ts` — the planner takes one host's numbers (`:19`, `:91`); correct per host, but with no offering.

**The 0.5.0 cloud switch, savings and availability**

34. `ownLabelsOf` — one label set (`src/core/cloud-switch.ts:42`; used `:48`, `:56`, `:160`).
35. `shared/cloud.ts` — `deriveState`, `stateOfValue`, `classifyLabels`, `wasRouted` compare by set **equality** with one own set (`:96-160`).
36. Destination validation — "differs from the own-runner labels" (`src/db/cloud.ts:413-447`, `:510`, `:546`; `src/routes/cloud.ts:126`, `:148`).
37. The job observer — classifies by the one set (`src/core/job-observer.ts:51-74`); attributes by runner id, which is already right (`:38`).
38. Availability — `ownAvailability(capacity)` for one capacity (`src/core/cloud-view.ts:84-93`), `PoolFacts` (`:37`), `ownLabels` in the view (`:227-235`; `shared/cloud-view.ts:136`).
39. Savings — own-runner totals with no host (`src/core/spend.ts:189-206`).
40. The architecture confirmation — compares with one measured architecture (`shared/cloud.ts`, `confirmationsFor`).
41. The reference workflows — literal labels (`docs/proof-workflow/running-man-switch.yml`, `running-man-arm64.yml:12`).

**The worker**

42. `PLATFORM = "linux/arm64"` and no resource flags (`worker/docker.ts:9`, `:58-83`).
43. macOS host facts (`worker/facts.ts:43-76`).
44. Keychain (`worker/keychain.ts`, `worker/credential.ts`).
45. `launchd` (`worker/service.ts`).
46. The local maximum, set at a terminal (`worker/limits.ts`).
47. One build target (`package.json:15`).
48. The isolation probe measures runner-to-runner only (`worker/isolation.ts`).

**The dashboard and documents**

49. `HostCard`, `PairDialog`, `CapacityCard`, `RecoveryCard`, `CountsPanel`, `RevokeDialog` — one of each, worded for a Mac (`frontend/src/components/HostCard.tsx:68`, `:108`; `PairDialog.tsx:15`).
50. `Dashboard`, `Login`, `Settings` — "your paired Apple Silicon Mac"; the deployment label and "Added to self-hosted, linux and ARM64" (`frontend/src/pages/Dashboard.tsx:22-24`; `Login.tsx:21`; `Settings.tsx:108-138`).
51. `AvailabilityCard`, `SavingsCard`, `UnservedJobs` — one pool, no hosts.
52. Documents — `docs/operator-guide.md`, `mac-worker.md`, `capacity.md`, `recovery.md`, `cloud-runners.md`, `deploy/*.md`, `README.md`, `SECURITY.md`, and the hard rule in `CLAUDE.md` ("Only the Mac worker runs Docker").

### The biggest changes

1. **Finding the host** — `getPairedHost` disappears; every control step takes a host, and the tick loops over hosts (items 4, 10–17). Mechanical but wide.
2. **Offerings** — a `host_offerings` table reported by the worker, and `capacity` re-keyed by host *and* offering (items 3, 13, 19, 20, 33). This is the model change.
3. **Labels** — from one setting plus literals to "measured offering + host label" (items 2, 13, 28), with **subset** matching replacing equality everywhere jobs are classified (items 34–40).
4. **Native check** — from "ARM64" to "the architecture this host measured" (items 19, 42).
5. **The snapshot and the dashboard** — from one host to a list (items 16, 29, 49–51).

### Migration 7 (append-only) — designed in [data-model.md](./data-model.md)

Drops `hosts_one_active`; adds a name, a label and a kind to `hosts` with unique indexes among hosts not revoked; creates `host_offerings`; rebuilds `capacity` with the offering in its key, copying the existing row as the Linux ARM64 container offering; tags runners, capacity events and job observations with offering and host; carries name and label on `pairing_codes`. Back-fills the one host's label from `settings.deployment_label`, which stays as a column and becomes only the default for a first host. Starts nothing; writes nothing to GitHub. Migration 8 (increment B) adds only what the built-in host needs.

## R4 — Labels and architecture (research item 4)

- **[docs] primary** — "A self-hosted runner automatically receives certain labels … `self-hosted`: Default label applied to self-hosted runners. `linux`, `windows`, or `macOS`: Applied depending on operating system. `x64`, `ARM`, or `ARM64`: Applied depending on hardware architecture." "These labels operate cumulatively, so a self-hosted runner must have all four labels to be eligible to process the job." (`content/actions/how-tos/manage-runners/self-hosted-runners/use-in-a-workflow.md:40-77`).
- **[docs] primary** — "When default labels are assigned using the configuration script, GitHub Actions accepts them as given and does not validate that the runner is actually using that operating system or architecture." (`…/apply-labels.md:136`). So a label proves nothing — which is why Running Man assigns them from measurement and why the hard rule exists.
- **[code] primary** — Running Man creates each runner with a just-in-time configuration and passes the labels itself (`src/core/start.ts:29`); no default is applied by a script. The architecture label is written `ARM64` today (`shared/labels.ts:7`).
- **secondary** — Labels are matched without regard to letter case (GitHub's documentation writes `x64` and `X64` interchangeably; 006 already compares case-insensitively). The x64 label is written `X64` here, as the runner program prints it. → live check A-07.
- **unverified** — In what order GitHub offers a job to several idle runners that all qualify. The design promises nothing about it. → A-08 records what is observed.
- **Decision — labels**: `self-hosted`, `<os>`, `<ARCH>`, `<execution method>`, `<deployment label>`. The method label (`docker-container`) is new in this release; because a job needs only a *subset*, adding it breaks no existing workflow. How a workflow targets:
  - one host: `runs-on: [self-hosted, <its deployment label>]`;
  - a kind, anywhere: `runs-on: [self-hosted, linux, ARM64]` or `[self-hosted, linux, X64]` (later `[self-hosted, macOS, ARM64]`);
  - any Linux runner of the operator's: `runs-on: [self-hosted, linux]`.
  `[self-hosted]` alone also matches self-hosted runners Running Man did not start; the guide says so.
- **Consequence for the 0.5.0 cloud switch** (**[code] primary**, items 34–40): the switch has one variable and each workflow has *its own* fallback (`fromJSON(vars.X || '[…]')`), so "own runners" was never one list in GitHub — only in Running Man's classification. Switching back still deletes the variable; each workflow's fallback then names whichever host or kind that workflow wants. What changes is Running Man's reading: a job "asks for own runners" when some own label set **contains** its labels; a variable holding such labels reads "own runners, set explicitly"; a destination's labels may not be contained in any own set; the architecture warning compares with a *set* of measured architectures.
- **Consequence for savings**: jobs are attributed by runner identity already (**[code]** `src/core/job-observer.ts:38`), so totals stay right; a per-host split needs the host recorded beside the runner. One comparison destination and one rate remain; a rate per architecture is deferred (R12).
- **The runner image** — **[code] primary**: the default is `ghcr.io/actions/actions-runner:latest` (`shared/labels.ts:4`). **[reg] primary**: on 2026-12-26 its index lists `linux/amd64` and `linux/arm64`. So one image setting serves hosts of both architectures; each host pulls and verifies its own platform. A custom image without a build for some host's architecture is refused *on that host* with the existing kind of reason.
- **[code] primary** — The server image is already built for `linux/amd64` and `linux/arm64` (`.github/workflows/publish.yml:92-93`), so the built-in worker exists for both. (The Hola catalog's record still says "amd64 only" — it describes release 0.1.6.)

## R5 — Isolation of job containers on a shared server (research item 5)

**What a job container on the local host must not reach, how it is prevented, how it is measured**

| Must not reach | Prevented by | Measured by (a container started the way a runner is) | A finding of "reached" |
| --- | --- | --- | --- |
| The engine's control interface | The engine listens on a socket file only, in a directory mounted into the worker and the engine and nowhere else; runner containers get no mount (fixed command list) | (1) the probe container's mounts, as the engine reports them, are empty and no socket exists at the usual paths inside it; (2) connecting from it to the engine's addresses on the usual engine ports gets no answer | holds the host |
| The server's data, the application secret, the GitHub App key | They exist only in the server's container; the worker's container has neither the data volume nor the secret; runner containers get no mount and one environment value | (1) the worker inspects itself: none of the server's secret variables in its environment, the server's data path not mounted; (2) the probe container's environment and mounts as the engine reports them | the host cannot be enabled / holds |
| The server's internal address | Packet-filter rules in the engine's own network namespace that drop traffic *forwarded from runner networks* to private and link-local ranges | connecting from the probe container to the address and port the worker itself uses for the server (which the worker demonstrably reaches — the control) | holds the host |
| Other applications and the machine's private networks | The same rules: `10/8`, `172.16/12`, `192.168/16`, `100.64/10`, `169.254/16`, and the IPv6 unique-local and link-local ranges | connecting from the probe container to the engine container's own gateway and addresses | holds the host |
| Cloud metadata addresses | The same rules (`169.254.169.254`, `fd00:ec2::254`) | connecting to them; "no answer" cannot tell "blocked" from "absent" and is reported as *not reached* | holds the host |
| Other runners | One network per runner, as today (`worker/docker.ts:34`) | the existing probe (`worker/isolation.ts`) | **warning only**, as on the Mac |
| The public internet | — (must stay reachable) | resolving and connecting to GitHub from the probe container | reported; a failure is an ordinary launch failure |

- **[code] primary** — The existing probe judges "an answer of any kind shows that the peer was reached" (`worker/docker.ts:22-23`): a refused connection counts as reached, only silence counts as not reached. The new probes reuse that judgement, which is why dropping (not rejecting) is the rule.
- **[know] secondary / unverified** — That rules placed in the `DOCKER-USER` chain of the nested engine's namespace before the daemon starts are kept by the daemon and apply to traffic forwarded from every bridge network it creates. This is the mechanism; it is **not** relied on: the probes measure the *result*, and a wrong assumption shows up as a held host, not as an open door. → live checks B-10 to B-14, H-04.
- **Who installs the rules**: the engine service's own start command (in the Compose file), not the worker and never the server. The worker only measures.
- **Fail closed**: a probe that cannot be completed counts as a hold for the engine, server and private-address findings (spec clarification).
- **When**: at enabling; at every start of the worker or of its engine (the engine's identity is compared); when the runner image changes; at least daily; and on the operator's request.

**Limits on each runner** — **[know] secondary**: `docker run --cpus <n> --memory <bytes> --pids-limit <n>` set a processor quota, a memory ceiling (the container is killed beyond it) and a process ceiling. They are added to the fixed `run` command for hosts whose launch carries limits (the built-in host always; a paired host never in this feature). Defaults: 2 processors, 4 GiB, 4096 processes; bounds 1–16 processors, 1–64 GiB.

**Measuring what is available** — the worker reports: processors and memory as its engine reports them (`docker info`), and the limit placed on the engine's own container, which the engine's start command writes beside the socket (its control-group ceilings) because a nested engine's `docker info` shows the machine's totals, not the container's ceiling (**[know] secondary**; **unverified** → B-08). Available = the smaller of the two. **Rule**: `maximum × runner processors ≤ processors` and `maximum × runner memory ≤ memory − reserve`, reserve = the larger of 2 GiB and a quarter of memory. Memory free at the moment of measuring is shown as information, not used as a rule (it changes by the second).

**Restarts, related to 004**

- **[spec] primary** — 004 FR-019: a server restart is a loss of contact from the server's side; nothing is launched until the host has reported and been reconciled. FR-014 lists the engine restart among the causes. Interruption causes include `engine_restart` and `worker_restart` (**[code]** `shared/snapshot.ts:49-57`).
- A paired host's worker is another machine: a restart of the server or of the whole deployment leaves its jobs untouched (004 as it is).
- The local host: (i) **only the server's container restarts** — the worker and the engine keep running; the job continues; the host reconciles and the runner is recognised and kept. (ii) **The engine's container restarts** (the whole deployment restarted, an upgrade, a host reboot) — every job container is gone; the worker reports an engine restart; busy runners are marked interrupted with that cause, shown, **not resubmitted**, and their registrations retired. (iii) **Only the worker restarts** — containers keep running in the engine; the worker reconciles as on a Mac. Which platform actions cause (ii) on Hola is **unverified** → H-07; with Compose, `docker compose restart app` is (i) and `down`/`up` is (ii).
- **[code] primary** — On a stop request the worker "removes its runners and reports first" (`worker/service.ts:137`); the Compose file gives the worker service a stop grace period long enough for that, and starts the worker only after its engine is healthy.

## R6 — Pairing the built-in worker without a command (research item 6)

Options considered:

| Option | How | Judgement |
| --- | --- | --- |
| A file handed over through a shared directory | The server writes a pairing code where the worker can read it | The server's container gains a mount shared with the part that has engine access; a secret is written to disk in the clear. Rejected. |
| The server derives it from the application secret | — | The worker would need the application secret. Rejected (FR-055). |
| **An enrolment secret given to both by the deployment** | The worker *offers itself* to the server over the internal network, proving it holds the secret and sending what it measured. The server answers with a host credential once, and only while an operator has enabled the local host and no built-in host exists. | **Chosen.** |

- The secret (`LOCAL_HOST_ENROLL_SECRET`, at least 32 characters, generated by the deployment — Hola's manifest can generate secrets, **[apps] primary** `defaultEnv[].generate`) proves "I am the worker this deployment shipped". It never pairs anything by itself: without the operator's enabling the answer is "offered, not enabled"; with a built-in host present the answer is "already paired".
- The offer doubles as the report the dashboard needs **before** enabling: measured architecture, engine form, processors, memory, the worker's self-inspection (FR-049, FR-053 to FR-055).
- The server compares the secret in constant time, limits failed attempts, and records them as security events. It stores nothing new: the host credential is stored as a hash like any other (`src/db/hosts.ts:131-154`).
- The worker keeps the credential in a private file in its own storage (a directory only its service mounts). The server's data directory is not mounted into the worker; the worker's storage is not mounted into the server.
- The rules about secrets hold: the host credential appears in one response body and one private file; the one-job configuration still travels in one response and one child's environment (`worker/docker.ts:58-83`).
- **Why the forward-auth secret becomes a precondition**: the worker and, if isolation failed, a job would reach the server on its internal address, bypassing the reverse proxy. With `FORWARD_AUTH_SECRET` unset the server trusts the identity header from anyone who reaches it (**[code]** `src/config.ts:68`). So the local host cannot be enabled without it (FR-060).

**Disabling, leaving nothing behind**: the operator's "Disable local host" is the existing revoke path plus a clean-up command the worker acknowledges: withdraw idle runners; end a busy one after a named confirmation (an `operator_stop`); retire every registration (the server, as today); remove every container, network and probe leftover by Running Man's marks, and every image the worker pulled; delete the worker's credential; the server revokes the host. The worker returns to offering itself. What stays, and is said: the records; and, at the level of the deployment, the two services and the engine's empty storage, which only the operator can remove by turning the profile off.

## R7 — Offerings: a host offers a set (owner's second addition)

- **Decision**: a host's offerings are **reported**, never configured. Each is `{os, arch, method}` with the measurements behind it and, optionally, a maximum of its own. Its key is `<os>/<arch>/<method>`, for example `linux/arm64/docker-container`.
- **Known offerings are code, not data** (as 005 planned): for each, the labels, the check that proves it native, how a runner is launched, the launch ticket's lifetime. This release knows `linux/arm64/docker-container` and `linux/x64/docker-container`. A reported offering outside the list is stored and shown, never launched — which is how a future worker that reports macOS meets a server that does not yet know it.
- **Capacity**: desired state per (host, offering); one total maximum per host; an optional maximum per offering. The planner (`shared/capacity.ts`) runs per offering with `min(target, offering maximum, what the host's total leaves)`. With one offering per host — every host in this feature — this is exactly today's arithmetic.
- **Drain and Resume**: per offering in the data; the host's buttons act on all its offerings.
- **Withdrawal**: an offering missing from a report is marked withdrawn; its row and the operator's desired state stay.
- **What 005 then adds** — and nothing else: the known offering `macos/arm64/tart-vm` with its labels (`self-hosted`, `macOS`, `ARM64`, `tart-vm`, the host's label); its native check; its launch; the worker's measurement and report of it with a maximum of 2; its holds. It **drops** from its own design: re-keying `capacity` (done here), `hosts.macos_max` (now the offering's maximum), `settings.macos_deployment_label` (a host has one label; the operating-system label tells the offerings apart).

## R8 — "Registered" is paired, not self-enrolled (owner's third addition)

- **[code] primary** — Pairing today: an operator creates a single-use code that expires after 10 minutes (`src/db/pairing.ts:5-31`); the worker redeems it once (`src/routes/worker.ts:100-130`, limited to 10 attempts a minute, `:40`); the answer carries a credential stored only as a hash; every later request is authenticated by it; revocation is immediate (`src/db/hosts.ts:188-203`).
- **Decision**: unchanged, for any number of hosts. The principle "the dashboard manages whatever has registered" is implemented as: no host row is ever created except by redeeming a code (or by the built-in enrolment of R6); no offering row except from an authenticated report; no operator-typed fact about what a host is. The empty state is "nothing has registered yet".
- Checked against the principle: an operator can still cap (capacity), drain or revoke any host; a host that has not reported is not launched on (004's gate, per host); a host that stops reporting an offering loses it (R7).

## R9 — Conflicts and order with 005 and 007

| | Touches | Conflict | Resolution |
| --- | --- | --- | --- |
| **005 macOS jobs** (paper) | `capacity` key, `hosts`, `settings`, labels, planner, snapshot, worker protocol | Was designed for one host, as "migration 5", with its own second label setting and its own per-host macOS maximum | **This feature's increment A first.** 005 is then re-planned on the host-and-offering model (R7): it adds a known offering and no host-model migration. Its documents need revising before it is built (R12). |
| **007 worker app** (draft, other branch) | The worker; `hosts.paused_at`; the poll answer; one dashboard line | The next migration number; the worker interface is extended by both; 007's behaviour inventory describes today's worker | Either order works in the stored data — the migrations are additive and independent; whichever merges second takes the next number. In the worker: if 007 merges first, this feature's worker additions are written once, in the new engine, plus its Linux layer; if this merges first, 007's inventory gains the rows this feature adds (offerings report, limits, the built-in mode). "Paused by its owner" becomes per host without change. |
| **006** (on main) | Classification by labels | "Own labels" is one set, compared by equality | Changed here (R4); 006's documents are not edited. |

**Recommended order**: 008-A (pool) → 005 or 007 in either order → 008-B (local host), with 008-B allowed any time after 008-A once the owner has taken the three decisions. Release and migration numbers are claimed as written (A: 0.6.0 / 7; B: 0.7.0 / 8) and the first setup task stops if `main` has moved.

## R10 — Why two increments

Increment A changes how hosts are found, stored and labelled — wide, mechanical, and testable with stand-ins and two ordinary machines. Increment B adds a new trust decision, a privileged service and platform-dependent behaviour that nobody has observed. Shipping them together would make the pool wait on three owner decisions it does not need. A is useful alone: the owner's server becomes a host by installing the Linux worker on it (option e) — less convenient than the built-in host, and safer.

## R11 — Testing and validation

Automated, against stand-ins: every per-host rule with two and with four hosts; the upgrade from a 0.5.0 database; offerings reported, unknown and withdrawn; the native check as a table over both architectures; label-set containment; the Linux platform layer against recorded command output; enrolment refusals; isolation findings to holds; resource refusals; the fixed command list (no mount, no privilege, limits present); the Compose files (the server has no engine access, the worker none of the server's secrets). Live, pending: acceptance reports A (two paired hosts) and B (one deployment with the Mac and the local host), and the Hola gate H-01 to H-08.

## R12 — Deferred, to be filed as issues

1. **Revise feature 005's design onto hosts and offerings** — it adds one known offering; drop its capacity re-keying, `hosts.macos_max` and `settings.macos_deployment_label`; renumber its migration and release.
2. **Groups of hosts as a thing of their own** — a named group with members, a capacity or a drain of its own. (Naming a set of hosts in a workflow is done: extra labels, FR-071 to FR-076, owner decision of 2026-12-27.)
3. **A runner image per host or per offering** — today one image setting must have a build for every architecture in use.
4. **Processor and memory limits for runners on paired hosts** — today only the local host limits its runners.
5. **Let jobs on the local host reach chosen private addresses** — an allow-list beside the block.
6. **Supported hardened engines for the local host** — rootless nested engine and Sysbox as tested forms, not only documented options.
7. **A virtual machine as the local host's boundary.**
8. **A comparison rate per architecture for the savings estimate.**
9. **Update the Hola catalog entry** (`try-hola/apps`, which still ships release 0.1.6 with the server holding the nested engine's socket) — extends issue #15.
10. **Move the Linux worker to the Rust engine when feature 007 lands** — one implementation; add its Linux credential store and service integration.
11. **A managed service for the Linux worker** (`service install` writing a systemd unit) — today a documented unit file.
12. **Show GitHub's choice among hosts that share labels** — measure and document the order once observed.
13. **Windows hosts.**
14. **Raise the tested ceiling of 16 hosts** with a load test.

## R13 — What turned out infeasible, or needs the owner

- **"Switch this on in the dashboard, with no second program to install by hand"** cannot be met by the dashboard alone: the server has no engine and no access to its platform, by rule, so it cannot create the worker or its engine. A deployment must include them (a profile chosen at install, with consent for the privileged service on Hola). After that, everything is in the dashboard. Stated in the spec's clarifications and FR-049.
- **"Leaving nothing behind"** is met for registrations, containers, networks, images and the credential. Records of what ran are kept on purpose, and the deployment's two services remain until the operator turns the profile off — the dashboard says so.
- **"A runner on the local host cannot read the server's data or reach its engine"** can be measured for the known paths and is; it cannot be proven against a container escape, and with a privileged nested engine an escape reaches the machine. Stated in FR-050, FR-068 and open decision 3.
- **"Restarting the server … handles a job on the local host as the recovery rules say"** depends on what restarts: the server alone leaves the job running; a restart of the whole application ends it (interrupted, shown, not resubmitted). On Hola which actions do which is unverified (H-07).
- **Hola's documentation site could not be read**; its repositories could.
- **The three open decisions** in the spec are the owner's. Increment A needs only the second (x64) and a one-word change to the rule ("the Mac worker" → "workers").
