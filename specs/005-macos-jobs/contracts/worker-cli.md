# Contract: Worker CLI — what the macOS offering adds

> **Revised on 2026-12-29 onto hosts and offerings.**

## 1. Commands

| Command | Does |
| --- | --- |
| `running-man-worker check` | as today, and for this offering: tool and version, the image, the session, running guests (whose they are), the memory sum of [research R6](../research.md); with `--probe`, makes one probe guest, measures inside it and removes it |
| `running-man-worker check --macos-image <name>` | the same probe against another local image, for the update routine ([research R4](../research.md)); changes nothing |
| `running-man-worker limit --offering macos/arm64/tart-vm [<n>]` | shows or sets how many guests the owner allows, from 1 to the ceiling. Accepts any offering key the worker reports; without `--offering` it is the host's maximum, as today |
| `running-man-worker macos image [<name>]` | shows or sets which local image guests are cloned from (default `running-man-macos`); refuses a name that does not exist or is not a macOS image by `tart get` |

There is deliberately **no** command that installs Tart or Softnet, pulls an image, or accepts a licence. The documentation gives the owner the commands to run themselves.

Local settings live in the worker's own configuration file, which `remove` deletes.

## 2. The only argument lists the method may run

Asserted by tests over a recording command runner; anything else is a failure.

```text
tart --version
softnet --version                                      (or the absence of the program: measured, never installed)
tart list --format json
tart get <name> --format json
tart clone <image> running-man-<runner id>            (env: TART_NO_AUTO_PRUNE=1)
tart run running-man-<runner id> --no-graphics --no-audio --no-clipboard --net-softnet --net-softnet-block=@host
                                                       (in its own session: the command runner's `detached` start; PATH = the recorded Softnet directory, then the system's)
tart exec running-man-<runner id> /bin/bash -c '<fixed measurement script>'
tart exec running-man-<runner id> /bin/bash -c '<fixed probe script>' <address> <port>     (check only; shapes validated)
tart exec -i running-man-<runner id> /bin/bash -c '<fixed launcher>'      (stdin: the one-job configuration; returns when the runner is up)
tart exec running-man-<runner id> /usr/bin/pgrep -f bin/Runner.Worker     (is a job executing: 0 yes, 1 no, else unknown)
tart stop running-man-<runner id>
tart delete running-man-<runner id>
```

Never: `--dir`, `--net-host`, `--net-bridged`, `--net-softnet-allow`, `--net-softnet-expose`, `--vsock-socket`, `--disk`, `--root-disk-opts`, `--nested`, `--rosetta`, a `tart run` without both network flags, `pull`, `push`, `login`, `set`, `prune`, `sudo`, and no name that does not begin `running-man-` except the image in `clone` and `get`.

The network flags are those the evaluation reported as needed (A-12). `tart` is always the absolute path recorded by `running-man-worker macos enable`, never a name looked up. The launcher (bash and perl: fork, setsid) and the own-session start are as A-16 and A-17 reported.

## 3. Mapping to the launch method

| `LaunchMethod` | For this method |
| --- | --- |
| `offerings()` | §1 of [worker-api.md](./worker-api.md) |
| `measure({ purpose: "check" })` | host side (tool, Softnet, image, session, disk), plus a probe guest: the measurements inside, DNS and GitHub, and the word that must not arrive ([research R11](../research.md)) |
| `measure({ purpose: "launch" })` | host side only (the guest is measured in `ready`) |
| `sweep` | delete guests in the ledger whose runner is over; never a probe younger than five minutes |
| `place` | the ceiling and the memory rule |
| `ready` | clone, run in its own session, wait until the guest answers (at most 90 s), measure inside — all before any claim |
| `run` | the launcher with the configuration on standard input; it returns `started` or `failed`; the runner's exit is then the guest no longer running, reported with an unknown exit code |
| `list`, `remove`, `removeInstance`, `wait`, `job` | `tart list`; stop and delete; the guest no longer running; whether `Runner.Worker` exists in the guest (no answer: unknown) |

## 4. As built on 2026-12-30 (increment B): where the build differs from the sections above

| Above | As built |
| --- | --- |
| `check --probe`, `check --macos-image`, `macos image` | `running-man-worker macos status [--probe] [--json]` measures and, with `--probe`, makes the test guest; `macos enable [--image <name>]` pins the image as it is. The other three are not built |
| `macos enable` | also `--acknowledge-own-use` (FR-027: nothing is started before it) and `--own-session runtime\|perl` (how a guest is started in a session of its own; `runtime` is the default, `perl` the one fallback built) |
| the default maximum of the kind | 0 until the owner sets it with `limit --offering macos/arm64/tart-vm <0-2>` |
| §2, the argument lists | one more: the **test** guest only is started once without `--net-softnet-block=@host` (still on Softnet), as the control that shows the probe can see an arrival. A job's guest is never started that way. Also `shasum`, `stat` and `test -x` on the image's files and on `softnet`, and `df`, `sysctl` for disk and memory |
| the image's digest | the worker's own fingerprint of the local image's files (configuration, NVRAM, and the disk's size and modification time); not a registry digest. Whether it is stable on a Mac is row T-22 of the checklist |
| the seam | `LaunchMethod.outlives` and `RunOutcome.left`: the loop leaves a started runner of such a method when the worker stops (FR-031), and still removes a container. `RunOutcome.exitCode` may be `null`; the server then settles the job from GitHub's record (FR-030), waiting 30 s for it before calling the job lost |
| the host's "Last check" | stays that of its containers; this kind's check is said with the kind |

