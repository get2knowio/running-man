# The second run of the built worker against a real `sbx` (2027-01-01)

> **Summary: REPORTED by the operator, 2027-01-01; not verified by us.** The operator ran worker 0.14.1 against `sbx` 0.57.0 on an Apple Silicon Mac and sent what it printed, with their own findings. This project observed none of it. As reported: the two corrections of 0.14.1 work — the check's listener line and its separation line both pass — and **the kind is still held (`separation_not_measured`), now for one reason: `engine sbx template` failed at the first rule removal, because `sbx` 0.57.0 refuses the form of `sbx policy rm` the worker sends.** The operator found by hand the form the tool takes. What this project did with the report is in the last sections; **none of that was run against a real `sbx` either.**

Everything under "As reported" is the operator's, in substance, with no name of a machine, account, repository or person. Each finding says whether the operator **saw** it or **inferred** it. What this project concluded by reading its own code and its earlier records is kept apart, under "Read from the code and the earlier records". The first run of the same day is in [live-run-2027-01-01.md](./live-run-2027-01-01.md) and is left as it was written.

**What came after**: the operator ran the corrected worker the same day; that report is in [live-run-2027-01-01-third.md](./live-run-2027-01-01-third.md). This file is left as it was written.

## What was run

| Item | Value (as reported) |
| --- | --- |
| Date | 2027-01-01 |
| Carried out by | the operator, on their own Mac |
| `sbx` | 0.57.0 |
| Worker | 0.14.1 (the server and both workers were reported to be on 0.14.1) |
| `engine sbx template` | started 14:56:01; ended with exit status 2 after 19 seconds |
| `running-man-worker check` | 39 seconds |
| Workflows | none was run |
| Afterwards | the kind was turned off again |

## As reported

**REPORTED by the operator, 2027-01-01; not verified by us.**

### 1. The versions, and the check

The server and both workers were on 0.14.1. The kind is still held, `separation_not_measured`, **now for one reason**. The corrections of 0.14.1 work: the check's line about the listener and its line about separation both read PASS; only the clean-up of the controls' rules failed. The check took 39 seconds.

Three things the operator said of the worker's own words:

- The hold's general sentence, "the test did not get as far as proving anything", **was wrong this time**: separation was measured, its lines passed, and only the clean-up failed.
- In the line "could not be seen to be taken away", the tool's output was **cut at the front**, so the field `"allowed": true` itself was missing from what was printed.
- "connections seen" was not printed this time.

### 2. `engine sbx template` failed at the first rule removal (seen)

The worker ran

```text
sbx policy rm network --sandbox <name> github.com --force
```

and `sbx` 0.57.0 refused it: exit status 1, and on standard error

```text
error: unexpected argument "github.com": the sandbox name is no longer positional.
```

followed by a line beginning `try:`. The rule stayed: asked afterwards, `policy check` answered `"allowed": true` and exited 0.

The command ended with exit status 2 after 19 seconds. Its last line — "The sandbox it was made in is removed, and the tool lists the same images as before: nothing is left of this run." — **was true**.

### 3. The form the tool takes (seen, by hand, in a throwaway sandbox)

```text
sbx policy rm network --sandbox <name> --resource <target> --force
```

exited 0 and printed on standard output

```text
Removed rule from policy local: resources=github.com
```

Asked afterwards, `policy check` answered `"allowed": false` and exited 1. The same form worked for a target `localhost:<port>`.

### 4. What the operator asked for

The removal in that form; the worker's guard for fixed argument shapes, the scripted stand-in, acceptance row S-23, the research notes (R1) and the method's contract changed to match; and, when a removal is not seen to work, the removal's own exit status and standard error printed.

### 5. `sbx template rm` and `--force` (read from the tool's help, and from an earlier run; not run by the worker)

The worker runs `sbx template rm <name>` without `--force`, in three places. The operator read `sbx template rm --help`: it lists `-f, --force  Skip confirmation prompts`. In an earlier run of theirs `--force` was needed for it where there is no terminal. **The worker's own `template rm` was not reached in this run.**

