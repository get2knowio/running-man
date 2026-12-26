# Implementation Plan: A Pool of Runner Hosts, and the Dashboard's Own Host as One of Them

**Branch**: `claude/local-runner-host` (feature directory `008-runner-host-pool`) | **Date**: 2026-12-26 | **Spec**: [spec.md](./spec.md)

## Summary

Running Man stops knowing "the host" and manages **whatever has registered with it**: any number of hosts, each paired by an operator, each reporting a set of **offerings** (operating system, architecture, execution method) that it measured. On the server: the one-host index goes; `capacity` is keyed by host and offering; every control step takes a host and the tick loops over hosts; labels are computed from the measured offering plus the host's own deployment label; the native check becomes "native to the architecture this host measured", which is what introduces Linux x64; and the 0.5.0 cloud switch, savings and availability compare job labels with several own label sets by containment. On the machine: the existing worker gains a Linux platform layer and Linux builds, reports its offerings, and takes the platform from the offering it is asked to launch. In the browser: a list of host cards, each with its offerings, capacity and controls; pairing with a name and a label; availability that names eligible hosts.

Then, as a separate increment and only after three owner decisions: the **built-in local host** — the same worker run as a second service of the deployment with a nested engine of its own, enrolled without a pairing command when an operator enables it, with a maximum set in the dashboard, limits on every runner, a capacity the measured resources carry, and boundary probes that gate.

**Two increments, and A ships without B.**

| | Increment A — the pool | Increment B — the built-in local host |
| --- | --- | --- |
| Release / migration | 0.6.0 / 7 | 0.7.0 / 8 |
| Stories | US1–US5 | US6–US10 |
| Requirements | FR-001 to FR-046 | FR-047 to FR-070 |
| Tasks | Phases 1–8 | Phases 9–15 |
| Needs from the owner | "x64 beside ARM64" (open decision 2); one word of the hard rule ("the Mac worker" → "workers") | all three open decisions |
| Acceptance | two paired hosts ([evidence/acceptance-report-a.md](./evidence/acceptance-report-a.md)) | one deployment with a Mac and the local host ([evidence/acceptance-report-b.md](./evidence/acceptance-report-b.md)); the Hola gate H-01 to H-08 |

This split is the recommendation ([research.md](./research.md) R10): A is wide and mechanical and can be accepted with two ordinary machines; B carries a privileged service, a trust decision and platform behaviour nobody has observed. Phase 9 begins with a gate task that stops unless the three decisions are recorded.

**Research came first** ([research.md](./research.md)). Its central findings: the single-host assumption lives in 52 places but mostly in *finding* the host, since the rules are already keyed by host; 002 already records operating system, architecture and execution method per runner for exactly this; on Hola the host's engine socket is refused and a declared, consented privileged nested engine is the only way to run containers — confirmed from the platform's own repositories, never exercised by anyone on a real host; the default runner image is published for both architectures.

**Numbering**: written as 0.6.0 / migration 7 (A) and 0.7.0 / migration 8 (B). Features 005 and 007 expect the next numbers too; T001 stops if `main` is not at 0.5.0 / migration 6 ([research.md](./research.md) R9).

## Technical Context

**Language/Version**: TypeScript 5 on Bun 1.x (server, shared, worker); React 19 + Vite (frontend) — unchanged.

**Primary Dependencies**: Hono 4, `@octokit/rest` 22, `bun:sqlite`; frontend: react-router 7, Tailwind 4. **No new runtime dependencies.** Increment B adds one third-party *image* to the optional Compose profile (a nested container engine, pinned by digest), not to the application.

**Storage**: the existing SQLite file under `DATA_DIR`. Migration 7: drop the one-host index; `hosts` gains five columns and four unique indexes; new table `host_offerings`; `capacity` rebuilt with `(host_id, offering)` as its key; one column each on `runners`, `capacity_events`, `job_observations`; two on `pairing_codes`. Migration 8: twelve columns on `hosts`, new single-row table `local_host` ([data-model.md](./data-model.md)). Worker: existing files; `pulled-images.json` and `boundary.json` in increment B.

