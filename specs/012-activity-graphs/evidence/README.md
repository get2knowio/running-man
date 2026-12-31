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
| The panel at 390 px and 1440 px | The real server over a fake GitHub with five stand-in hosts (one on worker 0.8.2, one out of contact for the last 12 minutes), 26 simulated hours; Chromium at 1440 and 390 px. All hosts, one host, three lines, four (band), old worker, out of contact, 24 h, 7 d, table, hidden, empty record, pop-up by pointer, keyboard and touch | **SIMULATED**, passes: no sideways scrolling at either width; heights 385 / 402 / 381 px at 1440 and 445 / 483 px at 390; **LIVE VALIDATION PENDING** on a real fleet |
| Touch, keyboard, reduced motion, phone sheet | Tap pins, drag moves the time, second tap or a tap elsewhere releases; ← → move a point and are announced; with reduced motion the pop-up does not glide; the phone sheet keeps focus inside and returns it on Escape | **SIMULATED**, passes |
| What the page asks for | In 16.5 s with the panel open: one `GET /api/activity?window=1h&after=…`; nothing while hidden | **SIMULATED**, passes |
| Bundle | JavaScript 402.19 → 436.35 kB (gzip 118.10 → 128.63) for the panel; CSS 28.51 → 38.69 kB (gzip 6.91 → 8.90). With the runners table's "For" column and later fixes: 437.43 kB (128.93) and 39.18 kB (9.02) | **Measured** — the panel is 10.5 kB gzip of JavaScript, 0.5 kB over SC-008's target |
| Jobs waiting across every served repository | Four jobs over four repositories of three accounts read 4; one repository not looked at reads "not known" | Simulated, passes; **LIVE VALIDATION PENDING** |
| How soon a busy runner's job is known | Repository's runner: repository at once, job address ≤ 5–20 s, workflow name at the observer's next look (~1 min). Group's runner: repository and address ≤ 20 s for any repository of the group (25 s and more before the fix) | Simulated with the suite's clock; **LIVE VALIDATION PENDING** |
| The "For" column | Busy and idle rows for one repository, several repositories and a group (with "not known yet"), the runner's page and Recent runners, at 1440 and 390 px | **SIMULATED**, passes; the runners table scrolls sideways at 390 px as it did before |

## Where the built panel differs from the mock-up

- Jobs waiting moves in steps of about a minute and can read "not known" for a stretch.
- The 7-day axis reads −7 d, −5¼ d, −3½ d, −1¾ d, now: the mock-up's −5 d and −2 d were not where they were drawn.
- The selector is 360 px wide (330), and describes each host as the hosts table does ("Linux ARM64 Docker · 3 slots").
- The table has a memory-average column the mock-up lacked, and its first row reads "All hosts", not "Fleet".
- On a phone the panel is about 20 px shorter; the words "out of contact" are left off a hatched stretch too narrow for them.
- "update" leads to the hosts table; there is no "simulated data" note.

## What the design read but could not try

- That the runtime's per-CPU tick counters on macOS advance as on Linux (user, nice, sys, idle, irq in comparable units).
- That `vm_stat` prints "Anonymous pages", "Pages purgeable", "Pages wired down" and "Pages occupied by compressor" under those names on the macOS versions in use, and that their sum tracks *Memory Used*.
- That a container engine on Linux reports a `DockerRootDir` readable by the worker's user for `statfs`.
- How much memory the Mac's engine VM returns, and when.

## When a run is made

Use `running-man-worker activity --json` on the host and note the tool compared against, the two numbers, and the machine's kind (operating system, architecture, CPU count) — **never its name, its owner, an address, or a repository**. Screenshots must show no host, account or repository name. Run `bun scripts/scan-evidence.ts specs/*/evidence` before committing anything here.

## A result that somebody else observed: REPORTED

A result this project did not observe itself is never written as confirmed and never left out. It is recorded as **reported**, in the status cell of its row, in exactly this form:

```
**REPORTED by the operator, YYYY-MM-DD; not verified by us**: <what was reported, in the reporter's own terms>
```

The rule:

- The date is the day of the run as it was reported. A file whose summary line gives the date once may leave it out of its rows, and then says so in that summary.
- A row keeps what the report said it did **not** show, and any deviation from the step as written.
- **PASSED** is only for a run whose output is in this folder. A reported row never makes a report read accepted, and a row nobody reported stays **LIVE VALIDATION PENDING**.
- Nothing is reconstructed: a value enters only from the operator's own notes or pasted output. Not from memory, and not from a summary of a conversation. Without them the row stays pending.
- No real repository, organization, person, host name or address: placeholders such as `<owner-1>/<repo-1>` and `host-1`.
- Run `bun scripts/scan-evidence.ts specs/*/evidence` before committing.
