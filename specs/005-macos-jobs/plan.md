# Implementation Plan: Run macOS Jobs on the Paired Mac

**Branch**: `claude/running-man-specs-02-04` (feature directory `005-macos-jobs`) | **Date**: 2026-12-25 | **Spec**: [spec.md](./spec.md)

## Summary

The paired Mac gains a second **offering** beside Linux / ARM64 / Docker container: **macOS / ARM64 / a fresh Tart virtual machine per job**. (The spec says "target"; the design says "offering" because 003 already uses `target` for the desired runner count — [research.md](./research.md), naming note.) On the server: one two-row table of offerings replaces the literals that fix every runner to Linux today; 003's desired state, control step, drain and 004's holds become **per offering**; one host planner shares the Mac owner's **local maximum** between the two, Linux first, and refuses any Start, Resume or increase that would over-allocate it; a second evaluator, `evaluateMacos`, re-checks facts **measured inside the guest that will run the job** before any registration is minted. On the Mac: the worker learns to drive `tart` — clone a local base image, run it with no shared folder, no clipboard and filtered networking, measure the guest, claim, hand the one-job configuration to the runner through the **standard input of `tart exec -i`**, and destroy the guest afterwards — with a ledger that extends 004's ownership rule to virtual machines. The dashboard shows two independently controlled offerings and how the Mac's limit is split.

The server stays a single standalone container with no access to a container engine or a hypervisor and no dependency on Hola.

**Three things gate this plan, in order**: 003 implemented and green; 004 implemented and green; and the **Tart evaluation recorded as GO** ([evidence/tart-evaluation.md](./evidence/tart-evaluation.md), research R3). None has happened. 002 is implemented with its live validation pending. Nothing about virtual machines in this plan has been observed on a real Mac: Tart, Softnet, the guest agent and the guest images were read from source only (research R1). Every number for the macOS path is provisional until the gate replaces it.

## Technical Context

**Language/Version**: TypeScript 5 on Bun 1.x (server, worker, shared); React 19 + Vite (frontend) — unchanged

**Primary Dependencies**: Hono 4, `@octokit/rest` 22, `bun:sqlite`; frontend: react-router 7, Tailwind 4. No new runtime dependencies in the repository. **On the Mac, installed by the Mac owner and not shipped by Running Man**: Tart (with its guest agent inside the guest image) and Softnet — versions fixed by the gate (G-02). Programs that ship with macOS and are newly invoked: `df`, `stat`, `which`.

**Storage**: the existing SQLite file under `DATA_DIR`; migration 5 (`PRAGMA user_version` 4 → 5, on top of 003's 3 and 004's 4). Worker: `vms.json` (the VM ledger) beside `worker.json`; `limits.json` gains `maxMacosRunners`. Tart's own storage (`~/.tart`) belongs to the Mac owner; the worker creates and deletes only its own job clones in it.

**Testing**: `bun test` (server, worker, shared, integration); Vitest + Testing Library (frontend); `bun tsc --noEmit`; oxlint (frontend); 004's evidence scan. Dependencies injected (`GitHubPort`, `CommandRunner`, `Clock`); no `mock.module`. The fake Mac learns `tart` and a scripted guest.

