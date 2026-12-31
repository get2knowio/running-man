# Activity: what each number means

From 0.9.0 every host's worker measures its own machine every 15 seconds and
sends the measurements with the poll it already makes. The server keeps a short
history — an hour at 15 seconds, a day at 5 minutes, a week at 30 minutes — and
serves it at `GET /api/activity`.

The dashboard's **Activity** panel draws it; each host can also show its own
measurements with `running-man-worker activity`.

Nothing here has been observed on a Mac or on a real fleet: see the
[validation evidence](../specs/012-activity-graphs/evidence/README.md). The
Linux measurement was compared with `top` and `free` on one machine.

## The panel

At the top of the dashboard, four charts share one time axis: **runners**
(busy, starting, and idle room up to the slots), **jobs waiting**, **CPU busy**
and **memory in use**. It is about the whole pool: every host, and jobs waiting
in every served repository of every account.

- **Hosts:** starts at *All hosts*. Tick the hosts to look into, or *only* for
  one. One host: its own numbers against its CPUs and memory, with a line of
  facts about it. Two or three: a line each. More, or all: the range from the
  least to the most loaded reporting host, with the mean weighted by size as a
  line, and how many hosts are reporting.
- **Jobs waiting** is always for all hosts — a job waits for any of them. It
  follows the server's look at each repository, so it moves about once a
  minute. It counts the jobs that wait for your own runners — not one that
  names a cloud runner. While a served repository is not being looked at, or
  has more open runs than one look covers, the count of the rest is shown as
  "at least N"; it reads "not known" only while no served repository has been
  looked at in the last ten minutes. "At least" is said of the newest count
  only: an earlier point keeps its number alone.
- **Point at a chart** (or tap it, or focus it and use ← →, Shift for ten
  points) for the time, the runners and the queue, and every chosen host's
  CPU, memory and busy runners — the busiest first, eight at most. On a phone
  the numbers stay under the charts until you tap again.
- **1 h / 24 h / 7 d**, **Table** for the same as numbers, **Hide** to fold it
  away. The choices are remembered in the browser; hosts and window are also
  in the address, so a view can be linked.
- A host on an older worker is drawn for its runners and reads "not reported"
  for CPU and memory; a stretch out of contact is hatched. Neither is ever
  drawn as zero.
- It refreshes every 15 seconds while the page is in front, and asks only for
  the last fifteen minutes and what is new: a host's measurements arrive with
  its next poll and are put back at the moment they were taken, so a point the
  page already has can still fill in, and nothing older than that can.
- With all hosts shown, a host whose measurements for a point have not arrived
  yet is counted with its last ones — for a minute at most, only while it is in
  contact, and only where another host has reported. The mean and the range do
  not leap to one machine's level while another's poll is on its way.

## The numbers

| Number | Meaning | Linux | macOS |
| --- | --- | --- | --- |
| **CPU** | The share of all the machine's logical CPUs that were not idle between two samples. 100 % means every CPU busy | `/proc/stat`. Waiting for disk counts as idle; time taken by a hypervisor counts as busy | The system's per-CPU tick counters |
| **Memory** | Memory in use as a share of the machine's memory: what could not be given to a new program without swapping | `MemTotal − MemAvailable` from `/proc/meminfo` (not "free": Linux uses spare memory as cache and gives it back on demand) | What Activity Monitor calls *Memory Used*: app memory + wired + compressed, from `vm_stat` |
| **Engine disk** | Free space of the file system where the container engine keeps images and containers | `statfs` of the engine's data directory, when the engine is local | Not measured — see below |
| **Machine's own disk** | Free space of the machine's own volume, for a kind that keeps what it needs on the machine itself | Not sent | `statfs` of the worker's home directory: the volume where the virtual machines of macOS jobs are kept |
| **Engine size** | The CPUs and memory the container engine itself has | The machine's own | The engine's Linux virtual machine's |
| **Runners** busy / starting / idle, of **slots** | What the server knows of the host's runners; slots are how many the host is asked to keep. A runner being replaced leaves them as they were; a drain, a lower target or a host out of contact lowers them | — | — |
| **In contact** | Whether the host's worker polled within the last minute | — | — |
| **Jobs waiting** | Jobs queued for your own runners in the served repositories that are being looked at | — | — |

For the day and week views each point is an average, with the **peak** kept
beside it for CPU, memory, busy runners and waiting jobs: a machine that spent
two minutes of thirty at 100 % shows a low average and a peak of 100 %.

## Read with care

- **A Mac's numbers are the whole Mac's.** Its runners are not Mac processes:
  they run inside the container engine's Linux virtual machine. The Mac's CPU
  includes that virtual machine's work, which is what you want to know. The
  Mac's memory includes whatever the virtual machine has claimed, and **a
  virtual machine does not give memory back promptly when jobs end** — memory
  on a Mac host stays high after a burst. That is the Mac's real state; it does
  not mean jobs are still running.
- **Engine disk is not measured on a Mac.** The engine's data lives inside its
  virtual machine's disk image; the Mac's free space says nothing about how
  full the engine is.
- **A host low on space is marked, not charted.** When the newest report of a
  host says less than 10 GiB is free on a volume it measured — the engine's
  on Linux, the Mac's own on a Mac — the host is marked "low on space" in the
  Activity panel's list of hosts and its table, and listed under "needs a
  look" with what is free. A volume that was not measured is never called
  low: "not measured" stays "not measured". The figure is the newest report's
  and is held in the server's memory, so after a restart of the server it is
  back with the host's next report; a worker that does not send the Mac's own
  disk changes nothing.
- **Load average is deliberately absent.** It does not mean the same on macOS
  and Linux, and it is not a share, so machines of different sizes cannot be
  compared by it.
- **A host's newest point can be up to about 40 seconds old.** Samples travel
  with the poll, which the server holds for up to 25 seconds. Runner counts are
  the server's own and are current.
- **One sample, one point.** A sample is placed by the server's clock at the
  poll's arrival less the age the worker gave it, so its moment moves with the
  time each poll spent on the way. A sample that follows the host's last one by
  a whole number of intervals goes that many points after it, as long as it was
  taken no more than half a point (7.5 s) outside the point it is put in.
- **Empty is not zero.** Where nothing was recorded — the server was stopped,
  the host was out of contact, a sample spanned a sleep — the record holds
  nothing, and the API returns `null`.
- **"Not reported"** means the host's worker has never sent measurements: it is
  older than 0.9.0, or could read nothing. Its runners and contact are still
  recorded. Update the worker to change it.
- **The numbers are a view for you.** Nothing in Running Man places runners or
  takes any decision by them. A host reports on itself; a compromised host
  could report anything.
- **No per-job figures.** The record says how busy a machine was, not which
  job made it so.

## What a host sends

A CPU share, memory used and total, on Linux the free and total bytes of one
file system, the number of logical CPUs, the engine's CPU count and memory, and
the names of the methods used. **Not sent**: process names, command lines,
paths, user or host names, addresses, anything about a job or repository. The
full format is in the
[worker API](../specs/012-activity-graphs/contracts/worker-api.md).

## On a host

```sh
running-man-worker activity          # two readings a second apart, and how each was measured
running-man-worker activity --json
```

It needs no pairing and sends nothing. Compare it with `top` and `free` on
Linux, or Activity Monitor on a Mac.

## What it costs

On Linux a sample is two small file reads; on a Mac one run of `vm_stat` and a
read of the CPU counters. No container is started and the engine is asked
nothing more than before. On the server the whole record is at most 941 rows
per host — about 1.2 MB for ten hosts, however long it runs. The cost on a
small host has been reasoned, not measured.
