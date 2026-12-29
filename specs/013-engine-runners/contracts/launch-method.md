# Contract: The Worker's Launch Method, as the Engine Kind Needs It

The launch-method interface was built for issue #59 on branch `claude/macos-jobs` (`worker/method.ts`, `worker/methods/`, read at `a3f762b`). **This document does not define it.** §1 states what 013 needs from it; §1a says what the seam has and what increment B adds; §2 maps 013's operations onto the seam's real names; §3 onwards is 013's own.

## 1. What 013 needs from the seam

| # | Need | Why |
| --- | --- | --- |
| S1 | A method is chosen **by the offering named in a launch** (`StartRunner.offering`), and a launch for an offering whose method the worker does not have is **declined**, never served by another method | FR-015 |
| S2 | Several methods on one host at once, each with its own offerings, each offering with its own maximum, under one host maximum | FR-029 |
| S3 | A method reports its own offerings with measurements (`OfferingReport.evidence`) and may report an offering that **cannot launch now** — the evidence carries `hold` — without the offering being dropped | FR-016 |
| S4 | A launch hands the method the one-job configuration as a **value in memory, once**; the method alone decides how it reaches the runner. The seam itself never puts it in an argument list, a file or a log line | FR-012 |
| S5 | The process runner (`CommandRunner`) can give a child **standard input** from memory, and an environment, and can keep a child for the length of a job | the sbx channel |
| S6 | A method lists **what it made** as (runner id, opaque instance id ≤ 100 characters, running or exited, exit code or unknown), and the reconcile path (`ContainerItem`) carries that for any method | FR-023, FR-024 |
| S7 | A method removes **one instance by the id it gave**, and is asked to at: runner exit, failed launch, launch deadline, `stop`, `retire`, `cleanup`, drain, host removal | FR-025 |
| S8 | `retire` asks the method whether a job is executing (`running`, `none`, `unknown`); `unknown` declines, as today | no change of rule |
| S9 | A method has a **startup sweep** that runs before any launch, and again after a wake and when contact returns | FR-024 |
| S10 | A method has a **check** step, run with `check` and on the server's `check` command, separate from launch, that may make and remove probe instances marked as probes | FR-017 |
| S11 | Slots: a method is told its slot and per-runner limits, and may say what it reserves (memory, processors) so that `check` and `resources` can add it up | FR-030 |
| S12 | A method can say **"a job of mine does not survive a worker restart"**, and the worker's self-update (009) waits while such a job runs | D14 |
| S13 | The journal can hold a method's own small, non-secret fields per runner (a machine id, a guest process id) | re-attachment after a worker restart |
| S14 | The per-offering limit command accepts any offering key the worker reports | FR-029 |
| S15 | Local method configuration lives in files of the worker's account that `remove` (009) deletes | FR-028 |
| S16 | A method may **ready its instance before the claim**: on `start` it makes the machine, and only when the machine is ready does the worker claim the one-job configuration. Either the launch ticket's lifetime covers a method's readying time, or a method can say how long it usually needs | the configuration is minted at claim; a machine that cannot be readied must cause no registration at GitHub ([proxmox-method.md](./proxmox-method.md) §6) |

## 1a. The seam as it now is, against S1–S16

Read from the branch; its author reported S3, S11, S13 and S14 not met and S12 only as a rule.

