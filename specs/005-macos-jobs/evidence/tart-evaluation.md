# Evaluation Record: a fresh Tart macOS guest per job

> **Every row below is REPORTED by the operator; not verified by us.** The evaluation was carried out on the owner's Mac on 2026-12-29 following [quickstart.md](../quickstart.md) section A, and reported in the owner's words; this record restates that report and adds nothing to it. No command output was saved here. No person, organisation, host or address is named; nothing on the operator's network is named.

## 1. Decision

| | |
| --- | --- |
| Decision (A-15) | **OPEN — the owner's. Neither GO nor NO-GO is recorded here.** The report says: "no NO-GO condition met" |
| Decided by | — |
| Date | — |
| Versions reported | macOS 27.2 (26B123) host · Tart 2.43.0 (Softnet 0.26.0 with it) · guest image `macos-tahoe-base`, macOS 26.6.2, runner 2.338.2 |
| Still open before the launcher is built | A-16, A-17 (pending); the second half of A-03 (the owner's) |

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
| A-11 | **Could not be measured, because the owner does not want the Mac put to sleep** | NOT MEASURED |
| A-12 | Passed with the third option. From the guest, in the order default network; `--net-softnet`; plus `--net-softnet-block=@host` — the Mac by the gateway address: reached; reached; NOT reached. The Mac by its address on the local network: reached; not reached; not reached. A service on the local network: reached; not reached; not reached. The other guest: not reached in all three. GitHub: yes; yes; only with a public DNS server set in the guest. Softnet picks a new subnet each run, so block `@host`, not a fixed address. Its set-up made the binary root-owned and setuid; running it set the DHCP lease to 600 s. No IPv6 neighbour answered | REPORTED by the operator; not verified by us · passed |
| A-13 | The guest survived its terminal closing. The `tart exec` client did not, and the loop inside the guest stopped with it. A job started this way would not survive a worker restart unless it is detached inside the guest | REPORTED by the operator; not verified by us |
| A-14 | Done. `rm-eval-base` kept until the owner decides | REPORTED by the operator; not verified by us |
| A-15 | The decision | **OPEN — the owner's** |

## 4. Rows added after the report

| Item | What | Variants | Status |
| --- | --- | --- | --- |
| A-16 | A real job with the runner detached inside the guest: a launcher reads one line from standard input, starts the runner, returns | detached by `nohup` in its own session first, a per-user launchd job second; the Mac learns the runner ended by polling for `Runner.Listener` with `tart exec`, or by the guest shutting itself down | **LIVE VALIDATION PENDING** |
| A-17 | A guest and its job across a worker restart, with a throwaway launchd agent as the parent of `tart run` | (1) plain child + `launchctl kickstart -k`; (2) with `AbandonProcessGroup`; (3) own session and process group; (4) `bootout` / `bootstrap`; (5) `tart run` as its own transient launchd job | **LIVE VALIDATION PENDING** |

## 5. What the report changed in the design

[research.md](../research.md) R15. In short: the ceiling is the constant 2 and the licence's purposes are a standing constraint; the image is the base image, Xcode out of scope; the two-minute launch ticket is kept; memory is checked by configured sizes, with this Mac as the worked example; `--net-softnet --net-softnet-block=@host` is required and DNS is set in the image; the runner is detached in the guest; no outcome is read from an exit status.

## 6. Not shown by this evaluation

Sleep (A-11). A real job end to end and a worker restart (A-16, A-17, pending). The licences of the base image's contents (the owner's). The Softnet block proved by data rather than by a refused connection. Anything through the worker itself.