**Testing**: `bun test` (server, shared, worker, integration); Vitest + Testing Library (frontend); `bun tsc --noEmit`; oxlint; `bun scripts/scan-evidence.ts specs/*/evidence`. Dependencies injected (`GitHubPort`, `Clock`, the worker's `CommandRunner`); no `mock.module`. The test support gains a helper that pairs N stand-in workers. Nothing needs a real GitHub, engine or second machine; what does is in [quickstart.md](./quickstart.md) section B.

**Target Platform**: Server — Linux container, `linux/amd64` and `linux/arm64`, unchanged. Worker — macOS on Apple Silicon (as today); **new**: Linux x64 and Linux ARM64 (`bun-linux-x64`, `bun-linux-arm64`); in increment B also run from the server's image. Job runners — `linux/arm64` or `linux/amd64` containers, whichever the host measured.

**Project Type**: Web service + SPA + companion CLI in one repository (unchanged).

**Performance Goals**: a second host visible < 30 s after pairing (SC-001); replacement runners on one host unaffected by another host's state (SC-005); reading GitHub's runner list costs the same number of requests with four hosts as with one (SC-013); unserved "no host offers this" listed < 3 min after its 2-minute mark (SC-011); local host paired < 2 min after enabling (SC-014); disabling complete < 2 min with the worker reachable (SC-020). The control tick stays 5 s; with 16 hosts and 64 runners one tick remains one runner listing plus per-host arithmetic.

**Constraints**: the server process contacts no container engine; no dependency on Hola, and nothing in the product names it; a host exists only by pairing and offers only what it reported; no operating system or architecture is ever read from a name, a label or an image reference; a host's rules never read another host's state except through the two installation-wide settings and repository access; Running Man never chooses a host for a job and never resubmits one; long-lived GitHub credentials stay on the server; the one-job configuration is never stored, logged or put on a command line; a 0.5.0 worker keeps working unchanged; upgrading starts nothing and writes nothing to GitHub. Increment B additionally: the server's container gains no mount, privilege or engine address; the built-in worker holds none of the server's secrets or data; a job container gets no mount, privilege or socket; boundary findings gate; enrolment needs both the deployment's secret and the operator's enabling.

**Scale/Scope**: 1 operator, 1 connected repository; up to 16 hosts not revoked (a tested ceiling, not a model limit), each up to 8 runners; at most 1 built-in host; 2 known offerings; up to 8 reported offerings per host.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

`.specify/memory/constitution.md` is still the unfilled Spec Kit template, so there are no ratified principles and no gates to evaluate. **Result: PASS (vacuous)**, before and after design. The hard rules in `CLAUDE.md` are treated as binding and checked instead:

| Hard rule | How this design keeps it |
| --- | --- |
| No built-in dependency on Hola; standalone Dockerized app | The product reads environment variables and measurements; the local host is "what the deployment provides". Hola appears only in `docs/deploy/hola.md` and in research. A test greps the source for the platform's name. |
| **The server never talks to a container engine. Only the Mac worker runs Docker.** | **Touched deliberately.** First sentence: kept and strengthened — in both increments the server process has no engine socket, address or privilege, checked by a test over the Compose files and by the worker's self-inspection. Second sentence: no longer true once a Linux machine is paired (increment A: "the Mac worker" → "workers") and once the built-in worker exists (increment B). **Proposed wording** (the owner's decision 1; `CLAUDE.md` is not edited by this feature until approved): "The server process never talks to a container engine and its container has no engine access. Only workers run containers: paired workers on their own machines, and — where the operator has enabled it — the built-in worker, a separate service of the deployment with an engine of its own." |
| Long-lived GitHub credentials stay on the server; the JIT config is never stored, logged or on a command line | The launch path is unchanged per host. The built-in worker has neither the application secret nor the data volume (measured). The host credential of the built-in worker is issued once and stored like any host's. The one-job configuration still travels in one response and one child's environment. |
| Architecture is established by measurement, never from labels or names | Offerings are reported from measurements; the native check compares five measured levels with the offering's architecture; labels are *output* of measurement; job classification compares label sets with configured sets and attributes by runner identity. A host's name and label are handles. |
| Deferred work becomes GitHub issues, never inline TODOs | [research.md](./research.md) R12 lists fourteen; tasks.md ends with them; a task forbids TODOs. |
| `specs/001-runner-management-ui/` is historical reference only | Not used. |