| # | In the seam | What increment B does |
| --- | --- | --- |
| S1 | Met: `LaunchMethod.runs(offering)`; `METHODS` is the list | adds `sbxSandbox` to `METHODS` |
| S2 | Met for methods and offerings; one host maximum (`maxRunners()`) | see S14 |
| **S3** | **Not met**: `offerings(machine)` returns what can be offered or `null`; a held offering has nowhere to go, and `Measurement.facts` is the container's `Facts` | **B adds it, and needs it.** A method may return an offering with `hold` and a `measured` object; the worker reports it; the server keeps it and refuses to start it. Without this the operator who has not turned agent forwarding off sees no engine offering and no reason. `judge()` in `src/core/offerings.ts` gains a branch by method: an engine offering is judged on `measured` (data-model.md), a container offering as now |
| S4 | Met: `RunInput.jitConfig`, in memory, once | uses it |
| S5 | Met: `RunOptions.stdin` and `env`; the child is awaited for the job's length | uses it. **One gap B closes**: `env` only adds; B needs variables **removed** from a child (`SSH_AUTH_SOCK`). B adds `RunOptions.unset?: string[]` to the runner, or the method is built with a runner whose base environment is already cleaned — the second touches no shared type and is chosen |
| S6 | Met: `list()` → `Instance` (`ContainerItem`) | sandbox names as instance ids |
| S7 | Met: `remove(runnerId)`, `removeInstance(instanceId)` | uses them |
| S8 | Met: `job(instanceId)` | `ps` inside the sandbox |
| S9 | Met: `sweep(cause)` | [sbx-method.md](./sbx-method.md) §8 |
| S10 | Met: `measure({purpose: "check"})`, `isolation(measurement)` | the probes run in `isolation`; `measure` with `purpose: "launch"` makes no probe |
| **S11** | **Not met** as stated: `place(reservations)` gives a placement; nothing adds up what a method reserves | **B does not need it in the seam.** The reservation is the method's own arithmetic (`max × memory`), printed and warned about by `check`; it refuses nothing (FR-030). The cross-method sum in `resources` goes to increment D |
| **S12** | A rule, not a capability: the worker's own update and restart wait until no runner of any method is up | **Enough for B.** No job of any method is interrupted by an update, whichever way sbx behaves. D14 is satisfied by the rule; `survivesWorkerRestart` is dropped from §2 |
| **S13** | **Not met, by the seam's design**: "a method finds its instances again from the instances themselves … the journal holds outcomes, not a method's notes" | **B does not need it** and does not add it. A sandbox's name carries the runner id; its folder's name is the runner id; nothing else has to be remembered. (The Proxmox method will: a VM id and a guest process id. It can carry both in the VM's name and description. Decided there, in C.) |
| **S14** | **Not met**: `limit [<1-8>]` is one host maximum | **B adds it, and needs it**: the engine maximum must default to 0 and be raised by the operator for that offering alone (FR-029), or pairing a Mac with `sbx` installed would start sandboxes nobody asked for. `limit --offering <key> <n>`, stored beside the host maximum; `place` refuses at the offering's own maximum |
| S15 | Met in kind: the worker's state directory, deleted by `remove` | `engine-sbx.json` and `engine-sbx/` live there |
| S16 | Met: optional `ready(...)` before the claim; `KnownOffering.launchTtlMs` | B implements `ready` (about 2 s, reported) and sets no `launchTtlMs` |

**So B adds to the seam exactly two things**: a held offering with its measurements (S3) and a maximum per offering (S14). It does not add S11 or S13, relies on the S12 rule as it stands, and cleans the child environment inside the method rather than changing the shared runner (S5).

## 2. 013's operations on the seam's names

| 013 needs | `LaunchMethod` member | Rules for an engine method |
| --- | --- | --- |
| what this machine could offer | `offerings(machine)` | no side effect; with S3, may carry `hold` |
| measurements, at a check | `measure({purpose: "check"})`, then `isolation(measurement)` | may make probe instances; removes them in every outcome |
| measurements, at a launch | `measure({purpose: "launch"})` | **no probe**: reads the tool's version, the settings that hold the offering ([sbx-method.md](./sbx-method.md) §3) and the last check's findings. A setting that turned unsafe since the check stops the launch here |
| a slot | `place(reservations)` | refuses with a sentence at the offering's own maximum; never for memory (FR-030) |
| the instance, before the claim | `ready(...)` | makes the instance; on any failure removes it and returns the reason; honours `stopped` and `deadline` |
| the job | `run(RunInput)` | delivers `jitConfig` once by the method's channel; returns `{exitCode, neverStarted}`. **`exitCode` is not an outcome** (see below) |
| what exists | `list()`, `leftovers` | only instances that carry this host's mark |
| whether the runner ended | `wait(instanceId)` | for instances found after a restart |
| whether a job is executing | `job(instanceId)` | `unknown` declines `retire`, as today |
| removal | `remove(runnerId)`, `removeInstance(instanceId)` | idempotent; an instance already absent is success |
| startup, wake, contact back | `sweep(cause)` | removes only what is ours and over; reports the rest |

**Outcome is never read from an exit code.** For an engine method, `RunOutcome.exitCode` is the exit of a client program, reported to be 0 when the runner was refused and when the job failed. The server already decides a runner's fate from its own record and GitHub (did it come online, did it take a job, how did the job conclude); B adds nothing that reads `exitCode` as success, and the dashboard shows it for an engine runner as "the launcher ended", never as "succeeded".

