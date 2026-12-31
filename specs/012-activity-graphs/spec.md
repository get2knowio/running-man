# Feature Specification: Activity Graphs — the Fleet's Work and Its Cost to the Machines, at a Glance

**Feature Branch**: `claude/activity-graphs` (feature directory `012-activity-graphs`)

**Created**: 2026-12-29

**Status**: Draft. The measuring, reporting, keeping and reading of activity are built as release 0.9.0 (simulated and measured on one Linux machine; live validation pending). **The panel on the home page is built** in layout D, as the owner approved it from the mock-up, and the runners table says where a busy runner's job comes from. Checked in a browser against the real server with stand-in hosts; nothing has been seen on a real fleet.

**Input**: The owner's request, in their words (2026-12-29, relayed by the coordinating session):

> "Let's add some graphs to the top of the dashboard/homepage -- like a real-time graph showing system load (either CPU or Mem or both?) for our hosts, and runner active counts, etc. (research the most appropriate options). The goal is to understand at a glance our activity but also its impact on the underlying systems. If we need to update our workers to send more advanced "heartbeat" info that's fine too."

On record from earlier features: the fleet is small and mixed (an Apple Silicon Mac offering two slots, a Linux x64 virtual machine offering one, several small PCs to come, of mixed operating system and architecture); runners are disposable Linux containers; the owner's priorities are to stop spending on paid runners, then availability; the owner often looks at the dashboard on a phone.

## Overview

The dashboard today says what is true *now*: which hosts are paired, how many runners each holds, what state each is in. It does not say what happened ten minutes ago, whether jobs waited, or what the work did to the machines — whether the small PC that took three jobs in a row ran out of memory doing it.

This feature keeps a short history and draws it at the top of the home page:

- **activity** — runners busy, starting and idle over time against the slots the hosts offer, and jobs waiting for a runner;
- **impact** — for each host, CPU busy and memory in use as shares of that machine, on the same time axis, with the host's own runners and its contact with the server.

To do that, each host's worker measures its own machine every 15 seconds and sends the measurements with the poll it already makes. The server keeps one hour finely, a day at five minutes and a week at thirty, in its own database, and serves them to the page.

## Clarifications

### Session 2026-12-29

The first two entries are **the owner's words**. Every other entry was **decided by the design, for the owner to confirm**: the most defensible option was chosen unattended, with the alternatives in [research.md](./research.md), and each can be reversed.

