# Research: macOS Jobs — One More Offering of a Host

> **Revised on 2026-12-29 onto hosts and offerings** (see [spec.md](./spec.md)). Kept from the first text: the reading of Tart, verification inside the guest, delivery by standard input, the isolation analysis and its open point, ownership. Dropped: everything that re-keyed capacity or added per-Mac settings on the server — 008 and issue #59 did that work in general.
>
> **Revised again on 2026-12-29 after the evaluation on the owner's Mac** ([evidence/tart-evaluation.md](./evidence/tart-evaluation.md)). What it reported is in R15, and R4, R5, R6, R8, R9, R11 and R13 are rewritten for it. Every such value is **REPORTED by the operator; not verified by us**. The decision A-15 is the owner's and is open. Two owner decisions followed the report and are applied: **Xcode is out of scope**, and two more rows were run — A-16, a real job, and A-17, a worker restart — whose report made R8 and R9 definite (reported the same day; not verified by us).
>
> **Nothing here was executed by us.** No Mac was available to the design. Every fact is marked **CONFIRMED** (read in a primary source on the date given, with where) or **UNVERIFIED** (with the check on the Mac that settles it). CONFIRMED means "the source says so", never "it was observed".

## R0 — What this stands on

| Already built | Where | Used for |
| --- | --- | --- |
| Capacity, Start, Drain, Resume, holds, back-off per offering of a host; one host maximum shared | 008; `specs/008-runner-host-pool/contracts/several-offerings.md` | everything FR-006 lists |
| An offering's own maximum, reported by the host | `OfferingReport.max` (`shared/protocol.ts`) | the guest ceiling (R5) |
| A check per offering; a hold of one offering only; the engine verdict only for container offerings | issue #59 | macOS is not held when Docker is down |
| The launch-method interface | `worker/method.ts`, `worker/methods/index.ts` | the Tart launcher is one more entry (R3) |
| Ready before claim | `LaunchMethod.ready` | a guest is booted and measured before anything is registered (R9); the ordinary two-minute ticket is enough, as reported |
| A method that cannot answer holds only its own offerings; a machine with no container engine serves its other kind | `specs/008-runner-host-pool/contracts/several-offerings.md` §3a | macOS is served while Docker is stopped, and on a Mac without Docker |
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
| T-06 | The current released version number | **REPORTED 2026-12-29: 2.43.0** (the releases API was not reachable to us) | A-02 |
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

> Rows above still marked UNVERIFIED are as they stood before the evaluation; what the operator has since reported of T-06, T-16, T-18, T-22 and T-23 is in R15 and in the evidence record, as reported and not verified by us.

## R2 — Decisions for the owner to confirm

Each is **decided by the design, for the owner to confirm**, ranked by how much rests on it.

| # | Decision | Recommendation |
| --- | --- | --- |
| D1 | Which worker | **The current TypeScript worker**, as one more launch method (R3) |
| D2 | How the one-job configuration reaches the guest | **Standard input of `tart exec -i`** (R8) |
| D3 | Which image, and who keeps it current | **The owner's local image, cloned from the public `macos-tahoe-base` image pinned by digest; no Xcode (owner's decision); the worker never pulls** (R4) |
| D4 | How the Mac's maximum is shared with Linux runners | **One maximum in runners (issue #59), and a memory check by measurement before each guest** (R6) |
| D5 | Default and ceiling | **Nothing wanted until Start; 1 guest until the owner allows 2; never more than the licence ceiling** (R5) |
| D6 | Labels | **`self-hosted, macOS, ARM64, tart-vm`, the host's label; no `macos-latest`** (R7) |
| D7 | Network isolation | **Required: `--net-softnet --net-softnet-block=@host`, proved by data at every check; held without it** (R11) |
| D9 | How the runner is started in the guest and how the guest is started on the Mac | **Detached in the guest by a fixed launcher (perl, fork and setsid); the guest ends itself when the runner ends; `tart run` in its own session — as A-16 and A-17 reported** (R8, R9) |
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

