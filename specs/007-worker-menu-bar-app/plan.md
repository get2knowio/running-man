# Implementation Plan: Turn the Worker into a Menu Bar App

**Branch**: `claude/worker-app-rust` (feature directory `007-worker-menu-bar-app`) | **Date**: 2026-12-26 | **Spec**: [spec.md](./spec.md)

## Summary

The Mac worker becomes two native programs shipped in one app. The **engine** is the command-line program `running-man-worker`, rewritten in Rust: it keeps the name, every command and exit code, every state file, the Keychain item, the launchd label and the run lock of 0.4.0, so a paired machine upgrades in place and can go back. The **interface** is a separate menu-bar program — a native status item and menu (`tray-icon`), and a small `egui` window — that shows what the engine publishes over a per-user local socket and acts only through the engine. The engine never depends on the interface.

Behaviour is preserved by three instruments rather than by reading code side by side: a **behaviour inventory** of 158 rows built from the old worker's code and tests ([behaviour-inventory.md](./behaviour-inventory.md)), each of which must gain a test in the new engine; **protocol fixtures and decision vectors** generated from the real server and the TypeScript functions and consumed by Rust tests ([contracts/protocol-fixtures.md](./contracts/protocol-fixtures.md)); and an **end-to-end suite** running the real server against the real engine with a stand-in container engine, on Linux.

The server changes in four small, additive ways: it learns that a machine's owner has paused it, plans as for a drain without touching the saved state, returns a short summary of the pool with each poll answer, and shows one line on the dashboard.

**Nothing about macOS has been observed for this design.** It was specified and planned on Linux with no Mac and no display. The plan therefore begins with a **gate**: a short evaluation on a real Mac of the interface libraries as a menu bar app and of every macOS assumption the design rests on — above all that the new engine can read the existing Keychain item without a question, and that old and new workers exclude each other. No task that depends on a gate item starts before that item has a recorded decision ([evidence/library-evaluation.md](./evidence/library-evaluation.md)).

**Dependencies that are not proven or built**: 002–004 are released as 0.4.0 with live validation largely pending (three recovery checks reported; sleep checks never run), so parity is established by running each check with the old worker and the new on the same Mac. 005 (macOS jobs) is designed and not built; this feature is recommended to come first (see "Ordering relative to 005").

**What the owner must supply**: an Apple Developer Program membership (99 USD a year), a Developer ID Application certificate and a notarization API key, as repository secrets ([contracts/packaging.md](./contracts/packaging.md) §6). Without them the release is built and marked unsigned, and nobody is told to weaken macOS security.

## Technical Context

**Language/Version**: New: Rust (stable, pinned in `app/rust-toolchain.toml`; 1.97.0 was used for the spikes), edition 2024, for the engine, the command line and the interface. Unchanged: TypeScript 5 on Bun 1.x (server, shared, the old worker, scripts); React 19 + Vite (frontend).

**Primary Dependencies** (versions as resolved 2026-12-26; research R2, R7, R9):

- Engine and command line: `tokio` 1 (current-thread runtime, `time`, `process`, `signal`, `net`, `io-util`), `reqwest` 0.13 (`rustls-no-provider`, `json`; no default features) with `rustls` 0.23 + `ring`, `serde` / `serde_json`, `clap` 4, `rusqlite` 0.44 (`bundled`; for the run lock only), `interprocess` 2 (local socket), `sha2`, `base64`, `regex`.
- Interface: `eframe` / `egui` 0.38 (`glow`, `accesskit`, `default_fonts`), `tray-icon` 0.29 (with `muda` 0.22), `serde_json`, `interprocess`. Fallback for the status item: `objc2` 0.6 / `objc2-app-kit` 0.3.
- On the Mac, programs that ship with macOS are invoked, as today: `/usr/bin/security`, `/bin/launchctl`, `/usr/bin/id`, `sysctl`, `uname`, `ioreg`, `hostname`, `sw_vers`; and `docker`.
- Server and frontend: no new dependency.

**Storage**: Machine — every 0.4.0 file unchanged in place and format; new files `pause.json`, `outcomes.json`, `previous-worker.json`, `summary.json`, the socket `engine.sock`; one added key in `isolation.json` ([data-model.md](./data-model.md) §1). Server — the existing SQLite file; one migration (next free number: 5 before 005, 6 after) adding `hosts.paused_at`.

