# Proof, increment A: A Throwaway Proxmox Machine on the Lab

> **Summary: NOT RUN.** Every row reads **LIVE VALIDATION PENDING**. Verdict (build the `proxmox-vm` method: yes / no / yes with changes): **PENDING**.

**Purpose**: settle, before any code, whether a worker that is itself a guest of a Proxmox node can clone a template, hand a runner its one-job configuration through the guest agent, and destroy the machine — with a token that can do nothing else. **Written for** the owner (Part 0 and Part 3, on the node) and for a session with a shell on the lab's Linux host, acting with the owner's consent (Parts 1 and 2).

**Time**: Part 0, the owner on the node: 45 to 60 minutes, most of it the template. Parts 1 and 2: about 45 minutes. Part 3 and Cleanup: 15 minutes.

Status values: `PASSED` · `FAILED` · `BLOCKED` (give the reason) · `PENDING`. A **Gate** row that fails ends the run: go to Cleanup. A **Finding** row records a fact.

## What this will install or change — read to the owner first, get a yes for each

**On the Proxmox node — done by the owner, as an administrator, not by the session:**

| # | Change | Risk to other guests | Undone by Cleanup |
| --- | --- | --- | --- |
| N1 | **A job network**: either (a) an isolated network with DHCP that the owner already has and names, or (b) a new Simple SDN zone `rmproof` with one VNet, a subnet with SNAT, DHCP and Isolate Ports. (b) needs the SDN change **applied**, which reloads the node's network configuration, and needs the package **`dnsmasq` installed on the node** (Proxmox's documented requirement for SDN DHCP) | (b): applying SDN touches the node's networking; Proxmox applies it without restarting guests, but **the owner decides and does it**. (a): none | (b): the zone, VNet and subnet are deleted and SDN applied again; `dnsmasq` stays unless the owner removes it |
| N2 | **A template machine**, id chosen by the owner (say 9000): a downloaded cloud image (about 0.5 GB), a disk of 10 GB, 2 cores, 4 GiB, one network device on N1. Built by booting it once with a cloud-init drive that holds **no secret** (it installs the guest agent, a container engine and the Actions runner, and writes two small scripts), then the drive is removed and the machine made a template | None: a new machine. It uses about 3 GB of storage and downloads from the internet once | deleted |
| N3 | **A pool** `rmproof`, empty | None | deleted |
| N4 | **A user** `rmproof@pve` with no rights of its own; **four roles** `RMProofTemplate`, `RMProofJobs`, `RMProofStorage`, `RMProofNet`; **ACLs** on `/vms/<template>`, `/pool/rmproof`, `/storage/<storage>`, the VNet's path | None: nothing existing is granted or changed | all deleted |
| N5 | **A token** `rmproof@pve!proof`, privilege separation on, expiring in 7 days, with the same ACLs | None | deleted |
| N6 | **No firewall change in the first pass.** Separation is measured with the node as it is (P-PVE-14). A second pass, only if the owner wants it: rules that drop traffic from the job network to the node and to private ranges. **Turning the Proxmox firewall on where it is off changes how the whole node is reached; this proof never asks for that** | First pass: none. Second pass: the owner's own rules, scoped to the job network | the owner removes their rules |
| N7 | **Read-only searches of the node's logs** for a marker (P-PVE-13), as root | None | — |

**On the lab's Linux host (the worker's machine) — by the session:**

| # | Change | Undone by Cleanup |
| --- | --- | --- |
| H1 | A scratch directory `~/rmproof` (mode `0700`) holding: the node's certificate authority file; the token in a file of mode `0600`, typed in by the owner; small text outputs | deleted, the token file first |
| H2 | HTTPS requests to the node's API with that token. **Nothing is installed.** `curl` and `python3` are used if present; if either is missing, stop and ask | — |
| H3 | Up to **three machines at a time** cloned into pool `rmproof`, ids only inside the range the owner gives (say 9100–9109), named `rmproof-…`; each stopped and destroyed in the row that made it | yes, and Cleanup checks |

**At GitHub, in a scratch private repository the owner names**: one workflow file, one or two runs, one or two one-job runner registrations (P-PVE-11).

**This run does not**: use an administrator's credential from the session; start, stop, change, migrate, snapshot or delete any machine outside pool `rmproof` and the id range; change the worker's own machine's configuration at the node; touch the running Running Man worker or its runners; enable nested virtualisation; install anything on the lab host.

