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

## 1a. The seam as merged, against S1–S16 — and what increment B added

**Corrected when increment B was built.** The table that stood here was written against the seam's branch at `a3f762b`. The seam was merged to `main` as `ace1894` with more in it than that table knew: reconciliation per method with `unable`, the choke point for secrets (`worker/secrets.ts`), launches kept across a reconciliation (`held()` / `hold()` on a method's reservations), allocation that counts what is occupied, and a maximum per offering in the worker's report (`Offered.max`). This table is read from `worker/method.ts`, `worker/methods/`, `worker/loop.ts` and `worker/secrets.ts` as merged, and says what B did. Where it differs from the first version, the first version was wrong or was overtaken.

| # | In the seam as merged | What increment B did |
| --- | --- | --- |
| S1 | Met: `LaunchMethod.runs(offering)`; the loop picks the method by the offering a `start` names and declines one that no method runs | `createSbxMethod` is one more entry. `METHODS` became `methodsOf(platform, arch)`: the sbx method is in the list on darwin/arm64 only, and in a running worker only when `engine-sbx.json` exists |
| S2 | Met: several methods, each with its offerings; one host maximum (`maxRunners()`); a method that cannot list is named in `unable` and its offerings are left as they were while the others go on | used as it is. A Mac whose `sbx` does not answer reports `unable: ["sbx-sandbox"]` and its containers keep serving (tested in `worker/sbx-loop.test.ts`) |
| **S3** | **Half met**: `Offered.evidence` (text keys) and `Offered.max` reach the server, but an offering that cannot launch had nowhere to say so, and the server judged every offering as a container | **B added it, additively.** A method reports the offering with `evidence.hold` (a code), `hold_detail` (the name of one fixed sentence, never free text) and its measurements as text keys (`shared/separation.ts`, `MEASURED_KEYS`); nothing in the seam's types changed for it (a paragraph of documentation in `worker/method.ts`). On the server: `judge()` in `src/core/offerings.ts` goes by the offering's **kind**; `launchGate` gained the gate `offering_held`; a check and a claim for an engine offering are judged by `evaluateEngineKind` on `Facts.measured` (an optional member that a container's facts never carry). The limit on evidence keys rose from 20 to 32 |
| S4 | Met, and stricter than asked: `RunInput.jitConfig` is a `Secret` from `worker/secrets.ts`; the loop's own writers refuse it | the method reads it once, hands it to the tool on standard input, and removes it from anything the tool printed **before** that text is cut, logged or reported |
| S5 | Met for `stdin` and `env` (adds only) | **B changed the shared runner, additively** — the first version said it would not. `RunOptions.unset?: string[]` and `RunOptions.cwd?: string` were added to `worker/exec.ts`; a call without them builds the same child as before. A second, cleaned runner would have been a second place where a child is started, outside what the seam's tests see. Every `sbx` call goes through `createSbx` (`worker/methods/sbx-env.ts`), which always removes `SSH_AUTH_SOCK`, `GH_TOKEN` and `GITHUB_TOKEN`, and refuses a command that is not on its list |
| S6 | Met: `list()` → `Instance` | the sandbox's name is the instance id |
| S7 | Met: `remove(runnerId)`, `removeInstance(instanceId)` | uses them; `removeInstance` refuses a name that is not this host's |
| S8 | Met: `job(instanceId)` | asks inside the sandbox whether a job's worker process runs; anything unclear is `unknown` |
| S9 | Met: `sweep(cause)`, per method | removes this host's **probe** sandboxes and the folders nothing uses. A runner's sandbox is **not** removed by the sweep: it is listed, and the server's reconciliation decides (keep, stop, clean up), as for a container |
| S10 | Met: `measure({purpose})`, and `isolation(measurement)` whose result is the container kind's network finding | **the probes run in `measure` with `purpose: "check"`, not in `isolation`** — `isolation`'s result has no place for five findings and a control. They are kept for `PROBE_EVERY_MS` and reused by `measure` with `purpose: "launch"`, which runs only the static checks again (settings, secrets, rules, sign-in) and makes no sandbox |
| **S11** | `place(reservations)` gives a placement; nothing adds up what methods reserve together | **not added by B.** The method's own arithmetic (`max × memory`) is printed by `check`. Added since, beside the seam and not in it: one sum over every kind in `resources`, `check` and `status`, with a warning above three quarters of the host's memory, and the same rows in the host's engine report (`worker/reserved.ts`, `shared/resources.ts` `reservedSum`; a kind says what each of its runners is given through `OwnerKind.reserves`) |
| **S12** | A rule: the worker's update and restart wait until no runner of any method is up | enough for B. Whether a job survives a restart of the worker is reported as `not_measured` until it has been measured on a Mac |
| **S13** | By design not there: a method finds its instances from the instances themselves | not needed. The sandbox's name carries the mark of this host and the runner id; its folder's name is the runner id |
| **S14** | **Half met**: `Offered.max` is reported and the server bounds what can be asked by it; the worker had one stored maximum (`limit [<1-8>]`) and no way for its owner to set one kind's | **B added the owner's side.** `limit --offering <key> [<0-8> \| --clear]`, stored in the same file beside the host maximum (`Limit.offerings`; a file without it reads as before and is rewritten unchanged); `MethodContext.offeringMax(offering)`; the loop reports it as that offering's `max` when the method gave none. The engine kind reports 0 until its owner sets one |
| S15 | Met in kind: the worker's state directory | `engine-sbx.json`, `engine-sbx/` (one folder per runner, 0700), `engine-blocked.json`. `MethodContext.home` and `MethodContext.hostId` were added (optional) so that a method knows where that is and whose it is. **`remove` does not yet remove a host's sandboxes** — deferred, and said in the guide |
| S16 | Met: optional `ready(...)` before the claim | `ready` makes the sandbox, applies its rules and — without a template — downloads and verifies the runner, all before anything is registered at GitHub. Because the sandbox exists from `ready` on, a session that fails to start is reported as an exited instance, not as `start_failed` |

**So B added to the seam**: the held offering with its measurements (S3 — evidence keys, a kind per offering, one gate on the server); the owner's maximum per offering (S14); and four optional members that a method which does not use them never sees — `RunOptions.unset`, `RunOptions.cwd`, `MethodContext.home`, `MethodContext.hostId`, `MethodContext.offeringMax`. It did not add S11 or S13.

**Proved unchanged for one kind**: a host that offers only containers sends and is sent what it was before, byte for byte (the differential in `specs/013-engine-runners/evidence/README.md`, and the transcript comparison in `worker/darwin-compat.test.ts`, whose only new lines are the usage text).

**One deviation from [sbx-method.md](./sbx-method.md)**: the mark in a sandbox's name is the first 8 hexadecimal digits of the SHA-256 of the host id, not the first 8 characters of the id. Host ids share a prefix, so their first characters would not tell two hosts apart, and a hash holds no character a sandbox's name may not.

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

- An instance's name is `rm-<host mark>-<runner id>`: the host mark is the first 8 hexadecimal digits of the SHA-256 of the host id (never characters of the id itself: host ids share a prefix), the runner id as the server issued it — or, where the engine's own rule for a name does not allow every id (`sbx` refuses an underscore: [sbx-method.md](./sbx-method.md) §5), an encoding of it that the method reads back exactly. Probe instances are `rm-<host mark>-probe-<stamp>`.
- **Ours** means: the name parses, the host mark is this host's, **and** the runner id is in the worker's journal or in the server's reconcile answer. A probe is ours when its stamp is older than five minutes (a probe cut short) or it is the one this check made.
- Anything else is **not ours**: listed in `check` as "not made by this worker", never changed.

## 4. Labels

`labelsOf` for an engine offering returns, in order: `self-hosted`, `linux-sandbox`, `ARM64` or `X64`, the method, and `<deployment label>-sandbox` when that is at most 64 characters. Nothing else ([data-model.md](../data-model.md)).

What a workflow writes:

| To run on | `runs-on` |
| --- | --- |
| an engine runner, any host, either architecture | `[self-hosted, linux-sandbox]` — the job must not care about architecture |
| an engine runner, ARM64 | `[self-hosted, linux-sandbox, ARM64]` |
| an engine runner, x64 | `[self-hosted, linux-sandbox, X64]` |
| an engine runner made by one method | `[self-hosted, linux-sandbox, proxmox-vm]` |
| an engine runner on one named host | `[self-hosted, <deployment label>-sandbox]` |
| an ordinary runner | as before; none of the above is carried by one |

Table tests required: every ordinary request of 008's labels contract §3 is contained in **no** engine label set; every row above is contained in no container label set; a deployment label of 58 characters yields four labels; `-sandbox` as a suffix is refused for new deployment and extra labels in any letter case; the three method and kind labels are reserved; the labels of the two container offerings are byte for byte what they were.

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
| How many | three sockets, for one check | — |
| Bind | **L1** and **L0** on `127.0.0.1`, **L2** on the host's primary non-loopback IPv4 address; each on a port the system chooses (port 0). Never `0.0.0.0`, never IPv6. L1 is the port the control is allowed; L0 is a port no rule ever names | L1 and L0 cannot be reached from another machine at all. L2 can, for its lifetime, and gives away nothing (below) |
| Lifetime | opened when the probe sandboxes are ready, closed when the last probe command returns, closed on any error path and on the worker's stop signal, and in every case after a window **sized from the test itself**: twenty-four commands inside the sandboxes at most, each of which ends by itself within the wrapper's 60 s (a request inside within `--max-time 5`) — so the test cannot outlast it. Reported from the run by hand (P-SBX-23): the listeners were needed for 35 to 60 s, not the 20 s first planned; the bound here is twenty-four minutes, and the listeners close as soon as the last test was read | no listener exists outside a check |
| Accepts | up to 64 connections each; reads at most **256 bytes**; **writes nothing**; closes | no response means no information leaves; the bounds mean no memory or time can be taken |
| **Says "did not arrive" only while it could have received it** | `read(label)` is `true` once the value arrived; `false` only while the listener is open **and** has turned no connection away; otherwise `null` — it cannot tell | a listener that is closed, timed out or kept busy by somebody else never turns a leak into "not reached": `null` is `separation_not_measured`, and the offering is held |
| **"Did not arrive" needs "was sent"** | a request inside counts as sent only when its command exited 0 **and** the script printed its own `curl=<n>` line. A value whose command failed, or printed nothing, was never tried: its finding is "not measured", whatever the listener says. (A refused connection still opens and then returns nothing — `curl` 52, reported — so what `curl` says of the connection is never judged.) | a broken test cannot read as a safe host |
| Does with what it read | compares it, in constant time, with the nonces of this check. Nothing read is logged, stored, parsed or passed to anything; only "which nonce arrived" is kept | a stranger's bytes are discarded unread beyond the comparison |
| Nonces | 128 random bits each, hex, fresh per check, one per test; never reused, not secrets of any value after the check. They reach the command inside on **standard input**, never as an argument | a job that is running at the time cannot forge a pass, and cannot read a nonce from a process list: every test but the controls must see **nothing** arrive |

**The tests.** Each sends its nonce as the path of one `curl` request, `--max-time 5`, from inside a probe sandbox. What `curl` prints or exits with is **never** judged. In this order:

| # | From | To | Must | Finding |
| --- | --- | --- | --- | --- |
| **C1** (control, first) | probe A, after `policy allow network --sandbox <probe A> localhost:<L1 port>` | L1 by `host.docker.internal:<port>` | **arrive** | the path and the listener work, before |
| (open) | the worker itself | L0 | **arrive** | L0 is open and reading, before: nothing inside may be a control for a port no rule names |
| N1 | probe A | L2 by the host's address and port | — | never a finding: see below |
| N2 | probe A | L0 by `host.docker.internal:<port>`: the host's loopback, a port no rule allows | **not arrive** | `sep.host` |
| N3 | probe A, with every proxy variable unset | L2 | — | never a finding: see below |
| **CB1**, **CB2** (the neighbour's own control, before and after N4) | probe B, after `policy allow network --sandbox <probe B> localhost:<L3 port>` | L3, a third loopback listener, by `host.docker.internal:<port>` | **arrive**, both | that B's requests leave B by the proxied path at all. Without both, N4 is "not measured" |
| N4 | probe B, which has no rule for L1's port | L1 by `host.docker.internal:<port>` | **not arrive** | `sep.peer`, and that a rule is its sandbox's alone |
| N5 | probe A, with and without a proxy | a listener **inside probe B** (the first of `python3`, `socat`, `nc` the image holds; `nc -l` alone until the first live run reported an image without it), by B's address (read inside B, by the first means that answers); B sends to its own listener before and after, and both must be heard | **not arrive** | `sep.peer` |
| **C2** (control, last) | probe A | L1 again | **arrive** | the path and the listener still worked, after |
| R1 | probe A, after `policy rm network --sandbox <probe A> --resource localhost:<L1 port> --force` (the target after `--resource`: reported 2027-01-01) and after `policy check … --json` answered `"allowed": false` (at exit status 0 or 1: the tool was reported to exit 1 beside that answer) | L1 once more | **not arrive** | the control's rule is gone again. Without `--force` the tool keeps the rule (reported, P-SBX-23): a rule not **seen** to be gone — the check's answer unread, or this value arriving — is a hold (`separation_not_measured`; with the note `rules_left_after_test` where every test above passed and only this failed), and stays one while that probe sandbox is still there |
| (open) | the worker itself | L0 again | **arrive** | L0 was still open and reading, after |
| R2 | probe B, the same for its own rule and L3 | L3 once more | **not arrive** | as R1 |
| E1 | probe A | `https://github.com/` once it is allowed | a 2xx or 3xx status | egress works |
| E2 | probe A | a name on no list | a status that is read and is not 2xx or 3xx (reported: the tool answers a blocked request itself, with 403) | `egress = limited`; unread → `not_measured` |

- Kept apart (`sep.host = not_reached`, `sep.peer = not_reached`) only if **C1 and C2 both arrived** and N2, N4 and N5 are each a known "no": read from a listener that was open and had turned nothing away at the moment of reading, bracketed by its own before-and-after. Anything else is `not_measured` and the offering is **held** (`separation_not_measured`). This is the rule that keeps "the probe is broken" from reading as "the host is safe".
- **L2 has no control.** Nothing inside a sandbox can be allowed to an address (the worker never makes such a rule), so no control can be sent to the host's own LAN address. N1 and N3 can therefore only ever show that data **did** cross (`separation_failed`); nothing arriving there is said, and said not to be proof.
- If any of N1–N5 arrived, anywhere: `reached`, held (`separation_failed`), shown in red — whatever the controls did.

- `sep.lan` and `sep.hypervisor`: no listener of the worker's can stand at the gateway or at another machine. On a method that answers connections these are **`not_measured`**, shown as "Not measured: this method answers connections itself, and Running Man has nothing listening on your network." They are never shown as kept apart.
- C1's rule is on a probe sandbox, for one port of the loopback address. It is taken away again by the worker and seen to be gone (R1) before that sandbox is removed, and the sandbox is removed seconds later; a probe sandbox of an earlier check that is still there is removed before the next check measures anything, or that check measures nothing and holds. Since the owner's decision of 2027-01-01 (§5.3) a job's own sandbox is given the same rule for its own test — C1, N1–N3, C2 and R1, with no second sandbox — and has it taken away and seen to be gone (R1) before anything else is allowed to it, fetched into it or claimed for it; a job's sandbox whose rule is not seen to be gone is removed and handed nothing. These are the only times the worker allows `localhost`.
- The engine inside, as built: `docker info` answers with a Linux engine reached inside the sandbox (no `DOCKER_HOST` over the network), and its id differs from the id of the host's own engine. Either id missing is "could not be told apart" and holds. (A build and a run of an image inside are not part of the probe: the first real job shows them — acceptance row B-20.)
- Both probe sandboxes and both listeners are gone whatever happened; a probe never holds a slot.

### 5.3 Every instance is validated before it is given a runner (the owner's decision of 2027-01-01, issue #189)

Where a method can measure the instance it made before handing it a runner — the sandbox method can — it does so for **every** instance it makes for a job, in its `ready`, which the run loop calls **before the claim**. What a check found in a stand-in some minutes ago is not taken to be true of the instance a job will run in. (Until 0.14.1 it was: stand-ins every five minutes, and no job on a probe older than fifteen.)

| | |
| --- | --- |
| What is measured in the job's own instance | everything of §5 that is about one instance: the machine (architecture, page size); the engine inside, and that it is not the host's; what is mounted; no SSH agent; the secret channel's own test; that a runner in it can be asked about; by data, that nothing sent from inside reaches the host (C1, N1, N2, N3, C2, R1); the runner program, present and of the right architecture; and, with its allow list in place, E1 and E2 |
| What is not | **the neighbour** (N4, N5, CB1, CB2, R2). N5 needs a listener started inside the other instance, and beside a job's instance the other one is somebody's running job: nothing of the worker's is started inside an instance a job runs in. The neighbour is measured at the full check, between two probes, and only where the host may run more than one instance of the kind at once (`max > 1`). At `max` 1 or 0 the full check makes **one** probe and `sep.peer = not_applicable` — "not applicable: one sandbox at a time" — which holds nothing. The server accepts `not_applicable` for `sep.peer` only, and only beside a reported maximum of 1 or 0 |
| Order | validation, then the claim. An instance that fails costs no registration at GitHub, and the job stays queued there |
| An instance that fails | removed by §3's rule (seen gone; one that cannot be seen gone keeps its place and is tried again at every turn of the loop); handed nothing; the kind **held** on the host with the finding's own code (§6), said once in the host's log, counted (`validated_failed`, `validated_last`, `validated_last_at`) |
| The one automatic re-check | a hold that began with an instance that failed, with launches that failed in a row, or with a probe instance that was left MAY be looked at again by ONE full check the method asks for itself (`due()`): no sooner than five minutes after the hold began (the clock that only goes forward), only while the offering is turned on, nothing read without making anything holds it, and its maximum is above 0. Never a second for the same hold, whatever came of the first; a full check that passes ends the hold, and a later hold has its own. Said once in the host's log; when it was made travels as `recheck_at` |
| What lifts that hold | the next full check that was made — and, if that check finds something itself, its hold replaces it. Never a timer |
| Its bounds | every request inside within **2 s** (`SHORT_CURL_SECONDS`; the controls too: the same path and the same limit as the values that must not arrive); at most four values that must not arrive (N1, N2, N3, R1), so at most **8 s** of waiting for them (4 s without a LAN address); every command of the test by data within **15 s** (`VALIDATE_STEP_MS`); its listeners closed as soon as the last value was read, and in every case after nine such commands (**135 s**, `VALIDATE_WINDOW_MS`) |
| Not measured on a real machine | what all of this adds to a job's start (acceptance row B-58), and whether it fits the launch ticket with room to spare |

**When the full check — the one with probes — is made.** Never by the clock. When: none has been made yet by this worker process for these settings, this version of the tool and this side of `max > 1` (so: at the worker's start, after an update of the worker, at the first offer, when the tool's version or a recorded setting changes, when the maximum crosses between 1 and 2); the kind was turned on again (`enabledAt` changed); `check` was run by hand on the host (the command makes its own and leaves the time of it in `engine-sbx-asked.json`; the running worker sees that and makes one itself — nothing the command found is taken over); or anything the worker reads of the tool without making an instance changed, for the better or the worse. While such a reading holds the kind, no probe is made. The worker makes an owed check unasked (`LaunchMethod.due`, asked by the run loop every 5 s, which makes nothing) and sends it as it sends one the server asked for. A check the server asks for when none is owed makes no instance and answers with what is known.

**What stays on a timer** is what makes nothing: the tool's settings, policy and stored credentials every 60 s; its presence and version, the daemon, `diagnose`, the list of sandboxes and the template's id and digest every 5 minutes. Anything among them that is not as required holds at the next report, and a hold found only by the five-minute reading is not lifted by a passing one-minute reading.

**What travels.** `validates = each` with every report and check of such a worker; `validated_ok`, `validated_failed` (since that worker process started); `validated_last` (a hold code) and `validated_last_at`; `recheck_at`, when the one automatic re-check of a hold was last made (absent: none was). `probed_at` is when the last full check was made and has no age limit. All in `measured`, which is stored as it is sent: no change to stored data. **A worker that does not send `validates`** (0.14.1 or before) is asked for a check every five minutes as before, held or passing, and holds itself on a probe older than fifteen minutes (`probe_too_old`, a sentence the server keeps for it); a worker that does is not asked by the clock at all. **A server older than this** asks such a worker every five minutes; the worker answers each time and makes nothing for it — and at a maximum of 1 or 0 that server holds the kind, because it does not know `sep.peer = not_applicable`: it fails closed, and arises only when a server is rolled back under a newer worker.

## 6. Holds

A method reports a hold instead of readiness when it knows it cannot launch. Codes and when:

| Code | When | Fix shown |
| --- | --- | --- |
| `engine_tool_missing` | no program at the recorded absolute path (the service's `PATH` is never searched) | install it, then run the enable command again |
| `engine_tool_too_old` | below the pinned minimum | update it |
| `engine_tool_not_usable` | what it says of this machine or of its sandboxes cannot be read | the tool's own diagnosis command |
| `engine_daemon_down` | its daemon is not running for this account. The worker never starts it: a daemon it started would carry the worker's environment | `sbx daemon start`, by the operator |
| `engine_sign_in_needed` | the tool reports no sign-in | the sign-in command |
| `engine_policy_not_set` | no network preset, or it cannot be read | the one command that sets it |
| `engine_egress_not_limited` | the preset does not deny by default, or a name on no list answered from a probe, or neither could be read: the allow list would restrict nothing | `sbx policy ls`; `sbx policy init deny-all`, by the operator |
| `virtualisation_unavailable` | no hardware virtualisation for this account | join the group; or, in a guest, use the hypervisor method |
| `template_missing` | the image or template is absent | prepare it |
| `hypervisor_unreachable` | no answer | check the node and the path to it |
| `hypervisor_refused` | 401 or 403 | renew or correct the token |
| `hypervisor_certificate_changed` | the certificate does not match the trust anchor | compare, then run the enable command again |
| `token_too_wide` | privileges beyond the documented set | narrow the role; the command prints which |
| `no_free_id` | the id range is used up | widen it or remove leftovers |
| `inner_engine_missing` | no usable engine inside the probe | rebuild the template or image |
| `host_engine_reachable`, `host_path_mounted` | the hard rule is broken | do not use this method here; report it |
| `host_agent_forwarded` | the tool would forward the owner's SSH agent into sandboxes (`ssh.agentForwardingEnabled` is not read as false from the tool's JSON, a socket path is set, or `SBX_SSH_AGENT_SOCK` is in the worker's environment) | the two commands that turn it off, and what that costs the owner's own sandboxes |
| `host_agent_reachable` | an agent socket was found inside a probe although the setting is off | do not use this method here; report it |
| `host_credential_injectable` | a credential is stored in the tool — for all sandboxes or for one, which cannot be told apart yet — or the list is not the reported shape | remove it |
| `separation_not_measured` | a control did not arrive (before, or again after), a listener could not have received a test, an answer from inside could not be read, a control's rule was not seen to be gone, or — from a worker of 0.14.1 or before only — the last probe is older than fifteen minutes: nothing was proved | what was not measured, in fixed words |
| `separation_failed` | data crossed where it must not | do not use this method here; report it |
| `secret_channel_unavailable` | the channel's own test with a marker failed | — |
| `launches_failing` | three launches in a row failed | what the last one said |
| `label_collision` (server) | any active host carries `linux-sandbox`, `sbx-sandbox`, `proxmox-vm` or a label ending in `-sandbox` (its ordinary runners would match an engine job). Held on **every** host that offers an engine kind, naming the host and the label | drain that host and take the label out, or relabel it |

A hold is re-evaluated where it was found (§5.3): one from what the worker reads of the tool without making anything, at the next such reading (within 60 s, or 5 minutes for the tool, daemon, `diagnose`, sandboxes and template), after which the worker makes a full check by itself; one from a full check or from a job's own instance — `launches_failing` included — at the next full check, which `check` on the host brings about at once and no timer does — except the one automatic re-check of §5.3, once for a hold, five minutes or more after it began. (From a worker of 0.14.1 or before: at each check, every five minutes, held or passing, because that worker starts a job only on a probe younger than fifteen minutes.)

**What travels beside a hold.** The code, and at most the *name* of one fixed sentence (`shared/separation.ts` `HOLD_NOTES`). The server shows the sentence of a name it knows and nothing for anything else, so no path of the machine and nothing a tool printed reaches the server or the dashboard. What was actually seen is in the host's own log and in `check`'s output.
