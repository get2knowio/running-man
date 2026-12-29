# Contract: The Worker's Launch Method, as the Engine Kind Needs It

The launch-method interface is being built for issue #59 (a host launching runners of more than one offering) on another branch. **This document does not define it.** §1 states what 013 needs from it, so that the two can be reconciled when it lands; §2 onwards is 013's own.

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

If the seam lands without one of these, 013's increment B begins by adding it there, not by working around it.

## 2. The method interface, as 013 would use it

Names are illustrative; the seam's own win.

| Operation | Input | Output | Rules |
| --- | --- | --- | --- |
| `describe()` | — | method name; the offerings it could provide on this machine | no side effect |
| `check()` | — | per offering: measurements (§5), or a hold (§6) | may make probe instances; removes them in every outcome; never run per launch |
| `launch(runner, secret)` | runner id and name, host mark, slot, sizes; the one-job configuration | instance id; then, when the runner ends, its exit code or unknown | the instance is made, the configuration delivered once by the method's channel, the runner started as a non-root user that can use the engine inside; any failure removes the instance before returning |
| `observe(instance)` | instance id | `running` · `exited(code or unknown)` · `absent`; and whether a job is executing | reads only |
| `remove(instance)` | instance id | removed or the reason not | idempotent; an instance already absent is success |
| `list()` | — | every instance that carries this host's mark, with the runner id in its name | never includes an instance without the mark |
| `sweep(records)` | what the journal and the server say exists | what was removed, what was left and why | removes only what matches a record and is over; reports the rest |
| `reserves()` | — | processors and memory per instance; whether the memory is this machine's | for `check` |
| `survivesWorkerRestart` | — | yes or no | S12 |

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

[research.md](../research.md) R3, written to `measured` as in [data-model.md](../data-model.md). Rules:

- Every address the probe is given reaches a command line inside the instance: only the shape of an IPv4 address and a port number is accepted.
- The connection attempt and its judgement are today's (`CONNECT_SCRIPT`, `classifyConnect`): exit 0 or "connection refused" is `reached`; a timeout or "no route" is `not_reached`; anything else `not_measured`.
- Targets: each of the host's own non-loopback IPv4 addresses on ports 22 and 9; the host's default gateway on 80 and 9; for Proxmox, the node's address on 8006 and 22 and the instance's own gateway on 8006 and 22; a second probe instance on 9; the control `github.com:443`; for sbx, one name not on the allow list on 443.
- **The baseline comes first**: a connection to `192.0.2.1:9`, an address reserved for documentation on which nothing answers. If the baseline is silence, the rule above stands. If the baseline is itself a refusal, the method answers on behalf of destinations it blocks, and a refusal proves nothing either way: each category is then judged by a **listener** instead — for the length of the probe the worker listens on one unused port of the host's own address, accepts and closes without reading, and the finding is `reached` only if a connection arrived. Where no listener can stand at the target (the local network's gateway, the hypervisor), the finding is `not_measured` with "this method answers for blocked destinations" (decision D15).
- A category is `reached` if any of its targets is.
- The engine inside: `docker info`; then a build of a two-line `FROM scratch` image from a file made inside, and a run of it; as the runner's user.
- Both probe instances are removed whatever happened; a probe never holds a slot.

## 6. Holds

A method reports a hold instead of readiness when it knows it cannot launch. Codes and when:

| Code | When | Fix shown |
| --- | --- | --- |
| `engine_tool_missing` | the tool is not on the account's path | install it (the guide's link) |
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
| `secret_channel_unavailable` | the channel's own test with a marker failed | — |
| `launches_failing` | three launches in a row failed | what the last one said |
| `label_collision` (server) | another host's label equals this host's derived label | rename one |

A hold is re-evaluated at each check: every five minutes while held, at once on `check`.
