# Quickstart: Validating Scale Sets

Three parts: what runs without GitHub (simulated), the live spike of increment A, and the acceptance of increments B and C. **Everything live is LIVE VALIDATION PENDING.** No simulated row may stand in for a live one.

## A. Automated (no GitHub, no engine, no second machine) — *simulated*

```bash
bun tsc --noEmit
bun test shared/bigids.test.ts shared/scale-set-wire.test.ts src/github/scale-sets.test.ts scripts/scale-set-spike.test.ts   # increment A
bun test shared/scale-plan.test.ts src/core/scale-set-session.test.ts tests/integration/scale-sets.test.ts                   # increment B
bun test tests/integration/worker-wire.test.ts                                                                             # the worker interface did not change
bun test tests/integration/docs.test.ts && bun scripts/scan-evidence.ts specs/*/evidence
```

What the simulated suite shows: that each request is built as [contracts/github-port.md](./contracts/github-port.md) states, that the session loop, starts, capacities, guards and recovery do what [contracts/scale-set-session.md](./contracts/scale-set-session.md) says, against an in-memory GitHub. What it cannot show: that GitHub behaves as the in-memory one does. That is part B.

## B. The live spike, increment A — **LIVE VALIDATION PENDING**

**Built and proven against a stand-in. Run twice against GitHub, both known only as the operator reported them: on 2026-12-29 it stopped at step 9, verdict not determined ([evidence/spike-run-2026-12-29.md](./evidence/spike-run-2026-12-29.md)); on 2026-12-30, with `--deciding-only`, steps 1 to 11 were reported as `VERDICT: GO` — L-01, L-05, L-13 and L-18 pass ([evidence/spike-run-2026-12-30.md](./evidence/spike-run-2026-12-30.md)). Steps 12 to 18 have not been run: L-06, L-07, L-08 and L-16 among them. The steps below are the order made after the first run (research.md R21).** The plain, step-by-step guide for the run is [evidence/spike-runbook.md](./evidence/spike-runbook.md); this part says what the script does and what each step settles.

### What you need

- One organization of your own with Running Man's App installed and the organization permission "Self-hosted runners: Read and write" granted to it.
- Two private scratch repositories in it that the App's installation can see: one that the spike puts **in** a runner group of its own, one that stays **outside**. Each needs the hand-started workflow the script prints with `--dry-run` (one trivial job whose `runs-on` is an input).
- A checkout of this repository with `bun`, on the machine that holds the server's data directory, with `APP_SECRET` in the environment as the server has it. The production image holds no `scripts/`, so the script is not run inside the server's container.
- A machine with Docker for the one job that is run (the same machine will do).
- About an hour for everything; about a quarter of an hour for the verdict alone (`--deciding-only`). The script waits where a step needs you and says what to do.

Optional, for L-11: a private repository of a personal account on which the App is installed too.

### How it is run

```bash
bun scripts/scale-set-spike.ts --org <organization> --repo <repository in> --outside-repo <repository outside> --dry-run   # prints the plan; touches nothing
bun scripts/scale-set-spike.ts --org <organization> --repo <repository in> --outside-repo <repository outside>
bun scripts/scale-set-spike.ts --cleanup                                                                                  # only after a run that was killed outright
```

- The App's key is used exactly as the server holds it: sealed in the database of `--data-dir` (or `DATA_DIR`), opened **read-only**, unsealed with `APP_SECRET` from the environment. The installation is found by the organization's name among those the server has accepted. No key, token or one-job configuration is accepted as an argument or printed.
- **The server may keep running.** The spike creates a runner group and a scale set of its own, both named `rm-spike-<random>`; it never reads, changes or registers anything in the runner group Running Man uses, and no workflow of yours names the throwaway name. It does spend from the same installation's REST allowance (a few dozen requests).
- It asks for confirmation, naming the organization and what it will create, unless `--yes`.
- Where a runner must be started, the script writes the configuration **once** into a named pipe in a private directory (`.scale-set-spike/`, mode 0700) and prints a command of this shape for a second terminal:

  ```bash
  ACTIONS_RUNNER_INPUT_JITCONFIG="$(cat <pipe>)" docker run --rm -e ACTIONS_RUNNER_INPUT_JITCONFIG ghcr.io/actions/actions-runner:latest /home/runner/run.sh
  ```

  The value is passed by name into the container's environment, as the worker passes it; it appears on no command line and in no file. A variant for Docker on another machine sends the pipe's content over `ssh`'s input.