### 6. Shapes seen (each exit status read directly, never after a pipe)

| Command | Exit | What it printed (as reported) |
| --- | --- | --- |
| `sbx policy check network github.com --json` (the global scope) | 1 | `"allowed": false`, `"context": "global"`, `"deny_kind": "implicit"`, `"reason": "No matching allow rule (default deny)"` |
| the same with `--sandbox <name>`, for a name that is allowed | 0 | `"allowed": true`, `"context": "sandbox:<name>"`, `"rule": "<uuid>"`; no `deny_kind`, no `reason`. Also seen, in what the worker printed: `"governance": { "active": false }`, `"resource_type": "net:domain"`, `"resource_value": "github.com:443"`, `"target": "github.com:443"`, `"type": "network"` |
| the same with `--sandbox <name>`, for a name on no list | 1 | `"allowed": false`, with the sandbox's context |
| `sbx policy allow network --sandbox <name> github.com` | 0 | `Added rule <uuid> to policy local (scope: sandbox:<name>): github.com [tcp]` |
| `sbx policy rm network --sandbox <name> --resource <target> --force` | 0 | `Removed rule from policy local: resources=<target>` |
| `sbx policy rm network --sandbox <name> github.com --force` (the old form) | 1 | on standard error: `error: unexpected argument "github.com": the sandbox name is no longer positional.` and a line beginning `try:` |
| `sbx stop <name>` | 0 | `Stopped sandbox <name>` |
| `sbx rm --force <name>` | 0 | `Removed sandbox <name>`; `sbx ls --json` then prints `[]` |

`sbx ls --json`, an entry's fields: `name`, `id`, `agent`, `status`, `last_used_at`, `cpus`, `memory` (`"4096m"`), `memory_mib`, `created_at`, `effective_working_dir`. After `stop` the status reads `"stopped"` — **and it reads `"stopped"` as well right after the worker's `create --no-input`, before the sandbox is started.**

### 7. The `sandbox-kit-assembled` image (seen; the consequence inferred)

`docker.io/library/sandbox-kit-assembled:<hex>` is the tool's **cache** of the stock shell kit: `sbx create` printed "assembled kit image ready (cached)", and the image's id equals the digest of the stock kit `docker.io/sbx/shell`. Any sandbox made from the stock kit brings it back. It is still listed, and the operator left it in place.

**Inferred by the operator from the worker's code**: because the image is already listed, a later save that succeeds may not see "exactly one new kit image" and would record none.

### 8. The cost of the timer (seen, on 0.14.0, with the kind's maximum at 0)

The passes started about 6 minutes apart; each had two test sandboxes running for 30 to 45 seconds and received about 1 MB.

### Reported as not shown

- The corrected removal run **by the worker**: it was run by hand only.
- Anything after the first rule's removal in `engine sbx template`, by the worker: the second removal, `sbx stop`, `sbx template save`, how `sbx template ls` shows a saved template, a sandbox made from a template, a job.
- `sbx template rm` run by anyone in this run, with or without `--force`: what is reported is the tool's help, and an earlier run.
- The words of the line beginning `try:`, and what `template rm` prints when it is refused for want of `--force`.
- The fields of a "not allowed" answer at the scope of one sandbox beyond `allowed` and the context.
- A workflow.

## Read from the code and the earlier records (this project's own reading; nothing here was observed on a Mac)

**One cause, two places.** Both the template command and the check's last step take a rule away through one function (`takeRuleAway`, `worker/methods/sbx-env.ts`), which sent the refused form. So on 0.14.1 the check's line "the controls' rules are gone again" could not pass either, and that is a hold of `separation_not_measured` — what the operator reported.

**The removal's own answer was thrown away.** 0.14.1 printed, for a removal not seen to work, only the question asked afterwards and its answer. The tool's refusal — which named the fault exactly — was never shown by the worker; the operator found it by hand.

**Why the front was cut.** The worker shortened each stream of a command to its **last** 200 characters. The answer of `policy check` with the fields reported above is longer than that, and `"allowed"` is its first field.

