# Feature Specification: Engine Runners — a Runner Whose Job Has a Container Engine of Its Own

**Feature Branch**: `claude/engine-runners` (feature directory `013-engine-runners`)

**Created**: 2026-12-29

**Status**: Draft — research and design only. No product code. Increment A: the Mac proof was run on 2026-12-29 and is recorded **as reported by the operator, not verified by us** ([evidence/proof-sbx-mac.md](./evidence/proof-sbx-mac.md)); the lab proof has not been run.

**Input**: The spec prompt "Pool 03" (status Draft), and the owner's words of 2026-12-29, relayed by the coordinating session:

- "Let's move '[a job, named]' from blacksmith to our runners as well" — the job's name is withheld here because it belongs to a private repository. It builds container images and starts containers, which an ordinary Running Man runner cannot run.
- "yes, but let's start with sbx sandboxes"
- "Should we also create another type of worker that can spin up throwaway proxmox vms? (Or are those too heavyweight for this?)"
- "yes, update the Pool 03 draft that way" — both methods, on equal footing.
- They asked for "the sbx/proxmox capabilities" to be worked on in parallel with the macOS work.
- On record from 2026-12-25: two ordinary runner containers on separate networks of one engine were found able to reach each other; the owner ruled that capacity is not to be limited for it — a warning is enough.

## Standing constraint: Docker's terms are accepted for now, not for good

**The `sbx-sandbox` method stands on a conditional reading of Docker's terms.** As reported on 2026-12-29: the owner read the Docker Subscription Service Agreement and the Platform Services terms, both dated 2026-12-09, and accepts all three uses the proof asked about **"for now", until there are paying customers**.

What follows, and none of it is to be softened:

- The method is cleared for the owner's own use on the owner's own machines, as things stand today. It is **not** cleared for commercial use, and **not** for use on behalf of anyone else.
- **Before any commercial use or any multi-tenant use — a paying customer, a second organisation's jobs, a hosted offering, a public repository's jobs — the terms MUST be read again**, as they then stand, by the owner, and the answer recorded in this feature's evidence. Until it is, the method MUST NOT be used that way. This is requirement FR-046.
- The terms can change without Running Man changing. The guide's chapter on this method opens with this constraint and the date of the reading.
- This design quotes no clause: the terms could not be read where it was written. What is recorded is the owner's answer, as reported.
- If the answer ever becomes "no", the method is withdrawn for that use and the alternatives of D13 apply; the Proxmox method has no such condition.

## Overview

An ordinary Running Man runner is one container on a host's container engine. Its job gets no engine: no socket is mounted and no privilege is given, on purpose. A job that runs `docker build` or `docker run` therefore cannot run on the owner's hosts, and two jobs on one host are only as far apart as two containers on one engine are.

This feature adds a **second kind of runner**: an **engine runner**. Its job runs inside a small machine of its own — its own kernel, its own container engine, its own network — that the host makes for that one job and removes afterwards. The job can build and start containers there. It cannot reach the host's engine, files or credentials, the hypervisor, another job, or the owner's network.

**Two methods make that machine, on equal footing.**

- **A Docker Sandboxes sandbox** (the `sbx` tool): a small virtual machine with a private engine and an outgoing allow list. For an Apple Silicon Mac and for a Linux machine that is not itself a virtual machine.
- **A throwaway virtual machine cloned from a prepared template** by the host's hypervisor — on the owner's lab, Proxmox. For a host that is a guest of that hypervisor, or sits beside it.

**Only a job that asks gets one.** An engine runner carries a label of its own and none of the labels an ordinary job names. A job that does not ask for the kind never lands on one, and a job that asks is never given an ordinary container: if the host cannot make the machine, the job waits and the dashboard says what to fix.

**What the operator sees.** On a host's row: that it offers engine runners, by which method, how many at once (the owner's number, set on the machine), and **what separation was measured** — the host, the hypervisor, the local network, another job, each "not reached", "reached" or "not measured" — and whether outgoing connections are limited.

**The first job to serve**: two processors, about three minutes, builds small images `FROM scratch` with no network and runs container isolation tests that **require** an engine. Today it runs on a hosted ARM64 runner.

## Clarifications

### Session 2026-12-29

Entries marked **Owner** are the owner's, in their words. Every other entry is **decided by the design, for the owner to confirm**; each is also in "Decisions" with its alternative.

- Q: Which job comes first, and from where? → A (**Owner**): "Let's move '[a job, named]' from blacksmith to our runners as well" (the name withheld: a private repository's).
- Q: Which method first? → A (**Owner**): "yes, but let's start with sbx sandboxes".
- Q: A Proxmox method too, or too heavyweight? → A (**Owner**): asked "Should we also create another type of worker that can spin up throwaway proxmox vms? (Or are those too heavyweight for this?)", then "yes, update the Pool 03 draft that way". Both methods are in scope, on equal footing.
- Q: Is a throwaway virtual machine too heavyweight for a three-minute job? → A (design): not by what was read — a linked clone is described as nearly instantaneous and the rest is a boot — but no figure is promised. The lab proof measures clone, boot and destroy three times, and the answer is recorded before anything is built ([research.md](./research.md) R2.6).
- Q: Does a known weakness in separation limit capacity? → A (**Owner**, 2026-12-25, for containers): no; a warning is enough. Applied here unchanged: a measured "reached" is shown and warned about, and limits nothing.
- Q: What is the kind called, and how does a workflow ask? → A (design): an **engine runner**; `runs-on: [self-hosted, linux-engine, ARM64]` (or `X64`). See FR-004 to FR-008. *The label was changed by the owner on 2027-01-01 to `linux-sandbox`: see that session.*
- Q: Does an engine runner also carry `linux`, the host's label and its extra labels? → A (design): **no**. GitHub gives a job to any runner that carries every label the job names, so a runner carrying `linux` and `ARM64` would be handed ordinary jobs. "Only jobs that ask get it" holds only if an engine runner lacks a label that every ordinary request names.
- Q: Does "start with sbx" hold whatever the proofs show? → A (design): sbx is built first **if** its proof passes its gate rows, the owner's reading of Docker's terms among them. The terms could not be read where this was written. If a gate row fails, the Proxmox method is built first and the Mac waits for an alternative.
- Q: What must be true for the first job to run on x64? → A (design): listed in "Running the first job on x64" below. Until the owner says those hold, the job is served on ARM64 only.
- Q: Who installs `sbx`, signs in to Docker, and prepares the Proxmox template, pool, role, network and token? → A (from the brief): the operator. The setup command creates no hypervisor credential and installs no third-party tool.
- Q: Where does a Proxmox token live? → A (from the brief): on that host only, in a file only the service account can read. It is never sent to the server, shown or logged.
- Q: Does the worker measure the hypervisor's free memory? → A (design): no. That would need a privilege on the node itself. On a Proxmox host the engine maximum is the owner's number alone.
- Q: Does a worker restart end a running engine job? → A (design): with Proxmox, no — the machine and the runner in it do not depend on the worker. With sbx: **reported likely not, when the sandbox was made with `run -d`** (a process outlived its client, even killed); not tried with a real worker and a real job, so it is treated as unmeasured. The worker does not update or restart itself while any runner is up; after an unplanned stop it looks for the sandbox and its runner, and records the job as interrupted only if they are gone.
- Q: Did the Mac proof clear the sbx method? → A (**reported by the operator; not verified by us**): every gate row reported passed; verdict "build the method: yes, on this evidence, subject to row 14 and the untested sleep case". The owner's answer on the terms is conditional — "for now", until there are paying customers: see "Standing constraint" above.
- Q: What did the proof change in the design? → A (design, from the report): the sandbox is made with `sbx run -d` in an empty folder the worker makes (a `create`d one stops about 32 s after its last session and kills the job); a fresh sandbox per job; no outcome is read from an exit code; separation is measured by data, never by connecting; the path to `sbx` is recorded, not searched for; the allow list is longer; the runner is in a prepared template. Decisions D16 to D21.
- Q: The report shows SSH agent forwarding on. Can a job reach the owner's SSH agent? → A (design, from Docker's documentation source; **not tried**): forwarding is on by default; there is no switch for one sandbox, only one for the whole installation; the documentation does not say whether the built-in `shell` sandbox is given the socket. So the offering is **held** until the operator has turned forwarding off, the worker also starts the tool without the agent's variable, a probe looks for a socket inside at every check, and proof row P-SBX-18 must pass before any job is served. FR-047.
- Q: The report shows a token-shaped `GH_TOKEN` inside sandboxes. Is it the owner's? → A (reported): no, a placeholder. (design): the tool's proxy puts a stored credential in a placeholder's place on the way out, so the real question is whether a credential is stored for all sandboxes. The offering is held while one is; the launcher unsets the placeholder; P-SBX-19. FR-048.
- Q: Is `ready()` still worth having at two seconds? → A (design): yes. It costs nothing at that speed, and it keeps the rule that a sandbox which cannot be made causes no registration at GitHub.
- Q: Are extra labels, image caching, GPU, macOS jobs and public repositories part of this? → A (from the brief, and design for extra labels): no. See "Out of Scope".

