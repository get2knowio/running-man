# Quickstart: Validating Engine Runners

Three kinds of check, kept apart: **live proofs** before anything is built (section A — the only part that can be run today), **automated** checks once a method exists (section B), and **live acceptance** of each method (section D). Section C is what the operator prepares; it is guidance to read, and Running Man runs none of it.

## A. Increment A — the proofs — **LIVE VALIDATION PENDING**

No product code is involved. Each proof is a checklist with its own list of what it installs or changes, its own cleanup and its own verdict.

| Proof | Where it runs | Time | File |
| --- | --- | --- | --- |
| Docker Sandboxes as a method | the Apple Silicon Mac | about 75 minutes, plus one look a week later | [evidence/proof-sbx-mac.md](./evidence/proof-sbx-mac.md) |
| A throwaway Proxmox machine as a method | the Proxmox node (the owner) and the lab's Linux host | about 2 hours, half of it the owner's preparation | [evidence/proof-proxmox-lab.md](./evidence/proof-proxmox-lab.md) |

Order: P-SBX-01 (the owner reads the terms) can be done at any time and decides whether the rest of the Mac proof is worth running. The two proofs do not depend on each other.

Rules for whoever runs them: [evidence/README.md](./evidence/README.md) "When a run is made".

## B. Automated (no tool, no hypervisor, no second machine) — *simulated*, once a method is built

```sh
bun tsc --noEmit
bun test shared/offerings.test.ts shared/labels.test.ts     # the engine label shape; no ordinary request matches an engine runner
bun test shared/separation.test.ts                           # findings; the baseline rule
bun test worker/methods                                      # sbx against recorded transcripts; Proxmox against an in-memory node
bun test tests/integration/engine.test.ts                    # hold, never fall back; cleanup by record; interrupted on wake
bun test tests/integration/docs.test.ts
bun scripts/scan-evidence.ts specs/*/evidence
```

What these show: the worker issues exactly the commands and requests of the contracts, never puts the configuration in an argument, removes only what matches a record, and holds with the right reason. What they do not show: anything about `sbx` or Proxmox themselves.

## C. What the operator prepares

### C.1 For `sbx-sandbox` (a Mac, or a Linux machine that is not a guest)

As the account the worker runs as:

```sh
# macOS
brew trust docker/tap && brew install docker/tap/sbx
# Ubuntu 24.04 or later, bare metal, as an administrator:
#   curl -fsSL https://get.docker.com | sudo REPO_ONLY=1 sh && sudo apt install docker-sbx
#   sudo usermod -aG kvm <the worker's account>

sbx login                                   # or: a token of Read scope on standard input, with --username and --password-stdin
sbx policy init deny-all
sbx settings set ssh.agentForwardingEnabled false
sbx settings set telemetry.disabled true    # optional
sbx daemon restart
```

Turning agent forwarding off is **required**: the offering is held while it is on, because a job must not be able to use your SSH agent. It also stops your own sandboxes on this account from using it. Keep no credential stored for all sandboxes (`sbx secret ls --global` lists nothing).

