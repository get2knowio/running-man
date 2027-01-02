# Quickstart: Validating Scale Sets for Every Kind of Runner

Two parts: what runs without GitHub (simulated), and the live checks of each increment on the lab. **Everything live is LIVE VALIDATION PENDING.** No simulated row may stand in for a live one. Nothing here is built yet; the commands in part A name the tests each increment adds.

## A. Automated (no GitHub, no engine, no second machine) — *simulated*

```bash
bun tsc --noEmit
bun test shared/runner-type.test.ts src/core/positions.test.ts tests/integration/scale-set-only.test.ts        # increment B
bun test tests/integration/scale-set-sandbox.test.ts tests/integration/worker-wire.test.ts                     # increment C; the worker interface did not change
bun test shared/host-room.test.ts shared/scale-plan.test.ts tests/integration/scale-set-shared-slots.test.ts   # increment D
bun test shared/routing.test.ts src/core/routing.test.ts tests/integration/routing.test.ts                     # increment E
bun test --timeout 60000 tests/integration/docs.test.ts tests/integration/no-inline-deferrals.test.ts tests/integration/no-primary.test.ts
bun scripts/scan-evidence.ts specs/*/evidence
```

What it shows, and what it cannot: [evidence/README.md](./evidence/README.md), last section.

## B. Live, on the lab — **LIVE VALIDATION PENDING**

### What you need

- One organization of your own with Running Man's App, the organization permission "Self-hosted runners: Read and write", and the runner group Running Man created.
- A private scratch repository in it, ticked, with a workflow of one job started by hand that takes two inputs: the `runs-on` value and a number of seconds to sleep. For increment C a second job in it that builds and runs a small container.
- Host A: a limit of 2, offering the container kind and the sandbox kind (the sandbox kind passing its own check, at a maximum of 1). Host B: a limit of 1, the container kind.
- `SCALE_SETS=true`. `SCALE_SET_OFFER` unset.
- For increment E: the variable permission of 006, and one destination you are willing to run two scratch jobs on.
- A copy of the server's data before each upgrade.

Write what you see, with times, into `evidence/live-run-<date>-<increment>.md`; name no account, repository, person or host; scan before committing.

### Increment A — before anything is built (release 0.15.2)

1. **NA-01 (S-21).** Stop host B, so that host A is the only host of the kind. Start the scratch job on `running-man-linux-arm64` with sleep 300. When it runs, press **Drain** on host A. Start a second job. See: the row says *no host*, *Capacity reported* 0 with 1 busy; the first job succeeds; the second stays queued at GitHub with nothing assigned on the row, also when the first ends. Press **Resume**: the second is assigned and started within about fifteen seconds. **If GitHub cancels the running job, stop here and report it.**
2. **NA-02.** The same with **Update** (drain first) in place of Drain, on a host whose worker is behind the server.
3. **NA-03.** 011's steps 14, 16, 17 and 20 of `docs/scale-sets.md`, on scratch things only.
4. **NA-04.** Three jobs with `LOG_LEVEL=debug`; from the log, for each, when the poll that was open at the job's start was sent, whether it was ended early, and when the message that the job started came.

**Go on to B only if step 1 came out as expected.**

### Increment B — scale set only, for the container type

1. Upgrade the server (workers whenever). Check: nothing changed; the organization is still "beside".
2. **NB-01.** Start a job on the standing labels (sleep 180) so that one standing runner is busy. On the organization's row choose **Scale set only** for Linux ARM64 containers; read what it says; confirm.
3. **NB-02.** Ten minutes at rest: no runner of the type at GitHub; both cards "ready".
4. **NB-03.** Ten jobs on `running-man-linux-arm64`, sleep 10.
5. **NB-04.** One job on the standing labels: see the sentence on the home page.
6. **NB-05.** **Keep standing runners again** under a running job; then back to scale set only under a running job.
7. **NB-06.** Restart the server with one job running and one queued.
8. **NB-07.** **Update all** with nothing running (needs workers behind the server).
9. **NB-08.** Stop host B, read the number, start host B, read it again; two jobs together.
10. **NB-09.** Only where the heartbeat is in use.

**Going back:** **Keep standing runners again** on the row. To an earlier release: do that first for every organization, then restore the copy of the data.

### Increment C — the sandbox scale set

1. **NC-01.** In *Scale sets*, create the set for Linux ARM64 sandbox; **Start listening, beside standing runners**. Run the container-building job with `runs-on: running-man-linux-arm64-sandbox`. On host A: `running-man-worker service logs`, and see the sandbox verified before the launch is claimed.
2. **NC-02.** Ten such jobs, one after another; the five times for each.
3. **NC-03, NC-05.** Only if they arise by themselves.
4. **NC-04.** `running-man-worker limit --offering linux/arm64/sbx-sandbox 0` on host A; queue a job; back to 1.
5. **NC-06.** Three ordinary jobs of sleep 300 (they fill the container slots), then a fourth.
6. **NC-07.** A sandbox job cancelled ten seconds after it is assigned.
7. **NC-08.** **Scale set only** for the sandbox type; at rest `sbx ls` on host A shows no sandbox of Running Man's; one more sandbox job.

**Going back:** the sandbox type to beside; the workflow line back to `[self-hosted, linux-sandbox, ARM64]`.

### Increment D — a host's slots shared by its kinds

1. On host A's card set the container kind's number to 2 (the sandbox kind stays at 1; the limit stays 2). **ND-08:** read the card.
2. **ND-01.** Three ordinary jobs together (sleep 120). Then one ordinary job on host A (start it while host B is busy) and a sandbox job.
3. **ND-02, ND-03.** Make host B busy and one slot of host A busy (two ordinary jobs, sleep 600). Start a sandbox job and an ordinary job within a second of each other (sleep 120). Ten times.
4. **ND-04.** The same with sleep 420 for the pair and the two background jobs long enough (sleep 900).
5. **ND-05.** The same with sleep 240, and restart the server while one waits.
6. **ND-07.** One ordinary job with both hosts idle, ten times.

**Going back:** the container kind's number on host A back to 1.

### Increment E — routing by the switch

1. **NE-01.** The scratch workflow's `runs-on` is the line of `docs/cloud-runners.md`. On the routing panel the variable reads `["running-man-linux-arm64"]`. Run the job.
2. Choose the fallback for the container type; turn **automatic routing** on.
3. **NE-02, NE-03.** Stop both hosts; wait; run a job; start a host; wait; run a job.
4. **NE-04.** An hour of a full pool (jobs of sleep 600, queued several deep).
5. **NE-05.** Update host B's worker with host A stopped.
6. **NE-06, NE-07.** Pin; release; edit the variable by hand at GitHub.
7. **NE-08.** Change the scratch workflow to the per-type lines; run both jobs while the list is still written.
8. **NE-09.** Move the place to the map; set the sandbox kind's maximum to 0 on host A; wait; run both jobs.
9. **NE-10, NE-11, NE-12.** On scratch workflows only.

**Going back:** automatic routing off; the form back to the list; the variable set by hand as in 006.

## C. Spot checks

```bash
# No token or one-job configuration in the stored data's text columns or the logs of a test run
bun test tests/integration/scale-set-secrets.test.ts
# The worker interface did not change
bun test tests/integration/worker-wire.test.ts
# No inline deferred-work marker
bun test tests/integration/no-inline-deferrals.test.ts
```

## Status

Specified and planned on 2027-01-02. Not built. Every live row pending.