### Session 2027-01-01

The owner reviewed decisions D1 to D21 one at a time. Entries marked **Owner** are the owner's; where words are quoted they are the owner's words, and a bare "yes" is the answer that was given to the decision as the table states it. Two decisions were **changed** (D4, D11). Three were not asked (D5 to D7).

- Q: D1 — which method is built first; D2 — both proofs before either is built? → A (**Owner**, by earlier instructions; not asked again): settled. The sandbox kind on the Mac was built first, before the hypervisor's proof was run.
- Q: D3 — an engine runner carries only its own labels, not `linux`, the host's label or its extra labels? → A (**Owner**): yes.
- Q: D4 — what is the kind's label, and the label for one host? → A (**Owner**, **changed**): "linux-sandbox"; and "yes, the per-host label is <host label>-sandbox". Not `linux-engine` and `<label>-engine`. No runner was ever registered with the earlier label on a real host, so it is kept for nothing: not accepted, not reserved.
- Q: Is `linux-sandbox` the label of the kind, whatever method makes the machine, or of the sandbox method only? → A (the owner, 2027-01-01, asked this question): of the kind — "let's use \"sandbox\" in the generic sense to apply to all of that class." Before that answer the design had read it so: The owner renamed the label while looking at the sandbox method. Read here as one name for "a throwaway machine with a container engine of its own": a hypervisor method's runners would carry `linux-sandbox` too, with their own method label (`proxmox-vm`) beside it, so that a workflow does not change when a host uses another method. The alternative is a label per method (`linux-sandbox` for sandboxes only, another for a hypervisor's machines): a workflow then names the method, and moving a job between hosts means editing it.
- Q: D5, D6, D7 — the hypervisor method's configuration channel, its two roles, and no `VM.Config.*`? → A: **not asked**. Held until the hypervisor kind is built.
- Q: D8 — the engine maximum defaults to 0 and counts against the host's maximum? → A (**Owner**): yes.
- Q: D9 — a measured "reached" warns and limits nothing? → A (**Owner**): yes.
- Q: D10 — default sizes? → A (**Owner**): yes — 2 processors, 4 GiB.
- Q: D11 — what is on the default allow list? → A (**Owner**, **changed**): "Also Docker Hub and package registries", chosen over "GitHub essentials only". Built as nineteen whole host names in eight groups (twenty as first built; see the next entry) — Docker Hub, GitHub's container registry, npm, PyPI, the Debian and Ubuntu archives, Alpine, Go, Rust — with no pattern: FR-021, FR-022, [contracts/sbx-method.md](./contracts/sbx-method.md) §9. Which names those are was chosen by the design from the owner's answer, for the owner to read; what was observed of each is in [evidence/allow-list-hosts.md](./evidence/allow-list-hosts.md).
- Q: The list as built has `production.cloudflare.docker.com`, the layer host Docker published before, to which no pull that was tried was sent (every layer went to `production.cloudfront.docker.com`). Remove it from the default list? → A (**Owner**, after reading the list): "Sure, remove that". Removed; `production.cloudfront.docker.com` stays. Nineteen names.
- Q (after the first real jobs, reported in [evidence/live-run-2027-01-01-fourth.md](./evidence/live-run-2027-01-01-fourth.md); relayed to the session that built it): "Do you approve the three allow-list additions" — `cdn.alpinelinux.org`; GitHub's results storage as the twenty exact names `productionresultssa0` … `productionresultssa19.blob.core.windows.net`, no wildcard; `dhi.io`? → A (**Owner**, 2027-01-01, **DECIDED**): "Yes". Built so: the default list is GitHub's 25 entries (four names, one pattern, twenty storage names) and 21 whole names of what a build fetches in nine groups — 46 in all, 51 with `--wildcards none`. Exact names only, as D16 has it; no `*.blob.core.windows.net`. Not verified by anybody: that either new name answers from inside a sandbox, and — this session could not reach GitHub's page — that GitHub's published list names exactly those twenty accounts.
- Q: D11/D16, after the fifth run ([evidence/live-run-2027-01-02-fifth.md](./evidence/live-run-2027-01-02-fifth.md)) — a job of 200 seconds passed and lost its log at GitHub, which had sent it to `productionresultssa30`, beyond the twenty exact names listed; the operator read GitHub's meta endpoint and reported that it names 140 such accounts (0 to 19, 30 to 49, 100 to 199). The owner was asked: "Do you want the wildcard?" — `*.blob.core.windows.net` as one default entry covering GitHub's results storage, since a list of exact names keeps going stale (two jobs lost logs, to numbers 9 and 30) and `github.com`, the registries and npm on the same list are already as open a way out; for hosts that want it strict, `--wildcards none` keeps the 140 exact names and accepts that it can go stale. → A (**Owner**, 2027-01-02, **DECIDED**): "Yes, use the wildcard and release 0.15.2". And of exact names: "It seems like we're playing whack-a-mole". Built so: on the default list GitHub's results storage is the ONE pattern `*.blob.core.windows.net`, the second pattern beside `*.actions.githubusercontent.com`; no storage account is on it by name. The default list is GitHub's 6 entries (four names, two patterns) and the 21 whole names of what a build fetches: **27 in all**. With `--wildcards none` there is no pattern: four names, the six of the Actions service and the 140 storage names made from three ranges (`RESULTS_STORAGE_RANGES`, `worker/engine-config.ts`; gaps kept), then the 21: **171 in all** — a list that can go stale, and says so. **D16's "exact names only" for log storage now has this one exception, by the owner's choice.** What it opens: every storage account of that cloud, anybody's; a job can send data to any of them (SECURITY.md says so). Not verified by anybody: that the tool takes this pattern (only `*.actions.githubusercontent.com` was reported accepted) — it is given in a command of its own, and a refusal fails the launch with the tool's words; the meta endpoint's answer, which was not received; and GitHub's own published guidance, which no session of this project could read to compare ([tasks.md](./tasks.md) deferred item 33 stays open).
- Q: D12 — the worker changes no setting of the tool, and does set rules scoped to its own sandboxes? → A (**Owner**): yes.
- Q: D13 — what if the sandbox tool is ruled out? → A (**Owner**, by the decisions of 2026-12-31; not asked again): settled. An Incus kind and a hypervisor (Proxmox) kind are both wanted ([tasks.md](./tasks.md) deferred item 40).
- Q: D14 — no restart of the worker for an update while a job runs? → A (**Owner**): yes.
- Q: D15 — separation measured by data, with two listeners for a moment of a check? → A (**Owner**): yes.
- Q: D16 — log storage on the allow list? → A (**Owner**): yes — exact names only for log storage. Unchanged by D11.
- Q: D17 — the runner in a template the worker builds? → A (**Owner**): yes.
- Q: D18 — the sandbox's folder? → A (**Owner**): yes.
- Q: D19 — the offering held while agent forwarding is on; and C10, is forwarding off on the Mac? → A (**Owner**): yes to both. The owner turned agent forwarding off for the installation on the Mac and restarted the tool (said earlier, and confirmed here). As with everything of that Mac: reported, not observed by this project; the worker measures it at every check.
- Q: D20 — the offering held while a credential is stored in the tool for all sandboxes? → A (**Owner**): yes.
- Q: D21 — the boundaries nothing of ours can listen at are shown "not measured"? → A (**Owner**): yes.