**Decided by the design, for the owner to confirm. Xcode is out of scope by the owner's decision of 2026-12-29** ("I don't need Xcode"); the public Xcode image was reported as 71 GB to pull with a 140 GB disk and is not used.

**The image is the public base image, kept as the owner's local image**: `ghcr.io/cirruslabs/macos-tahoe-base`, pinned by digest. As reported (A-05, A-06): 27 GB to pull, about 33 GB on disk, 4 CPUs, 8 GB of memory, a 50 GB disk; macOS 26.6.2, native arm64; the Actions runner 2.338.2 (arm64 only, unregistered) and the guest agent are in it.

| | |
| --- | --- |
| Obtain, once | `tart pull --concurrency 16 ghcr.io/cirruslabs/macos-tahoe-base@sha256:<digest>` then `tart clone <the same reference> running-man-macos`. Reported: 1551 s at `--concurrency 16`, after about six minutes at the much slower default — the documentation names the flag |
| Prepare, once | In `running-man-macos`: set the DNS servers the guest will use (R11) and nothing else. No launcher is installed (R8) |
| Disk the Mac needs | The image, about 33 GB. Each guest is a copy-on-write clone (clone time 53–86 ms): a used guest was reported at roughly 1 GB, and can grow to the image's 50 GB disk at worst. Two guests: **about 35 GB in ordinary use, 133 GB in the worst case**. The pull needs the 27 GB download beside it once. The method's check holds the offering below **20 GB free per guest allowed** (provisional: twenty times the reported use, under half the worst case), measured with `df` |
| Never | The worker pulls, pushes, runs or changes the image. `TART_NO_AUTO_PRUNE` is set on every call the worker makes (reported present in A-08) so that nothing of the owner's is pruned |

- **Identity by measurement.** The worker reports what `tart get running-man-macos --format json` says, and what was measured inside the last guest made from it (macOS version and build, runner version). The name is never read for meaning.
- **The update routine**: Drain the offering → pull the new digest → `tart clone … running-man-macos-next` → set DNS in it → `running-man-worker check --macos-image running-man-macos-next` (one probe guest, measured, removed) → `tart delete running-man-macos && tart clone running-man-macos-next running-man-macos` → Resume. A runner too old to register shows as a failed start with GitHub's words; this routine is the fix. The base image is rebuilt by its publisher monthly (T-08).
- **Licences of what the image contains** (macOS in the guest is covered by A-04; the rest is the base image's preinstalled software): **not yet answered — an open, blocking row for the owner** (A-03, second half).
- An operator who later needs Xcode installs the one they need into their own local image and accepts its licence themselves; nothing in the product changes, and it is not part of this feature.

## R5 — D5: default and ceiling

**Decided by the design, for the owner to confirm.**

- Like every offering, nothing is wanted until the operator presses Start.
- **`CEILING = 2`, a constant of the method.** Reported (A-04): the licence shipped with the Mac reads "up to two (2) additional copies or instances"; two guests ran and the third failed with "The number of VMs exceeds the system limit". No flag, file or server value raises it.
- **The permitted purposes, exactly as reported**: development, testing during development, macOS Server, or personal non-commercial use; not "service bureau, time-sharing" or similar. This is the owner's reading and is not interpreted further here. It is a standing constraint of the offering ([spec.md](./spec.md) FR-027): it is for the owner's own development and testing, and serving other parties' jobs is outside it.
- The offering's own maximum, which the host reports (`OfferingReport.max`), is `min(what the owner allows, 2)`; the owner's number is 1 until changed on the Mac ([contracts/worker-cli.md](./contracts/worker-cli.md)).
- The owner's own guests count. Before a start the method counts running guests of any owner (`tart list`); at the ceiling it declines with "the Mac is running as many virtual machines as it can", and the reported error from `tart run` is mapped to the same reason, for the race.

## R6 — D4: sharing the Mac with Linux runners — memory decides

**Decided by the design, for the owner to confirm.** The host's maximum stays a number of runners of all kinds together (issue #59). But a guest holds its memory for as long as it runs, whatever the job does, and the container engine's own machine may take up to its limit. A count alone asks a Mac for what it cannot give — which is what the evaluation showed.

**Before each guest, the method measures and decides** (in `place`, which may refuse: the start is declined `local_limit` with the numbers, before any claim, and the offering backs off like any other):

| Term | Measured with | Note |
| --- | --- | --- |
| `physical` | `sysctl -n hw.memsize` | |
| `engine` | the engine's reported total memory (its machine's limit), already in the engine facts; 0 when no engine answers. Where **every** Linux runner has a memory limit set on this host (`running-man-worker resources`), the smaller of that limit and (the limit per runner × the Linux runners this host is asked to keep, as the worker last started them) | so fewer Docker runners make room only when their memory is bounded |
| `guests` | for each running guest of any owner: its **configured** memory, `tart get <name> --format json` | never the resident size of the virtualisation process: reported as unreliable (10.4 GB idle, 1.6 GB working, for a guest whose footprint was 8.2 GB) |
| `this` | the image's configured memory | the worker changes no size |
| `RESERVE` | 4 GB, a constant | for the owner's own session |

