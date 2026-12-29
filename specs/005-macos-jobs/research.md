# Research: macOS Jobs — One More Offering of a Host

> **Revised on 2026-12-29 onto hosts and offerings** (see [spec.md](./spec.md)). Kept from the first text: the reading of Tart, verification inside the guest, delivery by standard input, the isolation analysis and its open point, ownership. Dropped: everything that re-keyed capacity or added per-Mac settings on the server — 008 and issue #59 did that work in general.
>
> **Nothing here was executed.** No Mac was available. Every fact is marked **CONFIRMED** (read in a primary source on the date given, with where) or **UNVERIFIED** (with the check on the Mac that settles it). CONFIRMED means "the source says so", never "it was observed".

## R0 — What this stands on

| Already built | Where | Used for |
| --- | --- | --- |
| Capacity, Start, Drain, Resume, holds, back-off per offering of a host; one host maximum shared | 008; `specs/008-runner-host-pool/contracts/several-offerings.md` | everything FR-006 lists |
| An offering's own maximum, reported by the host | `OfferingReport.max` (`shared/protocol.ts`) | the guest ceiling (R5) |
| A check per offering; a hold of one offering only; the engine verdict only for container offerings | issue #59 | macOS is not held when Docker is down |
| The launch-method interface | `worker/method.ts`, `worker/methods/index.ts` | the Tart launcher is one more entry (R3) |
| Ready before claim; a longer launch ticket per offering | `LaunchMethod.ready`, `KnownOffering.launchTtlMs` | a guest that needs minutes (R9) |
| A process given standard input from memory | `RunOptions.stdin` (`worker/exec.ts`) | delivery (R8) |

What is **not** built and this feature adds: the offering's row, the Tart method, the judgement of guest facts on the server, the owner's commands, the documents and workflows. See [plan.md](./plan.md).

## R1 — Tart, from primary sources

Read on **2026-12-29** from `raw.githubusercontent.com/cirruslabs/tart/main/…` (which answered; the files themselves now link to `github.com/openai/tart`) and `raw.githubusercontent.com/cirruslabs/macos-image-templates/master/…`. `tart.run`, `apple.com` and the GitHub API for these repositories were **not reachable** from where this was written.

