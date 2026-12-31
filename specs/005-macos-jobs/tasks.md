# Tasks: macOS Jobs — One More Offering of a Host

> **Revised on 2026-12-29 onto hosts and offerings, and again the same day for the evaluation's report.** Increment A's boxes are ticked where the operator **reported** the row as carried out (reported, not verified by us — [evidence/tart-evaluation.md](./evidence/tart-evaluation.md)). Increment B was built on 2026-12-30 after A-15 read GO (the owner's words: "go on building the Tart kind"); boxes of B and C are ticked where the thing is built and tested against the scripted stand-in, with what differs said on the line. Nothing has run on a Mac. Xcode is out of scope.

**Order**: A before everything; nothing of B is merged before A-15 reads GO. A-16 and A-17 are reported, so T020 and T021 no longer wait. Then C, then D.

## Increment A — The evaluation on the owner's Mac (no product code)

- [x] T001 A-01 The Mac, and Tart installed — reported
- [x] T002 A-02 The installed version and the licence shipped with it — reported
- [ ] T003 A-03 The licence answers (**blocking**) — Tart's: reported fine. **Open: the licences of what the base image contains — the owner's** — **Reconciled 2026-12-31:** the owner's answer: the licences of what the base image contains are "already read and accepted" by the owner (the owner's statement, not verified by us); the enable command still asks on the Mac. Unticked until the record (A-03, second half) and the guide carry it: #156
- [x] T004 A-04 Apple's sentence, and the measured number of guests — reported: two; the purposes as in FR-027
- [x] T005 A-05 The image pulled: time, disk, its settings — reported, for `macos-tahoe-base`
- [x] T006 A-06 A guest measured from inside — reported (Xcode not measured; out of scope)
- [x] T007 A-07 Clone and start times, three times — reported
- [x] T008 A-08 Disk per guest; clean teardown; nothing of the owner's pruned — reported
- [x] T009 A-09 Memory of an idle and a working guest — reported
- [x] T010 A-10 Delivery by standard input: intact, and in no log — reported
- [x] T011 A-11 Sleep — **not measured**: the owner does not want the Mac put to sleep. Stays unproven; the documentation says so — **Reconciled 2026-12-31:** closed as **not applicable by the owner's choice** — no sleep test will be run; nothing was measured and nothing is claimed. The guides say: sleep behaviour is unmeasured, keep a serving Mac awake (#157)
- [x] T012 A-12 What a guest can reach, on each network option — reported
- [x] T013 A-13 A guest across the end of the process that started it — reported
- [x] T014 A-14 Clean up — reported
- [x] T015 A-15 GO or NO-GO (**blocking**) — **GO**, the owner's words, 2026-12-30: "go on building the Tart kind"
- [x] T016 The design revised for what was reported ([research R15](./research.md))
- [x] T017 A-16 A real job with the runner detached inside the guest — reported: passed
- [x] T018 A-17 A guest and its job across a worker restart — reported: passed with its own session or `AbandonProcessGroup`; case 5 not run

**Checkpoint**: A-15 GO and T003 answered. Otherwise stop. — A-15 reads GO; **T003's second half is still open** and was not answered by the GO: it stays the owner's.

## Increment B — The `tart-vm` method on the launch-method seam

Files: `shared/offerings.ts`, `shared/macos.ts`, `src/core/offerings.ts`, `worker/methods/tart-vm.ts`, `worker/methods/tart-scripts.ts`, `worker/probe-listener.ts`, `worker/methods/index.ts`. Every test uses the recording command runner (`worker/testing.ts`) or the stand-in; no Mac is needed. The seam is `worker/method.ts`; nothing in `worker/loop.ts` or on the server is to learn the word "tart".

**First, what A-16 and A-17 fixed:**