Then, once increment B exists: `running-man-worker engine sbx enable` (records the absolute path of `sbx` from your shell; a login service's path does not include Homebrew's), and `running-man-worker engine sbx template` (builds the runner template: the Actions runner at the version and digest the release pins, inside a sandbox of the stock image, saved under a name of Running Man's). An operator who needs ICU or other tools builds a template of their own and names it in `engine-sbx.json`.

Then `running-man-worker limit --offering linux/arm64/sbx-sandbox 1` and `running-man-worker check`.

**Before any of it**: Docker's terms are accepted by the owner "for now", until there are paying customers. Read them again before any commercial or multi-tenant use ([spec.md](./spec.md) "Standing constraint").

### C.2 For `proxmox-vm` (a host that is a guest of a Proxmox node)

On the node, as an administrator. These follow Proxmox's own documentation; **read each before running it, and check it against `pveum help` and `qm help` on your version** — they have not been run by this project, and P-PVE-01 exists to correct them.

```sh
# The pool, the user, the roles (8.x shown; on 9.x replace VM.Monitor with VM.GuestAgent.Unrestricted)
pveum pool add runningman
pveum user add runningman@pve
pveum role add RunningManTemplate -privs "VM.Clone VM.Audit"
pveum role add RunningManJobs     -privs "VM.Allocate VM.Audit VM.PowerMgmt VM.Monitor Pool.Audit"
pveum role add RunningManStorage  -privs "Datastore.AllocateSpace"
pveum role add RunningManNet      -privs "SDN.Use"

# The token: privilege separation on, with an expiry (seconds since 1970)
pveum user token add runningman@pve worker -privsep 1 -expire <timestamp>

# The same four grants, to the user and to the token (a separated token has the intersection)
for WHO in "-user runningman@pve" "-token runningman@pve!worker"; do
  pveum acl modify /vms/<template id>            $WHO -role RunningManTemplate
  pveum acl modify /pool/runningman              $WHO -role RunningManJobs
  pveum acl modify /storage/<storage>            $WHO -role RunningManStorage
  pveum acl modify /sdn/zones/<zone>/<vnet>      $WHO -role RunningManNet
done
pveum user token permissions runningman@pve worker     # read it back: four paths, nothing else
```

The job network (a Simple SDN zone with a VNet, a subnet with SNAT and DHCP, Isolate Ports on) and the rules that drop traffic from it to the node and to private ranges are made in the node's own interface, following Proxmox's SDN and firewall chapters. What they achieve is measured by `check`; this guide does not prescribe the rules.

The template, in outline (the documented script does these, and is the operator's to run):

1. Download a cloud image; check its digest against the publisher's.
2. `qm create <id>` with the guest agent enabled, 2 cores, memory as wanted, one network device on the job network; import the image as its disk on linked-clone-capable storage.
3. First boot with a cloud-init drive holding **no secret**: install `qemu-guest-agent`, a container engine, the Actions runner (pinned, digest checked) under `/home/runner/actions-runner`; create `runner` in the engine's group; write the two scripts below; remove SSH host keys and the machine id; power off.
4. Remove the cloud-init drive. `qm template <id>`. Keep it **out of** the pool.

`/usr/local/bin/rm-run-once` (mode `0755`, owned by root), in full:

```sh
#!/bin/sh
# Reads the one-job configuration from standard input and becomes the runner.
IFS= read -r ACTIONS_RUNNER_INPUT_JITCONFIG || exit 64
export ACTIONS_RUNNER_INPUT_JITCONFIG
exec systemd-cat -t rm-runner runuser -u runner -- /home/runner/actions-runner/run.sh
```

Then on the worker's machine: copy the node's `/etc/pve/pve-root-ca.pem` there; once increment C exists, `running-man-worker engine proxmox enable` (it asks for the token at a prompt and never echoes it), the per-offering limit command for `linux/x64/proxmox-vm`, and `running-man-worker check`.

## D. Live acceptance of a method — **LIVE VALIDATION PENDING**; the reports are written when increments B and C are planned

What each will cover, so that nothing is forgotten:

1. The first job, three times, on an engine runner (SC-001); an ordinary job never on one; an engine job never in a container (SC-004).
2. Twenty jobs — passed, failed, cancelled: nothing left (SC-002).
3. Worker killed mid-job; host restarted; the Mac slept: accounted for within two minutes; "interrupted" (SC-003, SC-008).
4. The search for a real job's configuration, everywhere (SC-005).
5. Each finding on the dashboard against the same attempt from a job (SC-006).
6. Each hold that can be produced safely, and its lifting (SC-007).
7. Added start time, published (SC-009).
8. The token read back; forbidden calls refused (SC-010).
9. Upgrade from 0.8.3; old worker with new server; new worker with old server (SC-011).
10. Nothing of the hypervisor in the server's data or an export (SC-012).

## E. Spot checks, once built

```sh
# No inline deferred-work marker in what this feature adds
grep -rnE "\b(TO""DO|FIX""ME)\b" worker/methods shared/separation.ts || echo clean

# The one-job configuration is never an argument: the tests' recorded argv hold none
bun test worker/methods --test-name-pattern "argv"

# The server gained no client of an engine or a hypervisor
bun test tests/integration --test-name-pattern "outgoing requests"
```

## Status

Design only. Section A: the Mac half was run by another session and is recorded as reported by the operator, not verified by us; the lab half has not been run. Sections B, D and E describe checks of code that does not exist.
