# Availability heartbeat

Optional, and **off unless you turn it on**. From 0.6.0.

Some repositories send their jobs to self-hosted runners only on positive
evidence that a runner is alive: a small "heartbeat" workflow, whose single job
runs on the self-hosted label, must have **succeeded on the default branch
within the last N minutes**. Otherwise a routing job sends the work to a paid
fallback.

Something has to start that workflow regularly, and only while a runner can
really take it. GitHub's `schedule` trigger is not suitable: it drops and delays
runs, and it fires whether or not a runner exists. Running Man knows exactly
whether one of its runners is idle, on any of its hosts, so it can do the
dispatching. It is **one heartbeat for all the hosts together**, not one for
each.

Contents:
[What it does](#what-it-does) ·
[Several hosts, and the label](#several-hosts-and-the-label) ·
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
2. The GitHub App holds "Actions: Read and write".
3. **At least one host** is in contact, started (not drained or draining), not
   being reconciled and without its launches held, and has at least one runner
   idle and online in GitHub. When a **label** is set, only hosts whose runners
   are registered with that label count
   ([below](#several-hosts-and-the-label)).
4. The newest run of that workflow on the ref is not queued or in progress.
5. The newest **successful** run of that workflow on the ref was created more
   than one interval ago, and Running Man itself has not dispatched within the
   interval. The newest run counts as a dispatch of Running Man's whatever
   its conclusion, when a dispatch started it (`workflow_dispatch`): a run that
   failed is no evidence of life, but the next attempt is still one interval
   after it was created.

Otherwise it does nothing, and the dashboard says why: one current reason,
replaced as things change. Nothing is dispatched to "catch up". Saving the
setting dispatches nothing by itself either: the next heartbeat is still one
interval after the last success and after Running Man's last dispatch.

It never dispatches any other workflow, never re-runs or cancels a run, and
never enables or disables a workflow.

## Several hosts, and the label

One host that can take the heartbeat is enough. Drain a host, or let it sleep,
and the heartbeat goes on as long as another has an idle runner. When no host
can, nothing is dispatched, and that is the signal a router reads.

Which host's runner takes the heartbeat is GitHub's choice, among the idle
runners that carry every label the workflow's job names. So the job should name
a label that **the hosts you want counted** carry:

| Your hosts | The job's `runs-on` | Label to set in Settings |
| --- | --- | --- |
| One host | `[self-hosted, <that host's label>]` | That label, or none |
| Several, each to be counted | `[self-hosted, <an extra label they all share>]` ([extra labels](./hosts.md#extra-labels-several-hosts-under-one-label)) | That extra label |
| Several, only some to be counted | `[self-hosted, <an extra label those share>]` | That extra label |
| Several, all Linux, any counts | `[self-hosted, linux]` | `linux`, or none |

**Label** in Settings is the one label, besides `self-hosted`, that the job
asks for. With it set, Running Man counts only hosts whose runners are
registered with it — a host's own label, its extra labels, or one of the
built-in ones — and dispatches only while one of those has an idle runner.
It is matched as GitHub matches labels, whatever the letter case.

**Why set it.** Left empty, any host with an idle runner counts. If that host's
runners do not carry what the job names, Running Man dispatches a heartbeat that
no runner can take. It sits queued in GitHub, the line says "the last heartbeat
run has not finished", and no other heartbeat is dispatched until that run ends.
It cannot make the heartbeat look alive when it is not — a run succeeds only
if a runner takes it — but it wastes dispatches and hides the real reason
behind a queued run. With the label set the line says what is true instead, for
example "every host is drained among those that carry the label team-ci".

Running Man does not read the workflow file, so it cannot check that the label
you set is the one the job names. If no host's runners carry the label, nothing
is dispatched and the line says so.

If the hosts that share the label measured different architectures, the
heartbeat's job lands on either; one `echo` does not care.

## The heartbeat workflow

Put this in `.github/workflows/runner-heartbeat.yml` on the default branch.
Replace `running-man-mac` with the label your hosts carry: a host's own label
(on its card), or the extra label several hosts share.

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
- Name `self-hosted` and one label, and set that label in Settings. A job that
  asks for a label no idle runner carries is never picked up, and the heartbeat
  then says "the last heartbeat run has not finished" for as long as that run
  waits.

## The permission, and what else it allows

Dispatching a workflow needs one GitHub App permission at a higher level than
Running Man asks for:

| As GitHub shows it | What every App is created with | For the heartbeat |
| --- | --- | --- |
| Repository permissions → **Actions** | Read-only | **Read and write** |

**Running Man does not request it.** The App it creates asks for "Actions:
Read-only", in 0.6.0 as before, because Read and write allows far more than the
heartbeat does. It is an optional permission, listed as such in Settings →
GitHub App installations, and the App's owner adds it only if the heartbeat is
turned on.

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

**Adding it to the App.** Do not re-create the App:

1. The App's owner opens the App's settings in GitHub → **Permissions &
   events** → Repository permissions → Actions → *Read and write*, and saves.
   Settings → **GitHub App installations** links there and says who the owner
   is.
2. Each account where the App is installed is asked by GitHub to approve the
   change, on its installation page. Until then that installation keeps its
   present permissions and everything that works today keeps working.
3. Running Man reads the installation's permissions back from GitHub every ten
   minutes, or at once with **Try again** in Settings → Availability heartbeat.

While the heartbeat is on and the App lacks the permission, Settings shows a
notice with these steps, and the heartbeat is stopped with a warning; while it
is off, the permission is only listed as optional.

If you turn the heartbeat off for good, lower Actions to *Read-only* in the same
place. Nothing but the heartbeat needs more.

## Turning it on

Settings → **Availability heartbeat**, as a signed-in operator:

| Field | Meaning |
| --- | --- |
| Dispatch the heartbeat workflow | On or off. Off by default. |
| Workflow file | The file's name under `.github/workflows`, ending `.yml` or `.yaml`: letters, digits, `.`, `_` and `-`, with no folder. |
| Ref | The branch to dispatch on, whose runs are looked at, by its name: `main`. `refs/heads/main` is taken as `main`, and stored and shown so. A tag or another full ref (`refs/tags/…`) is refused: the workflow's runs are looked up by branch. Leave it empty for the repository's default branch: it is read from GitHub when you save and again before each dispatch, so if the default branch is renamed, or another branch is made the default, the next heartbeat is dispatched there, and the change record says that the heartbeat followed it. A branch you typed is used as typed. |
| Interval | Minutes between heartbeats, 5 to 60. Default 10. |
| Label the job asks for | Optional. The one label, besides `self-hosted`, that the workflow's job names. Set: only hosts whose runners carry it count. Empty: any host counts. The form says which hosts carry what you typed. See [above](#several-hosts-and-the-label). |

Saving dispatches nothing by itself. The next tick reads the workflow's runs
from GitHub and dispatches only if the last success, and Running Man's own last
dispatch, are an interval old.

A save takes effect at once, also for a heartbeat that is under way: if Running
Man is waiting for GitHub's answer at that moment, what it was about to do
with the earlier setting is dropped. Turned off means no further dispatch, and
nothing is dispatched on a workflow file or ref that was just replaced.

Every change is written to the change record with who made it. The setting
belongs to the connected repository: connecting another repository leaves the
heartbeat off there.

## What the dashboard says

One read-only line on the **Availability** card:

| Line | Meaning |
| --- | --- |
| Heartbeat: off. | Not turned on for this repository. |
| Heartbeat: last dispatched …, last success … | Working. "Last success" is when the newest successful run finished, as GitHub listed it. |
| Heartbeat: not dispatching: no host has an idle runner. | No host that counts can take it. Likewise "every host is drained", "every host is draining", "every host is out of contact", "every host is being reconciled", "launches are held on every host", "no host is paired". It resumes by itself. |
| Heartbeat: not dispatching: no host is ready: the nearest is drained. | The hosts are in different states. One phrase names the host nearest to taking the heartbeat, however many hosts there are; each host's own state is on its card. Likewise "no started host has an idle runner". |
| … among those that carry the label team-ci. | A label is set: the phrase is about the hosts that carry it. |
| Heartbeat: not dispatching: no host's runners carry the label team-ci. | A label is set and no host has it. Give a host the label on its card, or put the label right in Settings. |
| Heartbeat: not dispatching: the last heartbeat run has not finished. | Likewise "the last heartbeat run did not succeed, and the next is not due yet". It resumes by itself. |
| Heartbeat: not dispatching: GitHub could not be reached. | It waits one minute, then twice as long after each further failure, up to an hour. Likewise "GitHub is limiting requests". |
| Heartbeat: not dispatching: GitHub does not accept the App's credential: the installation may be suspended or removed. | GitHub answered 401, or issues no token for the installation. Asked again with the same waits; it resumes by itself when the installation is restored. |
| Heartbeat: not dispatching: GitHub refused the request (403) although the permission is listed as granted. | Asked again with the same waits. |
| Heartbeat: not dispatching: GitHub did not find the workflow just now; asking again. | One 404. Asked again a minute later. |
| ⚠ Heartbeat stopped: … | It will not try again by itself. See below. |

The rule: it **stops** only on what GitHub has said in a way that leaves no
doubt, and **waits and asks again** on everything else, so that a passing
answer does not send every job to the paid fallback until somebody notices.
While it waits after an error the line says when GitHub is asked next, and
**Try again** in Settings asks at once.

It stops, with a warning, on three things:

- **The GitHub App may not dispatch workflows**: the installation is listed
  without "Actions: Read and write". Add the permission as above. Nothing is
  asked meanwhile, and it resumes by itself when GitHub lists the permission as
  granted. After a 403, Running Man lists the installations afresh at once: if
  the permission is gone, this is the reason from then on; if it is still
  listed, the 403 is waited on as above.
- **GitHub does not find the workflow** (404, twice in a row with nothing
  answered in between, a minute apart). The file name is wrong, the file is not
  on the default branch, or the App can no longer read the repository. A single
  404 is not believed: GitHub answers so for a moment now and then.
- **GitHub refused the dispatch (422)**. The workflow has no
  `workflow_dispatch` trigger on that ref, or the ref does not exist.

A 401, and an installation that is suspended or removed, never stop it: that is
a matter of the App's credential, not of the workflow, and the line says so.

Saving the setting again, or **Try again**, makes it look afresh.

After the server restarts, "last dispatched" is empty until the next dispatch:
it is kept in memory only. The restart costs one request, which finds the
newest run and waits out the rest of its interval (two requests when that run
did not succeed). A failed run counts here too, so a server that restarts while
heartbeats fail still dispatches no more than once an interval.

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
  and only once some host has an idle runner. With an interval of 10 minutes, successes are
  normally 10 to 11 minutes apart.
- Make the window **at least twice the interval, plus a few minutes** (interval
  10 → window 25). Then one late or failed heartbeat does not send jobs to the
  fallback.
- A heartbeat is positive evidence that a runner *was* idle, on some host that
  carries the label. It does not say which host, or how many. While every runner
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
  The heartbeat's job uses one up, on whichever host GitHub hands it to, and
  that host replaces it, which takes as long as starting any runner. **With one
  host and a capacity of 1, a job that arrives at that moment waits for the
  replacement.** With two or more runners, on one host or several, another is
  idle meanwhile.
- **Requests to GitHub:** when all is well, three an interval — one listing a
  minute after the dispatch, one listing when the next is due, and the dispatch.
  One more when the newest run did not succeed, and one more an interval when
  **Ref** is left empty: the default branch is read before each dispatch (two
  more, once, when it was renamed). None at all while no runner
  could take the workflow. They come out of the same 600-an-hour budget as job
  observation (shown on the Availability card); when that is spent the
  heartbeat waits.
- **Runs in your Actions history:** six an hour at the default interval. They
  are short, and self-hosted minutes are not billed by GitHub.