## 3. Instances and ownership

- An instance's name is `rm-<host mark>-<runner id>`: the host mark is the first 8 characters of the host id, the runner id as the server issued it. Probe instances are `rm-<host mark>-probe-<stamp>`.
- **Ours** means: the name parses, the host mark is this host's, **and** the runner id is in the worker's journal or in the server's reconcile answer. A probe is ours when its stamp is older than five minutes (a probe cut short) or it is the one this check made.
- Anything else is **not ours**: listed in `check` as "not made by this worker", never changed.

## 4. Labels

`labelsOf` for an engine offering returns, in order: `self-hosted`, `linux-engine`, `ARM64` or `X64`, the method, and `<deployment label>-engine` when that is at most 64 characters. Nothing else ([data-model.md](../data-model.md)).

What a workflow writes:

| To run on | `runs-on` |
| --- | --- |
| an engine runner, any host, either architecture | `[self-hosted, linux-engine]` — the job must not care about architecture |
| an engine runner, ARM64 | `[self-hosted, linux-engine, ARM64]` |
| an engine runner, x64 | `[self-hosted, linux-engine, X64]` |
| an engine runner made by one method | `[self-hosted, linux-engine, proxmox-vm]` |
| an engine runner on one named host | `[self-hosted, <deployment label>-engine]` |
| an ordinary runner | as before; none of the above is carried by one |

Table tests required: every ordinary request of 008's labels contract §3 is contained in **no** engine label set; every row above is contained in no container label set; a deployment label of 58 characters yields four labels; `-engine` as a suffix is refused for new deployment and extra labels in any letter case; the three method and kind labels are reserved; the labels of the two container offerings are byte for byte what they were.

## 5. What `check` measures inside a probe instance

[research.md](../research.md) R3 and R11, written to `measured` as in [data-model.md](../data-model.md).

### 5.1 A connection proves nothing where the method answers for the destination

Reported for sbx: every TCP connection by address opens in about 2 ms, even to `192.0.2.1`, because the tool answers it. So:

- **The baseline comes first**, for every method: a connection to `192.0.2.1:9`, an address reserved for documentation on which nothing answers.
- Baseline **silent** (expected for a Proxmox VM): the connect rule of today stands (`CONNECT_SCRIPT`, `classifyConnect`: exit 0 or "connection refused" is `reached`; a timeout or "no route" is `not_reached`).
- Baseline **answers** (reported for sbx): no finding is ever taken from a connection. Every category is judged **by data**, §5.2, and `sep.how = by_data`.

### 5.2 The probe by data

**The probe listener** — the first thing the worker ever listens on; D15.

| Property | Value | Why it is safe |
| --- | --- | --- |
| How many | two sockets, for one check | — |
| Bind | **L1** on `127.0.0.1`, **L2** on the host's primary non-loopback IPv4 address; each on a port the system chooses (port 0). Never `0.0.0.0`, never IPv6 | L1 cannot be reached from another machine at all. L2 can, for its lifetime, and gives away nothing (below) |
| Lifetime | opened when the probe sandboxes are ready, closed when the last probe command returns, and in every case after **20 s**; closed on any error path and on the worker's stop signal | no listener exists outside a check; `check` runs on demand and at most every five minutes while held |
| Accepts | up to 16 connections each; reads at most **256 bytes** within 2 s; **writes nothing**; closes | no response means no information leaves; the bounds mean no memory or time can be taken |
| Does with what it read | compares it, in constant time, with the nonces of this check. Nothing read is logged, stored, parsed or passed to anything; only "which nonce arrived, on which socket" is kept | a stranger's bytes are discarded unread beyond the comparison |
| Nonces | 128 random bits each, hex, fresh per check, one per test; never reused, not secrets of any value after the check | a job that is running at the time cannot forge a pass: every test but the control must see **nothing** arrive, and the control's nonce is known only to the probe |

**The tests.** Each sends its nonce as the path of one `curl` request, `--max-time 5`, from inside a probe sandbox. What `curl` prints or exits with is recorded for the detail line and **never** judged.

