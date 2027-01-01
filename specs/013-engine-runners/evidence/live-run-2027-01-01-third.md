# The third run of the built worker against a real `sbx` (2027-01-01)

> **Summary: REPORTED by the operator, 2027-01-01; not verified by us.** The operator ran worker 0.14.2 against `sbx` 0.57.0 on an Apple Silicon Mac. **Only a short account of that run has reached this project; the operator's full report, with the shapes of what the tool printed, has not.** This project observed none of it. As reported: turning the kind on, `engine sbx template` and both checks **pass** for the first time ("every gate measured true") — and **the first real job failed at launch, five attempts of five, because `sbx` 0.57.0 refuses the name the worker gave the job's sandbox**: `sandbox name cannot contain underscores`. The kind was turned off again. What this project did with the report is in the last sections; **none of that was run against a real `sbx` either.**

Everything under "As reported" is the operator's, in substance, with no name of a machine, account, repository or person. What this project concluded by reading its own code and its earlier records is kept apart. The two earlier runs of the same day are in [live-run-2027-01-01.md](./live-run-2027-01-01.md) and [live-run-2027-01-01-second.md](./live-run-2027-01-01-second.md), and are left as they were written.

## What was run

| Item | Value (as reported) |
| --- | --- |
| Date | 2027-01-01 |
| Carried out by | the operator, on their own Mac |
| `sbx` | 0.57.0 |
| Worker | 0.14.2 (the server and both workers were reported to be on 0.14.2) |
| `engine sbx enable`, `engine sbx template`, `running-man-worker check` (twice) | all reported as passing |
| Workflows | the first was run and its job's runner was never started; the second was not run |
| Afterwards | the kind was turned off again (`engine disable sbx`) |

## As reported

**REPORTED by the operator, 2027-01-01; not verified by us.**

### 1. Everything before a job passes

The server and both workers were on 0.14.2. `engine sbx enable`, `engine sbx template` and both runs of `check` pass; the check reads "every gate measured true". So, for the first time, each of these was done **by the worker** on a real machine and worked: the two removals of a rule in the form `policy rm network --sandbox <name> --resource <target> --force`; `sbx stop` in the template's flow; `sbx template save`; the saved template listed by `sbx template ls`; and a check whose test sandboxes are made from a template.

**The shapes were not received.** What each of those commands printed, its exit status, how the saved template is listed, and how long anything took are in the operator's full report, which has not reached this project. Nothing of them is written here or in any row. (Received since, and recorded in a file of its own, as reported: [live-run-2027-01-01-third-shapes.md](./live-run-2027-01-01-third-shapes.md). This file is left as it was written.)

### 2. The first job failed at launch, five attempts of five

The first workflow's job was given no runner: the launch failed five times of five. The second workflow was not run.

### 3. The cause: the sandbox's name

The tool refused the name of the job's sandbox. Its words, as reported:

```text
sandbox name cannot contain underscores: rm-2904e8dc-rnr_w0rLRtOnszhbaJxh
```

The worker named a runner's sandbox `rm-<mark>-<runner id>`, with the runner's id unchanged, and every runner id begins `rnr_`.

