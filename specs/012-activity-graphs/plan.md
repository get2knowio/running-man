# Implementation Plan: Activity Graphs

**Branch**: `claude/activity-graphs` | **Date**: 2026-12-29 | **Spec**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

## Summary

Workers measure their machine every 15 s and send the samples on the poll they already make. The server validates them as untrusted input, places them by its own clock, and adds each into three resolutions in SQLite as it arrives; once per 15 s it also records what it knows itself (runners by state, contact, waiting jobs). `GET /api/activity` serves a window as aligned arrays. **The home-page panel is not built in 0.9.0**: the owner asked for a mock-up first ("Let's mock-up this new homepage with graphs before we implement it. (But if we need the workers to report more on-going info, we can start actually building that now)"), so 0.9.0 is the plumbing and the panel follows their choice.

## Technical Context

- **Language/runtime**: TypeScript on Bun 1.4.5 (server and worker); React 19 + Vite + Tailwind 4 (dashboard, untouched in 0.9.0).
- **Storage**: `bun:sqlite`; **migration 10** (three new tables, one index; nothing existing is altered). Another feature not yet built also plans a migration 10: the second to merge becomes 11.
- **Wire**: additive `activity` object on `POST /worker/v1/poll`, version 1. No protocol version bump: both sides ignore what they do not know.
- **Testing**: `bun test`; measurers are injected (`ActivityReaders`), the clock is the harness's, GitHub is the in-memory fake. No module mocks, no sleeps.
- **Constraints**: the poll body stays under its 16 KiB limit (32 samples < 3 KiB); recording never publishes on the event bus; the server never contacts a host or an engine.
- **Scale**: tens of hosts; ≤ 941 rows per host.

## Hard-rule check

| Rule | How this feature keeps it |
| --- | --- |
| No dependency on any deployment platform | None added; nothing platform-specific in product, tests or docs |
| The server never talks to a container engine | The engine's size reaches the server as two numbers inside the worker's report |
| Long-lived GitHub credentials stay on the server | Untouched; the report carries nothing from GitHub |
| The JIT runner config is never stored, logged or put on a command line | The sampler reads `/proc`, runs `vm_stat` with no arguments, and reuses the `docker info` result; it never sees a runner's configuration |
| Facts about a host are established by measurement | Every number is read from the machine and carries the name of its method; the OS is the one the platform layer already measured |
| Deferred work becomes issues | Listed in [tasks.md](./tasks.md), no inline TODOs |

## Security and privacy

- **What leaves a host**: a CPU share, memory used/total, optionally free/total bytes of one file system, the count of logical CPUs, the engine's CPU count and memory, and short method names (`proc-stat`, `meminfo`, `os-cpus`, `vm_stat`, `statfs`). **Not sent**: process names, command lines, per-process or per-container figures, paths (the engine's data directory is used locally and never sent), host names, user names, network addresses, anything about a job or repository.
- **Side channel, stated**: a time series of a machine's CPU and memory shows when it is busy. That is the feature. It is visible only to authenticated operators of this server, who can already see every runner and job; it adds nothing about *what* ran.
- **Untrusted input**: a paired host can send anything. The parser bounds the count (looks at ≤ 128, keeps ≤ 32), bounds every number, refuses ages outside 0–15 min, refuses method names that are not short lowercase tokens (so they cannot carry markup or text), and the server stores against the host that authenticated — a host cannot write another's record. Spacing (≥ 7.5 s between accepted samples) bounds what one host can add to 8 samples a minute however often it polls. The record is bounded in rows regardless of input.
- **A hostile host can lie about itself** (report 0 % while mining). The numbers are a view for the operator, never an input to placing runners or to any automatic decision; this feature adds none.
- **Reading**: `/api/activity` requires the operator session like every `/api` route, is `no-store`, and returns numbers, host display names (already in the snapshot) and worker versions only.
- **Logs**: a refused block is not logged with its content; a failure to record logs an event name and the error message only.
- **The mock-up** is a static file with invented data and generic names; it contains nothing from a real installation and makes no network request.

## Structure

```text
shared/activity.ts            wire types, parseActivity (untrusted), tiers and windows, the view's types
worker/activity.ts            readers, parsers per OS, the sampler (buffer, accepted-on-answer)
worker/main.ts                `activity` command; sampler timer in `run`
worker/loop.ts, facts.ts      attach the block to the poll; pass `docker info` to the sampler
src/db/schema.ts              migration 10
src/db/activity.ts            upserts into three tiers, facts, listing, pruning
src/core/activity.ts          record a report; record the server's own state; build the view
src/core/reconciler.ts        record once per 15 s, fenced
src/routes/worker.ts, api.ts  take the block on /poll; GET /api/activity
frontend/src/components/      ActivityPanel.tsx (layout D), activityModel.ts (pure arithmetic and paths), RunnerFor.tsx
frontend/src/api/activity.ts  the one request the panel makes
shared/snapshot.ts            RunnerView.jobFrom; src/core/snapshot.ts fills it from what is already held
docs/activity.md              what each number means, and how to read the panel
```

## Phases

1. **Plumbing (0.9.0, built)** — everything above, with tests; upgrade notes; this directory.
2. **Mock-up (delivered with 0.9.0, outside the repository)** — three layouts for the owner.
3. **Panel (built, layout D, after the owner approved the mock-up)** — one component in `frontend/src/components/`, fetching `/api/activity`; FR-021 to FR-030; a browser test at 390 px and 1440 px.
4. **Live validation** — the rows of [evidence/README.md](./evidence/README.md).

## Complexity

Nothing beyond the ordinary: no new process, port, dependency, credential or store.