## 5. As revised on 2026-12-30 onto main with the engine kind (013), and after its two security reviews

Where this section and an earlier one differ, this one is what is built.

| Earlier | As built now |
| --- | --- |
| §2, the argument lists, asserted by tests over a recording runner | an exact **allow list in the worker** (`worker/methods/tart-allow.ts`): every `tart` call the method makes is checked against these shapes before anything is run, and anything else is not run. Fuzzed in `worker/methods/tart-allow.test.ts` |
| `tart exec <guest> /usr/bin/pgrep -f bin/Runner.Worker` (0 yes, 1 no, else unknown) | `tart exec <runner guest> /bin/bash -c '<fixed job script>'`, which prints `job=running`, `job=none` or `job=unknown`. Only exit 0 with exactly one of the first two is an answer; a failed tool or an empty answer is "unknown", never "none" |
| the probe: one blocked start, then one control | three starts of one test guest: control (no block), blocked, control again. `tart exec -i <test guest> /bin/bash -c '<fixed probe script>' probe <full\|send> <port> <IPv4…>`, the words (one for each address and start) on standard input. The script ends with `probe=done` and says what it tried; without that its answer is not read. "Not reached" needs both controls, a completed script, and a listener that could have received throughout; else "not measured" |
| the Mac's other addresses | tried the same way and reported as `sep.own`: `not_reached` only with their own controls, else `not_measured` (shown, not a hold); `reached` holds |
| what the probe found is kept in `macos-probe.json` | kept in the worker's memory only, with a monotonic time. Made again when 30 minutes old, when it proved nothing, and for a newly pinned image. No guest is started on one older than 60 minutes. `macos status` without `--probe` therefore says that it made no test |
| a runner has ended when its guest is not running in `tart list` | …on **two** listings a pause apart. One failed, empty or unknown-shaped listing is "cannot tell". The same for `list`, `sweep` and before any `tart delete` |
| `tart list` entries without a state read as stopped | a listing with any entry of unknown shape is not read at all |
| the image's fingerprint is compared when the kind is offered | also when a place is given and immediately before `tart clone` |
| `hold_detail`, `sep.observed`: text | the key of a fixed sentence (`MACOS_NOTES` in `shared/macos.ts`); sums are composed by the server from `memory`, `disk_free_gb`, `disk_needed_gb`, each of a checked shape. What a tool printed is in the worker's log on the Mac only |
| the view: `held`, `measuredLines` | `guest: { hold, lines }` on the offering, beside main's `engine`; the hold itself is main's `OfferingHold`, read by main's `engineHold` (which now also covers this kind: a kind "with gates of its own" is any that is not a container) |
| `limit --offering` of this kind | main's one command, with a ceiling for each kind (this one: 2) |
| free disk | `disk_free_gb` and `disk_needed_gb` in this kind's own measurements, shown on its card. The host's Activity sample is unchanged |


## 6. As revised on 2026-12-30 after the independent security review of the kind

Where this section and an earlier one differ, this one is what is built.

