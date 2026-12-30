# Contract: The `proxmox-vm` Method

Every request the worker may make to a Proxmox node, the privileges each needs, and what the operator prepares. Read from Proxmox's API source and documentation at the revisions in [research.md](../research.md) (8.4 and 9.x lines); **none has been made by this project**. Rows marked ◇ depend on a proof row.

Base: `https://<node address>:8006/api2/json`. Every request carries `Authorization: PVEAPIToken=<user>@<realm>!<token id>=<secret>` and is sent only after the node's certificate matched the operator's trust anchor. The client can express the requests of §3 and no other: there is no general "call the API" function.

## 1. What the operator prepares (the worker and the setup command do none of it)

| # | Thing | Notes |
| --- | --- | --- |
| 1 | A job network: a Simple SDN zone and a VNet with SNAT and **Isolate Ports**, with DHCP (or an isolated bridge of their own making) | not linked to a physical interface |
| 2 | Firewall rules on the node that **drop** (not reject), from the job network: everything to the node itself except DHCP and DNS if the node serves them; everything forwarded to private ranges and to the worker's network | the outcome is measured, not the rules |
| 3 | A template machine (§5), **not** in the pool | on storage that supports linked clones, if possible |
| 4 | A resource pool with nothing else in it | |
| 5 | A user in the `pve` realm with no rights of its own; four roles (§2); ACLs on the pool, the template, the storage, the VNet | |
| 6 | A token for that user, privilege separation **on**, the same ACLs given to the token, an expiry recommended | the secret is shown once by the node; it is typed into the worker's prompt |
| 7 | The node's certificate authority file (`/etc/pve/pve-root-ca.pem`) copied to the worker's machine, or the certificate's SHA-256 fingerprint | |
| 8 | A free range of machine ids for the worker, e.g. 100 ids | |

The guide gives the commands for each as text for the operator to read and run on the node. Running Man runs none of them.

## 2. Privileges

| Role | On | Proxmox 8.x | Proxmox 9.x |
| --- | --- | --- | --- |
| `RunningManTemplate` | `/vms/<template id>` | `VM.Clone`, `VM.Audit` | `VM.Clone`, `VM.Audit` |
| `RunningManJobs` | `/pool/<pool>` | `VM.Allocate`, `VM.Audit`, `VM.PowerMgmt`, `VM.Monitor`, `Pool.Audit` | `VM.Allocate`, `VM.Audit`, `VM.PowerMgmt`, `VM.GuestAgent.Unrestricted`, `Pool.Audit` |
| `RunningManStorage` | `/storage/<storage>` | `Datastore.AllocateSpace` | `Datastore.AllocateSpace` |
| `RunningManNet` | `/sdn/zones/<zone>/<vnet>` | `SDN.Use` | `SDN.Use` |

`enable` and every `check` read `GET /access/permissions` and compare:

- any privilege on `/`, `/nodes`, `/access`, `/sdn` (other than the one VNet), `/storage` (other than the one storage), or on `/vms/<id>` for an id that is neither the template nor in the pool → **`token_too_wide`**;
- on the four paths, any privilege beyond the row for the node's version → **`token_too_wide`**, naming the extra ones;
- a missing one → `hypervisor_refused` with its name.

## 3. Requests

| # | Request | Needs | Used for |
| --- | --- | --- | --- |
| Q1 | `GET /version` | — | the line of privileges to expect; `tool = pve <major.minor>` |
| Q2 | `GET /access/permissions` | — | §2 |
| Q3 | `GET /pools/<pool>` | `Pool.Audit` | list, sweep; a member with `template=1` or of a type other than `qemu` → shown as "not ours" |
| Q4 | `GET /cluster/nextid?vmid=<n>` | — | a free id inside the worker's range, tried in order from a random start |
| Q5 | `POST /nodes/<node>/qemu/<template>/clone` — `newid`, `name=rm-<mark>-<runner id>`, `pool`, `full=0` | `VM.Clone` on the template; `VM.Allocate` on the pool; storage and network use | make; returns a task id |
| Q6 | `GET /nodes/<node>/tasks/<task id>/status` | the token's own tasks | wait: `stopped` with `exitstatus = OK`, else the launch failed with that text, scrubbed |
| Q7 | `POST /nodes/<node>/qemu/<id>/status/start` | `VM.PowerMgmt` | start; a task |
| Q8 | `POST /nodes/<node>/qemu/<id>/agent/ping` | 8: `VM.Monitor` · 9: guest agent | readiness: repeated until it answers or the deadline passes |
| Q9 | `POST /nodes/<node>/qemu/<id>/agent/exec` — `command=["/usr/local/bin/rm-run-once"]`, `input-data=<the one-job configuration and a newline>` | 8: `VM.Monitor` · 9: `VM.GuestAgent.Unrestricted` | deliver and start; returns the guest process id, which goes to the journal |
| Q10 | `GET /nodes/<node>/qemu/<id>/agent/exec-status?pid=<pid>` | the same | observe: `exited`, `exitcode`. Output fields are ignored and bounded |
| Q11 | `GET /nodes/<node>/qemu/<id>/status/current` | `VM.Audit` | observe: `running`, `stopped`; `name` read back before any removal |
| Q12 | `POST /nodes/<node>/qemu/<id>/status/stop` | `VM.PowerMgmt` | remove, step 1; a task |
| Q13 | `DELETE /nodes/<node>/qemu/<id>?purge=1&destroy-unreferenced-disks=1` | `VM.Allocate` | remove, step 2; a task |