- [x] T020 `LAUNCHER` in `worker/methods/tart-scripts.ts`, one constant text with no interpolation, as [research R8](./research.md): read one line from standard input; export it for the runner only; `perl -e` (fork, `setsid`, streams reopened, `exec`) the supervisor that runs `./run.sh` and then `sudo -n /sbin/shutdown -h now`; wait for `pgrep -f bin/Runner.Listener`; print `started` or `failed`. A snapshot test pins the text; a test that it contains no `$`-substitution of anything from outside and no value of the server's — **built (`worker/methods/tart-scripts.ts`); also run once on Linux with a stand-in `run.sh`**
- [x] T021 The command runner's `detached` option (`worker/run.ts` and the recording runner in `worker/testing.ts`): started in a new session, standard streams to a named log file, not waited for. `guestStart()` in `worker/methods/tart-vm.ts` uses it with the recorded absolute path of `tart` and `PATH` = the recorded Softnet directory then the system's. Unit test with the injected runner: the option, the exact argument list and the environment. The live proof is C-16; the fallbacks of [research R9](./research.md) are not built unless it fails — **built as `RunOptions.detached` in `worker/exec.ts` (node:child_process `detached`), with one fallback behind `--own-session perl`; `AbandonProcessGroup` and a transient launchd job are **not** built. Live proof: C-16, pending**
- [x] T021a `running-man-worker macos enable` / `disable`: resolves `tart` and the directory of `softnet` in the owner's shell, shows and records them (worker settings; no secret), refuses when either is absent with what to install; nothing is searched for at run time, and a recorded path that no longer answers makes the offering not launchable. CLI tests — **built (`worker/macos-cli.ts`), with `--acknowledge-own-use` and `macos status [--probe]`**

**The offering on the server:**

- [x] T022 Add the row `macos/arm64/tart-vm` to `shared/offerings.ts` (labels `macOS`, `ARM64`, `tart-vm`; no `launchTtlMs`); reserve `macOS` and `tart-vm`; tests: `confusable()` empty, the label table of FR-011 both ways, a host label equal to a reserved one refused, `macos-latest` in no label set — **built; `launchTtlMs` left at the default**
- [x] T023 [P] `shared/macos.ts`: `MacosGuestFacts`, `MacosNetworkFacts`, `evaluateMacos` (pure). One test row per refusal: not macOS, not arm64, translated, not a virtual machine, the Mac's own hardware identity, a share present, runner not ARM64, agent absent, `softnet_missing`, `host_reachable_from_guest`, `guest_dns_unavailable`; a missing fact fails; `hostWord: "not_measured"` leaves the check incomplete — **built (`shared/macos.test.ts`, one row per refusal)**
- [x] T024 `judge()` in `src/core/offerings.ts` uses it; claim and check tests with stand-in facts: refused before any registration; three equal refusals hold this offering only; a `container_exited` with an unknown exit code is settled from GitHub's record, for a finished, a failed and a cancelled job (FR-030) — **built; FR-030 for a finished, a failed and a cancelled job in `worker/tart-loop.test.ts`. "Three equal refusals hold this offering only" is the seam's existing rule and has no macOS-specific test**
- [x] T025 [P] Hold and refusal sentences for the new codes; test that each is distinct (SC-006) — **built**

**The method in the worker** (each task names the member of `LaunchMethod` it implements):