- Q: What is wanted? → A: "Let's add some graphs to the top of the dashboard/homepage -- like a real-time graph showing system load (either CPU or Mem or both?) for our hosts, and runner active counts, etc. (research the most appropriate options). The goal is to understand at a glance our activity but also its impact on the underlying systems. If we need to update our workers to send more advanced "heartbeat" info that's fine too." (**owner**, 2026-12-29)
- Q: In what order? → A: "Let's mock-up this new homepage with graphs before we implement it. (But if we need the workers to report more on-going info, we can start actually building that now)" (**owner**, 2026-12-29). So: the panel is mocked up as a static page with three layouts and is not built into the product until the owner chooses; what the workers report, and what the server keeps and serves, is built now.
- Q: Which layout, having seen the mock-up? → A: "I like the full width graph, but can we default it to "all hosts" with a dropdown list of checkboxes to select which host(s) we want to drill into and then have the graph(s) change to reflect that selection of host(s)?" (**owner**, 2026-12-29). Mocked up as layout **D**; still no panel in the product.
- Q: And reading one host's numbers from the fleet view? → A: "Also maybe a way to mouse over the graph and have a pop-up follow the mouse that shows per host numbers." (**owner**, 2026-12-29). Part of layout D.
- Q: Is the mock-up what is wanted? → A: "I like the look of the mockups!" (**owner**, 2026-12-29). So layout D is built in the product as mocked up; the design's details below stand as the owner saw them.
- Q: Whose activity is it? → A: "The dashboard should be our entire landscape (not just one repo or just one org)" (**owner**, 2026-12-29). For this feature: the panel is about the whole pool — every host, every runner, and jobs waiting across every served repository of every account. Nothing in it names or depends on a primary repository. (The page header, the cloud runners card, availability, budgets and spend are a separate design and are not changed here.)
- Q: And the runners table? → A: "In the runners table, when a runner is busy, can we show which project/repo the build is running from, just as a point of reference?" (**owner**, 2026-12-29). So the table's "For" column always says where a busy runner's job comes from — the repository, the workflow where the server knows it, linked to the job on GitHub where it holds an address — and, quieter, what an idle runner is registered for. A busy group runner whose job has not been found yet reads "not known yet", never blank. The same on the runner's own page, in Recent runners and on a phone. No request to GitHub is added for it.
- Q: What do the charts show for each selection? → A: All hosts: the fleet's runners, and CPU and memory each as the range from the least to the most loaded reporting host with the size-weighted mean as a line. One host: its own runners, CPU against its CPUs, memory in GiB. Two or three hosts: one line per host. Four or more selected: the range again, of the selection (*decided by the design, for the owner to confirm*).
- Q: Why not four lines? → A: No four colours pass the palette validator for lines that cross, with or without the runner-state colours; three do (*decided by the design, for the owner to confirm*).
- Q: Jobs waiting when hosts are selected? → A: Kept as it is and labelled "all hosts": a job waits for any host, and it explains why the selected host was busy (*decided by the design, for the owner to confirm*).
- Q: Is the selection in the address? → A: Yes, with the window, so a view can be linked; it is also remembered in the browser, and the address wins. "All hosts" is the absence of a selection, so a host paired later is included (*decided by the design, for the owner to confirm*).
- Q: The pop-up on a large fleet? → A: Eight rows, the most loaded first, then "+ n more" pointing to the table view (*decided by the design, for the owner to confirm*).
- Q: CPU, memory, or both? → A: Both, as shares of each machine on one 0–100 % scale, so machines of different sizes can be compared (*decided by the design, for the owner to confirm*).
- Q: Load average? → A: No. It does not mean the same thing on macOS and Linux and is not a share (*decided by the design, for the owner to confirm*).
- Q: What does "memory in use" mean? → A: What could not be given to a new program without swapping: on Linux total minus available, on macOS what Activity Monitor calls Memory Used. Not "free", which on a healthy Mac is always near zero (*decided by the design, for the owner to confirm*).
- Q: Whose CPU and memory on a Mac? → A: The whole Mac's. Its runners live inside the container engine's Linux VM, so the Mac's numbers include that VM, and the VM's memory stays claimed after jobs end. The panel and the documents say so, and the engine's own size is reported beside it (*decided by the design, for the owner to confirm*).
- Q: How often, and how fresh? → A: A sample every 15 seconds; a host's newest point can be up to about 40 seconds old because samples ride the long poll. Runner counts are the server's own and are current (*decided by the design, for the owner to confirm*).
- Q: How far back? → A: 1 hour at 15 seconds, 24 hours at 5 minutes, 7 days at 30 minutes; averages with peaks (*decided by the design, for the owner to confirm*).
- Q: Where is it kept? → A: In the server's database, at most 941 rows per host, never growing with time; a migration (*decided by the design, for the owner to confirm*).
- Q: A host on an older worker? → A: It keeps working. Its runner counts and contact are drawn (the server knows them); its CPU and memory read "not reported", with the version it needs. Never drawn as zero (*decided by the design, for the owner to confirm*).
- Q: A host out of contact? → A: The stretch is marked as out of contact; nothing is drawn through it (*decided by the design, for the owner to confirm*).
- Q: Per-runner (per-job) CPU and memory? → A: Not in this release: neither way of getting it could be verified without an engine to test against. Deferred to an issue; the report format leaves room (*decided by the design, for the owner to confirm*).
- Q: A chart library? → A: None; hand-written SVG. The runner-up, uPlot, would add 53 kB (23 kB gzip) (*decided by the design, for the owner to confirm*).
- Q: Which layout? → A: First mock-up: three options, A (lanes on one time axis) recommended by the design. The owner then asked for full-width charts with a host selector and a pop-up (the two entries above): layout **D**, mocked up, then approved by the owner ("I like the look of the mockups!", above) and built.
- Q: A dark theme? → A: The app has none; none is designed here.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - See how busy the fleet is and whether jobs are waiting (Priority: P1) — *panel pending the owner's choice*

