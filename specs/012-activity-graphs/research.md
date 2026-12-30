# Research: Activity Graphs — what to show, what to measure, how it travels, where it is kept, how it is drawn

**Date**: 2026-12-29 · **Feature**: `012-activity-graphs` · **Release**: 0.9.0 (the plumbing), the panel after the owner chooses from the mock-up

Every decision below was **decided by the design, for the owner to confirm**. Each gives what was chosen, what else was looked at, and why. What was measured here was measured on the development machine (Linux x64, 4 logical CPUs, 15.7 GiB, no container engine); **nothing was measured on a Mac, on a small PC, or against a running engine**, and each such gap is named where it matters and listed in [evidence/README.md](./evidence/README.md).

## (a) What to show

The owner's goal, in their words: "understand at a glance our activity but also its impact on the underlying systems". Two questions, then: *how much work is there, and is any waiting?* and *what did it cost the machines that took it?*

**Chosen**

| Shown | Why it earns its place |
| --- | --- |
| Runners by state over time, summed over the fleet: busy, starting, idle, against the slots the hosts offer | Activity. The same three states, in the same colours, as the slot marks of the hosts table |
| Jobs waiting for a self-hosted runner in the served repositories | The owner's two priorities meet here: a job that waits is either slower than it need be or about to go to a paid runner. Known to the server already (the job observer, 010); "not known" is kept apart from zero |
| Per host: CPU busy as a share of all its logical CPUs | Impact. The one CPU number that means the same on macOS and Linux |
| Per host: memory in use as a share of its memory | Impact, and the measure most likely to explain a failed job on a small machine |
| Per host: its own runners by state, and whether it was in contact | Ties the fleet picture to a machine: which host took the burst |
| Peaks beside averages in the 24 h and 7 d views | An average over 30 minutes hides the two minutes a 4-core PC spent at 100 % |

**Measured now, not drawn in the first panel (speculative — the mock-up may or may not want them)**: free space where the engine keeps its data (Linux hosts with a local engine only); the engine's own CPU count and memory (`docker info`), which on a Mac is the size of the Linux VM its runners live in.

**Looked at and not chosen**

- *Load average.* Not comparable: Linux counts tasks waiting on disk, macOS does not; and it is a count, not a share, so a 10-CPU Mac and a 4-CPU PC cannot share a scale. Not sent.
- *Per-runner CPU and memory.* The best answer to "which job did this", and the natural next step. Two ways to get it: `docker stats` (a subprocess per sample that itself takes one to two seconds and costs CPU on the engine — its cost could not be measured here, there being no engine), or reading the containers' cgroup files (Linux hosts only; on a Mac they are inside the engine's VM, out of the worker's reach). Neither could be verified on this machine, so neither is built; the wire format leaves room (the block is versioned and additive). Deferred — see tasks.md.
- *Network and disk throughput, temperature, swap.* Each needs a different source per OS, none is comparable across them, and none answers the two questions better than CPU and memory do.
- *Jobs completed per hour, queue time percentiles.* Useful, but they are a history of jobs rather than of the fleet's state; the Spend page already holds the job history. Not part of this feature.

## (b) Which host measures are honest and comparable between macOS and Linux

**Chosen**

| Measure | Linux | macOS | Same meaning? |
| --- | --- | --- | --- |
| CPU busy, 0–1 | First line of `/proc/stat`, two readings: `1 − (Δidle + Δiowait) / Δtotal`. Time stolen by a hypervisor counts as busy (the machine did not have it) | The per-CPU tick counters the runtime exposes (`os.cpus()`), summed, two readings: `1 − Δidle / Δtotal` | Yes: the share of all logical CPUs that were not idle over the interval |
| Memory in use, bytes of total | `MemTotal − MemAvailable` from `/proc/meminfo` | `vm_stat`: (anonymous − purgeable + wired + occupied by the compressor) pages × page size; total from the machine | Close: both are "what could not be given to a new program without swapping or killing". It is what Activity Monitor calls *Memory Used* and what `free` calls *used + shared* (strictly, total − available) |
| Logical CPUs | counted | counted | Yes |
| Free space of the engine's data directory | `statfs` of the engine's `DockerRootDir`, only when the engine is reached over a local socket | **not measured** | — |

**Caveats, stated in `docs/activity.md` and wherever the number is shown**