**Testing**: `cargo test` (unit and integration; tokio's paused clock; a recording `CommandRunner`; fakes for the five platform interfaces; no real sleeping, no retries as fixes); `cargo clippy -D warnings`; `cargo fmt --check`. `bun test` gains: fixture and vector generators with `--check`, the inventory check, the platform-boundary check, the documentation check, the pause integration suite, and `tests/e2e-engine/` (real server + real engine binary + stand-in `docker`). Vitest for the two frontend lines. Dependencies are injected everywhere, as in the old worker; no module mocking.

**Target Platform**: Engine and interface — macOS on Apple Silicon (`aarch64-apple-darwin`), the only supported target. Built and unit-tested, not supported: Windows (`x86_64-pc-windows-msvc`). The engine and the test kit also build on Linux, for CI and the end-to-end suite only. Server — unchanged. Job runners — `linux/arm64` containers, unchanged.

**Project Type**: Web service + SPA + (new) a Cargo workspace for the native worker app, in one repository. The old TypeScript worker stays beside it until removal.

**Performance Goals**: local changes on the menu bar item ≤ 15 s, server-side changes ≤ 30 s (FR-017); interface current ≤ 5 s after start (US4); limit on the dashboard ≤ 30 s (SC-003); idle app < 1 % of one core (SC-012, a target the gate replaces with a measurement); `run` ends ≤ 5 s after a stop when no runner is active (inventory Δ2); take-over ≤ 5 min, rollback ≤ 2 min (SC-001, SC-015).

**Constraints**: the server never touches a container engine; long-lived GitHub credentials never leave the server; a launch configuration is never stored, logged or placed on a command line — it exists in one HTTP response and one child's environment — and neither it nor the host token ever crosses the local socket or reaches the interface; architecture is established by measurement; no dependency on Hola; the interface must not be able to disturb a job; no file the old worker reads changes format while the old worker is supported; no instruction anywhere to weaken macOS security; no update mechanism; `cfg(target_os)` only behind the platform interfaces.

**Scale/Scope**: 1 operator, 1 repository, 1 paired machine, 1 pool, 1–8 concurrent runners. About 2,500 lines of non-test TypeScript under `worker/` (test support included) to re-express; 158 inventory rows; one new local protocol; 4 additive server changes; 3 CI jobs added.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

`.specify/memory/constitution.md` is still the unfilled Spec Kit template, so the project has ratified no principles and there are no gates to evaluate. **Result: PASS (vacuous)**, before and after design. The hard rules of `CLAUDE.md`, which 002–004 treat as gates, are treated the same way here:

| Rule | How this design meets it |
| --- | --- |
| No built-in dependency on Hola | FR-001. Nothing in the app, its packaging, CI or documents names or needs Hola |
| The server never talks to a container engine | Unchanged. The server's four additions are a column, a planner input, a summary and a dashboard line. Only the engine on the machine runs `docker` |
| Long-lived GitHub credentials stay on the server | Unchanged. The Apple signing credentials are release secrets of the project, used only by the release job; they never reach the server, the engine or the app |
| The JIT config is never stored, logged, or put on a command line | Inventory B-087, B-090, B-220. It is a non-serialisable, non-printable type in the engine, set only in the child's environment. It cannot reach `outcomes.json`, the journal, the socket or a snapshot: the types have no field for it and tests scan each sink (FR-047). The pairing code gains a way *off* the command line (`--token-stdin`) |
| Architecture by measurement, never labels or names | Unchanged: the engine measures and the server evaluates, with the verdict held equal by shared vectors. "Busy" on the menu bar is a measurement on the machine (`docker top`), not a label (R17). Windows is refused, not assumed |
| Deferred work becomes GitHub issues, never inline TODOs | Research R22 lists 14; task T137 files them. None is filed by this plan |
| `specs/001-runner-management-ui/` is historical only | Not used |

Re-check after design: no violation introduced. The one place that needs care is the Keychain (R8): the design keeps `/usr/bin/security` precisely so that the credential's handling does not change.

## Project Structure

### Documentation (this feature)

```text
specs/007-worker-menu-bar-app/
├── spec.md
├── plan.md                  # this file
├── research.md              # R0–R24, each fact primary / secondary / unverified
├── data-model.md            # files old and new, snapshot, indicator, server column
├── behaviour-inventory.md   # 158 behaviours of the 0.4.0 worker, old test → new test
├── quickstart.md            # A automated · B evaluation gate · C live qualification
├── contracts/
│   ├── engine-ipc.md        # interface ↔ engine
│   ├── worker-cli.md        # unchanged commands, additions, table of differences
│   ├── worker-api.md        # the additive protocol changes (pause, summary)
│   ├── platform-interface.md# the five OS interfaces and the boundary rule
│   ├── protocol-fixtures.md # fixtures, vectors, constants, end-to-end suite
│   └── packaging.md         # bundle, signing, notarization, CI, owner's checklist
├── checklists/requirements.md
├── evidence/
│   ├── README.md
│   ├── library-evaluation.md    # the gate — every item PENDING
│   ├── qualification-report.md  # every live row PENDING
│   └── spike-measurements.md    # what was measured on Linux while planning
└── tasks.md                 # /speckit-tasks
```

### Source Code (repository root)

```text
app/                                   # NEW: the Cargo workspace
├── Cargo.toml                         # [workspace]; default-members exclude rm-app
├── Cargo.lock
├── rust-toolchain.toml
├── crates/
│   ├── rm-protocol/                   # no I/O: wire types, parsers, verification, isolation judgement,
│   │   ├── src/                       #   scrubber, back-off, labels, pairing token, indicator, snapshot types
│   │   └── tests/                     #   fixtures.rs, vectors.rs, constants.rs, version.rs
│   ├── rm-platform/                   # the five interfaces + fs/lock/socket
│   │   └── src/{lib.rs, macos/, windows/, other/, wake.rs, fs.rs}
│   ├── rm-engine/                     # everything the old worker's loop does
│   │   └── src/{exec.rs, docker.rs, facts.rs, isolation.rs, client.rs, state.rs, credential.rs,
│   │            journal.rs, limits.rs, pause.rs, outcomes.rs, launch.rs, run.rs, reconcile.rs,
│   │            preflight.rs, busy.rs, cleanup.rs, log.rs, ipc.rs, snapshot.rs}
│   ├── rm-cli/                        # bin `running-man-worker`: arguments, output, exit codes,
│   │   └── src/{main.rs, commands/…}  #   service, migrate, rollback
│   ├── rm-app/                        # bin `Running Man`: the interface
│   │   └── src/{main.rs, client.rs, menu.rs, tray/, window/, actions.rs, glyphs.rs}
│   └── rm-testing/                    # fakes (FakeMac, clocks, platform fakes), bin `fake-docker`, fake host tools
├── packaging/
│   ├── Info.plist.in
│   ├── bundle.sh
│   ├── sign-and-notarize.sh
│   └── AppIcon.icns
└── spikes/evaluation/                 # the gate's throw-away app; deleted by T011 once the gate is recorded

protocol/                              # NEW: generated, committed, checked for staleness
├── README.md
├── constants.json
├── worker-v1/*.json
└── vectors/*.json

scripts/
├── protocol-fixtures.ts               # NEW: record exchanges from the in-process server; --check
├── protocol-vectors.ts                # NEW: compute expected values from the TS functions; --check
├── check-inventory.ts                 # NEW: every B-nnn has a marker in app/ or is a documented change
├── check-platform-boundary.ts         # NEW
├── check-docs.ts                      # NEW: no security-weakening instruction
└── scan-evidence.ts                   # unchanged

shared/
├── protocol.ts                        # + paused (poll, reconcile), pauseAcknowledged, summary, declined: local_pause
├── capacity.ts                        # + PlanInput.hostPaused, hold reason host_paused
└── snapshot.ts                        # + HostView.pausedAt

src/
├── db/schema.ts                       # + migration: hosts.paused_at
├── db/hosts.ts                        # + pausedAt, setHostPaused
├── routes/worker.ts                   # poll / reconcile: record pause, answer at once on a changed pause or limit,
│                                      #   add pauseAcknowledged + summary; events: local_pause
├── core/dispatch.ts, capacity.ts      # pass hostPaused to the planner; local_pause is no failure
├── core/summary.ts                    # NEW: PoolSummary for one host
└── core/snapshot.ts                   # + pausedAt

frontend/src/components/
├── HostCard.tsx                       # + "Paused on the Mac by its owner since …"
└── CapacityCard.tsx                   # + reason line for host_paused

tests/
├── integration/pause.test.ts          # NEW
├── integration/upgrade.test.ts        # + 0.4.0 worker against the new server; new answer parsed by the old parser
├── protocol-fixtures.test.ts          # NEW: runs both generators with --check; request fixtures through the server's parsers
├── e2e-engine/                        # NEW: real server + real engine + fake-docker
└── deploy.test.ts                     # + workflow assertions for the mac / windows / engine jobs

worker/                                # UNCHANGED and still released, until deferred issue D-4
docs/
├── mac-worker.md                      # rewritten: the app, take-over, rollback, command line; quarantine line removed
├── releasing.md                       # + Mac app, signing prerequisites, unsigned state
└── qualification.md                   # + pointer to this feature's quickstart

.github/workflows/
├── test.yml                           # + engine, windows, macos jobs; new checks in the existing job
└── publish.yml                        # + mac job (sign / notarize / staple or UNSIGNED), SHA256SUMS
```

**Structure Decision**: a Cargo workspace under `app/`, beside the untouched `worker/`. Crate boundaries follow the two rules that must be enforceable by the compiler or a grep: `rm-protocol` has no I/O (so its functions can be held to the shared vectors), and operating-system-specific code lives only in `rm-platform` and `rm-app/src/tray/`. `rm-engine`'s modules mirror the old worker's files one to one (`worker/loop.ts` → `run.rs` + `launch.rs` + `reconcile.rs` + `preflight.rs`), so each inventory row has an obvious home and 005's worker design can be re-pointed mechanically. `rm-app` is excluded from the workspace's default members so that `cargo test` on Linux does not need a desktop toolkit. The version of record stays `package.json`; the workspace version is asserted equal.

## Design Notes

**One process or two** (FR-008; research R1): **two**. The engine is the login service and the command line; the interface is a separate program. Reasons: failure independence by construction rather than by care — the interface carries a windowing library, a renderer, an accessibility bridge and AppKit's main-thread rules, and a crash or a stuck main thread there must not be able to stop the loop; the only supervision this project has seen work live (004 Q-14: launchd restart, `AbandonProcessGroup`, adoption) is kept exactly; the engine links no GUI code and so runs with no graphical session; "quit the menu bar item" and "stop the worker" become two honest actions; and every command has one implementation. Cost: a local protocol, which is small because lifecycle actions go through the command line instead.

**The interface holds nothing.** It renders `Snapshot`s. The indicator is computed in the engine by one pure function (`rm_protocol::indicator`), so the menu, the window and `status` cannot disagree. With no engine, the interface runs `status --json` and shows *worker not running*.

**The engine's loop** is the old worker's, re-expressed on a current-thread tokio runtime: one task for the poll loop, one per launch or adopted container, one for checks, one for the socket, one for the wake source; every wait is a `select` with the stop signal and the wake signal, which is how inventory B-119, B-137 and Δ2 are met by structure rather than by timeouts. Every external command goes through one `CommandRunner` trait (argv, optional environment additions, optional standard input, cancellation) — the seam the tests record, and the place the allowlist is enforced.

**Secrets are types.** `HostToken` and `JitConfig` are newtypes with redacting `Debug` / `Display`, no `Serialize`, and no `Clone` for `JitConfig`; it is moved into the one `docker run` call. A serialised snapshot, journal entry, outcome or log line cannot contain one without a deliberate, greppable conversion.

**Pause** (research R16): local file → enforced in `begin()` before any claim → reported in every poll and reconcile → the server plans as for a drain and acknowledges. Against a server that never acknowledges, `pause` is refused. A changed pause or limit cuts the held poll short and the server answers such a poll at once, which is what makes FR-026's "confirmed" and SC-003's 30 s prompt.

**Upgrade and the way back** (research R15, R8, R9): identical files, identical Keychain commands, identical lock, identical launchd label; new data only in new files. `migrate` and `rollback` are symmetric, refuse while a job runs unless forced, and are tested in three layers (recording command runner; old-from-source and new-binary alternating on one state directory; live).

**Command line** (FR-040–042): unchanged commands and exit codes; six additions; sixteen listed differences ([contracts/worker-cli.md](./contracts/worker-cli.md) §3), enforced by a cross-language parity test over every command that needs neither server nor Mac.

**Libraries** (research R2–R5): `egui` for the window; `tray-icon`, which on macOS *is* a native `NSStatusItem` with a native `NSMenu`, for the menu bar part — so the prompt's fallback is already the first choice for the menu, and the remaining fallback (drop the wrapper, use `objc2` directly) hides behind the `Tray` trait. Chosen from source reading and type-checking only; confirmed or changed by the gate.

**Fixtures** (research R13): recorded exchanges and computed vectors, both generated by Bun from the real server and the real functions and checked for staleness; Rust consumes them. No schema language, no new server dependency.

### Ordering relative to 005 (macOS jobs)

**Recommendation: build this feature first; then build 005's worker half in Rust.** 005 is unbuilt and has its own unmet gates, so nothing is discarded; the inventory is at its smallest (0.4.0, frozen); implementing Tart support in TypeScript first would mean writing, testing and live-qualifying virtual-machine jobs twice; and 005's server half (offerings, planner, dashboard) is independent of the worker's language and can proceed in parallel. The cost is that 005 waits for this feature's qualification.

The design works in either order: the inventory is the porting contract and gains a section if 005 lands first; the fixture recorder picks up any new message from the server by itself; the launch path sits behind one internal trait with one implementation; `limits.json` is rewritten preserving unknown keys; runner entries carry a `kind`; the server migration takes the next free number. Deferred issue D-9 re-points 005's worker tasks.

### The related open issues

| Issue | Disposition |
| --- | --- |
| #28 signing, notarization, checksums | Resolved for the new worker when the owner supplies the credentials; until then carried, with the unsigned state explicit and the quarantine workaround removed from the guide |
| #39 pin Bun / show it in `--version` | Moot for the new worker (pinned Rust toolchain; `--version` prints commit, toolchain, target). Carried, narrowed to the server and the old worker (D-11) |
| #34 flaky worker test | Not fixed here; lives and dies with the old worker (D-4). The new engine's tests use a paused clock |
| #36 shutdown delayed by an in-flight docker command | Resolved in the new engine (Δ2) |
| #37 re-measure isolation when the engine changes | Resolved (Δ3) |
| #38 sweep probe networks at start | Resolved (Δ4) |

The issues were not read on GitHub; this rests on their titles and the code (research R21). T137 checks each against its text before anything is closed.

## What this changes in 002–004

See research R23. In short: the worker is still one executable with the same command line, now with a second program beside it; the machine additionally reports a pause; the poll answer may carry a summary; three small behaviours are corrected (Δ2–Δ4); signing moves into scope; the quarantine instruction is removed. Nothing in `specs/002-*` to `specs/004-*` is edited.

## Risks and how they are handled

| Risk | Handling |
| --- | --- |
| The new engine is asked a Keychain question on reading the existing item — the upgrade stops being silent, possibly with nobody at the screen | Read through `/usr/bin/security` exactly as 0.4.0 does (R8). Gate item E-09 in three contexts before any credential code is written. If it fails: stop and redesign (FR-054) — candidates are an explicit, attended migration step in the take-over |
| Old and new workers both run (two engines fighting over containers) | The same SQLite lock (measured to interoperate on Linux, R9) **and** the same launchd label. Gate E-10; e2e `exclusion`; live L-08 |
| egui / tray-icon misbehave as an accessory app (Dock icon, focus, idle spin, sleep) | Gate E-01 to E-08 before any interface task. Fallbacks behind traits: native status item; `wgpu` renderer. The P1 stories other than US3 do not need the interface at all |
| egui's accessibility is not good enough | The menu bar item and menu are native. Window limits are recorded (D-10); every window function exists on the command line |
| A behaviour of the old worker is lost in translation | Inventory with a CI check on markers; shared vectors for every pure decision; recorded fixtures; the stand-in `docker` refuses any argv not on the allowlist; cross-language parity for the command line; A/B live parity |
| The inventory itself missed a behaviour | It was built from code, not from specs, and includes untested behaviours; the A/B live run and the "differences found" table catch the rest; the old worker stays until qualified |
| Fixtures drift from the server | `--check` in CI regenerates from the running server; request fixtures are also fed to the server's parsers |
| Regular expressions behave differently in the two languages | Vectors for every pattern, including look-alikes; hand-written rule in Rust where the syntax differs |
| There is almost no live baseline to compare with | Each parity check is run with old and new on the same Mac; rows never passed live by the old worker are named |
| Sleep is never tested live (the operator declined in 004) | Stated in the report's summary; the clock comparison is a direct port with the same tests; gate E-12 needs only a two-minute sleep of an idle Mac |
| No signing credentials at release | The unsigned state is designed, tested and labelled; two supported ways to use it; L-12 recorded as blocked; the feature can be "qualified, unsigned" |
| macOS CI minutes cost money on a private repository | The macOS job runs only for changes under `app/`, on `main` and on releases; the engine's logic is tested on Linux. Standard-runner price not verified (R18) |
| Cross-compiling for macOS or Windows from Linux is not possible with the chosen TLS stack | Not needed: each target is built on its own runner. Recorded so nobody tries |
| The app is moved or run from the disk image after start at login was set | Stable-location rule refuses; `service status` names the missing program (edge case in the spec); gate E-13 |
| Pause produces a hold or lowers the saved capacity | `local_pause` is not a failure; the planner input never writes `capacity`; refused against servers that do not acknowledge; eight-combination tests on both sides |
| A stuck or hostile local client stalls the engine | Bounded queues, 30 s read timeout, peer check, size limit, four connections; the engine never awaits a client |
| Two languages for one protocol from now on | That is the price of the request; fixtures, vectors and the end-to-end suite are what make it bearable. Removing the old worker (D-4) leaves TypeScript only on the server side of the protocol |
| The rewrite takes long and 005 waits | Phases are ordered so that the headless engine with full parity (Phases 3–4) is useful by itself: it can replace the old worker's binary before any interface exists |

## Complexity Tracking

No constitution violations to justify. Three choices add weight and are deliberate:

| Choice | Why | Simpler alternative rejected because |
| --- | --- | --- |
| Two processes and a local protocol | FR-006, FR-007 by construction | One process cannot guarantee that a GUI fault spares the loop, and changes who supervises the engine |
| Bundled SQLite in the engine for one lock | It is the lock the installed old worker already honours | An ordinary file lock was measured **not** to exclude the old worker |
| Keeping the old worker, take-over and rollback for a while | The owner asked for a tested way back; there is no live baseline | Replacing in one step would leave no recovery if a missed behaviour shows up on the only Mac that runs this |

## Corrections after the first slice (engine and command line)

What the implementation found that the design above says differently. The design text is left as written; these lines win.

- **The end-to-end suite needs arm64.** The engine reports the architecture it was built for (it is measured, never set), so on an x64 runner the real server refuses it (`worker_translated`). CI therefore runs the `engine` job on `ubuntu-latest` *and* `ubuntu-24.04-arm`: the first shows the refusal, the second runs a job to completion. Research R14's "runs on the ordinary Linux CI runner" holds only for the refusal.
- **Stand-in tools.** There is no `fake-docker` binary. `tests/e2e-engine/stand-in.ts` hands each `docker` / `sysctl` / … call (argv, standard input, added environment) to the TypeScript `FakeMac` in the test process — the fake the old worker's tests use. It does not yet refuse unknown argv.
- **`CommandRunner` is in `rm-platform`** (`exec.rs`), because the macOS credential store and login item run commands; `rm-engine` re-exports it.
- **No `interprocess`, no `clap`.** The local channel is tokio's Unix socket behind `rm-platform`; arguments are read by a small parser that reproduces Node's `parseArgs` errors, which the old worker's output depends on.
- **TLS** uses rustls with the `ring` provider.
- **The agent's `PATH`** keeps `/usr/local/bin`, as 0.4.0 writes it (contracts/worker-cli.md leaves it out).
- **Vector files** are arrays of `{function, source, cases}`; the worker's timing constants are read from its source by `scripts/protocol-vectors.ts` rather than exported, so `worker/` is unchanged.
- **Exchange fixtures** are checked on the engine side in `rm-engine/tests/fixtures.rs` (requests and answers in one test), not in `rm-protocol/tests/fixtures.rs` and `rm-engine/tests/requests.rs`.
- **One behaviour differs on purpose beyond Δ1–Δ5**: a kept (adopted) container whose wait failed and which is gone *after this engine itself stopped it* is reported with exit 137, not `null`.
- **Windows job**: builds the workspace and tests `rm-protocol` only, until the engine's tests have been run there.