- [x] T026 `measure({ purpose: "poll" })` and `offerings()`: `tart --version`, `softnet` present, `tart get running-man-macos --format json`, the login session, `df` for free disk (20 GB per guest allowed, else `max` lowered and the reason said); the offering is reported only when all were measured; `max = min(the owner's number, 2)`. Tests: tool absent → no offering, no error; image absent → offered as not launchable with the reason; Softnet absent → `softnet_missing` — **built; the login session is **not** measured separately (a guest that cannot start says so); `softnet` presence is `test -x`, its version is not measured**
- [x] T027 `worker/probe-listener.ts`: listen on an unused port on all addresses, hand out one random word, say whether it arrived within a bound, close. Injected clock and socket factory; tests: arrives, does not arrive, port taken — **built: `worker/methods/probe-listener.ts`, the same file as the engine-runner branch's**
- [x] T028 `measure({ purpose: "check" })`: a probe guest (clone, start, wait, the measurement script, the probe script sending the word to the gateway address and to each of the Mac's addresses, `github.com` resolved and reached), removed in every outcome. Tests over the recorded calls: the address and port are validated shapes and the only values on a command line; arrived → `host_reachable_from_guest`; not run → incomplete — **built, plus a control start of the test guest without the block (an addition to the contract's argument lists), findings kept per image fingerprint**
- [x] T029 `place`: `CEILING = 2` counting every running guest of any owner; the memory rule of [research R6](./research.md) with **configured** sizes, never resident ones. Table test with the reported numbers: 36 GB, engine 23.6 GiB, 8 GB guests → first allowed, second declined with "43.6 GB needed of 36"; engine 16 GiB → second allowed; no engine → two allowed; Linux runners bounded at 4 GB × 2 → second allowed — **built, with the worked example as a test**
- [x] T030 The guests' ledger (`running-man-<runner id>`): written before clone, removed after delete; ownership tests including a look-alike name and a guest of the owner's — **built**
- [x] T031 `ready`: clone (`TART_NO_AUTO_PRUNE=1`), `guestStart()` with exactly `--no-graphics --no-audio --no-clipboard --net-softnet --net-softnet-block=@host`, wait for the agent at most 90 s on the injected clock, measure inside. Tests: never answers → removed, nothing claimed, the time said; stopped midway → removed; refused → removed; "exceeds the system limit" mapped to the ceiling's reason — **built**
- [x] T032 `run({ jitConfig })`: `tart exec -i <vm> /bin/bash -c LAUNCHER` with the configuration on standard input; `started` → returns; `failed`, nothing, or a non-zero status → a failed start with that word. The leak test: the value appears in exactly one place — the standard input of one call — and in no argument list, environment, log line, event, ledger, file or evidence — **built, with the leak test also for a failing `tart` and a launcher that prints `failed`**
- [x] T033 `wait` and `list`: a runner has ended when its guest is no longer running in `tart list`; the exit is reported as unknown, always. `job()`: `tart exec <vm> /usr/bin/pgrep -f bin/Runner.Worker` → 0 running, 1 none, anything else (2: the guest is stopped or gone) unknown, and unknown declines a retire. Tests for each, and that no code path reads an exit status as an outcome — **built**
- [x] T034 `remove`, `removeInstance`, `sweep`, `leftovers`: stop and delete; a guest with no claimed runner is removed at reconciliation; the owner's guests are reported as unrecognised and never touched — **built**
- [x] T035 The exact-argument-list test and the deny-list of `contracts/worker-cli.md` §2, over every call the method can make — **built** (`worker/methods/tart-allow.test.ts`, "the deny-list of the contract, over every call"): the list is read from the contract's own sentence; every shape, every shape bent one edit that the allow-list lets through, every `tart` call site in the source, and every call of a whole life of the kind on the stand-in (the owner's commands and the worker's process, with failures) is held against it. The sandbox kind has the same for its commands (`worker/methods/sbx.test.ts`, "an allow list: only the exact commands the method builds can be run at all") — #201
- [x] T036 Register in `worker/methods/index.ts`. The real loop with this method (recorded commands) and the container method together, as `worker/two-offerings.test.ts` does with the stand-in: both started; the machine's maximum across both; the engine stopped → macOS goes on (`unable: ["docker-container"]`); `tart` failing → Linux goes on; a worker restart adopts a running guest by name (`running-man-<runner id>`) and waits for it, deletes a stopped one and reports its end; no second registration — **built: registered only in the Apple Silicon build (`worker/build.test.ts` checks all four targets); `worker/tart-loop.test.ts`**
- [x] T037 [P] `protocol/host-lifecycle/` vectors for the offering's report, its facts and its declines — **built**: `macos.json` (the offering, the ceiling, the keys, every hold with its sentence) and `vectors/macos-offering.json` (a case for each hold, an accepted report and claim, a machine that is not one, a check that could not be completed), written by `scripts/lifecycle-vectors.ts` and run in `tests/integration/host-lifecycle.test.ts` — against the judgement, and, for each case that says how a Mac comes to it, against the worker's own report on the stand-in — #201
- [x] T038 [P] Frontend: the offering's card with the measured macOS and runner versions; no new component — **built: the hold with its command, the measured lines and the permitted-use note on the kind's row (`OfferingRow.tsx`)**

## Increment C — The owner's commands, documents, workflows

- [x] T040 `limit --offering <key>`, `macos image`, `check --probe`, `check --macos-image`; CLI tests — **built**, with one thing kept as it was: `macos status --probe` is the test of the recorded image (there is no `check --probe`). `macos image` shows the image and both fingerprints; `macos image <name>` records another local image only while no guest of this worker exists; `check --macos-image <name>` tests another local image and changes nothing (`worker/macos-image.test.ts`). **LIVE VALIDATION PENDING** on a Mac: T-90 to T-92 of the by-hand checklist — #200
- [x] T041 [P] `docs/macos-jobs.md`: what the offering is for (FR-027, in the owner's reported words); what the owner installs and accepts (Tart; Softnet's setuid program and the DHCP lease — [plan.md](./plan.md)); the image, `--concurrency`, DNS in the image, its update routine; disk and memory with the worked example; labels and `macos-latest`; a Mac with both kinds; sleep unproven; what is not covered (Xcode, signing, caches) — **built**
- [x] T042 [P] `docs/proof-workflow/running-man-macos.yml` and `running-man-macos-isolation.yml` (the second tries the Mac by gateway and by address, and a device on its network, and must fail to reach each) — **written**, with the addresses as inputs; `tests/integration/workflows.test.ts` holds their shape and runs the script of the tries with a stand-in for `nc`. **LIVE VALIDATION PENDING**: neither has run in a guest (T-93, T-94) — #202
- [x] T043 `docs/hosts.md`, `docs/mac-worker.md`, `docs/capacity.md` updated; docs test green — **built**
- [x] T044 File the issues of [research R14](./research.md) — **not filed** (no GitHub writes in this increment); the list is in the increment's report — **Reconciled 2026-12-31:** filed: a cache between jobs #198; per-offering "Last check" #185; Xcode and an owner-built image as documented paths #205; sleep #157 (not applicable by the owner's choice); the Rust worker's port #152 (parked)

