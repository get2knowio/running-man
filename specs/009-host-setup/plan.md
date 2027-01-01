# Implementation Plan: Add and Update a Runner Host with One Command

**Branch**: `claude/modest-rubin-z0lev0` (feature directory `009-host-setup`) | **Date**: 2026-12-27 | **Spec**: [spec.md](./spec.md)

## Summary

Adding a host becomes one pasted line, keeping it current becomes one click, and taking it away becomes one command. The line the dashboard shows fetches a short script from the project's GitHub release for the server's version, checks it against a checksum the server states, and runs it; the script measures the machine, fetches the matching worker, checks it against the release's checksums, runs it once, and hands over to the worker's own `setup`, which creates a service account (Linux), installs the worker in a layout that can be switched and switched back, checks the engine as that account, pairs with the single-use code read from standard input, sets limits proposed from what it measured, and installs and starts a service that returns after a reboot. `remove` undoes it in order. `update` — typed on the host, or instructed by the server with nothing but a version — stages, verifies, self-tests, waits until the host holds no runner, switches, and is put back by the previous program if the new one does not confirm.

The steps, their order, their results and every refusal are **one contract** ([contracts/host-lifecycle.md](./contracts/host-lifecycle.md)) with machine-readable vectors, followed by the command line now and by the Rust worker app later.

**Three increments, each of which ships.**

| | A — one command to add, repair, remove | B — update from the dashboard | C — per-host defaults and the fleet |
| --- | --- | --- | --- |
| Release / migration | 0.8.0 / none | the release after 0.9.0 / **11** (as built; 10 went to feature 012 with 0.9.0) | the one after / 12 (pencilled) |
| Stories | US1–US5, US10 (A rows) | US6, US7, US10 (B rows) | US8, US9, US10 (C rows) |
| Requirements | FR-007 to FR-060 | FR-061 to FR-079 | FR-080 to FR-097 |
| Tasks | Phases 1–8 | Phases 9–12 | Phases 13–16 |
| Server | `PairingOffer.setup`; `hello`; `leave`; the release's checksums in the image | update orchestration, runs, the hold, routes, snapshot | image per host; settings requests; resources; attention |
| Worker | script; `setup`, `remove`, `update` (local, with an expected checksum); managed service on Linux; layout and guard; proposal applied locally; install report | acts on the `update` instruction (moved here by the second round) | resource report; `configure`; `remote-settings` |
| Dashboard | the pairing dialog; removal help | versions, update one and all, outcomes, reasons | fleet table; limits and image forms; pairing extras |
| Acceptance | [report A](./evidence/acceptance-report-a.md): a fresh Linux x64 machine and a Mac | [report B](./evidence/acceptance-report-b.md): a busy host updated; a roll-back; all hosts | [report C](./evidence/acceptance-report-c.md): limits, image, table |

Everything else of the owner's prompt is unchanged behaviour that must stay true per host: capacity, recovery, hold, drain, revoke.

## Technical Context

**Language/Version**: TypeScript 5 on Bun 1.x (server, shared, worker); React 19 + Vite (frontend) — unchanged. **New**: one POSIX `sh` script (`scripts/install.sh`), under 250 lines.

**Primary Dependencies**: Hono 4, `@octokit/rest` 22, `bun:sqlite`; frontend: react-router 7, Tailwind 4. **No new runtime dependency.** The release workflow gains one action (`actions/attest-build-provenance`) and GitHub's artifact actions to hand the checksum file to the image job.

**Storage**: the SQLite file under `DATA_DIR`. A: no migration. B: migration 11 (as built; pencilled as 10, which feature 012 took) — two columns on `hosts`, tables `host_updates` and `update_runs`. C: migration 11 (pencilled) — four columns on `hosts`, two on `pairing_codes`, table `host_settings_requests` ([data-model.md](./data-model.md)). On a host: `install.json`, `update.json`, `pulled-images.json`, `remote-settings.json`, and the program kept per version with two links.