The operator opens the dashboard and, without scrolling or clicking, sees how many runners were busy over the last hour against how many the hosts offer, and whether any job waited.

**Why this priority**: It is the "activity at a glance" of the request, and waiting jobs are where paid-runner spend and slowness begin.

**Independent Test**: With hosts paired and jobs run, `GET /api/activity` returns, for every 15-second point of the last hour, the fleet's busy, starting and idle runners, its slots, and the jobs waiting (null where the server did not know).

**Acceptance Scenarios**:

1. **Given** two hosts with three slots and one job running, **When** the record is read, **Then** the newest point says 1 busy, 2 idle, 3 slots, and the points before the hosts were paired are empty, not zero.
2. **Given** a job is queued for a self-hosted runner and none is free, **When** the record is read, **Then** the point says 1 waiting; **and given** the server has not looked at a served repository's jobs for ten minutes, **Then** waiting is unknown, not zero.
3. **Given** the server was stopped for twenty minutes, **When** the hour is read, **Then** those points are empty.

### User Story 2 - See what the work cost each machine (Priority: P1) — *measurement built; panel pending*

For each host the operator sees CPU busy and memory in use over the same hour, lined up with that host's runners, so that a burst of jobs and its cost to the machine are one glance.

**Why this priority**: It is the "impact on the underlying systems" of the request, and the only part that needs the workers to change.

**Independent Test**: A worker of this release on a Linux machine reports a CPU share and a memory figure that agree with `top` and `free` on that machine; the record returns them as shares per point.

**Acceptance Scenarios**:

1. **Given** a host whose worker is 0.9.0, **When** it has polled for a minute, **Then** its points carry CPU and memory shares between 0 and 1, and its facts say how many logical CPUs and how much memory it has and how each was measured.
2. **Given** a Mac, **When** its facts are read, **Then** they also carry the engine's own CPU count and memory, and no disk figure.
3. **Given** a machine that slept between two readings, **When** it wakes, **Then** the sample that spans the sleep has no CPU share.
4. **Given** the operator runs `running-man-worker activity` on a host, **Then** it prints what would be reported and how it was measured, and sends nothing.

### User Story 3 - Older workers and lost hosts are shown for what they are (Priority: P1)

A host whose worker predates 0.9.0 keeps working and is shown as not reporting; a host out of contact is shown as out of contact. Neither is ever shown as idle at 0 %.

**Independent Test**: Poll as a 0.8.2 worker: the poll is answered as before, the host's `reporting` is `not_reported`, its CPU series is all null, and its runner counts are present.

**Acceptance Scenarios**:

1. **Given** a 0.8.2 worker, **When** it polls a 0.9.0 server, **Then** nothing about the answer differs from 0.8.2's.
2. **Given** a 0.9.0 worker and a server before 0.9.0, **When** it polls, **Then** the poll is answered (the extra block is ignored).
3. **Given** a host stops polling, **When** a minute has passed, **Then** its points from then on say it was not in contact and carry no CPU or memory.

### User Story 4 - Look further back (Priority: P2) — *record built; panel pending*

The operator switches to 24 hours or 7 days and sees averages with peaks, so that a short spike is not averaged away.

**Acceptance Scenarios**:

1. **Given** a 5-minute point in which CPU was 20 % for four minutes and 100 % for one, **Then** its average is 36 % and its peak 100 %.
2. **Given** eight days of record, **Then** no more than 941 rows exist per host.