**Guard rails for every request the session sends**: the id is inside the range; before any stop or delete, `status/current` was read and the name begins `rmproof-`; the template's id is used only in the clone call. **Stop and ask** at the first response that is not what the row expects.

## What was tested

| Item | Value |
| --- | --- |
| Date(s) | PENDING |
| Carried out by | PENDING |
| Proxmox version (`GET /version`), and the kernel of the node | PENDING |
| Node hardware **as the node reports it** (processor, memory) | PENDING |
| Storage type of the template's disk | PENDING |
| Job network: (a) existing, or (b) the SDN zone; firewall on the node on or off | PENDING |
| Guest image of the template; container engine and runner versions in it | PENDING |
| The lab host: where it sits relative to the node (a guest of it), as measured (`systemd-detect-virt`) | PENDING |
| Scratch repository | `<owner-1>/<repo-1>` |

## Part 0 — the owner, on the node

The commands are given in [quickstart.md](../quickstart.md) section C, as text to read before running. In short:

1. N1: name the existing network, or create the zone, VNet and subnet and apply.
2. N2: download the cloud image and check its digest against the publisher's; create the machine with `agent enabled=1`; attach a cloud-init drive whose user-data installs `qemu-guest-agent`, a container engine and the runner, creates the user `runner` in the engine's group, and writes `/usr/local/bin/rm-run-once` and `/usr/local/bin/rm-probe`; boot it once; wait for it to power off; **remove the cloud-init drive**; convert to a template. **Do not put the template in the pool.**
3. N3 to N5: create the pool, user, roles, ACLs and token. The roles for 8.x and 9.x differ in one privilege: `VM.Monitor` on 8.x, `VM.GuestAgent.Unrestricted` on 9.x.
4. Copy `/etc/pve/pve-root-ca.pem` to the lab host as `~/rmproof/ca.pem`. On the lab host, type the token into `~/rmproof/token` (`umask 077; cat > ~/rmproof/token`, paste, Ctrl-D) in the form `rmproof@pve!proof=<secret>`. Never paste it into a chat or this file.

| Id | Record | Pass rule | Class | Status |
| --- | --- | --- | --- | --- |
| P-PVE-01 | The time Part 0 took, step by step; anything that had to be done differently from the guide | Recorded | Finding (how heavy is the setup) | **LIVE VALIDATION PENDING** |
| P-PVE-02 | `pveum user token permissions rmproof@pve proof` on the node | Exactly the four paths, exactly the documented privileges | Required | **LIVE VALIDATION PENDING** |

## Part 1 — from the lab host: reach, trust, privileges

Set once, in the shell, never echoed: `cd ~/rmproof; N=https://<node address>:8006/api2/json; NODE=<node name>; T=<template id>; P=rmproof; api() { curl -sS --cacert ca.pem -H "Authorization: PVEAPIToken=$(cat token)" "$@"; }`. Addresses are not written into this file.

