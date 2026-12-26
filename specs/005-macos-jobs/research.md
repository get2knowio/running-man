# Research: Run macOS Jobs on the Paired Mac

**Feature**: `005-macos-jobs` | **Date**: 2026-12-25 | **Spec**: [spec.md](./spec.md)

Every reuse or change claim below cites the code as it is at `1983aff` (002's implementation). 003 and 004 exist as documents only, so anything of theirs is cited by document, never by code line. Three markers are used throughout:

- **Verify in implementation** — a detail that a test against a stand-in can settle while the code is written.
- **LIVE VALIDATION PENDING** — something only a real Mac, a real guest or real GitHub can show. Never described as done.
- **Changes 002 / Changes 003 / Changes 004** — a decision of an earlier feature that this feature alters. All are collected in R17.

A naming note before anything else. The spec, following the source prompt, says **target** for "one thing the Mac offers runners as". 003's data model already uses `target` for a number — the desired runner count (`capacity.target`, `PUT /api/capacity { target }`). To keep both, the design documents call the spec's "target" an **offering** (002's own term, "Runner Offering", 002 spec Key Entities) with the two keys `linux` and `macos`, and keep 003's `target` for the count. The dashboard says "Linux target" and "macOS target"; the code and the API say `offering`.

## R0 — What this feature stands on, and what is not yet proven

| Layer | State | What 005 relies on |
| --- | --- | --- |
| 002 first ARM64 job | Implemented; automated tests pass; **live validation pending** (issue #16, `specs/002-first-arm64-job/evidence/README.md`) | Pairing, the worker long-poll, launch ticket → measured facts → `claim` → server re-evaluation → JIT minted only on pass, cleanup, evidence |
| 003 capacity control | **Not implemented** (spec, plan, tasks) | Desired state per pool, the control step, slots, retirement, drain confirmation, the local maximum, commands derived from saved state, several launches at once in the worker |
| 004 recovery and qualification | **Not implemented** (spec, plan, tasks) | Reconciliation and the launch gate, the ownership rule, interrupted jobs, holds and **Retry now**, preflight checks, the login service, Keychain storage, `CommandRunner` standard input, the local `cleanup` command |
| Tart, its guest agent, Softnet, a macOS guest image | **Never run by this project.** Read from source only (R1) | The whole macOS execution method |

**Decision**: 005 is implemented after 003 and 004 are complete and green, and after the Tart evaluation (R3) is recorded as **GO**. tasks.md begins with those three gates. Nothing in this document that concerns a real Mac is a measurement; where a number appears for the macOS path it is a provisional value the gate replaces.

**One inherited unknown is now load-bearing twice.** 002 passes the one-job configuration to the runner in the environment variable `ACTIONS_RUNNER_INPUT_JITCONFIG` (`worker/docker.ts:11`, `:37-54`) and has not yet seen a real runner accept it (002 live validation pending). The macOS path relies on the same variable (R8). If 002's live run shows the runner does not honour it, both paths change together.

## R1 — What was read about Tart, and what could not be verified

No Mac was available and only `github.com` and `raw.githubusercontent.com` were reachable. `tart.run`, `apple.com` and the GitHub API for these repositories were not. Everything below was read from source on 2026-12-25; nothing was executed.

| Repository | Revision read | Licence file at that revision |
| --- | --- | --- |
| `cirruslabs/tart` | `8d593cdecdc9c3c77b3183acd072ff4caee45b4d` (commit dated 2026-12-10) | `LICENSE`: "Functional Source License, Version 1.1, ALv2 Future License" (FSL-1.1-ALv2), "Copyright 2022-2026 OpenAI" |
| `cirruslabs/softnet` | `1736ab2…` (HEAD) | `LICENSE`: FSL-1.1-ALv2 |
| `cirruslabs/tart-guest-agent` | `9feaf9a…` (HEAD) | `LICENSE`: FSL-1.1-ALv2 |
| `cirruslabs/macos-image-templates` | `e3586db155306e699191a96a3bf367df38e6b010` (2026-12-15) | MIT — for the templates only |

**Licence terms as read** (`LICENSE` in `cirruslabs/tart` at the revision above). The licence grants the right to use, copy, modify and redistribute the software for any **Permitted Purpose**, which is any purpose other than a **Competing Use**: "making the Software available to others in a commercial product or service that: 1. substitutes for the Software; 2. substitutes for any other product or service we offer using the Software …; or 3. offers the same or substantially similar functionality as the Software". Permitted purposes are stated to include "for your internal use and access", non-commercial education and research, and professional services provided to a licensee. Redistribution must include or link the terms. Each version converts to Apache-2.0 "on the second anniversary of the date we make the Software available". The repository's README and install instructions now point to `openai/tart` (`brew install openai/tools/tart`); the header of `docs/blog/posts/2023-02-11-changing-tart-license.md` reads "As of June 5, 2026, Tart is maintained by OpenAI and licensed under FSL-1.1-ALv2". **The older Fair Source terms that post describes (free under a CPU-core threshold, paid tiers above it) are superseded and must not be quoted as current.**

**Reading, not advice**: Running Man does not ship, embed or redistribute Tart; the Mac owner installs it and the worker invokes it for the owner's own jobs. That reads as internal use. Whether offering Running Man to others ever amounts to a "substantially similar" service is a question for the project owner, and the gate (R3, item G-03) records an explicit answer by a named person. The same applies to Softnet and the guest agent.

**Facts read from the sources** (file names relative to `cirruslabs/tart` unless stated):

- Host: Apple Silicon, macOS 13.0 or later. `tart exec` requires host macOS 14 or later **and** the Tart Guest Agent running in the guest. On macOS 15 and later hosts a VM can only be run with an unlocked `login.keychain` (`docs/faq.md`, "Headless machines") — compatible with 004's choice of a LaunchAgent in the owner's login session (004 research R11), and one more reason nothing runs while nobody is logged in.
- Commands (`Sources/tart/Commands/`): `clone <source> <new>` (pulls from a registry if `<source>` is a remote name that is not cached; prunes the cache after cloning unless `TART_NO_AUTO_PRUNE` is set, `Clone.swift:15`, with `--prune-limit` / `TART_CLONE_PRUNE_LIMIT`, `Clone.swift:40-41`); `run <vm>` with `--no-graphics` (`Run.swift:71-74`), `--no-audio` (`:90`), `--no-clipboard` (`:96-99`), `--dir` host directory shares (`:165`), `--net-softnet` (`:201`), `--net-softnet-allow` / `--net-softnet-block` (`:219`, `:230`), `--net-host` (`:264`); `exec [-i] [-t] <vm> <command…>` — `-i` "Attach host's standard input to a remote command" (`Exec.swift:17`), exits with the remote exit code, carried over the VM's control channel rather than the network; `stop [-t seconds]` (`Stop.swift:12`); `delete <vm>`; `list --format json [--source local|oci]`; `get <vm> --format json` (fields include `OS`, `CPU`, `Memory`, `Disk`, `Size`, `Running`, `State`); `set`; `pull`; `ip`.
- VMs live in `~/.tart/vms/`, the registry cache in `~/.tart/cache/OCIs/`.
- When the host cannot run another VM, `tart run` reports "The number of VMs exceeds the system limit" (`Run.swift:605-626`, from `VZError.virtualMachineLimitExceeded`). **The number itself — two macOS guests — appears nowhere in what was read.** It is an assumption (spec Assumptions), as is the reading of Apple's software licence that permits macOS guests on Apple hardware.
- Softnet (`cirruslabs/softnet` `README.md:5-11`): a userspace packet filter. A guest may send only from its own MAC and assigned IP, **to globally routable IPv4 addresses and to the gateway address of the vmnet bridge**, and may receive anything. It needs its binary on `PATH` and either the SUID bit or passwordless `sudo` (`README.md:58-63`). Tart's FAQ (`docs/faq.md:66-74`) says that with the default NAT a guest reaches a host service bound to `0.0.0.0` through the router address. **The gateway address belongs to the Mac.** What was read therefore does not establish that Softnet stops a guest reaching services the Mac binds on all interfaces — see R9; this is the largest open question in the design.
- Images (`cirruslabs/macos-image-templates`): `ghcr.io/cirruslabs/macos-{tahoe,sequoia,sonoma,…}-{vanilla,base,xcode}:latest`; about 25 GB to download; user `admin` / password `admin`, automatic login, Remote Login (SSH) enabled, passwordless `sudo`. The `base` template installs Rosetta (`templates/base.pkr.hcl:78`), the Actions runner for `osx-arm64` into `~/actions-runner` (`scripts/install-actions-runner.sh`, `templates/base.pkr.hcl:96`) and the guest agent as a LaunchAgent (`data/tart-guest-agent.plist`, `--run-agent`). Templates build with 4 CPUs, 8 GB memory and a 50 GB disk; a VM defaults to 2 CPUs and 4 GB.

**Not verified — each is an item of the gate (R3) and stays PENDING until measured on the Mac**: the Mac's macOS version and the guest versions it can run; free disk and the disk one job costs; memory; time to clone, to boot and to an answering guest agent; whether teardown leaves anything; whether `tart exec -i` hands standard input intact to a shell that reads it; whether a detached `tart run` and an in-guest runner survive a worker restart; whether the clipboard is shared under `--no-graphics` when `--no-clipboard` is absent; whether `tart clone` of a local VM gives the clone a new MAC address; the runner's path and Mach-O layout in the image; whether Softnet with SUID works under a LaunchAgent; the reachability question above; the two-VM limit and Apple's licence text.

## R2 — How the offering is modelled today, and what has to give

002 recorded the four facts separately, as the prompt for this feature assumes — but with a single possible value each:

- The columns exist: `runner_os`, `runner_arch`, `execution_method` (`src/db/schema.ts:89-91`), typed on `Runner` (`src/db/runners.ts:26-28`, mapped `:94-96`).
- Their values are literals in the INSERT: `'linux', 'arm64', 'docker-container'` (`src/db/runners.ts:140-142`); `NewRunner` has no field for them (`src/db/runners.ts:125-134`).
- The labels are a constant: `FIXED_LABELS = ["self-hosted", "linux", "ARM64"]` (`shared/labels.ts:7`), appended to by `buildLabels(deploymentLabel)` (`shared/labels.ts:20-22`), called once when a runner is created (`src/core/start.ts:63-77`).
- Settings hold one label and one image (`src/db/schema.ts:47-55`; `Snapshot.settings`, `shared/snapshot.ts:55`).
- The facts the worker measures are shaped for a Linux container: `Facts { host, engine, image, runnerBinary }` (`shared/verification.ts:32-64`), and the checks are container checks (`shared/verification.ts:262-270`).
- They are shown separately already: `RunnerView` (`shared/snapshot.ts:16-18`), the evidence export (`src/core/evidence.ts:49-51`), the runner card (`frontend/src/components/RunnerCard.tsx:83`), the runner record (`frontend/src/pages/RunnerRecord.tsx:70-72`).

**Decision**: introduce `shared/offerings.ts` — one table with two rows — and derive everything above from it:

| Key | `runner_os` | `runner_arch` | `execution_method` | Fixed labels | Default deployment label | Launch ticket | Evaluator |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `linux` | `linux` | `arm64` | `docker-container` | `self-hosted`, `linux`, `ARM64` | `running-man-mac` | 2 min | 002's `evaluate` |
| `macos` | `macos` | `arm64` | `tart-vm` | `self-hosted`, `macOS`, `ARM64` | `running-man-macos` | 10 min | `evaluateMacos` (R7) |

`runners` gains an `offering` column; `createRunner` takes the offering and writes its three facts instead of literals; `buildLabels(offering, deploymentLabel)` replaces the constant. `runner_os` for a macOS runner is written from the offering at creation — a runner row exists before anything is measured (`src/core/start.ts:63-77`) — and FR-008's "the ones measured for that runner" is met by showing the **measured** guest facts stored in `verification` at claim time (`src/core/claim.ts:37-42`) beside the offering, and by refusing the claim when they differ (R7). No runner can reach `waiting` with a measured operating system that differs from its row.

**Rationale**: every place that would otherwise grow an `if macos` reads one table; the Linux row reproduces today's literals exactly, which is how "Linux unchanged" (FR-004) becomes a test (the existing 002 tests keep passing with the offering defaulted).

**Alternatives considered**: a second host record for "the Mac as a macOS host" — rejected: 002 FR-033 says host identity does not change with what it offers, pairing is per machine (`hosts_one_active`, `src/db/schema.ts:72`), and the local maximum is per machine. A free-form offering registry in the database — rejected: two offerings, both code-defined; multi-host and more offerings are out of scope.

## R3 — The evaluation gate comes first

**Decision**: one recorded, live go/no-go gate — [evidence/tart-evaluation.md](./evidence/tart-evaluation.md) — is the first work of the feature after the prerequisite checks. It needs the Mac and about half a day; it needs no Running Man code (it uses `tart` by hand and one throw-away GitHub registration). Until it reads **GO**, everything specific to Tart is blocked — verification, the launch path, isolation, recovery — and every value below is **LIVE VALIDATION PENDING**. What contains nothing specific to Tart may proceed meanwhile: offerings as data, and the two independently controlled offerings sharing one limit (R2, R4).

| Id | Measure on the Mac | Provisional threshold for GO |
| --- | --- | --- |
| G-01 | Mac model, chip, memory, macOS version | Apple Silicon; macOS 14 or later (needed by `tart exec`) |
| G-02 | Tart, Softnet and guest-agent versions installed; how they were installed | Recorded; become the minimum supported versions |
| G-03 | Licence terms of Tart, Softnet, the guest agent, the guest image and of running macOS as a guest, read on the day from their sources, with a statement by a named person that this use is permitted | Statement present. No statement → NO-GO |
| G-04 | Guest image chosen; its macOS version and build; download size; time to obtain; the exact preparation steps (R6) | A guest whose version the Mac can run; steps reproducible from the notes |
| G-05 | Disk: the base image; one running job's clone at start and after a build; free space after teardown compared with before | Teardown returns to within 1 GB of the starting free space |
| G-06 | Memory and CPU: one guest idle and under the proof job, with a Linux runner container busy at the same time | The Mac stays usable; no swap storm. Sets the readiness thresholds of R5 |
| G-07 | Startup: `tart clone` → `tart run` → guest agent answers → runner shown online in GitHub, five repetitions | Agent answers within 3 min and runner online within 5 min in all five (FR-037, SC-003). Slower → the bounds are revised before GO, or NO-GO |
| G-08 | Teardown after success, after `tart stop` mid-job, after `kill -9` of the `tart run` process, after a sleep | `tart list` shows no clone; `~/.tart/vms/` has no directory for it; no `softnet` or `tart` process left |
| G-09 | One-job configuration delivery (R8): write a known string to `tart exec -i`; confirm the guest receives it byte for byte; confirm it is absent from `ps` on the Mac, `ps` in the guest, Tart's logs and the guest's disk | Present in the runner's environment only. Any other sighting → NO-GO for that delivery path |
| G-10 | The runner accepts the configuration from the environment variable and takes exactly one job | Proof workflow passes on a hand-started runner in a guest |
| G-11 | Isolation (R9): from a job, list mounts; read the clipboard; connect to a listener the owner starts on the Mac bound to `0.0.0.0` via the gateway address; connect to another LAN device; connect to a Linux runner container and to a second guest | No host folder; no clipboard; **every connection except to the internet fails** |
| G-12 | Softnet prerequisites: SUID installation works under a LaunchAgent; what `tart run --net-softnet` reports when Softnet is missing | Works without passwordless `sudo` |
| G-13 | Concurrency: start a second and a third guest | Second starts (if the owner wants 2); the error text when the limit is reached is recorded and matches the detector of R10 |
| G-14 | Worker-restart survival: start `tart run` detached, start a long command through `tart exec`, kill the parent | Recorded either way; decides R12's adoption path |
| G-15 | Guest facts (R7): the output of the measurement script in the chosen guest; the runner program's first bytes | Matches what `evaluateMacos` expects; constants adjusted otherwise |
| G-16 | Sleep: sleep the Mac 1 min and 20 min with a guest idle and with a job running | Recorded. Informs R12; not a GO criterion |

**On NO-GO** (FR-020): the macOS offering is not built beyond that Tart-neutral part and stays unable to launch; the record states which item failed and the measurement; the decision returns to the user; one tracked issue is opened naming the next candidate. **Named next candidate**: driving Apple's Virtualization framework directly through a small purpose-built helper (or another Virtualization-framework front end, such as Lima's `vz` macOS guests if they exist by then), evaluated under the same sixteen items. **Never a candidate**: a runner process in the owner's session, a persistent "build user" account on the Mac, or a long-lived VM reused between jobs (FR-018).

**A partial failure has a narrower named fallback**: if only G-11's gateway connection fails to be blocked, the question to the user is specifically whether to ship with an added block rule (R9) once that rule is measured to work — not whether to drop isolation.

**Alternatives considered**: building first against stand-ins and evaluating at the end — rejected: the request says "evaluate … first", and five design choices (delivery, adoption, readiness thresholds, time bounds, isolation flags) depend on the answers. Treating the documentation read in R1 as the evaluation — rejected: it measures nothing on this Mac.

## R4 — Two offerings, one Mac: desired state and the shared limit

003 keeps one desired state per host: a `capacity` row keyed by `host_id` with `enabled`, `target` and the drain and back-off columns, one pure `planCapacity`, and a local maximum reported by the Mac that bounds `target` (003 data-model "`capacity`", research R1–R4). 004 adds hold columns to the same row (004 data-model "`capacity` (003 table, extended)").

**Decision**:

1. **`capacity` is keyed by `(host_id, offering)`.** Every 003 and 004 column keeps its meaning, per offering: enabled, target, drain request and confirmation, launch back-off, hold. Migration 5 rebuilds the table, copies the existing row as `linux`, and inserts a `macos` row with `enabled = 0, target = 1, ever_enabled = 0` (FR-004, FR-012). **Changes 003** (one pool per host).
2. **One planner for the host.** `planHost` in `shared/capacity.ts` takes both offerings' desired state and slots and returns launches and retirements per offering. It calls 003's per-pool logic for retirement and back-off and adds the host arithmetic:
   - *occupied(o)* = 003's slot rule applied to offering *o*'s runners; *occupiedTotal* = their sum.
   - *effective(linux)* = min(target(linux), localMax) when started; *effective(macos)* = min(target(macos), macosMax, localMax − effective(linux) if Linux is started, else localMax), never below 0.
   - *launch(o)* = max(0, min(effective(o) − occupied(o), localMax − occupiedTotal)), Linux computed first, and 0 under the gate, a hold or a back-off as in 003 and 004.
   - *retire(o)*: idle runners of *o* beyond effective(o), newest first, never a busy one (003 research R5), with reason `local_limit` when the host arithmetic caused it.
3. **The allocation invariant is checked at the door.** `PUT /api/capacity/:offering` refuses, with `422 above_host_allocation { localMax, allocation, available }` and nothing saved, any change after which the targets of the **enabled** offerings add up to more than the local maximum (FR-011). **Changes 003**: 003 FR-011 and its operator-API contract say `enabled: true` is always accepted; from 005 it is refused in exactly this case. Drain (`enabled: false`) is still accepted in every state.
4. **When the Mac owner lowers the limit** (FR-013): in the transaction that stores a lower `maxRunners` (003 worker-API, poll), while the enabled targets add up to more than it, lower `macos.target` towards 1, then `linux.target` towards 1, each recorded as 003's `limit_lowered_target` event with `updated_by = 'mac-limit'`. If both are still enabled at 1 with a local maximum of 1, nothing more is stored: the planner's arithmetic gives macOS an effective capacity of 0 and the offering's status is `waiting_for_room` (R14). It is derived, so it ends by itself when the limit rises or Linux is drained. Targets are never raised by the system (003 FR-015).
5. **The macOS maximum** is a second Mac-owner limit: `limits.json` gains `maxMacosRunners` (1 or 2, default 1), set with `running-man-worker limit --macos <n>`, reported in every poll as `maxMacosRunners`, stored as `hosts.macos_max`; a missing value is 1. A `target` for macOS above it is refused with `422 above_macos_maximum { max }` and lowered if the owner reduces it, exactly as 003 does for the local maximum. The worker enforces both limits itself before creating anything (003 FR-014; R10).
6. **Drain is per offering** (FR-015). `enabled = 0` on one row retires that offering's runners by 003's rules; 003's four drain-confirmation conditions (003 research R6) are evaluated over that offering's runners, that offering's entries in the Mac's inventory, and GitHub's listing filtered to those runner ids. The other row is not read or written. Room freed by a drain stays unallocated (FR-014): nothing in the planner raises a target.
7. **Settings guards** (FR-016): 003 replaces `assertNoActiveRunner` (`src/db/settings.ts:40`) with "pool not enabled and no slot occupied". From 005 the repository and unpair guards require that of **both** offerings; a label or image change requires it of its own offering only.

**Rationale**: the invariant makes "a target never takes room from the other" true by construction instead of by scheduling; Linux-first ordering is the only place priority is needed, and only under a lowered limit or lingering unconfirmed slots. One slot per runner of either kind matches 003's definition and the spec's Assumptions.

**Alternatives considered**: a shared pool where whichever offering asks first takes free slots — rejected: Linux capacity would vary with macOS activity, breaking "Linux unchanged" and making the two-slot proof of 003 non-deterministic. Weighted slots (a guest = 2) — rejected by the spec (out of scope) and by 003. A separate local maximum per offering with no total — rejected: the request says "total capacity across both targets".

## R5 — What the Mac reports about its readiness for macOS (FR-022 b–e, FR-026)

003 has the Mac report engine facts in the poll, with the server computing the verdict (003 research R9); 004 adds a preflight exchange and re-evaluation at reconnect (004 research R10). The host-side macOS checks follow the same pattern.

**Decision**: the worker measures a `macosHost` object — at start, at every reconcile, when asked by 004's `check` command, when the configured image name changes, and at most every 60 s otherwise — and sends it in the poll and in the reconcile request. The server stores it (`hosts.macos_host`, `macos_host_at`) and computes the verdict on read with `evaluateMacosHost` in `shared/macos.ts`. A worker-computed verdict is not accepted.

| Fact | Measured with | Check | Refusal code when it fails |
| --- | --- | --- | --- |
| `tartPath`, `tartVersion` | `which tart`, `tart --version` | present; version ≥ the gate's G-02; resolved path is a local file | `tart_missing`, `tart_unsupported` |
| `hostOsVersion` | `sw_vers -productVersion` (already measured, `worker/facts.ts:60`) | ≥ 14.0 | `host_os_unsupported` |
| `softnetPath`, `softnetMode`, `softnetOwner` | `which softnet`, `stat -f '%Sp %Su'` on the resolved file | present, owned by `root`, SUID set | `network_isolation_unavailable` |
| `image.name`, `image.present`, `image.os`, `image.state`, `image.fingerprint` | `tart list --source local --format json`, `tart get <name> --format json`, and the fingerprint of R6 | present locally; `OS` is `darwin`; not running | `macos_image_missing`, `macos_image_not_macos`, `macos_image_in_use` |
| `diskFreeBytes` | `df -k` on the volume holding `~/.tart` | ≥ threshold (provisional 30 GB; set by G-05) | `insufficient_disk` |
| `memoryBytes` | `sysctl -n hw.memsize` | ≥ threshold (provisional 16 GB; set by G-06) | `insufficient_memory` |
| `runningVms`, `foreignRunningVms` | `tart list --format json`, `State` = running, split by the ledger (R11) | informational; see R10 | — |

A failing host-side check sets a hold on the **macOS** row at once with no launch attempt (004 hold rules, extended with kind `macos_prerequisite` and reusing kind `image` for the three image codes); it clears when a later report passes (004: "condition changed") or by **Retry now**, which also requests a fresh measurement. The Linux row is not touched (FR-039).

The thresholds are constants in `shared/macos.ts`, each with a comment naming the gate item that set it. Until the gate they are the provisional values above and are marked as such in the file's header.

**Alternatives considered**: measuring only at launch — rejected: FR-026 wants the dashboard to show readiness before **Start** (User Story 1, scenario 1), and a hold with no launch attempt needs a report that is not a launch. Booting a scratch guest as a preflight — rejected: minutes of work and a guest's worth of memory on a personal Mac for every reconnect; guest facts are verified in the guest that will run the job (R7), and three identical guest failures hold the offering (004 research R9).

## R6 — The guest image: who obtains it, how it is named, how it is identified

`tart clone` given a remote name that is not in the cache **pulls it** (`Clone.swift`, R1). A worker that ran `tart clone ghcr.io/…` for a job could therefore start a 25 GB download in the middle of a launch.

**Decision**:

- The macOS image setting (`settings.macos_image`, default `running-man-macos-base`) names a **local** Tart VM. The validation pattern admits a local VM name only — no `/`, no `:`, no `@` — so a registry reference cannot even be saved. **Verify in implementation** against Tart's own name rules.
- The Mac owner creates it once, by hand, with the documented steps (`docs/macos-target.md`): install Tart and Softnet; `tart clone <chosen public image> running-man-macos-base`. That is the explicit act FR-021 requires, and the moment the licences are accepted. The worker runs `tart pull` and remote `tart clone` **never** (they are absent from the allow-list in [contracts/worker-cli.md](./contracts/worker-cli.md)).
- Before every job the worker checks the name is in `tart list --source local`; only then does it run `tart clone running-man-macos-base <job VM>` — a local, copy-on-write clone.
- Every `tart` invocation by the worker sets `TART_NO_AUTO_PRUNE=1` so that Running Man's use never makes Tart delete the owner's cached images (FR-034). **Verify at the gate (G-05)** that the variable also disables post-clone pruning; if not, `--prune-limit 0` is added.
- The base image is never run, changed, renamed or deleted by the worker (FR-031, FR-033).
- **Identity.** A local Tart VM has no content digest that `tart get` reports. The worker reports an **image fingerprint**: SHA-256 over the VM's `config.json` bytes plus the size and modification time of its disk file under `~/.tart/vms/<name>/`. It is not a content hash and is not presented as one; it answers "is this the same prepared image as last time", which is what a 004 `image` hold needs (`hold_image_id`) and what FR-041 shows. It is stored in the existing `image_id` column of a macOS runner (`src/db/schema.ts:93`); `image_digest` stays NULL. The guest's own `sw_vers` product version and build, measured per runner (R7), are the content-level evidence. **Verify at the gate (G-04)** that the two files exist under those names.

**Rationale**: a local name makes "never downloads on its own initiative" a property of the argument, not of a code path that must remember to check. It also gives the owner one obvious thing to delete to take macOS away.

**Alternatives considered**: a registry reference with a presence check in the cache — rejected: tags move, the presence check and the clone would race, and a wrong tag would download. A `running-man-worker macos prepare` command wrapping `tart clone` — rejected for this release: it would be Running Man fetching an image, one flag away from doing it unasked; the two Tart commands are documented instead. Hashing the disk for a true digest — rejected: tens of gigabytes per measurement.

## R7 — Verification by measurement inside the guest (FR-022 f–j, FR-023, FR-024)

002's order is: measure, then claim, and the server mints the one-job configuration only if its own evaluation of the measured facts passes (`worker/loop.ts:100-128`; `src/core/claim.ts:37-42`, refusal `:49-57`, minting `:68-77`). The macOS path keeps that order exactly; what changes is that the thing measured must be running first.

**Decision**: after the guest answers (R10), the worker runs one fixed, argument-free measurement script in it through `tart exec` and sends the raw outputs in the claim as `Facts`-for-macOS (`MacosFacts` in `shared/macos.ts`): `host` (002's host object, unchanged — `worker/facts.ts:49`), `macosHost` (R5), and `guest`:

| Guest fact | Measured in the guest with | Check | Refusal code |
| --- | --- | --- | --- |
| `productName`, `productVersion`, `buildVersion` | `sw_vers` | `productName` is `macOS` | `guest_not_macos` |
| `unameS`, `unameM` | `uname -s`, `uname -m` | `Darwin`, `arm64` | `guest_not_macos`, `guest_not_arm64` |
| `hwOptionalArm64`, `procTranslated` | `sysctl -n hw.optional.arm64`, `sysctl -n sysctl.proc_translated` | `1`, `0` | `guest_not_arm64`, `guest_translated` |
| `hvVmmPresent` | `sysctl -n kern.hv_vmm_present` | `1` — the environment is a virtual machine | `guest_not_vm` |
| `hardwareIdHash` | `ioreg -rd1 -c IOPlatformExpertDevice`, hashed by the worker exactly as for the host (`worker/facts.ts:60`) | differs from the paired Mac's `hardware_id_hash`, which the server already holds (`src/db/hosts.ts`) and compares itself | `guest_is_host` |
| `sharedMounts` | `mount`, lines of type `virtiofs` | none | `guest_host_share` |
| `runnerPath`, `runnerMagic` | first 8 bytes of the runner's listener program in `~/actions-runner/bin/` | thin 64-bit Mach-O for ARM64: magic `cf fa ed fe`, CPU type `0c 00 00 01`. A universal (`ca fe ba be`) or x86-64 (`07 00 00 01`) program is refused | `runner_binary_missing`, `runner_binary_not_arm64` |

plus `vm`: `{ name, os, running }` from `tart get <job VM> --format json` on the Mac, checked to be `darwin` and running (`guest_start_failed` otherwise).

`evaluateMacos(facts, { hostHardwareIdHash, imageName })` is a pure function beside 002's `evaluate` (`shared/verification.ts:278`), reusing its `checkHost` and `checkWorker` (`shared/verification.ts:177`, `:191`) and its "dependent checks are not reported when their prerequisite failed" rule (`:276`). A fact that is missing or unreadable is `check_incomplete`, as in 002 (`shared/verification.ts:21-30`). `claimLaunch` picks the evaluator from the runner's offering; the Linux branch is byte-for-byte what it is today.

**Why the runner-program check matters here**: the public base images install Rosetta (R1). An x86-64 runner build would start, register and report `X64` — an "Intel runner" in the request's words. 002 guards the same thing on Linux with the ELF machine check (`shared/verification.ts:10`, `:240`).

**Why `guest_is_host` and `guest_not_vm` are separate**: together they turn FR-018 from a promise into a measurement. If `tart exec` ever ran its command on the Mac instead of in a guest — a wrong name, a future behaviour change — the hardware identity would equal the host's and the claim would be refused before any registration exists.

**What is not claimed**: these facts are reported by programs inside the guest image, so they show an honest image is what it says; a deliberately deceptive image could lie. That is 002's stated position for images too (trusted pilot; 002 spec Assumptions), and the image is one the Mac owner chose and prepared.

A refused claim removes the guest (R10) and leaves no registration, as in 002. Three consecutive refusals with the same guest code hold the macOS offering under 004's `image` hold with the fingerprint recorded (004 research R9).

## R8 — Delivering the one-job configuration into a guest (FR-028)

On Linux the configuration goes from the claim response into the environment of the `docker run` child and nowhere else (`worker/docker.ts:37-54`, `JIT_CONFIG_ENV` `:11`; redaction of the local variable `worker/loop.ts:146`). A guest has no such channel by default: the obvious ones are a command-line argument (visible in `ps` on the Mac and in the guest), a shared folder (a file on the Mac, and a hole in FR-030), a file copied in (stored), SSH (a network service, a password, and argv again) or the image's first-boot provisioning (stored in the VM's configuration).

**Decision**: standard input of `tart exec -i`.

```text
worker ──spawn──▶ tart exec -i <job VM> /bin/bash -c '<fixed launcher>'      (argv: constants only)
worker ──stdin──▶ <one-job configuration>\n   then closes stdin
guest:  the fixed launcher reads one line from standard input into ACTIONS_RUNNER_INPUT_JITCONFIG,
        exports it, changes to ~/actions-runner and exec's ./run.sh
```

- The launcher text is a compile-time constant in `worker/tart.ts`. It contains no runner name, no label, no value from the server. The same text is in the guest's process list; it reveals nothing.
- `CommandRunner` gains an optional `stdin` (today it is `"ignore"`, `worker/exec.ts:36`; options are `{ env }` only, `:9-12`). 004 already plans this same extension for the Keychain (004 research R12); 005 reuses it rather than adding a second mechanism, and adds a streaming variant because this child stays alive for the whole job.
- The configuration is held in one local variable, written once, and dropped, as today (`worker/loop.ts:146`). It is never passed in `env` to a process on the Mac — `tart exec` itself never sees it except as bytes on a pipe.
- Inside the guest it exists only in the environment of the runner process tree, which is where the Linux path puts it too. It is never written to the guest's disk by Running Man; the guest's disk is destroyed with the guest in any case.
- It is delivered only after `evaluateMacos` passed for **this** guest, to the VM name the worker created for this runner and recorded in its ledger (R11).
- The `tart exec -i` child's exit is the runner's exit: its exit code is reported as 003's `process_exit_code`.

**LIVE VALIDATION PENDING (G-09, G-10)**: that `tart exec -i` passes the line intact; that nothing along the way logs it (Tart's own logs, the guest agent's log, the unified log); that the runner accepts the variable. If G-09 fails, the named alternative is a `--vsock-socket` channel (`Run.swift:267`) with a 20-line reader in the guest — which needs a custom image and so reopens R6 — and the decision returns to the user. A command-line argument and a shared folder are never alternatives.

**Tests**: with a recording `CommandRunner`, assert for every launch that the configuration appears in exactly one place — the `stdin` of one `tart exec` call — and in no `argv`, no `env`, no log line, no event, no ledger or journal entry, no evidence file (extends 002's leak tests and 004's `scripts/scan-evidence.ts`).

## R9 — Isolation: what the guest can reach (FR-029 to FR-031)

**Decision**: the worker starts every guest with one fixed argument list —

```text
tart run <job VM> --no-graphics --no-audio --no-clipboard --net-softnet
```

— and never passes `--dir`, `--net-host`, `--net-bridged`, `--net-softnet-allow`, `--net-softnet-expose`, `--vsock-socket` or a disk option. The list is a constant; a test asserts the exact argv, and that no flag from a deny-list can appear.

| Requirement | Provided by | Status |
| --- | --- | --- |
| No folder or file of the Mac visible (FR-030) | No `--dir`; guest check `sharedMounts` (R7) | Design complete; **G-11 pending** |
| No clipboard (FR-030) | `--no-clipboard` | **G-11 pending** |
| No keychain item of the Mac (FR-029) | A guest has its own disk and its own keychain; nothing of the Mac's is mounted | **G-11 pending** |
| No pairing credential, server address or GitHub credential (FR-029) | The worker sends the guest exactly two things: the fixed scripts and the one-job configuration. `worker.json`, the Keychain item and the server URL are never arguments, environment or input of any `tart` call | Test (recording runner) |
| No control of Docker or Tart on the Mac (FR-029) | No socket or folder shared; no host network path (below) | **G-11 pending** |
| Other jobs unreachable (FR-030) | Softnet's per-VM filter; Linux job containers are on per-runner networks inside the engine's VM (003 research R8) | **G-11 pending** |
| Devices on the local network unreachable (FR-030) | Softnet permits only globally routable destinations plus the gateway (R1) | **G-11 pending** |
| **Services listening on the Mac unreachable (FR-030)** | **Not established.** Softnet explicitly permits the gateway address, which is the Mac's end of the bridge | **Open — see below** |
| Fresh environment per job; nothing survives (FR-031) | New clone per runner; `tart delete` after; the base is never run | Test + **G-08 pending** |

**The open point, stated plainly.** From what was read, a job in a Softnet guest can probably still open a connection to any service the Mac binds on all interfaces (`0.0.0.0`), by addressing the bridge's gateway. Docker Desktop's published ports, a development web server, AirPlay and file-sharing listeners are typical examples on a personal Mac. FR-030 says a macOS job must not reach them. Three outcomes are possible at G-11, and the plan names the response to each:

1. *The connection fails* (Softnet or macOS already prevents it): nothing to add.
2. *It succeeds, and adding `--net-softnet-block=<gateway>/32` stops it while DNS and DHCP keep working*: the block is added to the fixed argument list, with the gateway address measured by the worker (`tart ip` plus the bridge's address); the readiness check verifies the flag is supported.
3. *It succeeds and cannot be blocked without breaking the guest's network*: **NO-GO on isolation as specified.** The decision returns to the user with the measured facts and two written options — amend FR-030 to accept a documented residual exposure for a trusted pilot (with the listeners found on the Mac listed), or move to the next candidate (R3). The worker never starts a guest on default NAT by itself, and there is no setting that turns Softnet off.

**Softnet needs root once** (SUID on its binary, R1). That is a one-time step by the Mac owner, documented with what it grants; the worker itself never runs `sudo` and never asks for a password. If the owner declines, the macOS offering reports `network_isolation_unavailable` and stays not ready — the Linux offering is unaffected.

**The image's own defaults** — a known `admin` password, SSH enabled, passwordless `sudo` inside the guest — are accepted for a trusted pilot: the guest sits behind the Mac's NAT, so other devices cannot open a connection to it unless a port is forwarded, and Running Man forwards none (`--net-softnet-expose` is on the deny-list). Programs on the Mac itself can reach the guest's SSH; that is the Mac owner's own machine. They are listed in `SECURITY.md` as known properties of the guest, and hardening the image is out of scope with an issue filed (R18).

**Alternatives considered**: default NAT — rejected: the FAQ documents the host being reachable, and ARP spoofing between guests. `--net-host` — the opposite of what is wanted. No network — the runner must reach GitHub.

## R10 — The macOS launch, step by step, and its bounds (FR-017, FR-027, FR-037, FR-040)

002's launch is `collectFacts → claim → docker run` (`worker/loop.ts:100-156`) under a two-minute ticket (`LAUNCH_TTL_MS`, `src/db/runners.ts:12`) and a two-minute wait for the runner to appear (`CONTAINER_START_TIMEOUT_MS`, `src/core/reconciler.ts:15`). 003 turns the single launch into a map of launches (003 research R8).

**Decision**: `worker/macos-launch.ts`, selected by `start.offering`:

| # | Step | Bound | On failure |
| --- | --- | --- | --- |
| 1 | Local limits: local maximum, macOS maximum (R4), from `limits.json` | — | report `declined` (003), nothing created |
| 2 | Host-side readiness, fresh (R5); foreign running VMs counted | 20 s | `launch_refused` with the code; nothing created |
| 3 | Write the ledger entry (R11), then `tart clone <base> <job VM>` | 60 s | remove what exists; `guest_start_failed` |
| 4 | Spawn `tart run …` (R9) detached, in its own process group | — | as 3. "exceeds the system limit" in its output → `vm_limit_reached` |
| 5 | Wait for the guest agent: `tart exec <job VM> /usr/bin/true` every 3 s | 3 min from step 4 | stop, delete; `guest_unreachable` |
| 6 | Measure the guest (R7) | 30 s | stop, delete; `check_incomplete` |
| 7 | `claim` with the facts; server evaluates and mints | ticket: 10 min from issue | refused → stop, delete; the server's reason stands |
| 8 | Deliver and start the runner (R8) | — | stop, delete; server withdraws the registration (002's failed-start path, `src/core/lifecycle.ts:17-31`) |
| 9 | Runner online in GitHub (observed by the server) | 3 min from claim | server ends the runner with 002's `container_start_timeout` (`src/core/reconciler.ts:68`), worded for a guest; sends `stop` |
| 10 | Runner exits → `tart stop -t 10`, `tart delete`, confirm absent from `tart list`, remove the ledger entry, report | 60 s | report `container_removed: false`; the slot stays occupied; retry offered (002 `retryCleanup`, `src/core/start.ts:119`) |

- **The ticket is 10 minutes for macOS** (`LAUNCH_TTL_MS` becomes a property of the offering). **Changes 002** (FR-014's two minutes), for the macOS offering only. The server's reconciler fails an unclaimed ticket at expiry exactly as today.
- **The whole start is bounded at 5 minutes on the Mac** (FR-037): steps 2–6 abort at 5 minutes from the `start` command even if each is inside its own bound.
- **A stop, a retire or a cancelled launch at any step** runs step 10. Because the ledger entry is written before the clone, an interruption between any two steps — including a kill of the worker — leaves something the next reconciliation can recognise and remove (R11, R12).
- **`vm_limit_reached`** is a launch failure of 003's ordinary kind (increasing wait, no hold): it resolves when another VM stops. The worker additionally declines before step 3 when running VMs already number two — the assumed limit — so that it does not create and delete a clone every back-off interval; the constant is replaced by whatever G-13 measures. VMs the ledger does not list are counted and never touched (FR-040).
- **Server-side**, `launchRunner` (003's rename of `startRunner`, `src/core/start.ts:17`) takes the offering; `nextCommand` (`src/core/dispatch.ts:20`, start delivery `:24-41`) adds `offering` to the `start` command; nothing else in dispatch changes.
- **Guest resources** are the image's defaults; `tart set` is not called (spec Assumptions).

**LIVE VALIDATION PENDING (G-07)**: every bound in the table.

**Alternatives considered**: claim before booting (keep the two-minute ticket, verify after) — rejected: it would register a runner for an environment nobody has measured, the exact thing 002 FR-022 forbids. A pool of pre-booted guests — rejected: out of scope (spec), and a waiting guest is a guest's worth of memory taken from the owner while nothing runs. Keeping `tart run` attached to the worker — rejected: under 004's LaunchAgent a worker restart would take every running macOS job with it (R12).

## R11 — Ownership of virtual machines (FR-033), extending 004's contract

004's rule for the Mac side: a container is Running Man's if it carries the label `running-man.runner=<runner id>` (**M1**) and the server holds a record of that runner for this Mac or an earlier pairing of the same machine (**M2**); a name is never sufficient; removal is by id found through the label (004 `contracts/ownership.md` §2). Tart VMs have no labels.

**Decision** ([contracts/ownership.md](./contracts/ownership.md)): for a VM, **M1** is an entry in a worker-owned ledger — `~/.config/running-man/vms.json`, written with the private-file writer (`worker/state.ts:32-37`) **before** `tart clone` — whose recorded VM name equals the VM's name exactly, and whose runner id matches the name's suffix. **M2** is unchanged: the server's record of that runner, with `offering = macos`. A VM is removed only when both hold and the server's decision says so.

- VM name: `running-man-<runner id>` (runner ids match `RUNNER_ID_PATTERN`, `shared/labels.ts:46`). **Verify at the gate** that Tart accepts the characters; otherwise the id is hex-encoded.
- A VM whose name starts with `running-man-` but that the ledger does not list is **unrecognised**: reported, shown on the dashboard with `tart delete <name>` as the manual step, never touched. The base image (`running-man-macos-base`) is on a permanent keep-list and is never reported as a leftover.
- If the ledger file is lost, every VM becomes unrecognised — the safe direction. The dashboard says so.
- Removal is by the exact name recorded in the ledger, re-read from `tart list` immediately before `tart delete`; never by pattern.
- Softnet processes and vmnet interfaces belong to `tart run` and go with it; the worker never kills a `softnet` process by name.
- 004's local `running-man-worker cleanup` (004 FR-031) lists and removes ledger VMs under the same rule.

**Why a ledger is acceptable where a name is not**: a name can be given by anyone; a ledger entry is written only by the worker, at the moment it creates the VM, in a directory only the Mac owner can write. It is the closest available equivalent of a label, and it fails closed.

## R12 — Recovery: reconciliation, adoption, sleep, interrupted starts (FR-035 to FR-038)

004 makes the worker reconcile at start, after wake, after contact returns and when the engine changes, sending a measured inventory and removing exactly what the server decides (004 research R4, `contracts/worker-api.md` "`POST /worker/v1/reconcile`"); it adopts a surviving container after a worker restart instead of removing it (004 research R7); it reports lost jobs as interrupted and never re-runs them (004 research R6).

**Decision**:

- **Inventory**: the reconcile request and the poll's `runners[]` carry VMs beside containers — for each ledger entry, `{ runnerId, vm: "running" | "stopped" | "absent", runnerProcess: boolean | null }`, where `runnerProcess` is whether the runner's listener is alive in the guest (`tart exec <vm> /usr/bin/pgrep -f Runner.Listener`), and `unrecognisedVms: string[]`. 004's decision table applies unchanged with "container" read as "environment"; its two macOS-specific rows are in [contracts/ownership.md](./contracts/ownership.md).
- **Adoption after a worker restart** (FR-038): `tart run` is detached (R10), so the guest can outlive the worker. A ledger VM that is running with a live runner process and a non-terminal server record is **kept**: the worker watches it by polling `runnerProcess` every 10 s in place of the `tart exec -i` child it no longer has, and reports the exit with `exitCode: null` (004 already defines a null exit code). If the runner process is gone, or the guest is stopped, the runner is ended and — if it had a job — the job is marked interrupted with cause `worker_restart` (004). **LIVE VALIDATION PENDING (G-14)**: whether the in-guest runner survives the death of its `tart exec` client at all. If it does not, every worker restart interrupts running macOS jobs; that outcome is still within FR-038 (reported, never silently lost) and is then stated in the operator guide.
- **Retire guard** (003 research R5 uses `docker top` to see whether a job is executing): for a guest, `tart exec <vm> /usr/bin/pgrep -f Runner.Worker`; exit 0 → `retire_declined`.
- **An interrupted start**: the ledger entry exists from step 3 of R10. At reconciliation the worker reports the VM with nothing in `launching` (004: empty after a restart); the server's decision for a `requested` / `verifying` / `starting` runner whose launch is not in flight is 004's `launch_abandoned` / `launch_interrupted` → remove. Any registration minted is withdrawn by 002's existing path (`src/core/lifecycle.ts:31`).
- **Sleep**: nothing new is decided on the Mac. On wake the worker reconciles (004), measures each ledger VM, and the server applies 004's rules — idle registrations withdrawn after 10 minutes of silence, busy ones never on silence alone. Whether a guest and its job survive a sleep is **LIVE VALIDATION PENDING (G-16)** and is reported, not managed (spec Assumptions).
- **Missing image** (FR-035): host-side readiness reports `image.present = false` → `image` hold on the macOS row immediately, no attempt (R5). **Retry now** (`POST /api/capacity/:offering/retry`) or a later report with the image present clears it and allows one launch (004 `retry_once`).
- **Holds are per offering** by construction (R4.1). Host-level causes — out of contact, reconciling, `evaluateHost` failing, an unsupported worker — close 004's launch gate, which is per host and therefore stops both (FR-039).
- **Worker version**: the macOS offering requires a worker of 0.5.0 or later (it is the first that understands `start.offering`). An older worker in contact → macOS status `needs_action` with "update the worker on the Mac"; Linux follows 004's own version rule.
- **Revocation** (004 research R8) withdraws macOS registrations with the rest; guests on a revoked Mac are shown "not confirmed removed" with the local cleanup step.

## R13 — Labels, settings and "never substitute" (FR-009, FR-025)

- `buildLabels("macos", label)` → `self-hosted`, `macOS`, `ARM64`, `<label>`; the proof workflow's `runs-on` names all four.
- `settings` gains `macos_deployment_label` (same pattern as the Linux label, `isValidDeploymentLabel`, `shared/labels.ts:11-14`) and `macos_image` (R6). `PUT /api/settings` (`src/routes/api.ts:141`) refuses equal labels in either direction with `422 labels_must_differ`, and refuses a deployment label equal to any fixed label of either offering.
- **Substitution is prevented structurally, not by a rule that could be forgotten**: a runner row's labels, image and evaluator all come from its offering (R2); the planner computes launches per offering and has no path that converts one offering's deficit into the other's launch (R4); the macOS launch has no branch that runs anything on the Mac itself (R10); the claim refuses when the measured operating system is not the offering's (R7). Each has a test, and one integration test dispatches a macOS-labelled job against a fake GitHub with the macOS offering held and asserts over the whole run that zero Linux launches beyond the Linux target occurred and zero macOS registrations exist.
- A workflow that omits the operating-system label and the deployment label can match either offering; that is GitHub's matching, documented in `docs/macos-target.md` (spec Edge Cases).

## R14 — What the dashboard shows (FR-005, FR-041, FR-042)

003 replaces the single runner card with a capacity card and a runner list (003 research R11); 004 adds recovery, counts and holds. Today's snapshot has one `settings` pair and one `activeRunner` (`shared/snapshot.ts:44-59`).

**Decision**:

- The snapshot's `capacity` (003) becomes `offerings: { linux: OfferingView, macos: OfferingView }`, each with 003's and 004's capacity fields plus `os`, `arch`, `executionMethod`, `labels`; and `host.allocation: { localMax, macosMax, linux: { target, occupied, enabled }, macos: { … }, unallocated }`. `capacity` is kept for one release as an alias of `offerings.linux` so that a dashboard tab opened before the upgrade keeps rendering. **Changes 003**.
- `offerings.macos.readiness`: the R5 facts with verdict, observed values and time; `image: { name, fingerprint, changedAt }`.
- Statuses: 003's and 004's list, per offering, plus two — `not_ready` (never started and host-side readiness fails: shown with the prerequisite to meet, before **Start**) and `waiting_for_room` (started, effective capacity 0 or a launch withheld because the Mac is full). Sentences and "what to do" texts come from `shared/display.ts` and `shared/reasons.ts` (003), extended for every new code so the same words appear in the UI and the tests.
- Components: `CapacityCard` (003) is rendered once per offering with an offering prop and a heading that states the three facts separately ("macOS · ARM64 · fresh virtual machine per job"); a new `AllocationBar` on the host card shows the split; a new `MacosReadiness` panel lists the prerequisite checks. `RunnerList` and `RunnerRecord` show the offering and, for macOS runners, the guest facts.
- `RunnerView` gains `offering` and, from `verification`, `guest: { productVersion, buildVersion, unameM } | null`.
- Evidence: 003's pool evidence and 004's qualification export gain the offering on every runner and the guest facts; the redaction guard is unchanged (`src/db/events.ts:48-68`).

## R15 — Proof and isolation workflows (FR-043, FR-044)

- `docs/proof-workflow/running-man-macos.yml`: the workflow from the source prompt, verbatim, beside `docs/proof-workflow/running-man-arm64.yml` (which is not edited — FR-004, SC-002). A test asserts the Linux file's bytes are unchanged from 002 and that the macOS file's `runs-on` equals `buildLabels("macos", DEFAULT_MACOS_LABEL)`.
- `docs/proof-workflow/running-man-macos-isolation.yml`: `workflow_dispatch` with inputs `mode` (`write` | `check`) and `token` (a random string the operator types). *write* creates `$HOME/rm-marker-<token>`, `$RUNNER_WORKSPACE/…`, `$TMPDIR/…` and `/Users/Shared/…`. *check* asserts none exists, then prints — without failing on them, for the evidence — `mount`, the list of `/Volumes`, `security list-keychains`, whether `~/.config/running-man` exists, and the result of connection attempts to the gateway address on the port the operator supplies and to GitHub. `permissions: {}`; five-minute timeout.

## R16 — Reuse audit: is what exists suitable?

| Existing thing | Where | Suitable as is? | Decision |
| --- | --- | --- | --- |
| Pairing, host token, hardware id hash | `src/db/hosts.ts`; `worker/facts.ts:60` | Yes | Reused. The hash gains a second use (`guest_is_host`, R7) |
| Launch ticket, claim, mint-only-on-pass | `src/core/claim.ts:11-90` | Yes, with one branch | Evaluator and ticket lifetime chosen by offering |
| `evaluate` and its check helpers | `shared/verification.ts:177-278` | Host and worker checks yes; the rest are container checks | `evaluateMacos` beside it, sharing the two |
| `Facts` and `parseFacts` | `shared/verification.ts:32-64`, `:110` | No — container-shaped | `MacosFacts` and `parseMacosFacts`; the claim body is a tagged union on `offering`, defaulting to `linux` when absent |
| `ClaimRequest` / `ClaimResponse` | `shared/protocol.ts:117-127` | Response yes (`imageId` carries the fingerprint) | Request extended as above |
| `StartRunner` command | `shared/protocol.ts:102-109` | Needs `offering` | Added; absent means `linux` |
| `generateJitConfig` | `src/github/client.ts:163-173` | Yes — labels come from the runner row | Unchanged. `GitHubPort` (`:38-51`) needs no new method |
| Runner states and lifecycle | `src/db/schema.ts:95`; `src/core/lifecycle.ts` | Yes | Unchanged. `container_removed` keeps its name and means "environment removed" for a macOS runner |
| `createRunner` | `src/db/runners.ts:125-142` | No — literals | Takes the offering (R2) |
| `buildLabels`, `FIXED_LABELS` | `shared/labels.ts:7`, `:20-22` | No — constant | Per offering (R2) |
| Runner name generation | `shared/labels.ts:37-46` | Yes | Unchanged; one name space for both offerings |
| `DockerCli` | `worker/docker.ts` | Not applicable to VMs | Untouched; `worker/tart.ts` is its sibling behind the same `CommandRunner` |
| `CommandRunner` | `worker/exec.ts:9-47` | Needs standard input and a long-lived child | 004's `stdin` reused; a streaming spawn added |
| Worker launch | `worker/loop.ts:100-179` | Linux-specific body | Dispatch on `offering`; Linux body unchanged |
| Event scrubbing | `src/db/events.ts:48-68` | Yes | Unchanged; new facts contain no secrets |
| 003 `planCapacity`, slots, retirement, drain confirmation | 003 research R4–R6 | Per pool, yes | Wrapped by `planHost` (R4) |
| 003 local maximum | 003 research R3 | Yes, as the total | Second value added beside it |
| 004 reconcile, ownership, holds, interrupted jobs | 004 research R3–R9 | Yes | Extended by rows, not rewritten (R11, R12) |
| 004 preflight (`POST /worker/v1/checks`) | 004 research R10 | Linux image check | Unchanged for Linux; macOS host-side facts travel in poll and reconcile instead (R5) |

## R17 — What this feature changes in 002, 003 and 004

| Earlier decision | Where it was made | From 005 |
| --- | --- | --- |
| A host has one fixed offering: Linux / ARM64 / Docker container | 002 FR-033 (recorded separately, single value); `src/db/runners.ts:140-142`; `shared/labels.ts:7` | Two offerings from one table (R2). Linux values unchanged |
| A launch configuration expires 2 minutes after issue | 002 FR-014; `src/db/runners.ts:12` | 10 minutes for the macOS offering; 2 minutes still for Linux (R10) |
| Verification facts are host, engine, image, runner binary | 002 research; `shared/verification.ts:32-64` | A second fact shape and evaluator for macOS; the Linux one is untouched (R7) |
| Only Docker is run by the worker | 002 `contracts/worker-cli.md`; `CLAUDE.md` "Only the Mac worker runs Docker" | The worker also runs `tart` (and through it Softnet). The server still talks to neither. The hard rule's intent — the server never touches an engine or hypervisor — is unchanged |
| One pool per host; `capacity` keyed by host | 003 data-model; research R2 | Keyed by host and offering (R4.1) |
| `PUT /api/capacity`; `enabled: true` always accepted | 003 `contracts/operator-api.md`; 003 FR-011 | `PUT /api/capacity/:offering`; the old path stays as an alias for `linux`. `enabled: true` and a higher `target` are refused when the enabled targets would exceed the local maximum (R4.3) |
| The local maximum bounds the pool's target | 003 FR-012 to FR-015 | It bounds the sum of the enabled targets; a lowered limit reduces macOS first (R4.4). A second owner limit, the macOS maximum, is added |
| Settings can change when the pool is drained and empty | 003 FR-035 | Repository and unpair need both offerings empty; label and image need their own (R4.7) |
| Snapshot `capacity` object | 003 data-model "Dashboard snapshot" | `offerings.{linux,macos}` plus `host.allocation`; `capacity` kept one release as an alias (R14) |
| Mac-side ownership mark is a container label | 004 `contracts/ownership.md` §2 | Unchanged for containers; a ledger entry is the mark for a VM (R11) |
| Hold kinds: image, architecture, permission, too_many_failures | 004 data-model | One more: `macos_prerequisite`. Holds are per offering |
| `POST /api/capacity/retry` | 004 `contracts/operator-api.md` | `POST /api/capacity/:offering/retry`; old path = `linux` |
| Inventory lists containers and networks | 003 / 004 `contracts/worker-api.md` | Also ledger VMs and unrecognised VM names (R12) |
| `limits.json` holds `maxRunners` | 003 research R3 | Also `maxMacosRunners` |
| Version | 004: 0.4.0; migration 4 | 0.5.0; migration 5 |

Nothing else in 002, 003 or 004 changes. In particular: runner states, the reconciler tick, retirement registration-first, the drain confirmation conditions, the launch gate, the interrupted-job rules and the "never resubmit" rule are used as they are.

## R18 — Deferred, to be filed as issues

Filed by a task with `gh api repos/get2knowio/running-man/issues` (the repository is public; `gh issue create` is unavailable in the working environment). Existing issues: #13 (Keychain), #14 (login service), #15, #16 (002 live validation).

1. Live validation of the macOS offering (quickstart section B) — evidence to be attached.
2. Xcode, simulators, signing and App Store delivery for macOS jobs — separate requirements (FR-048).
3. A hardened or purpose-built guest image (no default password, no SSH, no Rosetta, pinned runner version).
4. A content digest for the guest image in place of the fingerprint.
5. Per-guest CPU, memory and disk settings; weighting a guest as more than one slot.
6. Warm or pre-booted guests to shorten macOS startup.
7. Only if the gate records NO-GO: evaluate the named next candidate (R3).

## R19 — Testing and validation

- **Injected, never module-mocked**: `GitHubPort` with `FakeGitHub` (`src/github/fake.ts:17`), `CommandRunner` with the fake Mac (`worker/testing.ts`), `Clock`. The fake Mac learns `tart` (`list`, `get`, `clone`, `run`, `exec`, `stop`, `delete`), `softnet` presence and mode, `df`, `hw.memsize`, and a scripted guest that answers the measurement script.
- **Unit**: `shared/offerings`, `evaluateMacosHost` and `evaluateMacos` with one fixture per refusal code of FR-023; `planHost` over a table of allocations, limits and occupied slots (property: launches never make occupied exceed the local maximum or the macOS maximum; a busy runner is never retired); label and settings validation.
- **Worker**: exact argv of every `tart` call (allow-list and deny-list); the one-job configuration appears only in one `stdin`; ledger written before clone and removed after delete; each abort point of R10 leaves no VM; adoption and the retire guard; `cleanup`.
- **Server**: migration 5 from a 004 database (Linux row preserved, macOS row not started); claim branches; ticket lifetime per offering; per-offering drain confirmation; allocation refusals; limit-lowering order; holds per offering; snapshot and evidence shapes.
- **Integration** (`tests/integration/macos.test.ts`): the acceptance flows of spec User Stories 1–5 in process against the fakes, described as **simulated**.
- **Live**: [quickstart.md](./quickstart.md) section B, recorded in [evidence/README.md](./evidence/README.md). **LIVE VALIDATION PENDING** in full.
