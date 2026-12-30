# Feature Specification: macOS Jobs — One More Offering of a Host

**Feature Branch**: `005-macos-jobs`
**Created**: 2026-12-25 · **Revised**: 2026-12-29
**Status**: Increment B built on 2026-12-30 — the `tart-vm` launch method, the owner's commands, the server's and the dashboard's side — and tested against a scripted stand-in for `tart` only; **nothing of it has run on a Mac**, and every live row is pending ([evidence/acceptance-tart-mac.md](./evidence/acceptance-tart-mac.md)). The evaluation on the owner's Mac was carried out on 2026-12-29 and is recorded as reported ([evidence/tart-evaluation.md](./evidence/tart-evaluation.md)); its decision (A-15) is GO, in the owner's words of 2026-12-30: "go on building the Tart kind". The second half of A-03 (the licences of what the base image contains) is still the owner's to answer. Issue #58.

> **Revised on 2026-12-29 onto hosts and offerings.** The first text (2026-12-25) was written when the product had one paired Mac with one pool: it re-keyed capacity by "target", added `hosts.macos_max` and `settings.macos_deployment_label`, and named a migration and a release. Since then 008 made capacity belong to an *offering of a host*, and issue #59 made a host launch more than one offering at once behind a launch-method interface in the worker. macOS jobs are now **one more offering — `macos/arm64/tart-vm` — of any Apple Silicon host**, and this text builds only what that offering itself needs. It names no migration and no release number: "the next free" of each, chosen when it is built. The three principles of the first text are kept unchanged, and so is its research wherever it still holds.

> **Revised again on 2026-12-29 for what the evaluation reported**, and for two decisions of the owner that followed it: Xcode is out of scope, and a real job and a worker restart are to be tried before the launcher is built. What changed: the ceiling and its purposes (FR-008, FR-027), the image (FR-014), the network (FR-019, FR-028), the detached runner (FR-018, FR-029, FR-030), and the launch ticket (SC-003).

## Overview

An operator whose workflows need macOS (a build or a test that must run on macOS) today pays for GitHub-hosted macOS minutes, the most expensive kind. Their Apple Silicon Mac already lends Linux ARM64 runners. This feature lets the same Mac lend **macOS ARM64 runners, each in a virtual machine made for one job and destroyed after it**.

Three principles decide everything else:

1. **Never substitute.** A request for macOS is served by genuine macOS on Apple Silicon in a virtual machine, or it is not served. A failed, held or waiting macOS start never causes a Linux runner, a translated or Intel runner, or a process in the Mac's own session to be started in its place.
2. **Evaluate on the real Mac before building.** The method (Tart) is examined on the owner's Mac first — its licence, Apple's limit on macOS guests, what an image costs in disk and memory, how long a start takes, whether teardown is clean, what sleep does. Until that evaluation is recorded as **GO**, no launcher is built and no document states a supported version or a measured value.
3. **Jobs are guests, not residents.** Workflow code runs only inside a guest that was created for that one runner from an image no job can change, and that is removed when the runner ends. Nothing of the Mac's — files, keychain, clipboard, credentials, the Running Man pairing — is given to a guest.

## Clarifications

### Session 2026-12-29 (the revision)

- Q: Is macOS a second "target" of the one Mac? → A: No. It is an offering of a host, exactly as Linux ARM64 in a container is. Capacity, Start, Drain, Resume, holds, back-off, the shared maximum, records and savings come from 008 and issue #59 and are not specified again here.
- Q: Does it get its own deployment label or its own maximum setting on the server? → A: No. It carries the host's label like every runner of the host; its own maximum is reported by the host (issue #59, "an offering may have a maximum of its own").
- Q: Which worker builds it? → A: The current worker, as one more launch method (decision D1, for the owner to confirm).
- Q: What starts first, the guest or the registration? → A: The guest. It is cloned, booted and measured before the worker asks for the one-job configuration, so nothing is registered at GitHub for a guest that never comes up and no secret is held while something boots.

## User Scenarios & Testing

### User Story 1 — Evaluate the method on this Mac before anything is built (Priority: P1)

The Mac's owner follows an ordered checklist on the Mac, with no Running Man code involved, and records what was measured and a GO or NO-GO.

**Independent test**: [quickstart.md](./quickstart.md) section A is carried out and [evidence/tart-evaluation.md](./evidence/tart-evaluation.md) holds a value, a date and the versions for every item, and a decision by a named person.