- **On a Mac the runners are not processes of the Mac.** They run inside the container engine's Linux VM. The Mac's CPU share includes that VM's work, so it is the honest number for "how hard is this Mac working". The Mac's memory in use includes whatever the VM has claimed, and **a VM does not hand memory back promptly when jobs end**: memory stays high after a burst. That is the machine's real state, not an error, but it must not be read as "jobs are still using it". The engine's own size is reported so the panel can say "engine VM: 8 CPUs, 16 GiB".
- **Disk on a Mac** is inside that VM's disk image; the Mac's own free space says nothing about how full the engine is. Not measured rather than measured wrongly.
- **A Linux VM host** sees only its own virtual CPUs; steal time is counted as busy so that a starved VM looks starved.
- **Sleep or a stopped process** makes two readings span a long time. A share is sent only when the readings are between a quarter of and three times the sampling interval apart; otherwise that sample has none.
- **The first sample has no CPU share** (one reading is not an interval). Absent, never zero.

**Verified here (Linux x64)**: idle, the command printed 0.3 % while `top` showed 100.0 % idle; with two busy loops on 4 CPUs it printed 50.5 % while `top` showed 50.1 % user and 49.0 % idle; memory 0.42 GiB in use against `free -b` total − available of 445 MB; `statfs` of a directory equal to `df -B1` to the byte.

**Not verified**: everything in the macOS column. `os.cpus()` tick counters on Apple Silicon under this runtime, and the `vm_stat` arithmetic against Activity Monitor, are from documentation; the test fixture `worker/testdata/darwin-vm_stat.txt` is in the documented format with invented counts, **not a capture from a Mac**.

**Looked at and not chosen**: `os.freemem()` (on macOS it is the free list only — a healthy Mac shows 1–2 % free, which reads as an alarm); `os.loadavg()` (see (a)); `top -l 1` on macOS (about a second of CPU per call, and prose to parse); `sysctl vm.loadavg`, `memory_pressure` (a level, not an amount); `docker stats` for the host's own numbers (it measures containers, not machines).

## (c) How it travels

**Chosen: an optional, versioned block on the poll the worker already makes.** The worker takes a sample every 15 s on its own timer, keeps at most 32 it has not yet had accepted, and sends them as `activity` (`v: 1`) in its next poll. Each sample says how long ago it was taken (`agoMs`), never a clock time: the host's clock is not trusted. The worker forgets samples only when that poll was answered. The server reads the block as untrusted input, places each sample at `now − agoMs` by its own clock, and takes only samples at least 7.5 s after the newest it already has from that host, so a resend is counted once and nothing can be written into the past.

- No new endpoint, no new credential, no new connection: the poll is already authenticated per host, already limited to 16 KiB (32 samples are under 3 KiB), and already answered within 25 s.
- A server before 0.9.0 ignores the block; a worker before 0.9.0 does not send it and its host shows "not reported". Either side can be upgraded first.
- **Lag**: the poll is held up to 25 s, so a sample is 0–25 s old when it leaves and the chart's newest point for a host can be up to about 40 s behind. Stated, not hidden: the runner counts are the server's own and are never behind.

**Looked at and not chosen**

- *A separate `POST /worker/v1/activity` every 15 s.* Fresher by up to 25 s, at the price of a second request stream per host, a second place to rate-limit and authenticate, and a second thing to break. The lag does not change any decision the chart supports.
- *The server pulling from hosts.* Hosts are behind NAT and the server never connects out to them; that rule stands.
- *Prometheus `node_exporter` plus a scrape.* The standard answer, and wrong here: it adds a service to every host and a time-series database to a deployment whose whole installation is one container and one binary per host.
- *Sending only the latest sample.* Loses every sample taken while a poll was being held or the network was away; buffering 32 covers eight minutes.
- *Wall-clock timestamps from the host.* A host with a wrong clock would write into the future or the past.

## (d) Where it is kept

**Chosen: the server's SQLite database, three resolutions, aggregated as it is written.** Migration 10 adds three tables and changes nothing else. Each sample is added into its point in all three resolutions when it arrives (a sum, a count and a maximum), so nothing is ever recomputed or compacted; rows past a resolution's reach are deleted every ten minutes.

| Resolution | One point | Kept | Serves | Points per host |
| --- | --- | --- | --- | --- |
| fine | 15 s | 75 min | 1 h view (240 points) | ≤ 301 |
| medium | 5 min | 25 h | 24 h view (288 points) | ≤ 301 |
| coarse | 30 min | 7 d + 1 h | 7 d view (336 points) | ≤ 339 |

At most **941 rows per host**. **Measured** by writing eight simulated days for 10 hosts through the real functions: 9 380 rows, 1.16 MB in the three tables and their index (a 1.5 MB database file), 1.66 ms per 15-second tick for all ten hosts together (61 upserts in one transaction), the slowest tick 33 ms. The size does not grow with time.