| Earlier | As built now |
| --- | --- |
| a test is made whenever fewer than two machines run | **never while a guest of this Mac holds a runner**, with a job or without; and no guest is given a runner while a test guest exists. Both are decided and written in one step under a lock file (`vms.json.lock`) beside the ledger, which the service and `macos status --probe` share. `place` and `ready` refuse with the fixed reason "a test … is under way or due" |
| a test is made again when 30 minutes old | …while no guest holds a runner. At 45 minutes the kind closes: hold `test_pending` with the detail `guests_present` (said plainly, not as a fault). The server then plans the offering with room for none — the runners without a job are withdrawn by its usual path, busy ones finish — and leaves the operator's target as it is (`makesRoomForTest`, `src/core/offerings.ts`). No guest is started on a test older than 60 minutes |
| `macos status --probe` | refused (exit 2), with the reason, while a guest of this Mac holds a runner or another test is under way |
| the probe script sends its words, then looks at DNS and GitHub | under the block it first shows the guest's network to work (up to six tries, two seconds apart), then sends, and sends once more four seconds later; `sent_live=1` says so, and without it nothing was "sent". It also tries IPv6 (`nc -6` to the guest's IPv6 gateway, `v6_tried`) and one question over UDP to port 53 of the gateway address (`udp53=answered\|silent\|unknown`) |
| the listener is on `0.0.0.0` for the whole test | one listener for each address under test — the guest's gateway address as the guest reports it (which must be an address of this Mac, else `gateway_not_ours`), each of the Mac's own addresses tried, and its IPv6 address on the guest's link — on one port, open only while the script of one start runs |
| `sep.host`, `sep.own` | `sep.host` is TCP over IPv4 to the gateway address and nothing else; `sep.own`, `sep.v6`, `sep.udp53` are each reported by themselves, each needing its own control for `not_reached`; `reached` on any of the four holds. `sep.own` is `not_measured:<n>` where `n` of the Mac's addresses were not tried (a test tries 8) |
| report keys `softnet`, `image_id` | dropped, to make room: a report carries at most `MAX_MEASURED_KEYS` (32) keys, `MACOS_KEYS` is exactly that many, and a key added without one taken away does not compile (`MACOS_KEYS_FIT`) |
| `tart` is run with `PATH` and `TART_NO_AUTO_PRUNE` added to the worker's environment | with an environment that is **only**: `PATH` (the recorded Softnet directory, `/usr/bin:/bin:/usr/sbin:/sbin`), `TART_HOME` as recorded by `macos enable`, `TART_NO_AUTO_PRUNE=1`, and `HOME`, `USER`, `LOGNAME`, `TMPDIR` of the worker (`RunOptions.envOnly`) |
| `shasum`, `stat`, `test`, `df`, `sysctl`, `tail` | by absolute path: `/usr/bin/shasum`, `/usr/bin/stat`, `/bin/test`, `/bin/df`, `/usr/sbin/sysctl`, `/usr/bin/tail`; and `/bin/sh -c '<fixed text>' sh <disk>` for the first and last MiB of the image's disk |
| no bound on a `tart` call | a bound by shape (`TART_BOUNDS_MS`: version 10 s, list/get 20 s, clone 180 s, run 20 s, stop 45 s, delete 60 s, exec job 15 s, exec measure 20 s, exec launcher 60 s, exec probe 150 s) with a stop signal; a call that runs out reads as exit 124, "no answer". A guest whose agent timed out is not asked again for 5 minutes; Tart itself not for 1 minute |
| `macos enable` runs `tart --version` and `tart list` itself | through the same function as every other `tart` call (`createTart`): allow list, environment, bound |
| the image's fingerprint: configuration, NVRAM, disk size and modification time | and the SHA-256 of the first and of the last MiB of the disk. Still not the whole disk |
| a test counts for the image's fingerprint | for a digest of: the fingerprint, Tart's version, the SHA-256 of the `softnet` program, the paths of both, Tart's home, and both sets of start flags. Cleared on a reconciliation caused by a wake, and when wall and monotonic clocks disagree on its age by more than 60 s |
| the ledger entry is written before the clone | after a listing showed no machine of that name (else the launch is declined with `name_taken` and that machine is never touched), and before the clone |
| the ceiling of 2 is the worker's | one constant, `MACOS_GUEST_CEILING` in `shared/offerings.ts`; the server reads a reported maximum of this kind as at most that (`parseOfferingReport`) |
| a test guest left behind is removed after 5 minutes | once older than a whole test can take (`PROBE_STALE_MS`, 23 minutes); until then it keeps the kind closed |

## 7. As built on 2026-12-31: the image commands, and another process at the same moment

Where this section and an earlier one differ, this one is what is built. Nothing here was run on a Mac.

| Earlier | As built now |
| --- | --- |
| §1 `check --probe` | not built: `macos status --probe` is that test, as §4 says |
| §1 `macos image [<name>]` | built. Without a name: the image, the fingerprint it was pinned as and the one it has now, in full; no `tart` call; exit 3 when they differ; `--json`. With a name: `tart list --format json` and `tart get <name> --format json` through `createTart` (both already in §2), then the worker's fingerprint of that image's files; refused when the name is not listed, is not macOS by `tart get`, is not the shape of a name, or is the shape of a guest's name. It never pulls, clones or changes an image |
| — | `macos image <name>` writes **only while the record of the worker's guests is empty** (no guest with a runner, no test guest), decided and written as one step under the record's lock file. An unreadable record refuses |
| — | after it, the running worker needs no restart: it reads what is recorded at every look, its last test was of another image (the basis of a test includes the fingerprint), so the kind is held until its own test has passed with a test guest made from the new image |
| §1 `check --macos-image <name>` | built as an option of `check` that the kind answers (a build without the kind refuses it): the test of `macos status --probe`, made by a method that is given what is recorded with that image in its place, in memory only. Nothing is written to what is recorded; the test guest is recorded and removed like any other, and the same refusals apply (a guest that holds a runner, another test, no free place) |
| §2 the argument lists | no new shape: every call of the three commands is one of §2's (`list`, `get`, and for the test those of the probe), with the candidate as the image that `clone` may name |
| `macos disable` reads the record, then removes what was recorded | as one step under the record's lock |
| — | a launch or a test reads what `macos enable` recorded **again** after it recorded its guest and before it clones: where it changed in between (the image, its fingerprint, the paths, the acknowledgement) or is gone, the record is taken back, nothing is made, and the launch is declined with fixed words |
| a removal that sees two listings differ answers "not removed" | two that differ are another actor's work under way: it looks again, at most two more pairs, and still needs two that agree before it deletes or says gone. A guest found gone is answered as removed. A listing that was not answered is never looked past |