| # | Fact | Status | Source, or the check that settles it |
| --- | --- | --- | --- |
| T-01 | Tart's licence is the **Functional Source License 1.1, ALv2 Future License** (FSL-1.1-ALv2); the notice reads "Copyright 2022-2026 OpenAI" | CONFIRMED | `LICENSE`, whole file |
| T-02 | The licence permits "any purpose other than a Competing Use"; a Competing Use is "making the Software available to others in a commercial product or service that" substitutes for it, substitutes for a product the licensor offers with it, or "offers the same or substantially similar functionality"; permitted purposes "specifically include … your internal use and access". Each version becomes Apache-2.0 two years after it is made available | CONFIRMED | `LICENSE`, "Permitted Purpose", "Grant of Future License" |
| T-03 | The earlier licence's limits by number of CPU cores no longer appear in the licence file | CONFIRMED (by absence in the file read) | `LICENSE`. **Check A-02**: `tart --version`, and the licence text shipped with the installed version — an older installed version carries its own, older terms |
| T-04 | Whether lending runners with Running Man is ever a "Competing Use" | **UNVERIFIED — a decision, not a measurement** | A-03: a named person records the answer. The reading here, not advice: Running Man does not ship, embed or redistribute Tart; the owner installs it and the worker invokes it for the owner's own jobs, which reads as internal use |
| T-05 | Tart runs macOS and Linux guests on Apple Silicon with Apple's Virtualization framework; the host needs macOS 13.0 or later; installation is `brew install openai/tools/tart` | CONFIRMED | `README.md` |
| T-06 | The current released version number | **UNVERIFIED** (the releases API was not reachable) | A-02: `tart --version`, `brew info openai/tools/tart` |
| T-07 | Public macOS images: `ghcr.io/cirruslabs/macos-{tahoe,sequoia,sonoma,…}-{vanilla,base,xcode}:latest`, and `macos-runner:{…}` with several Xcode versions and `xcodes`; a first pull is "a 25 GB image" | CONFIRMED | `docs/quick-start.md:12-58`; templates `README.md:9-11` |
| T-08 | The `-xcode:N` images are rebuilt by Cirrus Labs when an Xcode is released ("generally … the next weekend after a release"); some images are rebuilt monthly | CONFIRMED | templates `README.md`, "Release Cadence", "Update Cadence" |
| T-09 | The templates are MIT-licensed ("Copyright (c) 2018 Cirrus Labs"). The licences of what an image *contains* — macOS, Xcode — are Apple's, and the owner's to accept | CONFIRMED for the templates; the rest **UNVERIFIED** | templates `LICENSE`. A-03 |
| T-10 | A new guest has 2 CPUs and 4 GB of memory by default, changed with `tart set` | CONFIRMED | `docs/quick-start.md:154` |
| T-11 | The public images have the user `admin` with password `admin`, for the screen and for SSH | CONFIRMED | `docs/quick-start.md:83-86` |
| T-12 | `tart exec [-i] [-t] <vm> <command…>` runs a command in a running guest; `-i` attaches the caller's standard input; it needs the Tart Guest Agent in the guest and a host on macOS 14 or later; "all non-vanilla Cirrus Labs VM images already have the Tart Guest Agent installed" | CONFIRMED | `Sources/tart/Commands/Exec.swift:10-32` |
| T-13 | `tart run --dir=[name:]path[:ro]` shares a host folder with the guest | CONFIRMED | `docs/quick-start.md:159-179`; `Run.swift:165` |
| T-14 | `tart run` has `--no-graphics`, `--net-softnet` with allow, block and expose lists, `--net-host`, `--vsock-socket`, `--nested`, `--suspendable`, and `--provisioning-opts` (hosts and guests on macOS 27 or later only) | CONFIRMED | `Sources/tart/Commands/Run.swift:165-337, 381` |
| T-15 | When the system refuses another guest, `tart run` fails with a "virtual machine limit exceeded" error and names the other running guests | CONFIRMED | `Run.swift:604-626` (`VZError.virtualMachineLimitExceeded`) |
| T-16 | **The number of macOS guests a Mac may run at once is two.** Not stated anywhere in what was read | **UNVERIFIED** | A-04: (a) read the "virtualization" clause of the macOS Software License Agreement for the Mac's macOS version at `apple.com/legal/sla` and copy the sentence into the record — recalled, not read, as section 2B(iii): up to two additional instances in virtual environments on each Apple-branded computer one owns or controls, for development, testing, server use or personal use; (b) start guests one after another until T-15's error appears and record the count |
| T-17 | On hosts with macOS 15 or later a guest starts only with an existing, unlocked `login.keychain` | CONFIRMED | `docs/faq.md:8-42` |
| T-18 | With the default network a guest reaches a service of the host bound to `0.0.0.0` through the router's address; "with Softnet … the network isolation is stricter and it's not possible to access the host" | CONFIRMED as stated; **what it means for this Mac UNVERIFIED** | `docs/faq.md:64-78`. A-12. (The first text read in Softnet's own README that the bridge's gateway address stays permitted; the two statements are not the same and only A-12 decides) |
| T-19 | Guests live in `~/.tart/vms/`, pulled images in `~/.tart/cache/OCIs/` | CONFIRMED | `docs/faq.md:54-57` |
| T-20 | `tart clone --stacked` makes a clone that shares the immutable disk of its source | CONFIRMED that it exists; **cost and time of a clone UNVERIFIED** | `docs/quick-start.md:269-279`. A-07 |
| T-21 | Nested virtualisation is for Linux guests only, on M3 or later with macOS 15 — so no container engine inside a macOS guest | CONFIRMED | `docs/faq.md:59-62` |
| T-22 | The `base` images carry the Actions runner for `osx-arm64` in `~/actions-runner`, Rosetta, and the guest agent as a LaunchAgent | **UNVERIFIED on 2026-12-29** (read in the templates on 2026-12-25; not re-read) | A-06: list `~/actions-runner` in a guest; `file` on its listener; `pkgutil --pkg-info com.apple.pkg.RosettaUpdateAuto` |
| T-23 | Time to clone, to boot, to an answering agent; disk per guest; memory actually resident; whether teardown leaves anything; what sleep does to a guest and its job; whether a guest and its runner survive a worker restart | **UNVERIFIED** | A-07 to A-11, A-13 |