**Why "connections seen" was not printed.** The counts were written only beside a hold of the line about separation itself. That line passed this time; the hold came from the clean-up, whose words did not carry them. Nothing was wrong with the listeners: it was never asked for.

**Why the hold said that nothing was proved.** The sentence belongs to the hold's code, `separation_not_measured`, and a rule left behind is held under that code (a measurement whose own set-up may still be in place does not count). The code had one sentence for every case.

**No secret is in either command.** A removal and the question after it hold a sandbox's name (`rm-<mark>-…`) and a host name or `localhost:<port>`. Neither is given anything on standard input.

**`template rm` and `--force`: what the earlier records hold.** Row P-SBX-23 of [proof-sbx-mac.md](./proof-sbx-mac.md) records that `policy rm network` without a terminal needs `--force`. No earlier row says it of `template rm`: P-SBX-22 reports that a `template rm` was used by hand, without its form. The tool's documentation, as read for [research.md](../research.md) R1.4, says in general that a command that requires confirmation fails with exit status 1 when standard input is not a terminal and that `--force` skips it. This report adds the tool's own help for `template rm`, which lists the flag.

**The image the tool keeps, in the code of 0.14.1.** After a failed template command it removed a `sandbox-kit-assembled` image when exactly one had appeared during the command; after a command that succeeded it recorded such an image as its own, for `--remove` to remove. Where the cache was not listed beforehand, both would have removed the tool's cache. **The operator's inference about a save is half right, as the code reads**: a save was never found by that image — the template is looked for by its own repository (`running-man-runner`, or `docker.io/library/running-man-runner`) and tag, exactly once, and recorded with its `id` and `digest` — so a cache already listed did not stop a save from being recorded; it only meant no second image was recorded beside it. The scripted stand-in now shows this both ways (the cache listed before the command, and absent).

**A sandbox that was made and not started reads "stopped".** The worker reads a status only as running, not running, or unknown; `stopped` and `created` were both already "not running", so nothing changes. The one place that waits for the word — before `template save` — comes after the sandbox was started and stopped.

## Every `sbx` command the worker runs, and what shows its form

"Confirmed" means a report says the command was run in this form and what it did. "Inferred" means a line of the worker's was reported that can only read so if the command was accepted. "Never seen" means no report shows the form at all. All of it is **reported, not verified by us**.

| Command, in the worker's form | Evidence for the form | Standing |
| --- | --- | --- |
| `version` · `daemon status` · `diagnose --format json` · `ls --json` · `policy ls --format json` · `settings get <key> --json` · `secret ls [--global] --json` · `template ls --format json` | the third report (a read-only look at 0.57.0); the lines of `engine sbx enable` in both runs | confirmed |
| `policy allow network --sandbox <name> <target>` (the target as a bare word) | second run: exit 0, `Added rule <uuid> to policy local (scope: sandbox:<name>): github.com [tcp]`; and the separation line passes | confirmed — **left as it is** |
| `policy check network --sandbox <name> <target> --json` | second run: in what the worker printed, `"allowed": true` at exit 0 with the context `sandbox:<name>`; for a name on no list, `"allowed": false` at exit 1 | confirmed — **left as it is** |
| `policy rm network --sandbox <name> --resource <target> --force` | second run, by hand: exit 0, `Removed rule from policy local: resources=<target>`, then "not allowed"; also for `localhost:<port>` | confirmed by hand; **not yet run by the worker** |
| `policy rm network --sandbox <name> <target> --force` (0.14.1 and before) | second run: refused, exit 1, the rule stays | confirmed **refused**; no longer sent, and refused by the worker's own guard |
| `policy log <name> --json` | P-SBX-21, by hand | by the worker: never seen |
| `create --no-input --no-progress --name <name> --cpus <n> --memory <size> --skills=off --page-size 4k shell` | "two test sandboxes made", in both runs | inferred |
| the same with `--pull never --template running-man-runner:<x.y.z>` before `shell` | P-SBX-22 made a sandbox from a template by hand; the form was not said | never seen |
| `run -d --name <name>` | the same line of the check, in both runs | inferred |
| `run -d … shell <folder>` (the switch `--empty-folder`) | — | never seen |
| `exec [-i] --no-progress <name> <shell> -c <script>` | every line of the check that passed, in both runs | inferred; an ending with 125 or 127: never seen |
| `stop <name>` | second run: exit 0, `Stopped sandbox <name>`; the list then says `"status": "stopped"` | confirmed; not yet run by the worker in the template command |
| `template save <sandbox> running-man-runner:<x.y.z>` | P-SBX-22 saved by hand; the form was not said | never seen |
| `template rm running-man-runner:<x.y.z> --force` | second run: the tool's help lists `-f, --force`; an earlier run needed it without a terminal. Where the flag stands beside the name was not said | **REPORTED from the tool's help and an earlier run; not yet run by the worker** |
| `rm --force <name>` | P-SBX-17; second run: exit 0, `Removed sandbox <name>`, then `[]` | confirmed |