**Looked at and not chosen**

- *In memory only.* Simplest, and the 7-day view would be empty after every restart or upgrade — exactly when the owner looks.
- *Raw samples, aggregated on read.* 10 hosts × 7 days × 5 760 samples a day is 400 000 rows to keep and to scan for the week view; and pruning by age would have to keep them all.
- *A time-series database, or files of round-robin data.* A second store to back up, upgrade and reason about for a megabyte of data.
- *The existing runner and job tables as the source.* They can reconstruct busy time from job records, but not idle or starting counts as they were, nor contact, and nothing about the machines.

**Another feature not yet built also plans a "migration 10".** Migrations are numbered by the order they land: whichever merges second becomes 11, and its documents and tests must be renumbered then.

## (e) How it is drawn

**Chosen: hand-written SVG, no chart library.** The panel needs four mark types (a stepped stack, a line, an area, a band), one shared crosshair, and a table twin. The frontend has no chart dependency today (built: 401.83 kB of JavaScript, 117.99 kB gzip; 28.51 kB of CSS, 6.91 kB gzip).

**Measured bundle cost** (each built alone and minified with the same bundler, a minimal chart of the kind needed; the React baseline subtracted where the library needs React):

| Candidate | Version | Added JavaScript | gzip | Notes |
| --- | --- | --- | --- | --- |
| **Hand-written SVG** *(finalist, chosen)* | — | **≤ 21.8 kB** | **≤ 7.7 kB** | The figure is the mock-up's whole script — three layouts and the data simulator — so the one chosen layout as a component will be less. Exactly the marks wanted; the app's own tokens; accessible text is ordinary HTML |
| **uPlot** *(finalist, runner-up)* | 1.6.32 | 53.4 kB + 1.7 kB CSS | 23.2 kB + 0.7 kB | Canvas; very fast; cursor sync across charts built in. Stacked steps, hatching for "out of contact" and the slot band need plugins or hand drawing on its canvas anyway; canvas text is not selectable or readable by a screen reader, so the table twin carries all of that |
| Chart.js (tree-shaken to line + fill + tooltip) | 4.6.4 | 176.7 kB | 60.6 kB | Canvas; no cross-chart cursor without a plugin |
| Recharts | 3.11.3 | 453.2 kB | 129.4 kB | SVG and React-native in style, but more than doubles the bundle |

With 240–336 points per series and at most a few dozen series, SVG paths are well inside what a phone draws without effort (each series is one path element, not one element per point). uPlot would be the choice if the fine view ever held thousands of points per series or dozens of hosts.