### Session 2027-01-01, after 0.14.1: every sandbox is validated before it is given a runner

The first live run on the Mac ([evidence/live-run-2027-01-01.md](./evidence/live-run-2027-01-01.md)) reported what the rule of 0.14.0 cost: a check of 54 seconds, and two test sandboxes for about half a minute about every five minutes, also at a maximum of 0 — while the sandbox a job actually ran in was never the one that was tested, only one like it, up to fifteen minutes earlier. That was put to the owner as the open question of issue #189 (SC-007, and acceptance rows B-05, B-18, B-38 and B-47).

- Q: Keep testing stand-in sandboxes on a timer, and start jobs on a test up to fifteen minutes old? → A (**Owner**): "Can we not build those checks into sandbox creation and validate before we hand it over as a runner?" — and, asked whether to build exactly that: "yes, build it that way after 0.14.1".
- What that decided, as built: **every sandbox is validated before it is given a runner.** The worker makes the job's sandbox and measures *that* sandbox — architecture and page size, its own container engine and not the host's, nothing of the host's mounted, no SSH agent, standard input whole, by data that nothing sent from inside reaches the host, the runner program present and of the right architecture, and outgoing connections limited to the allow list — and only then claims the one-job configuration and passes it in. Replaces "a job is started only on a test no older than fifteen minutes", which is withdrawn: FR-017a, SC-007, [contracts/launch-method.md](./contracts/launch-method.md) §5.3 and §6, [contracts/sbx-method.md](./contracts/sbx-method.md) §5 and §8.
- Decided by the design inside the owner's answer, and reported to the owner:
  - **Validation comes before the claim**, so a sandbox that fails costs no registration at GitHub and the job stays queued there. (The other order — claim, then validate — would leave a registered runner to take back at every failure.)
  - **A sandbox that fails** is removed by the existing rule (seen gone, retried), is handed nothing, and holds the kind on the host with the finding's own code, said once. The hold is lifted by the next full check that passes — never by a timer, because no timer makes sandboxes. (One full check is made by the worker itself for each such hold, by the owner's later answer below.)
  - **The neighbour** (one sandbox sending data to another) is not measured inside a job's sandbox: it needs a listener started inside the other sandbox, and nothing of the worker's is started inside a sandbox a job runs in. It is measured between two stand-ins at the full check, and only where the host's maximum for the kind is above 1; at a maximum of 1 or 0 the finding reads "not applicable: one sandbox at a time" and holds nothing.
  - **The full check** — the one with stand-ins — is made when the worker starts, when the kind is turned on, when `check` is run on the host, when the tool's version or the recorded settings change, and when anything read of the tool changes. Not by the clock, and never on a timer at a maximum of 0.
  - **What is read without making anything** (the tool's presence and version, the daemon, settings, stored credentials, rules, the template's id and digest) stays on its timers and holds as before.
  - **A worker of 0.14.1 or before** is still served: it does not say that it validates each sandbox, so the server asks it for a check every five minutes as it always did, and that worker holds itself on a test older than fifteen.
  - **Not measured on a real machine**: what the validation adds to a job's start (acceptance row B-58).
