# Runbook: the scale set spike

One run, by the owner, on one organization. It answers whether runner scale sets work for your accounts **from Running Man's own stack**, before anything in the product is changed. **The verdict comes after about a quarter of an hour**: the four deciding checks are settled by step 11, and `--deciding-only` ends the run there. The whole run, with the checks that only tune the next increment, takes **about an hour**: about 52 minutes of built-in waiting, five times starting a workflow by hand, one runner started by hand.

**One run was made against GitHub, on 2026-12-29, and stopped at step 9** with the verdict not determined; what the operator reported is in [spike-run-2026-12-29.md](./spike-run-2026-12-29.md). The script of that day waited for a job to be *announced* and GitHub, by that report, *assigned* it without announcing it. The script now takes a job either way and starts the runner at once; "What a rerun should show" below says what to expect. This version was run end to end as a process against a stand-in on a local socket, in both ways a job can arrive ([spike-sample.md](./spike-sample.md) is such a run's report); the Docker commands around it in step 2 were written from the repository's `compose.yaml` and were not tried against a real installation by whoever wrote this.

**A second run was made on 2026-12-30 with `--deciding-only`** and was reported as `VERDICT: GO` for the four deciding checks; what the operator reported is in [spike-run-2026-12-30.md](./spike-run-2026-12-30.md). It ended at step 11. **A third run, of all eighteen steps, was made on 2026-12-30** and was reported as `VERDICT: GO`, 17 of 20 passed; what the operator reported is in [spike-run-2026-12-30-full.md](./spike-run-2026-12-30-full.md). "The repeat" below says what is asked next. The section after it, "The remaining run", is what was asked before that run and is kept for the record.

## The repeat

What the full run left open, most important first (plan.md "What the remaining live run must answer"):

| | The question | How |
| --- | --- | --- |
| 1 | **Does a runner that registers after a job's third assignment get the job?** | In step 13, let the job be taken back twice and assigned a third time (about 10 minutes), wait a few minutes more, then start a runner with a one-job configuration of the scale set as in step 10. Does `JobStarted` come? What does the run page show? The script has no step for this yet (tasks.md T062); until it has, say what you did beside the report. |
| 2 | **Which labels does REST show for the scale set's runner?** | While the runner of step 10 is registered: the organization's runner list, the entry of that name, its labels. |
| 3 | **L-10** | The same run with `--labels`. |
| 4 | **L-11** | The same run with `--personal-repo <a private repository of a personal account with its App>`. |
| 5 | Is a job that was taken back held by a capacity of 0? | Not in the script yet (T062). |

**And without a run**: commit the report files of the runs already made (scanned first: `bun scripts/scan-evidence.ts`). Rows of [README.md](./README.md) change only from a committed report. Remove the temporary workflow files from the scratch repositories when the repeat is done.

**What a rerun of the whole script should now show**, if GitHub behaves as it was reported to: 17 of 20 passed, L-07 not applicable, the messages of step 12 to 16 as in the evidence file — `bun tests/spike-sample.ts` writes the same run against the stand-in ([spike-sample.md](./spike-sample.md)), whose default play is that report.

## The remaining run

**What**: the same script once more, on the same organization and the same two scratch repositories (their workflow files are still there), **without `--deciding-only`**. About an hour: steps 1 to 11 as on 2026-12-30 (about 8 minutes then), then steps 12 to 18, most of it waiting.

```bash
bun scripts/scale-set-spike.ts --org <organization> --repo <repository in> --outside-repo <repository outside>
```

With two hours to spare, add `--wait-assigned 90`: step 13 then watches a job that gets no runner for 90 minutes instead of 20, which is what shows every take-back and what follows the third.

**What it must answer, most important first** (plan.md "What the remaining live run must answer"):

| | Step | The question | Look for |
| --- | --- | --- | --- |
| 1 | 13 | **L-08.** A job is given to the scale set and gets no runner. When is it taken back, how does the wait grow, what follows the third time? | The times of each `JobCompleted(canceled)` and each `JobAssigned` after it; whether they name the same job number; what the run's page shows at the end. |
| 2 | 12 | **L-06.** Does a reported capacity of 0 keep a waiting job away, and how soon after the capacity goes to 1 is it given? | No message line during the five minutes at capacity 0, and what the totals say meanwhile; the seconds between "capacity 1 reported" and `JobAssigned`. |
| 3 | 12, 15 | **L-16.** With nobody listening, does the job stay queued, and is it given when the script listens again? | Your letter for what the run's page shows; whether `JobAssigned` comes for it after the new session opens, and how soon. |
| 4 | 16, 17 | Removing a registration nobody used; how long a session that was not closed blocks a new one (L-14). | The statuses. |
| 5 | 15, 18 | Message ids across sessions (L-09); a job naming a deleted scale set (L-17); the rate-limit header names (L-15). | |

**In step 10 the runner may be started by your script again**, as on 2026-12-30. It must take the one-job configuration from the named pipe into the container's environment, and put it on no command line, in no file and in no log. In step 12 and 13 **no runner is started**: that is the point of them.

**Afterwards**:

1. `bun scripts/scan-evidence.ts` on the report, read it once, and **commit it** as `specs/011-scale-sets/evidence/spike-report.md`. If the report of 2026-12-30 still exists, commit it beside it under a name of its own. Rows of [README.md](./README.md) change only from a committed report.
2. Remove the two temporary workflow files from the scratch repositories.
3. Tell us what is not in a report: how your script handed the configuration to the runner.

**Not asked now**: `--labels` (L-10) and `--personal-repo` (L-11). They decide nothing in increment B as planned; L-11 decides whether personal accounts can ever use scale sets.

## What it does to your organization

**Creates**, each under a throwaway name `rm-spike-<8 random characters>`:

- one runner group, for selected repositories only, public repositories not allowed, holding the one scratch repository you name;
- one scale set in that group, and for a few seconds a second one (name ending `-p`);
- sessions on them (a session is the right to listen; at most one at a time);
- two runner registrations: one runs your test job once and removes itself, one is removed unused (names ending `-1`, `-2`);
- with `--labels`, one more scale set (ending `-l`); with `--personal-repo`, one scale set on that repository for a few seconds.

**Removes** all of it before it ends — when it finishes, when a check fails, on Ctrl-C, on a termination signal, when the terminal is lost.

**Does not touch** the runner group Running Man uses, any runner or registration of a running server, any workflow file, any setting. **The server can stay up.** The only thing shared is the installation's REST allowance, of which the spike spends a few dozen requests.

**GitHub permissions used** (the App's own, through its installation; nothing is granted or changed by the script):

| Permission | Needed | For |
| --- | --- | --- |
| Organization "Self-hosted runners: Read and write" | **yes** | the organization's registration token (the entry to the scale set interface), and creating and deleting the runner group |
| Repository "Metadata: Read" | yes | seeing that the two repositories exist and are private |
| Repository "Actions: Read" | no | comparing one job's id with REST (L-19); skipped without it |
| Repository "Administration: Read and write" | only for `--personal-repo` | the registration token of a personal account's repository |

If the organization permission is missing the script says so at step 1 and creates nothing.

## Before you start

1. **Two private scratch repositories** in the organization, both visible to the App's installation (if the App is installed on selected repositories, select both). Call them *in* and *outside* here. Do not use repositories that matter.
2. **The workflow**, in both, as `.github/workflows/scale-set-spike.yml` on the default branch. `--dry-run` prints it too:

   ```yaml
   name: scale-set-spike
   on:
     workflow_dispatch:
       inputs:
         runs_on:
           description: The name the spike script prints
           required: true
   jobs:
     spike:
       runs-on: ${{ startsWith(inputs.runs_on, '[') && fromJSON(inputs.runs_on) || inputs.runs_on }}
       timeout-minutes: 5
       steps:
         - run: echo "ran on $RUNNER_NAME ($(uname -m))"
   ```

   **To start it:** the repository's Actions tab → "scale-set-spike" → "Run workflow" → paste the name the script prints into `runs_on`. Or: `gh workflow run scale-set-spike.yml -R <organization>/<repository> -f runs_on=<name>`. **To cancel:** open the run → "Cancel workflow", or `gh run cancel <run id> -R <organization>/<repository>`.
3. **Where to run it.** On the machine where the Running Man server runs, from a checkout of this repository (this branch). The script needs three things there and nothing pasted:
   - the server's **data directory** (it reads the App's key from the database in it, sealed, exactly as the server does; it opens the database read-only and changes no row);
   - **`APP_SECRET`** in the environment, the server's own (it unseals the key; it is never an argument);
   - `bun`. The production image holds no `scripts/`, so the script does not run inside the server's container.
4. **Docker** on some machine, for the one job (step 10). The server's machine will do. Pull the image beforehand (`docker pull ghcr.io/actions/actions-runner:latest`), so that the runner starts within seconds when it is asked for.
5. Two terminals.

## The run

### 1. Look before anything happens

```bash
bun scripts/scale-set-spike.ts --org <organization> --repo <in> --outside-repo <outside> --dry-run
```

Prints what it would create and call, and the workflow. It opens nothing and contacts nobody; it needs neither the data directory nor `APP_SECRET`.

### 2. Start it

**If the server runs from this repository's `compose.yaml`** (data in the volume `running-man-data`, settings in an env file): run the script in a throwaway container that sees the volume and the checkout. From the checkout:

```bash
docker volume ls | grep running-man-data          # the volume's full name, e.g. <project>_running-man-data
docker run --rm -v "$PWD":/work -w /work oven/bun:1 bun install --frozen-lockfile
docker run --rm -it --name rm-spike \
  -v <the volume's full name>:/app/data \
  -v "$PWD":/work -w /work \
  --env-file <the server's env file> -e DATA_DIR=/app/data \
  oven/bun:1 bun scripts/scale-set-spike.ts --org <organization> --repo <in> --outside-repo <outside>
```

`--env-file` hands `APP_SECRET` over without it being typed, shown or stored in the shell's history. The container runs as root, so `node_modules`, `.scale-set-spike/` and the report it leaves in the checkout belong to root.

**If `bun` is on the machine and the data directory is an ordinary directory:**

```bash
set -a; . <the server's env file>; set +a          # APP_SECRET into this shell, without typing it
DATA_DIR=<the data directory> bun scripts/scale-set-spike.ts --org <organization> --repo <in> --outside-repo <outside>
```

It prints the plan again and asks you to type `yes`. Then steps 1–7 run by themselves (about five minutes: five long polls of about 50 seconds each).

To stop once the verdict is known, add `--deciding-only`: the run ends after step 11, removes what it made, and the checks of steps 12 to 18 are written as "not run".

### 3. Do what it asks, when it asks

Each request starts with `>>> DO NOW` and waits for Enter; each question starts with `>>> ANSWER` and takes one letter (what the run's page shows: `q` queued or waiting, `f` failed, `c` cancelled, `o` anything else).

| Step | It says | You |
| --- | --- | --- |
| 8 | start the workflow in the repository OUTSIDE | Start it in *outside* with the printed name. Press Enter. Wait 3 minutes. **Nothing may reach the scale set.** |
| 9 | cancel that run, start in the repository in the group | Cancel it. Start the workflow in *in* with the same name. Press Enter. Within about a minute the script says how the job came: `JobAssigned` (assigned directly) or `JobAvailable` (announced; it takes it at once). **Have the second terminal ready before you press Enter.** |
| 10 | start one runner | Second terminal, **at once**: paste the one command that fits (below). A job that is assigned and gets no runner is taken back by GitHub after a time nobody has measured yet. |
| 11 | — | Watch the job run and end. The script then prints `The deciding checks are settled: …`. With `--deciding-only` the run ends here. |
| 12 | start the workflow again; a question after 10 minutes | Start it in *in*; press Enter; **start no runner**; answer with a letter what the run's page shows. |
| 13 | (20 minutes of waiting) | Nothing. For the full picture of what GitHub does with a job that gets no runner, run again later with `--wait-assigned 90`. |
| 14 | cancel that run | Cancel it. Press Enter. |
| 15 | start the workflow again; a question after 3 minutes | Start it in *in*; press Enter; answer with a letter. |
| 16 | cancel the run that is waiting | Cancel it. Press Enter. |
| 18 | start once more (the scale set no longer exists); a question; cancel | Start, Enter, answer after 3 minutes, cancel, Enter. |

**Every job message is printed as it arrives**, one line each, and the same lines are in the report under "Messages":

```text
+412 s, step 9, capacity 1 reported | message id of 9 digit(s) | JobAssigned, job #1, request id of 1 digit(s), the value 0, below 2^53 | totals: available 0, acquired 0, assigned 1, running 0, registered 0, busy 0, idle 0
```

Seconds since the session opened; the step; the capacity the script had reported; how many digits the message id has; the message type by its name, with the result word for a completion; which job of this run it is about (numbered in the order they were first seen — never its id); how many digits the request id has and whether it is 0; for a start or a completion, whether it names no runner, the spike's runner or another; GitHub's totals. An acquire call has a line too. No job, repository, runner or account is named, and no id is shown.

**If the script stops**, it prints `STOPPING: <why>. Seen until now: <how many messages of which type, how many acquire calls, the latest totals>` and the report lists every message that arrived. A stop never again says only that nothing came.

**The answers may come through a pipe.** The script reads lines from its input and does not need a terminal: Enter, the letters and the `yes` of the confirmation can be written to it by another program, which is how the automated suite drives it. `APP_SECRET` may be handed over by any means that puts it in the script's environment without typing it. The data directory may be mounted read-only: the script opens the database read-only and writes only the report and `.scale-set-spike/`, both in the checkout unless `--report` and `--private-dir` say otherwise. All three were done in the run of 2026-12-29, as reported.

**Step 10, the runner.** The one-job configuration is the only secret that leaves the script, and it leaves once, through a named pipe in `.scale-set-spike/` (a directory only its owner can enter). It is on no command line, in no file and never on the screen. The script prints the command with the pipe's real path; use the one that fits:

- the script runs in the container of step 2, Docker is on this machine:

  ```bash
  docker exec -i rm-spike cat <pipe> | { IFS= read -r ACTIONS_RUNNER_INPUT_JITCONFIG; export ACTIONS_RUNNER_INPUT_JITCONFIG; docker run --rm -e ACTIONS_RUNNER_INPUT_JITCONFIG ghcr.io/actions/actions-runner:latest /home/runner/run.sh; }
  ```

- the script runs directly on this machine:

  ```bash
  ACTIONS_RUNNER_INPUT_JITCONFIG="$(cat <pipe>)" docker run --rm -e ACTIONS_RUNNER_INPUT_JITCONFIG ghcr.io/actions/actions-runner:latest /home/runner/run.sh
  ```

- Docker is on another machine: the variant with `ssh` that the script prints; the configuration travels on `ssh`'s input.

In each, `-e NAME` without a value makes Docker take the value from the environment of the `docker` command: this is how Running Man's worker hands the configuration to the same image. The shell's history holds the command, which contains no secret. The runner prints its own log in that terminal, takes the job, and exits.

### 4. Read the result

The last lines on the terminal are the verdict and where the report is (`specs/011-scale-sets/evidence/spike-report.md` unless `--report` says otherwise). Then:

```bash
bun scripts/scan-evidence.ts specs/011-scale-sets/evidence/spike-report.md
```

The report names no account, repository, person or host and holds no id, address, token or configuration — only statuses, header names, shapes and timings. Read it once yourself before committing it; then fill rows L-01 to L-20 of [README.md](./README.md).

## What a rerun should show

Expectations from the operator's report of 2026-12-29 and from GitHub's sources (research.md R21). **They are expectations; the run is what counts.** If it differs, the report says how.

| When | Expect |
| --- | --- |
| Steps 1–7, about 5 minutes | As on 2026-12-29: L-01, L-02, L-03, L-05, L-12 pass. Nothing is asked of you. |
| Step 8, 3 minutes | You start the workflow *outside*. No message line. L-13 passes. |
| Step 9, within about a minute of starting the workflow *in* | One message line naming **`JobAssigned`**, with `assigned 1` in the totals, and a sentence that the job `was ASSIGNED DIRECTLY`. No acquire call. The request id is expected to have 1 digit and may be the value 0. (If the line names `JobAvailable` instead, the script takes the job at once and says so; everything after is the same.) |
| Step 10, at once | The command for the runner. Start it within a minute or two. |
| Step 11, 1 to 3 minutes | `JobStarted` naming the spike's runner, then `JobCompleted(succeeded)`. L-18 passes. `The deciding checks are settled: L-01 pass, L-05 pass, L-13 pass, L-18 pass. That is a GO so far.` **About 12 to 15 minutes after the start.** |
| If the runner is slow | `JobCompleted(canceled)` naming no runner, then `JobAssigned` again for the same job number: GitHub took the assignment back and gave it again. The script waits through it; the runner you started still takes the job. Each such pair is recorded for L-08. |
| Steps 12–14, about 31 minutes | The second job: at capacity 0, probably **no line at all** (L-06 then says the capacity held it back); at capacity 1, `JobAssigned`. L-07 ends as "not applicable in this flow". With no runner: `JobCompleted(canceled)` and `JobAssigned` in turns, with their times — that is L-08. |
| Steps 15–18, about 10 minutes | A job with no listener stays queued (L-16); the new session's first totals and message ids (L-09); a session that was not closed (L-14); a deleted scale set (L-17). |
| End | `VERDICT: GO`, then roughly `17 of 20 passed … 1 not applicable in this flow, 2 not run` (the two optional checks), `0 acquire call(s) made`, and everything removed. |

What would be a surprise, and is then the finding: no line at step 9 although the run is queued (the stop now says what the totals were); `JobStarted` naming a runner that is not the spike's; a failed L-18 with the runner online.

## What each outcome means

The first line of the report is one of:

| First line | Means | Next |
| --- | --- | --- |
| `VERDICT: GO` | The four deciding checks passed: the App may do it and the plan allows it (L-01); the long poll works from this stack (L-05); the runner group bounded the scale set (L-13); the stock image ran one job from a scale set's configuration and was gone (L-18). | Increment B is planned in detail from the report's other sixteen answers. |
| `VERDICT: NO-GO — L-01 failed` | The permission is missing, or the plan gives no runner groups, or GitHub refused the exchange or the scale set. | Read the section: if it is the permission, grant it and run again. Otherwise scale sets are not available to this account. |
| `VERDICT: NO-GO — L-05 failed` | The long poll could not be made from Bun, neither as it comes nor on a connection of its own. | The decision to make the calls from the server is to be revisited. Nothing was built on it yet. |
| `VERDICT: NO-GO — L-13 failed` | **A job from a repository outside the runner group reached the scale set.** | Organization scale sets must not be used. This is the finding the spike exists for. |
| `VERDICT: NO-GO — L-18 failed` | The configuration did not start a runner on the stock image, or the job did not run to success on it, or the registration stayed. | The worker could not be left unchanged; the design's "no worker change" is to be revisited. |
| `VERDICT: NOT DETERMINED — …` | A deciding check was not reached: interrupted, nobody started the workflow or the runner in time, no job reached the scale set, or no `--outside-repo` was given. | Read "Stopped early" and "Messages" in the report, then run again. Nothing is decided. |

The count after the verdict reads `N of 20 passed, N failed, N not determined, N not applicable in this flow, N not run`. **"Not applicable in this flow" is not a pass**: it marks a question that does not arise in the way GitHub delivered the job — L-07's "is an untaken job announced again, can it be taken later" where the job was assigned without being announced.

The other checks do not decide; each tunes increment B (for example L-07: whether jobs are announced to be taken or assigned directly, which decides what holds a job back — the acquire call or the reported capacity; L-06: whether a capacity of 0 holds it; L-08: how long an assigned job may wait for a host; L-12: whether the group must be looked up by name; L-14: how a crashed server gets its session back).

Exit code: 0 GO · 1 NO-GO · 2 could not start (nothing was created) · 3 not determined · 4 something could not be removed.

## If it was killed

Ctrl-C and a closed terminal are handled: the script removes everything and still writes the report. Only a hard kill (`kill -9`, power loss, the container removed) leaves things behind. Then, from the same checkout:

```bash
bun scripts/scale-set-spike.ts --cleanup                       # uses .scale-set-spike/created.json (ids and the throwaway names only)
bun scripts/scale-set-spike.ts --cleanup --org <organization>  # if that file is gone: finds runner groups named rm-spike-<8 hex characters>
```

(with the same `docker run …` wrapping as in step 2 if you used it). The next ordinary run does the first of these by itself before it starts.

**By hand**, if the script cannot be run at all: Organization → Settings → Actions → Runner groups → the group named `rm-spike-…`. What that page offers for a scale set inside a group was not checked for this runbook; the script's `--cleanup` is the tested way. What is left does nothing while it stays: no workflow names the throwaway name, the group holds only your scratch repository, an unused runner registration cannot run a job without its configuration (which was never stored), and a session only blocks a second listener on that same throwaway scale set.

A runner that is **running a job** is never removed; cleanup says so, the job finishes within the workflow's five minutes, the runner removes itself, and `--cleanup` then removes the rest.

## What it never does

- print, store or accept as an argument the App's key, `APP_SECRET`, any token, or the one-job configuration;
- write to the server's database;
- make a scale set call for a repository that is public (it checks, and stops);
- touch anything whose name does not start with its own throwaway name.