## What the build did with it (none of it run against a real `sbx` by this project)

- **The removal.** A rule is taken away with `policy rm network --sandbox <name> --resource <target> --force`, in the one place that does it. The worker's guard allows exactly that form and refuses the old one. The scripted stand-in refuses the old form with the reported words and exit 1, and answers the new one with the reported line.
- **What a failure says.** A removal not seen to work prints the removal as it was run, its exit status, its output and its standard error, and then the question asked afterwards with its answer. A removal the tool refuses asks to be reported, whatever is answered afterwards. Output that is too long is shortened **in the middle**: the first 300 characters and the last 100 are kept.
- **A hold of its own words.** When every test of separation passed and only a control's rule could not be seen to be taken away, the hold carries a new fixed note, `rules_left_after_test`, and the host's own terminal and log say "The test of separation passed, but what it set up could not be seen to be taken away again, so the measurement does not count." It holds exactly as before, under the same code. The counts of the listeners ("connections seen") are now said beside this hold too. **The dashboard still shows the code's general sentence, followed by the note's**: the server gives one sentence per code, and that was not changed here.
- **`template rm`** carries `--force`, after the name, and the guard refuses it without. When the template is still listed afterwards, or the list cannot be read, the command, its status and its output are printed with a request to report them.
- **The tool's own image.** The worker removes one image only: a template it saved itself, `running-man-runner:<x.y.z>`. It never removes a `sandbox-kit-assembled` image — not after a failed template command, not with `--remove` — and records none; its guard refuses `template rm` for such a name. A new one is named and said to be the tool's; `--remove` says how many the tool lists and that it removes none. A save is recorded by the template's own entry in `template ls --format json` (repository and tag, once; its `id` and `digest`), whether or not the cache is listed.
- **The scripted stand-in** prints what the tool was reported to print for `policy check` (both answers, with the fields above), `policy allow`, `policy rm` (both forms), `stop`, `rm --force` and `ls --json` (an entry's ten fields; "stopped" for a sandbox made and not started), keeps the cache as one image that a sandbox from the stock kit brings back, and refuses `template rm` without `--force`.
- **The timer's cost** is with the deferred item that owns it (item 24, #189).

## What the next run will be the first to reach

In the order the worker meets them, each failing closed with the command and output to report:

1. In `check`: the two controls' rules taken away **by the worker** in the new form, and the line "the controls' rules are gone again". If that passes and nothing else holds, the kind is no longer held.
2. In `engine sbx template`: the first removal by the worker, then **the second removal, `sbx stop` in the template's flow, `sbx template save <sandbox> running-man-runner:<x.y.z>` — the first form no report has shown (row S-24) — and how `sbx template ls` lists the saved template (row S-35)**.
3. The next `check`, with a template: `create … --pull never --template running-man-runner:<x.y.z> shell` (row S-30).
4. `engine sbx template --remove`: `sbx template rm running-man-runner:<x.y.z> --force`, run by the worker for the first time.
5. With a maximum above 0: the first job.
