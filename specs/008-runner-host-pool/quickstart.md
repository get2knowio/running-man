# Quickstart: Validating the Pool of Runner Hosts and the Built-in Local Host

**Spec**: [spec.md](./spec.md) · **Contracts**: [contracts/](./contracts/) · **Data**: [data-model.md](./data-model.md)

Two kinds of validation, kept apart. Section A needs nothing but this repository and proves the logic against stand-ins. Sections B to D need real machines and are the only thing that proves GitHub, a container engine and a platform behave as [research.md](./research.md) read them. Nothing in B to D has been run.

## A. Automated (no GitHub, no engine, no second machine) — *simulated*

```sh
bun install --frozen-lockfile
bun tsc --noEmit
bun test
bun run build:worker            # darwin-arm64, linux-x64, linux-arm64
bun scripts/scan-evidence.ts specs/*/evidence
(cd frontend && bun run build && bun run lint && bun run test)
```

Expected: all green, including the suites of 002–006 for one host — the automated form of "an upgraded installation behaves as before" (SC-010). Beyond those:

| What | Where | Increment |
| --- | --- | --- |
| Labels of an offering; reserved labels; containment; classification; the architecture set | `shared/offerings.test.ts`, `shared/labels.test.ts`, `shared/cloud.test.ts` | A |
| Native check as a table over ARM64 and x64, five levels each | `shared/verification.test.ts` | A |
| Host allocation across offerings; today's arithmetic with one | `shared/capacity.test.ts` | A |
| Migration 7 from a 0.5.0 database: the one host, its capacity row, runners and events unchanged; nothing written to GitHub | `src/db/schema.test.ts`, `tests/integration/upgrade.test.ts` | A |
| Pair several; same machine twice; label and name taken; the ceiling; no enrolment without a code | `src/db/hosts.test.ts`, `src/routes/pairing.test.ts`, `tests/integration/security.test.ts` | A |
| Offerings: reported, implied, unknown, withdrawn, restored | `src/db/offerings.test.ts`, `src/core/capacity.test.ts` | A |
| Two and four hosts through drain, lost contact, hold, server restart, revoke; other hosts' rows byte-identical; one runner listing per tick | `tests/integration/hosts.test.ts` | A |
| Availability per host; eligible hosts; "no host offers this"; savings per host | `src/core/cloud-view.test.ts`, `src/core/spend.test.ts`, `src/core/job-observer.test.ts` | A |
| The Linux platform layer against recorded command output; the fixed command list with a platform per offering | `worker/platform/linux.test.ts`, `worker/docker.test.ts` | A |
| The steps of User Story 5, in order | `tests/integration/pool-acceptance.test.ts` | A |
| The heartbeat over hosts: one host enough; none able; the label; a save never brings a dispatch forward; upgrade | `tests/integration/heartbeat-pool.test.ts`, `src/core/heartbeat.test.ts`, `src/routes/heartbeat.test.ts`, `tests/integration/upgrade.test.ts` | A |
| Extra labels: every refusal; drained only; registration labels; a Mac and a Linux x64 host sharing one — two jobs at once, each drained in turn; the switch, availability and the warning; the exports | `tests/integration/extra-labels.test.ts`, `src/db/hosts.test.ts`, `shared/labels.test.ts` | A |
| What the measured resources carry; boundary findings to a hold, fail closed | `shared/resources.test.ts`, `shared/boundary.test.ts` | B |
| Enrolment: every refusal; the credential exactly once; never logged | `tests/integration/local-host.test.ts` | B |
| Limits on every launch for the built-in host; no mount, privilege or socket in any command | `worker/docker.test.ts`, `src/core/start.test.ts` | B |
| The Compose files: the server has no engine access, the worker none of the server's secrets, one privileged service | `tests/integration/compose.test.ts` | B |
| Disabling: registrations, clean-up acknowledged, outstanding clean-up shown | `tests/integration/local-host.test.ts` | B |
| The steps of User Story 10, in order | `tests/integration/local-acceptance.test.ts` | B |
| Screens: empty state, host list, offering rows, pairing with a name and label, the local host in every state, the notice always visible | `frontend/src/**/*.test.tsx` | A, B |

