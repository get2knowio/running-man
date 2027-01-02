# Quickstart: Validating Scale Sets for Every Kind of Runner

Two parts: what runs without GitHub (simulated), and the live checks of each increment on the lab. **Everything live is LIVE VALIDATION PENDING.** No simulated row may stand in for a live one. Nothing here is built yet; the commands in part A name the tests each increment adds.

## A. Automated (no GitHub, no engine, no second machine) — *simulated*

```bash
bun tsc --noEmit
bun test shared/runner-type.test.ts src/core/positions.test.ts tests/integration/scale-set-only.test.ts        # increment B
bun test tests/integration/scale-set-sandbox.test.ts tests/integration/worker-wire.test.ts                     # increment C; the worker interface did not change
bun test shared/host-room.test.ts shared/scale-plan.test.ts tests/integration/scale-set-shared-slots.test.ts   # increment D
bun test shared/scale-plan.test.ts tests/integration/scale-set-any.test.ts                                     # increment E
bun test shared/routing.test.ts src/core/routing.test.ts tests/integration/routing.test.ts                     # increment F
bun test tests/integration/scale-set-new-organization.test.ts                                                  # increment G
bun test --timeout 60000 tests/integration/docs.test.ts tests/integration/no-inline-deferrals.test.ts tests/integration/no-primary.test.ts
bun scripts/scan-evidence.ts specs/*/evidence
```

What it shows, and what it cannot: [evidence/README.md](./evidence/README.md), last section.

## B. Live, on the lab — **LIVE VALIDATION PENDING**

### What you need