The working rule of 002–006 continues: every functional requirement that can be tested without live systems gets an automated test; everything else is a row in an acceptance report that starts **LIVE VALIDATION PENDING**.

## Project Structure

### Documentation (this feature)

```text
specs/008-runner-host-pool/
├── spec.md
├── plan.md                    # this file
├── research.md                # Phase 0: sources, facts with confidence, decisions, the 52-place inventory
├── data-model.md              # Phase 1: migrations 7 and 8, tables, derived values, snapshot, evidence
├── quickstart.md              # Phase 1: automated run + live acceptance procedures A and B + the Hola gate
├── contracts/
│   ├── labels.md              # offerings, labels, how a workflow targets, how jobs are classified
│   ├── operator-api.md        # routes the dashboard uses
│   ├── worker-api.md          # changes to 004's worker API
│   ├── worker-cli.md          # changes to 004's worker program; the Linux platform layer; built-in mode
│   └── local-host.md          # increment B: the three services, enrolment, boundary probes, disabling
├── checklists/requirements.md
├── evidence/
│   ├── README.md              # status: LIVE VALIDATION PENDING
│   ├── acceptance-report-a.md # increment A
│   └── acceptance-report-b.md # increment B, with the Hola gate
└── tasks.md                   # Phase 2 (/speckit-tasks)
```

### Source Code (repository root)