- On any exit — finished, failed, Ctrl-C, a termination signal, a lost terminal — the script closes its sessions, removes any runner registration that is not running a job, deletes its scale sets and its runner group, and writes the report. Before creating anything it records the throwaway names in `.scale-set-spike/created.json` (ids and those names only; never committed); a run that was killed outright is cleaned up by `--cleanup`, or by the next run before it starts.
- Exit code: 0 GO · 1 NO-GO · 2 could not start · 3 not determined · 4 something could not be removed.

### The steps, in order

The script stops at the first failure that makes the rest meaningless (L-01, L-05, L-13, L-18). Every job message, and every acquire call, is printed as it comes and listed in the report as one redacted line: seconds since the session opened, the step, the capacity reported, how many digits the message id has, the message type by name, which job of the run it is about (by number), how many digits the request id has and whether it is 0, the result word, whose runner it names (none, the spike's, another), and the totals. A stop prints what was seen until then. The report's first line is the verdict; each check has a section with what was observed; a last part lists, per kind of call, the statuses, header names and the *shape* of each body (member names and value types, lengths of tokens, digit counts of numbers — never a value, and not even the length of a name or an address). The ids are those of [evidence/README.md](./evidence/README.md).

| Step | Does | You do | Settles |
| --- | --- | --- | --- |
| 1 | Reads what the installation may do; checks that both repositories are visible and private | — | L-01 (permissions). Stops before creating anything if the permission is missing or a repository is public. |
| 2 | The three-step credential exchange, twice | — | L-01, L-02 (admin token lifetime from `exp`; repeatable) |
| 3 | Creates its own runner group (selected repositories, public not allowed) holding the one repository; reads it by name through the Actions service | — | L-01 (the plan offers runner groups), L-12 |
| 4 | Creates scale set `rm-spike-…` in that group, name as only label; reads it back by id and by name | — | L-01, the create body |
| 5 | Exchange with a plain `User-Agent`; a second scale set without Go's zero `createdOn`; a session without the nil `sessionId`; removes both | — | L-03 |
| 6 | Opens a session; opens a second one on purpose | — | L-14 (what a second listener gets), first totals |
| 7 | Long-polls three times with nothing queued, capacity 1, then twice asking for a connection of its own | — | **L-05** (the poll from Bun), the hold, L-15 (rate-limit header names) |
| 8 | Listens for 3 minutes | Start the workflow in the repository **outside** with the printed name | **L-13 — the boundary.** Nothing must reach the scale set: no message, no assigned job in the totals. If anything does, the script stops and the first line says so. |
| 9 | Listens until a job reaches the scale set: `JobAvailable`, or `JobAssigned` with nothing before it, or an assigned job in the totals. An announced job is taken at once with an acquire call; an assigned one needs none and gets none | Cancel that run; start the workflow in the repository **in** the group | L-07 in part (which of the two ways), L-04 (id magnitudes), L-19 (`jobId` against REST) |
| 10 | At once: obtains a one-job configuration; reads the runner back; lists the group's runners through REST; hands the configuration over through the pipe | Run the printed command in a second terminal, promptly | L-18, L-20, L-15 |
| 11 | Records `started` and `completed`; checks the runner is gone. An assignment taken back and given again meanwhile is recorded and waited through | Watch the job finish | **L-18**, times usable for minutes. **The four deciding checks are settled here**; `--deciding-only` ends the run. |
| 12 | A second job, left alone: 5 minutes reporting capacity 0, then 5 reporting capacity 1. If it was announced: not taken until the end, then taken | Start the workflow again; say what the run page shows (one letter) | L-06; L-07 (announced again? late take?) — or "not applicable in this flow" where it is assigned directly; L-16 in part |
| 13 | Gives that job no runner for 20 minutes more (`--wait-assigned 90` for the full picture) | — | L-08 |
| 14 | — | Cancel that run | What a cancelled assigned job sends |
| 15 | Closes the session and waits 3 minutes; opens a new session | Start the workflow again; say what the run page shows | L-16 (nobody listening), L-09 |
| 16 | Obtains a second configuration nobody uses and removes that registration | Cancel the waiting run | Removing an idle registration; what a cancelled waiting job sends |
| 17 | Forgets its session without closing it, waits 1 minute, opens a new one | — | L-14 (how long a dead session blocks; closing by the remembered id) |
| 18 | Deletes the scale set and waits 3 minutes | Start the workflow naming the deleted name; say what the run page shows; cancel | L-17 |
| + | Optional, `--labels`: a scale set with labels `[name, linux]` | Start the workflow three times: name alone, `["self-hosted", name]`, `[name, "linux"]` | L-10 |
| + | Optional, `--personal-repo owner/name`: creates a scale set on that repository, opens and closes a session, deletes it. No job is run there. | — | L-11 (reduced: creation and a session) |

Afterwards: `bun scripts/scan-evidence.ts specs/011-scale-sets/evidence/spike-report.md`, read the report, and fill the rows of [evidence/README.md](./evidence/README.md). **Do not proceed to increment B until L-01, L-05, L-13 and L-18 are observed.** *(2026-12-30: reported as passing by the operator. On that report increment B was planned and its first slice may be built behind a switch that is off; it carries no real work, and no two accounts share slots, before steps 12 to 18 are run and a report is committed — tasks.md T060, T061.)*

## C. Live acceptance, increments B and C — **LIVE VALIDATION PENDING**

Needs two accounts (an organization and either a second organization or a personal account, as L-11 allows), each with its App, and two paired hosts offering the same kind.

| Part | Checks | Rows |
| --- | --- | --- |
| 1 — Upgrade | The release before → this one: nothing written to GitHub, hosts paired, every place still the earlier way; `SCALE_SETS` off changes nothing; an older worker left as it is | B-01, B-02 |
| 2 — First scale set | Create a scale set for one organization; put it **beside** registration; `runs-on: <name>` in one workflow; a job runs; nothing registered while nothing is assigned; the standing runners untouched | B-03 to B-06 |
| 3 — The boundary | A job from a repository not ticked gets no runner; the group changed outside holds the set within 2 minutes; "Put back" | B-07 to B-09 |
| 4 — One pool, fair turns | Second account; a burst of 10 in one, one job in the other; every slot used; the other starts within the bound of the offer rule in force; two accounts and one slot; an account maximum | B-10 to B-13, B-21 |
| 5 — Failure and restart | Suspend one App; stop and start the server with jobs queued, after ten minutes and more; kill it between a job's assignment and its runner's start (the next start listens at once and starts the runner, whatever the first totals say of busy runners); a host that goes silent after it was told to start; no job lost, none doubled | B-14 to B-17, B-22 |
| 5a — A job with no runner (added after the full run of 2026-12-30) | With the pool's slots all held by standing runners, start a job that names the scale set: it stays **queued at GitHub**, the scale set reports capacity 0 and shows nothing assigned. Free a slot: the job is assigned and started within seconds. Then stop the only host's worker right after a job was assigned: within a minute the scale set's line and the strip at the top of the home page say a job has no runner; after 5 minutes it is taken back and **not** given again while no host is in contact; start the worker: the job runs, shown as one job, taken back once | B-23 to B-25 |
| 5b — One server only | Start a second server on the **same** data, as a mistake would: the first says another process uses its data and starts nothing; one runner per job; stop the second and restart the first | B-26 |
| 6 — Records and savings | Per repository, per account, total; each runner's job; requests spent against the earlier way | B-18 to B-20 |
| 7 — Moving back | A place from `scale_set` back to registration with a job running; and forth again | C-01 to C-03 |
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

Part A exists for increments A and slice B1 and passes. Part B was run three times by the operator and is known to us as reported: on 2026-12-30 the full run, 17 of 20 passed, L-07 not applicable, L-10 and L-11 not run ([evidence/spike-run-2026-12-30-full.md](./evidence/spike-run-2026-12-30-full.md)). No report file is committed. Parts B and C are **LIVE VALIDATION PENDING**.
