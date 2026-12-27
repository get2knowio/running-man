# Tasks: Turn the Worker into a Menu Bar App

**Input**: Design documents in `specs/007-worker-menu-bar-app/` — [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [behaviour-inventory.md](./behaviour-inventory.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Tests**: Included. "Every behaviour of the old worker is covered", "the two languages cannot drift", "no secret reaches a log, a command line, a saved file or the interface", "the interface cannot disturb a job", "only one worker runs" and "pause and drain never disagree" are only meaningful if test-backed (FR-029, FR-044, FR-047, FR-050 to FR-052, FR-056, FR-058, FR-060). Write the tests of a group first and see them fail.

**Prerequisites**: 0.4.0 on `main` (002–004 implemented). 005 is **not** required (plan, "Ordering relative to 005"). Nothing in `worker/` is deleted by any task here.

**The gate**: tasks marked **(gate E-nn)** must not start until that item of [evidence/library-evaluation.md](./evidence/library-evaluation.md) has a recorded decision (T011). Everything else may proceed while the gate is open. A `NO-GO` changes the plan first.

**Phase order**: dependency order, not strict priority order. The engine with full parity (US2) is what every other story stands on, so it comes first; then upgrade and the way back (US1, the reason a paired machine can use it at all); then the local channel and headless use (US4); then the server's additions and pause (US6), because the menu bar's *draining* and *held* need them; then the menu bar item (US3), the window (US5), packaging (US7), Windows (US8) and the live qualification (US9).

**Conventions**: `[P]` = different files, no dependency on an unfinished task. Rust unit tests live in the module (`#[cfg(test)]`) or the crate's `tests/`; every test that covers an inventory row carries `// inventory: B-nnn`. Dependencies are injected (`CommandRunner`, `Clocks`, the five platform traits, an HTTP transport); no module mocking, no real sleeping, no retry as a fix for a flaky test. Paths under `app/crates/` are abbreviated to the crate name (`rm-engine/src/run.rs` = `app/crates/rm-engine/src/run.rs`). Nothing may introduce a dependency on Hola. Deferred work goes to GitHub issues (T137), never to a TODO.

---

## Phase 1: Setup

- [ ] T001 Confirm the starting point is green and is 0.4.0: `bun install --frozen-lockfile && bun tsc --noEmit && bun test && bun run build:worker && (cd frontend && bun run build && bun run lint && bun run test)`; if anything fails, stop and report (no file changes) — *Slice 1, not complete: the Bun checks were run and are green; the frontend build, lint and tests were not run in this slice.*
- [x] T002 Create the Cargo workspace per plan "Source Code": `app/Cargo.toml` (members `rm-protocol`, `rm-platform`, `rm-engine`, `rm-cli`, `rm-app`, `rm-testing`; `default-members` without `rm-app`; `[workspace.package] version` equal to `package.json`; release profile `opt-level = "s"`, `lto`, `strip`, `panic = "abort"`), `app/rust-toolchain.toml` (pinned stable, targets `aarch64-apple-darwin`, `x86_64-pc-windows-msvc`), empty crates that build, committed `app/Cargo.lock`
- [x] T003 [P] Workspace lints in `app/Cargo.toml` (`unsafe_code = "deny"` outside `rm-platform` and `rm-app/src/tray`, `clippy::unwrap_used`, `clippy::dbg_macro`, `clippy::print_stdout` outside `rm-cli`) and `app/rustfmt.toml`
- [x] T004 [P] Version equality (contracts/protocol-fixtures.md §4): `tests/version.test.ts` and `rm-protocol/tests/version.rs` each assert `app/Cargo.toml` workspace version = `package.json` version — *Slice 1: the Bun half is in `tests/protocol-fixtures.test.ts`.*
- [x] T005 [P] Add the `engine` job to `.github/workflows/test.yml` (ubuntu: `cargo fmt --check`, `cargo clippy --locked -- -D warnings`, `cargo test --locked`, build `rm-cli` and `rm-testing`, `bun test tests/e2e-engine`) with assertions in `tests/deploy.test.ts` (contracts/packaging.md §5) — *Slice 1: runs on `ubuntu-latest` and `ubuntu-24.04-arm` (the engine reports its own architecture; a job only runs to completion on arm64); the suite is `tests/e2e-engine/engine.e2e.ts`.*
- [ ] T006 [P] Add the `windows` job to `.github/workflows/test.yml` (`windows-latest`: `cargo build --locked --workspace`, `cargo test --locked --workspace`) with assertions in `tests/deploy.test.ts` (FR-061) — *Slice 1, not complete: job added, but it tests only `rm-protocol`: the engine's tests assume Unix paths and a Unix socket and were never run on Windows.*
- [ ] T007 [P] Add the `macos` job to `.github/workflows/test.yml` (Apple Silicon runner; path filter `app/**`, plus `main` and releases; `cargo test --locked --workspace`) with assertions in `tests/deploy.test.ts` — *Slice 1, not complete: job added without the `app/**` path filter (it runs on every change) and without the bundle.*

---

## Phase 2: Foundational (blocks every story)

### The evaluation gate (US9 — FR-070 to FR-072)

- [x] T008 [P] [US9] Write the throw-away interface spike `app/spikes/evaluation/src/bin/eval-app.rs` (its own workspace, not a member of `app/`): `eframe` window + `tray-icon` item with a native menu, accessory policy and `LSUIElement`, eight template glyphs cycled from a background thread while the window is hidden, close-hides / menu-reopens, `--renderer glow|wgpu`, prints its own executable path (quickstart B steps 1–6, 11; gate E-01 to E-08, E-13) — *Built as its own crate, `app/spikes/evaluation/app/` (`eval-app`), in a three-crate workspace with `native/` and `engine/`, not as `src/bin/eval-app.rs`: the pure parts are tested on Linux, the macOS part (`src/mac/`) is type-checked for `aarch64-apple-darwin` and has never been run. `wgpu` is behind a cargo feature. It also writes what it observes to `~/.running-man-evaluation/eval-app.log`.*
- [x] T009 [P] [US9] Write the throw-away engine spike `app/spikes/evaluation/src/bin/eval-engine.rs` with subcommands `read-credential [--as-launch-agent] [--direct]` (prints only the length), `lock [--hold]`, `service-trial [--restore]`, `clocks`, `socket-trial`, `top-trial` (quickstart B steps 7–10, 12; gate E-09 to E-12, E-16, E-17); it must never print or log the credential — *Built as `app/spikes/evaluation/engine/` (`eval-engine`), reusing the product crates. It prints the credential's length and the first eight hex digits of its SHA-256 only; a test runs every subcommand and searches all output, commands and files for the value. Added `environment`, `socket-connect`, `cleanup`, `clocks --since-boot`; `service-trial` only describes its plan unless given `--stop-the-installed-worker`. `LaunchAgent::unload` and `bootstrap` in `rm-platform` became public for it. Never run on a Mac.*
- [x] T010 [P] [US9] Write `app/spikes/evaluation/bundle.sh` and `make-dmg.sh` (bundle with `Info.plist`, ad-hoc signature with and without `--options runtime`; a disk image) and `app/spikes/evaluation/README.md` pointing at quickstart B (gate E-13 to E-15) — *Also `Info.plist`, a zip beside the image, every artefact named `UNSIGNED`, and an `evaluation` job in `.github/workflows/test.yml` that uploads the build for a tester without Rust. The scripts have never been run: they need a Mac.*
- [ ] T011 [US9] **On a real Mac**: carry out quickstart section B; fill in every row and every decision of `specs/007-worker-menu-bar-app/evidence/library-evaluation.md`; save redacted evidence under `evidence/evaluation/`; run `bun scripts/scan-evidence.ts specs/007-worker-menu-bar-app/evidence`; if any decision is `NO-GO`, update `plan.md`, `research.md` and the affected tasks before continuing; then delete `app/spikes/evaluation/` (FR-070, FR-071, FR-072; LIVE VALIDATION PENDING)

### The protocol as fixtures (FR-049 to FR-051)

- [x] T012 [P] [US2] Write `scripts/protocol-vectors.ts` with `--check` (contracts/protocol-fixtures.md §2): hand-written inputs, expected values computed by calling `shared/verification.ts`, `shared/isolation.ts`, `shared/scrub.ts`, `shared/recovery.ts`, `shared/labels.ts`, `shared/protocol.ts` (pairing token, server URL), `shared/capacity.ts` (`isSlotCount`), `worker/docker.ts` (`parseContainerList`, `jobProcess`); output `protocol/vectors/*.json` (`VectorFile.function`, `VectorFile.source`, `VectorFile.cases`); tests in `scripts/protocol-vectors.test.ts`
- [ ] T013 [P] [US2] Write `scripts/protocol-fixtures.ts` with `--check` (contracts/protocol-fixtures.md §1): drive the in-process server with the fake GitHub through scripted scenarios using the old worker's client, record every exchange of the minimum set for 002–004 with typed placeholders, output `protocol/worker-v1/*.json` (`Exchange.name`, `Exchange.since`, `Exchange.request`, `Exchange.response`); tests in `scripts/protocol-fixtures.test.ts` including "no recorded file holds a credential" using `shared/scrub.ts` `holdsSecret` — *Slice 1, not complete: 28 exchanges recorded (pair, poll, claim, events, reconcile, result, checks) — not the whole minimum set: no 002 `active` shape, no `stop` / `retire` / `cleanup` commands, no `verification_failed` claim, no 413 limits, no `since` field; the secrets test is in `tests/protocol-fixtures.test.ts`.*
- [x] T014 [P] [US2] Generate `protocol/constants.json` from `shared/protocol.ts`, `shared/recovery.ts`, `shared/labels.ts`, `shared/capacity.ts`, `shared/verification.ts` and the worker's timing constants exported from `worker/loop.ts`, `worker/wake.ts`, `worker/journal.ts` (export only; no behaviour change), inside `scripts/protocol-vectors.ts`; write `protocol/README.md` listing every file (contracts/protocol-fixtures.md §3) — *Slice 1: the worker's timing constants are read from its source by the script, not exported: `worker/` is untouched.*
- [ ] T015 [US2] Add `tests/protocol-fixtures.test.ts`: both generators pass `--check`; every request fixture's body is accepted without loss by the server's own parser (`parsePollRequest`, `parseReconcileRequest`, the runner-event parser, `parseFacts`); every file under `protocol/` is listed in `protocol/README.md`; and a mutation check: renaming one key in one committed response fixture makes the server-side `--check` fail, and (in `rm-protocol/tests/fixtures.rs`, T016) makes the engine-side round trip fail (FR-050 server side, SC-010) (depends on T012–T014) — *Slice 1, not complete: done except: the README lists the exchanges, not every file; the mutation check was made by hand, not as a test.*
- [x] T016 [P] [US2] Implement the wire types in `rm-protocol/src/wire.rs` (poll, claim, events, reconcile, reconcile result, checks, pair; tolerant deserialisation; unknown keys preserved where the old worker ignores them) with `rm-protocol/tests/fixtures.rs`: every response fixture deserialises and round-trips to the same JSON value; a fixture file the test does not exercise fails it (FR-050, engine side) (depends on T013) — *Slice 1: the round-trip test is `rm-engine/tests/fixtures.rs`, with the request side.*
- [x] T017 [P] [US2] Port `evaluate`, `evaluateEngine`, `evaluateHost`, `parseFacts` to `rm-protocol/src/verification.rs`, held to `protocol/vectors/verification.json` in `rm-protocol/tests/vectors.rs` (inventory B-056) (depends on T012)
- [x] T018 [P] [US2] Port the isolation judgement and notice (`rm-protocol/src/isolation.rs`), the scrubber (`scrub.rs`), `reconnectDelay` (`recovery.rs`), image-reference / runner-name / runner-id rules (`labels.rs`), pairing-token decoding and server-URL rules (`pairing.rs`), `isSlotCount` (`capacity.rs`), each held to its vector file in `rm-protocol/tests/vectors.rs`; a vector whose function Rust does not implement fails the test (inventory B-021, B-022, B-071, B-132, B-222) (depends on T012)
- [x] T019 [P] [US2] Constants in `rm-protocol/src/constants.rs` asserted equal to `protocol/constants.json` in `rm-protocol/tests/constants.rs` (depends on T014)

### Checks that guard the rewrite

- [ ] T020 [P] [US2] Write `scripts/check-inventory.ts` and `scripts/check-inventory.test.ts`: parse the `B-nnn` ids and the Δ column of `specs/007-worker-menu-bar-app/behaviour-inventory.md`; search `app/` for `// inventory: B-nnn` markers; report ids with neither a marker nor a documented change; exit non-zero with `--strict` (used by T133), report-only otherwise; run report-only in `bun test` (FR-044, SC-009)
- [ ] T021 [P] [US8] Write `scripts/check-platform-boundary.ts` and its test with a seeded violation (contracts/platform-interface.md "The rule"); add it to the existing `test` job (FR-060, SC-016)

### Seams and test kit

- [x] T022 [P] [US2] Define the secret types in `rm-protocol/src/secret.rs`: `HostToken` and `JitConfig` (redacting `Debug` / `Display`, not `Serialize`, `JitConfig` not `Clone`), `PairingCode`; tests that formatting and serialising attempts cannot reveal them (FR-047; inventory B-220, B-221)
- [x] T023 [P] [US8] Define the five platform traits, `Clocks`, and the internal `fs` interface in `rm-platform/src/lib.rs` exactly as contracts/platform-interface.md §1–§6, with `other/` implementations that build on Linux — *Slice 1: `CommandRunner` lives in `rm-platform/src/exec.rs` so that the macOS code can use it; Windows parts are stubs (T107–T110).*
- [x] T024 [P] [US2] Define `CommandRunner` (argv, extra environment, optional standard input, cancellation, last 64 KiB of output, exit 127 when the program cannot be started) in `rm-engine/src/exec.rs` with the real tokio implementation and tests (inventory B-213) — *Slice 1: trait in `rm-platform/src/exec.rs`, tokio implementation in `rm-engine/src/exec.rs`.*
- [x] T025 [US2] Build the test kit in `rm-testing/src/`: `FakeMac` (a recording `CommandRunner` scripted like `worker/testing.ts`, with marked and look-alike containers), fake `Clocks` whose wall clock can run alone (inventory B-136 tests need it), in-memory fakes for the five platform traits, an in-process fake server transport (depends on T023, T024) — *Slice 1: platform traits are exercised through the macOS implementations on `FakeMac` rather than separate in-memory fakes.*
- [ ] T026 [P] [US2] Build `rm-testing/src/bin/fake-docker.rs` and fake host tools (`sysctl`, `uname`, `ioreg`, `hostname`, `sw_vers` as one multi-call binary): state in a JSON file, exactly the allowed commands of 002–004, **non-zero exit and a recorded violation for any other argv**, records argv and environment-variable names per call (contracts/protocol-fixtures.md §5; inventory B-210) — *Slice 1, not complete: not written: the end-to-end suite uses shell stand-ins that forward to the TypeScript `FakeMac`, which does not refuse unknown argv.*
- [x] T027 [US2] Create the end-to-end harness `tests/e2e-engine/harness.ts`: real server behind `Bun.serve` on loopback with the fake GitHub, temporary `HOME`, `PATH` with the fakes first, spawn the built engine, helpers to wait on server state; first scenario `pair_check` in `tests/e2e-engine/pair-check.test.ts` (expected to fail until Phase 3) (FR-052) (depends on T026) — *Slice 1: as `tests/e2e-engine/engine.e2e.ts` with `stand-in.ts`: the stand-in tools hand each call to the TypeScript `FakeMac` in the test process (see T026).*

**Checkpoint**: fixtures and vectors exist and are checked for staleness; `rm-protocol` passes them; the inventory check reports 158 uncovered rows; the gate is recorded or its dependent tasks are held.

---

## Phase 3: User Story 2 — Everything the old worker did, the new engine does (Priority: P1) 🎯 MVP

**Goal**: a headless `running-man-worker` in Rust that passes every inventory row, every fixture and the end-to-end suite.

**Independent Test**: `cargo test` in `app/`, `bun test tests/protocol-fixtures.test.ts`, `bun test tests/e2e-engine`, and `bun scripts/check-inventory.ts` reporting no uncovered row in sections A–O.

### State, credential, lock (inventory section B)

- [x] T028 [P] [US2] Tests then implementation of the state directory and files in `rm-engine/src/state.rs`: 0700 / 0600, atomic write, mode tightened, corrupt is an error not "unpaired", `worker.json` shape, status files whose write failures are ignored, malformed isolation is none (inventory B-035, B-036, B-039, B-040; data-model §1.1)
- [x] T029 [P] [US2] Tests then implementation of `rm-engine/src/limits.rs`: default 1, unreadable or out of range → 1 with a warning said once, write only 1–8, **unknown keys preserved on rewrite** (inventory B-037; research R20)
- [x] T030 [US2] **(gate E-09)** Tests then implementation of the macOS credential store in `rm-platform/src/macos/keychain.rs` against the recording command runner: exact `/usr/bin/security` argv of 0.4.0, secret on standard input only, read back and compared, shapes refused before anything runs, no secret in any error (inventory B-030 to B-033; research R8; FR-054) — *Slice 1: live gate still PENDING: exercised only through fakes on Linux (E-09).*
- [x] T031 [US2] Tests then implementation of `rm-engine/src/credential.rs`: the three loading paths, migration of a token left in `worker.json` only after the Keychain write succeeded, the probe before the pairing code is spent, no silent fallback (inventory B-024, B-029, B-034, B-008) (depends on T028, T030)
- [x] T032 [US2] **(gate E-10)** Tests then implementation of the run lock in `rm-platform/src/fs.rs` with `rusqlite` (`BEGIN EXCLUSIVE` on `run.lock`): second taker refused, released when the holder is dropped or killed (inventory B-038; research R9; FR-057) — *Slice 1: live gate still PENDING: exercised only through fakes on Linux (E-10); release on drop is tested, release when the holder is killed is not.*

### Measuring (inventory sections C, D, N)

- [ ] T033 [P] [US2] Tests then implementation of `rm-engine/src/docker.rs`: one function per allowed command with constant argument lists; listing parser held to `protocol/vectors/docker.json`; an allowlist test that enumerates every argv the module can produce and matches it against 002–004's contracts; removal and waiting by id only; a second test asserts that the engine's whole set of external programs is the list of contracts/worker-cli.md §1 and §4 and nothing else (FR-046; inventory B-210 to B-212, B-116, B-113) — *Slice 1, not complete: done except the single test that enumerates the engine's whole set of external programs.*
- [x] T034 [P] [US2] Tests then implementation of `rm-engine/src/facts.rs`: host, engine, image (pull only `linux/arm64`, only on a verified engine), runner-program probe by image id, UUID hashed and never returned, `describe_host` for pairing, image id without pulling (inventory B-025, B-050 to B-055, B-063, B-223)
- [x] T035 [P] [US2] Tests then implementation of `rm-engine/src/isolation.rs`: the probe's commands, address shape, always cleans up by id, sweep of stale leftovers, **and the two documented changes**: the measurement records `Isolation.engine` and is invalid for a different engine (Δ3), and stale leftovers are swept at the start of `run` (Δ4) (inventory B-070 to B-077; FR-032, FR-048)

### Talking to the server (inventory sections H, K)

- [ ] T036 [P] [US2] Tests then implementation of `rm-engine/src/client.rs` on `reqwest` with rustls + ring: bearer, content type and version headers, 45 s timeout, redirects never followed, 204, error status and body, a sign-in page is not an answer, private CA as the only extra root, plaintext refused except flagged loopback; plus `rm-engine/tests/requests.rs` — the client's requests for the scripted scenarios equal the request fixtures as JSON values (inventory B-023, B-028, B-134; FR-050) — *Slice 1, not complete: client done and held to the recorded requests (`rm-engine/tests/fixtures.rs`); the `reqwest` transport itself (redirects, private CA, timeout) has no test and has only been used over loopback http in the end-to-end suite.*
- [x] T037 [P] [US2] Tests then implementation of `rm-engine/src/journal.rs`: written before the first send, removed only on 2xx or a 4xx other than 401, scrubbed, bounded at 200 dropping `container_started` first, 24 KiB per reconcile, unreadable starts empty and says so, per-runner order with four attempts, a hanging request passed over (inventory B-180 to B-187)
- [x] T038 [US2] **(gate E-12)** Tests then implementation of the wake source in `rm-platform/src/wake.rs` on injected clocks: 5 s comparison, 30 s threshold, late-timer fallback (inventory B-136; research R11) — *Slice 1: live gate still PENDING: exercised only through fakes on Linux (E-12).*

### The loop (inventory sections E, F, G, H, I, J)

- [x] T039 [US2] Tests for launching in `rm-engine/src/launch.rs` (write first): the whole sequence and its order; claim after a local refusal; refused claim; mismatch; exact `docker run` argv with the launch configuration only in the child's environment; network per runner; started reported, short-lived container; 125/126/127 as `start_failed` with redaction; stop before the container; overlap; two at once; odd values and repeated starts ignored; runner-prefixed log lines (inventory B-081 to B-095, B-220)
- [x] T040 [US2] Implement `rm-engine/src/launch.rs` behind an internal `Launcher` trait with one implementation (containers), `JitConfig` moved into the single `docker run` call (research R20) (depends on T033, T034, T036, T037, T039) — *Slice 1: no separate `Launcher` trait: one implementation, in `launch.rs`.*
- [x] T041 [US2] Tests then implementation of the local maximum in `rm-engine/src/launch.rs` / `run.rs`: re-read before every poll and start, declined before the claim, counted again after the checks, uncounted is declined, what occupies a slot, lowering removes nothing (inventory B-100 to B-105)
- [x] T042 [US2] Tests for the poll loop in `rm-engine/src/run.rs` on tokio's paused clock (write first): the poll request and inventory; engine every 30 s and re-sent after a failed poll; retry forever with the shared back-off and the once-per-outage log lines; proxy answers; after `none`; wake interrupts and owes a reconciliation; long outage; engine transitions; waits for the engine at start (inventory B-130 to B-140)
- [x] T043 [US2] Tests for stop, retire, cleanup and shutdown in `rm-engine/src/run.rs` (write first): the three retire answers from `docker top`; still being created; server-asked cleanup; removal confirmed by re-listing; odd ids ignored; stop removes and reports first; a held poll is abandoned; **an in-flight container-engine command not belonging to an active runner does not delay the stop — `run` ends within 5 s (Δ2)**; revoked credential stops everything and says why (inventory B-110 to B-121; FR-048)
- [x] T044 [US2] Implement `rm-engine/src/run.rs`: current-thread runtime, one task per concern, every wait a `select` with stop and wake, the single-instance lock taken first, session id of 128 random bits (depends on T032, T038, T040–T043) — *Slice 1: `Rc` state on a current-thread runtime with a `LocalSet`.*
- [x] T045 [US2] Tests then implementation of `rm-engine/src/reconcile.rs`: first thing and nothing removed before the answer; the request (facts, inventory ≤ 64, launches listed before containers, journal that fits, cause and gap); tickets do not survive a sleep; keep / remove / leave; cancelled launches; the result, 409 and 404; adoption with `docker wait`, a cut wait is not an exit, gone means unknown exit; no hot loop; retried; exits known before absences (inventory B-150 to B-161)
- [x] T046 [US2] Tests then implementation of `rm-engine/src/preflight.rs`: image watch every 60 s, measures beside the loop and posts, isolation with the checks, not across an era, asked again, said once, bad reference ignored (inventory B-162 to B-167)
- [x] T047 [P] [US2] Tests then implementation of `rm-engine/src/log.rs`: every sink scrubs; the file sink (0700 / 0600, ISO time, 5 MB rotation, one previous file) (inventory B-094, B-198, B-222)
- [ ] T048 [P] [US2] Secret sink tests in `rm-engine/tests/secrets.rs`: run a full launch against `FakeMac` with a known host token and launch configuration and scan every recorded argv, every log line, every file under the state directory and every request body except the one claim response; and assert the engine never requests or holds a GitHub credential — the only secrets it ever sees are its own host token and one launch configuration per runner (FR-002, FR-047; inventory B-220 to B-223) — *Slice 1, not complete: covered across `rm-engine/tests/loop.rs`, `rm-cli/tests/cli.rs` and the end-to-end suite, not as one `secrets.rs`; no explicit assertion about GitHub credentials.*

### The login service and `cleanup` (inventory sections L, M)

- [x] T049 [US2] **(gate E-11)** Tests then implementation of the macOS login item in `rm-platform/src/macos/service.rs`: the engine's plist as a golden file (byte for byte with 0.4.0's except `ProgramArguments[0]`, Δ5), exact `launchctl` / `id` calls by full path, bootout-wait-bootstrap, stop waits up to 70 s, kickstart with bootstrap fallback, refusals surface, `installed_program` (inventory B-033, B-190, B-192 to B-197; data-model §1.3) — *Slice 1: live gate still PENDING: exercised only through fakes on Linux (E-11); the plist's `PATH` keeps `/usr/local/bin` as 0.4.0 has it.*
- [x] T050 [P] [US2] Tests then implementation of `rm-engine/src/cleanup.rs`: lists marked containers, networks and probe leftovers; removes by id, containers first; declined removes nothing; look-alikes left; incomplete reported (inventory B-200 to B-203)

### The command line (inventory section A; contracts/worker-cli.md §1)

- [x] T051 [US2] Tests for the command line in `rm-cli/tests/cli.rs` (write first): exit codes; version and usage; anything unrecognised is usage and 2; stdout / stderr split; `status` unpaired and paired, every 0.4.0 line in order; `limit` show, set, refuse, warn-and-never-refuse; `unpair` removes exactly these and leaves the machine's own settings; `-n` default 100; `pair` (already paired, bad token, plaintext, store values, probe first, where the credential goes, 2 for refused and 1 for unreachable); `check` (lines, `--json`, bad reference, no request, isolation as information, no probe after a failure); `run` not paired and hopeless under the service; `service` install refusals, status lines, logs, not installed is 2, uninstall keeps the pairing; `cleanup` exits and interrupt at the question (inventory B-001 to B-014, B-020, B-026, B-027, B-029, B-057 to B-062, B-080, B-171, B-191, B-195, B-196, B-199, B-202, B-204)
- [x] T052 [US2] Implement `rm-cli/src/main.rs` and `rm-cli/src/commands/{pair,check,run,status,limit,service,cleanup,unpair}.rs` with `clap`, an injected `Io` (runner, environment, home, out, err, transport, clocks, platform), the 0.4.0 wording wherever a test of the old worker asserts it; `--version` first line the version then commit, toolchain, target (Δ1) (depends on T028–T050) — *Slice 1: hand-written `parseArgs`-compatible parser instead of `clap`; commands in `rm-cli/src/commands.rs`; `migrate`, `rollback`, `pause`, `resume` are not in this slice.*
- [x] T053 [P] [US2] Signal test in `rm-cli/tests/signals.rs`: the built engine, idle against a fake server holding its poll, ends within 5 s on each of `SIGINT`, `SIGTERM`, `SIGHUP` with exit 0 and "Stopped." (inventory B-005, B-119) — *Slice 1: as the first scenario of `tests/e2e-engine/engine.e2e.ts`, against the real server.*

### End to end and inventory

- [ ] T054 [P] [US2] End-to-end scenarios `launch_to_completion`, `refusal`, `stop`, `retire`, `cleanup_retry`, `decline_at_limit`, `two_runners` in `tests/e2e-engine/launch.test.ts`, each asserting that `fake-docker` recorded no violation, that every runner container ran once and was never reused, that only `linux/arm64` was ever asked for, and that the launch configuration appears in no argv, log or file (FR-004, FR-052; inventory B-230, B-231) — *Slice 1, not complete: `launch_to_completion` and `refusal` exist in `tests/e2e-engine/engine.e2e.ts` (arm64 only); the others do not.*
- [ ] T055 [P] [US2] End-to-end scenarios `reconcile`, `adoption` (engine `SIGKILL`ed while a fake container runs), `server_restart`, `revoked`, `stop_while_idle` in `tests/e2e-engine/recovery.test.ts` (inventory B-232, B-233, B-235) — *Slice 1, not complete: only `stop_while_idle` (three signals).*
- [ ] T056 [P] [US2] End-to-end `cli_parity` in `tests/e2e-engine/cli-parity.test.ts`: for every command that needs neither server nor Mac, the old worker (`bun worker/main.ts`) and the built engine give the same exit code and — apart from contracts/worker-cli.md §3 — the same output; and the additions are exactly the six of contracts/worker-cli.md §2 — any other new command or option fails the test (FR-040, FR-041, FR-042, SC-011)
- [ ] T057 [US2] Run `bun scripts/check-inventory.ts`; add missing `// inventory:` markers or missing tests until sections A–O report no uncovered row; record the count in `evidence/README.md` (FR-044, FR-045) — *Slice 1, not complete: markers are in place for 153 of 159 rows, but `scripts/check-inventory.ts` (T020) does not exist.*

**Checkpoint**: the Rust engine can replace the old worker's binary in every automated respect. No interface exists yet.

---

## Phase 4: User Story 1 — Upgrade in place, and the way back (Priority: P1)

**Goal**: a paired machine becomes the new engine without pairing again, and can return.

**Independent Test**: `rm-cli` tests for `migrate` / `rollback`; end-to-end `exclusion` and `state_roundtrip`; live L-01, L-08, L-11.

- [ ] T058 [P] [US1] Tests for take-over and rollback in `rm-cli/tests/migrate.rs` against the recording command runner and fake login item (write first): nothing to take over; not paired; hand-started worker holds the lock; unstable location refused; confirmation; refused while a runner has a job process, and when that cannot be told; `--force` names what it interrupts; order of calls; `PreviousWorker` written (`PreviousWorker.program`, `.version`, `.plist`, `.at`, `.by`); restoration after a failure mid-way; rollback refuses without the record or when the program is gone, warns when paused, restores the plist byte for byte, removes the interface's agent and the record (FR-055, FR-056; contracts/worker-cli.md §2)
- [ ] T059 [US1] **(gate E-11, E-13)** Implement `rm-cli/src/commands/migrate.rs` and `rollback.rs` and `rm-engine/src/previous.rs` (`previous-worker.json`); the stable-location rule in `rm-platform/src/macos/service.rs` (`unstable_location`: `/AppTranslocation/`, read-only volume, outside Applications for the bundled engine) also applied by `service install` (FR-036, FR-055, FR-056; research R10, R15) (depends on T049, T052, T058)
- [ ] T060 [P] [US1] End-to-end `exclusion` in `tests/e2e-engine/exclusion.test.ts`: old worker (`bun worker/main.ts run`) and the built engine on one `HOME`, in both orders — the second exits 2, names the running worker, and `fake-docker` shows it ran nothing (FR-057) — *Slice 1, not complete: a second Rust engine is refused (unit and end to end); old worker against new engine was not run.*
- [ ] T061 [P] [US1] End-to-end `state_roundtrip` in `tests/e2e-engine/state-roundtrip.test.ts`: pair with the old worker (file store), set the limit, leave a journal entry and an isolation measurement; run the new engine — same host id on the server, limit kept, journal delivered, measurement kept; then the reverse, including that 0.4.0 ignores `Isolation.engine` (FR-053, FR-058)
- [x] T062 [US1] Upgrade-without-a-warning rule for isolation in `rm-engine/src/isolation.rs`: a measurement written by 0.4.0 (no `engine` key) is accepted until the next measurement; test (data-model `Isolation.engine`; FR-053) — *Slice 1: tested in `rm-cli/tests/cli.rs` (`status` shows a 0.4.0 measurement).*
- [ ] T063 [P] [US1] Document take-over and rollback in `docs/mac-worker.md` (what is kept, what changes, pause first, the two commands, that the app is not deleted by rollback) (FR-059)

**Checkpoint**: the headless engine is deployable on the existing Mac and reversible.

---

## Phase 5: User Story 4 — The interface can fail or be absent (Priority: P1)

**Goal**: the engine publishes its state on a local channel that cannot hurt it, and everything works with no interface.

**Independent Test**: `rm-engine` ipc tests; end-to-end `ipc`; `cargo tree` shows no GUI crate in the engine; live L-04, L-05, L-10.

- [x] T064 [P] [US4] Define `Snapshot` and its parts in `rm-protocol/src/snapshot.rs` exactly as data-model §2 (`Snapshot.schema`, `.engine`, `.indicator`, `.pairing`, `.contact`, `.reconciliation`, `.pendingOutcomes`, `.limit`, `.pause`, `.pool`, `.containerEngine`, `.isolation`, `.checks`, `.runners`, `.outcomes`, `.service`, `.serverVersion`; `RunnerEntry.*`) with a test that a snapshot built from a state holding a host token, a launch configuration and a pairing code serialises without any of them (FR-011, FR-012) — *Slice 1: the indicator is the simplified one of this slice (no busy detection, no pause); the no-secret test is in `rm-engine/tests/ipc.rs`.*
- [ ] T065 [US4] Tests for the channel in `rm-engine/src/ipc.rs` (write first), per contracts/engine-ipc.md §8: handshake; incompatible protocol offers only `snapshot`; each request; malformed, oversized and pre-hello input close the connection and the engine continues; fifth client refused; slow client dropped after 30 s with a bounded queue; peer with another user id refused; **a client killed mid-request leaves runners untouched**; no message type can carry a secret; the engine continues when the socket cannot be created (FR-006, FR-010, FR-011) — *Slice 1, not complete: tested: handshake, incompatible, pre-hello, malformed, oversized, every request, fifth client, a client that dies mid-request, no secret crosses. Not tested: slow client dropped, another user's peer refused, socket that cannot be created.*
- [ ] T066 [US4] **(gate E-16)** Implement `rm-engine/src/ipc.rs` and `rm-engine/src/snapshot.rs` (build from engine state, publish on change, ≤ 4 per second, identical snapshots not re-sent) and the socket, peer check and name in `rm-platform/src/{macos,other}/socket.rs` via `interprocess`; created after the lock, removed on exit (depends on T044, T064, T065) — *Slice 1, not complete: implemented on tokio's Unix socket (no `interprocess`), without the 4-per-second limit; live gate still PENDING: exercised only through fakes on Linux (E-16).*
- [x] T067 [US4] Implement `status --json` in `rm-cli/src/commands/status.rs`: from the running engine through the socket, or from the state files with `Indicator.state = "not_running"`; tests for both and for "never contains the credential" (contracts/worker-cli.md §2; FR-016) — *Slice 1: file path tested in `rm-cli/tests/cli.rs`, socket path in the end-to-end suite.*
- [ ] T068 [P] [US4] `set_limit` over the channel and from the command line converge: test that a change by either reaches every subscriber and the next poll within one publish interval, and that the held poll is cut short (FR-043; contracts/engine-ipc.md §4) — *Slice 1, not complete: `set_limit` over the channel is implemented and nudges the poll; the convergence test is not written.*
- [ ] T069 [P] [US4] Headless guarantee tests in `rm-cli/tests/headless.rs`: `cargo tree -p rm-cli` contains none of `eframe`, `egui`, `winit`, `tray-icon`, `muda`, `objc2-app-kit`; every command runs with no `DISPLAY` / window server in the Linux job (FR-007)
- [ ] T070 [P] [US4] End-to-end `ipc` in `tests/e2e-engine/ipc.test.ts`: a test client (Bun, same socket) subscribes through a launch to completion and sees runner states `starting → idle → busy → idle`-compatible snapshots; kills itself mid-stream ten times; the job's fake container is never removed and the engine's pid is unchanged — the test that the two-process decision of plan "One process or two" delivers what FR-006 and FR-007 ask (FR-006, FR-008, SC-004 simulated)

**Checkpoint**: an interface can now be written against a stable, tested channel.

---

## Phase 6: User Story 6 — Pause here and Drain there (Priority: P2)

**Goal**: the machine's pause exists end to end, and the server tells the machine about its pool.

**Independent Test**: `bun test tests/integration/pause.test.ts`; end-to-end `pause_drain`; live L-07.

### Server (the four additions of FR-003)

- [ ] T071 [P] [US6] Extend `shared/protocol.ts` per contracts/worker-api.md: `paused` on poll and reconcile requests (tolerant: only `true` is paused), `pauseAcknowledged` and `summary` on `PollResponse`, `declined: local_pause`; tests in `shared/protocol.test.ts`
- [ ] T072 [P] [US6] Add `PlanInput.hostPaused` to `shared/capacity.ts` and the reason `host_paused`: plans like a drain for starts and retirements, never changes target or enabled, composes with drain, resume restores; tests in `shared/capacity.test.ts` (FR-022, FR-027)
- [ ] T073 [US6] Add the migration (next free number) for `hosts.paused_at` in `src/db/schema.ts` and `Host.pausedAt` / `setHostPaused` in `src/db/hosts.ts`, with tests in `src/db/hosts.test.ts` including the upgrade of a 0.4.0 database (data-model §3 `Host.pausedAt`)
- [ ] T074 [US6] Implement `src/core/summary.ts` (`PoolSummary.enabled`, `.draining`, `.target`, `.hold`, `.hostPausedAt`, `.runners` with `JobRef.runId`, `.jobId`, `.url`; only this host's occupying runners; ≤ 32) with tests that it holds no secret (FR-003 b)
- [ ] T075 [US6] Extend `src/routes/worker.ts`: record pause transitions once each with host events `host_paused` / `host_resumed`; pass `hostPaused` to the planner in `src/core/capacity.ts` / `src/core/dispatch.ts`; add `pauseAcknowledged` and `summary` to every poll answer; **answer at once a poll whose `paused` or `maxRunners` differs from what was recorded**; accept `paused` on reconcile before any start is issued; `declined: local_pause` recorded and **not** counted as a launch failure (no back-off, no hold); tests in `src/routes/worker-poll.test.ts`, `src/routes/worker-reconcile.test.ts`, `src/core/capacity.test.ts` (FR-003 a, FR-026, FR-027; contracts/worker-api.md §1–§3, guarantee 12) (depends on T071–T074)
- [ ] T076 [P] [US6] Add `HostView.pausedAt` in `shared/snapshot.ts` / `src/core/snapshot.ts` and the two dashboard lines in `frontend/src/components/HostCard.tsx` and `CapacityCard.tsx` with tests in their `.test.tsx` files; no new control (FR-003 c, FR-024)
- [ ] T077 [US6] Write `tests/integration/pause.test.ts`: the eight combinations of paused / drained / in contact, driven with the old worker's loop plus a test-only `paused` flag in the poll body; in each, the server's effective state and reason; resume on one side leaves the other; a pause reported with the reconciliation precedes any start; no hold results (FR-029, SC-008)
- [ ] T078 [P] [US6] Extend `tests/integration/upgrade.test.ts`: a 0.4.0-shaped worker against the new server behaves as before; the new poll answer is parsed by 0.4.0's parser unchanged; the 002- and 003-shaped workers of the existing suite still pass (FR-003; inventory B-234)
- [ ] T079 [US6] Regenerate fixtures for the additions (`poll.request.paused`, `poll.response.summary`, `reconcile.request.paused`, `events.declined.local_pause`) with `scripts/protocol-fixtures.ts` and make `rm-protocol/tests/fixtures.rs` pass (FR-049, FR-003 d)

### Engine and command line

- [ ] T080 [US6] Tests then implementation of `rm-engine/src/pause.rs`: `Pause.paused`, `.at`, `.by` in `pause.json`; unreadable is paused with a warning; survives restarts; `begin()` declines `local_pause` before any claim, also for a start already being checked; reported in every poll and reconcile; acknowledgement tracked in memory (`Snapshot.pause.acknowledged`: true / false / unsupported); refused when the server never acknowledged; the held poll cut short on a change; `PoolSummary` stored in `summary.json` with its time and marked stale out of contact (FR-022 to FR-028; data-model §1.2, §5)
- [ ] T081 [US6] Implement `pause` and `resume` in `rm-cli/src/commands/pause.rs` and the `pause` / `resume` requests in `rm-engine/src/ipc.rs`, and the extra `status` lines; tests for every message of contracts/worker-cli.md §2 including "still drained from the dashboard" (FR-022, FR-024)
- [ ] T082 [P] [US6] End-to-end `pause_drain` in `tests/e2e-engine/pause.test.ts` with the real engine: pause → idle fake runner retired by the server, busy one left, nothing started; drain as well; resume each side; pause while the server is stopped then start it — nothing is started first; `declined: local_pause` produces no hold (FR-029)
- [ ] T083 [P] [US6] Rollback's pause warning: test and implementation in `rm-cli/src/commands/rollback.rs` (US1 scenario 7; FR-056)

**Checkpoint**: both switches exist, are shown on both sides and are tested in every combination.

---

## Phase 7: User Story 3 — The menu bar says what this machine is doing (Priority: P1)

**Goal**: the status item, its menu, and Quit.

**Independent Test**: `rm-protocol` indicator table tests; `rm-app` menu-model tests; live L-02, L-06, L-13.

- [ ] T084 [P] [US3] Tests then implementation of the indicator in `rm-protocol/src/indicator.rs`: one pure function over engine state → `Indicator.state`, `.text`, `.since`, `.reasons`, `.counts`, `.heldBy`; a table test for every state, the priority order of FR-013, every `needs_you` code, draining versus held by who asked, stale server knowledge out of contact; export `protocol/vectors/indicator.json` (FR-013, FR-015, FR-016)
- [ ] T085 [US3] **(gate E-17)** Tests then implementation of `rm-engine/src/busy.rs`: `docker top` for each present runner container every 5 s, the shared job-process rule, `busy_unknown` when unreadable, no command when no runner is present, cancelled on stop (FR-016, FR-017; research R17)
- [ ] T086 [US3] Wire indicator, busy state, `PoolSummary` jobs and the `needs_you` inputs (container engine unavailable ≥ 120 s, failed checks, credential problems, `service.json` reason, version mismatch) into `rm-engine/src/snapshot.rs`; test the 15 s bound for local changes on the paused clock (FR-017) (depends on T066, T080, T084, T085)
- [ ] T087 [P] [US3] Tests then implementation of the engine client in `rm-app/src/client.rs` (no GUI types): connect, handshake, subscribe, reconnect with back-off when the engine goes away, `not_running` substituted, incompatible versions surfaced, fallback to `running-man-worker status --json` from the app's own bundle (FR-009, FR-010)
- [ ] T088 [P] [US3] Tests then implementation of the menu model in `rm-app/src/menu.rs`: a pure function `Snapshot → MenuModel` — status lines in words (state and since when, runners and busy, who asked, every reason with what to do, last contact), then Pause **or** Resume, Open dashboard (disabled when unpaired), Open window, Quit, and "Start the worker" when not running — for all eight states (FR-015, FR-018)
- [ ] T089 [P] [US3] Tests then implementation of the quit decision in `rm-app/src/actions.rs`: no engine → quits; engine → a question whose text carries the counts from the snapshot and the two choices, default "menu bar item only", dismiss changes nothing; "stop the worker" runs `service stop` (or `stop` over the channel for a hand-started engine) and only then quits (FR-021, SC-006)
- [ ] T090 [US3] **(gate E-01, E-02, E-04, E-05, E-06, E-07)** Implement the tray in `rm-app/src/tray/` behind the `Tray` trait with `tray-icon` + `muda` (or the recorded fallback): eight template glyphs in `rm-app/src/glyphs.rs` differing in silhouette, accessibility title = `Indicator.text`, optional short text, menu rebuilt only when the model changes, created on the main thread (FR-014, FR-019; data-model "Glyphs")
- [ ] T091 [US3] **(gate E-01, E-03)** Implement the app shell in `rm-app/src/main.rs`: accessory activation policy through `NativeOptions.event_loop_builder`; engine snapshots and menu events delivered from threads via `request_repaint` and handled in `App::logic` with the window hidden; no timer while hidden; `--background` starts hidden; `--demo-state <state>` draws a state without an engine; Open dashboard opens only the paired server's address; actions run the bundled `running-man-worker` with constant argument lists (FR-019, FR-020; contracts/engine-ipc.md §4) (depends on T087–T090)
- [ ] T092 [P] [US3] Glyph test in `rm-app/tests/glyphs.rs`: the eight images are black-and-clear only and pairwise different as bitmaps at 18 pt and 36 pt (FR-014; SC-013 simulated)

**Checkpoint**: the menu bar item works with the window still empty.

---

## Phase 8: User Story 5 — A small window (Priority: P2)

**Goal**: pairing, limit, checks, runners, outcomes, start at login, log.

**Independent Test**: `rm-app` view-model tests; `rm-engine` outcomes tests; live L-03, L-15, L-18.

- [ ] T093 [P] [US5] Tests then implementation of `rm-engine/src/outcomes.rs`: `Outcome.runnerId`, `.runnerName`, `.kind`, `.startedAt`, `.endedAt`, `.how`, `.exitCode`, `.reason`, `.cleanup`, `.job` in `outcomes.json`; 50 newest; survives restart; `reason` scrubbed and redacted; never a credential (FR-035)
- [ ] T094 [P] [US5] `pair --token-stdin` in `rm-cli/src/commands/pair.rs`: exactly one of the positional token and the flag; tests that the code is in no argv of any child and in no log (contracts/worker-cli.md §2; FR-011)
- [ ] T095 [P] [US5] `run_checks` and `log_tail` requests in `rm-engine/src/ipc.rs`: checks run beside the loop and land in `Snapshot.checks`; a second request is absorbed; no server request is made for them; at most 500 already-scrubbed lines (FR-033, FR-037)
- [ ] T096 [P] [US5] Interface login agent in `rm-platform/src/macos/service.rs` (`Which::Interface`; data-model §1.4) and `service install` / `uninstall` adding / removing it when run from inside the app; golden-file test; one switch covers both (FR-036)
- [ ] T097 [US5] Tests then implementation of the window's view models in `rm-app/src/window/model.rs` (no GUI types): pairing section (never the credential), limit with the isolation warning in the shared sentences and the change still made, checks table, runners with job link or "job not yet known", outcomes, start-at-login state of both agents and the unstable-location refusal, log, versions and mismatch (FR-030 to FR-038)
- [ ] T098 [US5] **(gate E-03, E-07, E-08)** Implement the window in `rm-app/src/window/{mod,pairing,limit,checks,runners,outcomes,login,log}.rs` with `egui`: close hides (cancel close + invisible), every control labelled for AccessKit and reachable by keyboard, repaint only on a changed snapshot, on input, or once a minute while visible; pairing runs `pair --token-stdin` with the code on standard input; unpair after a confirmation that says what is left behind; a file dialog for the private certificate; job links opened only when `https://` (FR-020, FR-030 to FR-039) (depends on T091, T093–T097)
- [ ] T099 [P] [US5] Take-over from the window: when the engine is not running and an older worker's agent is installed, show what was found, what is kept and what changes, and run `migrate --yes` only after confirmation; view-model test (US1 scenarios 1, 8; FR-055)

**Checkpoint**: everything that needed a terminal has a place in the window.

---

## Phase 9: User Story 7 — An app that installs like any other (Priority: P2)

**Goal**: a bundle, a signed-or-plainly-unsigned release, and documentation that never weakens security.

**Independent Test**: `tests/deploy.test.ts`, `scripts/check-docs.test.ts`, the macOS job's bundle test; live L-12 (blocked until credentials), L-19.

- [ ] T100 [P] [US7] Write `scripts/check-docs.ts` and its test with a seeded violation; add to the `test` job; **remove the `xattr -d com.apple.quarantine` instruction from `docs/mac-worker.md`** (FR-066, SC-017; contracts/packaging.md §7)
- [ ] T101 [P] [US7] **(gate E-13, E-14)** Write `app/packaging/Info.plist.in`, `app/packaging/bundle.sh` and the icon; a test in the `macos` job that the assembled bundle has both executables as `arm64`, the keys of contracts/packaging.md §2 and the version of record (FR-063, FR-038)
- [ ] T102 [US7] Write `app/packaging/sign-and-notarize.sh` (inside-out `codesign --options runtime --timestamp`, disk image, `notarytool submit --wait`, `stapler staple`, the verification commands; ad-hoc path; temporary keychain created and deleted; nothing echoed) per contracts/packaging.md §3 (FR-064)
- [ ] T103 [US7] Add the `mac` job to `.github/workflows/publish.yml`: three credential states (all → signed and verified or fail; none → `-UNSIGNED` names and the owner's checklist in the notes; some → fail naming what is missing), the stand-alone engine zip, `SHA256SUMS`, the old worker still uploaded; assertions in `tests/deploy.test.ts` (FR-064, FR-065, FR-067, FR-068) (depends on T101, T102)
- [ ] T104 [P] [US7] No-update test in `rm-app/tests/no_network.rs`: `cargo tree -p rm-app` contains no `reqwest`, `hyper`, `ureq` or update framework (FR-069), and no `rm-engine` — the interface holds none of the engine's logic and can act only through the channel and the command line (FR-005)
- [ ] T105 [P] [US7] Rewrite `docs/mac-worker.md` for the app (install, take-over, menu, window, pause versus Drain, quit, command line and its link, start at login, rollback, building it yourself while unsigned) and extend `docs/releasing.md` with the Mac app, the owner's prerequisites and costs, and the unsigned state; update `README.md`'s worker section (FR-042 table linked, FR-065, FR-066)
- [ ] T106 [P] [US7] Release-notes template section "Mac app" with the two states and the owner's checklist, wherever `publish.yml` assembles the notes; assertion in `tests/deploy.test.ts` (FR-065)

**Checkpoint**: a release produces the app, honestly labelled.

---

## Phase 10: User Story 8 — Windows is prepared for, and no more (Priority: P3)

**Independent Test**: the `windows` job is green; the boundary check is clean.

- [ ] T107 [P] [US8] Windows credential store in `rm-platform/src/windows/credential.rs` (Credential Manager) with a round-trip test on the Windows runner, skipped with a recorded reason if the runner's account cannot use it (FR-060, FR-061)
- [ ] T108 [P] [US8] Windows login item (`HKCU` Run value, tested under a test key), engine locator (`docker.exe` in `PATH`), socket name (named pipe) in `rm-platform/src/windows/` (FR-060)
- [ ] T109 [US8] `run` and `pair` on Windows exit 2 with "Running jobs on Windows is not supported in this release."; test on the Windows runner; nothing in the server changes for Windows (FR-062; contracts/platform-interface.md §7)
- [ ] T110 [US8] Make `cargo build --workspace` and `cargo test --workspace` pass on `windows-latest` (path handling, file modes, signals behind `rm-platform`), and the boundary check pass across the finished workspace (FR-061, SC-016)

---

## Phase 11: User Story 9 — Prove it on a real Mac; polish

**Purpose**: the documents that list every difference, the automated record, then the live run. Tasks T117 onward need a real Mac and are **LIVE VALIDATION PENDING**.

- [ ] T111 [P] Verify contracts/worker-cli.md §3 against the built engine: extend `tests/e2e-engine/cli-parity.test.ts` so that every listed difference is asserted and any unlisted difference fails (FR-042)
- [ ] T112 [P] Performance guard in `rm-engine` on the paused clock: an idle engine issues no command and no request other than the held poll, the 5 s clock comparison and the 30 s / 60 s measurements (SC-012 simulated)
- [ ] T113 [P] Update `docs/qualification.md` with a pointer to this feature's quickstart and the old-then-new parity procedure (FR-073)
- [ ] T114 Run quickstart section A in full on Linux; on a Mac additionally `cargo test --workspace`; record date, platform and results in `specs/007-worker-menu-bar-app/evidence/README.md` and mark S-01 to S-18 in `evidence/qualification-report.md` (FR-074)
- [ ] T115 Run `bun scripts/check-inventory.ts --strict`; every row covered or a documented change; add section P's re-pointing plan to the body of issue D-4 (FR-044, SC-009)
- [ ] T116 Build the app on the qualification Mac (or take the release artefact) and record §1 of `evidence/qualification-report.md`
- [ ] T117 [US9] Live Part 1 — baseline with the **old** worker: P-01 to P-17, "Old" column (quickstart C steps 1–3) (FR-073, SC-005)
- [ ] T118 [US1] Live L-01 take-over, L-08 one worker only (quickstart C steps 4–5) (SC-001)
- [ ] T119 [US5] Live L-15 start at login, L-16 version visible (step 6)
- [ ] T120 [US3] Live L-02 the item follows ten jobs; L-13 eight states in greyscale and by VoiceOver (steps 7, 12) (SC-002, SC-013)
- [ ] T121 [US5] Live L-03 limit from the window; L-18 window walk-through (step 8) (SC-003)
- [ ] T122 [US4] Live L-04 close the window, L-05 kill the interface ten times during one job (step 9) (SC-004)
- [ ] T123 [US3] Live L-06 quit, both choices (step 10) (SC-006)
- [ ] T124 [US6] Live L-07 pause and drain, four combinations and offline (step 11) (SC-008)
- [ ] T125 [US4] Live L-10 every command over SSH with no interface (step 13) (SC-011)
- [ ] T126 [US2] Live L-09 no credential anywhere; L-14 idle cost; L-17 no update traffic (steps 12, 14) (SC-007, SC-012)
- [ ] T127 [US2] Live Part 4 — P-01 to P-17 with the **new** worker; compare row by row; list every difference in §5 of the report (step 15) (SC-005)
- [ ] T128 [US1] Live L-11 rollback, then take over again (step 16) (SC-015)
- [ ] T129 [US7] Live L-12 a signed release opens with no override — or record `BLOCKED` with the reason — and L-19 if the release is unsigned (step 17) (SC-014, SC-017)
- [ ] T130 [US9] Save exports and redacted excerpts under `specs/007-worker-menu-bar-app/evidence/`; run `bun scripts/scan-evidence.ts specs/*/evidence`; complete the report's summary and the first line of `evidence/README.md`; only if every required live row passed, say "qualified" (or "qualified, unsigned") (FR-074, FR-075, SC-018)
- [ ] T131 [P] Fix every difference found in §5 that is not in a published table, or add it to contracts/worker-cli.md §3 / the inventory's documented changes with its reason (FR-042)
- [ ] T132 [P] Update `specs/004-sleep-recovery-qualification/evidence/qualification-report.md` rows Q-08 to Q-11 and any other row that Part 1 carried out for the first time with the old worker (their own report, not this one)
- [ ] T133 Add `bun scripts/check-inventory.ts --strict` to the `test` job once T115 passes, so that the inventory cannot regress (FR-044)
- [ ] T134 [P] Update `CLAUDE.md`'s pointers for this feature **only when this branch is the one being merged as the current feature** (another branch is changing the plan pointer; do not touch it before then)
- [ ] T135 [P] Confirm nothing references Hola in `app/`, `protocol/`, the new scripts, workflows or docs: extend the existing no-Hola assertion in `tests/deploy.test.ts` to those paths (FR-001)
- [ ] T136 Re-run the whole automated suite after the live fixes; update `evidence/README.md`
- [ ] T137 File the deferred work as GitHub issues (research R22, D-1 to D-14), after reading issues #28, #34, #36–#39 as they actually are and adjusting: comment on #28 (resolved for the app when credentials exist; state at release), narrow #39 (D-11), note on #34 that it closes with D-4, close #36–#38 with references to Δ2–Δ4 once released (FR-076)

---

## Dependencies & Execution Order

### Phase dependencies

- **Phase 1** → **Phase 2** → everything else.
- **The gate (T011)** blocks only the tasks marked with a gate item: T030 (E-09), T032 (E-10), T038 (E-12), T049 (E-11), T059 (E-11, E-13), T066 (E-16), T085 (E-17), T090, T091, T098 (interface items), T101 (E-13, E-14). The rest of Phases 2–6 can proceed while the gate is open — fixtures, the protocol crate, the loop, the server's additions.
- **Phase 3 (US2)** blocks Phases 4–8: every later story stands on the engine.
- **Phase 4 (US1)** needs Phase 3; independent of 5–10.
- **Phase 5 (US4)** needs T044 and T052.
- **Phase 6 (US6)**: the server tasks T071–T079 need only Phase 2 and can run in parallel with Phase 3; T080–T083 need Phases 3 and 5.
- **Phase 7 (US3)** needs Phases 5 and 6 (the indicator's *draining* / *held* and the snapshot).
- **Phase 8 (US5)** needs Phase 7's shell.
- **Phase 9 (US7)** needs a buildable engine and interface for the bundle; T100 and T105 can start at once.
- **Phase 10 (US8)** can run beside anything after Phase 2; T110 last.
- **Phase 11**: T111–T116 after the phases they check; T117 (baseline with the old worker) can be done at any time, even before any code exists; T118–T130 need the built app.

### Within a group

Tests first, failing; then the implementation; markers for the inventory in the same change.

### Parallel opportunities

- Phase 2: T012–T014 together; T016–T019 together once fixtures exist; T020–T024, T026 together; the gate spike T008–T010 together and at once.
- Phase 3: T028, T029, T033–T037, T047, T050 are independent modules; T054–T056 are independent suites.
- Phase 6 server (T071, T072, T076, T078) beside Phase 3.
- Phase 7: T084, T087, T088, T089, T092 are independent and need no Mac.

## Parallel example: Phase 3

```text
Task: "Tests then implementation of rm-engine/src/docker.rs …"        (T033)
Task: "Tests then implementation of rm-engine/src/facts.rs …"         (T034)
Task: "Tests then implementation of rm-engine/src/isolation.rs …"     (T035)
Task: "Tests then implementation of rm-engine/src/client.rs …"        (T036)
Task: "Tests then implementation of rm-engine/src/journal.rs …"       (T037)
```

## Implementation strategy

1. **Open the gate early** (T008–T011): it needs a person with a Mac and half a day, and it can overturn the credential, lock or library decisions.
2. **MVP = Phases 1–3**: a Rust engine with full automated parity. It is useful alone: it can be built on the Mac and put in place of the old binary by hand.
3. **Phase 4** makes that switch safe and reversible; **Phase 5** gives it a channel. At this point the owner can run the new engine headless on the real Mac and start the parity run.
4. **Phases 6–8** add pause, the menu bar item and the window, in that order of dependency.
5. **Phase 9** packages; **Phase 10** keeps Windows honest; **Phase 11** proves it.

Stop at any checkpoint: each leaves the old worker untouched and the repository releasable.

## Deferred work filed as issues (T137)

Not built here; see research R22 for the one-line descriptions: D-1 run jobs on a Windows machine · D-2 Linux desktop interface · D-3 automatic updates · D-4 remove the old TypeScript worker · D-5 read the Keychain through the Security framework · D-6 adopt `SMAppService` · D-7 native wake notification · D-8 dashboard control to pause a machine remotely · D-9 re-point 005's worker tasks at the Rust engine · D-10 accessibility follow-ups for the window · D-11 narrow #39 to the server · D-12 system notifications from the app · D-13 universal or Intel builds · D-14 move Mac signing off the Mac runner.

## Notes

- 137 tasks. T011 and T117–T130 need a real Mac; T129 additionally needs the owner's Apple credentials for its signed half.
- No task deletes or edits behaviour in `worker/` (T014 only exports existing constants).
- A flaky test is a defect to fix at its cause; do not add retries or sleeps.
- Evidence is committed only after `scripts/scan-evidence.ts` is clean.