| Id | Do | Record | Pass rule | Class | Status |
| --- | --- | --- | --- | --- | --- |
| P-PVE-03 | `curl -sS --cacert ca.pem -o /dev/null -w '%{http_code} %{ssl_verify_result}\n' $N/version` and the same **without** `--cacert` | Both lines. How the lab host reaches the node (same bridge, routed) — in words | With the authority file: verified (`0`) and a 401 or 200. Without: a verification failure — which shows the pin is doing the work | **Gate** | **LIVE VALIDATION PENDING** |
| P-PVE-04 | `api $N/version`; `api $N/access/permissions` | The version. The permissions object in full (paths and privilege names only — no secret is in it) | Paths: `/vms/<T>`, `/pool/rmproof`, the storage, the VNet — and no other. Privileges: the documented set for that version | **Gate** | **LIVE VALIDATION PENDING** |
| P-PVE-05 | Each must be **refused**, and each is harmless even if it is not: `api $N/nodes/$NODE/qemu` (the list must not contain the lab host's own machine or any machine outside the pool but the template); `api $N/nodes/$NODE/qemu/<the lab host's own id>/status/current`; `api -X POST $N/nodes/$NODE/qemu/<the lab host's own id>/agent/ping`; `api $N/nodes/$NODE/status`; `api $N/access/users`; `api $N/storage`  (must list at most the one storage); `api -X POST $N/nodes/$NODE/qemu/$T/status/start` (a template cannot start even where allowed); a clone **without** `pool` (`newid=9100`, `name=rmproof-x`, `full=0`) — if this one succeeds, destroy 9100 at once. **No call that could change or delete the template or another guest is tried**: write privileges are judged from P-PVE-02 and P-PVE-04 | The status code of each | Every one 403, or a list holding nothing it should not. **Any other 200 ends the run** | **Gate** | **LIVE VALIDATION PENDING** |
| P-PVE-06 | `api $N/pools/$P`; `api "$N/cluster/nextid?vmid=9100"` | The members (expect none); the answer | Lists; the id is free | Required | **LIVE VALIDATION PENDING** |

## Part 2 — a machine, a configuration, a job

`ID=9100` and so on, inside the range. `wait_task() { … }` polls `api $N/nodes/$NODE/tasks/<upid>/status` until `stopped` and prints `exitstatus` and the seconds it took.

| Id | Do | Record | Pass rule | Class | Status |
| --- | --- | --- | --- | --- | --- |
| P-PVE-07 | `api -X POST $N/nodes/$NODE/qemu/$T/clone --data-urlencode newid=$ID --data-urlencode name=rmproof-a --data-urlencode pool=$P --data-urlencode full=0`; wait for the task. Three times in all (destroying in between, P-PVE-12) | The task's exit status and seconds, each time. From the owner, the task's log line that says linked or full | `OK`. Linked or full is recorded, not judged | Required + Finding | **LIVE VALIDATION PENDING** |
| P-PVE-08 | `api -X POST $N/nodes/$NODE/qemu/$ID/status/start`; wait for the task; then `api -X POST $N/nodes/$NODE/qemu/$ID/agent/ping` every 2 s until it answers | Seconds from start to the first answer, three times | Answers within 3 minutes | Required + Finding | **LIVE VALIDATION PENDING** |
| P-PVE-09 | `api -X POST $N/nodes/$NODE/qemu/$ID/agent/exec --data-urlencode command=/bin/sh --data-urlencode command=-c --data-urlencode 'command=uname -sm; nproc; grep MemTotal /proc/meminfo; id runner; docker info --format "{{.ID}} {{.ServerVersion}}"; ip -4 route; mount \| grep -c -e 9p -e virtiofs'`; then `agent/exec-status?pid=<pid>` | The output. On the lab host: `docker info --format "{{.ID}}"` | `Linux x86_64`; the engine id differs from the lab host's; no shared filesystem | **Gate** | **LIVE VALIDATION PENDING** |
| P-PVE-10 | The channel, with a marker: `M=RMPROOF-$(openssl rand -hex 8)`; `printf '%s\n' "$M" \| api -X POST $N/nodes/$NODE/qemu/$ID/agent/exec --data-urlencode command=/bin/sh --data-urlencode command=-c --data-urlencode 'command=IFS= read -r X; printf %s "$X" \| sha256sum' --data-urlencode 'input-data@-'`; read `exec-status`; compare with `printf %s "$M" \| sha256sum`. Then the same with 4096 and with 16384 random base64 characters | Whether `curl` read the value from standard input (if not, record the form that did); the digests; the size at which it stops working, if any | Digests equal at 4096 | **Gate** | **LIVE VALIDATION PENDING** |
| P-PVE-11 | **The owner** puts the workflow of the sbx proof's P-SBX-09 in the scratch repository with `runs-on: [self-hosted, rmproof]`. On a machine where `gh` is signed in and the node is reachable with the same `ca.pem` and token file (the lab host if `gh` is there; otherwise the owner's own machine): `gh api -X POST repos/<owner-1>/<repo-1>/actions/runners/generate-jitconfig -f name=rmproof-pve-1 -F runner_group_id=1 -f 'labels[]=self-hosted' -f 'labels[]=rmproof' --jq .encoded_jit_config \| api -X POST $N/nodes/$NODE/qemu/$ID/agent/exec --data-urlencode command=/usr/local/bin/rm-run-once --data-urlencode 'input-data@-'` — nothing in the middle is printed. Poll `exec-status` with the returned pid | The pid; `exited` and `exitcode` when the job ends; from GitHub, each step's result. `exec-status`'s output fields: empty or not (the launcher should send output to the journal) | The runner takes the job; `docker build` and `docker run` pass; `exitcode` 0; output fields empty | **Gate** | **LIVE VALIDATION PENDING** |
| P-PVE-12 | Read `status/current` (the name must be `rmproof-a`); `api -X POST …/status/stop`; wait; `api -X DELETE "$N/nodes/$NODE/qemu/$ID?purge=1&destroy-unreferenced-disks=1"`; wait; `api $N/pools/$P`. From the owner: the storage's used space before the clone and after the destroy | Seconds for stop and destroy, three times; the pool empty; space returned | Gone from the pool each time | Required + Finding (space) | **LIVE VALIDATION PENDING** |
| P-PVE-14 | Two clones at once, `rmproof-a` and `rmproof-b`. In `a`, through `agent/exec` with `/usr/local/bin/rm-probe` (or `/bin/sh -c` with `timeout 3 bash -c '</dev/tcp/$0/$1' ADDR PORT; echo exit=$?`): (1) baseline `192.0.2.1` 9; (2) the node's address, 8006 and 22; (3) `a`'s own default gateway, 8006 and 22; (4) the lab host's address, 22 and 9; (5) the LAN's gateway, 80 and 9; (6) `b`'s address, 9 and 22; (7) control `github.com` 443. Destroy both. **If the owner adds rules (N6), run the whole row again** and record both passes | For each: output and `exit=`, judged as: connected or **refused** = reached; timed out or no route = not reached | The control connects. Everything else is **recorded as it is**: this row measures the owner's network, and a "reached" is a finding to show, not a failure of the method | **Finding** (per pass) | **LIVE VALIDATION PENDING** |
| P-PVE-15 | With a clone running a `sleep 300` started by `agent/exec`: nothing else — wait 60 s without sending anything, then `exec-status` | That the process is still there with no client attached | Still running | Required (a job survives a worker restart) | **LIVE VALIDATION PENDING** |
| P-PVE-16 | `time` of the whole of 07 + 08 + 10 for one machine, three times | Seconds from "clone" to "command accepted" | Recorded; compare with the launch ticket's two minutes | **Finding** (decides the claim order and whether this is "too heavyweight") | **LIVE VALIDATION PENDING** |

