# Quickstart: Validating Scale Sets

Three parts: what runs without GitHub (simulated), the live spike of increment A, and the acceptance of increments B and C. **Everything live is LIVE VALIDATION PENDING.** No simulated row may stand in for a live one.

## A. Automated (no GitHub, no engine, no second machine) — *simulated*

```bash
bun tsc --noEmit
bun test shared/bigids.test.ts shared/scale-set-wire.test.ts src/github/scale-sets.test.ts scripts/scale-set-spike.test.ts   # increment A
bun test shared/grants.test.ts src/core/scale-set-session.test.ts tests/integration/scale-sets.test.ts                       # increment B
bun test tests/integration/worker-wire.test.ts                                                                             # the worker interface did not change
bun test tests/integration/docs.test.ts && bun scripts/scan-evidence.ts specs/*/evidence
```

What the simulated suite shows: that each request is built as [contracts/github-port.md](./contracts/github-port.md) states, that the session loop, grants, guards and recovery do what [contracts/scale-set-session.md](./contracts/scale-set-session.md) says, against an in-memory GitHub. What it cannot show: that GitHub behaves as the in-memory one does. That is part B.

## B. The live spike, increment A — **LIVE VALIDATION PENDING**

### What you need

- One organization of your own with Running Man's App installed and the organization permission "Self-hosted runners: Read and write" granted, and the runner group Running Man 0.7.0 or later created there.
- Two private repositories in it: one **ticked** (in the group), one **not ticked**. Each needs a workflow you can start by hand (`workflow_dispatch`) with a single trivial job whose `runs-on` is an input, so that the scale set's name can be passed when you start it.
- A machine with Docker whose architecture you know (the server's host will do), for the one job that is run.
- About an hour. The script waits where a step needs you and says what to do.

Optional, for L-11: a private repository of a personal account with that account's App.

### How it is run

```bash
bun scripts/scale-set-spike.ts --data-dir <DATA_DIR> --account <installation id> --report specs/011-scale-sets/evidence/spike-report.md
```

- `--data-dir` lets the script use the App key exactly as the server holds it (sealed; the application secret is read from the environment as the server reads it). Nothing is written to that directory. The server may keep running: the spike uses a throwaway scale set name (`rm-spike-<random>`) that no workflow of yours names.
- No token, key or one-job configuration is accepted as an argument or printed. Where a runner must be started, the script writes the configuration **once** to a named pipe in a private temporary directory and prints a command of this shape for you to run in a second terminal on the same machine:

  ```bash
  ACTIONS_RUNNER_INPUT_JITCONFIG="$(cat <pipe>)" docker run --rm -e ACTIONS_RUNNER_INPUT_JITCONFIG <the runner image Running Man uses> /home/runner/run.sh
  ```

  The value is passed by name into the container's environment and appears on no command line and in no file.
- On any exit — finished, failed, Ctrl-C — the script closes its session, removes any runner it registered that is not running a job, and deletes its scale set. A second run begins by looking for leftovers of the first (by the recorded ids in the report's private side file, which holds ids only and is not committed).

### The steps, in order

The script performs them in this order and stops at the first that makes the rest meaningless. Each writes one section of the report: what was sent (method, path shape, header names), what came back (status, header names, the *shape* of the body — keys and value types, lengths of strings, magnitudes of numbers), and timing. The ids are those of [evidence/README.md](./evidence/README.md).

| Step | Does | You do | Settles |
| --- | --- | --- | --- |
| 1 | The three-step credential exchange for the organization | — | L-01 (permissions), L-02 (admin token lifetime from `exp`), R-2 |
| 2 | The same calls again with a plain `User-Agent` and without Go's zero `createdOn` | — | L-03 |
| 3 | Reads the runner group by name through the Actions service; compares its id with the REST id on record | — | L-12 |
| 4 | Creates scale set `rm-spike-…` in that group, name as only label; reads it back by id and by name | — | L-01, the create body |
| 5 | Opens a session; opens a second one on purpose | — | L-14 (what a second listener gets) |
| 6 | Long-polls three times with nothing queued, capacity 1, over one reused connection, then over fresh ones | — | L-05 (the poll from Bun), the 50-second hold, L-15 (rate-limit headers, REST allowance before and after) |
| 7 | Waits for a job | Start the workflow in the **not ticked** repository with the scale set's name; wait 3 minutes | **L-13 — the boundary.** Nothing must be announced. If a job is announced the script stops here and says so in the report's first line. |
| 8 | Waits for a job | Cancel that run. Start the workflow in the **ticked** repository | The `JobAvailable` message and statistics (every field's shape), L-04 (id magnitudes), L-19 (`jobId` against the REST job id) |
| 9 | Acknowledges the message **without acquiring**; polls with capacity 0 for 5 minutes, then capacity 1 for 5 minutes | Watch the run page: note what it says while waiting | L-06 (capacity 0), L-07 (is it announced again; totals meanwhile), L-16 in part |
| 10 | Acquires the job (now at least 10 minutes old); records what comes back and the next messages | — | L-07 (late acquire), `JobAssigned` |
| 11 | Does **nothing** for the time you choose (default 20 minutes; `--wait-assigned 90` for the full picture) | — | L-08 (when GitHub cancels the assignment and re-queues; how many times; what messages arrive) |
| 12 | Obtains a one-job configuration; reads the runner back; lists the organization's runners through REST | Run the printed command in a second terminal | L-18 (the unchanged image starts and takes the job), L-20 |
| 13 | Records `JobStarted` and `JobCompleted`; checks the runner is gone afterwards | Watch the job finish | Messages' shapes, times usable for minutes, L-18 |
| 14 | Closes the session; starts the workflow's wait | Start the workflow in the ticked repository again; wait 3 minutes; note the run page | L-16 (scale set exists, nobody listening) |
| 15 | Opens a new session; reads its first statistics and first message id | — | L-09 (ids across sessions), recovery reading |
| 16 | Obtains a configuration but you do **not** start a runner; removes the runner registration; then cancels the run | Cancel the run when asked | Removing an idle registration; what a cancelled waiting job sends |
| 17 | Kills its own session without closing it (simulated crash), waits 60 seconds, opens a new one without closing the old | — | L-14 (how long a dead session blocks), then closing the remembered one |
| 18 | Deletes the scale set; starts the wait | Start the workflow naming the now-deleted name; note the run page after 3 minutes, then cancel it | L-17 |
| 19 | Optional, with `--labels`: creates a second scale set with labels `[rm-spike-…, linux]` and waits | Start the workflow three times: name alone, `[self-hosted, name]`, `[name, linux]` | L-10 |
| 20 | Optional, with `--personal <installation id> --repo <id>`: steps 1, 4, 5, 8, 12, 13 for a personal account's repository | As above | L-11 |

Afterwards: `bun scripts/scan-evidence.ts specs/*/evidence`, read the report, and fill the rows of [evidence/README.md](./evidence/README.md). **Do not proceed to increment B until L-01, L-05, L-13 and L-18 are observed.**

## C. Live acceptance, increments B and C — **LIVE VALIDATION PENDING**

Needs two accounts (an organization and either a second organization or a personal account, as L-11 allows), each with its App, and two paired hosts offering the same kind.

| Part | Checks | Rows |
| --- | --- | --- |
| 1 — Upgrade | 0.8.x → 0.9.0: nothing written to GitHub, hosts paired, every account still the earlier way; a 0.8.x worker left as it is | B-01, B-02 |
| 2 — First scale set | Move one account; create a scale set; `runs-on: <name>`; a job runs; nothing registered while nothing waits | B-03 to B-06 |
| 3 — The boundary | A job from a repository not ticked gets no runner; the group changed outside holds the set within 2 minutes; "Put back" | B-07 to B-09 |
| 4 — One pool, fair turns | Second account; a burst of 10 in one, one job in the other; every slot used; the other starts by the second freed slot; an account maximum | B-10 to B-13 |
| 5 — Failure and restart | Suspend one App; stop and start the server with jobs queued; kill it mid-grant; no job lost, none doubled | B-14 to B-17 |
| 6 — Records and savings | Per repository, per account, total; each runner's job; requests spent against the earlier way | B-18 to B-20 |
| 7 — Moving back | An account back to registration with a job running; and forth again | C-01 to C-03 |
| 8 — Write-up | Redacted export, scan, findings corrected in the product's wording | C-04 |

## D. Spot checks

```bash
# No token or one-job configuration in the stored data's text columns or the logs of a test run
bun test tests/integration/security.test.ts
# The worker interface did not change
git diff --stat main -- shared/protocol.ts worker/        # expect nothing
# No inline deferred-work marker
grep -rnE "TODO|FIXME|XXX" shared/ src/ worker/ scripts/ frontend/src docs/ || echo "none"
```

## Status

Design only. Part A does not exist yet; parts B and C are **LIVE VALIDATION PENDING**.
