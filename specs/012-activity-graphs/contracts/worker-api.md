# Worker API: what 0.9.0 adds

One optional field on the request of `POST /worker/v1/poll`. Nothing else changes: the same credential, the same answer, the same 16 KiB limit.

```jsonc
{
  // … everything a poll carried before …
  "activity": {
    "v": 1,                       // required; a server refuses versions it does not know (and still answers the poll)
    "intervalMs": 15000,          // how often this worker samples
    "cores": 10,                  // logical CPUs
    "engine": { "cpus": 8, "memoryBytes": 16000000000 },   // from the worker's own `docker info`; either may be absent
    "sources": { "cpu": "os-cpus", "memory": "vm_stat" },  // how each was measured; "disk": "statfs" when sent
    "samples": [                  // oldest first; at most 32; may be empty
      { "agoMs": 16200, "cpu": 0.41, "memUsedBytes": 12813729792, "memTotalBytes": 17179869184 },
      { "agoMs": 1200,  "cpu": 0.37, "memUsedBytes": 12820000000, "memTotalBytes": 17179869184,
        "diskFreeBytes": 29733298176, "diskTotalBytes": 270553174016 }
    ]
  }
}
```

| Field | Rule |
| --- | --- |
| `agoMs` | Milliseconds between taking the sample and sending the poll. Never a time of day |
| `cpu` | Share of all logical CPUs not idle since the previous sample, 0–1. Absent for a worker's first sample and across a sleep |
| `memUsedBytes`, `memTotalBytes` | Sent together or not at all |
| `diskFreeBytes`, `diskTotalBytes` | Linux with a local engine only; together or not at all |
| Method names | `proc-stat`, `meminfo`, `statfs` (Linux); `os-cpus`, `vm_stat` (macOS) |

**The worker** samples on its own timer, independent of polling; keeps at most 32 samples not yet accepted, dropping the oldest; and treats samples as accepted only when the poll that carried them was answered with success. A worker that cannot measure anything sends no block. Each read of the machine is given 10 s: one that has not answered by then is left out of that sample (its child process killed) and the next sample is taken on time.

**Samples the server could not store are dropped, not sent again.** Storing is fenced on the server: if it fails, the poll is still answered with success and its command, so the worker counts those samples as accepted. A gap in the record is the cost; a poll that fails for ever, resending the same samples and getting no command, is not.

**The server** reads the block as untrusted:

- not an object, an unknown `v`, or `samples` not an array → the block is ignored; the poll is answered as usual;
- looks at the first 128 entries of `samples` at most, and of those keeps the 32 newest;
- a sample without a finite `agoMs` in 0–900 000 is dropped; a share outside −0.001…1.001 is dropped (inside, it is clamped to 0–1); a memory or disk pair is dropped unless both are finite, non-negative, at most 2^52, and the part ≤ the whole; a sample left with nothing is dropped;
- `cores` outside 1–4096 and method names not matching `^[a-z0-9][a-z0-9_-]{0,23}$` are dropped;
- each sample is placed at the server's time minus `agoMs`, and taken only if that is at least 7.5 s after the newest sample already accepted from this host. A newest sample later than the server's present time (its clock ran ahead and was corrected) is not a bound, and points written ahead of the present are deleted.
- of a list longer than is looked at (128 entries), the last — the newest — are read.

There is no acknowledgement in the answer: a 200 is the acknowledgement.

**Compatibility**: a worker before 0.9.0 sends no block and is served as before; its host reads "not reported". A server before 0.9.0 reads the names it knows from a poll and ignores `activity`. Server and workers can be upgraded in either order.

**Other worker implementations** (the draft native worker) must add this block to report; until they do, their hosts read "not reported" and nothing else is affected.