**Rule**: `engine + guests + this + RESERVE ≤ physical`.

**Worked example, with the reported numbers** (a 36 GB Mac; engine limit 23.6 GiB; a guest configured at 8 GB, footprint 8.2 GB):

| Asked | Sum | Allowed | What the evaluation saw without the rule |
| --- | --- | --- | --- |
| First guest beside the engine | 23.6 + 0 + 8 + 4 = 35.6 ≤ 36 | **yes** | free memory 68 % → 50 % under load |
| Second guest beside the engine | 23.6 + 8 + 8 + 4 = 43.6 > 36 | **no**: declined, "the Mac has not the memory for another guest: 43.6 GB needed of 36" | 42 % free at pressure level 2 (warning); swap from almost 0 to 2.4 GB |
| Second guest, engine limit lowered to 16 GiB | 16 + 8 + 8 + 4 = 36 ≤ 36 | **yes** | — |
| Second guest, Linux runners limited to 4 GB each and two kept | min(23.6, 8) + 8 + 8 + 4 = 28 ≤ 36 | **yes** | — |

So on this Mac the worker would have allowed **one guest beside the Docker runners**, and a second only with a lower engine limit or with fewer, memory-bounded Docker runners. The rule does not shrink the engine's machine, resize a guest, or move memory between kinds: when both do not fit, the macOS card says why and the operator chooses.

The activity measurements the worker now sends (memory in use, 0.9.0) are for showing load; this rule does not use them, because what is in use now says nothing of what a guest will hold.

## R7 — D6: labels, and `macos-latest`

**Decided by the design, for the owner to confirm.**

