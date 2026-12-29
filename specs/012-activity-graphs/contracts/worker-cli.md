# Worker CLI: what 0.9.0 adds

## `running-man-worker activity [--json]`

Prints what this machine's worker would report, from two readings one second apart. Needs no pairing; sends nothing; exits 0.

```text
CPU: 50.5% of 4 logical CPUs busy over 1 s (proc-stat)
Memory: 0.42 GiB in use of 15.71 GiB (2.7%) (meminfo)
Engine disk: 27.69 GiB free of 251.97 GiB at /var/lib/docker (statfs)
Engine: 4 CPUs, 15.71 GiB (docker info)
```

Where something is not measured it says so and why, never a number:

```text
Engine disk: not measured (the engine keeps its data inside its own Linux VM)
Engine: did not answer
```

`--json` prints one object: `os`, `sources`, `cores`, `cpu` (0–1), `memUsedBytes`, `memTotalBytes`, `diskFreeBytes`, `diskTotalBytes`, `engine: { cpus, memoryBytes, dataRoot }`, with `null` for what was not measured. `dataRoot` is shown here for the operator and is **not** part of what the worker sends.

Use it to compare with `top` and `free` (Linux) or Activity Monitor (macOS).

## `running-man-worker run`

Unchanged in what it prints. It now samples every 15 s and sends the samples with its polls.
