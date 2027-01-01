# The third run, the shapes: what the tool's lists showed while worker 0.14.2 ran (2027-01-01)

> **Summary: REPORTED by the operator, 2027-01-01; not verified by us.** This is the fuller report of the run recorded in [live-run-2027-01-01-third.md](./live-run-2027-01-01-third.md) (worker 0.14.2, `sbx` 0.57.0, an Apple Silicon Mac), received after that file was written; that file is left as it was. **This project observed none of it.** The operator looked at the tool's lists about every half second while the worker's own commands ran. So what is here is **the effect of each of the worker's commands on the lists, and the time between looks** — and, as the report says itself, **not** the exit status or the printed text of the worker's own `stop`, `template save`, `policy rm` and `rm --force`. It also holds one defect the operator found by reading the worker's source (section 8), and what the dashboard showed for the five refused launches.

Everything under "As reported" is the operator's, in substance, with no name of a machine, account, repository or person; this host's mark is written `<mark>`. What this project read in its own code afterwards is kept apart, below. None of what the build did with it was run against a real `sbx`.

## How it was looked at

| Item | Value (as reported) |
| --- | --- |
| Date | 2027-01-01 |
| Carried out by | the operator, on their own Mac |
| `sbx` | 0.57.0 |
| Worker | 0.14.2 |
| The looks | `sbx ls --json`, `sbx template ls --format json`, the rules of the sandbox and the process list, about every half second, in another terminal, while the worker's commands ran |
| Times | the time between two looks at which something differed: each is good to about a second, and an upper bound on what happened in between |

## As reported

**REPORTED by the operator, 2027-01-01; not verified by us.**

### 1. `engine sbx template`: 44 seconds, exit 0

The sandbox was `rm-<mark>-template-<number>`. What the lists showed of it, in order:

| When | What the lists showed |
| --- | --- |
| first seen | listed, `stopped` (just created) |
| 1 s later | `running` |
| 1 s later | `running`, now with `"detached": true`, and two rules of its own: `github.com` and `release-assets.githubusercontent.com` (allow, active) |
| 28 s later | both rules gone |
| 1 s later | `stopped` |
| 9 s later | the saved template listed |
| 1 s later | the sandbox gone |

So the save took at most about 9 seconds, and the two rules were there for about 28 seconds (the download and its verification).

### 2. An entry of `sbx ls --json`

After `stop`, the entry had these fields: `name`, `id` (a UUID), `agent` (`"shell"`), `status` (`"stopped"`), `last_used_at`, `cpus` (2), `memory` (`"4g"`), `memory_mib` (4096), `created_at`, `effective_working_dir` (`"/home/agent/workspace"`), `detached` (`true`).

The entry just after `create`, before the sandbox was started, had **no `created_at` and no `detached`**, and `effective_working_dir` was `"/"`.

The words seen in `status`: `stopped` and `running`. No other word was seen.

`memory` read `"4g"` in this report. The report of the second run of the same day showed `"4096m"` in the same field ([live-run-2027-01-01-second.md](./live-run-2027-01-01-second.md)). Both are recorded as seen; which of them a given sandbox shows, and why, was not said.

### 3. `sbx template ls --format json` with the saved template

A bare list. The worker's template: `repository` `docker.io/library/running-man-runner`, `tag` `2.339.1`, `id` and `digest` **the same** `sha256:…` value, `flavor` `"shell"`, a `created_at`, `size` 554627950.

The tool's own entry beside it: `repository` `docker.io/library/sandbox-kit-assembled`, `tag` a string of 16 hexadecimal characters, `flavor` `"shell"`, `size` 218610199.

### 4. A second `sandbox-kit-assembled` image, with the first sandbox made from the template

A second entry `sandbox-kit-assembled:<other 16 hex>` appeared **with the first sandbox made from the template, not with the save**. Its image id is **the template's own id**: a second name for the same image. It was still listed two hours later.

### 5. The worker's removals of rules, as the lists showed them

- The template's two rules: seen, then gone (section 1).
- In each check, the two controls' rules `localhost:<port>`: seen for about 3 seconds, then gone.
- In a check, the rules of the download: seen for 35 seconds, then gone.

