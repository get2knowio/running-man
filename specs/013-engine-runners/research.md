# Research: Engine Runners — a Runner Whose Job Has a Container Engine of Its Own

**Feature**: `013-engine-runners` | **Date**: 2026-12-29 | **Spec**: [spec.md](./spec.md)

Nothing in this document was executed. No Mac, no Proxmox node and no `sbx` binary was available where it was written. Every fact is marked:

- **CONFIRMED** — read on 2026-12-29 in a primary source, named with its revision.
- **UNVERIFIED** — not read in a primary source, or read but not observable from a document. Each names the **live check** that settles it (a row of [evidence/proof-sbx-mac.md](./evidence/proof-sbx-mac.md) or [evidence/proof-proxmox-lab.md](./evidence/proof-proxmox-lab.md)) and the **fallback** if it comes out otherwise.
- **Decided by the design, for the owner to confirm** — a choice, not a fact. Collected in the spec's "Decisions".

## Sources and how far each can be trusted

| Source | Revision read | How reached |
| --- | --- | --- |
| Docker's documentation source, `docker/docs` (`content/manuals/sandboxes/`, `sandboxes-cli/`, `ai-governance/`, `subscription-billing/plans/docker-sandboxes.md`, and the CLI reference data `data/sbx_cli/*.yaml`) | commit `5103ce13` of 2026-12-23 | shallow clone of the public repository |
| `docker/sbx-releases` `README.md`, `LICENSE`, tag list | `main` on 2026-12-29; newest stable tag `v0.57.0` (release notes date it 2026-12-16) | `raw.githubusercontent.com`, `git ls-remote` |
| Proxmox VE documentation source, `proxmox/pve-docs` (`pveum.adoc`, `qm.adoc`, `qm-cloud-init.adoc`, `pvesdn.adoc`, `pve-firewall.adoc`, `certificate-management.adoc`) | `master` `a253d3b` (package 9.3.1) and `stable-bookworm` `fa0b4f6` (package 8.4.2) | `raw.githubusercontent.com` (GitHub mirror of Proxmox's own git) |
| Proxmox API source: `proxmox/pve-access-control` `src/PVE/AccessControl.pm`, `src/PVE/API2/AccessControl.pm`; `proxmox/qemu-server` `src/PVE/API2/Qemu.pm`, `src/PVE/API2/Qemu/Agent.pm`, `src/PVE/QemuServer/Agent.pm`, `src/PVE/QemuServer.pm`; `proxmox/pve-manager` `PVE/API2/Pool.pm`, `Tasks.pm`, `Cluster.pm`; `proxmox/pve-guest-common` `src/PVE/GuestHelpers.pm` | `master`: access-control `553c6e6` (9.2.6), qemu-server `f3896e4` (9.2.26); `stable-bookworm`: access-control `0f258e7` (8.2.3), qemu-server `5ccd363` (8.4.10) | the same |
| GitHub's documentation source, `github/docs` (`content/actions/reference/runners/self-hosted-runners.md`, `data/reusables/actions/runner-essential-communications.md`) | `main` `4810584` | the same |
| READMEs of `apple/container`, `firecracker-microvm/firecracker`, `nestybox/sysbox`, `cirruslabs/tart`, `kata-containers/kata-containers` | `main`/`master` on 2026-12-29 | the same |
| This repository | `cf38568` (release 0.8.3, schema 9) | local |

**Unreachable from where this was written**: `docs.docker.com`, `pve.proxmox.com`, `www.docker.com` (so **Docker's legal terms were not read**), `docs.github.com`, `tart.run`. The documentation *sources* above stand in for the first, second and fourth; nothing stands in for the legal terms.

A source that is documentation says what its authors intend. It does not show what a build does on the owner's machines. That is what increment A is for.

## R0 — What this feature stands on

| Layer | State | What 013 relies on |
| --- | --- | --- |
| Hosts, offerings, measured labels (008) | released | `<os>/<arch>/<method>` as the unit of what a host provides; `KNOWN_OFFERINGS` as the only way an offering is ever launched; `host_offerings.measured` (2 KB of measurements, through the redaction guard); an offering's own maximum |
| Setup, the service account, `check` (009) | released | the unprivileged service account; the installed layout; what `check` prints |
| Sleep and recovery (004) | released | reconciliation, the ownership rule, "interrupted" |
| A host launching runners of more than one offering at once, behind a launch-method interface in the worker (issue #59) | **being built in parallel**, not on `main` | everything in [contracts/launch-method.md](./contracts/launch-method.md) §1. 013 does not design it again; it states what it needs from it |
| macOS jobs with Tart (005) | being revised in parallel | nothing. Tart is named below only as an alternative for *Linux* guests on a Mac |

How a runner is started today (`worker/docker.ts`, read at `cf38568`): `docker run --rm` with no mount, no `--privileged`, a network per runner, `--pids-limit`, by default `--security-opt no-new-privileges --cap-drop ALL`, and the one-job configuration in the child process's environment only (`-e ACTIONS_RUNNER_INPUT_JITCONFIG`, named and not valued on the command line). A job in such a container has **no container engine**: there is no socket and no privilege to start one. That is the gap.

## R1 — Docker Sandboxes (`sbx`)

### R1.1 What it is

- **CONFIRMED** (`sandboxes/security/isolation.md`): "Every sandbox runs inside a lightweight virtual machine (microVM) with its own Linux kernel." A sandbox has "a separate Docker Engine inside the sandbox environment, isolated from your host … The agent has no path to your host Docker daemon."
- **CONFIRMED** (`sandboxes/security/defaults.md`, "What is blocked by default … cannot be changed through policy configuration"): "Host filesystem access outside explicitly mounted workspaces and the shared skills store", "Host Docker daemon", "Direct network communication between sandboxes", "Direct external ICMP connections".
- **CONFIRMED** (`sandboxes/architecture.md`): "Each sandbox maintains its own Docker daemon state, image cache, and package installations. Multiple sandboxes don't share images or layers."
- **CONFIRMED** (same): inside, the workload "runs as a non-root user with sudo privileges inside the VM. The hypervisor boundary is the isolation control, not in-VM privilege separation."
- **UNVERIFIED — which hypervisor.** The documents say "microVM" and require KVM on Linux and Windows Hypervisor Platform on Windows; they do not name the mechanism on macOS. *Live check*: P-SBX-05 (`sbx diagnose --format json`, and the process list while a sandbox runs). *Fallback*: none needed; the design depends on the measured separation (R6), not on the mechanism's name.

### R1.2 Can it run an arbitrary program, unattended?

- **CONFIRMED** (`sandboxes-cli/agents/shell.md`): "`sbx run shell` drops you into a Bash login shell inside a sandbox with no pre-installed agent binary." "The shell sandbox uses a Debian-based Docker Hardened Image with Git, GitHub CLI, Docker Engine, Python, pip, and uv." So a sandbox is not limited to the listed coding agents.
- **CONFIRMED** (`sandboxes-cli/workflows/automation.md`, "Run sandboxes in CI"): "Create the sandbox in the background with `sbx create`, run agent tasks with `sbx exec`, and remove the sandbox when finished"; "`sbx exec` returns the exit status of the command it runs. A failure to run the command, such as a missing sandbox, returns 125. A missing executable inside a local sandbox returns 127."
- **CONFIRMED** (`data/sbx_cli/sbx_exec.yaml`): `sbx exec [flags] SANDBOX COMMAND [ARG...]` with `-i, --interactive` "Keep STDIN open even if not attached", `-e, --env`, `--env-file`, `-u, --user`, `-w, --workdir`, `--no-progress`; global `--no-input` "Never prompt; commands that need an answer fail with the command to run instead". "Exec sessions cannot detach."
- **CONFIRMED** (`sandboxes-cli/usage.md`): a custom image is used with `--template`; "For locally-built images, save the image to a tar and load it directly into the sandbox runtime … `sbx template load my-template.tar`". An own image needs (`sandboxes/kits/author/base-images.md`) `curl`, `git`, CA certificates, `/bin/sh` and `/bin/bash`, and "a non-root `agent` account with UID 1000 and home directory `/home/agent`"; `dhi.io/sbx-templates:shell-docker` is the base "if your workload needs Docker Engine inside the sandbox".
- **CONFIRMED** (`sandboxes-cli/usage.md`, `sandboxes/security/isolation.md`): "Omit the path to create a mountless sandbox" — no host directory is shared. `--skills=off` omits the shared skills store.
- **UNVERIFIED — that an Actions runner started by `sbx exec` runs a job to the end**, with `docker build` and `docker run` working inside for the `agent` user. *Live check*: P-SBX-09, P-SBX-10. *Fallback*: none within sbx; the method is not built.
- **UNVERIFIED — that a process started by `sbx exec` outlives the `sbx exec` session** (for instance under `setsid`), and that a sandbox started detached stays up after the worker that started it has gone. The documents say only that after `sbx create` "the local sandbox stops automatically when no sessions keep it running", and that `sbx run --detach` keeps one running. *Live check*: P-SBX-12. *Fallback* (and the design's default until shown otherwise): the worker holds the `sbx exec` child for the length of the job, as it holds `docker run` today; a worker that stops mid-job ends that job, which is then **interrupted**. The worker's self-update (009) must therefore wait for an sbx job to end — see [contracts/launch-method.md](./contracts/launch-method.md) §1.

### R1.3 Passing the one-job configuration

Three ways, in order of preference. None puts the value on a command line.

| Way | Read | Risk |
| --- | --- | --- |
| **Standard input of `sbx exec -i`**: the command inside is a fixed script that reads one line, exports it as `ACTIONS_RUNNER_INPUT_JITCONFIG` and `exec`s the runner | `-i` is **CONFIRMED** to exist. That a pipe (not a terminal) is carried through to the command is **UNVERIFIED** | *Live check*: P-SBX-08. |
| The child environment: `sbx exec -e ACTIONS_RUNNER_INPUT_JITCONFIG …` with the name only, the value in the `sbx` process's environment — what `docker run -e NAME` does today | **CONFIRMED** for `sbx create`/`run` ("a bare KEY to take the value from the current environment"); for `sbx exec` the flag is documented only as "Set environment variables": **UNVERIFIED** | *Live check*: P-SBX-08b. Whether the daemon writes exec environments to its log is **UNVERIFIED** (P-SBX-13). |
| `sbx create -e` | **CONFIRMED** and **rejected**: "When either command creates a sandbox, the variables are stored with the sandbox." The hard rule forbids storing the configuration | — |

`sbx secret set` is not a way: it stores a credential on the host for the proxy to inject into outgoing requests of *known services*; the runner needs the value itself, once.

- **UNVERIFIED — that nothing of an exec's standard input or environment reaches `sbx daemon logs`, `sbx events` or a diagnostics upload.** *Live check*: P-SBX-13 (a marker value, then a search of every log). *Fallback*: if a marker is found, the method is not built with that channel; if both channels leak, sbx is ruled out.

### R1.4 Lifecycle, and scripting it from a service

- **CONFIRMED** (CLI reference and `automation.md`): `sbx create --name N [--cpus n] [-m size] [--template ref] [--skills=off] AGENT` · `sbx exec` · `sbx stop` · `sbx rm --force N` · `sbx ls --json` · `sbx policy …` · `sbx diagnose --format json` · `sbx daemon start|stop|restart|status|logs` · `sbx template load|ls|rm`. "Results go to stdout. Errors, warnings, hints, and progress go to stderr." "A command that requires confirmation fails with exit status 1 when stdin is not a terminal"; `--force` skips it.
- **REPORTED by the operator, 2027-01-01 (`sbx` 0.57.0; not verified by us — [evidence/live-run-2027-01-01-second.md](./evidence/live-run-2027-01-01-second.md))**: a rule of one sandbox is taken away with `sbx policy rm network --sandbox <name> --resource <target> --force` (exit 0, `Removed rule from policy local: resources=<target>`). With the target as a bare word the tool answers `error: unexpected argument "<target>": the sandbox name is no longer positional.` and exits 1, and the rule stays. `sbx policy allow network --sandbox <name> <target>` still takes the target as a bare word (exit 0, `Added rule <uuid> to policy local (scope: sandbox:<name>): <target> [tcp]`), and so does `sbx policy check network --sandbox <name> <target> --json` (exit 0 beside `"allowed": true`, 1 beside `"allowed": false`). `sbx stop <name>` exits 0 and prints `Stopped sandbox <name>`; `sbx rm --force <name>` exits 0 and prints `Removed sandbox <name>`; in `sbx ls --json` a stopped sandbox, and one made and not yet started, reads `"status": "stopped"`. `sbx template rm --help` lists `-f, --force  Skip confirmation prompts`. The image `sandbox-kit-assembled:<hex>` in `sbx template ls` is the tool's cache of the stock shell kit, not part of a saved template.
- **REPORTED by the operator, 2027-01-01 (`sbx` 0.57.0; not verified by us — [evidence/live-run-2027-01-01-third.md](./evidence/live-run-2027-01-01-third.md))**: `sbx create` refuses a name with an underscore (`sandbox name cannot contain underscores: <name>`). A runner's sandbox was named by its id, which begins `rnr_`; it is now named by the id in hexadecimal, and every name is kept to a stricter, assumed rule (lowercase letters, digits, single hyphens, a letter or digit at both ends, at most 63).
- **CONFIRMED** (`sbx_create.yaml`): a name is "2–63 ASCII letters, numbers, hyphens or periods". There is **no label or annotation** on a sandbox: what the worker made is known by the name it gave and by its own journal, never by a name alone (R7).
- **CONFIRMED** (`sbx_create.yaml`): `--cpus` "0 = auto: all host CPUs"; `--memory` "Default: 50% of host memory, clamped to 512 MiB–32 GiB". **Both defaults are unusable for a pool**: the worker always passes both.
- **CONFIRMED** (`automation.md`): headless sign-in is `sbx login --username <id> --password-stdin` with a Docker personal access token "with at least **Read** scope"; a preset must be chosen once with `sbx policy init <allow-all|balanced|deny-all>` because "commands such as `sbx run` return an error until a preset is set". (`sandboxes-cli/faq.md`): "If a headless Linux host … has no running Secret Service, the CLI uses a file protected by filesystem permissions."
- **CONFIRMED** (`sandboxes-cli/faq.md`): "running `sbx` as root uses the home directory registered for root" — the daemon is per user. The worker runs it as **its own account**, never as root.
- **UNVERIFIED — that the `sbx` daemon starts and serves from a service with no login session**: a `systemd` system unit running as the service account on Linux, a LaunchAgent on macOS (where the worker runs as the owner's user). *Live check*: P-SBX-06. *Fallback on macOS*: the worker already runs in the owner's login session, where `sbx` is documented to work. *Fallback on Linux*: none; the offering is held with `engine_tool_not_usable`.
- **UNVERIFIED — how long a Docker sign-in lasts before `sbx` needs it again.** The documents say only that a session can expire ("In an interactive terminal, the CLI prompts you to sign in", `troubleshooting.md`) and that a token refresh that times out "when a Mac wakes from sleep, no longer signs you out" (release notes). *Live check*: P-SBX-14 (leave it a week, then `sbx ls`). *Fallback*: the offering is held with `engine_sign_in_needed`, which the owner clears with one command; jobs wait.

### R1.5 Platforms

- **CONFIRMED** (`sandboxes-cli/install.md`): macOS "Sonoma version 14 or later", "Apple silicon"; Linux "Ubuntu 24.04 or later", "A 64-bit Intel or AMD processor, or a 64-bit Arm processor", "KVM hardware virtualization supported and turned on by the CPU, and your user account in the `kvm` group"; "To run local sandboxes inside a virtual machine … the environment must support nested virtualization." "Docker does not test or support Docker Sandboxes on Ubuntu derivatives." "You don't need Docker Desktop or Docker Engine to use `sbx`."
- **CONFIRMED** (`docker/sbx-releases` README): release packages are named for amd64 Ubuntu and Rocky Linux 8 (`DockerSandboxes-linux-amd64-ubuntu2604.deb`, `…-rockylinux8.rpm`); the documentation adds "The availability of a Linux release artifact does not indicate that Docker tests or supports the corresponding distribution." Linux **arm64** is named as a supported processor and in a flag's help ("at most 16 on Linux arm64"), but **whether an arm64 package is published was not read**: **UNVERIFIED**, and not needed by any host the owner has.
- **UNVERIFIED — that a sandbox on an Apple Silicon Mac is a native `aarch64` Linux guest.** Everything implies it; nothing read says it. *Live check*: P-SBX-07 (`uname -m`, and the runner program's ELF header, read inside). *Fallback*: an emulated guest is refused as every emulated offering is.
- **CONFIRMED** (`troubleshooting.md`): on an arm64 host the guest kernel "matches the host's page size when the corresponding kernel is installed, and falls back to `4k` otherwise"; `--page-size 4k` exists. A hosted ARM runner has 4 KB pages; an Apple Silicon host has 16 KB. **Decided by the design**: the worker creates sandboxes with `--page-size 4k` on arm64 unless the owner sets otherwise, and reports the measured page size.
- **The lab's Linux x64 host is a guest of a hypervisor.** sbx there needs nested virtualisation to be exposed to that guest — a change to another machine's configuration, which this feature does not ask for. That host gets the Proxmox method.

### R1.6 Network

- **CONFIRMED** (`security/defaults.md`): "All outbound TCP traffic, including HTTP, HTTPS, and SSH, is blocked unless an explicit rule allows the destination. Outbound UDP is disabled by default. … ICMP is blocked. DNS queries use the sandbox's internal resolver, which enforces network policy."
- **CONFIRMED** (`ai-governance/local/network-rules.md`): rules are per installation or per sandbox (`sbx policy allow network --sandbox <name> <host>`); "Removing a sandbox also removes the rules scoped to it"; hosts may be wildcards (`*.npmjs.org`), IP addresses or CIDR ranges; presets are `allow-all`, `balanced`, `deny-all`.
- **CONFIRMED, and a stated weakness** (same, "Hostname blocking limitations"): "a denied host that shares an IP address with an allowed host can still be reached"; on connections the proxy does not decrypt, only the name the connection claims (TLS SNI) is matched. The allow list is a routing control against accident and ordinary exfiltration, **not** proof against a job that sets its own SNI towards an address shared with an allowed name.
- **CONFIRMED** (`workflows/development.md`): "Services running on your host are reachable from inside a sandbox using the hostname `host.docker.internal`" — **only** when `localhost:<port>` is on the allow list; "`127.0.0.1` or your machine's local network IP address … are not reachable from inside the sandbox." The worker never adds a `localhost` rule.
- **UNVERIFIED — what is in the `balanced` preset**, and that `deny-all` plus the per-sandbox rules below is enough for a job. *Live check*: P-SBX-04 (`sbx policy ls` after `init deny-all`), P-SBX-10. *Fallback*: add what the job is seen to be refused (`sbx policy log`).
- **UNVERIFIED — that the host's LAN, the host's own addresses and another sandbox cannot be reached from inside**, a refusal counting as reached. The documents assert it. *Live check*: P-SBX-11. *Fallback*: what is reached is shown as reached (R6); the owner decides.

**The minimum for GitHub Actions** (**CONFIRMED**, `github/docs`, `runner-essential-communications.md`):

| Needed for | Names |
| --- | --- |
| essential operations | `github.com`, `api.github.com`, `*.actions.githubusercontent.com` |
| downloading actions | `codeload.github.com` |
| job summaries, logs, artifacts, caches | `results-receiver.actions.githubusercontent.com`, `*.blob.core.windows.net` |
| runner version updates | `objects.githubusercontent.com`, `objects-origin.githubusercontent.com`, `github-releases.githubusercontent.com`, `github-registry-files.githubusercontent.com` |
| OIDC tokens | `*.actions.githubusercontent.com` |
| packages and containers at GitHub | `*.pkg.github.com`, `pkg-containers.githubusercontent.com`, `ghcr.io` |
| release assets | `release-assets.githubusercontent.com` |

**Decided by the design**: the default allow list is the first three rows and `release-assets.githubusercontent.com` (the tool cache of `actions/setup-*`); the owner adds to it per host. **What will not work with the default list, stated plainly**: pulling images from Docker Hub or any registry other than `ghcr.io` unless added; package registries (npm, PyPI, apt mirrors) unless added; anything over UDP or ICMP (`ping`, QUIC, plain DNS to a resolver of the job's choosing); reaching a service on the owner's network. The first job builds `FROM scratch`, offline: it needs none of these.

**Changed by the owner on 2027-01-01 (D11)**: the default list also has Docker Hub, GitHub's container registry and the common package registries, by nineteen whole host names — 21 since the owner's decision of the same day after the first real jobs, which also put GitHub's twenty storage names on it, each exact (replaced on 2027-01-02, by the owner's decision, with the one pattern `*.blob.core.windows.net`; exact names — 140 of them — only with `--wildcards none`)(140 as **PROPOSED, awaiting the owner**, since the fifth run: numbers 0 to 19, 30 to 49 and 100 to 199) ([contracts/sbx-method.md](./contracts/sbx-method.md) §9.1; what was observed of each: [evidence/allow-list-hosts.md](./evidence/allow-list-hosts.md)). The paragraph above is what the design had decided before that and is kept as it was written; what still does not work is every other registry and package source, UDP and ICMP, and the owner's network.

### R1.7 Sign-in, subscription, licence

- **CONFIRMED** (`sandboxes-cli/install.md`): a Docker sign-in is required (`sbx login`). (`sandboxes/faq.md`): "Your Docker account authenticates the CLI when it pulls kits and images from Docker."
- **CONFIRMED** (`sandboxes/faq.md`, in full): "**Is Docker Sandboxes free to use for commercial work?** The CLI and local sandbox compute are free to use for commercial work. Cloud compute charges depend on your plan and the sandbox size you choose." No paid plan is named as a condition of local sandboxes anywhere in the documentation read.
- **CONFIRMED** (`docker/sbx-releases`): the README's licence section reads, in full, "Proprietary — Docker Inc."; the `LICENSE` file reads, in full, "Copyright © 2026 Docker Inc. All rights reserved. Docker and the Docker logo are trademarks of Docker Inc. registered in the U.S. and other countries."
- **UNVERIFIED — the terms that govern unattended use on several machines.** The agreement itself (the documentation names a "Subscription Service Agreement" in the context of a paid cloud plan) is on `www.docker.com`, which could not be reached. **No clause is quoted here because none was read.** *Live check*: P-SBX-01 — the owner reads the terms presented at `sbx login` and on Docker's legal pages and records, by their own judgement, whether (a) running `sbx` unattended as a CI executor, (b) on more than one machine under one account, (c) for a product that is not a coding agent, is permitted. *Fallback*: if the owner's answer to any of the three is no or unclear, sbx is not built; R4 names what takes its place on each kind of host.
- **CONFIRMED** (`sandboxes-cli/faq.md`): the CLI sends usage telemetry including "Your Docker account ID"; `sbx settings set telemetry.disabled true` and a daemon restart turn it off. The install page lists the hosts `sbx` itself needs, two of them telemetry.

### R1.8 Start time, footprint, sleep, version

- **UNVERIFIED — start time and memory footprint.** No figure was found in the documentation. *Live check*: P-SBX-07 and P-SBX-15 (wall-clock of create → first exec; resident memory of the host-side processes with one and two sandboxes).
- **UNVERIFIED — what happens to a running sandbox when the Mac sleeps.** The only statements read are about *cloud* sandboxes and about the terminal. *Live check*: P-SBX-16. *Design, whatever the result*: after a wake the worker looks at every engine runner; one whose sandbox or whose runner process is gone is reported as lost with cause "wake", which the server already records as **interrupted** (004).
- **Version to pin**: `v0.57.0` (CONFIRMED newest stable tag). It retired an environment variable and rejects mounts overlapping its credential directory; 0.39.0 introduced `-e`. **Decided by the design**: the worker refuses a version below 0.57.0 and warns, without refusing, above the newest version it was tested with; the proof records the exact version, and the output formats the worker parses are requested as `--json`, which the documents call stable ("Human-readable tables and messages can change between releases").

### R1.9 Verdict on sbx

> **Superseded in part by R11**: the Mac proof has been reported. The paragraph below is what was read before it.

Usable **on paper**: an unattended, agent-less sandbox with its own kernel and engine, a non-interactive lifecycle, a default-deny outgoing allow list, explicit CPU and memory, and Docker's own page on running it in CI. **What would rule it out**, in the order the proof asks: the owner's reading of the terms (P-SBX-01); no way to pass the configuration that leaves no trace (P-SBX-08, P-SBX-13); the daemon not serving the worker's account without a person signed in at the keyboard on the Mac (P-SBX-06); a sign-in that lapses in days (P-SBX-14); a job's `docker build`/`docker run` not working inside (P-SBX-10); the measured separation reaching the host or the LAN (P-SBX-11).

## R2 — A throwaway virtual machine on Proxmox VE

### R2.1 The API calls

All under `https://<node>:8006/api2/json`. **CONFIRMED** from `qemu-server` `API2/Qemu.pm` and `API2/Qemu/Agent.pm` at both revisions unless marked.

| Step | Call | Privilege checked |
| --- | --- | --- |
| who am I, what may I do | `GET /version`; `GET /access/permissions` ("Each user/token is allowed to dump their own permissions") | any authenticated |
| what is in the pool | `GET /pools/{pool}` | `Pool.Audit` on `/pool/{pool}` |
| a free id | `GET /cluster/nextid?vmid=<n>` ("Pass a VMID to assert that its free") | any authenticated |
| clone | `POST /nodes/{node}/qemu/{template}/clone` with `newid`, `name`, `pool`, `full=0` → a task id | `VM.Clone` on `/vms/{template}` **and** `VM.Allocate` on `/vms/{newid}` or, with `pool`, on `/pool/{pool}`; plus "'Datastore.AllocateSpace' on any used storage and 'SDN.Use' on any used bridge/vnet" |
| wait for a task | `GET /nodes/{node}/tasks/{upid}/status` | the token that started it ("token only sees token tasks") |
| start | `POST /nodes/{node}/qemu/{vmid}/status/start` | `VM.PowerMgmt` on `/vms/{vmid}` |
| state | `GET /nodes/{node}/qemu/{vmid}/status/current` | `VM.Audit` |
| guest ready | `POST /nodes/{node}/qemu/{vmid}/agent/ping` | 8.x: `VM.Monitor` · 9.x: `VM.GuestAgent.Audit` or `VM.GuestAgent.Unrestricted` |
| run a command in the guest | `POST …/agent/exec` with `command` (array) and `input-data` ("Data to pass as 'input-data' to the guest. Usually treated as STDIN to 'command'.", at most 64 KiB in 9.x) → `pid` | 8.x: `VM.Monitor` · 9.x: `VM.GuestAgent.Unrestricted` |
| its result | `GET …/agent/exec-status?pid=` → `exited`, `exitcode`, output | the same |
| stop | `POST …/status/stop` | `VM.PowerMgmt` |
| destroy | `DELETE /nodes/{node}/qemu/{vmid}?purge=1&destroy-unreferenced-disks=1` | `VM.Allocate` on `/vms/{vmid}` |

- **CONFIRMED** (`Qemu.pm`, clone): for a template, "we try to create a linked clone by default"; "parameter 'storage' not allowed for linked clones"; the new machine is added to the pool by the clone itself (`add_vm_to_pool`). (`qm.adoc`): "Creating a linked clone is nearly instantaneous, and initially consumes no additional space"; "You cannot delete an original template while linked clones exist"; "all network interface MAC addresses get randomized".
- **UNVERIFIED — which of the owner's storages support linked clones.** `qm.adoc` says "Modern storage drivers" without the list in the part read; by general knowledge LVM-thin, ZFS, Ceph RBD and directory storage with qcow2 do, plain LVM does not. *Live check*: P-PVE-07 (the clone task's log says whether it linked or copied, and how long it took). *Fallback*: a full clone, slower and larger; the worker accepts either and reports which it measured.
- **CONFIRMED** (`QemuServer/Agent.pm`): the agent exec is always sent with `'capture-output' => JSON::true`: the guest agent **buffers the command's output in the guest's memory** until it is read. The launcher in the template must therefore send the runner's output elsewhere (R2.4).
- **CONFIRMED** (`Agent.pm`): `agent/exec` is an ordinary synchronous API call, not a task: there is no task log of it.

### R2.2 The least privilege, by version

Two roles, so that the token cannot destroy or alter its own template:

| Role (the operator's names) | Granted on | 8.x privileges | 9.x privileges |
| --- | --- | --- | --- |
| `RunningManTemplate` | `/vms/<template id>` — the template is **not** a member of the pool | `VM.Clone`, `VM.Audit` | the same |
| `RunningManJobs` | `/pool/<pool>` (propagates to its members) | `VM.Allocate`, `VM.Audit`, `VM.PowerMgmt`, `VM.Monitor`, `Pool.Audit` | `VM.Allocate`, `VM.Audit`, `VM.PowerMgmt`, `VM.GuestAgent.Unrestricted`, `Pool.Audit` |
| `RunningManStorage` | `/storage/<storage of the template's disk>` | `Datastore.AllocateSpace` | the same |
| `RunningManNet` | `/sdn/zones/<zone>/<vnet>` (for a plain bridge: `/sdn/zones/localnetwork/<bridge>`) | `SDN.Use` | the same |

- **CONFIRMED**: every privilege name above exists in `AccessControl.pm` at the revision of its column. **`VM.Monitor` exists in 8.x and not in 9.x; `VM.GuestAgent.*` exists in 9.x and not in 8.x.** The worker reads the version (`GET /version`) and checks for the right one.
- **Not granted, on purpose**: every `VM.Config.*` (CPU, memory, disks and network are the template's; the name and the pool are set by the clone call itself), `VM.Console`, `VM.Snapshot*`, `VM.Migrate`, `VM.Backup`, `Datastore.Allocate`, every `Sys.*`, `SDN.Allocate`, `Pool.Allocate`, `Permissions.Modify`, `User.Modify`. Tags are not used: setting one needs a configuration privilege.
- **CONFIRMED** (`pveum.adoc`): "Separated privileges: The token needs to be given explicit access with ACLs. Its effective permissions are calculated by intersecting user and token permissions. *This is the default* for newly created tokens." A token may carry an `expire` timestamp; "API tokens … cannot" reach "endpoints that provide access to the virtual machine or system console."
- **What `VM.Monitor` adds on 8.x** (CONFIRMED, `Qemu.pm` 8.4.10): the monitor endpoint needs `VM.Monitor`, and "Sys.Modify is required for (sub)commands which are not read-only ('info *' and 'help')". The token has no `Sys.Modify`, so it can read a pool machine's monitor information and nothing more through it.
- **UNVERIFIED — that this set is sufficient and that nothing less is**, on the owner's version. *Live check*: P-PVE-04 (the token's own `GET /access/permissions` shows exactly these and nothing on `/`), P-PVE-06 to P-PVE-12 (each call succeeds), P-PVE-05 (each forbidden call is refused). *Fallback*: add the one privilege a refused call names, record it, and correct this table.

### R2.3 Reaching the API from a worker that is itself a guest

- The worker's machine is on a bridge of the node. It reaches the API at the node's address on that network, port 8006 (**CONFIRMED** as the API's port, `pve-firewall.adoc`: "Web interface: 8006 (TCP, HTTP/1.1 over TLS)"). Nothing is opened on the worker's side: the worker dials out, as it does to the server.
- **CONFIRMED** (`certificate-management.adoc`): a node's API certificate is by default "`/etc/pve/nodes/NODENAME/pve-ssl.pem` … signed by" the cluster's own authority, "`/etc/pve/pve-root-ca.pem`".
- **Decided by the design**: the worker trusts exactly one thing the operator gave it — either that authority's certificate as a file, or the SHA-256 fingerprint of the node's certificate — and checks the name it connects to. There is no "do not verify" setting. A certificate that no longer matches holds the offering with `hypervisor_certificate_changed`; nothing is sent, the token least of all.
- **UNVERIFIED — how often the node's own certificate is renewed** (which would change a pinned fingerprint but not the authority). *Fallback, chosen as the default*: pin the authority's certificate; the fingerprint is offered for a node with a certificate from a public authority.
- **CONFIRMED** (`pveum.adoc`): a token is sent as the header `Authorization: PVEAPIToken=USER@REALM!TOKENID=UUID`.

### R2.4 Getting the one-job configuration into the guest

| Way | Leaves behind | Network path needed between worker and job machine | Verdict |
| --- | --- | --- | --- |
| Cloud-init user-data (`cicustom` snippet, or the generated ISO) | **CONFIRMED** (`qm-cloud-init.adoc`): "generates an ISO image to pass the Cloud-Init data to the VM"; custom files "have to be on a storage that supports snippets"; `qm cloudinit dump` prints them later. The value sits on the hypervisor's storage and in the guest's cloud-init state | none | **Rejected**: stored, and readable later by anyone with the configuration |
| A one-shot disk or ISO, removed before the job starts | the same storage, briefly; needs `VM.Config.Disk`/`CDROM` and `Datastore.AllocateTemplate` | none | **Rejected**: more privilege, and "briefly" is still stored |
| SSH from the worker with a per-clone host key | a key pair to manage; the value crosses in a session | **yes** — the job machine must be reachable from the worker, and so the worker's network from the job | **Rejected**: it builds the very path the brief forbids |
| The guest calls back to the worker with a one-time token | a listening port on the worker | **yes**, the other way | **Rejected**, for the same reason; and the worker has never listened on anything |
| **QEMU guest agent `guest-exec` with `input-data`, through the Proxmox API** | nothing in the machine's configuration; nothing on storage; no task log (R2.1). The guest's memory holds it while the runner runs, as a container's environment does today | **none**: the channel is the hypervisor's virtio-serial device | **Chosen** |

The command is fixed and carries no secret: `["/usr/local/bin/rm-run-once"]`, a script the operator's template build puts in the template. It reads the configuration from standard input, exports it, and `exec`s the runner with its output sent to the guest's journal (so the agent's capture buffer stays empty). The guest agent's process is then the runner: `exec-status` gives "still running", or the runner's exit code.

- **UNVERIFIED — that the hypervisor writes nothing of `input-data` anywhere**: the API's access log records request lines, and a `POST` body is not part of a request line, but this was reasoned and not read. *Live check*: P-PVE-13 (a marker as `input-data`; then search the node's journal, `/var/log/pveproxy/`, `/var/log/pve/tasks/` and the machine's configuration file for it — the one step of the proof that needs the owner's own shell on the node, read-only). *Fallback*: none that keeps the rules. Every other channel in the table either stores the value or needs a network path between the worker and the job. If the marker is found in a log at the node, **the Proxmox method is not built** until a channel that is not logged exists; the design says so instead of pretending.
- **UNVERIFIED — that the guest agent in the chosen guest image permits `guest-exec`** (some distributions ship it with commands blocked). *Live check*: P-PVE-10. *Fallback*: the template build enables it explicitly.
- A JIT configuration is a few kilobytes of base64; the limit is 64 KiB (**CONFIRMED**, 9.x). The size on 8.x was not read: **UNVERIFIED**, P-PVE-11 sends a real-sized value.

### R2.5 Network isolation for the job machine

What must be true: from inside a job machine, no connection — a refusal included — to the node's addresses (8006, 22, 3128 and the rest), to the worker's machine, to any other guest, to the owner's LAN, or to another job machine; and the internet reachable.

- **CONFIRMED** (`pvesdn.adoc`): a **Simple** zone "will create an isolated VNet bridge. This bridge is not linked to a physical interface, and VM traffic is only local on each the node. It can be used in NAT or routed setups." A VNet has "**Isolate Ports**: Sets the isolated flag for all guest ports of this interface, but not for the interface itself. This means guests can only send traffic to non-isolated bridge-ports, which is the bridge itself." (in both 8.4 and 9.x documentation). DHCP for a zone exists from 8.1 through `dnsmasq`, "currently opt-in" and needing `apt install dnsmasq` on the node; IPAM with DHCP is called "tech preview" in the 9.x text.
- **CONFIRMED** (`pvesdn.adoc`): "SNAT does not protect guests from incoming connections, use the firewall".
- So, with a Simple zone and SNAT, **the node is the job machine's router**, and the node's own services answer on the gateway address unless the node's firewall drops them. That is the part the operator must set up and the proof must measure: rules that drop, from the VNet's subnet, everything to the node itself except DHCP and DNS if the node serves them, and everything forwarded to private address ranges. A `REJECT` is not enough: a refusal counts as reached.
- **UNVERIFIED — the exact rules that achieve it on the owner's node**, with which firewall (the classic one or the nftables one). *Live check*: P-PVE-14 measures the outcome, whatever the rules. *Fallback*: if isolation from the LAN cannot be shown, the offering is still usable for the owner's own trusted repositories with the finding shown as reached — the owner's ruling of 2026-12-25 for containers applies in the same way.
- **There is no outgoing allow list in this method** unless the operator builds one (an egress proxy or firewall rules by address). The design does not claim one. The dashboard says "Outgoing: not limited by this method".
- **What the product does to the hypervisor**: only the calls of R2.1, with the token. It creates no bridge, zone, rule, pool, role, token or template.

### R2.6 Time and memory

- **UNVERIFIED, indicative only**: a linked clone is "nearly instantaneous" (CONFIRMED wording); a small cloud image typically reaches a running guest agent in some tens of seconds on modest hardware. No published figure was read; none is promised. *Live check*: P-PVE-07 to P-PVE-09 record clone, start-to-agent and destroy times three times each.
- **CONFIRMED** (`qm.adoc`): a ballooning device is added by default and automatic ballooning acts when the node's memory use passes a target ("defaults to 80%"). **Decided by the design**: capacity is counted from the template's full configured memory, never from what ballooning or page sharing might give back.
- The worker cannot measure the node's free memory: that needs `Sys.Audit` on the node, which the token does not have. R5 says what follows.

### R2.7 Cleanup after a crash

- What the worker made is: a machine **in the pool**, whose **id is in the range the operator gave the worker**, whose **name** is `rm-<host mark>-<runner id>`, **and** which matches a record (the worker's journal, and the server's runner record through reconciliation). The pool is the wall — the token sees nothing else — and the record is the rule. A name alone is never enough, as today.
- At start, after a wake, and when contact returns, the worker lists the pool and reports each such machine as it reports containers; the server answers which to remove (`cleanup`), exactly as for containers. A machine in the pool that matches no record and is older than ten minutes is reported as a **leftover** and removed only if its name carries this host's mark; otherwise it is shown and left.
- A machine is stopped, then destroyed with its disks. A destroy that the node refuses is retried with a growing delay and shown; the slot it holds stays held.
- **UNVERIFIED — that a destroyed linked clone frees its space at once on the owner's storage.** *Live check*: P-PVE-12.

### R2.8 The template

Built **by the operator**, with a script this feature documents (`docs/` and [quickstart.md](./quickstart.md)), run on the node by a person with the rights to do so. Running Man never builds or changes a template. The script: downloads a named cloud image and checks its digest; creates a machine with the guest agent enabled, two cores, memory as the owner chooses, a disk on linked-clone-capable storage, one network device on the isolated VNet; installs, by `virt-customize` or a first boot, the container engine, the Actions runner at a pinned version with its digest checked, the user `runner` in the `docker` group, and `/usr/local/bin/rm-run-once`; removes SSH host keys and machine identity; converts it to a template. Rebuilding is running the script again with a new id and pointing the worker at it; the old template is deleted when no clone refers to it. **The operator owns updates** of the guest's operating system, engine and runner; `check` shows the template's age and the runner version measured inside a probe machine, and warns when GitHub's minimum runner version (which the server already knows of) is newer.

## R3 — What is measured inside, for either method

One probe instance per `check` (never per launch), made and removed as a job's would be:

| Measurement | How | Why |
| --- | --- | --- |
| operating system, architecture | `uname -s`, `uname -m` inside | the offering is this, not a label |
| the runner program's architecture | its ELF header, with the probe script of `worker/docker.ts` | an emulated runner is refused |
| a kernel of its own | the boot id and kernel release inside differ from the host's (sbx on Linux); on a Mac and on Proxmox the host has no Linux kernel of its own to compare, and the fact of a guest is the method's | "own kernel" is shown as measured only where it was |
| an engine inside, usable by the job's user | `docker info` and `docker run` of an image built `FROM scratch` inside, as the runner's user | the kind's whole point; **required**, or the offering is held with `inner_engine_missing` |
| the engine inside is not the host's | the engine id inside differs from the host engine's id (where the host has one) | the hard rule, measured |
| nothing of the host is mounted | the mount table inside holds no host path, no socket | |
| the host | TCP connections to each of the host's own addresses | a refusal counts as reached |
| the hypervisor (Proxmox) | to the node's address, ports 8006 and 22, and to the job network's gateway | |
| the local network | to the host's default gateway and one other address the operator may name | |
| another job | to a second probe instance | the finding of 2026-12-25, now measured for this kind |
| the internet (the control) | to `github.com:443` | without it, silence elsewhere proves nothing |
| the allow list (sbx) | to a name not on the list | "limited" is shown only where a refusal was measured |

Each result is `reached`, `not_reached` or `not_measured`, with what was seen in words, judged by the same rule as `shared/isolation.ts` (`classifyConnect`): only silence, or the network saying there is no route, is `not_reached`.

**A caution specific to a method with a proxy in the path (sbx).** "A refused connection counts as reached" rests on the refusal coming from the peer. Where all outgoing TCP passes through a policy proxy on the host, a blocked destination may be answered **by the proxy** with a refusal. **UNVERIFIED** which it is. *Live check*: P-SBX-11 begins with a baseline to an address nothing answers on. *Design*: the probe always measures that baseline first; if it is a refusal, refusals prove nothing there, and the host finding is taken from a short-lived listener the worker opens for the probe (the first time a worker listens on anything; for seconds, accepting and closing without reading); what cannot be measured that way is `not_measured`, in those words ([contracts/launch-method.md](./contracts/launch-method.md) §5, decision D15).

## R4 — The alternatives, briefly

| Alternative | Read | Verdict |
| --- | --- | --- |
| **Tart, Linux guests on Apple Silicon** | CONFIRMED (README): "a virtualization toolset to build, run and manage macOS and Linux virtual machines (VMs) on Apple Silicon." Licence and network isolation (Softnet) as 005's research records them | **The Mac's alternative if sbx is ruled out.** A third method, `tart-vm` for Linux, sharing most of 005's worker code. Not designed here: 005 is being revised in parallel |
| **Apple's `container`** | CONFIRMED (README): "create and run Linux containers as lightweight virtual machines on your Mac"; "designed to run on macOS 26 or later" | Each container has its own VM and kernel, but an engine *inside* it was not read to be supported, and it needs a newer macOS than sbx. **Not pursued**; revisit if both sbx and Tart fall |
| **Firecracker / Cloud Hypervisor on bare-metal Linux** | CONFIRMED (README): uses KVM, Apache-2.0, ships a "Jailer process for starting Firecracker in production" | See below |
| **Kata Containers** | README only | A runtime under an engine or Kubernetes: the worker would need a root-configured engine with a second runtime, and the job would still need an engine inside. **Not pursued** |
| **Sysbox** | CONFIRMED (README): Docker-in-Docker "without insecure privileged containers", by user namespaces; root-installed runtime | **Rejected** as this kind: the job shares the host's kernel, so "truly separated" is not met; it cannot be installed into the engine VM of a Mac; and it needs root on the host. Acceptable only as a *different*, weaker offering for trusted repositories on a Linux host whose owner installs it — not proposed |
| **Rootless Docker-in-Docker in an ordinary container** | general knowledge | **Rejected**: it needs `--privileged` or loosened confinement, which the hard rule forbids |

**Is a microVM method the better general answer for bare-metal Linux?** Yes in kind, and **sbx already is one**: on a bare-metal Ubuntu 24.04 host with KVM it is the same method as on the Mac, installed by one package, with the service account in the `kvm` group and no root at run time. Writing a Firecracker method of our own would mean the product owning a guest kernel and root filesystem, tap devices and firewall rules (root), and an allow-list proxy — most of what sbx is. **Decided by the design**: for the mini PCs, sbx if its terms allow; Proxmox is the method for a host that is a *guest* of a Proxmox node (no nested virtualisation needed), and equally for a mini PC the owner chooses to run Proxmox on. If sbx is ruled out by its terms, the bare-metal answer is a fourth method, "a throwaway machine by the host's own KVM", to be designed then (listed as deferred), not Firecracker by default.

## R5 — Capacity

- A host has one maximum, set on that machine, over everything its worker launches; an offering may have a maximum of its own (`OfferingReport.max`, existing). The seam being built makes the host's maximum hold across offerings.
- An engine runner holds **one slot of the host's maximum** and, with sbx, a **memory and CPU reservation on that machine** that an ordinary container does not: the sandbox is created with explicit `--cpus` and `--memory` (default 2 and 4 GiB: the first job is a two-CPU job), and that memory is in addition to the Linux virtual machine a Mac's container engine already holds.
- **By measurement**: `check` adds up what the machine has, what its container engine's virtual machine is limited to (already measured: `engineMemoryLimitBytes`), and `engine maximum × machine memory`, and **warns** when the sum passes three quarters of the machine's memory (sbx's own warning threshold). It refuses nothing: capacity is the owner's decision.
- With Proxmox the memory is the **node's**, not the worker's machine's, and the worker cannot read the node's. The engine maximum there is purely the owner's number, default 1. A start that the node refuses for memory holds the offering with what the node said.
- The engine offering's maximum **defaults to 0** on every host: nothing is offered until the owner sets it on the machine.

## R6 — What the server learns

The method's name (it is part of the offering), the measurements of R3 as short key/value text, a hold reason and its fix, and the instance's opaque id as it learns a container's id today. Never: the node's address, the token or its id, the pool's name, the template's id, a Docker account, the allow list's content beyond a count. The measurements pass through the existing redaction guard (`redactMeasured`), and the instance id and hold text through `scrubText`, which gains the pattern of a Proxmox token.

## R7 — Ownership

Unchanged in principle: Running Man changes a thing only if it matches a record. For a sandbox: the name `rm-<host mark>-<runner id>` **and** a journal or server record of that runner. For a Proxmox machine: R2.7. Removing a host (009) removes its sandboxes and machines by the same rule, and deletes the local token file; it never deletes the pool, the template, the role or the token at the node — the operator made those.

## R8 — Increments

| Increment | What | Gate |
| --- | --- | --- |
| **A** | The two proofs, run live with the owner's consent. No product code | the owner's go for each list of changes |
| **B** | `sbx-sandbox` on the Mac, on the launch-method seam: [tasks.md](./tasks.md) | reported cleared; P-SBX-18, 19 and 23 first; the seam merged |
| **C** | `proxmox-vm` | its proof, not yet run |
| **D** | Polish: the template's age and runner-version warning, the allow list edited from the machine, evidence export, deferred items | — |

## R9 — Deferred, to be filed as issues (never as inline notes)

1. An outgoing allow list for the Proxmox method (an egress proxy the operator runs, or rules by address).
2. Extra labels on engine runners (a shared label across hosts for this kind).
3. A Linux-guest Tart method for a Mac, if sbx is ruled out.
4. "A throwaway machine by the host's own KVM" for bare-metal Linux, if sbx is ruled out.
5. Image caching between jobs (a registry mirror for sbx is documented by Docker; a cache disk for Proxmox).
6. Per-job CPU and memory chosen by label.
7. Serving a public repository with this kind (issue #26): what else it needs is in [plan.md](./plan.md) "Towards untrusted code".
8. A second node, or a cluster: the clone's `target` parameter and shared storage.
9. `scrubText` for other hypervisors' credentials when a method needs one.

## R10 — What is unverified, in one place

**Reported** means: reported by the operator on 2026-12-29, not verified by us ([evidence/proof-sbx-mac.md](./evidence/proof-sbx-mac.md)). It is not "confirmed".

| # | Unverified | Settled by | Now | If otherwise |
| --- | --- | --- | --- | --- |
| U1 | The terms allow unattended CI use of sbx on several machines | P-SBX-01 (the owner's reading) | **Reported: accepted "for now", until there are paying customers.** A condition, not a clearance: spec.md "Standing constraint" | sbx not built; Tart Linux guests on the Mac, Proxmox or R9.4 on Linux |
| U2 | `sbx exec -i` carries a pipe to the command | P-SBX-08 | Reported: yes, intact at 4096 characters | — |
| U3 | The channel is not logged | P-SBX-13 | Reported: every count 0 (binary files outside the sbx folders were skipped by the wider search) | — |
| U4 | The daemon serves a service account with no login session | P-SBX-06 | Reported: yes on macOS under launchd, by full path only. **Linux: open** | Linux: held |
| U5 | A sandbox on Apple Silicon is native arm64 | P-SBX-07 | Reported: `aarch64`, 4 KB pages | — |
| U6 | A job's `docker build`/`run` works inside as the runner's user | P-SBX-10 | Reported: passed | — |
| U7 | Host, LAN and other sandboxes are not reached | P-SBX-11 | Reported: no data crossed. **Not by connecting**: R11.3 | shown as reached; owner decides |
| U8 | A process outlives its exec session | P-SBX-12 | Reported: yes with `run -d`; **no** in a `create`d sandbox (stopped after about 32 s). Not tried with a real worker and job | the job is recorded as interrupted |
| U9 | Sign-in lasts | P-SBX-14 | **Open**: read on or after 2027-01-05 | held with one command to fix |
| U10 | Behaviour on sleep | P-SBX-16 | **Open: blocked** by the owner's choice | interrupted, either way |
| U11 | Start time and footprint of sbx | P-SBX-07, P-SBX-15 | Reported: R11.6 | — |
| U12 | The privilege set of R2.2 is sufficient and minimal on the owner's version | P-PVE-04 to P-PVE-12 | Open | table corrected |
| U13 | Linked clones on the owner's storage; times | P-PVE-07 to P-PVE-09 | Open | full clone; figures recorded |
| U14 | `input-data` is not logged at the node | P-PVE-13 | Open | Proxmox method not built |
| U15 | The guest agent allows exec; the size limit on 8.x | P-PVE-10, P-PVE-11 | Open | template build enables it |
| U16 | The isolated network isolates, by the operator's rules | P-PVE-14 | Open | shown as reached; owner decides |
| U17 | Disk is freed on destroy | P-PVE-12 | Open | shown; a storage-level cleanup is the operator's |
| U18 | The runner accepts its configuration from the environment at all | inherited from 002; P-SBX-09, P-PVE-11 | Reported for sbx: a real job ran | — |
| U19 | The built-in `shell` sandbox is given no SSH agent socket when forwarding is off; and whether it is given one when on | **P-SBX-18** | **Open — a gate** | on with the setting off: sbx not used |
| U20 | No credential is injected into a job's requests when none is stored for all sandboxes | **P-SBX-19** | **Open — a gate** | sbx not used on a machine that stores one |
| U21 | A sandbox made with no folder can be kept detached | P-SBX-20 | Open | the empty folder stays |
| U22 | `*.actions.githubusercontent.com` is accepted and matches; whether a wildcard inside a label is | P-SBX-21 | Open | every name listed singly |
| U23 | `template save`, and a start from it with no pull | P-SBX-22 | Open | the stock image and a download per job |
| U24 | The probe by data works as specified (the control arrives through `host.docker.internal`) | **P-SBX-23** | **Open — a gate** | findings read "not measured" and the offering is held |
| U25 | A real job outlives a real worker's restart | B's acceptance run | Open | interrupted |
| U26 | Two jobs at once, under load, stay apart and within the reported memory | B's acceptance run | Open | the maximum stays 1 |
| U27 | Anything at all on a bare-metal Linux host | the same checklist, there | Open | the method is not offered on Linux |

## R11 — What the Mac proof's report changed

Everything in this section is **reported by the operator, not verified by us**, except where it says "read" (Docker's documentation source, `docker/docs` `5103ce13`).

### R11.1 Making the sandbox

- A sandbox made by `sbx create` stopped about 32 s after its last session and killed its background process. One made by `sbx run -d` was still running, with its process, after 2 minutes idle; a process also survived `kill -9` of its `sbx exec` client. **So: `run -d`, always.** What R1.4 took from the documentation (`create` then `exec`) is withdrawn.
- `sbx run -d` with no path mounts the current folder read-write. **So: an empty folder made for that runner** ([contracts/sbx-method.md](./contracts/sbx-method.md) §5 step 1). Whether `create` with no path followed by `run -d --name` gives a detached sandbox with no folder is not known (P-SBX-20).
- Files persist between jobs in one sandbox (a third run failed on what the second left). **So: one sandbox per runner, never reused** — which the design already required for separation, and now also for correctness.
- Plain `sbx` is not found under launchd; `/opt/homebrew/bin/sbx` is. **So: an absolute path recorded at setup.**

### R11.2 Outcome

The pipeline exited 0 when the runner was refused by GitHub and when a job failed. **So: no outcome from an exit code**, for the runner or the job. Whether the runner has ended is the client returning, confirmed by no `Runner.Listener` process inside; how it ended is the server's record and GitHub's.

### R11.3 Separation

- Every TCP connection by address appears to open in about 2 ms, even to `192.0.2.1`: the tool answers it. The baseline this design put first (R3) did its job: **connect-based findings are void on this method.**
- By data: the Mac's SSH, the gateway's web page and a listener in a second sandbox returned nothing; the Mac's own listener heard only the control. Through the proxy a blocked host is a 403; a name not allowed does not resolve.
- So the probe is by data ([contracts/launch-method.md](./contracts/launch-method.md) §5.2). The route for the control is read, not reported: the tool's proxy translates `host.docker.internal` to the host's loopback, and only for a port allowed as `localhost:<port>`. That gives a control the worker can open and close for one probe sandbox — and a clean negative: the same request before the rule, and from the other probe.
- **What cannot be measured by the product**: the gateway and other machines on the owner's network. Nothing of ours listens there. They read "not measured"; the hand-run row P-SBX-11 is the only evidence.

### R11.4 The owner's SSH agent — a security finding

- Reported: `ssh.agentForwardingEnabled` was **true** on a fresh install.
- Read, `sandboxes-cli/configuration/settings.md`: the setting is a boolean, default true; "Set this to `false` when sandboxes should not be able to request signatures from your host SSH agent"; `sbx settings set ssh.agentForwardingEnabled false` then `sbx daemon restart`; "Restarting the daemon applies the change to existing forwarders."
- Read, `sandboxes-cli/workflows/git.md`: "SSH agent forwarding is enabled by default. V3 kits must also request `ssh-agent@1` for the phase where they need it. Without that request, no agent socket is forwarded to a v3 sandbox." And: "When `SSH_AUTH_SOCK` is set, Docker Sandboxes uses the value from the client that creates, starts, or joins each sandbox. It forwards that agent into the sandbox and sets `SSH_AUTH_SOCK` there." A setting `ssh.agentSocketPath` fixes one socket for every sandbox.
- Read, `sandboxes/security/isolation.md`: "Private keys stay on the host", and "A sandbox receives no SSH agent when forwarding is disabled, the configuration is unavailable, or the selected socket can't be used."
- Read, the CLI reference for `create` and `run`: **no flag turns it off for one sandbox.**
- **Not stated anywhere read**: whether the built-in `shell` agent is a "v3 kit", and whether it asks for the agent. So whether a `shell` sandbox gets the socket by default is **unknown**.
- **What a job could do with it**: not read keys, but have the owner's agent sign — authenticate as the owner to any SSH server the sandbox can reach, and `github.com` is on every job's allow list (over 443; whether SSH to it is passed is one more thing unknown). That is the owner's push access lent to a job.
- **Concluded**: three lines, each sufficient alone if it holds, none assumed to. (1) The offering is held until the installation's setting is false and `ssh.agentSocketPath` is empty — the one control the documentation states outright. (2) The worker starts every `sbx` client with `SSH_AUTH_SOCK` removed — the documented source of the socket; a launchd service normally has the variable set on macOS, so this is not hypothetical. (3) Every check looks inside a probe for the variable and for any socket. And P-SBX-18 tries all four combinations by hand before a job is served.

### R11.5 Placeholders and stored credentials

- Reported: sandboxes carry a token-shaped `GH_TOKEN` that is a placeholder, not the owner's token.
- Read, the credentials pages: the tool keeps credentials on the host; a sandbox gets placeholders; the proxy puts the real value in on the way out for matching hosts. "Service secrets apply globally by default. Use --sandbox to scope a secret to one sandbox." `sbx secret ls` has `--global`.
- **So the placeholder is harmless and the stored credential is not**: a job in a sandbox, sending the placeholder to the matching host, would have it replaced by the owner's. Held while any global secret exists (P-SBX-19 confirms the empty case). The launcher unsets `GH_TOKEN` and `GITHUB_TOKEN` so the runner and the job's tools do not present a placeholder — tidiness; a job can read the placeholder's shape from any sandbox.

### R11.6 Hosts, image, sizes

- **Hosts a job needed**: `github.com`; `release-assets.` and `objects.githubusercontent.com` (the runner's download); six names under `actions.githubusercontent.com`, two of them regional (`pipelinesghubeus24`, `run-actions-2-azure-eastus`); `productionresultssa<n>.blob.core.windows.net` — number 4 seen, 0 to 19 allowed. The first registration was "Forbidden" from a host not yet allowed. With log storage blocked **the job passed and its log was lost**.
- Read, the rule syntax: `*.example.com` is one subdomain level, `**.example.com` any depth; a wildcard inside a label is not described. So the regional names fold into `*.actions.githubusercontent.com` (P-SBX-21 to confirm) and the numbered ones do not fold, short of `*.blob.core.windows.net`.
- **The image has no ICU**; the runner aborts without `DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1`. It also has no `mount`.
- **Sizes**: host memory about 230 MB with no sandbox, 1006 MB with one, 1792 MB with two — about 0.8 GB per idle sandbox, with a 4020060 kB limit inside. Image 978 MB; a sandbox with the runner about 320 MB. Create 1.84, 1.83, 1.88 s (15.5 s the first time, with the download); remove 0.30, 0.26, 0.27 s; exec 0.24 s.
- **Capacity guidance**: reserve the full limit per sandbox (4 GiB), not the idle figure: a build fills it. On the 36 GB Mac with another engine limited to 23.6 GiB, two engine runners reserve 8 GiB and leave about 4 GB for macOS: `check` warns at that. The owner's number decides.
- **`ready()`**: still used. At two seconds it needs no longer ticket; what it buys is unchanged — no registration at GitHub for a sandbox that could not be made.

### R11.7 The verdict, and what it does not cover

Reported verdict: build, subject to P-SBX-14 and the untested sleep case. The design adds U19, U20 and U24 as gates before any job is served, and lists U21 to U27 as open.
