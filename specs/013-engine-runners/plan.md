# Implementation Plan: Engine Runners

**Branch**: `claude/engine-runners` | **Date**: 2026-12-29 | **Spec**: [spec.md](./spec.md)

**Input**: [spec.md](./spec.md), [research.md](./research.md). Research and design only: this plan describes work that has not started, and whose first increment writes no code.

## Summary

A host offers a second kind of runner — one in a machine of its own, with its own kernel and container engine — by one of two **methods** behind the worker's launch-method interface: a Docker Sandboxes sandbox (`sbx-sandbox`) or a throwaway virtual machine cloned from a template on Proxmox (`proxmox-vm`).

- **Labels**: `self-hosted`, `linux-sandbox`, the measured architecture, the method, `<host label>-sandbox`. Not `linux`, not the host's label, not its extra labels: an ordinary job cannot land on an engine runner ([contracts/launch-method.md](./contracts/launch-method.md) §4).
- **One machine per runner**, sizes explicit, nothing of the host inside, removed afterwards by the worker's own record.
- **The one-job configuration**: sbx — the standard input of `sbx exec -i` (settled, **as reported by the operator, not verified by us**); Proxmox — the guest agent's `input-data` through the node's API (pending its proof). Neither stores it, logs it or names it on a command line.
- **After the Mac proof's report** ([research.md](./research.md) R11): the sandbox is made by `sbx run -d` in an empty folder of the worker's making, one per runner, never reused; `sbx` is run by a recorded absolute path; **no outcome is read from an exit code**; separation is measured **by data**, with a control; the runner comes from a template the operator builds with one worker command; the offering is **held** while the tool would forward the owner's SSH agent or holds a credential for all sandboxes.
- **A standing condition**: Docker's terms are accepted by the owner "for now", until there are paying customers (spec.md "Standing constraint", FR-046).
- **Separation is measured** from inside a probe machine and shown; it limits nothing, except that the host's own engine or a host path found inside holds the offering.
- **Hold, never fall back**: an offering that cannot launch says why and what fixes it.
- **No migration**: new known offerings, reserved labels, measurement keys and reason codes ([data-model.md](./data-model.md)).
- **Increments**: A — live proofs, no code (Mac: reported; lab: not run); B — `sbx-sandbox` on the Mac, beginning with proof rows P-SBX-18, 19 and 23; C — `proxmox-vm`; D — polish.

## Technical Context

**Language/Version**: TypeScript 5 on Bun 1.x (server, shared, worker); React 19 + Vite (frontend) — unchanged.

**Primary Dependencies**: unchanged. **No new runtime dependency.** The Proxmox method uses Bun's own `fetch` with a pinned certificate authority; the sbx method runs the `sbx` program through the existing `CommandRunner`. Neither tool is bundled, installed or updated by Running Man.

**Storage**: the existing SQLite file, **no migration** (schema stays 9). On a host: one new file per method beside the pairing, mode `0600`, owned by the worker's account ([data-model.md](./data-model.md) "On the host").

**Testing**: `bun test`; `bun tsc --noEmit`; `bun scripts/scan-evidence.ts specs/*/evidence`. The sbx method is tested against a scripted `CommandRunner` (transcripts recorded in increment A); the Proxmox method against an in-memory node that models pools, clones, tasks, the guest agent and privilege checks by path. Neither stands in for a live row.

**Target Platform**: server unchanged. Workers: macOS 14+ on Apple Silicon (sbx); Linux x64 guest of a Proxmox node (proxmox-vm); later bare-metal Ubuntu 24.04+ x64 with KVM (sbx).

**Project Type**: unchanged.

**Performance Goals**: none set before the proofs (SC-009). What an engine runner adds to a job's start is measured and published per method.

**Constraints**: the server contacts no engine and no hypervisor; the host's engine socket is never mounted and no privileged container is used; the one-job configuration is never stored, logged or on a command line; a hypervisor token never leaves its host; facts are measured, never read from a label, a name or a method; nothing the worker did not make is touched; no silent fallback to a container; capacity is the owner's number; no platform dependency.