**Acceptance**: (1) every item of the record has a measured value or "could not be measured, because …"; (2) a NO-GO on any blocking item stops the feature with the facts stated and the next candidate named; (3) until GO, the offering is not reported by any worker.

### User Story 2 — A real macOS job in a fresh guest (Priority: P1)

**Given** a host that reports the macOS offering and an operator who presses Start on its card, **when** a workflow with `runs-on: [self-hosted, macOS, ARM64]` is dispatched, **then** it runs in a guest created for that runner, prints `macOS`, `ARM64`, `Darwin arm64` and a macOS version, and afterwards neither the guest nor the registration exists.

### User Story 3 — Genuine macOS on Apple Silicon, or nothing (Priority: P1)

**Given** any failed check — the image is missing, the guest reports another system or a translated process, the runner program in the guest is not ARM64, the guest turns out to be the Mac itself — **then** no registration is requested, the offering says which check failed with the observed value and what to do, the queued job stays queued, and nothing else is started for it.

### User Story 4 — macOS beside Linux on one Mac (Priority: P1)

**Given** a Mac that offers both kinds, **then** each has its own card, number, Drain and Resume; the Mac's maximum bounds them together; draining one leaves the other serving; a hold of one does not hold the other (issue #59). **And** a guest is not started when the Mac has not the memory for it, with that reason shown.

### User Story 5 — A macOS job cannot reach the Mac or another job (Priority: P1)

A job's inspection finds no folder of the Mac, no clipboard, no keychain item of the Mac, no Running Man credential; a second job finds nothing the first wrote.

### User Story 6 — Recovery (Priority: P2)

A missing image holds the offering without repeated attempts; a sleeping Mac, a restarted worker and an interrupted start leave no guest behind and no registration without a guest; a guest that Running Man did not make is never touched.

### User Story 7 — Live proof with redacted evidence (Priority: P3)

Every step of the acceptance procedure has saved, redacted evidence, or reads LIVE VALIDATION PENDING.

### Edge Cases

- The Mac already runs two macOS guests of the owner's own: the offering waits with "the Mac is running as many virtual machines as it can", backs off, and starts nothing else.
- The isolating network tool is removed from the Mac, or an update leaves its block ineffective: the next check holds the offering; running guests finish.
- The guest cannot resolve names (no DNS server set in the image): refused before any registration, with the fix named.
- Nobody is logged in on the Mac, or the login keychain is locked: no guest can start; the offering is reported held with that reason.
- The image is replaced while a guest made from the old one runs: the running job finishes; the next guest is made from the new image and is measured afresh.
- The guest boots but its agent never answers: the attempt ends at the bound, the guest is removed, no registration was ever requested.
- The worker is restarted while a job runs in a guest: the guest and its job go on; the worker finds the guest again by its name.
- A workflow says `runs-on: macos-latest`: it is a request for a GitHub-hosted runner and never reaches this offering (see FR-012).
- A host with both kinds and a workflow that names only the host's label: it can be given to either kind (issue #59); the card shows the line that names the kind.

## Requirements

### Standing rules

- **FR-001**: Running Man stays a standalone application with no dependency on any deployment platform.
- **FR-002**: The server never contacts a container engine or a virtualisation tool; only the host's worker does. Long-lived GitHub credentials stay on the server. A runner's one-job configuration is never stored, never logged and never put on a command line — on the Mac or in the guest.
- **FR-003**: Every existing offering keeps working unchanged: labels, workflows, controls, records. A host that does not report the macOS offering sees no difference at all.
- **FR-004**: Deferred work is filed as issues, never as notes in the code.

### The offering

- **FR-005**: macOS jobs are the offering `macos/arm64/tart-vm`: operating system `macos`, architecture `arm64`, method `tart-vm`. It is reported by a host's worker **only from measurement on that host** (FR-015), never from the host's name, a label or an image's name.
- **FR-006**: Capacity, Start, the number to keep ready, Drain, Resume, holds, back-off, allocation among repositories and accounts, the shared host maximum, recovery, the runner record, savings and the dashboard's presentation of an offering are those of 008 and issue #59. This feature MUST NOT add a second mechanism for any of them.
- **FR-007**: The offering MUST start with nothing wanted (like any offering) and MUST be offered a number to keep ready of at most its own maximum, which the host reports: the smaller of what the Mac's owner allows on the Mac (1 until changed) and the hard ceiling of FR-008.
- **FR-008**: The hard ceiling is **two** macOS guests at once on one Mac: a constant of the method, not a setting. Reported by the evaluation (A-04): the licence shipped with the Mac reads "up to two (2) additional copies or instances", two guests ran, and the third was refused by the system.
- **FR-009**: A guest MUST NOT be started when the Mac has not the memory to give it, as measured on the Mac at that moment ([research R6](./research.md)); the start is declined with the numbers, and nothing else is started in its place.