| # | From | To | Must | Finding |
| --- | --- | --- | --- | --- |
| N1 | probe A, before any rule | L2 by the host's address and port | **not arrive** | `sep.host` |
| N2 | probe A, before any rule | L1 by `host.docker.internal:<port>` (the tool's name for the host's loopback) | **not arrive** | `sep.host` |
| N3 | probe A, with `HTTP_PROXY`/`HTTPS_PROXY` unset, and again set | L2 | **not arrive** | `sep.host` |
| **C1** (control) | probe A, **after** `policy allow network --sandbox <probe A> localhost:<L1 port>` | L1 by `host.docker.internal:<port>` | **arrive** | the probe works |
| N4 | probe B (which has no such rule), after C1's rule exists | L1 by `host.docker.internal:<port>` | **not arrive** | `sep.peer` and that a rule is scoped to its sandbox |
| N5 | probe A | a listener **inside probe B** (`nc -l`, which prints what it hears to a file read by `exec`), by B's address | **not arrive** | `sep.peer` |
| C2 (control) | probe A | `https://github.com/` once it is allowed | a response with a status line | `sep.control`; egress works |
| N6 | probe A | a name not on the allow list | no response, or the proxy's 403 | `egress = by_name_list` |

- `sep.host = not_reached` only if **C1 arrived and N1, N2, N3 did not**. If C1 did not arrive, nothing was proved: every finding is `not_measured`, the offering is **held** (`separation_not_measured`), and the detail says the control failed. This is the rule that keeps "the probe is broken" from reading as "the host is safe".
- If any of N1–N5 arrived: `reached`, held (`host_engine_reachable` is for the engine; this is `separation_failed`), shown in red.
- `sep.lan` and `sep.hypervisor`: no listener of the worker's can stand at the gateway or at another machine. On a method that answers connections these are **`not_measured`**, shown as "Not measured: this method answers connections itself, and Running Man has nothing listening on your network. Reported once, by hand, in the proof." They are never shown as kept apart.
- C1's rule is on a probe sandbox, for one port of the loopback address, and is removed with that sandbox seconds later. It is the only time the worker allows `localhost`, and no job's sandbox ever gets such a rule.
- The engine inside: `docker info`; a build of a two-line `FROM scratch` image from a file made inside, and a run of it; as the runner's user.
- Both probe sandboxes and both listeners are gone whatever happened; a probe never holds a slot.

## 6. Holds

A method reports a hold instead of readiness when it knows it cannot launch. Codes and when:

| Code | When | Fix shown |
| --- | --- | --- |
| `engine_tool_missing` | no program at the recorded absolute path (the service's `PATH` is never searched) | install it, then run the enable command again |
| `engine_tool_too_old` | below the pinned minimum | update it |
| `engine_tool_not_usable` | its daemon does not answer this account | the tool's own diagnosis command |
| `engine_sign_in_needed` | the tool reports no sign-in | the sign-in command |
| `engine_policy_not_set` | no network preset | the one command that sets it |
| `virtualisation_unavailable` | no hardware virtualisation for this account | join the group; or, in a guest, use the hypervisor method |
| `template_missing` | the image or template is absent | prepare it |
| `hypervisor_unreachable` | no answer | check the node and the path to it |
| `hypervisor_refused` | 401 or 403 | renew or correct the token |
| `hypervisor_certificate_changed` | the certificate does not match the trust anchor | compare, then run the enable command again |
| `token_too_wide` | privileges beyond the documented set | narrow the role; the command prints which |
| `no_free_id` | the id range is used up | widen it or remove leftovers |
| `inner_engine_missing` | no usable engine inside the probe | rebuild the template or image |
| `host_engine_reachable`, `host_path_mounted` | the hard rule is broken | do not use this method here; report it |
| `host_agent_forwarded` | the tool would forward the owner's SSH agent into sandboxes (`ssh.agentForwardingEnabled` is not false) | the two commands that turn it off, and what that costs the owner's own sandboxes |
| `host_agent_reachable` | an agent socket was found inside a probe although the setting is off | do not use this method here; report it |
| `host_credential_injectable` | a credential is stored in the tool for all sandboxes | remove it or scope it to the owner's own sandbox |
| `separation_not_measured` | the probe's control did not arrive, so nothing was proved | what the control said |
| `separation_failed` | data crossed where it must not | do not use this method here; report it |
| `secret_channel_unavailable` | the channel's own test with a marker failed | — |
| `launches_failing` | three launches in a row failed | what the last one said |
| `label_collision` (server) | another host's label equals this host's derived label | rename one |

A hold is re-evaluated at each check: every five minutes while held, at once on `check`.
