# The fourth run: the first real jobs in a sandbox (2027-01-01)

> **Summary: REPORTED by the operator, 2027-01-01; not verified by us.** The operator ran server and workers 0.15.0 against `sbx` 0.57.0 on an Apple Silicon Mac. **Only a short account of that run has reached this project; the operator's full report has not.** This project observed none of it. As reported: turning the kind on, both checks and the template's rebuild **pass**, and **for the first time a runner in a sandbox came online and GitHub gave it a job — twice, once without and once with the template.** Both jobs then **failed on the allow list** (a name `docker build` needs is not on it; the job's log could not be stored at GitHub). And one fault of the worker's was found: **the kind was held by the rules of its own running sandbox**, which cost one launch. The kind was turned off again. What this project did with the report is in the last sections; **none of that was run against a real `sbx` either.**

Everything under "As reported" is the operator's, in substance, with no name of a machine, account, repository or person; this host's mark is written `<mark>`. What this project concluded by reading its own code is kept apart. The earlier runs of the same day are in [live-run-2027-01-01.md](./live-run-2027-01-01.md), [live-run-2027-01-01-second.md](./live-run-2027-01-01-second.md), [live-run-2027-01-01-third.md](./live-run-2027-01-01-third.md) and [live-run-2027-01-01-third-shapes.md](./live-run-2027-01-01-third-shapes.md), and are left as they were written.

## What was run

| Item | Value (as reported) |
| --- | --- |
| Date | 2027-01-01 |
| Carried out by | the operator, on their own Mac |
| `sbx` | 0.57.0 |
| Server and workers | 0.15.0 (the server and both workers) |
| `engine sbx enable`, `running-man-worker check`, the template's rebuild, `check` with the template | all reported as passing |
| Jobs | two real jobs in sandboxes, one without the template and one with it; both were given to a runner, and both failed in their own steps |
| Afterwards | the kind was turned off again |

## As reported

**REPORTED by the operator, 2027-01-01; not verified by us.**

### 1. Everything before a job passes, with times

The server, both workers and `engine sbx enable`: pass. `running-man-worker check` without a template: pass, **36 seconds**. The template's rebuild: pass, **19 seconds**. `check` with the template: pass, **18 seconds**.

A template removed **by hand**, with the owner's yes: `sbx template rm running-man-runner:2.339.1 --force` ended with exit 0 and printed:

```text
Removed template running-man-runner:2.339.1
```

### 2. The first real jobs

On that machine, one without and one with the template: **the runner came online and GitHub gave it the job.** After each job the sandbox, its rules, its folder and the runner at GitHub were gone.

From launch to "Verified": **36.5 seconds without the template, 33.6 seconds with it** (issue #311). The 25 allow rules, applied one by one, took **about 12 seconds** of that. The steps of a sandbox's validation have no log lines of their own, so where the rest went could not be read from the log.

The pattern `*.actions.githubusercontent.com` was accepted by the tool as a rule's target.

### 3. Inside a job

Worked: `docker pull` and `docker run`; a Python virtual environment (`python3 -m venv`); the home directory and a umask of `0022`; Debian's packages over plain HTTP.

Failed, or missing:

| What | As reported |
| --- | --- |
| `docker build` with an Alpine base | its `apk` asks `cdn.alpinelinux.org`; the list holds `dl-cdn.alpinelinux.org`. Blocked |
| npm from inside a container | not tried |
| `apt-get update` in the sandbox itself | exits 100: the sandbox image's own apt source is `dhi.io`, which is blocked |
| `zstd` | not in the image |
| **The job's log at GitHub** | **none.** `productionresultssa9.blob.core.windows.net` was blocked; the list holds only `productionresultssa4.blob.core.windows.net` |

`docker info` inside a sandbox: `runc`, cgroup v2, seccomp — and "No swap limit support".

### 4. The kind held by its own sandbox's rules

The kind was **held** with `engine_egress_not_limited`, note `policy_extra_rule`, "24 other rule(s)" — by the rules of **its own running sandbox**. As the tool lists a rule of one sandbox, as reported:

```text
"scope":      "sandbox:rm-<mark>-<hex>"
"applies_to": "sandbox:rm-<mark>-<hex>"
"sandbox_id": "rm-<mark>-<hex>"
```

It cost one launch — the worker's log said `Claim refused: Reconcile before claiming a launch` — and 2 minutes 43 seconds, and it cleared by itself.

### 5. Other things seen

- The hold `launches_failing` did not arise.
- The scale set's "needs a look" that had been stuck cleared on the server's update, without Seen being pressed.
- The Mac's container card still read "Starting - 1 of 2 ready" (a matter of the dashboard, apart from this kind).

### Reported as not run

The engine probe workflow; the final check; the fifteen-minute watch; scale-set row S-21.

### Reported as not shown

**The full report has not reached this project.** Not in the account that did: a whole entry of `sbx policy ls --format json` for a rule of one sandbox (only the three fields above); what "Verified" is measured from and to; at which moment of the launch the hold was first said, and whether it was said again during the jobs that followed; what the jobs' steps printed; the ports of the blocked names; whether `engine blocked` listed them; how the two jobs were shown on the dashboard.

## Read from the code (this project's own reading; nothing here was observed on a Mac)

**The cause of the hold.** `readPolicy` (`worker/methods/sbx-check.ts`) counted a network rule that allows as this host's own only when `applies_to` (or a `sandbox` field) was *exactly* `rm-<mark>-…`. The tool was reported to write `sandbox:rm-<mark>-…` there, and the plain name in `sandbox_id`, which was never read. So every rule of a job's own sandbox was counted as somebody else's. The stand-in the tests drive printed the plain form — a form nobody had seen of the tool; acceptance row S-25 said so ("Nobody has seen one … If the real shape differs, the kind is held whenever one of its own sandboxes has a rule").

**Why a full check never showed it.** A check reads the policy before it makes its stand-ins, and their rules are gone before it ends. The rules of a sandbox are listed only while it has them.

**Why it bit once — an inference from the code, not from the report.** The policy is read (a) at a launch, before the sandbox is made — nothing of it is listed then; and (b) for the worker's report to the server, on a timer: the cheap read no more often than every 60 seconds, counted from the last read of either sort, and the reading of everything no more often than every five minutes. A launch's own read at (a) sets that clock, so the next cheap read falls a minute or more after the launch began — by when a short job's sandbox is gone. "24 other rule(s)" on a list of 25 fits a read that fell **while the rules were being made**, about twelve seconds of the launch, with one still to come: that is what a reading of everything, due after five minutes, can do at any moment. A job longer than a minute would have been held every time. The report does not say when the hold was first said, so this stays a reading.

**"Claim refused: Reconcile before claiming a launch".** The words are the server's (`src/core/claim.ts`), for any claim that arrives while the launch gate of that host and kind is closed — and a kind the host has just **reported as held** closes it (`offering_held`), exactly as an unfinished reconciliation does. The order, as the code has it: the launch began and measured no hold; while its sandbox was made ready, the worker's report on its timer read the policy, counted the sandbox's own rules and told the server "held"; the sandbox passed its validation; the worker claimed; the server refused, registered nothing at GitHub, and ended that runner as `launch_abandoned`; the worker removed the sandbox. No reconciliation was owed by anybody: the words named the wrong cause.

**Why it cleared by itself.** With the sandbox removed, the next read found no such rule; what is read of the tool had changed, so one full check was owed and made; it passed.

**A hold that arises during a launch still costs that launch**, when it is a real one: the server registers nothing for a kind its host says is held, and that is meant. What was avoidable is the false hold.

## What the build did with it (none of it run against a real `sbx` by this project)

- **The rules of this host's own sandboxes are read in the reported form.** The sandbox a rule is for is `sandbox_id` where there is one, else `applies_to` without its `sandbox:`; `scope` must then be `sandbox:<that name>` (or the older plain `sandbox`) and `applies_to` that name, with or without the prefix. Only a name `rm-<mark>-…` of this host's is its own — a runner's, a check's stand-in, the sandbox a template is built in. A rule of any other sandbox, a rule for all, a scope of another sort, or fields that name two different sandboxes count as extra and hold, as before.
- **The stand-in prints the reported form**, and a test makes the cheap read and the reading of the policy after **every** command of a full check and of a job's life — from the sandbox being made, through each of its rules, its validation, the job, to its removal; without and with a template; in the reported form and the older one.
- **The server says a hold as a hold**: a claim refused because the host reported the kind as held between the start and the claim now reads "This kind of runner is held on the host now (what it last reported is not as required); nothing is started for it." The code on the wire is unchanged.
- **One log line for each step of making a job's sandbox ready**, with its duration: the sandbox made, each of the seven questions of its validation, the download (without a template), the runner program read, the allow rules (how many, and how long all took), the outgoing test, and one line for the whole. Fixed words and numbers only.
- **The default allow list, by the owner's decision of the same day** (asked "Do you approve the three allow-list additions", answered "Yes"; [spec.md](../spec.md) D11 and D16): `cdn.alpinelinux.org`; GitHub's storage as the twenty exact names `productionresultssa0` to `productionresultssa19`, in place of number 4 alone, and no pattern; and `dhi.io`, the sandbox image's own package source. The default list is **46 entries** now — GitHub's 25 and 21 more — where it was 25. None of the new names was seen to answer from a sandbox by anybody, and that GitHub's published list names exactly those twenty accounts was not checked: this project could not reach that page.
- **What that costs a launch.** One command for each name: at the reported pace (25 in about 12 seconds), 46 would take about 22 — an estimate, not a measurement. The new log lines will say what it is.
- **The allow rules are still made one by one.** Whether the tool takes several targets in one command was never reported, and no form is guessed (first item of the next list).

## To learn next

In the order of what it would change. None of these was shown by any report.

1. **Several targets in one `policy allow` command.** By hand: `sbx policy allow network --help`, and record its usage line and flags exactly. The rules of a job are made one command each — reported at about 12 seconds for 25, and the list has 46 since — so a form that takes several names would shorten every launch. Nothing is built on a guess of it.
2. **The cheap read while a job runs.** With one job of two minutes or more running: `sbx policy ls --format json` (one whole entry of a rule of the job's sandbox, recorded exactly), `running-man-worker check`, and the Mac's card: the kind must not be held, and a second runner must be able to start (rows S-25 and B-53).
3. **The log lines of a launch**, without and with the template: each step's seconds, from `running-man-worker service logs` (row B-58).
4. **The job's log at GitHub**, and which storage names a job asks for: `running-man-worker engine blocked` after each job (rows B-20, B-40).
5. **npm from inside a container**, and the other package sources of row B-33a that no job has tried.
6. The engine probe workflow, the final check, the fifteen-minute watch, and scale-set row S-21: not run in this round.
7. What "No swap limit support" means for a job that sets a memory limit on a container of its own: nothing is built on it; recorded only.