- Q (put to the owner with the build, because a hold that only a person can lift leaves queued jobs waiting after a fault that has passed): "Do you want that retry?" — of "one automatic full check per hold, no sooner than five minutes after it, and only while the kind's maximum is above 0". → A (**Owner**): "Yes to all".
- What that decided, as built: a hold that began with a sandbox that failed its validation, with launches that failed in a row (`launches_failing`), or with a test sandbox that was left, is looked at again by the worker **once**: one full check, five minutes or more after the hold began (by the machine's running time), and only while the kind is turned on, nothing read of the tool already holds it, and its maximum is above 0. It is not a timer: one check for one hold. If it passes the hold is lifted and the queued job is served. If it does not, the hold stays until `check` is run on the host, the kind is turned on again, the worker starts again, or something read of the tool changes. It is said once in the host's log, and the dashboard's line says that one automatic re-check was made and when. A hold that comes after one was lifted is a new hold, with its own one. FR-017a, SC-007, [contracts/launch-method.md](./contracts/launch-method.md) §5.3 and §6.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Prove both methods on the owner's machines before anything is built (Priority: P1, increment A)

Before any product code, the owner (or a session acting with their consent) runs two written checklists — one on the Mac for sbx, one on the lab for Proxmox — and records what each step showed.

**Why this priority**: every fact the design rests on was read, not observed, and the terms of one tool were not read at all.

**Independent Test**: Each checklist is run from top to bottom on its machine; every row has a recorded result and a pass or fail by its own rule; the list of installs and changes made matches the list stated up front; everything made is removed.

**Acceptance Scenarios**:

1. **Given** the Mac checklist, **When** it is run, **Then** it records: the owner's reading of the terms; the version; native ARM64 inside; a one-job configuration delivered with no trace in any log; a real job with `docker build` and `docker run` finishing; what was and was not reached from inside; start time and memory; what sleep does.
2. **Given** the lab checklist, **When** it is run, **Then** it records: the token's effective privileges; each API call's result and time; a configuration delivered through the guest agent with no trace at the node; a real job finishing; what was and was not reached from inside; that nothing but its own machines was changed.
3. **Given** a gate row fails, **When** the result is written, **Then** that method is not built, and the report names what takes its place.
4. **Given** either checklist, **When** it ends or is abandoned at any step, **Then** its cleanup section removes everything it made, and other guests, containers and sandboxes are as they were.

---

### User Story 2 - A job that asks for an engine gets a machine of its own, once, and it is removed (Priority: P1, increments B and C)

A workflow names the engine kind. A host that offers it makes one machine for that job, runs one disposable runner in it, and removes the machine when the runner ends.

**Independent Test**: Queue the first job with `runs-on: [self-hosted, linux-sandbox, ARM64]`. It runs on an engine runner, its `docker build` and `docker run` steps pass, and within a minute of its end no sandbox or machine of it remains.

**Acceptance Scenarios**:

1. **Given** a host that offers engine runners with capacity 1, **When** it is serving, **Then** one idle engine runner is registered with exactly the labels of FR-005, inside a machine made for it.
2. **Given** that runner takes a job, **When** the job builds an image and starts a container from it, **Then** both succeed, on the engine inside the machine.
3. **Given** the job ends — passed, failed or cancelled — **When** the runner exits, **Then** the machine is removed with everything in it, and a new one is made for the next runner.
4. **Given** a job that names only `[self-hosted, linux, ARM64]`, **When** the only idle runner is an engine runner, **Then** the job is **not** given to it.
5. **Given** a job that names the engine kind, **When** no host can make a machine, **Then** the job waits; no ordinary container is ever started for it.

---

### User Story 3 - The job cannot reach what is not its own, and the dashboard shows what was measured (Priority: P1, increments B and C)

**Independent Test**: Run `check` on the host. It makes a probe machine, tries each boundary from inside, and removes it. The dashboard's host row shows each finding. A job that tries the same connections gets the same results.

**Acceptance Scenarios**:

1. **Given** an engine runner's machine, **When** it is made, **Then** no file, directory, socket, credential or address of the host is given to it, and the worker's own credential and the server's address are not in it.
2. **Given** a probe machine, **When** it tries to connect to the host's addresses, the hypervisor's management address, the local network's gateway and a second probe machine, **Then** each attempt is recorded as "reached" (a refusal included), "not reached" (silence, or no route) or "not measured", with a control connection to the internet that must succeed for silence to count.
3. **Given** the findings, **When** the operator opens the dashboard, **Then** the host row shows the kind, the method, and each finding with when it was measured; a "reached" carries a warning and limits nothing.
4. **Given** the method has an outgoing allow list, **When** a job connects to a name not on it, **Then** the connection fails, and the row says "Outgoing: limited to N names"; where the method has none, the row says "Outgoing: not limited by this method".
5. **Given** the engine inside the machine, **When** it is compared with the host's, **Then** they are measured to be different engines; a machine in which the job would reach the host's engine is never used.

---

### User Story 4 - Nothing is left behind, whatever happened (Priority: P1, increments B and C)

**Independent Test**: Start a job; kill the worker; restart it. Start another; restart the host. In both cases, within two minutes of the worker running again, every machine it made is either still serving its job or removed, and nothing it did not make was touched.

**Acceptance Scenarios**:

1. **Given** a worker killed while a machine exists, **When** it starts again, **Then** it finds the machine by its own record, reports it, and keeps or removes it as the server's record says.
2. **Given** the host restarted, **When** the worker starts, **Then** machines it made that no longer run a job are removed before any new one is made.
3. **Given** a machine or sandbox the worker did not make — a person's own sandbox, another guest in the same pool — **When** any cleanup runs, **Then** it is not stopped, changed or removed.
4. **Given** a job stopped because the machine slept, **When** it wakes and reconciles, **Then** the job is recorded as **interrupted**, not failed, with the link to the run.
5. **Given** removal is refused (the hypervisor unreachable, the tool failing), **When** the worker retries, **Then** the slot stays held, the dashboard names the leftover and what refused, and nothing new is made in its place beyond the host's maximum.

---

### User Story 5 - When the host cannot make a machine, it holds and says what to fix (Priority: P1, increments B and C)

**Independent Test**: Sign out of Docker on the Mac (or rename the template on the lab). The offering turns to "held" with the reason and the command that fixes it; queued engine jobs wait; ordinary runners of the same host keep serving. Fix it; the offering serves again without anything else being done.

**Acceptance Scenarios**:

1. **Given** each condition of FR-031, **When** it occurs, **Then** the offering is held with that reason and its fix, no launch is issued for it, and no registration is made at GitHub.
2. **Given** a held engine offering, **When** an ordinary job arrives, **Then** the host's ordinary runners serve it as before.
3. **Given** the condition is fixed on the machine, **When** the next full check passes — at once with `check` on the host; by itself where the condition is one the worker reads without making anything (within five minutes); or at the one automatic full check of a hold that began with a sandbox that failed, launches that failed in a row, or a test sandbox that was left (five minutes or more after the hold began, while the maximum is above 0) — **Then** the hold is lifted. No sandbox is made on a timer to find out: that one check is made once for a hold, and never again for it.
4. **Given** a sandbox made for a job that fails any finding of its validation, **When** that is found, **Then** it is removed and handed nothing, nothing is asked of GitHub for it, the job stays queued, and the offering is held with that finding's reason until a full check passes.

---

### User Story 6 - Capacity is the owner's number, with what it costs shown (Priority: P2, increments B and C)

**Independent Test**: On the Mac, set the engine maximum to 1 with the host's maximum at 2. One engine runner and one ordinary runner serve at once; a third is never started. `check` prints the memory the setting reserves and warns if it passes three quarters of the machine's.

**Acceptance Scenarios**:

1. **Given** a new host, **When** it first reports an engine offering, **Then** that offering's maximum is 0: nothing is made until the owner sets it on the machine.
2. **Given** an engine maximum and a host maximum, **When** runners are started, **Then** engine runners never exceed the first and all runners together never exceed the second.
3. **Given** a setting that reserves more than three quarters of the machine's memory, **When** `check` runs, **Then** it warns with the figures, and refuses nothing.
4. **Given** a Proxmox host, **When** `check` runs, **Then** it says that the memory is the hypervisor's and is not measured.

---

### User Story 7 - Set a host up for the kind in a few commands (Priority: P2, increments B and C)

**Independent Test**: On a set-up host, follow the guide: install `sbx` and sign in (or prepare the Proxmox pool, role, network, template and token), then one worker command. `check` shows the offering as ready, with its measurements, or names the one thing missing.

**Acceptance Scenarios**:

1. **Given** a host where `sbx` is installed and signed in under the worker's account, **When** the operator runs the engine setup command, **Then** the worker records the method and prints what it measured; it installs nothing and signs in to nothing.
2. **Given** a Proxmox node prepared by the operator, **When** the operator runs the engine setup command and types the token at the prompt, **Then** the token is stored in a file only the service account can read, is never echoed, and the worker prints the token's effective privileges and refuses a token that can act outside its pool.
3. **Given** the one-command setup of a new host, **When** it runs, **Then** it does nothing about engines beyond saying, if a method's tool is found, which command enables it.

---

### User Story 8 - Accept each method on the real machines, with redacted evidence (Priority: P1, last in increments B and C)

**Acceptance Scenarios**:

1. **Given** the acceptance report of a method, **When** every required row is PASSED from a live run, **Then** and only then its summary may say accepted.
2. **Given** any evidence file, **When** the credential scan runs, **Then** it finds nothing; no host, account, repository, organisation or person is named.

### Edge Cases

- The same machine has both `sbx` and a Proxmox configuration: both offerings are reported; each has its own maximum; a job that names only `linux-sandbox` goes to whichever runner GitHub picks.
- An engine runner's machine is up, but the runner in it never registers (no network to GitHub): after the launch's deadline the machine is removed and the launch recorded as failed with what was seen; the offering is held after three in a row.
- The template is replaced while a clone of the old one runs: the running job finishes; new clones come from the new template; the operator deletes the old one.
- The Proxmox node restarts: machines in the pool are gone or stopped; the worker's next listing removes what is stopped and its own; jobs that were running are interrupted.
- The token expires or is revoked: held with `hypervisor_refused`; nothing else on the host is affected.
- The node's certificate changes: held with `hypervisor_certificate_changed`; the token is not sent.
- Two hosts are given the same pool: each acts only on machines whose name carries its own mark and whose record it holds; each lists the other's as "not mine".
- The id range is exhausted: held with `no_free_id`.
- The disk of the storage or of the Mac is full: creation fails; held with what the tool or node said; existing jobs are not touched.
- The owner's `sbx` is also used by a person on the same Mac account: their sandboxes are never listed as ours, never removed, and count against memory only in `check`'s warning.
- A host's deployment label is 58 characters or longer: the derived host label would pass 64 characters; the engine runner is registered without it and the row says so.
- A label ending in `-sandbox` already exists as some host's label: that collision holds the colliding engine offering with `label_collision`.
- A server older than this release: it does not know the offerings; it shows them and never launches them (008).
- A worker older than this release: it reports no engine offering; nothing changes for it.

## Requirements *(mandatory)*

### Functional Requirements

**The kind and its labels**

- **FR-001**: A host MAY offer, beside ordinary container runners, **engine runners**: runners whose job has a container engine of its own inside a machine made for that one job.
- **FR-002**: An engine offering is `<os>/<arch>/<method>` as every offering is, with the methods `sbx-sandbox` and `proxmox-vm`. Operating system and architecture MUST be measured inside a machine of that method on that host, never taken from a name, a label or the method.
- **FR-003**: This release knows `linux/arm64/sbx-sandbox`, `linux/x64/sbx-sandbox` and `linux/x64/proxmox-vm`. Any other is shown and never launched.
- **FR-004**: The kind's label is `linux-sandbox`.
- **FR-005**: An engine runner is registered with exactly: `self-hosted`, `linux-sandbox`, the measured architecture (`ARM64` or `X64`), the method (`sbx-sandbox` or `proxmox-vm`), and `<the host's deployment label>-sandbox` where that is at most 64 characters.
- **FR-006**: An engine runner MUST NOT carry `linux`, the host's deployment label, or any of the host's extra labels.
- **FR-007**: `linux-sandbox`, `sbx-sandbox` and `proxmox-vm` are reserved labels. From this release a deployment label or extra label ending in `-sandbox` is refused; one that exists already and equals another host's derived label holds that host's engine offering (`label_collision`).
- **FR-008**: The guides MUST give the `runs-on` line for: the kind on any host; of one architecture; by one method; on one named host. They MUST say that `[self-hosted]` alone still matches every runner, and that labels route and do not secure.

**One machine, one runner, one job**

- **FR-009**: For each engine runner the worker MUST make one machine, start one disposable runner in it, and remove the machine when that runner ends — whether the job passed, failed, was cancelled or never arrived.
- **FR-010**: The worker MUST give the machine nothing of the host: no directory, file, socket, device, agent forwarding, credential store or environment of its own. Where the method shares something by default, the worker MUST turn it off or refuse to use the method.
- **FR-011**: The host's container engine socket MUST never be mounted into, forwarded to or made reachable from a job, and no privileged container is used anywhere by this feature.
- **FR-012**: The one-job runner configuration MUST reach the runner by a channel that puts it on no command line, in no file on the host or the hypervisor, in no stored configuration of the machine, and in no log. The channel per method is fixed in its contract; a method with no such channel on a host is not offered there.
- **FR-013**: The machine's processor and memory MUST be set explicitly by the worker (sbx) or by the template (Proxmox); a method's own default MUST never be used.
- **FR-014**: The engine inside MUST be usable by the user the runner runs as, without that user being given anything on the host.

**Never silently something else**

- **FR-015**: A runner for an engine offering MUST never be started as an ordinary container, and an ordinary runner never as a machine. What a launch is for is the offering named in it; a worker that cannot launch that offering declines.
- **FR-016**: When a host cannot make machines, the offering is **held**: no launch is issued for it, no registration is made, queued jobs wait, and the dashboard and `check` show the reason and the fix. Ordinary offerings of the same host are not affected.

**Separation, measured**

- **FR-017**: With each full check the worker MUST measure, from inside a probe machine of the method: the operating system and architecture; the runner program's architecture; an engine inside that builds and runs an image; that this engine is not the host's; that nothing of the host is mounted; and whether the host, the hypervisor (where there is one), the local network and a second probe machine can be reached.
- **FR-017a**: A method that can measure the machine it made before handing it a runner (the sandbox method) MUST do so for **every** machine it makes for a job, before the one-job configuration is claimed: every finding of FR-017 that is about one machine, measured in that machine, plus its outgoing limit. A machine for which any of them is not as required MUST be removed and handed nothing, MUST cost no registration at GitHub, and MUST hold the offering with that finding's reason until a full check passes. Whether one machine reaches another is measured at the full check only, between two probe machines, and only where the host may run two at once; nothing of the worker's is started inside a machine a job runs in. Such a method makes its full check when it starts, when it is turned on, when `check` is run, and when what it reads of its tool changes — not on a timer. It MAY make ONE more for a hold that began with a machine that failed, with launches that failed in a row, or with a probe machine that was left: no sooner than five minutes after that hold began, only while the offering is turned on and its maximum is above 0, and never a second for the same hold; it MUST say so once in the host's log and report when it was made. (The owner's decisions of 2027-01-01; Clarifications.)
- **FR-018**: A connection that is refused counts as **reached**. Only silence, or the network reporting no route, counts as not reached, and only when a control connection to the internet succeeded. This rule applies only where a connection to an address on which nothing answers is itself silent; where the method answers such a connection (reported for sbx), FR-050 applies instead.
- **FR-019**: The findings limit nothing. A "reached" is shown with a warning; capacity stays what the owner set.
- **FR-020**: A machine in which the job could reach the **host's engine**, or in which a host path is mounted, is the one exception: the offering is held (`host_engine_reachable`, `host_path_mounted`), because the hard rule is broken rather than a boundary weakened.
- **FR-021**: Where the method has an outgoing allow list, the worker MUST apply a default-deny list scoped to each machine, and MUST measure that a name off the list is refused. The default list is a documented minimum for GitHub Actions and, by the owner's decision of 2027-01-01 (D11), what a typical image build fetches: Docker Hub, GitHub's container registry and the common package registries, each by whole host names kept in one place in the worker and shown to the operator by group. No pattern may be among those names, and log storage stays on the list by exact names only (D16). The owner may extend the list on the machine; a name of the release cannot be taken off on one host. Where the method has none, every surface MUST say so in those words.
- **FR-022**: The documents MUST state plainly what does not work under the default allow list, and that the list is matched by name and is not proof against a job that forges the name it connects to. They MUST also say plainly: that every job of the kind can reach every host of the default list; that a job can therefore send data to them; how a private registry is added; and, for each name, whether it was observed in use or is not verified.