## B. Live acceptance, increment A — **LIVE VALIDATION PENDING**

Report: [evidence/acceptance-report-a.md](./evidence/acceptance-report-a.md).

### What you need

- A private test repository and the GitHub App installed on it, as for 0.5.0.
- **Two machines to pair.** Any of: two Apple Silicon Macs; a Mac and a Linux machine (x64 or ARM64) with a container engine; two Linux machines. A-07 and A-13 need hosts of different architectures; A-08 needs two of the same. Record which in section 1 of the report.
- For A-14: an installation still on 0.5.0 with a paired Mac, or a copy of its data.
- The proof workflows `docs/proof-workflow/running-man-arm64.yml`, `running-man-x64.yml`, `running-man-any.yml` in the repository.

### Part 1 — Upgrade and first look (A-14, A-18)

1. Upgrade the 0.5.0 installation. Open the dashboard: the Mac is a host with its name and label; nothing was started or stopped.
2. Run the existing ARM64 proof workflow unchanged. It runs on the Mac.
3. Before updating that Mac's worker, confirm it still serves (A-18). Then update it.

### Part 2 — A second host (A-01, A-12, A-16)

1. **Pair a host**, give it a name and a label, copy the command, run it on the second machine. On Linux: follow `docs/linux-worker.md`, then start the unit.
2. Both cards within 30 seconds. Read host 2's measured operating system, architecture and offerings against the machine.
3. Run a second pairing command on the same machine: refused, naming the host.

### Part 3 — Jobs by label (A-02, A-03, A-04, A-07, A-08, A-15)

1. Set a capacity on each host.
2. Ten jobs naming host 1's label; ten naming host 2's. Each prints `uname -s` and `uname -m`.
3. One job for each within a minute.
4. Hosts of different architectures: a job asking `[self-hosted, linux, X64]` and one asking `[self-hosted, linux, x64]`.
5. Hosts of the same offering: ten jobs asking only for the kind; record which host ran each.
6. A job naming a label nobody carries; watch the availability view; cancel it afterwards.

### Part 3b — Two hosts under one label (A-20 to A-23)

Needs two hosts; the checks say most with a Mac and a Linux x64 machine.

1. Drain both hosts. On each card choose **Rename or relabel**, give both the same extra label (for example `team-ci`), save, and resume both. Read the runner labels on each card and GitHub's runner list: each registration carries its five labels and `team-ci` (A-20).
2. A workflow with `runs-on: [self-hosted, team-ci]` whose first step prints `uname -m` and `echo "$RUNNER_ARCH"`. Drain host B; run it: it runs on host A. Resume B, drain A; run it: it runs on B (A-21).
3. With both resumed and one idle runner on each, start two such jobs within a minute: one runs on each host (A-22).
4. Hosts of different architectures: read the warning on both cards; run the job a few times and record which architecture each run printed (A-23).

### Part 3c — The availability heartbeat with two hosts (A-24 to A-26; only if the heartbeat is used)

Needs the two hosts of Part 3b under one extra label, and the heartbeat workflow of [docs/availability-heartbeat.md](../../docs/availability-heartbeat.md) with `runs-on: [self-hosted, <that label>]` on the default branch.

1. Read the App's permissions in GitHub: Actions is Read-only. Turn the heartbeat on in Settings with the workflow file, an interval of 5 minutes and the label: Settings shows the notice and the line says the heartbeat is stopped. The App's owner adds "Actions: Read and write" and the account approves it; choose **Try again** (A-26).
2. Watch the workflow's runs for three intervals: each dispatched tick is taken by a runner of one host and succeeds, and the next is dispatched one interval later (A-24).
3. Drain one host: the ticks go on. Drain the other: none is dispatched, and the line reads "every host is drained among those that carry the label …". Resume one: the next tick is dispatched (A-25).

### Part 4 — Independence (A-05, A-06, A-09, A-10, A-11, A-13)