## R2 — Decisions for the owner to confirm

Each is **decided by the design, for the owner to confirm**, ranked by how much rests on it.

| # | Decision | Recommendation |
| --- | --- | --- |
| D1 | Which worker | **The current TypeScript worker**, as one more launch method (R3) |
| D2 | How the one-job configuration reaches the guest | **Standard input of `tart exec -i`** (R8) |
| D3 | Which image, and who keeps it current | **The owner's local image, cloned from a public `-xcode` or `macos-runner` image pinned by digest; the worker never pulls** (R4) |
| D4 | How the Mac's maximum is shared with Linux runners | **One maximum in runners (issue #59), and a memory check by measurement before each guest** (R6) |
| D5 | Default and ceiling | **Nothing wanted until Start; 1 guest until the owner allows 2; never more than the licence ceiling** (R5) |
| D6 | Labels | **`self-hosted, macOS, ARM64, tart-vm`, the host's label; no `macos-latest`** (R7) |
| D7 | Network isolation | **Softnet, if A-12 shows it keeps a job from the Mac's services; otherwise back to the owner with the facts** (R10) |
| D8 | What is left out | **Signing identities, Intel, GPU, caches** (R12) |

## R3 — D1: the current worker, behind the launch-method interface

**Decided by the design, for the owner to confirm.** The macOS launcher is `worker/methods/tart-vm.ts`, one more entry of `METHODS` in `worker/methods/index.ts`, built into the worker that ships today.