**Cleanup and recovery**

- **FR-023**: The worker MUST touch only what it made: a sandbox or machine that matches its own record or the server's. A name, a pool or a prefix alone is never enough.
- **FR-024**: At start, after a wake, and when contact returns, the worker MUST list what exists, report it, and remove what the server's record says is over, before making anything new.
- **FR-025**: A machine MUST be removed after: the runner exiting; a launch that failed at any step; the launch deadline passing; the worker being killed and restarted; the host restarting; the offering being drained or the host removed.
- **FR-026**: A job stopped because its host slept or its machine vanished MUST be recorded as **interrupted**, never as failed, and never re-run by Running Man.
- **FR-027**: A removal that fails MUST be retried with a growing delay; its slot stays held; the leftover is named in the dashboard.
- **FR-028**: Removing a host (009) MUST remove its machines and its local method configuration and credential, and MUST NOT remove anything the operator made at the hypervisor or in the tool.

**Capacity**

- **FR-029**: The number of engine runners at once is set by the owner, on the machine, per offering; it defaults to 0. The host's maximum holds across all its offerings.
- **FR-030**: `check` MUST show what an engine maximum reserves in memory and processors and warn when the machine cannot hold it by its measurements; it MUST refuse nothing on that ground. On a hypervisor host it MUST say that the hypervisor's memory is not measured.