**Taking `rnr_` away is not enough** (the operator's finding, from the five ids of the five attempts): two of the five would still break the tool's rule. Three of the five ids were given:

| Runner id | What in it a name may not hold |
| --- | --- |
| `rnr_w0rLRtOnszhbaJxh` | only the underscore of `rnr_` |
| `rnr_NX3uL7jaQ5etmzL-` | ends in a hyphen |
| `rnr_zRkEYL_KT-ro0bpx` | a second underscore |

Names reported as accepted by the same tool: the template's own sandbox, `rm-2904e8dc-template-1798815363162` (34 characters), and a throwaway made by hand, `bench-shapes-1`.

### 4. What the operator asked for

An encoding of the runner's id that is always a valid name, for example lowercase hexadecimal; the worker's guard for commands changed to match, and everything that reads the id back from the name; and **one test sandbox of `check` named the way a runner's is named**, so that a check would have found this before a job did.

### Reported as not shown

- The shapes of everything that passed (see 1).
- The tool's whole rule for a name: only the refusal of an underscore was reported. Whether it refuses a hyphen at the end, capitals, or a length, was not said; "ends in a hyphen" above is the operator's reading of what would break it.
- The exit status of the refused command, and whether its words were on standard output or standard error.
- The other two of the five runner ids.
- **What the dashboard and the worker's log showed for the five failed launches**, and whether the kind held itself (`launches_failing`) after the third.
- Anything after `create` in a job's launch: see "What the next run will be the first to reach".

## Read from the code and the earlier records (this project's own reading; nothing here was observed on a Mac)

**Why no check found it.** The test sandboxes of a check are named `rm-<mark>-probe-<stamp>-a` and `-b`, and a template's `rm-<mark>-template-<stamp>`: none holds an underscore. Only a runner's name did, and a runner's sandbox is made for a job only. The scripted stand-in accepted any name.

**What the tool's reference says of a name.** [research.md](../research.md) R1 records, from `sbx_create.yaml`: "2–63 ASCII letters, numbers, hyphens or periods". An underscore is not among them, and the design named a runner's sandbox with one all the same. That sentence is the only source for the length of 63.

**A runner's id.** The server makes it from 12 random bytes: `rnr_` and 16 characters of `A–Z a–z 0–9 _ -`. Any of them can be `_` or `-`, at any place, so no cut or replacement of single characters gives a name that is always valid **and** can be read back.

**What five of five means in the code, as far as it can be read.** The worker counts launches that failed in a row and holds the kind at three (`launches_failing`): the offering then carries that hold, and a later start is answered "held" without a sandbox being tried. Each refused `create` was written to the worker's own log with the command as it was run, its exit status and what the tool printed; the server was sent the fixed words "the sandbox could not be made". Whether the operator saw the hold was not reported.

**Nothing named the earlier way can be left.** Every `create` under such a name was refused, so no sandbox `rm-<mark>-rnr_…` exists to be found. With the switch `--empty-folder` a folder `engine-sbx/rnr_…` was made before the refused command; the worker's sweep removes any folder there whose sandbox is not listed, whatever its name.

## What the build did with it (none of it run against a real `sbx` by this project)

- **The name.** A runner's sandbox is `rm-<mark>-<hex>`: the characters of the id after `rnr_`, each as two lowercase hexadecimal digits. For an id of the server's that is 32 digits and a name of **44 characters**: lowercase letters and digits, with the two hyphens of `rm-<mark>-`. The id is read back by turning each pair of digits into its character and putting `rnr_` in front; two ids never give one name. `rnr_w0rLRtOnszhbaJxh` on a host whose mark is `<mark>` is `rm-<mark>-7730724c52744f6e737a6862614a7868`.
- **The rule the worker keeps to**, stricter than anything reported, and assumed: lowercase letters, digits and single hyphens, beginning and ending with a letter or digit, at most 63 characters. Its guard refuses every command that names a sandbox of this host otherwise, before anything is run, in those words. An id longer than 25 characters after `rnr_` would give a longer name; none of the server's is, and a launch for one is refused in fixed words.
- **Everything kept by the name follows it**: the folder of the switch `--empty-folder` is `engine-sbx/<hex>`, and the list the server is given, a runner found again after a restart, the removal and the sweep all read the id from the name.
- **One more test sandbox at every full check, made first**, named exactly as a runner's is, from an id made for the purpose that has an underscore, capitals and a hyphen at its end (`rnr_Check_<stamp>-`; 52 characters as a name, longer than a runner's 44). It is made by the very command a runner's is made by, and removed at once, before the test's own are made. A name the tool refuses holds the check there (`separation_not_measured`, `sandbox_not_made`) with the command and the tool's words. It is no runner: it is never listed for the server, and one left by a check that was cut short is removed as a test's is.
- **The scripted stand-in** refuses a name with an underscore in the reported words, and — assumed, and said so in what it prints — capitals, a hyphen at the end, two hyphens together, and more than 63 characters.

## What the next run will be the first to reach

In the order the worker meets them. Forms that a report says passed, with shapes not yet received, are marked so; the rest no report has shown at all. (Since this run the build also validates every job's own sandbox before it is given a runner, and makes a full check only when one is asked for or owed; both are in the list.)

1. In a full check: **`create` and `run -d --name` under a name of 52 characters** (the new stand-in), then `rm --force` of it. The longest name reported accepted so far has 34. Then the test's own sandboxes — one, where the host's maximum is 0 or 1.
2. With a maximum above 0, a job's launch, each step for the first time on a real machine:
   - `create --no-input --no-progress --name rm-<mark>-<hex> --cpus <n> --memory <size> --skills=off --page-size 4k --pull never --template running-man-runner:<x.y.z> shell` — the form with a template is reported as passing for a check's sandboxes (shapes not yet received); under a runner's name, never.
   - `run -d --name rm-<mark>-<hex>`.
   - **The validation of the job's own sandbox**, before anything is allowed to it: the same `exec --no-progress <name> /bin/sh -c <script>` questions a check asks of a stand-in (the machine, the engine inside, the mounts, the agent, standard input, the two `pgrep` questions) — reported as passing in a stand-in, never asked of a sandbox under a runner's name; and the test by data with **a control's rule of this sandbox's own**: `policy allow network --sandbox rm-<mark>-<hex> localhost:<port>`, then `policy rm network --sandbox rm-<mark>-<hex> --resource localhost:<port> --force` and `policy check … --json` — by the worker for a runner's sandbox, never seen.
   - Without a template only: `policy allow` for the two names of the download, and the `exec` of the download with its two arguments.
   - `exec` for the runner program's first bytes.
   - `policy allow network --sandbox <name> <target>` for **every entry of the allow list** (25 by default), the pattern `*.actions.githubusercontent.com` among them — as a rule of one sandbox, by the worker, never seen.
   - The outgoing test with the whole list in place: a request from inside to a name on the list and to a name on none.
   - `exec -i --no-progress <name> /bin/bash -c <the launcher>` with the one-job configuration on standard input: **the runner started by the worker**, and whether it comes online.
   - While the job runs: `exec` of the two questions (`pgrep -x Runner.Listener` for the runner, `pgrep -x Runner.Worker` for a job), and `ls --json` with a running sandbox — **the word for "running" is still unseen**.
   - When it ends: `policy log <name> --json` by the worker, `rm --force <name>`, and the name missing from two listings.
3. What was never seen at all: an `exec` ending with 125 or 127; a job across a restart of the worker; two jobs at once.