- One organization of your own with Running Man's App, the organization permission "Self-hosted runners: Read and write", and the runner group Running Man created.
- A private scratch repository in it, ticked, with a workflow of one job started by hand that takes two inputs: the `runs-on` value and a number of seconds to sleep. For increment C a second job in it that builds and runs a small container. For increment E a third job that passes in a container and in a sandbox alike (no container engine, no connection to a name that is not on the sandbox's allow list).
- Host A: a limit of 2, offering the container kind and the sandbox kind (the sandbox kind passing its own check, at a maximum of 1). Host B: a limit of 1, the container kind.
- `SCALE_SETS=true`. `SCALE_SET_OFFER` unset.
- For increment F: the variable permission of 006, and one destination you are willing to run two scratch jobs on.
- For increment G: a second organization of your own with nothing that matters on it, and a private scratch repository in it.
- A copy of the server's data before each upgrade.

Write what you see, with times, into `evidence/live-run-<date>-<increment>.md`; name no account, repository, person or host; scan before committing.

### Increment A — before anything is built (release 0.15.2)

**Step 1 was REPORTED on 2027-01-02** (`specs/011-scale-sets/evidence/live-run-2027-01-02-s21.md`; not verified by us): with the **Drain** button, both points came out as expected. Step 2, the same under an update, was not run and is the one to make next.

1. **NA-01 (S-21).** Stop host B, so that host A is the only host of the kind. Start the scratch job on `running-man-linux-arm64` with sleep 300. When it runs, press **Drain** on host A. Start a second job. See: the row says *no host*, *Capacity reported* 0 with 1 busy; the first job succeeds; the second stays queued at GitHub with nothing assigned on the row, also when the first ends. Press **Resume**: the second is assigned and started within about fifteen seconds. **If GitHub cancels the running job, stop here and report it.**
2. **NA-02.** The same with **Update** (drain first) in place of Drain, on a host whose worker is behind the server.
3. **NA-03.** 011's steps 14, 16, 17 and 20 of `docs/scale-sets.md`, on scratch things only.
4. **NA-04.** Three jobs with `LOG_LEVEL=debug`; from the log, for each, when the poll that was open at the job's start was sent, whether it was ended early, and when the message that the job started came.

**Go on to B only if step 1 came out as expected** (reported so on 2027-01-02). **Make step 2 before a worker is updated under a real build.**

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
5. **NC-06.** Three jobs of sleep 300 that name the container set (they fill the container slots), then a fourth.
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

### Increment E — the scale set "any"

1. On host A's card set the container kind's number back to 1 (sandbox 1, limit 2), so that host A has a sandbox slot a container may not use. In *Scale sets*, create the set "any" for Linux ARM64; **Start listening**.
2. **NE-01.** Ten jobs on `running-man-linux-arm64-any`, sleep 10, nothing else running. Read the row: which class served each.
3. **NE-02.** Two jobs of sleep 300 on `running-man-linux-arm64` (they fill the container slots). Then one on the set "any". On host A: `running-man-worker service logs`. Five times.
4. **NE-03.** All three slots busy; one "any" job.
5. **NE-04.** (a) The sandbox kind at 0, container slots busy; an "any" job, then a sandbox job; the sandbox kind back to 1. Ten times. (b) An "any" job of sleep 420 in the sandbox slot; a sandbox job behind it.
6. **NE-05.** A job of each of two sets within a second of each other, for one slot both report. Ten times for each pair.
7. **NE-06.** The sandbox kind at 0: read the row of the set "any"; one job; back to 1.
8. **NE-07.** Only if it arises by itself. **NE-08.** Print `runner.name` and the labels in a job of each class.

**Before a real job names the set "any"** (this is the guide's text, and the job author's choice): run the job once with `runs-on: running-man-linux-arm64-sandbox` and once with `runs-on: running-man-linux-arm64`. The sandbox is the stricter of the two: its own image, outgoing connections only to the names on its allow list, less memory by default, and about 21 seconds to be made ready (reported for 0.15.2). If both pass, name the set "any". A job that needs a container engine names the sandbox set and never "any".

**Going back:** pause or remove the set "any"; the jobs name the container set again.

### Increment F — routing by the switch

1. **NF-01.** The scratch workflow's `runs-on` is the line of `docs/cloud-runners.md`. On the routing panel the variable reads `["running-man-linux-arm64"]`. Run the job.
2. Choose the fallback for the container request; turn **automatic routing** on.
3. **NF-02, NF-03.** Stop both hosts; wait; run a job; start a host; wait; run a job.
4. **NF-04.** An hour of a full pool (jobs of sleep 600, queued several deep).
5. **NF-05.** Update host B's worker with host A stopped.
6. **NF-06, NF-07.** Pin; release; edit the variable by hand at GitHub.
7. **NF-08.** Change the scratch workflow to the per-request lines; run the three jobs while the list is still written.
8. **NF-09.** Move the place to the map; set the sandbox kind's maximum to 0 on host A; wait; run the jobs.
9. **NF-10, NF-11, NF-12.** On scratch workflows only.
10. **NF-13.** The entry "any" under the map; then, back in the list form, choose "any" for the place, read what it says, run an unedited line, and go back.

**Going back:** automatic routing off; the form back to the list; the variable set by hand as in 006.

### Increment G — a new organization starts with scale sets

1. Upgrade. Check: the first organization is exactly as it was.
2. **NG-01.** Add the second organization. Read the confirmation: the scale sets it will create, and that no standing runner will be kept. Confirm. At GitHub: its runner group holds the sets and no runner, for ten minutes. Run a scratch job on its container set.
3. **Before any work that matters is moved to it: NG-02 to NG-08.** These are the rows feature 011 owes for two organizations (S-01, S-03, S-05, S-06, S-07, S-12, S-13), made with this organization and the first, on scratch jobs, by the steps of `docs/scale-sets.md` for each. Write what is seen into this feature's evidence and into 011's.
4. **NG-09.** Where you have one: add a personal account's repository, or a repository served on its own. It keeps standing runners; read why.
5. **NG-10.** After the release that switches stage 2 on: read the first organization's row where it still keeps standing runners; try to turn the heartbeat on for a repository of the new organization.

**Going back:** **Keep standing runners again** for the new organization. To an earlier release: do that first, then restore the copy of the data.

**What is not deprecated:** standing runners for a personal account's repositories and for a repository served on its own. Whether GitHub would give them a scale set is not measured (011's check L-11 was not run).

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

Specified and planned on 2027-01-02, and revised the same day with the owner's answers to the eight questions. Not built. Every live row pending; NA-01 REPORTED by the operator, not verified by us.