**Holds**

- **FR-031**: The offering is held, each with a reason and a fix, when: the method's tool is missing or older than the pinned version; the tool's daemon does not answer the worker's account; the Docker sign-in is missing or expired; no network policy preset is set; hardware virtualisation is not available to the account; the template image or template machine is missing; the hypervisor is unreachable, refuses the token, or presents a certificate that does not match; the token can act outside its pool; no id is free; the probe finds no usable engine inside, or finds the host's; the secret channel is not available; three launches in a row failed.

**The hypervisor credential**

- **FR-032**: A hypervisor token is the host's own credential. It MUST be stored only on that host, in a file readable by the worker's account alone; entered at a prompt or on standard input, never as an argument; never sent to the server; never printed, logged or put in evidence.
- **FR-033**: The worker MUST read the token's effective privileges and refuse to use one that has any privilege outside the configured pool, template, storage and network, or more than the documented set inside them.
- **FR-034**: The worker MUST verify the hypervisor's certificate against what the operator supplied. There is no setting that skips it.
- **FR-035**: Neither the setup command nor the worker creates, changes or deletes a token, role, pool, network, firewall rule or template at the hypervisor.

**What the server learns and shows**

- **FR-036**: The server learns of an engine offering: its key, its maximum, its measurements as short text, and a hold reason. It MUST NOT receive the hypervisor's address, the token or its id, the pool, the template, the id range, a Docker account, or the allow list's contents.
- **FR-037**: The dashboard MUST show, per host and engine offering: the kind in words, the method, idle and busy runners against the maximum, each separation finding with its age, whether outgoing is limited, and a hold with its fix.
- **FR-038**: The server MUST never contact a container engine or a hypervisor. Only a host's worker does.

**Setup and check**

- **FR-039**: The operator installs the method's tool and signs in to it, or prepares the hypervisor. A worker command records the method on the host and measures it. The one-command setup installs no third-party tool and creates no credential.
- **FR-040**: `check` MUST print, per engine offering: ready or held with the fix; the tool or hypervisor version; every measurement of FR-017 with what was seen; the reservation of FR-030; the count of names on the allow list. It prints no secret, address of the hypervisor, or account.

**Compatibility**

- **FR-041**: This feature MUST need no migration of stored data: new offering keys, new reserved labels, new measurement keys and new reason codes only.
- **FR-042**: A server or a worker older than this release MUST keep working unchanged beside a newer one; neither launches what it does not know.

**Validation**

- **FR-043**: Increment A MUST be carried out and its verdict recorded before any code of a method is written.
- **FR-044**: An acceptance report MUST NOT read accepted while a required live row is pending, and no simulated row stands in for a live one.
- **FR-045**: Deferred work is listed for GitHub issues and appears nowhere as an inline note.

**Added after the Mac proof's report**

- **FR-046**: The `sbx-sandbox` method MUST NOT be used commercially or for more than one tenant until Docker's terms have been read again for that use by the owner and the answer recorded in this feature's evidence. The guide's chapter on the method MUST open with this, and with the date of the last reading.
- **FR-047**: A job MUST NOT be able to reach an SSH agent of the host's account. The offering MUST be held while the tool would forward one; the worker MUST start the tool with the agent's variable removed; every check MUST look for an agent socket inside a probe and hold the offering if one is found.
- **FR-048**: A job MUST NOT be lent a credential of the host's account by the tool. The offering MUST be held while the tool stores a credential for all sandboxes. The worker MUST never store one in the tool.
- **FR-049**: Nothing in Running Man MUST read a runner's or a job's success from the exit code of a method's client program. The outcome comes from the server's record and GitHub, as for containers.
- **FR-050**: Where a method answers connections on behalf of destinations it blocks, separation MUST be measured by data — a value that must not arrive, with a control that must — and never by whether a connection opened. If the control does not arrive, every finding MUST read "not measured" and the offering MUST be held. A boundary where the worker has nothing listening MUST read "not measured", never "not reached".
- **FR-051**: Each engine runner MUST get a machine never used by another runner, and any folder of the host's that the method shares with it MUST have been made empty by the worker for that runner alone and MUST be deleted with it.
- **FR-052**: The worker MUST run a method's tool by an absolute path recorded at setup and checked at every check, never by searching the service's path.
- **FR-053**: When an outgoing connection of a job was blocked, the host's row MUST say so by kind and count, and MUST say that a job's log may be missing when the kind is GitHub's log storage. No name chosen by a job reaches the server.

### Key Entities

- **Engine runner**: a runner whose job has its own engine, in a machine made for it. One job; then gone.
- **Method**: how a host makes that machine — `sbx-sandbox` or `proxmox-vm`. Part of the offering.
- **Machine** (an *instance* in the contracts): one sandbox or one virtual machine, made by a worker for one runner, known by the worker's record of it.
- **Separation findings**: what a probe machine could reach — host, hypervisor, local network, another job — and whether outgoing is limited. Measured, with an age.
- **Hold**: why an offering cannot launch now, and what fixes it.
- **Method configuration** (local to a host): for sbx, sizes and the allow list; for Proxmox, the node's address and trust anchor, the pool, the template, the id range, and the token. Never leaves the host.

## Running the first job on x64

The job expects native ARM64 today. Its workflow's own comment says its images are built from the runner's own Node program, so they are native to whatever runs it. For it to run on an x64 engine runner, all of these must be true — the owner checks them against the workflow; nothing here was checked, because the workflow was not read:

1. Its `runs-on` does not name `ARM64` (it names `linux-sandbox`, or `linux-sandbox` and `X64`).
2. No step asserts the architecture (`uname -m`, `RUNNER_ARCH`, `process.arch`) or passes `--platform linux/arm64`.
3. No action or tool it downloads is fetched for ARM64 by a fixed name or digest.
4. The Node program it copies into `FROM scratch` images runs there on x64 as it does on ARM64 — the same question of static linking or copied libraries on both.
5. No isolation test depends on something that differs between the two: system call numbers in a seccomp profile written by number, the memory page size, or kernel features of one architecture.
6. The owner accepts what a pass then proves: that the tests hold **on x64**. If the point of the job is to show ARM64 behaviour, x64 does not replace it; run both as a matrix.

