# Evaluation Record: a fresh Tart macOS guest per job

> **Every row below is REPORTED by the operator; not verified by us.** The evaluation was carried out on the owner's Mac on 2026-12-29 following [quickstart.md](../quickstart.md) section A, and reported in the owner's words; this record restates that report and adds nothing to it. No command output was saved here. No person, organisation, host or address is named; nothing on the operator's network is named.

## 1. Decision

| | |
| --- | --- |
| Decision (A-15) | **GO** — the owner's words: "go on building the Tart kind" |
| Decided by | the owner |
| Date | 2026-12-30 |
| Versions reported | macOS 27.2 (26B123) host · Tart 2.43.0 (Softnet 0.26.0 with it) · guest image `macos-tahoe-base`, macOS 26.6.2, runner 2.338.2 |
| Still open before the launcher is built | the second half of A-03 (the owner's). A-16 and A-17 were run and are in section 4 |

## 2. What was read before the evaluation (not measurements)

[research.md](../research.md) R1.

## 3. What was reported

| Item | Reported | Status |
| --- | --- | --- |
| A-01 | macOS 27.2 (26B123), arm64, M4 Max, 14 cores, 36 GB, 259 GiB free before | REPORTED by the operator; not verified by us · passed |
| A-02 | Tart 2.43.0; licence FSL-1.1-ALv2, "Copyright 2022-2026 OpenAI". Its formula also installs Softnet 0.26.0 | REPORTED by the operator; not verified by us |
| A-03 (first half) | The owner is fine with Tart's licence | REPORTED by the operator; not verified by us |
| A-03 (second half) | The licences of what the image contains were not separately asked about. With Xcode out of scope this is now: the licences of what the **base image** contains | **OPEN — blocking, the owner's to answer** |
| A-04 | The licence shipped with this Mac was read and the owner said they were fine with it: "up to two (2) additional copies or instances", for development, testing during development, macOS Server, or personal non-commercial use; not "service bureau, time-sharing" or similar. No date found. Two guests ran; the third failed with "The number of VMs exceeds the system limit" | REPORTED by the operator; not verified by us · passed |
| A-05 | A different image than the checklist's: the Xcode image is 71 GB (140 GB disk), so `macos-tahoe-base` (27 GB) was chosen. The final pull took 1551 s with `--concurrency 16`, after about 6 minutes at the much slower default. About 33 GB on disk; 4 CPUs, 8 GB, 50 GB disk | REPORTED by the operator; not verified by us · passed |
| A-06 | macOS 26.6.2, native arm64, runner 2.338.2 (arm64 only, unregistered), agent running, 0 shares, UUID different from the Mac's. Xcode: not measured (and since out of scope) | REPORTED by the operator; not verified by us · passed |
| A-07 | Clone 86, 59, 53 ms; the agent answered after 26.9, 33.4, 27.2 s. `--stacked` needs the remote image name: about 20 s, 421 MB | REPORTED by the operator; not verified by us |
| A-08 | Nothing left after delete; the image still listed. A used guest took roughly 1 GB. Pruning: `TART_NO_AUTO_PRUNE` (set throughout), `--prune-limit`, `tart prune` | REPORTED by the operator; not verified by us |
| A-09 | Guest footprint 8.2 GB; `ps` RSS was unreliable (10.4 GB idle, 1.6 GB working). Free memory 68 % before load, 50 % working, 42 % with two guests, at pressure level 2 (warning). Swap went from almost 0 to 2.4 GB. Docker's limit is 23.6 GiB. A compiler and hashing loop was used instead of `xcodebuild` | REPORTED by the operator; not verified by us |
| A-10 | Hashes equal, all counts 0. The one-job runner reached "Listening for Jobs"; its registration is removed | REPORTED by the operator; not verified by us · passed |
| A-11 | **Could not be measured, because the owner does not want the Mac put to sleep** | NOT MEASURED — **NOT APPLICABLE by the owner's choice (2026-12-31)**: no sleep test will be run |
| A-12 | Passed with the third option. From the guest, in the order default network; `--net-softnet`; plus `--net-softnet-block=@host` — the Mac by the gateway address: reached; reached; NOT reached. The Mac by its address on the local network: reached; not reached; not reached. A service on the local network: reached; not reached; not reached. The other guest: not reached in all three. GitHub: yes; yes; only with a public DNS server set in the guest. Softnet picks a new subnet each run, so block `@host`, not a fixed address. Its set-up made the binary root-owned and setuid; running it set the DHCP lease to 600 s. No IPv6 neighbour answered | REPORTED by the operator; not verified by us · passed |
| A-13 | The guest survived its terminal closing. The `tart exec` client did not, and the loop inside the guest stopped with it. A job started this way would not survive a worker restart unless it is detached inside the guest | REPORTED by the operator; not verified by us |
| A-14 | Done. `rm-eval-base` kept until the owner decides | REPORTED by the operator; not verified by us |
| A-15 | GO — the owner's words: "go on building the Tart kind" | Typed by the owner, 2026-12-30 |

## 4. Rows added after the report: A-16 and A-17

Reported by the operator as: "PASS, with two requirements for the worker". Tart 2.43.0, Softnet 0.26.0. Seven workflow runs, one of which never got a runner. At the start: 75 % of memory free, pressure level 1, 2.4 GB of swap already in use.

| Item | Reported | Status |
| --- | --- | --- |
| A-16 result | Two jobs green, every step, on two fresh guests | REPORTED by the operator; not verified by us · passed |
| A-16 timings | Clone to "Listening for Jobs": 41.1 s and 35.5 s. Clone to job start: 42.5 s and 36.6 s. The launcher pipeline returned in 4.4 s and 1.0 s, including GitHub's call | REPORTED by the operator; not verified by us |
| A-16 detaching | `perl` with `fork` and `setsid` worked first time. Its shell has parent 1 and its own process group, so `launchctl submit` was not needed | REPORTED by the operator; not verified by us |
| A-16 configuration | Present in the runner's environment. Not in guest arguments or in the guest folders searched (home, temp, logs), nor in Mac arguments or the test logs. During the job the runner keeps `.runner`, `.credentials` and `.credentials_rsaparams`, and removes them at the end | REPORTED by the operator; not verified by us |
| A-16 guest agent log | `/private/tmp/tart-guest-agent.log` records `tart exec` command text, but not standard input. "Never put the value in the command" | REPORTED by the operator; not verified by us |
| A-16 (a) polling | `tart exec <guest> pgrep -f bin/Runner.Listener`: 0 while running, 1 once ended, 2 when the guest is stopped or deleted | REPORTED by the operator; not verified by us |
| A-16 (b) guest shuts itself down | `sudo -n /sbin/shutdown -h now` after `run.sh`: no password; `tart run` exits by itself, status 0 (measured in a separate guest without a job); Softnet goes too. The job was still reported green. Afterwards: 0 registrations | REPORTED by the operator; not verified by us |
| A-17 case 1 | Plain child, `kickstart -k`: guest dead within 5 s, with `tart run` and Softnet; job failed | REPORTED by the operator; not verified by us |
| A-17 case 2 | `AbandonProcessGroup`, `kickstart -k`: survived, parent became 1; job green | REPORTED by the operator; not verified by us |
| A-17 case 3 | Own session, `kickstart -k`, then `bootout` / `bootstrap` on the same guest: survived both, parent already 1; green | REPORTED by the operator; not verified by us |
| A-17 case 4a | `AbandonProcessGroup`, `bootout` / `bootstrap`: survived; green | REPORTED by the operator; not verified by us |
| A-17 case 4b | Own session, `bootout` of the parent that started it: survived; no job in this check | REPORTED by the operator; not verified by us |
| A-17 case 5 | `launchctl submit`: not needed | NOT RUN |
| A-17 survivors | The same `tart run` pid throughout, `tart list` shows running, and another process could stop and delete the guest. Softnet: a child of `tart run`, running as the normal user, never left behind | REPORTED by the operator; not verified by us |
| A-17 lost job (case 1) | GitHub showed it running for about 10 minutes, then failed it and removed the registration by itself | REPORTED by the operator; not verified by us |
| Requirement 1 | Start `tart run` in its own session, or set `AbandonProcessGroup`. Own session preferred, since it does not depend on the plist. After a restart, find guests again by name | REPORTED by the operator; not verified by us |
| Requirement 2 | Add `/opt/homebrew/bin` to `PATH`. Without it, `tart run` under launchd fails with "softnet not found in PATH". Also check that the guest answers before requesting a configuration: a first try did not, and left an unused registration that was removed | REPORTED by the operator; not verified by us |

## 5. What the report changed in the design

[research.md](../research.md) R15. In short: the ceiling is the constant 2 and the licence's purposes are a standing constraint; the image is the base image, Xcode out of scope; the two-minute launch ticket is kept; memory is checked by configured sizes, with this Mac as the worked example; `--net-softnet --net-softnet-block=@host` is required and DNS is set in the image; the runner is detached in the guest with `perl` (fork, setsid) and the guest shuts itself down when it ends; `tart run` has its own session and guests are found again by name; `tart` and Softnet's directory are recorded when the offering is enabled; the guest answers before anything is claimed; no outcome is read from an exit status.

## 6. Not shown by this evaluation

Sleep (A-11: not applicable by the owner's choice, 2026-12-31 — it stays unmeasured). The licences of the base image's contents (the owner's). The Softnet block proved by data through the worker's own probe rather than by a refused connection. The own-session start made by the real worker rather than by the evaluation's means. Anything through the worker itself.