1. Drain host 1; queue a job for host 2. Resume.
2. Take host 1 out of contact; watch its idle runners withdrawn; queue a job for host 2; bring host 1 back.
3. Start a long job on each host; restart the server.
4. Different architectures only: set a runner image with a build for one architecture; read the hold on the other host; restore the image.
5. Export the pool evidence for both hosts and check the samples against each capacity.
6. Revoke host 1; check GitHub's runner list; queue a job for host 2.

### Part 5 — Cloud switch (A-19), write-up (A-17)

1. If a destination is defined: open the switch dialog with hosts of two architectures; open the spend view.
2. Export the redacted evidence; save under `evidence/`; run the scan; fill the report.

## C. Live acceptance, increment B — **LIVE VALIDATION PENDING**

Report: [evidence/acceptance-report-b.md](./evidence/acceptance-report-b.md). **Do not start before section 0 of that report records the owner's three decisions.**

### What you need

- Everything of section B with at least a paired Mac.
- A standalone deployment (`docs/deploy/standalone.md`) on a machine whose container engine can run a privileged nested engine, started with the `local-host` profile and `LOCAL_HOST_ENROLL_SECRET` set.
- A second small application on the same machine, on a private address, to try reaching from a job (B-13).
- A workflow for the local host that prints its architecture, its ceilings, its mounts and environment names, and tries the connections of B-10 to B-13 (`docs/proof-workflow/running-man-local-boundary.yml`).

### Part 1 — Enable (B-01, B-02, B-19)

1. Before enabling, present the enrolment secret by hand to the offer route: the answer is "offered", with no credential.
2. Open the dashboard: "offered, not enabled", with what was measured. Compare with the machine.
3. Enable; read and confirm the notice. The host is paired within 2 minutes. Set a maximum and a capacity.

### Part 2 — Jobs (B-03 to B-06)

As section B part 3, for the Mac and the local host.

### Part 3 — Limits and resources (B-07, B-08, B-09)

1. Run the boundary workflow; compare the ceilings it prints with the limits set.
2. Run a job that allocates past its memory limit; watch the server and the other runner.
3. Try a maximum the figures do not carry.

### Part 4 — The boundary (B-10 to B-15, B-20)

1. Read the findings on the local host's card. Run the boundary workflow and compare, finding by finding.
2. Restart the nested engine; wait for the worker's re-measurement; repeat.
3. On purpose: remove the engine's rules by hand; press Measure; the host is held. Restore; press Measure; it clears.

### Part 5 — Restarts (B-16, B-17)

1. A long job on each host; restart the server's service only.
2. A long job on each host; restart the whole deployment.

### Part 6 — Disable (B-18), write-up (B-21)

1. Disable the local host. Check GitHub's runner list, the nested engine's containers, networks and images, and that the old credential is refused.
2. Turn the deployment's `local-host` profile off; confirm in the dashboard.
3. Export, scan, fill the report.

## D. The Hola gate — **LIVE VALIDATION PENDING**

On a real Hola host, with a bundle built from `docs/deploy/hola.md`: answer H-01 to H-08 in [evidence/acceptance-report-b.md](./evidence/acceptance-report-b.md) section 3, repeating parts 1 and 4 of section C there. Until every row has passed, `docs/deploy/hola.md` keeps its line "unconfirmed on a real host". The catalog entry lives in another repository and is not changed by this feature.

## E. Spot checks

- `grep -ri hola src shared worker frontend/src` prints nothing.
- `grep -rn "getPairedHost" src` prints nothing.
- `docker compose -f deploy/compose.yaml config` without the profile shows two services, neither privileged; with `--profile local-host`, four, exactly one privileged, and the `app` service identical in both.
- The dashboard with no host paired says "Nothing has registered yet".

## Status

Section A and section E have been run for increment A; their results are in section 3 of [acceptance-report-a.md](./evidence/acceptance-report-a.md). Sections B, C and D need real machines, GitHub and (for C and D) increment B: none of them has been run.