Why not wait for the Rust worker (draft PR #43): the method is ~one file behind an interface that already has two implementations (the container method and the tests' stand-in) and a suite that drives the real loop against a stand-in method; the Rust worker has neither loop nor reconciliation yet. Building here costs the Rust work one more method to port, which is small beside the loop itself, and the evaluation (increment A) is needed either way.

**What PR #43 must then implement to stay equivalent** — the list is the interface, not Tart:

1. The same seam: a method chosen by the offering named in `start` and `check`; an offering no method runs is declined before any claim.
2. Each method reports its own offerings from measurement; the worker reports nothing until every method has answered once.
3. `measure` for a check and for a launch; `sweep` before each reconciliation's listing.
4. `place` → `ready` (before the claim) → claim → `prepare` → `run`, with the one-job configuration as a value in memory and a child process that takes standard input and lives as long as the job.
5. Inventory, retire, stop, cleanup and adoption through the methods, with opaque instance ids.
6. The machine's maximum counted across methods.
7. The container method's behaviour byte for byte (`protocol/host-lifecycle/` vectors), and this method's argument lists exactly as [contracts/worker-cli.md](./contracts/worker-cli.md) fixes them.
8. The guest measurement script and the delivery launcher as the same constants.

## R4 — D3: the image

**Decided by the design, for the owner to confirm.**

| Option | For | Against |
| --- | --- | --- |
| **(a) The owner's local image, cloned from a public image that already has the runner, the agent and Xcode** | Nothing to build or host; Xcode is kept current by the publisher (T-08); the runner is in the image, so a start downloads nothing | The runner in the image ages (GitHub refuses runners that are too old); trust in a third party's image |
| (b) A plain image; the runner is installed at each boot | Always the newest runner | Every start downloads ~200 MB and depends on a download succeeding before any measurement; slower; a failure mode per job |
| (c) A golden image the owner builds with Packer | Full control | The owner maintains macOS, Xcode and the runner by hand — the maintenance this product exists to remove |

**Chosen: (a).** The owner runs, once: `tart clone ghcr.io/cirruslabs/macos-<release>-xcode@sha256:<digest> running-man-macos`. The worker clones `running-man-macos` → `running-man-<runner id>` per job and **never pulls, pushes, or runs the image itself**.

- **Identity by measurement.** The worker reports what it reads of the image (`tart get running-man-macos --format json`: system, disk size, and the facts measured in the last guest made from it: macOS version and build, runner version). It never trusts the name.
- **The update routine** (documented, and the only one): Drain the offering → `tart clone <new reference> running-man-macos-next` → `running-man-worker check --macos-image running-man-macos-next` (boots one probe guest, measures it, removes it) → `tart delete running-man-macos && tart clone running-man-macos-next running-man-macos` → Resume. A runner too old to register shows as a failed start with GitHub's message; the routine is the fix.
- **Who maintains the image with Xcode**: the publisher of the public image (T-07, T-08), until the owner chooses (c). The licences inside it are the owner's to accept (T-09, A-03).
- Tart's automatic pruning of its cache when cloning can remove pulled images the owner wanted kept. The worker sets `TART_NO_AUTO_PRUNE` for its own calls so that nothing of the owner's is deleted as a side effect (**UNVERIFIED** that the variable still exists: read on 2026-12-25 in `Clone.swift`; A-08).

## R5 — D5: default and ceiling

**Decided by the design, for the owner to confirm.**

- Like every offering, nothing is wanted until the operator presses Start.
- The offering's own maximum, which the host reports (`OfferingReport.max`), is `min(what the owner allows, CEILING)`. The owner's number is 1 until changed on the Mac with `running-man-worker limit --offering macos/arm64/tart-vm <n>` ([contracts/worker-cli.md](./contracts/worker-cli.md)).
- `CEILING` is a constant of the method, **2 if A-04 confirms it** (T-16). It is not a setting: no flag, file or server value raises it.
- The owner's own guests count. Before a start the method counts running guests of any owner (`tart list`); when the count has reached the ceiling it declines with "the Mac is running as many virtual machines as it can" — and T-15's error from `tart run` is mapped to the same reason, for the race.

## R6 — D4: sharing the Mac with Linux runners — memory decides

**Decided by the design, for the owner to confirm.** The host's maximum stays a number of runners of all kinds together (issue #59): the owner's one dial. But a macOS guest costs several gigabytes of memory that it holds for as long as it runs, whatever the job does, and Docker's own virtual machine holds a fixed amount too. A count alone would let a 16 GB Mac be asked for what it cannot give. So:

**Before each guest, the method measures and decides** (in `place`, which may refuse — the start is then declined `local_limit` with the numbers, before any claim, and the offering backs off like any other):

| Measured on the Mac | With |
| --- | --- |
| Physical memory | `sysctl -n hw.memsize` |
| What the container engine's own machine is given | the engine's reported total memory (already in the engine facts) — 0 when no engine runs |
| What each running guest of any owner is given | `tart list` and `tart get <name> --format json` |
| What the new guest would be given | `tart get <image>` (the image's setting; the worker changes no size) |

Rule: `engine + running guests + this guest + RESERVE ≤ physical`, with `RESERVE` = 4 GB for the owner's own session (a constant; A-09 may correct it). No estimate, no label: only what the tools report at that moment.

What this deliberately does not do: it does not shrink Docker's machine, resize a guest, or move memory between kinds. If the Mac cannot hold both, the operator sees why on the macOS card and chooses — lower one, or change a size on the Mac.

The host-load measurements that another change adds to the worker's poll are for showing load; this rule does not depend on them.

## R7 — D6: labels, and `macos-latest`

**Decided by the design, for the owner to confirm.**

- The offering's row: `labels: ["macOS", "ARM64", "tart-vm"]`. With `self-hosted` first and the host's label and extra labels after, exactly as `labelsOf` builds every runner's labels. `macOS` and `ARM64` are what GitHub's own runner application reports for such a machine, so `[self-hosted, macOS, ARM64]` is what people already write.
- `macOS` and `tart-vm` become reserved (a host cannot be given them as its own label). `confusable()` over the known offerings stays empty: `macOS` ≠ `linux`.
- **On a Mac with both kinds**, `[self-hosted, <host label>]` alone can be given to either (issue #59). The card shows `[self-hosted, macOS, ARM64, tart-vm, <host label>]` for this kind. An operator who had one kind and written only the host's label must add `linux` or `macOS` when the second kind is started; the documentation and the release note say so in their first paragraph, because it is the one way this feature can change where an existing workflow runs.
- **`macos-latest`** and every other GitHub-hosted label: such a job is GitHub's and never reaches a self-hosted runner. Running Man registers no runner under such a label (GitHub would not route to it, and it would misdescribe the runner). The workflow changes one line; where it must run in either place, it uses a variable for `runs-on` as the cloud switch already documents.

## R8 — D2: delivering the one-job configuration

**Decided by the design, for the owner to confirm.**

| Channel | Command line | File | Log | Needs | Verdict |
| --- | --- | --- | --- | --- | --- |
| **Standard input of `tart exec -i`** (the guest agent) | constants only | none | none known (A-10) | the agent in the image (T-12, T-22); host on macOS 14+ | **chosen** |
| Standard input of `ssh` | constants only | none | none | a way to authenticate: the image's known password (then on a command line or in an askpass helper), or a key the worker would have to put into the guest first — a second secret and a second channel | fallback only |
| A one-shot folder shared with `--dir` | constants only | **a file on the Mac**, for a moment | none | nothing in the guest | **rejected**: it is a file, it makes a host folder visible to the job's guest (breaking FR-016's "no folder of the host mounted" as a measurable rule), and a share cannot be withdrawn from a running guest |
| An argument or environment variable of `tart run` / `tart exec` | **the secret** | — | — | — | **rejected** outright |

How:

```text
worker ──spawn──▶ tart exec -i running-man-<runner id> /bin/bash -c '<fixed launcher>'    argv: constants and the guest's name
worker ──stdin──▶ <one-job configuration>\n, then end of input
guest:  the launcher reads one line into ACTIONS_RUNNER_INPUT_JITCONFIG, exports it,
        changes to ~/actions-runner and exec's ./run.sh
```

The launcher is a compile-time constant with no value from the server in it. The child's exit is the runner's exit. In the guest the value exists only in the environment of the runner's own process tree — where the container method puts it too — and on no disk; the guest is destroyed afterwards in any case. This is `LaunchMethod.run({ jitConfig })` with `RunOptions.stdin`; the loop never sees a place to put the value.

**UNVERIFIED (A-10)**: that the line arrives intact, and that neither Tart, the agent nor the unified log records it. If A-10 fails, the fallback is `ssh` with a key made per guest — and the decision returns to the owner first.

## R9 — Order of a start, and its bounds

```text
start (names macos/arm64/tart-vm)
 └ measure (host side: tool, image, session)           fails → declined, nothing made
 └ place   (ceiling R5, memory R6, the method's slots) fails → declined local_limit
 └ ready   clone → run (detached) → wait for the agent → measure INSIDE the guest
           fails or exceeds the bound → guest removed, declined; nothing was claimed
 └ claim   the server re-evaluates the guest's facts; refusal → guest removed
 └ run     tart exec -i … with the configuration on standard input; lives as long as the job
 └ end     guest stopped and deleted; cleanup reported
```

- **Nothing is registered at GitHub before the guest has proved what it is**, and no secret exists while anything boots (`LaunchMethod.ready`, issue #59).
- The launch ticket for this offering is longer than two minutes (`KnownOffering.launchTtlMs`): provisionally **10 minutes**, replaced by "the measured time to an answering agent (A-07), doubled, at least 5 minutes". The bound inside `ready` is the ticket's deadline.
- `ready` gives up at once when the worker is stopped or the Mac goes to sleep; `sweep` at the next reconciliation removes a guest that carries a runner id nobody claims.
- `tart run` is started detached from the worker so that a guest outlives a worker restart (**UNVERIFIED**, A-13); the method finds it again by name.

## R10 — Verification inside the guest

Unchanged from the first text, and now [contracts/macos-verification.md](./contracts/macos-verification.md): one fixed, argument-free script run through `tart exec`; `sw_vers`, `uname`, `sysctl hw.optional.arm64`, `sysctl.proc_translated`, `kern.hv_vmm_present`, the hardware identity (which must differ from the host's — the measurement that turns "never in the owner's session" from a promise into a check), the mounts of type `virtiofs` (none), and the first bytes of the runner's listener program (a thin ARM64 Mach-O; a universal or x86-64 one is refused, because the public images carry Rosetta and an x86-64 runner would otherwise register as `X64`).

On the server this is the one place a method brings its own judgement: `judge(offering, facts)` in `src/core/offerings.ts` gains a branch for this offering, a pure function with a table test of every refusal.

What is not claimed: the facts come from programs in an image the owner chose; they show an honest image is what it says.

## R11 — Isolation, and the open point

The guest is started with one fixed argument list — no `--dir`, no `--net-host`, no bridged network, no exposed port, no socket, no disk option — asserted by a test over the exact argument list and a deny-list. No folder, clipboard, credential or device of the Mac is given.

**The open point (D7), unchanged in substance.** T-18: with the default network a job can reach whatever the Mac binds on all interfaces. Tart's FAQ says Softnet prevents it; Softnet's own README, as read on 2026-12-25, permits the bridge's gateway. A-12 decides, with three outcomes: (1) not reachable with Softnet → Softnet is required, and its one-time privileged setup is documented with what it grants; (2) reachable but stopped by a block rule that leaves the guest's network working → the rule joins the fixed list; (3) reachable and not stoppable → **back to the owner** with the listeners found, to accept a stated residual exposure for a trusted repository or to stop. The worker never runs `sudo` and never decides this by itself.

The image's own defaults (T-11: a known password, SSH on) are reachable from the Mac itself and, per the above, perhaps from another guest; accepted only for a trusted repository, and stated in the documentation.

## R12 — Not in scope, and what each would need

- **Signing identities and secrets in a guest** — out. A job imports its own identity from a workflow secret into the guest's keychain; the guest's destruction removes it. Anything where Running Man itself holds or hands over such a secret is issue #94's question and needs its answer first.
- **Intel and universal** — out; never by translation.
- **GPU** — a guest has what the framework gives. The templates' experimental Metal shim is not enabled and is not used.
- **Caches between jobs** — out: every guest starts from the image. A cache would need, before it could be allowed: a store the job can read but not write in place (a job that can write what the next job reads has broken "guests, not residents"); a key that includes the repository and what was built; a size bound and eviction on the Mac; and a channel that is not a writable host folder — the realistic shapes are a cache service on the loopback of the Mac that guests are explicitly allowed to reach (which cuts into R11) or GitHub's own cache action over the network (which works today, with no change here).
- **Linux guests by Tart**, **a container engine in a macOS guest** (T-21).

## R13 — Sleep

A guest is a process of the Mac and stops running when the Mac sleeps. What the job, the runner's connection to GitHub and the guest's clock do across a sleep is **UNVERIFIED** (A-11). The design assumes the worst and already has the answer from 004: after a wake the worker reconciles before anything starts; a guest whose runner GitHub has dropped is removed and its job recorded as interrupted, never re-run. The documentation tells the owner what the evaluation found, and how to keep a Mac awake while it lends (`caffeinate`, or the power settings) if that is what they want — Running Man changes no power setting itself.

## R14 — Deferred, to be filed as issues

- A cache between jobs (R12).
- Per-offering "Last check" on the host card (already deferred by issue #59).
- Reconciliation per method, so that a stopped container engine does not stop macOS starts on the same Mac (deferred by issue #59; it matters most here).
- A Mac with no container engine at all offering macOS only (deferred by issue #59).
- An image the owner builds (option (c)) as a documented path.
- The Rust worker's port of the method (R3).