### User Story 5 - A report cannot harm the server or another host (Priority: P1)

What a worker sends is untrusted: it is bounded, clamped, placed by the server's clock, and stored only against the host whose credential sent it.

**Acceptance Scenarios**:

1. **Given** a report with shares outside 0–1, non-numbers, thousands of samples, ages in the future or older than 15 minutes, **Then** each bad part is dropped, the poll is still answered, and nothing else about the host changes.
2. **Given** the same samples are sent twice, **Then** they are counted once.
3. **Given** host A's credential, **Then** nothing it sends appears under host B.
4. **Given** the record is read, **Then** it holds no token, no runner configuration, no repository or job name, and no path.

### User Story 6 - Upgrade without re-pairing (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a 0.8.2 database, **When** 0.9.0 opens it, **Then** three tables and one index are added, no existing row or table is changed, and the record starts empty.
2. **Given** the operator may want to go back, **Then** the upgrade notes say to copy the data first: a database at migration 10 is refused by 0.8.2.

### User Story 7 - Choose the panel from a mock-up (Priority: P1, before any panel is built)

The owner opens one static page showing the home page with three different layouts of the panel over realistic invented data, at phone and desktop widths, and chooses.

**Independent Test**: The page makes no network request, works from the file system, switches between the three layouts and the three windows, shows a host that does not report and a host out of contact, and an empty record.

### Edge Cases

- A host's clock is wrong: irrelevant, samples carry ages.
- A worker restarts: its first sample has no CPU share; its buffer starts empty.
- A poll is lost after being sent: its samples are sent again and counted once.
- Two polls arrive close together with overlapping samples: only samples at least 7.5 s after the last accepted are taken.
- The server restarts: the record survives; the gap is empty.
- A host is revoked: its points are deleted with the next pruning.
- The engine does not answer: the machine's own numbers are still reported; the engine's size is absent.
- No repository is served: waiting is unknown.
- `vm_stat` or `/proc` cannot be read: that measure is absent from the sample; a sample with nothing in it is not sent.

## Requirements *(mandatory)*

### Functional Requirements

**Measuring (worker)**

- **FR-001**: The worker MUST measure, every 15 seconds while it runs, the share of the machine's logical CPUs that were busy since the previous measurement, and the machine's memory in use and in total.
- **FR-002**: Each measure MUST be established by reading the machine, by the method stated for its operating system in [research.md](./research.md) (b), and the worker MUST report which method it used. Nothing is inferred from a name, label or model.
- **FR-003**: A measure that could not be read MUST be absent, never zero or a guess. A CPU share MUST be absent for the first sample and for any sample whose readings are less than a quarter of or more than three times the interval apart.
- **FR-004**: On Linux with a local engine socket the worker MUST also report free and total space of the file system holding the engine's data directory. Elsewhere it MUST NOT report disk.
- **FR-005**: The worker MUST report the number of logical CPUs, and the engine's own CPU count and memory when the engine answers, taken from the engine query it already makes (no additional engine call).
- **FR-006**: Measuring MUST NOT start a container, call the engine more often than before, or read anything about a job.
- **FR-007**: `running-man-worker activity [--json]` MUST print what the worker would report from two readings one second apart, and how each was measured, without pairing or sending anything.

**Reporting (wire)**

- **FR-008**: Measurements MUST travel as an optional `activity` object on the existing poll request, carrying a version; no new endpoint, credential or connection.
- **FR-009**: Each sample MUST carry its age in milliseconds, not a time of day.
- **FR-010**: The worker MUST keep at most 32 unsent samples, drop the oldest beyond that, and forget samples only after the poll that carried them was answered.
- **FR-011**: A worker older than 0.9.0 MUST be served exactly as before. A server older than 0.9.0 MUST not be disturbed by the block.

**Receiving and keeping (server)**

