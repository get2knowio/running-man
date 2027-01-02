# The sixth run: the storage pattern taken, the allow list in four commands, both logs visible (2027-01-02)

> **Summary: REPORTED by the operator, 2027-01-02; not verified by us.** The operator updated the server and both workers to 0.15.2 and ran the sandbox kind against `sbx` 0.57.0 on an Apple Silicon Mac, on 2027-01-02 (times are UTC). This project observed none of it. As reported: **the tool took the pattern `*.blob.core.windows.net`**, and `--wildcards none` was not needed; **a job's allow list was made with several names in one command** — 27 names in 4 commands, 1.8 to 1.9 seconds where 46 names one command each had taken 18.6 to 20.8; **a launch took 20.9 to 21.5 seconds** where it had taken 36.0 to 37.6; **the job of 200 seconds passed and its log was visible at GitHub**, and so was the log of a workflow with Docker in it; and **the kind, which was on during the worker's update, came back by itself**, with no command, after 2 minutes 46 seconds without a runner. The tool keeps a command with several names as one rule for each name. One small defect was found (issue #333), and one question stays open (issue #330). Scale-set row S-21 was not run, and the operator filled no row of the checklist. What this project did with the report is in the last sections: documents only, and **none of that was run against a real `sbx` either.**

Everything under "As reported" is the operator's, in substance, with no name of a machine, account, repository or person, and no run id; this host's mark is written `<mark>`. What this project concluded by reading its own code is kept apart. The earlier runs are in [live-run-2027-01-01.md](./live-run-2027-01-01.md), [live-run-2027-01-01-second.md](./live-run-2027-01-01-second.md), [live-run-2027-01-01-third.md](./live-run-2027-01-01-third.md), [live-run-2027-01-01-third-shapes.md](./live-run-2027-01-01-third-shapes.md), [live-run-2027-01-01-fourth.md](./live-run-2027-01-01-fourth.md) and [live-run-2027-01-02-fifth.md](./live-run-2027-01-02-fifth.md); the fifth has a note under each thing it asked to learn that this run answered, and is otherwise left as it was written.

## What was run

| Item | Value (as reported) |
| --- | --- |
| Date | 2027-01-02; times are UTC |
| Carried out by | the operator, on their own Mac |
| `sbx` | 0.57.0 |
| Server and workers | 0.15.2 (the server, the Mac's worker and a worker in a virtual machine), updated from 0.15.1; database schema 12, integrity ok |
| Release artifacts | 5 of 5 program files and both images attested; the checksums right |
| The kind during the update | **on**, at a maximum of 1, with nothing typed for it before or after |
| Then | `running-man-worker check`; a job of 200 seconds; a workflow with Docker in it; `sbx policy ls` while a job's sandbox stood; `sbx template ls` and the tool's help |
| Afterwards | **the kind was left ON, at a maximum of 1** |

## As reported

**REPORTED by the operator, 2027-01-02; not verified by us.**

### 1. The worker's update with the kind on

The sandbox kind was on while the Mac's worker was updated, and **it came back without a command**. The settings file of the kind and the record of the template were unchanged. From the worker's log:

| Time (UTC) | As reported |
| --- | --- |
| 04:34:06 to 04:34:36 | both idle runners withdrawn; the containers and the sandbox removed |
| 04:34:51.935 | "Update to 0.15.2: installed." |
| 04:35:25.447 | "Engine runners (sbx-sandbox) are held (separation_not_measured)" |
| 04:35:28.796 | "Update confirmed: 0.15.1 → 0.15.2." |
| 04:36:04.033 | "Engine runners (sbx-sandbox): every gate was measured true." |
| 04:36:28.930 | a start requested |
| 04:36:55.519 | "Verified." |

**The kind had no runner for 2 minutes 46 seconds** (04:34:09 to 04:36:55).

The worker saw one answer 502 while the server was being updated, and was in contact again 2 seconds later.

### 2. The check

`running-man-worker check`: **39 PASS, no FAIL, 18 seconds**, "every gate measured true". Its two new lines, word for word:

```text
PASS  the tool takes the patterns of a job's allow list: *.actions.githubusercontent.com, *.blob.core.windows.net: each by a command of its own
PASS  a job's allow list is made with several names in one command: 24 names in 2 commands, each command asked about afterwards
```

**`--wildcards none` was not needed.**

`running-man-worker status` and `check` both read `Offers: linux/arm64/docker-container, linux/arm64/sbx-sandbox`.

### 3. What a launch takes (issue #311)

One launch, step by step, from the worker's own lines:

| Step | Seconds |
| --- | --- |
| made | 2.8 |
| machine | 0.5 |
| engine | 0.7 |
| mounts | 0.5 |
| ssh agent | **6.6** |
| standard input | 0.6 |
| runner can be asked about | 1.1 |
| data to this host | 4.8 |
| runner program read | 0.6 |
| "27 of 27 allowed name(s), 4 command(s), 1.9 s" | 1.9 |
| outgoing connections | 1.4 |
| "its sandbox passed validation: 11 steps, 21.5 s in all. The launch is claimed now." | 21.5 |

**The step "ssh agent" is the longest of a launch now.**

Over three launches, in the order the report gives them:

| What | Launch 1 | Launch 2 | Launch 3 | On 0.15.1 (the fifth run) |
| --- | --- | --- | --- | --- |
| The allow list: 27 names in 4 commands | 1.9 s | 1.8 s | 1.9 s | 46 names, one command each: 18.6 to 20.8 s |
| All the steps of making a sandbox ready | 21.5 s | 20.9 s | 21.0 s | 36.0 to 37.6 s in four launches; 25.5 to 40.7 s in its nine later launches |

The line that begins "the tool did not take several names" **did not appear**.

### 4. How the tool keeps a command with several names

**One command with 25 names becomes 25 rules, each with one name and an id of its own.** Nothing in an entry says that it came from a command with several names. One entry of `sbx policy ls --format json`, by its fields:

```json
{
  "id": "<id>",
  "name": "<the same as id>",
  "policy_id": "<policy id>",
  "scope": "sandbox:rm-<mark>-<hex>",
  "applies_to": "sandbox:rm-<mark>-<hex>",
  "resource_type": "network",
  "decision": "allow",
  "resources": ["github.com"],
  "origin": "scoped",
  "layer": "local",
  "status": "active",
  "editable": true,
  "sandbox_id": "rm-<mark>-<hex>",
  "provenance": {"created_via": "added"},
  "actions": ["net:connect:tcp"]
}
```

**The pattern's entry is the same, with `"resources": ["*.blob.core.windows.net"]`** — the pattern as it was written. A job's sandbox so has 27 rules of its own.

### 5. The jobs

**The job of 200 seconds: success, in 3 minutes 26 seconds, and its log was visible at GitHub** (40 lines). Nothing of its own was blocked. The kind was offered throughout — idle, busy, and the normal wait for the clean-up — and **there was no hold, although the worker made a full check of its own beside the running job**. The sandbox, its rules and the runner at GitHub were gone 9 seconds after the job's end.

**A workflow with Docker in it** — a pull, a run, a build that runs `apk`, npm inside a container, `apt-get`: **success, in 18 seconds, every step, and its log was visible at GitHub** (653 lines). Its connection to an address `productionresultssa1.blob.core.windows.net:443` was among the allowed ones. Gone 8 seconds after the job's end.

The tool's own log for that job has one more name, `_http._tcp.gateway.docker.internal`, which `running-man-worker engine blocked` leaves out. No harm came of it. (The operator's inference, not a finding: `apt` asking for a service record of the proxy.)

**Before the update, on 0.15.1**, one more job met a storage name that was not listed: number 32, blocked 11 times.

### 6. Other things seen

- **`check` still warns of jobs from before the update** (issue #333). The storage names blocked on 0.15.1 still count, so `check` still says "A job's log may be missing" — about jobs that ran before the pattern was on the list. The two jobs of this run had their logs.
- **The card of the container kind** reads "Idle — 1 ready." with 1 wanted. The new sentence of 0.15.2 ("What is served asks for 1 of the 2 wanted here…") needs 2 wanted and room for them, which a host maximum of 2 with the sandbox kind on never gives: it was not shown, as expected.
- **The tool's own images** (issue #330). `sbx template ls` shows the worker's template and **one** `sandbox-kit-assembled` image, with the same image id as the template. There were five earlier the same day. The worker's log shows no removal, and **what removed the other four is not known**. `sbx template ls --all` also lists five untagged shell images.
- **The tool's help for removing an image.** `sbx template rm TAG|DIGEST|ID` removes one image. `sbx template prune --dry-run` only previews. Of `sbx template prune --all` the help says that it also removes unused tagged images, including saved templates. **Nothing was removed or pruned.**

### 7. The state it was left in

The server and both workers on 0.15.2; the sandbox kind **on**, at a maximum of 1; one runner ready of each kind; one sandbox, with its own 27 rules; the three rules for all sandboxes unchanged.

### Reported as not run

Scale-set row S-21. `engine sbx enable --wildcards none`. Any removal or pruning of an image of the tool's. The by-hand questions the fifth run's record asked about taking one name of several away (`sbx policy rm` after a command with several names).

### Reported as not shown

What the report held and is left out here on purpose: the ids of the runs, and the lines that name a package or a catalogue. Not in the report: the whole text of `sbx policy allow network --help`, and of the help for `sbx template`; the other lines of `check`; the steps of the second and third launch one by one; why the step "ssh agent" takes 6.6 seconds; the port of the storage name blocked on 0.15.1; what the dashboard's card said of it; the words of GitHub's meta endpoint; the line "a full check, with" of the worker's log after the update, and its reason in brackets; which of this repository's workflow files, if any, the two workflows were; the list of `sbx template ls --all` as the tool printed it.

**The operator filled no row of the checklist**, and no row is accepted.

## Read from the code (this project's own reading; nothing here was observed on a Mac)

**"27 names in 4 commands" and "24 names in 2 commands".** The worker's count of commands (`allowNames`, `worker/methods/sbx-env.ts`) includes the question it asks the tool after a command with several names. For a job: each of the two patterns by a command of its own, one command with the 25 other names, and one `policy check` for the last of them — four. In a full check the stand-in already has `github.com`, so 24 names are left, and the line leaves the patterns out of both numbers: one command with the 24, and the question — two. Both lines are what the code says for a tool that takes the form.

**Why 25 rules are no trouble to the worker.** It recognises its own rules by the sandbox they are for (`sandbox_id`, `scope`, `applies_to`) and never by their `resources` or their number, and it asks "is it allowed" of `policy check`, one name at a time. The entry reported above has the three fields as the fourth run gave them.

**The hold in the middle of the update.** A full check is made when the worker starts, so also after an update; until it has been made, nothing is measured, and the kind is held with `separation_not_measured`. The line at 04:35:25 is that state, and the line at 04:36:04 is the check's end. Nothing is started in between, which is the time the kind had no runner.

**The warning of issue #333.** The sentence "A job's log may be missing" is said whenever a blocked name that looks like GitHub's log storage is among what was counted in the last jobs (`shared/separation.ts`). Nothing takes a count away when the list changes, so names blocked before the update are still counted after it.

**`_http._tcp.gateway.docker.internal`.** Not a host a job connected to, as the operator read it. Why `engine blocked` leaves it out was not looked into here, and nothing is built on it.

## What the build did with it (none of it run against a real `sbx` by this project)

No code was changed for this run. The documents were.

- **The guide and `SECURITY.md` no longer say that the storage pattern was never seen taken.** They say that it was reported taken on one Mac (2027-01-02, `sbx` 0.57.0), by a command of its own, and that a job's log was then visible; what the worker does if a tool refuses it is as before. The guide no longer says that nobody has run the form with several names: it gives the times of this run beside those of 0.15.1, and says that the "ssh agent" step is now the longest.
- **The guide says how the tool keeps such a command**: a rule for each name, each with an id of its own, so `sbx policy ls` lists 27 rules for a job's sandbox; and a pattern as it was written.
- **The guide says what a worker's update costs the kind**: as reported, about 2 minutes 46 seconds without a runner of that kind, and nothing to type. So update when no job for a sandbox is due.
- **The guide names the tool's commands for its images, and warns of one.** `sbx template rm TAG|DIGEST|ID` removes one image; `sbx template prune --dry-run` only previews; `sbx template prune --all` is not to be used on a host that serves this kind, because by its own help it also removes unused tagged images, saved templates among them — which could be the worker's own template. The worker still removes none. That one image was left of five, and that what removed the others is not known, is said there too; issue #330 stays open.
- **The defect of `check`'s warning is issue #333**, and the guide says beside the line to look for that it may be about jobs from before the update.
- **This file, and the rows of the checklist the run answers** ([acceptance-sbx-mac.md](./acceptance-sbx-mac.md)): each says what was reported and stays pending for the rest. No row reads as passed. Row S-21 is as it was.
- **The marking "experimental" stays**, and so does every sentence that says this kind was not validated live.

## To learn next

In the order of what it would change. None of these was shown by any report.

1. **Scale-set row S-21**, and the rows of the checklist no run has reached.
2. **What removed four of the five images of the tool's own** (issue #330): `sbx template ls` and `sbx template ls --all` before and after a rebuild of the template, after a restart of the tool's daemon, and a day later; and the whole help of `sbx template rm` and `sbx template prune`, word for word.
3. **Taking one name of several away**, by hand, in a sandbox of your own: `sbx policy allow network --sandbox one a.example.com,b.example.com`, then `sbx policy rm network --sandbox one --resource a.example.com --force`, then `sbx policy check network --sandbox one b.example.com --json`. (Since each name is a rule of its own, it is expected to work; nobody has reported it. The worker depends on no answer.)
4. **Why the step "ssh agent" takes 6.6 seconds** (row B-58): the search for sockets, or the questions put to each — from `time` of the two by hand in a sandbox of your own. It is the longest step of a launch now.
5. **The whole help text** of `sbx policy allow network --help`: whether a list has a longest length, and whether a port may follow a name.
6. **After `check`'s warning is corrected (issue #333)**: that it is gone once no job since the update was blocked at a storage name.
7. **GitHub's storage names, word for word**: the part of the meta endpoint's answer that names them, and its key. It matters only to a host that runs with `--wildcards none`.
8. **The line "a full check, with"** of the worker's log after an update, with its reason in brackets (row B-60); and ten jobs in a row (row B-58).
