# Availability heartbeat

Optional, and **off unless you turn it on**. From 0.5.2.

Some repositories send their jobs to self-hosted runners only on positive
evidence that a runner is alive: a small "heartbeat" workflow, whose single job
runs on the self-hosted label, must have **succeeded on the default branch
within the last N minutes**. Otherwise a routing job sends the work to a paid
fallback.

Something has to start that workflow regularly, and only while a runner can
really take it. GitHub's `schedule` trigger is not suitable: it drops and delays
runs, and it fires whether or not a runner exists. Running Man knows exactly
whether one of its runners is idle, so it can do the dispatching.

Contents:
[What it does](#what-it-does) ·
[The heartbeat workflow](#the-heartbeat-workflow) ·
[The permission, and what else it allows](#the-permission-and-what-else-it-allows) ·
[Turning it on](#turning-it-on) ·
[What the dashboard says](#what-the-dashboard-says) ·
[How a router can read it](#how-a-router-can-read-it) ·
[What it costs](#what-it-costs)

## What it does

For the connected repository, about once every interval, Running Man sends
GitHub one request that starts the workflow file you named
(`POST /repos/{owner}/{repo}/actions/workflows/{file}/dispatches`), on the ref
you named. It does so only when **all** of this holds:

1. The heartbeat is turned on in Settings.
2. The Mac is in contact.
3. The pool is started (not drained or draining), launches are not held, and at
   least one runner is idle and online in GitHub.
4. The newest run of that workflow on the ref is not queued or in progress.
5. The newest **successful** run of that workflow on the ref was created more
   than one interval ago, and Running Man itself has not dispatched within the
   interval.

Otherwise it does nothing, and the dashboard says why: one current reason,
replaced as things change. Nothing is dispatched to "catch up".

It never dispatches any other workflow, never re-runs or cancels a run, and
never enables or disables a workflow.

## The heartbeat workflow

Put this in `.github/workflows/runner-heartbeat.yml` on the default branch.
Replace `running-man-mac` with your deployment label (Settings → Runner).

```yaml
name: Runner heartbeat

on:
  workflow_dispatch:

permissions: {}

concurrency:
  group: runner-heartbeat
  cancel-in-progress: true

jobs:
  heartbeat:
    runs-on: [self-hosted, running-man-mac]
    timeout-minutes: 2
    steps:
      - run: echo "alive"
```

- `workflow_dispatch` is required: without it GitHub answers the dispatch with
  422 and the heartbeat stops with a notice.
- `permissions: {}` gives the job's token nothing. The job needs nothing.
- `concurrency` with `cancel-in-progress` keeps a run that nobody picked up from
  piling up behind the next one.
- One `echo` and no checkout: the job is there to prove that a runner took it.
- Keep the labels to ones every runner of the pool has. A job that asks for a
  label no runner carries is never picked up, and the heartbeat then says "the
  last heartbeat run has not finished" for as long as that run waits.

## The permission, and what else it allows

Dispatching a workflow needs one GitHub App permission at a higher level than
before:

| As GitHub shows it | Before 0.5.2 | For the heartbeat |
| --- | --- | --- |
| Repository permissions → **Actions** | Read-only | **Read and write** |

**What "Actions: Read and write" also allows**, in every repository the App is
installed on:

- re-running and cancelling workflow runs, and deleting runs and their logs;
- dispatching **any** workflow that has a `workflow_dispatch` trigger;
- disabling and enabling workflows;
- deleting artifacts and caches.

GitHub's own list is in its documentation, under "Permissions required for
GitHub Apps". GitHub offers nothing narrower. **What Running Man does with it:** it dispatches
the one workflow file named in Settings, in the connected repository, and
nothing else. The file name is checked to be a plain file name before it is
stored and again before every request.

Because the permission is broader than the use:

- Turn the heartbeat on only if you use it. Everything else in Running Man
  works with "Actions: Read-only".
- **Guard your other dispatchable workflows against a bot actor.** A deploy or
  release workflow with `workflow_dispatch` should not run for whatever holds
  the App's credential. For example, on its jobs:

  ```yaml
  if: github.actor != 'your-app-name[bot]'
  ```

  or better, a deployment environment with required reviewers, which the App
  cannot approve for itself.
- The App's private key stays on the Running Man server, encrypted
  ([SECURITY.md](../SECURITY.md)). Whoever controls that server can do what the
  App's permissions allow.

**Adding it to an existing App.** An App created by 0.5.2 or later requests it
from the start. For an App created earlier, do not re-create the App:

1. The App's owner opens the App's settings in GitHub → **Permissions &
   events** → Repository permissions → Actions → *Read and write*, and saves.
   Settings → **GitHub App installations** links there and says who the owner
   is.
2. Each account where the App is installed is asked by GitHub to approve the
   change, on its installation page. Until then that installation keeps its
   present permissions and everything that works today keeps working.
3. Running Man reads the installation's permissions back from GitHub every ten
   minutes, or at once with **Try again** in Settings → Availability heartbeat.

If you created the App with 0.5.2 or later and do not want it to hold the
permission, lower Actions to *Read-only* in the same place. Nothing but the
heartbeat needs it.

## Turning it on

Settings → **Availability heartbeat**, as a signed-in operator:

| Field | Meaning |
| --- | --- |
| Dispatch the heartbeat workflow | On or off. Off by default. |
| Workflow file | The file's name under `.github/workflows`, ending `.yml` or `.yaml`: letters, digits, `.`, `_` and `-`, with no folder. |
| Ref | The branch to dispatch on, whose runs are looked at. Leave it empty for the repository's default branch, which is read from GitHub when you save. If the default branch is renamed later, save again. |
| Interval | Minutes between heartbeats, 5 to 60. Default 10. |

Every change is written to the change record with who made it. The setting
belongs to the connected repository: connecting another repository leaves the
heartbeat off there.

## What the dashboard says

One read-only line on the **Availability** card:

| Line | Meaning |
| --- | --- |
| Heartbeat: off. | Not turned on for this repository. |
| Heartbeat: last dispatched …, last success … | Working. "Last success" is when the newest successful run finished, as GitHub listed it. |
| Heartbeat: not dispatching: no idle runner. | Likewise "the Mac is out of contact", "the pool is not started", "the pool is draining", "launches are held", "the last heartbeat run has not finished", "the last heartbeat run did not succeed, and the next is not due yet". It resumes by itself. |
| Heartbeat: not dispatching: GitHub could not be reached. | It waits one minute, then twice as long after each further failure, up to an hour. |
| ⚠ Heartbeat stopped: … | It will not try again by itself. See below. |

It stops, with a warning, on three answers:

- **The GitHub App may not dispatch workflows** (GitHub's 403, or the
  installation is listed without "Actions: Read and write"). Add the permission
  as above. When GitHub lists the permission as granted it resumes by itself;
  after a 403, use **Try again**.
- **GitHub does not find the workflow** (404). The file name is wrong, the file
  is not on the default branch, or the App can no longer read the repository.
- **GitHub refused the dispatch (422)**. The workflow has no
  `workflow_dispatch` trigger on that ref, or the ref does not exist.

Saving the setting again, or **Try again**, makes it look afresh.

After the server restarts, "last dispatched" is empty until the next dispatch:
it is kept in memory only. The restart costs one request, which finds the last
successful run and waits out the rest of its interval.

## How a router can read it

The evidence is GitHub's own list of runs. A routing job can ask for the newest
successful run of the heartbeat workflow on the default branch and compare its
age with a window:

```yaml
jobs:
  route:
    runs-on: ubuntu-latest
    permissions:
      actions: read
    outputs:
      runs-on: ${{ steps.pick.outputs.runs-on }}
    steps:
      - id: pick
        env:
          GH_TOKEN: ${{ github.token }}
          DEFAULT_BRANCH: ${{ github.event.repository.default_branch }}
          WINDOW_MINUTES: "25"
        run: |
          newest=$(gh api \
            "repos/$GITHUB_REPOSITORY/actions/workflows/runner-heartbeat.yml/runs?branch=$DEFAULT_BRANCH&status=success&per_page=1" \
            --jq '.workflow_runs[0].updated_at // empty')
          cutoff=$(date -u -d "-$WINDOW_MINUTES minutes" +%s)
          if [ -n "$newest" ] && [ "$(date -u -d "$newest" +%s)" -ge "$cutoff" ]; then
            echo 'runs-on=["self-hosted","running-man-mac"]' >> "$GITHUB_OUTPUT"
          else
            echo 'runs-on=["ubuntu-24.04-arm"]' >> "$GITHUB_OUTPUT"
          fi

  build:
    needs: route
    runs-on: ${{ fromJSON(needs.route.outputs.runs-on) }}
    steps:
      - run: echo "building"
```

This is an example of the shape, not something Running Man installs or reads.
Choose the window with these in mind:

- A heartbeat is dispatched one interval after the previous one **was created**,
  and only once a runner is idle. With an interval of 10 minutes, successes are
  normally 10 to 11 minutes apart.
- Make the window **at least twice the interval, plus a few minutes** (interval
  10 → window 25). Then one late or failed heartbeat does not send jobs to the
  fallback.
- A heartbeat is positive evidence that a runner *was* idle. While every runner
  is busy with real work no heartbeat is dispatched, and after the window your
  router sends new jobs to the fallback. That is the intended reading: the
  self-hosted runners cannot take more work.
- It is not a queue: the router decides once, when the job starts. A job routed
  to self-hosted runners just before they go away waits like any other.

The heartbeat and the [cloud switch](./cloud-runners.md) are independent. The
switch is a decision you make on the dashboard; the heartbeat is evidence a
workflow of yours may act on by itself.

## What it costs

- **A runner, for a few seconds, every interval.** Runners take one job each.
  The heartbeat's job uses one up and the pool replaces it, which takes as long
  as starting any runner. **With a capacity of 1, a job that arrives at that
  moment waits for the replacement.** With two or more, another runner is idle
  meanwhile.
- **Requests to GitHub:** when all is well, three an interval — one listing a
  minute after the dispatch, one listing when the next is due, and the dispatch.
  A fourth when the newest run did not succeed. None at all while no runner
  could take the workflow. They come out of the same 600-an-hour budget as job
  observation (shown on the Availability card); when that is spent the
  heartbeat waits.
- **Runs in your Actions history:** six an hour at the default interval. They
  are short, and self-hosted minutes are not billed by GitHub.
