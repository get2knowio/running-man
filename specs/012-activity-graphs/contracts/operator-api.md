# Operator API: what 0.9.0 adds

## `GET /api/activity`

Authenticated like every `/api` route (401 without a session). `Cache-Control: no-store`.

| Query | Values | Default |
| --- | --- | --- |
| `window` | `1h`, `24h`, `7d` | `1h` |
| `after` | milliseconds since the epoch, digits only | — |

Anything else → `400 invalid_request`.

```jsonc
{
  "window": "1h",
  "from": 1798554000000,     // start of the first point (server clock)
  "stepMs": 15000,           // 15 000, 300 000 or 1 800 000
  "points": 240,             // every series below has exactly this many values
  "generatedAt": 1798557595000,
  "minWorker": "0.9.0",      // the oldest worker that reports measurements
  "fleet": {
    "slots":   [/* sum of the hosts' slots, averaged over the point */],
    "busy":    [/* … */], "idle": [/* … */], "starting": [/* … */],
    "busyPeak": [/* most runners busy at once over all hosts; not the sum of the hosts' own peaks */],
    "waiting": [/* jobs waiting for a self-hosted runner; null where not known */],
    "waitingPeak": [/* … */]
  },
  "hosts": [
    {
      "id": "host_…", "name": "mini-1", "os": "linux",
      "inContact": true,
      "workerVersion": "0.9.0",
      "reporting": "reported",            // or "not_reported": never sent measurements
      "facts": {                          // null until a report has arrived
        "reportedAt": 1798557580000,
        "cores": 4, "memTotalBytes": 16473216000, "diskTotalBytes": 270553174016,
        "engine": { "cpus": 4, "memoryBytes": 16473216000 },
        "sources": { "cpu": "proc-stat", "memory": "meminfo", "disk": "statfs" }
      },
      "series": {
        "contact": [/* share of the point in contact, 0–1 */],
        "slots": [], "busy": [], "busyPeak": [], "idle": [], "starting": [],
        "cpu": [/* 0–1, average */], "cpuPeak": [/* highest sample */],
        "mem": [], "memPeak": [], "disk": []
      }
    }
  ]
}
```

- Values are oldest first. Point `i` covers `from + i × stepMs` up to the next. The last point is the one still being filled.
- **`null` means nothing was recorded** — the server was not running, the host was not paired, the host did not report, or (waiting) the server did not know. It never means zero.
- Shares are rounded to a thousandth; runner counts are averages over the point and so may be fractional in the longer windows.
- With `after`, the answer has the same shape with `from` moved to the point holding `after` and fewer `points`: a page that has the window asks for the tail and replaces its last point.
- A host's `slots` is how many runners it is asked to keep (not its maximum, nor a count of its runners): unchanged while a runner is replaced, lower when it is drained or given fewer. `fleet.slots` counts each host for the share of the point it was in contact. The `fleet` sums are over every host recorded at the point, paired still or not: unpairing a host removes it from `hosts` and leaves the pool's past as it was.
- Hosts are those currently paired, in the snapshot's order.
- The answer carries no token, no runner or job name, no repository and no path.

Activity is neither in the snapshot nor announced on the event stream.

## The snapshot: `jobFrom` on a runner

Each runner in the snapshot (current and recent) gains:

```ts
jobFrom: { repository: string | null; workflow: string | null; url: string | null } | null
```

- `null` unless the runner is busy or has had a job.
- `repository` — `owner/name` of the repository the job comes from: the runner's own for a repository's runner; for a group's runner the repository the job was found in, `null` until it is found.
- `workflow` — the workflow's name once the job observer has seen the job; `url` — the job's page on GitHub once known.
- `url` is given only when it is an https page of `github.com`; anything else is `null` and shown as words.
- Filled only from what the server already holds; building the snapshot makes no request to GitHub.