```text
shared/
├── offerings.ts             # NEW (A): offering keys, KNOWN_OFFERINGS, labelsOf, platformOf
├── labels.ts                # CHANGE (A): reserved labels; buildLabels removed in favour of labelsOf
├── verification.ts          # CHANGE (A): evaluateNative(arch, facts); ARM64 codes kept, native codes added
├── capacity.ts              # CHANGE (A): host allocation across offerings
├── cloud.ts                 # CHANGE (A): containment instead of equality; eligible(); architecture set
├── protocol.ts              # EXTEND (A): os, offerings, resources, offering on check/start; (B) limits, offer, boundary, clean_up
├── snapshot.ts, cloud-view.ts, display.ts, reasons.ts   # CHANGE (A): hosts[]; host-neutral wording
├── resources.ts             # NEW (B): carried(resources, limits)
├── boundary.ts              # NEW (B): judgeBoundary(findings) → hold or clear
└── version.ts               # 0.6.0 (A), 0.7.0 (B)

src/
├── db/
│   ├── schema.ts            # EXTEND: migration 7 (A), migration 8 (B)
│   ├── hosts.ts             # CHANGE (A): listActiveHosts, no getPairedHost; name, label, kind, os; (B) resources, boundary, limits
│   ├── offerings.ts         # NEW (A): host_offerings — replace set, withdraw, restore
│   ├── capacity.ts          # CHANGE (A): keyed by (host, offering)
│   ├── pairing.ts, settings.ts, runners.ts, jobs.ts   # CHANGE (A)
│   └── local-host.ts        # NEW (B)
├── core/
│   ├── reconciler.ts, capacity.ts, start.ts, claim.ts, revoke.ts, reconcile.ts, hold.ts, backoff.ts,
│   │   dispatch.ts, preflight.ts, lifecycle.ts          # CHANGE (A): take a host (and offering); loop over hosts
│   ├── snapshot.ts, evidence.ts                         # CHANGE (A): hosts[]; per-host exports
│   ├── cloud-switch.ts, cloud-view.ts, job-observer.ts, spend.ts   # CHANGE (A): own label sets
│   ├── local-host.ts        # NEW (B): state, preconditions, enable, enrol, disable
│   └── boundary.ts          # NEW (B): store findings, set and clear the hold
├── routes/
│   ├── api.ts               # CHANGE (A): /api/hosts/:hostId/…; (B) /api/local-host/…
│   └── worker.ts            # CHANGE (A): pair any number; offerings in poll; (B) local/offer, boundary, cleaned
├── config.ts                # EXTEND (B): LOCAL_HOST_ENROLL_SECRET
└── server.ts                # CHANGE (A): no single host at start

worker/
├── platform/                # NEW (A): index.ts (choose by measured OS), darwin.ts (today's code moved), linux.ts
├── facts.ts, credential.ts, service.ts, main.ts, loop.ts   # CHANGE (A): through the platform layer; report offerings
├── docker.ts                # CHANGE (A): platform from the offering; (B) limits, image rm, boundary probe commands
├── builtin.ts               # NEW (B): self-inspection, engine inspection, offer loop, clean_up
└── boundary.ts              # NEW (B): the probes

frontend/src/
├── components/
│   ├── HostList.tsx, OfferingRow.tsx        # NEW (A)
│   ├── HostCard.tsx, PairDialog.tsx, CapacityCard.tsx, RecoveryCard.tsx, CountsPanel.tsx,
│   │   RevokeDialog.tsx, AvailabilityCard.tsx, UnservedJobs.tsx, SavingsCard.tsx   # CHANGE (A)
│   └── LocalHostCard.tsx, EnableLocalHostDialog.tsx, BoundaryFindings.tsx, ResourceLimits.tsx   # NEW (B)
└── pages/Dashboard.tsx, Settings.tsx, Login.tsx, RunnerRecord.tsx   # CHANGE (A)

tests/integration/
├── hosts.test.ts            # NEW (A): two and four hosts through every per-host rule
├── upgrade.test.ts          # EXTEND (A): 0.5.0 database → migration 7; (B) → 8
├── pool-acceptance.test.ts  # NEW (A): the steps of US5, simulated
├── local-host.test.ts       # NEW (B): enrol, gate, limits, disable
├── local-acceptance.test.ts # NEW (B): the steps of US10, simulated
├── compose.test.ts          # NEW (B): the invariants of contracts/local-host.md §1
└── security.test.ts, workflows.test.ts   # EXTEND

deploy/compose.yaml, compose.yaml          # EXTEND (B): profile `local-host` — local-worker, local-engine
docs/
├── hosts.md                 # NEW (A): pairing several hosts, offerings, labels, targeting, per-host rules
├── linux-worker.md          # NEW (A): install, pair, run as a service
├── local-host.md            # NEW (B): what it is, risks, limits, findings, restarts, disabling
├── proof-workflow/running-man-x64.yml, running-man-any.yml   # NEW (A)
├── operator-guide.md, mac-worker.md, capacity.md, recovery.md, cloud-runners.md   # UPDATE
└── deploy/standalone.md, deploy/hola.md   # UPDATE (B)
README.md, SECURITY.md       # UPDATE
package.json                 # version; build:worker targets
.github/workflows/publish.yml, release.yml   # EXTEND (A): Linux worker builds
CLAUDE.md                    # NOT CHANGED by this feature until the owner approves the rule's wording (T119; pointer to this plan: T072)
```

**Structure Decision**: keep the layout of 002–006. Three things must never be wrong, and each is a pure function in `shared/` with a contract page and table tests: *which labels a runner carries* (`shared/offerings.ts`, [contracts/labels.md](./contracts/labels.md)); *whether an offering is native on a host* (`shared/verification.ts`); *whether a job could be served by an own host* (`shared/cloud.ts`). Increment B adds two more: *what the measured resources carry* and *whether the boundary findings allow a launch*. Operating-system differences in the worker sit behind `worker/platform/`, split along the five interfaces feature 007 names, so the Rust engine can take the same seams.

## Design Notes

