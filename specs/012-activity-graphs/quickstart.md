# Validation Guide: Activity Graphs

Section A needs only this repository. Section B needs real hosts and is **LIVE VALIDATION PENDING**. Never write a real host, account or repository name into a report.

## A. Without hosts

```bash
bun tsc --noEmit
bun test shared/activity.test.ts worker/activity.test.ts worker/activity-run.test.ts tests/integration/activity.test.ts
bun test tests/integration/upgrade.test.ts
bun worker/main.ts activity          # on Linux: compare with `top` and `free -b`
bun worker/main.ts activity --json
```

With a server running and signed in: `GET /api/activity`, `GET /api/activity?window=24h`, `GET /api/activity?window=1h&after=<from + (points − 1) × stepMs>`.

Open the dashboard: the Activity panel is at the top. Choose hosts in "Hosts:", point at a chart, change the window, open the table, hide it; reload and the choice is kept, and the address carries it.

## B. On real hosts — **LIVE VALIDATION PENDING**

1. Copy the server's data directory. Upgrade the server to 0.9.0. Confirm hosts on older workers still take jobs, and that `/api/activity` lists each with `"reporting": "not_reported"` and filled runner series.
2. Upgrade one Linux host's worker. Run `running-man-worker activity` beside `top`; note both. Within a minute `/api/activity` shows `cpu` and `mem` for it, and `facts.sources` names `proc-stat` and `meminfo`.
3. Upgrade the Mac's worker. Run `running-man-worker activity` beside Activity Monitor (CPU load; Memory Used); note both. Confirm `facts.engine` carries the engine VM's size and there is no disk figure.
4. Run a burst of jobs. Confirm busy runners, waiting jobs and each host's CPU rise together in the record; watch the Mac's memory after the burst.
5. Put a host to sleep for a few minutes and wake it: the stretch reads as out of contact, with no CPU share spanning the sleep.
6. After a day and after a week: `SELECT tier, COUNT(*) FROM activity_points GROUP BY tier` — no more than 301, 301 and 339 per host.
8. On the dashboard during the burst: the panel's runners and each host's CPU rise together; a busy runner's row in the runners table names the repository within seconds, also for a group's runner, and the workflow within a minute or so. Note how long each took.
7. Measure the worker's CPU time over an hour on the smallest host.