- **FR-012**: The server MUST treat the block as untrusted: accept it only with a known version; accept a share only if it is a number within 0–1 (to a thousandth of tolerance); accept a memory or disk pair only if the part does not exceed the whole; look at no more than 128 samples and keep the newest 32; drop samples with no age, a negative age, or an age over 15 minutes. A block it cannot read MUST NOT fail the poll.
- **FR-013**: The server MUST place a sample at its own clock minus the sample's age, and MUST accept from a host only samples at least 7.5 s after the newest it has accepted from that host.
- **FR-014**: The server MUST record, once per 15-second point and from what it already knows, each active host's slots, its busy, starting and idle runners, and whether it was in contact; and the number of jobs waiting for a self-hosted runner in the served repositories, or that this is not known.
- **FR-015**: The record MUST be kept in three resolutions (15 s for 75 min, 5 min for 25 h, 30 min for 7 d + 1 h), each point holding averages and, for CPU, memory, busy runners and waiting jobs, the peak. Older rows MUST be deleted. The record MUST NOT exceed 941 rows per host.
- **FR-016**: Recording MUST NOT publish to the dashboard's event stream, ask anything of GitHub, or contact a host.
- **FR-017**: A failure to record MUST be logged and MUST NOT stop the reconciler's pass or fail a poll.

**Reading**

- **FR-018**: `GET /api/activity?window=1h|24h|7d` MUST return, for an authenticated operator, aligned series of one value per point, oldest first, null where nothing was recorded; with `after=<ms>` only the points from the one holding that moment.
- **FR-019**: For each host the answer MUST say whether it has ever reported measurements, its worker's version, and the version that reports.
- **FR-020**: The answer MUST contain no secret, no runner or job name, no repository name and no path.

**The panel** *(built, layout D)*

- **FR-028** *(layout D)*: A host selector MUST default to all hosts and offer one checkbox per host, including hosts that do not report or are out of contact, marked as such; with "all hosts" and "only this one"; operable by keyboard (a disclosure with a group of checkboxes; Escape closes and returns focus) and by touch (a sheet on a phone). The selection MUST survive a change of window, be remembered, and be in the address.
- **FR-029** *(layout D)*: The charts MUST follow the selection as the Clarifications say; hosts that do not report MUST be left out of the range and mean, and the number reporting MUST be stated.
- **FR-030** *(layout D)*: Pointing at any chart MUST show one guide across all of them and a pop-up with the time, the runners and the queue, and one row per host in the selection — in words where a host did not report or was out of contact. It MUST NOT cover the moment it describes, take the pointer, or leave the panel; it MUST say when a point is an average with a peak. The same MUST be reachable with the arrow keys and, by touch, pinned and shown under the charts. A screen reader MUST be told one line once the guide rests.

- **FR-031**: Jobs waiting MUST count every served repository of every account, and MUST read "not known" rather than a number when any of them has not been looked at recently. The panel MUST NOT name a repository.
- **FR-032** *(runners table)*: A busy runner's row MUST say which repository its job comes from, with the workflow and a link to the job where the server already holds them, and "not known yet" in words where it does not; an idle runner's row MUST say what it is registered for. This MUST add no request to GitHub and MUST NOT widen the table on a phone beyond what it was.
- **FR-021**: The panel MUST sit at the top of the home page, above the hosts table, and MUST be collapsible, remembered per browser.
- **FR-022**: It MUST show runners by state against slots, waiting jobs, and per-host CPU, memory, runners and contact, for 1 h, 24 h or 7 d.
- **FR-023**: "Not reported" and "out of contact" MUST each be shown as such, in words, and never as a zero value.
- **FR-024**: Exact values MUST be available by hover, touch and keyboard, and as a table.
- **FR-025**: It MUST be usable at 390 px wide without horizontal scrolling.
- **FR-026**: It MUST update without reloading the page and without redrawing from nothing.
- **FR-027**: On a Mac host it MUST say that the numbers are the whole Mac's, including the engine's VM.

### Key Entities