- **A host is found by its credential or its id, never by being "the" host.** `getPairedHost` is deleted, not generalised; a compile error at each of its 40 call sites is the checklist.
- **Per-host independence is structural.** Each control step is `step(core, host)`; the tick is a loop with a `try` per host; the only shared inputs are the runner listing (read once), repository access, and the two installation-wide settings. A test runs one host through every failure while asserting another host's rows are byte-identical.
- **Offerings are reported; known offerings are code.** The server stores what a host says and launches only what `KNOWN_OFFERINGS` contains. Feature 005 adds a row there and a launch path — no host-model migration ([research.md](./research.md) R7).
- **An older worker is one implied offering**, so a 0.5.0 worker needs no update and existing suites prove Linux ARM64 is unchanged.
- **Labels are output.** `labelsOf(offering, deploymentLabel)` is the only producer. The fifth label (the execution method) is new; containment makes it harmless to existing workflows.
- **Containment replaces equality** wherever job labels meet own labels; destinations still match by equality and win ([contracts/labels.md](./contracts/labels.md) §4).
- **x64 is not a feature flag.** It is what `evaluateNative` returns for a machine that measures x86-64. If the owner declines decision 2, one line removes `linux/x64/docker-container` from `KNOWN_OFFERINGS` and an x64 host shows its offering as "not supported by this release".
- **The built-in worker is the worker.** Same program, same interface, one flag; what differs is how it gets its credential, who sets its maximum, that its launches carry limits, and the boundary probes.
- **Enrolment needs two keys**: the deployment's secret (which program) and the operator's enabling (whether). One endpoint; the credential in one response.
- **The engine's rules are not trusted; their effect is measured**, and a failed or missing measurement holds.
- **Migration 7 is additive except for one index and one table rebuild**, and derives nothing: after an upgrade the first report from each worker fills in `os` and offerings.

## What this changes in earlier features

Listed in [research.md](./research.md) R3 and R9. In short: the snapshot's `host`, `capacity`, `counts` become `hosts[]`; operator routes about a host or capacity gain `:hostId`; `settings.deployment_label` becomes a default; pairing no longer refuses a second host; runners gain a fifth label; the native check is parameterised by architecture; 006's classification uses containment. The worker interface only gains optional fields. `specs/002-*` to `specs/007-*` are not edited; 005's design must be revised before it is built (issue 1 of R12).

## Risks and how they are handled

| Risk | Handling |
| --- | --- |
| One host's failure leaks into another through a shared step | Per-host `try`; the independence test; SC-005 live |
| The upgrade changes the one Mac's behaviour or labels | Implied offering; fifth label added only on new runners; 0.5.0 suites pass unedited (SC-010); upgrade test from a 0.5.0 database |
| GitHub matches labels case-sensitively, so `X64` misses `x64` jobs | Secondary fact; live check A-07; the label's spelling is one constant |
| Two hosts share labels and the operator expects balancing | Said on the dashboard and in the guide (FR-035); A-08 records what GitHub does |
| A custom runner image lacks a build for one host's architecture | Refused on that host only, with the reason; the default image has both (primary, registry) |
| 005 or 007 lands first and takes migration 7 | T001 stops and renumbers; migrations are independent |
| The Linux worker's bundle is large, or misbehaves under `systemd` | Documented unit; live check A-12; the Rust engine is the planned replacement (issue 10) |
| The owner declines one of the three decisions | Increment A is unaffected by 1 and 3; declining 2 is one constant; Phase 9's gate stops B |
| A privileged nested engine is a host-level risk | Stated in the enabling dialog, on the card, in `SECURITY.md`; opt-in at the deployment and again in the dashboard; alternative (a paired worker in a VM) documented |
| The engine's packet-filter rules do not behave as assumed | They are not trusted: probes measure the result and a `reached` or `not_measured` finding holds the host (FR-058); B-10 to B-14 live |
| A nested engine reports the machine's memory, not its own ceiling | The engine's start command writes its ceilings for the worker; unverified → B-08; with no report, carried capacity is 0 |
| Hola's rules were read, never exercised | The recipe is marked unconfirmed until H-01 to H-08 pass |
| The enrolment secret leaks | It pairs nothing without the operator's enabling and never while a built-in host exists; failures are limited and recorded |
| Something inside the deployment forges the operator's identity on the internal address | Enabling requires the shared identity secret (FR-060); the server route is unchanged otherwise |
| Disabling leaves containers because the worker is gone | Registrations are retired by the server first; the outstanding clean-up is shown until confirmed (FR-063) |
| Live acceptance cannot run in CI | Simulated acceptance tests + written procedures + reports whose live rows start pending |

## Complexity Tracking

No constitution violations to justify. One hard rule is deliberately reworded; the proposal and its alternatives are in the Constitution Check above and in the spec's "Open decisions for the owner".