Q9 with a different fixed command (`["/usr/local/bin/rm-probe", …]` with addresses as arguments, validated as addresses) serves the probes and "is a job executing" (`["/usr/bin/pgrep","-f","Runner.Worker"]`).

**Not used, and not expressible**: any `PUT`/`POST` to `/config`; cloud-init; snapshots; migration; backup; console, VNC, SPICE or terminal proxies; the monitor endpoint; `agent/file-write`, `file-read`, `set-user-password`; anything under `/nodes/<node>` that is not `qemu/<id>` or `tasks/<id>/status`; anything under `/access` but Q2; storage content; SDN; firewall.

## 4. Sequences

**Launch**: Q4 → Q5 → Q6 → Q7 → Q6 → Q8 (until ready) → Q9 → the worker reports the machine started. A failure at any step after Q5 succeeded: Q12 (if running) → Q13. The configuration exists in the worker's memory until Q9 returned and is then dropped.

**While the job runs**: Q10 every few seconds. `exited` → the runner's exit code → remove. A machine found `stopped` (Q11) without an exit having been read → exit unknown.

**Remove**: Q11 — the name must be `rm-<mark>-<runner id>` of a record, and the id in the pool and in the range, else nothing is done; Q12, Q6; Q13, Q6. A machine already absent is success.

**After a worker restart**: Q3; for each member in the range with this host's mark: with a journal record → Q11, Q10 with the recorded process id, and carry on (**a job survives a worker restart on this method**); without a record → reported; the server's answer decides.

**Ids**: the clone can lose a race for an id; "already exists" is retried with the next free id, at most five times, then `no_free_id`.

## 5. The template's contract

What the worker relies on, and `check` measures with a probe clone:

- the QEMU guest agent is installed, enabled, and permits `guest-exec`;
- a container engine is installed and started at boot; the user `runner` exists, is not root, and is in the engine's group;
- the Actions runner is at `/home/runner/actions-runner`, of the machine's architecture;
- `/usr/local/bin/rm-run-once`, mode `0755`, root-owned, of exactly the content the guide gives: it reads one line from standard input, and `exec`s the runner as `runner` with that line in `ACTIONS_RUNNER_INPUT_JITCONFIG` and all output sent to the journal (so that the guest agent buffers none of it);
- `/usr/local/bin/rm-probe`: the connection and engine checks of [launch-method.md](./launch-method.md) §5;
- one network device, on the job network; an address by DHCP; no SSH server, or one with no authorised key;
- no cloud-init drive; no secret of any kind;
- processors and memory as the owner wants every job to have.

The operator builds it with the documented script, rebuilds it for updates, and tells the worker the new id with `engine proxmox enable`. The worker never changes a template.

## 6. Timeouts and limits

| What | Value (provisional until the proof) |
| --- | --- |
| a single request | 30 s |
| clone task | 5 min |
| start to guest agent | 3 min |
| a launch in all | within the launch ticket's two minutes for the claim; the machine is made **before** the claim, so that the configuration is requested only when a ready machine waits for it |
| stop, destroy tasks | 2 min each, then retried with a growing delay |
| response bodies | at most 256 KB parsed |

**The order "machine first, configuration second"** matters: the one-job configuration is minted by the server at `claim`. The worker therefore makes and readies the machine on `start`, claims when the guest agent answers, and sends Q9 at once. A machine that cannot be readied makes no registration at GitHub. ◇ This needs the launch ticket's lifetime (two minutes today) to cover clone and boot, or the seam to let a method ask for a longer one; P-PVE-07 to P-PVE-09 give the figures. The same order is used for sbx.

## 7. Measured for the offering

`tool = pve <major.minor>`, `uname`, `runner_elf`, `page_size`, `inner_engine`, `engine_is_hosts = no` when the engine id inside differs from the worker machine's (or `not_measured` where the worker's machine has none), `host_mounts = none` when the probe's mount table holds no shared filesystem, `own_kernel = by_method`, the `sep.*` findings including `sep.hypervisor`, `egress = not_limited`, `cpus` and `memory_mb` as the probe measured them inside, `clone = linked | full` from the clone task's log, `survives_worker = yes`.