**Scale/Scope**: per host, engine runners 0–8 (the existing bound of an offering's maximum); realistically 1–2. One Proxmox node per host. One pool per host.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

`.specify/memory/constitution.md` is still the unfilled Spec Kit template. **Result: PASS (vacuous)**. The hard rules in `CLAUDE.md` are treated as binding:

| Hard rule | How this design keeps it |
| --- | --- |
| No built-in dependency on any deployment platform; standalone Dockerized app | The server is untouched in how it is deployed. `sbx` and Proxmox are optional **methods of a host**, installed and prepared by its operator; a host with neither offers what it offers today. No test and no product text names a deployment platform. |
| The server never talks to a container engine or a hypervisor; only a host's worker does | The server gains no client of either. It learns a method's name and measurements from the worker's report (FR-036, FR-038). A test lists every outgoing request the server can make and fails on a new destination. |
| Long-lived GitHub credentials stay on the server | Unchanged. A new long-lived credential appears — the Proxmox token — and it is the **host's**, kept on that host only (FR-032). The server never holds it. |
| The JIT runner config is never stored, logged or put on a command line | Standard input (sbx) or the guest agent's input data (Proxmox); the command line carries a fixed script path only. `sbx create -e` and cloud-init are rejected because they store it. Two proof rows search every log for a marker before either channel is trusted. |
| Facts about a host are established by measurement | Operating system, architecture, runner architecture, the engine inside, each boundary: measured inside a probe machine. The method's name decides nothing but which code runs. |
| Deferred work becomes GitHub issues, never inline notes | [research.md](./research.md) R9; tasks.md ends with the list; a task greps. |
| `specs/001-runner-management-ui/` is historical reference only | Not used. |

## Project Structure

### Documentation (this feature)

```text
specs/013-engine-runners/
├── spec.md
├── research.md
├── plan.md
├── data-model.md
├── quickstart.md
├── tasks.md
├── contracts/
│   ├── launch-method.md     # what the worker's seam must provide; labels; measurements; holds
│   ├── sbx-method.md        # every sbx command the worker may run
│   ├── proxmox-method.md    # every API call, the privileges, the template's contract
│   ├── worker-api.md        # delta to the worker channel
│   └── operator-api.md      # delta to the dashboard's data
├── evidence/
│   ├── README.md
│   ├── proof-sbx-mac.md     # increment A, the Mac
│   └── proof-proxmox-lab.md # increment A, the lab
└── checklists/requirements.md
```

### Source Code (repository root) — increments B and C, as planned

Paths under `worker/methods/` assume the seam's layout; they follow whatever issue #59 lands.

```text
shared/
├── offerings.ts        # three known offerings; `kind`; labelsOf for the engine kind; reserved labels
├── separation.ts       # NEW: findings, judged with classifyConnect; sentences for check and dashboard
├── reasons.ts          # the hold codes of contracts/launch-method.md §6
└── scrub.ts            # a Proxmox token's pattern

worker/
├── methods/sbx.ts            # NEW: contracts/sbx-method.md, through CommandRunner
├── methods/proxmox.ts        # NEW: contracts/proxmox-method.md
├── methods/proxmox-client.ts # NEW: the thirteen requests, pinned TLS, nothing else expressible
├── methods/probe.ts          # NEW: the in-machine measurements, shared by both
├── engine-config.ts          # NEW: the local method files, 0600; reading a token from a prompt or stdin
└── main.ts                   # `engine` subcommands; `check` and `status` print the offering

src/
├── core/…              # issue no launch for a held offering; pass the finding through to the snapshot
└── api/…               # nothing new: the snapshot grows fields

frontend/src/…          # host row: kind, method, findings, outgoing, hold
docs/                   # operator guide chapter; the template build script (operator-run); the allow list
```

## Design Notes

**Why the labels drop `linux`.** GitHub offers a job to any idle runner that carries every label the job names. `[self-hosted, linux, ARM64]` is the most common ordinary request; a runner carrying those plus `linux-sandbox` would be given it. Dropping one label that every ordinary request names is the only control Running Man has before a job is assigned. `[self-hosted]` alone still matches everything, as documented since 008.

**Why standard input.** Today the configuration is in the environment of the `docker` child, named and not valued on the command line. `sbx exec -e NAME` may behave the same, but the environment of an exec is more likely to be recorded by a daemon than a byte stream is, and the Proxmox channel is a byte stream too: one launcher script (`read` one line, export, `exec` the runner) serves both methods.

**Why a probe machine and not the job's own.** Measuring inside every job's machine would put the worker's hands in the job. A probe machine is made by `check`, like the container probes of today, and removed. The job's machine is touched three times: made, given its configuration, removed.

**Why the worker holds the session with sbx.** It keeps the `sbx exec` child for the job's length, exactly as it keeps `docker run`: that is the seam's `run`. Reported: with `run -d` the runner does not depend on that child, so after an unplanned worker stop the method's `list`, `job` and `wait` find the sandbox by name and let it finish. The child's exit code is carried and never judged (FR-049).

**Why Proxmox needs no path between worker and job.** The worker talks to the node's API; the node talks to the guest over a virtual serial device. The job's network can therefore be cut off from the worker's entirely, which a callback or SSH would make impossible.

## What this changes in earlier features

| Feature | Change |
| --- | --- |
| 008 labels | Three reserved labels; the `-sandbox` suffix reserved; `labelsOf` has a second shape. Ordinary offerings' labels are byte for byte what they were (a table test). |
| 008 offerings | `KnownOffering` gains `kind`. `platform` is absent for an engine offering (no engine platform is named to anything). |
| 008 isolation | Unchanged for containers. Engine offerings carry their own findings in their measurements. |
| 009 setup, remove | Setup prints one line when a method's tool is found. Remove deletes the method files and the host's machines. |
| 009 update | A worker does not restart itself while an sbx engine job runs (D14). |
| 004 recovery | Machines are reconciled as containers are; "interrupted" unchanged. |
| SECURITY.md | A section "Engine runners", written when a method is built, from "Security review" below. |

## Security review

**Who is trusted, and with what.** Unchanged: the operator, the server host, each paired host and its account, GitHub, the runner image, the workflows of served repositories and everyone who can push to them. New: **the method's tool or hypervisor** — Docker's `sbx` and its daemon on that host, or the Proxmox node — is trusted to isolate; and the **template** or sandbox image is trusted as the runner image is.

**Trust boundaries.**

| Boundary | sbx | Proxmox |
| --- | --- | --- |
| Job ↔ host kernel | a virtual machine (the tool's; mechanism recorded by the proof) | a virtual machine (KVM on the node); the worker's machine is a sibling guest |
| Job ↔ host engine | no path, asserted by Docker and **measured** | no path: different machines; **measured** |
| Job ↔ host files | one folder shared, made empty by the worker for that runner and deleted with it ([contracts/sbx-method.md](./contracts/sbx-method.md) §5); skills store off; **measured** from `/proc/mounts` | none: a clone of a template |
| Job ↔ worker credential, server address | not in the machine; not on any allow list | not in the machine; the worker's network is not reachable by design; **measured** |
| Job ↔ hypervisor management | n/a | dropped by the operator's rules; **measured** (8006, 22, the gateway) |
| Job ↔ the account's SSH agent | **forwarded by default by the tool**: held until off; variable removed; **measured** (finding F1 below) | n/a |
| Job ↔ credentials stored in the tool | injected by the tool's proxy if stored for all sandboxes: held while any is (F2) | n/a |
| Job ↔ other jobs | "Sandboxes cannot communicate directly with each other" (Docker); **measured by data** | port isolation on the job network; **measured** |
| Job ↔ local network | default-deny allow list by name; **not measurable by the product** (the tool answers every connection; nothing of ours listens on the network): shown "not measured"; reported once by hand | the operator's rules; **measured** |
| Job ↔ internet | limited to the allow list | **not limited** by this method |

**Findings from the Mac proof's report.** Each is reported by the operator or read from Docker's documentation source; none was tried by us.

| # | Finding | Severity | What the design does |
| --- | --- | --- | --- |
| **F1** | **The tool forwards the account's SSH agent into sandboxes by default** (`ssh.agentForwardingEnabled` true, reported; default true, read). There is no switch per sandbox (read). Whether the built-in `shell` sandbox receives the socket is not stated. With it, a job could have the owner's agent sign: authenticate as the owner wherever the sandbox can reach, GitHub first | **High** — it would break "the job cannot reach the host's credentials", the reason the kind exists | The offering is **held** (`host_agent_forwarded`) until the setting is false and no fixed socket path is set; the worker removes `SSH_AUTH_SOCK` from every `sbx` child; each check looks for a socket in a probe (`host_agent_reachable`); a launch re-reads the setting and refuses if it changed; **P-SBX-18 is a gate**. The worker does not change the setting itself: it is the person's tool |
| **F2** | The tool's proxy replaces placeholders with credentials stored on the host, for every sandbox unless scoped (read). A `GH_TOKEN` placeholder is present in sandboxes (reported) | **High** where a credential is stored; none where none is | Held (`host_credential_injectable`) while `secret ls --global` lists anything; the worker never stores one; the launcher unsets the placeholders; **P-SBX-19 is a gate** |
| **F3** | `sbx run -d` with no path mounts the current folder read-write (reported). A worker started in its own state directory would hand a job the host token and pairing | **High if missed** | The folder is always given, empty, exclusive, checked; the child's working directory is that folder too; `host_mounts` is measured at every check |
| **F4** | The tool answers every TCP connection (reported). A connect-based probe would have shown "reached" for everything — or, read carelessly, the design's refusal rule would have been "fixed" into showing nothing reached | **Medium** — a false line on the dashboard | Probe by data with a control; a failed control is "not measured" and a hold |
| **F5** | Exit 0 from the client when the runner was refused or the job failed (reported) | **Low** for safety, **medium** for truthfulness | FR-049 |
| **F6** | Blocked log storage: the job passes and its log is lost (reported). A stale allow list fails silently | **Medium** — evidence of what a job did disappears | Blocked connections read per job and shown by kind; D16 |
| **F7** | Sandboxes are reused unless removed, and files persist (reported) | **Medium** — one job's leavings in the next | One sandbox per runner; removal is part of the runner's end; the sweep |

**The probe listener (D15)** is the first thing a worker listens on. Its whole surface: two sockets for at most 20 s, loopback and one LAN address, system-chosen ports, 16 connections, 256 bytes read, nothing written, nothing parsed, logged or stored ([contracts/launch-method.md](./contracts/launch-method.md) §5.2). The LAN socket is the price of a real negative ("the job cannot reach the Mac's own address"); the alternative is to show that line as "not measured" too. Recommended: keep it; the owner may decide otherwise, and the loopback pair alone still proves the control and the scoping of rules.

**What a compromised job can do.**

- *Either method*: anything inside its own machine, as root, for as long as it lives; read its own one-job configuration (useless after that job, as today); use whatever network it is allowed; use the job's own GitHub token and secrets as any job can. It can exhaust the machine's own processors, memory and disk up to what the machine was given — and, with sbx, the host's disk if the tool does not bound a sandbox's (not read: the proof records `sbx df` before and after).
- *sbx*: reach any host that shares an address with an allowed name by forging the name (Docker's own stated limit). Attack the tool's host-side proxy and virtual-machine monitor: a flaw there is a way to the host account — which holds the worker's credential and, on a Mac, the owner's session. This is the main residual risk on the Mac, and why the kind does not yet serve untrusted code there.
- *Proxmox*: reach anything the operator's rules do not drop — measured, and shown. Attack QEMU on the node: a flaw there is a way to the node, which is the whole lab. Attack the guest agent channel from the guest side: the worker parses only an exit code and a few fixed fields from it, bounded in size.
- *Neither*: reach the Proxmox token (it is on the worker's machine, which the job cannot reach), the host token, the GitHub App key (on the server).

**The Proxmox token's blast radius.** Whoever holds it — a compromised worker machine, or a person who reads the file — can, and can only: list the pool; clone the one template into the pool; start, stop and destroy pool machines; run commands as root **inside pool machines** (which are job machines); fill the one storage with clones up to its size; read a pool machine's monitor information (8.x). They cannot: touch any other guest, the worker's own machine included; change any machine's hardware or network; create or alter networks, storage, users, roles or tokens; reach a console; act on the node. Limits that make this true, each checked by the worker and by the proof: privilege separation on (the token's rights are its own ACLs intersected with the user's), a dedicated user with no rights of its own beyond these, the template **outside** the pool with clone-only rights, no `VM.Config.*`, no `Sys.*`, nothing on `/`. The worker refuses a token that reads back with more (FR-033). An expiry date on the token is recommended.

**Denial of service through the token**: filling the storage. The operator bounds it by giving the pool a storage of its own, or accepts it.

**Secrets handling.**

| Secret | Where | Never |
| --- | --- | --- |
| One-job configuration | one HTTPS response to the worker; the worker's memory; a pipe to `sbx exec`, or one HTTPS request body to the node; the runner's environment inside the machine | on a command line; in `sbx create -e`; in cloud-init; in a file; in a log (two proof rows) |
| Proxmox token | `engine-proxmox.json`, mode `0600`, the worker's account; the `Authorization` header to the pinned node | to the server; in a report, measurement, log line, `check` output or evidence; as an argument; to a node whose certificate does not match |
| Docker sign-in (sbx) | wherever `sbx` keeps it for that account (a keychain, or a file "protected by filesystem permissions") | read, copied or sent by the worker. The worker only observes "signed in or not" |
| The account's SSH agent, and credentials stored in sbx | the account's own | reachable from a job: the offering is held while the tool would lend either |
| Probe nonces | the worker's memory, one request path each, for one check | reused; worth anything afterwards |
| Host token | unchanged | given to any machine |

**What the server learns.** [research.md](./research.md) R6. A redaction test feeds a report with an address, a token-shaped string and a pool name through the path and asserts none is stored.

**What is new on the worker's attack surface.** A second long-lived secret on one host; an HTTPS client to one pinned address; a parser for a hypervisor's JSON and a tool's JSON, both bounded. The worker listens on nothing **except the probe listeners**, during a check on a host that offers `sbx-sandbox`: four of them — three on the loopback address and, unless the owner turned it off (`--no-lan-probe`), **one on the machine's LAN address** — open for as long as the test takes (reported: 35 to 60 seconds by hand) and bounded at 24 minutes, never for a fixed few seconds. Each reads at most a short request line from at most 64 connections, answers nothing, and compares what it read with one-time values in constant time.

### Towards untrusted code

The kind is shaped so that a throwaway machine could later take a public repository's job (issue #26): nothing of the host inside, one job per machine, removal by record, separation measured. What it still needs, none of it in this feature: the server-side check before any runner starts (issue #26's own subject); an outgoing limit on the Proxmox method; a bound on a sandbox's disk; findings that **hold** rather than warn for that use; a template without a shared engine cache; and a decision that the Mac — a personal machine with the owner's session — is or is not a place for untrusted code at all.

## Failure and recovery

| What happens | What the worker does | What the operator sees |
| --- | --- | --- |
| Worker killed mid-job (Proxmox) | On start: lists the pool, finds the machine by its record, re-attaches (reads `exec-status` by the recorded process id) | Nothing: the job runs on |
| Worker killed mid-job (sbx) | On start: finds the sandbox by its name. Runner still inside (reported possible with `run -d`; not tried with a real job): left to finish, then removed. Runner gone: removed, the runner reported lost | Nothing, or the job **interrupted** with its link |
| The client exits 0 but the runner never came online | Removes the sandbox; reports what it saw; decides nothing | The server's own rule: the launch failed |
| A host the job needs is blocked | Reads the sandbox's blocked connections before removing it; reports kinds and counts | "Outgoing: … blocked in the last job. Its log may be missing." |
| Agent forwarding turned back on after a check | The launch's own measurement reads the setting, refuses, holds | `host_agent_forwarded` |
| The sandbox's folder exists already, or is not empty | The launch fails before anything is made; never adopts it | "could not make an empty folder for this runner" |
| Host restarted | Start: list, report, remove what is over, then serve | Interrupted jobs listed; nothing left |
| Host slept (Mac) | On wake: as a restart for any machine whose runner is gone; a runner still alive is left alone | Interrupted, not failed |
| Hypervisor unreachable | Holds the offering; keeps trying with a growing delay; a running job's machine is unaffected and is looked at again when contact returns | `hypervisor_unreachable`, since when |
| Clone fails | Removes whatever the failed task left (by id, if it exists in the pool with our name); reports the launch failed; after three in a row, holds | The node's message, scrubbed |
| Template missing | Holds; makes nothing | `template_missing`: "prepare the template, then `check`" |
| Machine up, guest agent never answers | Stops and destroys it at the launch deadline; launch failed | "the guest agent did not answer in N s" |
| Storage or disk full | The creation fails; as "clone fails" | what the node or tool said |
| Token refused or expired | Holds; sends nothing more for five minutes at a time | `hypervisor_refused` |
| `sbx` daemon gone | Holds; does not restart another account's daemon; starts its own account's once | `engine_tool_not_usable` |
| Docker sign-in expired | Holds | `engine_sign_in_needed` and the command |
| Removal refused | Retries with a growing delay; slot held | the leftover, by its opaque id |
| Server unreachable | As today: running jobs continue; nothing new starts | as today |

## Capacity accounting

[research.md](./research.md) R5 and [data-model.md](./data-model.md) "Derived values". In one line each: the host's maximum holds across offerings (the seam); the engine offering has its own, default 0, set on the machine; with sbx `check` adds the engine virtual machine's limit and `engine maximum × machine memory` and warns past three quarters of the machine's memory; with Proxmox nothing of the node is measured and `check` says so; nothing is refused.

**Figures reported for the Mac** (not verified by us): about 0.8 GB of host memory per idle sandbox; the reservation counted is the full limit, 4 GiB each; a start takes about 2 s and a removal 0.3 s, so readying before the claim (`ready`) is cheap and kept.

## What the dashboard shows

On a host's row, one line per offering. For an engine offering: "Engine runners (own kernel and container engine) · sandbox (sbx)" or "· virtual machine (Proxmox)"; idle and busy against the maximum; then the findings as short chips — "Host: not reached", "Hypervisor: not reached", "Local network: reached ⚠", "Other jobs: not reached", "Outgoing: limited to 7 names" or "Outgoing: not limited by this method" — each with the age of its measurement; a hold as a banner on the offering with its fix. Nothing of the hypervisor is shown, because nothing of it is known.

## Setup and `check`

- **One-command setup (009)**: unchanged, plus one line when `sbx` is on the path of the service account or a Proxmox configuration exists: "This host can offer engine runners. See `running-man-worker engine`."
- **New worker commands** (names follow the seam's CLI conventions): `engine sbx enable` (measures, writes the method file; installs nothing, signs in to nothing); `engine proxmox enable` (asks for the node's address, the trust anchor file or fingerprint, the pool, the template id, the id range, then the token at a prompt with no echo or on standard input; reads the token's privileges back; refuses a token that is too wide); `engine disable <method>` (removes its machines and its file); `engine allow <name>…` / `engine allow --list` (sbx). The engine maximum is set with the seam's per-offering limit command.
- **`check`**: per FR-040.

## Risks and how they are handled

| Risk | Handling |
| --- | --- |
| Docker's terms do not allow this use | Reported accepted **"for now", until there are paying customers**: FR-046, re-read before any commercial or multi-tenant use; D13 names the alternatives |
| The sign-in lapses (P-SBX-14 open) | Held with one command; the operator is told on the dashboard. Not known how often |
| The Mac sleeps mid-job (P-SBX-16 blocked) | Treated as a restart on wake; nothing is promised |
| The allow list goes stale when GitHub adds a storage or regional host | Blocked connections shown per job by kind; `engine blocked` prints the fix; D16 |
| The stock image changes under the template | The template pins what it was built from; `check` compares the tool's version with the one the template was built with and says "build it again" |
| A channel for the configuration leaves a trace | Marker rows in both proofs, before anything is built |
| The seam differs from what is assumed here | [contracts/launch-method.md](./contracts/launch-method.md) §1 lists exactly what is needed; reconciled when #59 merges, before increment B |
| `sbx` changes its commands between releases | A pinned minimum, `--json` only, recorded transcripts as tests, a warning above the tested version |
| The operator's Proxmox network does not isolate | It is measured and shown; nothing is claimed |
| The token is over-granted | The worker reads it back and refuses |
| A full clone is slow on the owner's storage | Measured in the proof; the owner decides whether the method is worth it |
| Engine jobs are interrupted by worker updates (sbx) | The seam's rule: no update or restart while any runner is up |
| Two workers share a pool | Each acts on its own mark and record only |

## Complexity Tracking

| Addition | Why | Simpler alternative rejected because |
| --- | --- | --- |
| Two methods at once | The owner's hosts are a Mac and a guest of a hypervisor; neither method serves both | One method leaves one host without the kind |
| A second label shape | "Only jobs that ask" cannot be met otherwise | — |
| A hypervisor API client in the worker | No command-line tool exists on a guest to drive its own hypervisor | SSH to the node as root: a far larger credential |