**Testing**: `bun test` (server, shared, worker, integration, and the script run under `sh` against stand-in programs); Vitest + Testing Library (frontend); `bun tsc --noEmit`; oxlint; `bun scripts/scan-evidence.ts specs/*/evidence`; the lifecycle vectors in `protocol/host-lifecycle/` checked for staleness. Dependencies injected (`GitHubPort`, `Clock`, the worker's `CommandRunner`, a `ReleaseSource` for downloads, a `ServiceManager`); no `mock.module`. Nothing needs a real GitHub, release, engine, `systemd` or `launchd`; what does is in [quickstart.md](./quickstart.md) sections B to D.

**Target Platform**: Server — Linux container, `linux/amd64` and `linux/arm64`, unchanged. Worker — macOS on Apple Silicon; Linux x64 (two builds since 0.6.1, with and without AVX2, chosen by measurement) and Linux ARM64, with `systemd` and the GNU C library. Job runners — unchanged.

**Project Type**: Web service + SPA + companion CLI in one repository (unchanged), plus one release-asset script.

**Performance Goals**: a fresh host serving within 5 minutes of the paste, image download apart (SC-001); back within 3 minutes of a reboot (SC-003); roll-back within 5 minutes (SC-009, SC-015); an idle host updated in under 3 minutes (SC-017); a settings change in force within 30 seconds (SC-020). The control tick stays 5 s; an update adds one row lookup per host per tick.

**Constraints**: the server serves no executable and sends a host nothing but a version and a checksum; the release location is fixed in the worker; a host fetches only from the project's release and only what matches the release's checksums and the server's; the pairing code is never an argument and the credential never leaves the worker's store; nothing starts an update but a signed-in operator's confirmed request; an update or a removal never ends a job unasked; every refusal before pairing leaves the machine as it was; a second run changes nothing; a 0.6.0 worker keeps working against every server of this feature; operating system and architecture are measured, never taken from the dialog's choice; no hosting platform is named in the product.

**Scale/Scope**: 1 operator, 1 connected repository; up to 16 hosts (008's tested ceiling), each up to 8 runners; one update in flight per host, one run at a time; two versions kept per host.

## Constitution Check

`.specify/memory/constitution.md` is the unfilled template; the hard rules of `CLAUDE.md` are checked instead, as in 002–008.

| Hard rule | How this design keeps it |
| --- | --- |
| No built-in dependency on Hola; standalone Dockerized app | Nothing here knows a platform. Release assets come from the project's GitHub release; the base address is a constant with a host-side override. A test greps the product for platform names, as since 008. |
| The server never talks to a container engine. Only workers run Docker | Unchanged. Setup's engine checks, the proposal's measurement and removal's clean-up are all done by the worker on the host. The server gains no engine code; the existing test that the server's source builds no engine command stays. |
| Long-lived GitHub credentials stay on the server; the JIT config is never stored, logged or on a command line | The launch path is untouched. `leave` makes the *server* remove registrations, as Unpair does. This feature additionally takes the **pairing code** off the command line (it was on one) and holds the host credential to the same rule; a test records every argument vector and environment of every new command. |
| Architecture is established by measurement, never from labels or names | The dialog's "Linux or macOS" chooses only the command's text; the script and the worker measure (`uname`, `sysctl`, `/proc/cpuinfo`, the engine). The asset is chosen from the measurement. The processor level is read from flags, not from a model list. The fleet table shows the measured architecture. |
| Deferred work becomes GitHub issues, never inline TODOs | [research.md](./research.md) R13 lists them; tasks.md ends with them; a task forbids `TODO` in source. |
| `specs/001-runner-management-ui/` is historical reference only | Not used. |

The working rule of 002–008 continues: every functional requirement that can be tested without live systems gets an automated test; everything else is a row in an acceptance report that starts **LIVE VALIDATION PENDING**.

## Project Structure

### Documentation (this feature)

```text
specs/009-host-setup/
├── spec.md
├── research.md
├── plan.md                      # this file
├── data-model.md
├── quickstart.md
├── tasks.md
├── contracts/
│   ├── host-lifecycle.md        # THE contract: steps, order, results, refusals (CLI and app)
│   ├── release-assets.md        # assets, the script, the command the dashboard shows
│   ├── worker-cli.md            # commands, files, the platform layer
│   ├── worker-api.md            # hello, leave, install report, update, configure
│   └── operator-api.md          # routes, snapshot, dashboard
├── evidence/
│   ├── README.md
│   ├── acceptance-report-a.md
│   ├── acceptance-report-b.md
│   └── acceptance-report-c.md
└── checklists/
    └── requirements.md
```

### Source Code (repository root)

```text
scripts/
├── install.sh                   # A  NEW: the setup script (release asset; copied into the image, never served)
├── install.test.ts              # A  NEW: the script under sh against stand-in programs
└── lifecycle-vectors.ts         # A  NEW: writes protocol/host-lifecycle/ from shared/lifecycle.ts; --check in CI

protocol/host-lifecycle/         # A  NEW: steps.json, reasons.json, constants.json, vectors/ (007's conventions)

shared/
├── lifecycle.ts                 # A  NEW: procedures, steps, results, reason codes and their sentences
├── proposal.ts                  # A  NEW: propose(), fitsMeasurement(), the constants
├── release.ts                   # A  NEW: asset names per measured machine, release URLs, version pattern
├── version.ts                   # A  compareVersions, MIN_SELF_UPDATING_WORKER
├── protocol.ts                  # A  install report, hello, leave, the update answer and events; C configure, resources used
└── snapshot.ts                  # A  PairingOffer.setup, settings.release; B worker.update, updateRun; C resources, proposal, runnerImage, attention

worker/
├── main.ts                      # A  setup, remove, update …, pair (prompt) and pair --code-stdin, a code as an argument refused; C remote-settings
├── lifecycle/
│   ├── report.ts                # A  NEW: the step reporter (plain lines and --json records)
│   ├── setup.ts                 # A  NEW: S6–S14, the undo list
│   ├── remove.ts                # A  NEW: X1–X9
│   ├── update.ts                # A  NEW: U1–U9, the guard, the self-test, roll-back
│   ├── layout.ts                # A  NEW: versions/, current, known-good, install.json; atomic switch
│   └── release.ts               # A  NEW: ReleaseSource — fetch and verify from the release or a directory
├── platform/
│   ├── index.ts                 # A  Platform gains privileges, accounts, programRoot, makeRunnable, cpuLevel
│   ├── linux.ts                 # A  systemd as a managed service; accounts; privileges; cpu flags
│   └── darwin.ts                # A  the launcher; codesign check
├── service.ts                   # A  split: launchd (as today, through the launcher) and systemd
├── service-systemd.ts           # A  NEW: the unit text; install, uninstall, start, stop, state, logs
├── loop.ts                      # A  the install report in each poll; recording pulled images; B acting on `update`; C `configure`, resources
├── client.ts                    # A  hello, leave, update events; C settings result
└── *.test.ts                    # beside each

src/
├── core/
│   ├── setup-command.ts         # A  NEW: the release manifest (release/SHA256SUMS), the command forms
│   ├── leave.ts                 # A  NEW: drain and unpair asked for by the host itself
│   ├── update.ts                # B  NEW: the state machine, ability, the hold, runs
│   ├── fleet.ts                 # C  NEW: attention list
│   ├── image.ts                 # C  NEW: effective image
│   ├── host-settings.ts         # C  NEW: requests and their outcome
│   ├── capacity.ts, dispatch.ts, reconciler.ts   # B  the launch gate reads the update hold; C the effective image
│   └── snapshot.ts, evidence.ts # A–C per contracts/operator-api.md
├── db/
│   ├── schema.ts                # B  migration 11 (as built); C the next
│   ├── updates.ts               # B  NEW
│   └── host-settings.ts         # C  NEW
└── routes/
    ├── api.ts                   # A  pairing; B update routes; C image, settings, pairing extras
    └── worker.ts                # A  hello, leave, install parsed; B update answers and events; C configure and result

frontend/src/components/
├── PairDialog.tsx               # A  kind, the command forms, the trust sentence; C extra labels, image
├── HostCard.tsx                 # A  removal help; B versions and update; C resources, limits, image
├── UpdateAllDialog.tsx          # B  NEW
├── UpdateRunBanner.tsx          # B  NEW
├── FleetTable.tsx               # C  NEW
└── HostSettingsForm.tsx         # C  NEW

tests/integration/
├── release.test.ts              # A  NEW: the workflow, the Dockerfile, the script's version line, nothing served
├── host-lifecycle.test.ts       # A  NEW: every vector against the command line
├── setup-e2e.test.ts            # A  NEW: script → setup → server, with stand-ins
├── update.test.ts               # B  NEW
├── fleet.test.ts                # C  NEW
└── upgrade.test.ts, security.test.ts, docs.test.ts   # extended

.github/workflows/               # A  release.yml: a draft; publish.yml: workers → image → assets → publish; five checksums, attestations
Dockerfile                       # A  COPY release/ (the checksum file; no script, no worker)
release/README.md                # A  NEW: what the workflow puts here
scripts/install.sh               # A  NEW: the setup script, a release asset
protocol/host-lifecycle/         # A  NEW: steps, reasons, constants, vectors
package.json                     # A  0.8.0
docs/                            # A  hosts.md, linux-worker.md, mac-worker.md, operator-guide.md, releasing.md, SECURITY.md; B, C as they land
```

**Structure Decision**: the existing layout, with the lifecycle gathered in `worker/lifecycle/` so that what the contract names is in one place, and its machine-readable form in `protocol/host-lifecycle/`, where feature 007 keeps what two languages must agree on.

## Design Notes

- **Who does which step.** The script does only what must happen before a trusted program exists on the machine (`S1`–`S5`). Everything after is the worker, so that the app can later do it without the script and so that it is tested in TypeScript rather than in shell.
- **One reporter.** Every step goes through `worker/lifecycle/report.ts`; a step cannot print without giving a result from the contract, and the vectors compare the records, not the prose.
- **The undo list is data.** Each step appends what it created; a refusal walks the list backwards. A repair starts with an empty list and so can never remove anything.
- **Rights are dropped per action, not held.** `setup --system` runs as the administrator and starts children as the service account for the engine check, the pairing and the hello. The pairing token goes to the pairing child on standard input and to nobody else.
- **Two pointers, not one.** `current` is what runs; `known-good` is what last reached the server. The guard is always the `known-good` program, so that deciding whether to go back never depends on the program in doubt.
- **The update hold is not a drain.** It closes the launch gate and withdraws idle runners through the paths a drain uses, and writes nothing to `capacity`; when it ends the operator's wishes apply again without anyone restoring them.
- **The server learns outcomes twice.** By the worker's event and, as a fallback, by the version in the next poll — so a lost event cannot leave an update "applying" for ever.
- **Limits have one store.** The host's files. Setup, the command line and the dashboard's `configure` all write there; the server shows what the host reports.
- **Sentences live with their codes** in `shared/lifecycle.ts`, so that the dashboard's "cannot update" reasons, the command line's refusals and the vectors use the same words.

## What this changes in earlier features

| Earlier | Change |
| --- | --- |
| 002 FR-012 (pairing command) | The token is no longer an argument in what the dashboard shows, and **`pair '<token>'` is refused** by a 0.8.0 worker without using the code (owner decision, 2026-12-27; spec Clarifications). The dialog of a server older than 0.8.0 still shows that line: with a 0.8.0 worker the operator runs `running-man-worker pair` and pastes only the code |
| 003 FR-012 ("the maximum is set on the Mac by its owner and by nothing else") | Still stored and enforced on the host. From increment C the dashboard may *ask* a host to change it, only where that host accepts it (`remote-settings`), which hosts paired before this feature do not until their owner says so |
| 004 (login service, `AbandonProcessGroup`) | The login item starts a launcher (guard, then the worker). Behaviour towards a dead worker's children unchanged |
| 0.5.1 (per-runner limits, hardening) | Unchanged store and enforcement; setup proposes values; hardening and the process limit stay host-only |
| 008 FR-021, FR-031 | The maximum: as 003 above. The runner image: one default, and a host may have its own; the default's change needs only its users drained |
| 008 FR-044 ("a documented way to run it as a service") | Replaced by a managed service on Linux; the documented unit stays in the guide's by-hand section, corrected |
| 008 R12 items 3 and 11 | Delivered here |
| 008 increment B (unbuilt) | Takes the next release and migration numbers; its `dashboard_max` and runner-limit columns are superseded by increment C's settings requests (issue, research R13) |
| 007 (draft, other branch) | Not edited. Gains, when it lands: the install report, `hello`, `leave`, the `update` and `configure` instructions, and the lifecycle vectors; its FR-069 is to be reworded on its own branch (owner, second round) |
| `tests/integration/docs.test.ts` | The four limits stay true and stay asserted; "installed on it" now means by the one command or by hand |

## Risks and how they are handled

| Risk | Handling |
| --- | --- |
| A service manager behaves differently from what was read (`ExecStartPre` on restart, `KillMode=process`, a relaunched login item, restart intervals) | Every such assumption is a row of report A or B; the guard has two independent triggers (count and clock) and the new worker a third; the unit's doubtful lines are named for removal |
| The measured choice between the two x64 builds is wrong for some processor, or the baseline build is not what Bun's documentation says | `S5` runs the verified program before anything is installed and `U4` before anything is switched; a finding row records the oldest processor tried |
| The cross-built macOS worker is not runnable as fetched | `S9` checks and signs ad hoc locally; refused with the reason otherwise; a finding row |
| An update strands a host | Self-test before the switch; roll-back three ways; two versions kept; "update all" one at a time and stopping at the first failure; `not_returned` shown with what to look at |
| A release is tampered with | The script and, through the checksum file, every worker are pinned by the server's image; releases are published complete so that they can be immutable; attestations published (research R2, R15) |
| Setup as the administrator does more than it says | The five privileged actions are a fixed list in `worker/platform/linux.ts`, each through the command runner; a test asserts that the list of commands run with rights equals it |
| Increment A is large | Its phases are ordered so that the release assets and the Linux service ship first and are useful by hand; a checkpoint after each |
| Numbers collide with 008-B, 005 or 007 | The first task of each increment stops if `main` is not where it expects |
| The dashboard's say over limits surprises a machine's owner | Off for every host paired before this feature; said at setup for new ones; one command turns it off |

## Complexity Tracking

| Addition | Why it is needed | Simpler alternative, and why not |
| --- | --- | --- |
| A shell script beside a TypeScript worker | Something must run before any trusted program is on the machine | Asking people to download and verify by hand is the hand work this feature removes |
| A layout with versions and two links | An update that can be put back when the new program cannot run at all | Overwriting the program in place cannot be undone by the program that was overwritten |
| A guard run by the previous program | The same | A health check inside the new worker cannot run if the new worker cannot |
| Two instructions (`prepare`, `apply`) instead of one | The host must not be held while it downloads, and must not switch until it holds nothing | One instruction either holds the host for the whole download or switches under a job |
| `protocol/host-lifecycle/` vectors | The owner's decision: one contract for two implementations in two languages | Prose alone lets them drift, as 007 found for the worker protocol |
| Settings requests kept on the server | The operator must see whether the host took their values | Sending and forgetting leaves a refused change looking applied |

## Revision of the second round (2026-12-27)

The owner's second-round decisions and what `main` changed (0.6.1, 0.6.2) are in [research.md](./research.md) R15. For the plan:

- **Numbers**: A is 0.8.0 with no migration; 010 has 0.7.0 and migration 9.
- **Frontend**: everything is built in the restyled look of 0.6.2 — compact; one short line where a decision is risky; the rest behind `More`. The pairing dialog shows the command for the kind chosen, the one risky fact for Linux (the service user controls the machine) on one line, and the trust sentence, the other forms and the by-hand way behind `More`. The removal help is a `More` in the opened host row.
- **Release**: `release.yml` creates a draft; `publish.yml` builds workers and checksums, then the image with the checksum file in it, then uploads and publishes. Attestations need no secret, only two permissions.
- **Server**: `src/core/setup-command.ts` reads `release/SHA256SUMS` once at start (`RELEASE_MANIFEST` names another path for a test or a deployment). `hello` states the checksums.
- **Worker**: `update --sha256`; `assetFor` measured at setup and again at update; `S2` tolerant of a user who may not use the engine; pairing only ever as the service account on Linux.
- **Moved to B**: acting on the `update` instruction (T045, T048 in part).
- **Tests of the script**: it is POSIX `sh` and is tested under the shell it declares, with `dash` (what `/bin/sh` is on Debian and Ubuntu) and with `bash --posix` where present; `shellcheck` where installed.