- **Sample**: what one host measured at one moment — CPU share, memory used and total, optionally disk free and total — and its age.
- **Report**: the samples a worker has not yet had accepted, with the machine's CPU count, the engine's size and the measuring methods.
- **Point**: one host, one resolution, one span of time: sums, counts and peaks of the samples and server-side states that fell in it.
- **Fleet point**: the waiting-jobs count for one span.
- **Host activity facts**: the latest report's facts about a host, and the time of the newest sample accepted from it.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On a Linux host, the reported CPU share is within 3 percentage points of `top` over the same second, idle and under a steady load; memory in use within 2 % of `free`'s total − available. *(Met on the development machine: 0.3 % vs 0 %; 50.5 % vs 50.1 %; memory equal to the megabyte.)*
- **SC-002**: On a Mac host, the same against Activity Monitor. *(LIVE VALIDATION PENDING.)*
- **SC-003**: The worker's sampling uses less than 0.1 % of one CPU on average on the smallest host. *(LIVE VALIDATION PENDING; on Linux it is two small file reads every 15 s.)*
- **SC-004**: The record for 10 hosts stays under 2 MB and 10 000 rows for any length of time. *(Measured: 9 380 rows, 1.16 MB after eight simulated days.)*
- **SC-005**: Recording one 15-second point for 10 hosts takes under 5 ms. *(Measured: 1.66 ms average.)*
- **SC-006**: A 0.8.2 worker against a 0.9.0 server, and a 0.9.0 worker against a 0.8.2 server, both run jobs as before. *(First: simulated, passes. Second: reasoned from 0.8.2's parser, which reads the names it knows; LIVE VALIDATION PENDING.)*
- **SC-009**: With layout D the panel is no taller than 400 px at 1440 px wide and 510 px at 390 px wide, so the hosts table stays on a laptop screen. *(Built: 385 px for all hosts, 402 px for one host, 381 px for three; 445 px and 483 px at 390 px. Mock-up: 385, 402; 465 and 503.)*
- **SC-007**: The owner can tell from the mock-up, at phone width, which host took a burst of jobs and what it did to that host's CPU and memory, in under ten seconds. *(For the owner to judge.)*
- **SC-008**: The chosen panel adds less than 11 kB gzip to the dashboard's JavaScript. *(The first target was 10 kB, from the mock-up's estimate of at most 7.7 kB; it was built at 10.5 kB at 0.9.0, and the owner accepted that size rather than load the panel apart from the page, so the criterion is what is accepted. Measured again at 0.12.0 by building the page with and without the panel: 150.91 − 140.50 = **10.4 kB gzip** of JavaScript with the pop-up's "last reported" and the low-space mark; 9.9 kB before them. CSS is not counted here: 2.0 kB gzip at 0.9.0; see evidence.)*

## Decisions

All **decided by the design, for the owner to confirm**; ranked by how much they shape the result.

1. **Layout** — D (full width, host selector, pop-up), from the owner's requests and approved by them from the mock-up.
2. **The Mac's numbers are the whole Mac's**, with the caveat in words, rather than trying to see inside the engine's VM.
3. **Samples ride the poll** (up to ~40 s behind) rather than a faster separate request.
4. **15 s / 5 min / 30 min for 1 h / 24 h / 7 d**, kept in SQLite; a migration.
5. **No per-runner measurement yet.**
6. **No chart library.**
7. **Disk is measured on Linux and not drawn yet.**
8. **Idle is drawn pale** in the charts, not at the hosts table's full green.

## Assumptions

- A host's worker runs as a user that can read `/proc/stat` and `/proc/meminfo` (Linux) or run `vm_stat` (macOS). Both are world-readable by default.
- The fleet stays in the tens of hosts. Hundreds would want a different drawing approach and a wider poll allowance.
- The runtime's CPU tick counters on macOS behave as on Linux. Not verified.

## Out of Scope

- Alerts or thresholds on any of these numbers.
- Per-runner or per-job resource use (deferred).
- Any change to how runners are placed based on load.
- Exporting the record, or a metrics endpoint for another system.
- A dark theme.