- The offering's row: `labels: ["macOS", "ARM64", "tart-vm"]`. With `self-hosted` first and the host's label and extra labels after, exactly as `labelsOf` builds every runner's labels. `macOS` and `ARM64` are what GitHub's own runner application reports for such a machine, so `[self-hosted, macOS, ARM64]` is what people already write.
- `macOS` and `tart-vm` become reserved (a host cannot be given them as its own label). `confusable()` over the known offerings stays empty: `macOS` ≠ `linux`.
- **On a Mac with both kinds**, `[self-hosted, <host label>]` alone can be given to either (issue #59). The card shows `[self-hosted, macOS, ARM64, tart-vm, <host label>]` for this kind. An operator who had one kind and written only the host's label must add `linux` or `macOS` when the second kind is started; the documentation and the release note say so in their first paragraph, because it is the one way this feature can change where an existing workflow runs.
- **`macos-latest`** and every other GitHub-hosted label: such a job is GitHub's and never reaches a self-hosted runner. Running Man registers no runner under such a label (GitHub would not route to it, and it would misdescribe the runner). The workflow changes one line; where it must run in either place, it uses a variable for `runs-on` as the cloud switch already documents.

## R8 — D2: delivering the one-job configuration, and starting the runner detached

**Decided by the design, for the owner to confirm. Definite since A-16** (reported; not verified by us).

**The channel is the standard input of `tart exec -i`, and nothing else.** Reported (A-10, A-16): the value arrived intact; it was then present in the runner's environment, and in no argument list in the guest or on the Mac, none of the guest folders searched (home, temporary files, logs) and no test log. **The guest agent logs the text of every `tart exec` command** (`/private/tmp/tart-guest-agent.log` in the guest) **but not its standard input** — so the value is never put in a command, and the launcher's text carries nothing from the server. The alternatives stay rejected: `ssh` needs a second secret; a shared folder is a file on the Mac and a host folder in the guest; an argument or an environment variable of a `tart` call is the secret on a command line, and in that log.

**Why detached** (A-13): a command started through `tart exec` dies with its client. So the runner is detached inside the guest and `tart exec` returns once it is up. Reported (A-16): `perl` with `fork` and `setsid` worked at the first try; the runner's shell then has parent 1 and its own process group, and `launchctl submit` was not needed. Two jobs ran green, every step, on two fresh guests; the launcher returned in 4.4 s and 1.0 s.

**The launcher** is one fixed text, a compile-time constant of the worker, passed as the argument of `/bin/bash -c`. It uses only what the base image ships (`bash`, `perl`, `pgrep`, `sudo`). It is not installed in the image: nothing to prepare, and nothing that can drift from the worker that relies on it. In order:

1. Reads **one line** from standard input into a shell variable and exports it as `ACTIONS_RUNNER_INPUT_JITCONFIG`; reads nothing else.
2. Changes to `~/actions-runner` and runs `perl -e` with a fixed program that forks, calls `setsid` in the child, reopens the standard streams on `/dev/null` and a log file that never holds the value, and `exec`s the supervisor: `./run.sh`, and when it returns for any reason, `sudo -n /sbin/shutdown -h now`.
3. Unsets the variable in its own shell, waits until `pgrep -f bin/Runner.Listener` finds the runner (at most 20 s), prints one word — `started` or `failed` — and exits.

**What exists in the guest during the job, stated plainly.** The configuration itself is only in the environment of the runner's own processes. The runner, as every ephemeral runner does, writes its own `.runner`, `.credentials` and `.credentials_rsaparams` into its folder for the length of the job and removes them at the end (reported). They are on the guest's disk, readable by the job — as they are in a container. The guest serves **one job and is then destroyed**, and its disk with it. FR-018 is worded for this.

**How the worker learns that the runner ended** — both ways were tried (A-16):

| | Polling the guest: `tart exec <guest> pgrep -f bin/Runner.Listener` | The guest shuts itself down after `run.sh` |
| --- | --- | --- |
| Reported | exit 0 while it runs, 1 once it has ended, 2 when the guest is stopped or deleted | no password asked; `tart run` exits by itself with status 0, and Softnet with it; the job was still reported green; afterwards no registration was left |
| Needs | the agent to answer for the whole job | nothing but `tart list` on the Mac |
| After a worker restart | works while the agent answers | works: the state is the guest's own |
| A crash of the runner, a hung guest | a crash is seen; a silent agent is "unknown" | a crash ends the guest; a hang is bounded by the job's timeout at GitHub and by Drain or Stop |

**Chosen: the guest shuts itself down, and the end of a runner is its guest no longer running in `tart list`** — one signal, the guest's own, which covers a crash and needs nobody to have been watching. The poll is kept for the one thing it alone can say: **whether a job is executing** (`pgrep -f bin/Runner.Worker`; 0 running, 1 none, anything else unknown), which `retire` asks; unknown declines the retire, as for a container.

**The outcome is never read from an exit code.** `tart exec` returns the launcher's status, `tart run` returned 0 for a guest that shut down, and a guest that is gone says only that. The method reports the runner's exit as **unknown** in every case; what the job did is GitHub's to say.

**A job lost with its guest** (reported, A-17 case 1): GitHub showed the job as running for about ten minutes, then failed it and removed the registration by itself. Meanwhile the worker has reported the guest gone and its cleanup, so the dashboard shows the runner as ended with its job's result not yet known, and the job's link; when GitHub concludes the job, it shows failed. Running Man neither re-runs the job nor removes that registration twice.

## R9 — Order of a start, its bounds, and what outlives the worker

```text
start (names macos/arm64/tart-vm)
 └ measure (host side: tool, Softnet, image, session, disk)   fails → declined, nothing made
 └ place   (ceiling R5, memory R6, the method's slots)        fails → declined local_limit
 └ ready   clone → tart run (own session) → the guest ANSWERS → measure INSIDE the guest
           fails or exceeds its bound → guest removed, declined; nothing was claimed
 └ claim   the server re-evaluates the guest's facts; refusal → guest removed
 └ run     tart exec -i … launcher; the configuration on standard input; returns when the runner is up
 └ end     the guest stops itself; the worker deletes it; cleanup reported
```

- **Nothing is registered at GitHub before the guest has answered and proved what it is.** The evaluation met exactly this: at a first try the guest did not answer, a configuration had already been asked for, and an unused registration was left to be removed. `LaunchMethod.ready` is before the claim for that reason.
- **The ordinary two-minute launch ticket is kept**: no `launchTtlMs`. Reported: the agent answers 27–33 s after the clone (A-07); from clone to "Listening for Jobs" took 41.1 s and 35.5 s, and to the job's start 42.5 s and 36.6 s (A-16). `ready` gives up after **90 s** — more than twice the slowest reported — which leaves 30 s of the ticket for the measurement and the claim; the launcher then needs seconds.
- `ready` gives up at once when the worker is stopped; `sweep` at the next reconciliation removes a guest whose runner nobody claims.

**Where `tart` and Softnet are found.** Reported (A-17): under launchd `tart run` failed with "softnet not found in PATH" until `/opt/homebrew/bin` was on the path. So neither is searched for at run time. When the owner enables the offering on the Mac (`running-man-worker macos enable`, in their own shell) the worker resolves the absolute path of `tart` and the directory that holds `softnet`, shows both, and records them in its settings; every later call uses that absolute path and a `PATH` of that directory followed by the system's. A recorded path that no longer answers makes the offering not launchable, with the command to run again.

**The guest outlives the worker — definite since A-17** (reported; not verified by us), with a job sleeping 240 s in the guest and a throwaway launchd agent as the parent of `tart run`:

| Case | Reported |
| --- | --- |
| 1. plain child, `launchctl kickstart -k` | the guest dead within 5 s, with `tart run` and Softnet; the job failed |
| 2. `AbandonProcessGroup`, `kickstart -k` | survived, its parent became 1; job green |
| 3. own session, `kickstart -k`, then `bootout` / `bootstrap` on the same guest | survived both, parent already 1; job green |
| 4a. `AbandonProcessGroup`, `bootout` / `bootstrap` | survived; job green |
| 4b. own session, `bootout` of the parent that started it | survived (no job in this check) |
| 5. `launchctl submit` | not needed |

For the survivors: the same `tart run` process throughout, `tart list` showed the guest running, and another process could stop and delete it. Softnet is a child of `tart run`, runs as the ordinary user, and was never left behind.

**Chosen: `tart run` in its own session** — it does not depend on the worker's service definition, as `AbandonProcessGroup` would. **How the worker does that**: through the command runner it already has, with one new option, `detached`, which the real runner implements with the runtime's own process start in a new session (`spawn` with `detached: true`, standard streams to a log file under the worker's state directory, and not waited for). No helper program is shipped and no scripting runtime of the Mac is relied on. Two things remain to be shown for it, and are tasks: a unit test with the injected runner that the option and the exact argument list are passed; and **one live row (C-16) that the real worker's guest survives `kickstart -k`** — what A-17 showed was a session made by the test's own means, not by the worker's runtime. If that row fails, the fallback is the documented one: `/usr/bin/perl -MPOSIX -e 'setsid(); exec @ARGV'` in front of the same argument list, which is what the evaluation's own-session case amounts to; and after that `AbandonProcessGroup` in the worker's agent.

**After a restart** the worker finds its guests by name: `running-man-<runner id>` in `tart list`. A running one is adopted and waited for; a stopped one is deleted and its end reported; one whose runner the server does not know is removed at reconciliation. The worker's own update still waits for running guests (FR-023).

## R10 — Verification inside the guest

Unchanged from the first text, and now [contracts/macos-verification.md](./contracts/macos-verification.md): one fixed, argument-free script run through `tart exec`; `sw_vers`, `uname`, `sysctl hw.optional.arm64`, `sysctl.proc_translated`, `kern.hv_vmm_present`, the hardware identity (which must differ from the host's — the measurement that turns "never in the owner's session" from a promise into a check), the mounts of type `virtiofs` (none), and the first bytes of the runner's listener program (a thin ARM64 Mach-O; a universal or x86-64 one is refused, because the public images carry Rosetta and an x86-64 runner would otherwise register as `X64`).

On the server this is the one place a method brings its own judgement: `judge(offering, facts)` in `src/core/offerings.ts` gains a branch for this offering, a pure function with a table test of every refusal.

What is not claimed: the facts come from programs in an image the owner chose; they show an honest image is what it says.

## R11 — Isolation: the network is settled by the evaluation

The guest is started with one fixed argument list — no `--dir`, no `--net-host`, no bridged network, no exposed port, no socket, no disk option — asserted by a test over the exact list and a deny-list. No folder, clipboard, credential or device of the Mac is given.

**Reported (A-12), from inside a guest:**

| Destination | Default network | `--net-softnet` | `--net-softnet --net-softnet-block=@host` |
| --- | --- | --- | --- |
| The Mac, by the guest's gateway address | reached | **reached** | not reached |
| The Mac, by its address on the local network | reached | not reached | not reached |
| A service on the local network | reached | not reached | not reached |
| Another guest | not reached | not reached | not reached |
| GitHub | yes | yes | **only with a public DNS server set in the guest** |

So **the offering REQUIRES `--net-softnet --net-softnet-block=@host`**, both, always. The default network reaches the Mac and everything around it; Softnet alone still reaches the Mac by the gateway address (as its own README had said, against Tart's FAQ — T-18). Softnet takes a new subnet at each run, so the block names `@host` and never an address.

**DNS.** With `@host` blocked the guest cannot use the Mac as its resolver. **The DNS servers are set in the image, by the operator, when it is prepared** (`networksetup -setdnsservers <service> <servers>` in `running-man-macos`): which servers is the operator's choice, it is set once, and nothing is passed at boot — a setting applied at boot would be one more command run in every guest, with a value that came from outside it. The check **measures** it: from inside the probe guest, `github.com` must resolve and `https://github.com` must answer. A guest that cannot resolve is refused `guest_dns_unavailable` with the fix named.

**Held without it, by data and not by configuration.** At every check (never per launch) the method proves the block the way the engine-runners design proves its own: the worker opens a listener on an unused port of the Mac, on all its addresses, and tells the probe guest — as fixed-shape arguments, an address and a port — to send one random word to the guest's gateway address and to the Mac's address on the local network. **The word must not arrive.** One listener serves both this probe and any other method's on the same host. Outcomes:

| Measured | The offering |
| --- | --- |
| Softnet not installed, or not usable by this account | not launchable: `softnet_missing` — "Softnet is not installed, or cannot be used by this account" |
| The word arrives | held: `host_reachable_from_guest` — the rule is broken on this Mac; nothing starts by this method |
| The word does not arrive, GitHub answers | launchable |
| The probe could not run | held: the check is incomplete |

Softnet's own set-up is a security matter for the owner and is recorded in [plan.md](./plan.md): it made its binary root-owned and setuid, and running it set the DHCP lease time to 600 s. The worker never installs it and never uses `sudo`.

The image's own defaults (T-11: a known password, SSH on) are reachable from the Mac itself; another guest was not reached in any mode. Accepted for a trusted repository, and stated in the documentation. No IPv6 neighbour answered in the evaluation; IPv6 is not otherwise examined.

## R12 — Not in scope, and what each would need

- **Signing identities and secrets in a guest** — out. A job imports its own identity from a workflow secret into the guest's keychain; the guest's destruction removes it. Anything where Running Man itself holds or hands over such a secret is issue #94's question and needs its answer first.
- **Intel and universal** — out; never by translation.
- **GPU** — a guest has what the framework gives. The templates' experimental Metal shim is not enabled and is not used.
- **Caches between jobs** — out: every guest starts from the image. A cache would need, before it could be allowed: a store the job can read but not write in place (a job that can write what the next job reads has broken "guests, not residents"); a key that includes the repository and what was built; a size bound and eviction on the Mac; and a channel that is not a writable host folder — the realistic shapes are a cache service on the loopback of the Mac that guests are explicitly allowed to reach (which cuts into R11) or GitHub's own cache action over the network (which works today, with no change here).
- **Linux guests by Tart**, **a container engine in a macOS guest** (T-21).

## R13 — Sleep

**Could not be measured** (A-11): the owner does not want the Mac put to sleep. The design keeps its assumption of the worst and 004's answer to it: after a wake the worker reconciles before anything starts; a guest whose runner GitHub has dropped is removed and its job recorded as interrupted, never re-run. The documentation says plainly that sleep with a macOS guest is **unproven**, and that a Mac lending macOS runners should be kept awake by its owner's own power settings — Running Man changes none.

## R14 — Deferred, to be filed as issues

- A cache between jobs (R12).
- Per-offering "Last check" on the host card (already deferred by issue #59).
- Xcode in the image as a documented path, for an operator who needs it (out of scope by the owner's decision).
- What sleep does to a guest, measured (A-11 was not). *Owner, 2026-12-31: not applicable by the owner's choice — no sleep test will be run (#157).*
- An image the owner builds (option (c)) as a documented path.
- The Rust worker's port of the method (R3). *Owner, 2026-12-31: the Rust worker app is parked (#152).*

## R15 — What the evaluation reported, and what stays unproven

The record is [evidence/tart-evaluation.md](./evidence/tart-evaluation.md); every value is **REPORTED by the operator; not verified by us**. What it settled of R1: T-06 (Tart 2.43.0; its formula also installs Softnet 0.26.0), T-16 (two guests; the third refused), T-18 (see R11), T-22 (runner and agent present in the base image), most of T-23. What it changed in the design: the ceiling is a constant 2 with the licence's purposes as a standing constraint (R5); the image is the base image and Xcode is out (R4); the two-minute ticket stays (R9); the memory rule has a worked example and uses configured memory (R6); the network flags are required and proved by data (R11); the runner is detached in the guest and the outcome is never an exit code (R8).

**Since then, A-16 and A-17** (reported the same day; not verified by us): a real job ran green twice with the runner detached in the guest, and a guest and its job survived a restart of the process that started it when `tart run` had its own session. R8 and R9 are definite for it. Two requirements came with it and are in the design: `tart run` in its own session, guests found again by name; and the directory holding Softnet on the `PATH`, with the guest answering before any configuration is asked for.

**Still unproven**, in the order it matters:

1. The licences of what the base image contains — **open, the owner's to answer** (A-03, second half). *Owner, 2026-12-31: "already read and accepted" — the owner's statement, not verified by us; the enable command still asks on the Mac (#156).*
2. The own-session start made by the **real worker** (its runtime's detached start under launchd), as opposed to the evaluation's own means — C-16.
3. The Softnet block proved by data through the worker's own probe (a word that must not arrive) — designed (R11), first run at C-01.
4. Sleep — **not measured** (A-11); see R13. *Not applicable by the owner's choice (2026-12-31): it stays unmeasured (#157).*
5. A real job through the worker itself, and everything else of section C.

Xcode is no longer on this list: it is out of scope.

**Owner, 2026-12-31** (#156): the two starts of the **test** guest without the host block, as the control that shows the probe can see an arrival, are accepted. They still happen only after the own-use acknowledgement that the enable command asks for on the Mac, and a job's guest is never started that way.