**Target Platform**: Server — Linux container, `linux/amd64` and `linux/arm64`. Worker — macOS 14 or later on Apple Silicon for the macOS offering (002–004's requirement for the Linux offering is unchanged). Job runners — `linux/arm64` containers, and macOS ARM64 guests under Apple's Virtualization framework via Tart.

**Project Type**: Web service + SPA + companion CLI in one repository (unchanged)

**Performance Goals** (all macOS figures provisional until G-07): guest agent answering < 3 min and a macOS runner online in GitHub < 5 min from the start being issued with the image present (SC-003, FR-037); guest and registration gone < 2 min after a job ends (SC-003); a drain of macOS removes its idle runner from GitHub < 1 min (SC-004); host-side readiness re-measured at most every 60 s and at every reconnect; a held offering makes 0 launch attempts; GitHub API use unchanged from 003 and 004 (one listing per tick covers both offerings).

**Constraints**: server never touches a container engine or hypervisor; long-lived GitHub credentials never leave the server; one-job configurations never stored, logged or on a command line — on the Mac or in the guest; operating system, architecture and "is a separate virtual machine" established by measurement in the guest and re-evaluated by the server; never substitute Linux, an Intel or translated runner, or the owner's session; never download an image or install a tool unasked; nothing removed that fails the ownership rule, including the base image; both offerings together never exceed the local maximum, macOS never exceeds the macOS maximum; Linux behaviour and workflows unchanged; no dependency on Hola.

**Scale/Scope**: 1 operator, 1 repository, 1 paired Mac, 2 offerings, 1–8 runners in total of which at most 1–2 macOS guests.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

`.specify/memory/constitution.md` is still the unfilled Spec Kit template, so the project has ratified no principles and there are no gates to evaluate. **Result: PASS (vacuous)**, before and after design. The working rules of 002–004 continue: every functional requirement that can be tested without live hardware gets an automated test; dependencies are injected rather than module-mocked; deferred work becomes GitHub issues, not inline TODOs. The hard rules in `CLAUDE.md` are treated as gates and are met:

| Rule | How this design meets it |
| --- | --- |
| No built-in dependency on Hola | FR-001. No source file names Hola; the reference installation is the Compose one; `docs/deploy/hola.md` is not changed by this feature |
| The server never talks to a container engine (or hypervisor); only the Mac worker does | Every `tart` call is in `worker/tart.ts`. The server sends `start { offering }`, receives measured facts and decides. `CLAUDE.md` says "Only the Mac worker runs Docker"; from 005 the worker also runs Tart — the rule's subject (the server) is unaffected ([research.md](./research.md) R17) |
| Long-lived credentials stay on the server; the JIT config is never stored, logged or on a command line | The configuration travels: one HTTP response → one local variable → the standard input of one `tart exec -i` child → the runner's environment in the guest (R8). A test asserts it appears in no argv, env, log, event, ledger, journal or evidence file. Nothing of the Mac's (token, server address, Keychain) is ever sent to a guest (R9) |
| Architecture (and OS) by measurement, never labels or names | Guest facts come from `sw_vers`, `uname`, `sysctl`, `ioreg`, `mount` and the runner program's Mach-O header, run in the job's own guest; the server evaluates them with a pure function; the image's name is evidence of nothing (R7). The Mac's readiness is evaluated server-side from reported facts (R5) |
| Deferred work becomes issues | R18 and task T073 |
| `specs/001-*` historical only | Untouched; `specs/002-*`, `specs/003-*` and `specs/004-*` are not edited either |

## Project Structure

### Documentation (this feature)

```text
specs/005-macos-jobs/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── operator-api.md        # changes relative to 002 + 003 + 004
│   ├── worker-api.md          # changes relative to 002 + 003 + 004
│   ├── worker-cli.md          # new commands; the exact tart invocations allowed
│   ├── ownership.md           # addendum to 004's ownership contract: virtual machines
│   └── macos-verification.md  # facts, checks, refusal codes for the macOS offering
├── checklists/requirements.md
├── evidence/
│   ├── README.md              # LIVE VALIDATION PENDING
│   └── tart-evaluation.md     # the go/no-go gate record; every item PENDING
└── tasks.md                   # created by /speckit-tasks
```

Environment variables are unchanged; `specs/002-first-arm64-job/contracts/env.md` remains the contract.

### Source Code (repository root)

Files marked *(003)* or *(004)* do not exist yet; they are created by those features and extended here.

```text
shared/
├── offerings.ts                 # NEW: the two offerings — facts, fixed labels, default label, ticket lifetime      (+ .test.ts)
├── macos.ts                     # NEW: MacosFacts, parseMacosFacts, evaluateMacosHost, evaluateMacos, thresholds    (+ .test.ts, .fixtures.ts)
├── labels.ts                    # CHANGE: buildLabels(offering, label); macOS image-name pattern; labels must differ
├── verification.ts              # EXTEND: export checkHost / checkWorker for reuse; RefusalCode union widened
├── capacity.ts          (003)   # EXTEND: planHost() over both offerings; allocation arithmetic; limit-lowering order
├── display.ts           (003)   # EXTEND: per-offering status incl. not_ready / waiting_for_room; allocation sentence
├── reasons.ts           (003)   # EXTEND: "what to do" for every macOS code
├── reconcile.ts         (004)   # EXTEND: ownership predicate and decisions for ledger VMs
├── protocol.ts                  # EXTEND: start.offering; claim union; poll / reconcile macOS fields; parsers
└── snapshot.ts                  # CHANGE: offerings{linux,macos}; host.allocation; RunnerView.offering / guest

src/
├── db/schema.ts                 # EXTEND: migration 5
├── db/capacity.ts       (003)   # CHANGE: every accessor takes the offering
├── db/runners.ts                # CHANGE: createRunner takes the offering (no literals); list by offering
├── db/hosts.ts                  # EXTEND: macos_max, macos_host (+ report times)
├── db/settings.ts               # EXTEND: macos_deployment_label, macos_image; per-offering guards
├── core/capacity.ts     (003)   # CHANGE: setDesired(offering) with allocation check; control step uses planHost
├── core/start.ts                # CHANGE: launchRunner(offering, cause)
├── core/claim.ts                # CHANGE: evaluator and ticket lifetime by offering
├── core/dispatch.ts             # EXTEND: start carries the offering
├── core/reconciler.ts           # EXTEND: runner-online timeout by offering
├── core/hold.ts         (004)   # EXTEND: per offering; macos_prerequisite; readiness-driven set / clear
├── core/reconcile.ts    (004)   # EXTEND: VM inventory in decisions
├── core/snapshot.ts             # CHANGE
├── core/evidence.ts             # EXTEND: offering and guest facts
├── routes/api.ts                # CHANGE: /api/capacity/:offering (+ retry); settings; aliases for the old paths
└── routes/worker.ts             # EXTEND: poll / reconcile macOS fields; claim union

worker/
├── tart.ts                      # NEW: TartCli — the only place `tart` is invoked; fixed argv; guest scripts       (+ .test.ts)
├── vm-ledger.ts                 # NEW: vms.json — write before clone, remove after delete                          (+ .test.ts)
├── macos-facts.ts               # NEW: host-side readiness and in-guest measurement                                (+ .test.ts)
├── macos-launch.ts              # NEW: the ten steps of research R10; abort and teardown                           (+ .test.ts)
├── exec.ts                      # EXTEND: streaming spawn with stdin (on top of 004's stdin)
├── limits.ts            (003)   # EXTEND: maxMacosRunners
├── loop.ts                      # CHANGE: dispatch start / stop / retire / adopt by offering; VM inventory
├── cleanup.ts           (004)   # EXTEND: ledger VMs
├── main.ts                      # EXTEND: `limit --macos`, `macos check`; status
└── testing.ts                   # EXTEND: FakeMac learns tart, softnet, df, a scripted guest

tests/integration/
├── macos.test.ts                # NEW: User Stories 1–5 in process, simulated
└── e2e.test.ts, capacity.test.ts, recovery.test.ts   # UNCHANGED assertions; must stay green (Linux unchanged)

frontend/src/
├── components/CapacityCard.tsx (003)   # CHANGE: one per offering; three facts in the heading
├── components/AllocationBar.tsx        # NEW   (+ .test.tsx)
├── components/MacosReadiness.tsx       # NEW   (+ .test.tsx)
├── components/HostCard.tsx             # EXTEND: local maximum, macOS maximum, allocation
├── components/RunnerList.tsx  (003)    # EXTEND: offering badge
├── pages/Dashboard.tsx                 # CHANGE: two offerings
├── pages/RunnerRecord.tsx              # EXTEND: offering, guest facts, image fingerprint
└── pages/Settings.tsx                  # EXTEND: macOS label and image; per-offering "drain first"

docs/
├── macos-target.md                              # NEW: the choice, prerequisites, licences, limits, isolation, what jobs get
├── macos-acceptance.md                          # NEW: quickstart section B as an operator procedure
├── proof-workflow/running-man-macos.yml         # NEW: the proof workflow from the source prompt
├── proof-workflow/running-man-macos-isolation.yml   # NEW: write / check
├── proof-workflow/running-man-arm64.yml         # UNCHANGED (asserted by a test)
├── operator-guide.md   (004)                    # UPDATE: a macOS chapter linking to the above
└── mac-worker.md                                # UPDATE: limit --macos, macos check, the ledger
README.md, SECURITY.md           # UPDATE: second offering; guest boundary; known properties of the guest image
package.json, shared/version.ts  # version 0.5.0
```

**Structure Decision**: Keep the layout of 002–004. Three things must never be wrong and are therefore pure functions in `shared/` with table-driven tests: *what an offering is* (`offerings.ts`), *whether a guest may be registered* (`macos.ts`), and *how many of each may run* (`planHost` in `capacity.ts`). Everything that touches the hypervisor sits behind one class (`worker/tart.ts`) whose argument lists are constants, so the isolation properties of research R9 are assertions on an argv, not behaviour scattered through the launch code. `worker/docker.ts` is not touched.

## Design Notes

- **An offering is data.** OS, architecture, execution method, fixed labels, default label, ticket lifetime and evaluator come from one row of one table ([research.md](./research.md) R2). The Linux row reproduces today's literals, so the existing suites are the proof that Linux is unchanged.
- **Measure the guest that will run the job, then claim.** The order of 002 — facts, server evaluation, only then a registration — is kept; the guest simply has to be running first, which is why the macOS ticket is 10 minutes (R7, R10).
- **Two proofs that it is not the owner's session**: the environment says it is a virtual machine, and its hardware identity differs from the paired Mac's, compared by the server (R7).
- **The one-job configuration crosses into the guest on a pipe** (R8). Every `tart` argument list is a constant.
- **Isolation is a fixed argument list** — no share, no clipboard, Softnet — and one open question about the gateway that only the Mac can answer (R9, G-11).
- **The limit is shared by allocation, not by racing.** The enabled targets may not add up to more than the local maximum; nothing moves room between offerings; Linux goes first only when the owner shrinks the limit (R4).
- **Per offering**: desired state, drain and its confirmation, back-off, holds, readiness. **Per host**: contact, reconciliation and the launch gate, the Mac's own architecture, the two owner limits (R4, R12).
- **A VM is ours only if our ledger says we made it and the server knows the runner** (R11). The base image is on a keep-list.
- **Nothing is fetched or installed unasked.** The image setting can only name a local VM (R6).
- **Migration 5** rebuilds `capacity` with the offering in its key, tags every existing runner `linux`, and creates the macOS row not started. An upgrade starts nothing.

## What this changes in 002, 003 and 004

Listed in full in [research.md](./research.md) R17. In short: 002's single fixed offering and its two-minute ticket (macOS gets ten); 003's one pool per host, its always-accepted Start and Resume (now refused on over-allocation), its local maximum bounding one target (now the sum) and its snapshot's `capacity` object; 004's container-only ownership mark, its hold kinds and its host-level `retry` path. The old API paths stay as aliases for the Linux offering.

## Risks and how they are handled

| Risk | Handling |
| --- | --- |
| Nothing about Tart has been run by this project | The gate (R3) is the first live work and blocks every macOS-specific task. Its sixteen items start PENDING. NO-GO has a named next candidate and never the owner's session |
| **Softnet still lets a job reach services the Mac binds on all interfaces (gateway address)** | Stated as open (R9). G-11 measures it; three outcomes each have a named response; default NAT is never used silently. If it cannot be closed, the decision is the user's, with FR-030 quoted |
| Tart's licence changes again, or this use is judged not permitted | The licence is recorded with file and revision (R1); G-03 requires a named person's statement on the day. Running Man does not redistribute Tart. Re-read at each Running Man release that raises the minimum Tart version |
| Apple's limit on macOS guests is not two, or the licence reading is wrong | Recorded as assumptions; G-13 measures the limit; the detector keys on Tart's error text rather than on the number |
| `tart exec -i` does not carry standard input intact, or something logs it | G-09. Named alternative (vsock) returns to the user; argv and shared folders are never alternatives |
| The runner does not honour `ACTIONS_RUNNER_INPUT_JITCONFIG` | Shared with 002 (R0). G-10 and 002's live validation settle it; a fix lands in both paths |
| A guest takes longer than 5 minutes to be usable on this Mac | G-07 sets the bounds before any code depends on them; SC-003 is marked provisional in the spec |
| A worker restart kills running macOS jobs | `tart run` is detached; G-14 measures; if jobs die they are reported interrupted (FR-038), and the guide says so |
| 003 and 004 are not implemented; this design extends their tables and functions | T001–T002 stop the work otherwise. Every reliance cites a document section |
| The public guest image has a default password, SSH and Rosetta | Accepted for a trusted pilot and listed in `SECURITY.md`; the Mach-O check stops a translated runner; a hardened image is a filed issue (R18) |
| Softnet's SUID step is refused by the Mac owner | The macOS offering stays not ready with that reason; Linux is unaffected; no weaker mode exists |
| Tart prunes the owner's cached images while Running Man clones | `TART_NO_AUTO_PRUNE=1` on every call; verified at G-05 |
| The ledger is lost and real leftovers become "unrecognised" | Intended — fails closed; shown with the manual command; `cleanup` cannot remove what the ledger does not list |
| The image fingerprint is mistaken for a content digest | Named "fingerprint" everywhere, described as what it is (R6); a real digest is a filed issue |
| The API and snapshot changes break an open dashboard tab or a script | Old paths and `capacity` alias kept for one release |
| A macOS guest starves the owner's Mac | macOS maximum defaults to 1 and is set only on the Mac; readiness thresholds from G-06; guest resources are the image's defaults |
| Live acceptance cannot run in CI | Deterministic integration tests with fakes + a written procedure + evidence rows that start PENDING |

## Complexity Tracking

No constitution violations to justify.