The worker's own line, both times: `PASS  the controls' rules are gone again: the tool says the ports are not allowed, and nothing arrived after`.

### 6. Commands seen in the process list, accepted by the tool

```text
sbx create --no-input --no-progress --name rm-<mark>-probe-<number>-a --cpus 2 --memory 4g --skills=off --page-size 4k --pull never --template running-man-runner:2.339.1 shell
sbx run -d --name rm-<mark>-probe-<number>-a
```

### 7. The five refused launches, and what the dashboard said

The five launches came about 27 s, 34 s, 55 s and 97 s apart. All five: `exited 1`, with the sentence about underscores (`sandbox name cannot contain underscores: …`). **Between the third and the fourth a check with stand-in sandboxes ran and passed.**

The dashboard then said "Starting — 0 of 1 ready", with no hold. Two minutes later it said "failing":

```text
Runners are failing to start — runner_limits: The host declined: could not be made ready: the sandbox could not be made Next attempt <time>
```

The hold `launches_failing` was **not seen**. The operator's inference — an inference, not something seen: the stand-in check that passed between the third and fourth launch set the count of failures back to nothing.

### 8. A defect found by reading the worker's source (not run)

`engine disable sbx` removes the worker's record of its template, and the template stays in the tool. Afterwards `engine sbx template` refuses, because a template of that name is already there, and `engine sbx template --remove` refuses, because none is recorded. The only way out was `sbx template rm running-man-runner:<x.y.z> --force`, by hand. The operator read this in the source; the host the report came from is in that state.

### Reported as not captured

- The exit status and the printed text of the worker's own `stop`, `template save`, `policy rm` and `rm --force`: only their effect on the lists.
- How long the checks took as a whole.
- The other fields of the second `sandbox-kit-assembled` entry, and whether that entry goes when the template is removed.
- Any word in `status` besides `stopped` and `running`.
- Anything after `create` in a job's launch: no job's sandbox was ever made ([live-run-2027-01-01-third.md](./live-run-2027-01-01-third.md)).

## Read from the code afterwards (this project's own reading; nothing here was observed on a Mac)

**Section 8 is as the operator read it.** In worker 0.15.0 and before, `engine disable sbx` deleted the settings file, which was the only place the template was recorded, and ran no command of the template's; `engine sbx template` refused whenever the tool listed the name; `--remove` refused whenever no template was recorded.

**The second name for the template's image confuses nothing the worker reads.** The template is looked for by `repository` and `tag` and never by `id`, so an entry under `sandbox-kit-assembled` with the template's id is not a second listing of it; "the template is the image that was saved" compares the id and digest of that one entry; `--remove` (and now `--replace`) name `running-man-runner:<x.y.z>` and nothing else. One thing did follow from it: **the first time the tool lists such an image, a line of the check that counts them appears, and the worker took a new line for "something read of the tool changed" and owed itself one more full check.** On a host that already listed one (as the reporting host did) nothing happens.

**The count of failed launches.** A full check that passes sets the count of failed launches in a row back to nothing (`worker/methods/sbx.ts`): that is what the operator inferred. In 0.14.2 a full check was made about every five minutes by the clock, so one could fall between two failed launches and hide the hold, as it did here. Since 0.15.0 there is no full check by the clock: one is made when the kind is turned on, when `check` is run by hand, when something read of the tool changes, and once, five minutes or more after a hold began. So three refused launches in a row now reach the hold, and the automatic check can only come after it.

## What the build did with it (none of it run against a real `sbx` by this project)

- **Turning the kind off keeps the worker's record of its template** (`engine-sbx-template.json`: its name, the runner it was saved with, its id and digest), since it leaves the template in the tool. Turning it on again takes the record back, and the template is used only while the tool lists it with that id and digest.
- **A template of the worker's name that is not recorded** — a host already in the state of section 8 — is not taken over: the worker did not see it saved. `engine sbx template` says so and names `engine sbx template --replace`, which removes that one name with `template rm <name> --force`, sees it gone, and saves a fresh one; `--remove` removes it as well, and says it was not recorded. No `sandbox-kit-assembled` image is touched by either.
- **The line that counts the tool's own images no longer owes a full check** when it first appears.
- **The scripted stand-in** answers in these shapes: the eleven fields of an entry after it was started, and the nine of one just made; `"4g"`; `id` and `digest` the same value; the two sizes; the tool's image of the stock kit with the first sandbox from the stock kit, none at the save, and a second name for the template's image with the first sandbox made from it; and a template that stays when the kind is turned off.
- Rows S-01, S-11, S-23, S-24, S-26, S-30, S-35, B-13 and B-41 of [acceptance-sbx-mac.md](./acceptance-sbx-mac.md) carry what this report answers, each as reported, and stay pending for the rest. Row S-39 (the exit statuses nobody has reported) gains nothing: this report captured none.