## Increment C — Onto main with the engine kind (013), and the lessons of its two security reviews (2026-12-30)

As built; [contracts/worker-cli.md §5](./contracts/worker-cli.md) says where earlier sections no longer hold.

- [x] T045 Merged onto main: the hold in the view, the dashboard row and its `WithCommands`, `limit --offering` (one command, a ceiling for each kind), `methodsOf`, `MAX_MEASURED_KEYS`, the host's last-check rule, the probe listener, the fleet-wide `label_collision` and the re-check at the claim are main's. Kept: `outlives`, `RunOutcome.left`, the `detached` start, settlement from GitHub's record, and re-sending offerings after a check (`reportsAfterCheck`)
- [x] T046 Every question in a guest answers with a word (`JOB`, `PROBE`'s `probe=done`); a failed tool or an empty answer is "cannot tell". A guest is ended, listed as gone, swept or deleted only on two listings a pause apart
- [x] T047 The probe fails closed: control before and after, a completed script, a listener that could receive (main's tri-state `read`, and the worker's own word before and after), a word for each address and start on standard input; the Mac's other addresses "not measured" without their own control
- [x] T048 The probe's age: in memory, monotonic, made again at 30 minutes (while no guest holds a runner; T049d), no launch past 60
- [x] T049 An exact allow list for every `tart` call, fuzzed
- [x] T049a A listing with an entry of unknown shape is not read; the image's fingerprint is measured at the place and before the clone; `hold_detail` and `sep.observed` are keys of fixed sentences; a guest's own words travel only as plain short values
- [x] T049b The Mac's free disk, and what the guests allowed need, as figures of the kind's own; the Activity sample unchanged
- [x] T049c A guest made ready for a claim the server refuses is removed at once (it would outlive the worker)

### After the independent security review (2026-12-30)

As built; [contracts/worker-cli.md §6](./contracts/worker-cli.md) says where earlier sections no longer hold.

- [x] T049d A test guest is never beside a guest that holds a runner: one step under a lock file for both records; `place`/`ready` closed for a test; `test_pending` said plainly; the server makes room without touching the target; `--probe` refused while a guest holds a runner
- [x] T049e The test sends after the guest's network works, and again; IPv6 and UDP port 53 with controls of their own; the card says exactly what was tried, and how many addresses were not
- [x] T049f A bound and a stop signal on every `tart` call; a timeout is "no answer"; a frozen agent or a silent Tart costs the loop one bound now and then
- [x] T049g `TART_HOME` as recorded on every call, in an environment of the worker's making; helper programs by absolute path; `macos enable` through the same function as every other `tart` call
- [x] T049h What a test stands for (image, Tart's version, the softnet program, paths, flags); cleared on wake and when the clocks disagree; the fingerprint also covers the first and last MiB of the disk
- [x] T049i The ledger: a lock file across processes; a name is recorded only after a listing showed no machine of it; the ceiling of 2 as one shared constant the server applies too; `MACOS_KEYS` cannot outgrow a report
- [x] T049j A test for each control the review found unguarded; bounded waits in the method's tests; a stricter stand-in
- [ ] T049k The reviewer's live questions, rows T-70 to T-89 of [the checklist](./evidence/acceptance-tart-mac.md): all pending — **Reconciled 2026-12-31:** live validation: #133

## Increment D — Live acceptance and polish

- [ ] T050 [quickstart.md](./quickstart.md) section C, C-01 to C-17, with redacted evidence saved and [evidence/README.md](./evidence/README.md) filled — **Reconciled 2026-12-31:** live validation: #133
- [ ] T051 Revisit the constants against what the acceptance measured (90 s ready bound, 4 GB reserve, 20 GB disk per guest), with a test for each — **Reconciled 2026-12-31:** #204
- [ ] T052 `bun scripts/scan-evidence.ts specs/*/evidence` clean — **Reconciled 2026-12-31:** with the live run: #133
- [ ] T053 Release note: first paragraph says what a Mac with both kinds changes for a workflow that names only the host's label — **Reconciled 2026-12-31:** with the live run: #133
