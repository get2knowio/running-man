# Validation Evidence

**The feature is not accepted.** Release 0.9.0 builds the measuring, reporting, keeping and reading; its automated suite passes. The Linux measurement was compared with the system's own tools on one development machine. **Nothing has been run on a Mac, on a small PC, against a container engine, or on the real fleet**, and the panel does not exist yet. No simulated row may stand in for a live one.

| What | How | Status |
| --- | --- | --- |
| Linux CPU share, idle | `running-man-worker activity` beside `top -bn2 -d1` on a 4-CPU x64 machine: 0.3 % against 100.0 % idle | **Measured** (development machine, 2026-12-29) |
| Linux CPU share, two busy loops on 4 CPUs | `activity --json` `"cpu": 0.505` against `top` 50.1 % user, 49.0 % idle | **Measured** (development machine) |
| Linux memory in use | 0.42 GiB of 15.71 GiB against `free -b` total − available = 445 386 752 bytes | **Measured** (development machine) |
| `statfs` of a directory | free 29 733 298 176, total 270 553 174 016: equal to `df -B1` of the same directory | **Measured** (development machine; the directory was not an engine's, there being no engine) |
| Engine disk on a Linux host with a local engine | The engine's `DockerRootDir` found and its file system measured | **LIVE VALIDATION PENDING** |
| Engine size from `docker info` | `NCPU`, `MemTotal` of a real engine | **LIVE VALIDATION PENDING** (simulated against the suite's fake engine) |
| macOS CPU share | `activity` beside Activity Monitor's CPU tab, idle and under a job | **LIVE VALIDATION PENDING** — the runtime's tick counters on Apple Silicon are untried |
| macOS memory in use | `activity` beside Activity Monitor's *Memory Used* | **LIVE VALIDATION PENDING** — the arithmetic is from documentation; the fixture's counts are invented |
| The Mac's memory after a burst | That it stays high because the engine's VM keeps it, as the documents warn | **LIVE VALIDATION PENDING** |
| Sampling cost on the smallest host | CPU time of the worker over an hour with and without sampling | **LIVE VALIDATION PENDING** |
| Cost of `docker stats` | Not used by this release; to be measured before it is ever considered | **LIVE VALIDATION PENDING** |
| A 0.8.2 worker against a 0.9.0 server | Served as before; host reads "not reported" | Simulated, passes; **LIVE VALIDATION PENDING** |
| A 0.9.0 worker against a 0.8.2 server | Poll answered; block ignored | Reasoned from 0.8.2's parser; **LIVE VALIDATION PENDING** |
| Upgrade of a real 0.8.2 database | Migration 10 applied; nothing else changed | Simulated, passes; **LIVE VALIDATION PENDING** |
| Record size after a week, real fleet | Rows and bytes | Simulated for 10 hosts: 9 380 rows, 1.16 MB; **LIVE VALIDATION PENDING** |
| Lag of a host's newest point | Up to about 40 s, as stated | **LIVE VALIDATION PENDING** |
| The panel at 390 px and 1440 px | — | Not built; mock-up only |

## What the design read but could not try

- That the runtime's per-CPU tick counters on macOS advance as on Linux (user, nice, sys, idle, irq in comparable units).
- That `vm_stat` prints "Anonymous pages", "Pages purgeable", "Pages wired down" and "Pages occupied by compressor" under those names on the macOS versions in use, and that their sum tracks *Memory Used*.
- That a container engine on Linux reports a `DockerRootDir` readable by the worker's user for `statfs`.
- How much memory the Mac's engine VM returns, and when.

## When a run is made

Use `running-man-worker activity --json` on the host and note the tool compared against, the two numbers, and the machine's kind (operating system, architecture, CPU count) — **never its name, its owner, an address, or a repository**. Screenshots must show no host, account or repository name. Run `bun scripts/scan-evidence.ts specs/*/evidence` before committing anything here.
