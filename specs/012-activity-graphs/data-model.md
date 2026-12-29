# Data Model: Activity Graphs

**Migration 10** (0.9.0). Adds the three tables below and one index. Alters and reads nothing that exists. The record starts empty. A server before 0.9.0 refuses a database at migration 10, so going back needs the copy of the data taken before upgrading.

> Another feature not yet built also plans a "migration 10". Migrations are numbered in the order they land; whichever merges second becomes 11.

## Resolutions

| `tier` | One point | Kept | Serves |
| --- | --- | --- | --- |
| 0 | 15 s | 75 min | `1h` (240 points) |
| 1 | 5 min | 25 h | `24h` (288 points) |
| 2 | 30 min | 7 d + 1 h | `7d` (336 points) |

A point is identified by the start of its span, `at = floor(time / width) * width`, in milliseconds of the **server's** clock. Every write goes into the matching point of all three tiers at once (insert, or add to the row that is there). Nothing is ever rolled up later.

## `activity_points` — one host, one tier, one point

`PRIMARY KEY (host_id, tier, at)`, `WITHOUT ROWID`; index `activity_points_by_age (tier, at)` for pruning.

| Column | Meaning |
| --- | --- |
| `host_id` | The host. No foreign key: rows of a revoked host are removed by pruning |
| `tier`, `at` | Which resolution, which point |
| `ticks` | How many times the server recorded its own view of the host in this point (once per 15 s while it runs) |
| `contact` | In how many of those the host was in contact |
| `slots_sum`, `busy_sum`, `idle_sum`, `starting_sum` | Sums over the ticks; divided by `ticks` when read |
| `busy_max` | Most busy runners at one tick |
| `cpu_n`, `cpu_sum`, `cpu_max` | Samples that carried a CPU share; their sum; the highest |
| `mem_n`, `mem_sum`, `mem_max` | The same for memory in use as a share of total |
| `disk_n`, `disk_sum` | The same for the engine file system's used share (Linux, local engine only) |

Read as: `contact / ticks`, `busy_sum / ticks`, `cpu_sum / cpu_n` (null when `cpu_n = 0`), and so on. A point with `ticks = 0` exists only if a sample arrived for a moment the server did not tick in; its runner series read null.

Runner states map as: busy = `busy`; idle = `waiting`; starting = `requested`, `verifying`, `starting`. Slots = the host's maximum.

## `activity_fleet` — one tier, one point

`PRIMARY KEY (tier, at)`, `WITHOUT ROWID`.

| Column | Meaning |
| --- | --- |
| `ticks` | Times recorded |
| `busy_max` | Most runners busy at once over all hosts at one tick |
| `waiting_n` | In how many of those the number of waiting jobs was known |
| `waiting_sum`, `waiting_max` | Sum and highest of the known counts |

Waiting = jobs queued for a self-hosted runner in the served repositories, created within the horizon the demand calculation uses. **Unknown** (not counted in `waiting_n`) when nothing is served, a served repository's jobs were last listed more than 10 minutes ago, or its observer is behind.

## `host_activity` — one row per host that has ever reported

| Column | Meaning |
| --- | --- |
| `host_id` (PK) | The host |
| `reported_at` | When its latest report arrived |
| `last_sample_at` | The moment of the newest sample accepted from it: the next must be ≥ 7.5 s later |
| `cores`, `mem_total_bytes`, `disk_total_bytes` | The machine, as last reported |
| `engine_cpus`, `engine_memory_bytes` | The engine's own size, as last reported (on a Mac, the Linux VM's) |
| `cpu_source`, `memory_source`, `disk_source` | The method names, each a short lowercase token |

No row means "not reported": a worker older than 0.9.0, or one that could measure nothing.

## Bounds

- Per host: ≤ 301 + 301 + 339 = **941** rows of `activity_points`.
- Pruning: every 10 minutes from the reconciler's tick, each tier deletes rows older than it keeps, and all rows of hosts that are no longer paired.
- Measured for 10 hosts after eight simulated days: 9 380 rows; 1.16 MB in tables and index.

## What is not stored

No raw samples, no time from a host's clock, no per-runner or per-job figure, no runner name, no repository, no path, no token.

## In memory only

`core.activity`: the 15-second point last recorded (so a tick records once per point) and when pruning last ran. Lost on restart, harmlessly.