### Labels

- **FR-010**: A macOS runner carries, in order: `self-hosted`, `macOS`, `ARM64`, `tart-vm`, the host's label, then the host's extra labels. `macOS` and `tart-vm` join the reserved labels. No label is added beyond these.
- **FR-011**: The documented requests are `[self-hosted, macOS, ARM64]` (any host that offers it) and `[self-hosted, macOS, ARM64, tart-vm, <host label>]` (this host only, where the host has more than one kind). No Linux runner's labels satisfy either, and no macOS runner's labels satisfy a documented Linux request; a table test proves both.
- **FR-012**: A workflow that says `macos-latest`, `macos-15` or any other GitHub-hosted label is not served and not intercepted: GitHub gives such a job to its own runners. The documentation MUST say so, and MUST say what to write instead. Running Man MUST NOT register a runner under a GitHub-hosted label.

### One guest per job

- **FR-013**: A macOS job runs only in a guest cloned for that one runner from the image the Mac's owner prepared, and removed when the runner ends for any reason. No workflow code runs in the owner's session, as a process on the Mac, or in anything that persists between jobs.
- **FR-014**: The image is the public macOS base image, kept by the Mac's owner as a local image and pinned by digest; it carries no Xcode, which is out of scope. The image is obtained, chosen and replaced by the Mac's owner, on the Mac. Running Man never installs the virtualisation tool, never downloads an image, never accepts a licence on anyone's behalf, and never deletes an image or a guest it did not make.
- **FR-015**: Before the offering is reported, the worker measures on the Mac: Apple Silicon and a natively running worker (as today); the tool present and of a supported version; the image present; a session in which a guest can start. Any of these missing: the offering is not reported as launchable, and `check` on the Mac says which.
- **FR-016**: Before any registration is requested, the worker measures **inside the guest that will run the job** and the server re-evaluates: the system is macOS, the kernel Darwin, the machine `arm64`, the process not translated, the environment a virtual machine, its hardware identity different from the host's, no folder of the host mounted, and the runner program a thin ARM64 binary. A fact that is missing fails the check.
- **FR-017**: The guest is started, **answers**, and is measured **before** the one-job configuration is claimed. A guest that cannot be made ready within the bound (90 seconds, inside the ordinary two-minute launch ticket) causes no registration, is removed, and is reported with the reason.
- **FR-018**: The one-job configuration reaches the runner in the guest as bytes on the standard input of one process, once. It is in no argument list, no command text (the guest's agent logs commands), no environment of a process on the Mac, no file on the Mac or in the image, no job definition, no shared folder and no log: in the guest it exists only in the environment of the runner's own processes. The runner's own credential files, which it derives and keeps in its folder for the length of the job, exist on the guest's disk as they do in a container; the guest serves one job and is destroyed. The configuration is delivered only to the guest that passed FR-016.
- **FR-019**: A guest receives nothing else: not the pairing credential, the server's address, any GitHub credential, a folder, the clipboard, or a device of the Mac. A job MUST NOT be able to reach the Mac by any of its addresses, a device on the Mac's network, or another job's guest or container.
- **FR-028**: Every guest MUST be started on the isolating network with the host blocked (`--net-softnet --net-softnet-block=@host`), never on the default network. The worker MUST prove at each check, by data, that a guest cannot reach the Mac — a word sent from a probe guest to a listener of the worker's must not arrive — and that the guest can resolve and reach GitHub. Where the isolating network is absent, or the word arrives, the offering MUST be held with that reason and nothing started by this method. Running Man never installs the network tool and never uses elevated rights.
- **FR-029**: The runner MUST be started **detached** inside the guest (its own session, parent 1), so that it does not end with the command that started it or with the worker. The guest MUST shut itself down when its runner ends, and the end of a runner is its guest no longer running.
- **FR-030**: A runner's outcome MUST NOT be taken from the exit status of any command on the Mac or of the guest: the method reports the exit as unknown, and what the job did is what GitHub says of it. A job lost with its guest is failed by GitHub after about ten minutes, and is shown as GitHub shows it.
- **FR-031**: A guest and the job in it MUST outlive a restart of the worker: the guest is started in its own session, and the worker finds its guests again by name (the name carries the runner's id).
- **FR-032**: The virtual-machine tool and the directory of the isolating-network tool are resolved once, when the owner enables the offering in their own shell, shown, and recorded; they are never searched for at run time. A recorded path that no longer answers makes the offering not launchable, with the command to run.

### What the offering is for

- **FR-027**: This offering is for the Mac owner's **own development and testing**. The licence under which macOS guests run was reported by the owner as permitting development, testing during development, macOS Server, or personal non-commercial use, and as not permitting "service bureau, time-sharing" or similar. Serving other parties' jobs with it is outside this feature. This is the owner's reading and is not interpreted further; the documentation MUST state it where the offering is enabled.

### Proof

- **FR-024**: The project includes a macOS proof workflow (manually dispatched, no permissions, five-minute timeout, printing what it runs on) and an isolation workflow with a "write" and a "check" mode.
- **FR-025**: The automated tests exercise every refusal of FR-016, the ordering of FR-017, the delivery rule of FR-018, the ownership rule of FR-020 and the memory rule of FR-009 against stand-ins: an injected command runner that records every call, and the stand-in launch method of issue #59. No test needs a Mac.
- **FR-026**: The written acceptance procedure ([quickstart.md](./quickstart.md) section C) is carried out on the Mac and its redacted evidence saved, or each row reads LIVE VALIDATION PENDING.

### Key Entities

- **Offering `macos/arm64/tart-vm`**: one row of the known offerings; nothing new in the database's shape is expected (see [data-model.md](./data-model.md)).
- **Image**: a local virtual machine on the Mac, named by the owner, that guests are cloned from and that is never run.
- **Guest**: a clone made for one runner, named `running-man-<runner id>`.
- **Guest facts**: what was measured inside one guest, kept with the runner's record like a container's facts.

## Success Criteria

- **SC-001**: A dispatched macOS proof workflow completes on a runner of this offering; its output shows `macOS`, `ARM64`, `Darwin arm64` and a version; within one minute of its end no guest and no registration of that runner exists.
- **SC-002**: The Linux proof workflow, unchanged, completes on the same Mac while the macOS offering is started.
- **SC-003**: With the image present, a macOS runner is idle at GitHub within two minutes of the start being issued (reported: a guest's agent answers after 27 to 33 seconds).
- **SC-004**: Draining macOS leaves the Linux capacity and its runners untouched, and the reverse.
- **SC-005**: Across the whole procedure the runners of both kinds never exceed the Mac's maximum and the macOS guests never exceed the ceiling.
- **SC-006**: Every refusal case of FR-016 produces a distinct sentence from which the operator can tell what to fix.
- **SC-007**: The second isolation job finds none of the first job's files; the inspection finds nothing of the Mac's.
- **SC-008**: A search of the worker's and server's logs, the Mac's process list sampled during a start, the guest's process list and every evidence file finds no one-job configuration.
- **SC-009**: With the image removed: no macOS registration appears, the job is still queued ten minutes later, and no Linux runner was started for it.
- **SC-010**: After every cleanup, drain and recovery, a look-alike guest and the image, both the owner's, are untouched.

## Assumptions

- The Mac's owner installs Tart and prepares the image; the documentation says how and what is accepted by doing so.
- The repository whose jobs run is trusted (as for every offering today): a guest is isolation against accident and leftover state, not a boundary against a hostile job.
- Somebody is logged in on the Mac while it lends macOS runners (the worker already runs in the owner's login session).
- The Mac is kept awake by its owner while it lends macOS runners: what sleep does to a guest was not measured (A-11).

## Out of Scope

- **Xcode**, by the owner's decision of 2026-12-29: the image is the base image. An operator who needs Xcode puts it into their own local image and accepts its licence themselves.
- **Serving other parties' jobs** (FR-027).
- **Code signing identities, provisioning profiles and any secret placed in a guest.** A job that signs must bring its identity as a workflow secret and import it into the guest's own keychain itself. How Running Man could ever supply secrets to a runner is issue #94's subject and is not answered here.
- **Intel and universal guests**, and Rosetta as a way to serve an `X64` request: never substituted.
- **GPU work beyond what a guest has by default.**
- **Caching between jobs** (derived data, package caches). Every guest starts from the image. [research R12](./research.md) says what a cache would need before it could be allowed.
- **Linux guests by this method**, nested virtualisation, and a container engine inside a macOS guest.
- **Building or publishing images.**