A related caution for ARM64 itself: a sandbox on an Apple Silicon Mac may have 16 KB memory pages where a hosted ARM runner has 4 KB. The design asks for 4 KB and reports what was measured.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: The first job passes on an engine runner of the owner's, three times in a row, with every `docker build` and `docker run` step executed on the engine inside its machine.
- **SC-002**: Across 20 consecutive engine jobs — passed, failed and cancelled — zero machines remain two minutes after each ends, and zero things the worker did not make are changed.
- **SC-003**: After a worker kill and after a host restart, every machine the worker made is accounted for (serving or removed) within two minutes of the worker running again.
- **SC-004**: Zero ordinary jobs are served by an engine runner, and zero engine jobs by an ordinary container, in the acceptance run.
- **SC-005**: A search of the host's logs, the tool's logs, the hypervisor's logs and task history, the machine's stored configuration and the server's data for the one-job configuration of an acceptance job finds nothing.
- **SC-006**: For each boundary of FR-017 the dashboard shows a finding no older than the last check, and a job attempting the same connection sees the same outcome.
- **SC-007**: **Every sandbox is validated before it is given a runner** (the owner's decision of 2027-01-01, Clarifications): in the acceptance run no engine runner is started in a sandbox that was not itself measured, and each hold condition that can be produced safely is produced once — in what the worker reads of the tool (the offering holds within five minutes with the documented reason and lifts by itself within five minutes of the fix), or in a sandbox made for a job (that sandbox is removed and handed nothing, nothing is registered at GitHub, the job stays queued, and the hold lifts when `check` passes on the host, or at the one automatic full check the worker makes for that hold five minutes or more after it began, while the maximum is above 0). Ordinary runners keep serving throughout. No stand-in sandbox is made on a timer. *(Through 0.14.1: "the offering holds within five minutes … and lifts within five minutes of the fix", with a stand-in test every five minutes and no job on a test older than fifteen.)*
- **SC-008**: A job stopped by sleep is recorded as interrupted in every trial.
- **SC-009**: From queue to the job's first step, the time an engine runner adds over an ordinary runner is measured and published in the acceptance report for each method. No target is set before the proofs.
- **SC-010**: The Proxmox token's effective privileges, read back by the worker, are exactly the documented set, and every forbidden call tried in the proof is refused.
- **SC-011**: Upgrading a 0.8.3 installation changes no stored row's meaning and starts nothing; a 0.8.3 worker beside the new server, and the new worker beside a 0.8.3 server, serve ordinary jobs as before.
- **SC-012**: Nothing of the hypervisor beyond the method's name and the measured findings is found in the server's data or in any evidence export.

## Decisions

Each was **decided by the design** and put to the owner. **The owner reviewed them one at a time on 2027-01-01** (Clarifications, that session): the last cell of the second column says what the owner answered. D4 and D11 were changed; D5 to D7 were not asked and wait for the hypervisor kind. Ranked by how much rests on it.

| # | Decision | Recommended | The alternative, and what it costs |
| --- | --- | --- | --- |
| D1 | Which method is built first | **sbx on the Mac — now cleared to build, as reported, and re-ranked below ("Which method first, after the Mac proof")**. It was conditional on its proof's gate rows (terms, secret channel, unattended daemon, a real job), all reported passed; the terms conditionally. It serves the first job as it is (native ARM64) and is also the method for bare-metal Linux hosts to come *Settled by the owner's earlier instructions: the sandbox kind on the Mac was built first, before the hypervisor's proof (recorded 2027-01-01).* | Proxmox first: no licence unknown, no nested virtualisation, every call confirmed from source — but x64 only (the first job must then meet "Running the first job on x64"), and it needs a network, firewall rules, a template and a token from the operator before anything runs |
| D2 | Run both proofs before building either | **Yes** *Settled by the owner's earlier instructions: the sandbox kind was built before the hypervisor's proof was run (recorded 2027-01-01).* | Build sbx on what was read: risks finding the terms or the secret channel wrong after the work |
| D3 | An engine runner does not carry `linux`, the host's label or extra labels | **Yes** — it is the only way "only jobs that ask get it" is true at GitHub *Confirmed by the owner, 2027-01-01.* | Carry them: simpler `runs-on`, but ordinary jobs consume engine machines and the requirement is not met |
| D4 | The kind's label is `linux-sandbox`; per host, `<host label>-sandbox`. **Changed by the owner, 2027-01-01** — the design had `linux-engine` and `<label>-engine` | **The owner's words: "linux-sandbox"; "yes, the per-host label is <host label>-sandbox".** The earlier label is not accepted and not reserved: the kind was on nowhere. *Read by the design, not the owner's words, and for the owner to confirm*: it is the label of the kind for every method, a hypervisor's machines included | `linux-engine` (the design's, replaced); `engine` alone (shorter, says nothing of the system); a label per method (a workflow then names the method); or no per-host label (one fewer rule, no way to name a host) |
| D5 | Proxmox: the configuration goes in through the guest agent's standard-input data | **Yes** — the only channel read that stores nothing and needs no network between worker and job *Not asked: held until the hypervisor (Proxmox) kind is built.* | Cloud-init (stored; rejected), SSH or a callback (a network path; rejected) |
| D6 | Proxmox: two roles — clone-only on the template outside the pool, the rest on the pool | **Yes** *Not asked: held until the hypervisor (Proxmox) kind is built.* | One role on a pool that holds the template: fewer steps, and the token can then destroy its own template |
| D7 | Proxmox: no `VM.Config.*`; sizes are the template's | **Yes** *Not asked: held until the hypervisor (Proxmox) kind is built.* | Grant CPU and memory configuration for per-job sizes: more privilege for a need nobody has yet |
| D8 | The engine maximum defaults to 0 and counts against the host's maximum | **Yes** *Confirmed by the owner, 2027-01-01.* | A separate budget for engine runners: on a Proxmox host the machines do not use the worker's own memory, so the owner may simply raise that host's maximum |
| D9 | A measured "reached" warns and limits nothing; only the host's engine or a host mount holds | **Yes**, by the owner's ruling of 2026-12-25 *Confirmed by the owner, 2027-01-01.* | Refuse to offer the kind unless every boundary is "not reached": safer, and the lab may then never offer it |
| D10 | Default sizes 2 processors, 4 GiB; 4 KB pages on ARM64 | **Yes** *Confirmed by the owner, 2027-01-01: 2 processors, 4 GiB.* | Larger defaults; or the method's own (all processors, half the memory — unusable) |
| D11 | The default allow list is GitHub's essentials **and Docker Hub, GitHub's container registry and the common package registries**. **Changed by the owner, 2027-01-01** — the design had GitHub's essentials only | **The owner chose "Also Docker Hub and package registries"** over "GitHub essentials only". Built as nineteen whole names in eight groups, no pattern — twenty as first built; the owner read the list and had `production.cloudflare.docker.com` removed ("Sure, remove that", 2027-01-01) ([contracts/sbx-method.md](./contracts/sbx-method.md) §9); log storage stays exact (D16). **Two names more, DECIDED by the owner on 2027-01-01 after the first real jobs** (asked "Do you approve the three allow-list additions", answered "Yes"): `cdn.alpinelinux.org`, which `apk` was reported to ask for in a `docker build`, and `dhi.io`, the sandbox image's own package source — 21 whole names in nine groups. What it costs is said in the guide: every job of the kind can reach these hosts and can send data to them | GitHub's essentials only (the design's, replaced): a build that pulls a base image or installs a package fails until the owner adds each name on each host, and less can be reached |
| D12 | The worker changes no **setting** of sbx, the preset included: the guide tells the operator how (telemetry; agent forwarding, which holds the offering until it is off). The worker **does** set rules scoped to a sandbox it made | **Yes** — a scoped rule exists only for our sandbox and is removed with it; a setting is the person's *Confirmed by the owner, 2027-01-01.* | The worker sets it: it would be changing a tool's settings for the person who may also use it |
| D13 | If sbx is ruled out: Tart Linux guests on the Mac; a host-KVM method on bare metal; both designed then | **Yes** *Settled by the owner's decisions of 2026-12-31: an Incus kind and a Proxmox kind are both wanted (recorded 2027-01-01).* | Design them now: work that the proof may make unnecessary |
| D14 | The worker does not restart itself for an update while an sbx job runs | **Yes, and now simply the seam's rule** (no update or restart while any runner is up). Reported: with `run -d` the sandbox and a process in it outlive their client; not tried with a real worker and job, so `survives_worker` reads "not measured" and an unplanned worker stop is still recorded as interrupted unless the sandbox is found alive with its runner *Confirmed by the owner, 2027-01-01.* | Restart anyway and interrupt the job |
| D15 | Where a method answers for destinations it blocks (**reported for sbx: every connection opens**), separation is measured by data with two listeners the worker opens for at most 20 s of a check: loopback and the LAN address, system-chosen ports, reading 256 bytes, writing nothing ([contracts/launch-method.md](./contracts/launch-method.md) §5.2) | **Yes, now required** — otherwise a refusal is counted as reached when it is the tool's own answer, or the finding is never measured *Confirmed by the owner, 2027-01-01.* | Never listen: every such finding reads "not measured" |
| D16 | The allow list for log storage | **The twenty numbered names reported**, plus a report of blocked names by kind after every job. *As built after the second security review: one exact name, the account a run recorded as used; never a pattern. Restoring the twenty as exact names waits on checking them against GitHub's published list — [tasks.md](./tasks.md) deferred item 33* *Confirmed by the owner, 2027-01-01: exact names only for log storage.* ***DECIDED by the owner on 2027-01-02, and the one exception to "exact names only": on the default list log storage is the ONE pattern `*.blob.core.windows.net` (asked "Do you want the wildcard?" — answered "Yes, use the wildcard and release 0.15.2"; of exact names: "It seems like we're playing whack-a-mole"), after a second job lost its log to an account that was not listed ([evidence/live-run-2027-01-02-fifth.md](./evidence/live-run-2027-01-02-fifth.md)). It opens every storage account of that cloud, not GitHub's alone. Exact names stay for `--wildcards none` only: 140, from three ranges, and that list can go stale. What follows is the record before that decision.*** ***The twenty restored, DECIDED by the owner on 2027-01-01 after the first real jobs*** *(asked "Do you approve the three allow-list additions" — the second of them: GitHub's results storage as the twenty exact names `productionresultssa0` … `productionresultssa19.blob.core.windows.net`, no wildcard — answered "Yes"): a job had been given account number 9, which was not on the list, and its log never reached GitHub (reported; [evidence/live-run-2027-01-01-fourth.md](./evidence/live-run-2027-01-01-fourth.md)). Still exact names, still no pattern.* | GitHub's documented `*.blob.core.windows.net`: never stale, and a job can then send data to any storage account of that cloud |
| D17 | Where the runner comes from | **A template the worker builds when the operator runs one command**, runner pinned by version and digest in the worker release; no ICU, `DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1` *Confirmed by the owner, 2027-01-01.* | Download per job in the stock image (what the proof did): slower, two more hosts on every job's list. Or a published image: someone must build, sign and host it |
| D18 | The sandbox's folder | **An empty directory per runner under the worker's state directory, mode 0700, made exclusively, checked empty, deleted after** — until P-SBX-20 shows a sandbox with no folder stays up detached *Confirmed by the owner, 2027-01-01.* | Wait for that row before building: blocks B on one experiment |
| D19 | Agent forwarding on | **Hold the offering** until the operator turns it off for the installation *Confirmed by the owner, 2027-01-01; and C10: the owner turned agent forwarding off for the installation on the Mac and restarted the tool (reported).* | Rely on removing the variable from the worker's environment: unproven, and a fixed socket path defeats it. Or have the worker change the setting: it would change the person's tool |
| D20 | A credential stored in sbx for all sandboxes | **Hold the offering** *Confirmed by the owner, 2027-01-01.* | Warn only: a job could then act as the owner at that service |
| D21 | The boundaries nothing of ours can listen at (the gateway, other machines) | **Shown "not measured"** on an sbx host, with the hand-run proof row as the only evidence *Confirmed by the owner, 2027-01-01.* | Put a listener elsewhere on the network: a second program on a second machine, for one line of the dashboard |

### Which method first, after the Mac proof

1. **`sbx-sandbox` on the Mac (increment B) — first.** Reported cleared; it serves the first job as it is, natively on ARM64, in about two seconds a start. Three gates remain that cost an afternoon, not a design: P-SBX-18 (the SSH agent), P-SBX-19 (stored credentials), P-SBX-23 (the probe by data). B's first task is those rows; a failure of 18 or 19 with the setting off stops B.
2. **`proxmox-vm` (increment C) — second, and not blocked on B.** Its proof has not been run; it can be run while B is built. It remains the only method for a host that is a guest, the only one with no licence condition, and the only path to x64 on the lab.
3. **`sbx-sandbox` on a bare-metal Linux host — third, and unproven in every row.** Nothing reported about the Mac carries over: the hypervisor, the service's environment, the agent socket, the proxy's behaviour and the memory figures all have to be measured there first, with the same checklist.

What would reverse 1 and 2: P-SBX-18 or 19 failing with the setting off; P-SBX-14 showing a sign-in that lapses in days (an unattended host that needs a person weekly); or the owner's condition on the terms coming due.

## Assumptions

- The launch-method seam (issue #59, branch `claude/macos-jobs`) is merged before increment B. It lacks two things B needs and B adds them: a held offering with its measurements, and a maximum per offering ([contracts/launch-method.md](./contracts/launch-method.md) §1a).
- The first job's repository is already served (010) and trusted; the kind is for the owner's own private repositories.
- The Mac runs macOS 14 or later; the lab's Proxmox is 8.x or 9.x; the proofs record the exact versions.
- The operator can create a pool, roles, a token, a network and a template on the Proxmox node, and is willing to.
- The Actions runner accepts its configuration from `ACTIONS_RUNNER_INPUT_JITCONFIG` (inherited from 002).

## Out of Scope

- macOS jobs (005).
- GPU.
- Image caching between jobs.
- Serving public repositories. The kind is designed so that a throwaway machine could later take untrusted code; what that still needs is in [plan.md](./plan.md) "Towards untrusted code" and issue #26.
- Extra labels on engine runners; per-job sizes; an allow list for the Proxmox method; more than one Proxmox node. Listed as deferred in [research.md](./research.md) R9.
- Installing `sbx`, signing in to Docker, or preparing anything at a hypervisor on the operator's behalf.