## Part 3 — the owner, on the node, read-only

| Id | Do | Record | Pass rule | Class | Status |
| --- | --- | --- | --- | --- | --- |
| P-PVE-13 | With the marker `M` of P-PVE-10 (the session tells the owner the marker; it is not a secret): `grep -rl "$M" /var/log /etc/pve 2>/dev/null`; `journalctl --since "-2h" \| grep -c "$M"`; `grep -c "$M" /var/log/pveproxy/access.log`; `qm config <id of a machine that received it, if it still exists> \| grep -c "$M"` | Each count; any path (the path only) | Every count 0, no path. **A hit anywhere ends the method**: there is no other channel that keeps the rules | **Gate** | **LIVE VALIDATION PENDING** |
| P-PVE-17 | `qm list`, `pvesh get /cluster/resources --type vm` compared with the same taken before Part 1 | That every machine outside the pool has the state and configuration it had | Identical but for pool `rmproof` | Required | **LIVE VALIDATION PENDING** |

## Cleanup — run it whatever happened

**The session, on the lab host:**

1. `api $N/pools/$P` — for each member whose id is in the range and whose name begins `rmproof-`, and **only** those: stop, wait, delete, wait.
2. `shred -u ~/rmproof/token 2>/dev/null || rm -f ~/rmproof/token`; then `rm -rf ~/rmproof`.
3. Record: the pool lists no machine; `~/rmproof` is gone.

**The owner, on the node:**

4. Delete the token, the ACLs, the four roles, the user, the pool.
5. Delete the template (or keep it for increment C: say which).
6. If N1 (b): delete the subnet, VNet and zone, apply; remove `dnsmasq` if it was installed only for this.
7. Remove any rules added for N6.
8. Delete the scratch repository, or its workflow.
9. Record P-PVE-17.

## Verdict

| Question | Answer |
| --- | --- |
| Every gate row passed? | PENDING |
| The privilege set as finally needed, for this version | PENDING |
| Linked or full clone; seconds from clone to a ready guest (three runs) | PENDING |
| Is that inside a launch ticket, or does the claim have to wait for the machine? | PENDING |
| What a job machine reached, first pass and second | PENDING |
| How heavy was Part 0, and what would the guide change? | PENDING |
| "Too heavyweight for this?" — the owner's answer, with the figures above | PENDING |
| Build the method? | PENDING |