**Layout**: three options were mocked up first — **A** lanes on one shared time axis (the design's recommendation), **B** one stacked chart with a heat strip per host, **C** headline numbers with sparklines. Having seen them the owner asked for full-width charts that default to all hosts, a dropdown of checkboxes to choose hosts, and a pop-up that follows the pointer with per-host numbers. That is **layout D**, mocked up and awaiting confirmation:

| Selection | Runners chart | CPU and memory | Why |
| --- | --- | --- | --- |
| All hosts (default), or four and more | Busy and starting stacked; idle is the empty room up to the line of runners that exist; slots as a dashed line | Each its own chart, 0–100 %: a band from the least to the most loaded reporting host, the mean weighted by size (CPUs, GiB) as a line; the highest host named; "n of m hosts reporting" | A mean alone hides the saturated machine; the band's top edge is that machine. In the 24 h and 7 d views the top edge is the highest *peak* |
| One host | The same, against its own slots | Its line with a light fill; the axis is its own CPUs or GiB; the caption gives real amounts; one line of machine facts beneath (engine size, engine disk) | The drill-down the owner asked for; engine and disk earn a line of text, not a chart |
| Two or three | The selection's total | One line per host, named at the line ends | Comparison of a few machines is what lines are for |

- **Why three lines and not four.** Lines cross, so every pair of colours must be told apart. The palette validator passes three (violet `#6a4ce2`, orange `#d9541a`, teal `#008f73`: worst pair ΔE 11.5 under colour-blind simulation, 27.0 in normal vision, all at least 3:1 against white) and fails every set of four that was tried (the best failing at ΔE 3.6). A fourth host therefore goes back to the band. A host keeps its colour while it stays selected. Runner-state blue and amber are never used for a host.
- **Rejected for four and more: small multiples** — one small chart per host is layout A again, and grows with the fleet, which is what the owner moved away from. **Rejected: a dual axis** putting CPU and memory in one chart, and **one chart with both** as two lines per host (six lines for three hosts).
- **Jobs waiting** has a thin lane of its own under the runners, scaled to its own peak (in the first mock-up it shared the runners' scale and overran it). It is a fact about the fleet: with hosts selected it stays, labelled "all hosts". **Rejected**: hiding it (it is the reason the selected host was busy) and dimming it (looks disabled).
- **Idle** is not a filled colour. In the first mock-up a pale green failed the validator's lightness and chroma checks; as the unfilled remainder the question does not arise, and the two filled states (blue, amber) pass.
- **The selector** is a button ("All hosts", a host's name, "3 of 5 hosts") that discloses a group of checkboxes: "All hosts" first, then each host with a status dot, a few words of kind, "not reporting" or "out of contact" where true, and "only". Unchecking the last host returns to all. On a phone it is a sheet from the bottom. **Rejected**: a native multi-select (unusable on desktop, no marks), tabs per host (does not scale, no multi-selection), chips (wrap badly at 390 px).
- **The selection goes in the address** (`?sel=` with host ids, beside the window) by replacing the current history entry, and is remembered in the browser; the address wins. Host ids are opaque and already in every API answer; no name goes in the address.
- **The pop-up** follows the pointer beside a guide line drawn through all four charts, flips to the left where there is no room, stays inside the panel, and takes no pointer events. It lists the selection's hosts — the most loaded first for the band view, the selection's order otherwise — at most eight, then "+ n more". For an aggregated point it gives the average and the peak. From the keyboard the arrow keys move the guide and the pop-up sits at the top of the charts; by touch a tap pins the guide and the same content appears as a block under the charts (under a finger it could not be read), with a second tap or a tap elsewhere releasing it. A polite live region carries one line after the guide has rested 0.6 s; the table view remains the full alternative. The 50 ms glide is dropped under reduced motion.
- **Heights as built**: 385 px at 1440 px (402 px for one host, 381 px for three lines), 445 px at 390 px (483 px); pinned block on a phone 684 px in all.
- **Heights** in the mock-up: 385 px at 1440 px wide (402 px with one host's facts line), 465 px at 390 px (503 px); the pinned block on a phone adds about 240 px while it is shown.
- **What the record needs for D**: nothing more per host — the selection's sums, the band and the weighted mean are computed in the page from the per-host series and facts of one `GET /api/activity` answer. One thing was missing: the most runners busy at once over the *fleet* for an aggregated point (the sum of the hosts' own peaks overstates it), added as `fleet.busyPeak`. For a partial selection that figure cannot be exact and is not shown.

**Colour**: busy and starting keep the hosts table's colours (validated together: pass; the amber is 2.2:1 against white, so it always has a labelled key and the table view). CPU and memory are ink and slate in the one-host and band views, not hues: status colours stay reserved for status. The app has **no dark theme**, so none is designed.

## (f) How it updates

**Chosen: the page asks `GET /api/activity` when it opens and when the window is switched, then every 15 s asks for the tail only (`after=<start of its last point>`), while the tab is visible.** The newest point is replaced and new ones appended; the chart is not redrawn from nothing and the crosshair stays where it is.

**Corrected after the first real data (0.9.0):** `after=<start of its last point>` contradicted the lag stated under R2. A host's samples arrive with its next poll, up to about 40 s after they were taken (and up to 15 minutes after an outage), and are placed back at the moment they were taken: in points the page had already fetched as empty and never asked for again. A page left open lost most of every host's measurements. The tail is now asked from `MAX_SAMPLE_AGE_MS` (15 minutes) before the page's last point — the oldest a sample can be when it is taken — so about 62 points of the hour, a few kilobytes for a few hosts.

- The activity record is **not** put in the dashboard's snapshot, and recording a sample does **not** publish on the event stream: a fleet of ten hosts would otherwise push a full snapshot to every open dashboard forty times a minute.
- The answers are small. Measured through the real route with two hosts and every point filled: 1 h 24.9 kB (2.7 kB gzip), 24 h 29.6 kB (4.6 kB), 7 d 34.1 kB (4.4 kB); the 15-second tail 1.2 kB (0.4 kB). About 12 kB more per host before compression.

**Looked at and not chosen**: pushing points over the existing event stream (couples chart traffic to state traffic; a tail request every 15 s is simpler and costs less than the stream's keep-alive); a WebSocket (a second transport for one panel); refetching the whole window every time (wasteful on a phone connection, and it makes the chart flicker).
