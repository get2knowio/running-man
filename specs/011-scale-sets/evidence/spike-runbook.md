# Runbook: the scale set spike

One run, by the owner, on one organization. It answers whether runner scale sets work for your accounts **from Running Man's own stack**, before anything in the product is changed. Plan for **under an hour**: about 35 minutes of built-in waiting, five times starting a workflow by hand, one job that runs.

Nothing here has been run against GitHub yet. The script was run end to end as a process against a stand-in on a local socket ([spike-sample.md](./spike-sample.md) is that run's report); the Docker commands around it in step 2 were written from the repository's `compose.yaml` and were not tried against a real deployment.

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
4. **Docker** on some machine, for the one job (step 13). The server's machine will do.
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

### 3. Do what it asks, when it asks

Each request starts with `>>> DO NOW` and waits for Enter; each question starts with `>>> ANSWER` and takes one letter (what the run's page shows: `q` queued or waiting, `f` failed, `c` cancelled, `o` anything else).

| Step | It says | You |
| --- | --- | --- |
| 8 | start the workflow in the repository OUTSIDE | Start it in *outside* with the printed name. Press Enter. Wait 3 minutes. **Nothing may be announced.** |
| 9 | cancel that run, start in the repository in the group | Cancel it. Start the workflow in *in* with the same name. Press Enter. |
| 10 | (10 minutes of waiting) then a question | Look at the run's page; answer with a letter. |
| 11–12 | (20 minutes of waiting) | Nothing. For the full picture of what GitHub does with a job that gets no runner, run again later with `--wait-assigned 90`. |
| 13 | start one runner | Second terminal: paste the one command that fits (below). |
| 14 | — | Watch the job run and end. |
| 15 | start the workflow again; a question after 3 minutes | Start it in *in*; press Enter; answer with a letter. |
| 16 | cancel the run that is waiting | Cancel it. Press Enter. |
| 18 | start once more (the scale set no longer exists); a question; cancel | Start, Enter, answer after 3 minutes, cancel, Enter. |

**Step 13, the runner.** The one-job configuration is the only secret that leaves the script, and it leaves once, through a named pipe in `.scale-set-spike/` (a directory only its owner can enter). It is on no command line, in no file and never on the screen. The script prints the command with the pipe's real path; use the one that fits:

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

## What each outcome means

The first line of the report is one of:

| First line | Means | Next |
| --- | --- | --- |
| `VERDICT: GO` | The four deciding checks passed: the App may do it and the plan allows it (L-01); the long poll works from this stack (L-05); the runner group bounded the scale set (L-13); the stock image ran one job from a scale set's configuration and was gone (L-18). | Increment B is planned in detail from the report's other sixteen answers. |
| `VERDICT: NO-GO — L-01 failed` | The permission is missing, or the plan gives no runner groups, or GitHub refused the exchange or the scale set. | Read the section: if it is the permission, grant it and run again. Otherwise scale sets are not available to this account. |
| `VERDICT: NO-GO — L-05 failed` | The long poll could not be made from Bun, neither as it comes nor on a connection of its own. | The decision to make the calls from the server is to be revisited. Nothing was built on it yet. |
| `VERDICT: NO-GO — L-13 failed` | **A job from a repository outside the runner group reached the scale set.** | Organization scale sets must not be used. This is the finding the spike exists for. |
| `VERDICT: NO-GO — L-18 failed` | The configuration did not start a runner on the stock image, or the job did not run to success on it, or the registration stayed. | The worker could not be left unchanged; the design's "no worker change" is to be revisited. |
| `VERDICT: NOT DETERMINED — …` | A deciding check was not reached: interrupted, nobody started the workflow or the runner in time, or no `--outside-repo` was given. | Run again. Nothing is decided. |

The other checks do not decide; each tunes increment B (for example L-07: take a job at once or when a slot is free; L-08: how long a taken job may wait for a host; L-12: whether the group must be looked up by name; L-14: how a crashed server gets its session back).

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
