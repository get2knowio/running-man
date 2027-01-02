# The fifth run: the first real jobs that pass in a sandbox (2027-01-01 and 2027-01-02)

> **Summary: REPORTED by the operator, 2027-01-02; not verified by us.** The operator ran server and workers 0.15.1 against `sbx` 0.57.0 on an Apple Silicon Mac, on 2027-01-01 and 2027-01-02. **Only an account of that run has reached this project; the operator's full report has not.** This project observed none of it. As reported: **for the first time a real job ran to its end and passed in a sandbox** — a workflow that pulls, runs and builds images, then a job of 200 seconds, then a workflow that probes the engine inside — and **the kind was left turned on, at a maximum of 1**. The hold of the fourth run (the kind held by the rules of its own sandbox) did not come back in four launches and three jobs. Three things were found: **the 200-second job's log was lost at GitHub**, because GitHub sent it to a storage account beyond the twenty that are listed; a container's swap limit is not enforced by the sandbox's engine; and the dashboard's card says "Starting" where nothing is starting. What this project did with the report is in the last sections; **none of that was run against a real `sbx` either.**

Everything under "As reported" is the operator's, in substance, with no name of a machine, account, repository or person; this host's mark is written `<mark>`. What this project concluded by reading its own code is kept apart. The earlier runs are in [live-run-2027-01-01.md](./live-run-2027-01-01.md), [live-run-2027-01-01-second.md](./live-run-2027-01-01-second.md), [live-run-2027-01-01-third.md](./live-run-2027-01-01-third.md), [live-run-2027-01-01-third-shapes.md](./live-run-2027-01-01-third-shapes.md) and [live-run-2027-01-01-fourth.md](./live-run-2027-01-01-fourth.md), and are left as they were written.

## What was run

| Item | Value (as reported) |
| --- | --- |
| Dates | 2027-01-01 and 2027-01-02 |
| Carried out by | the operator, on their own Mac |
| `sbx` | 0.57.0 |
| Server and workers | 0.15.1 (the server and both workers); database schema 12 |
| Before the jobs | `engine sbx enable`, `engine sbx template --replace`, `running-man-worker check`; `engine disable sbx` and `engine sbx enable` again |
| Jobs | three real jobs in sandboxes, in four launches: a workflow with Docker in it, a job of 200 seconds, and a workflow that probes the engine inside the sandbox |
| Afterwards | a watch of fifteen minutes with the kind on and idle; **the kind was left ON, at a maximum of 1** |

## As reported

**REPORTED by the operator, 2027-01-02; not verified by us.**

### 1. Turning the kind on, the template, the check

| Step | As reported |
| --- | --- |
| `engine sbx enable` | 2 seconds |
| `engine sbx template --replace` | 33 seconds |
| `running-man-worker check` | 18 seconds, every gate true |
| `engine disable sbx`, then `engine sbx enable` with nothing else on the line | **the template was taken back**: the same id, and nothing was built again |

### 2. No hold by the kind's own rules

The hold of the fourth run — `engine_egress_not_limited`, `policy_extra_rule`, by the rules of the kind's own running sandbox, on 0.15.0 — **did not arise: no hold in four launches and three jobs**, one of them a job of 200 seconds during which the kind stayed offered throughout.

### 3. What a launch takes (issue #311)

From the worker's own lines, one for each step, over four launches with the template:

| What | Launch 1 | Launch 2 | Launch 3 | Launch 4 |
| --- | --- | --- | --- | --- |
| The 46 allow rules, one command for each | 18.6 s | 20.8 s | 19.3 s | 19.2 s |
| All the steps of making a sandbox ready | 36.9 s | 37.6 s | 37.0 s | 36.0 s |
| Of those, the step "ssh agent" | 6.4 s | 6.4 s | 6.4 s | 6.4 s |

So the allow rules are a little more than half of every launch. The other steps were not given one by one in the account that reached this project.

### 4. The jobs

**A workflow with Docker in it: reported as passing**, every step: `docker pull`; `docker run`; a `docker build` on an Alpine base that runs `apk`; npm inside a container; `apt-get update` in the sandbox itself; installing `zstd`. **The job's log was visible at GitHub.**

**A job of 200 seconds: reported as passing**, and the kind was offered throughout. **But its log was lost at GitHub** — "log not found" there. Blocked, five times: `productionresultssa30.blob.core.windows.net` (the port was not captured). The list holds numbers 0 to 19.

**The operator then read GitHub's meta endpoint.** As reported, it names **140** such storage names: numbers **0 to 19, 30 to 49 and 100 to 199**.

**A workflow that probes the engine inside the sandbox: every point reported as passing but one.**

| Point | As reported |
| --- | --- |
| The runtime | `runc` |
| Control groups | version 2; the cgroup namespace is private |
| Inside a container | `Seccomp: 2`, `NoNewPrivs: 1` |
| A memory limit | a container over its limit is killed: `OOMKilled` true and `oom_kill 1`, in under a second |
| A locked-down container | `--network none`, a read-only root, `--cap-drop ALL`, `--pids-limit 64`, `--user 65534`: it runs |
| A build with no network | an image `FROM scratch` is built offline and runs |
| `actions/setup-node` | Node v24.24.0, fetched from github.com's releases |
| **The one that did not pass: the swap limit** | with `--memory 64m --memory-swap 64m` the container's `memory.swap.max` reads **`max`**, not `0`. `docker info` warns "No swap limit support". `memory.max` is right (67108864). The file `memory.swap.max` exists in the container. The sandbox has no swap at all: `/proc/swaps` is empty |

### 5. After a job, and idle

After each job the sandbox, its rules, its folder and the runner at GitHub were gone.

A watch of fifteen minutes with the kind on and idle: **no sandbox was made by the clock.**

### 6. Other things seen

- **The card says "Starting" where nothing starts** (issue #323). With a target whose maximum is 1 there is one standing runner, and the host's second slot is left for the scale set. The card of that kind reads "Starting - 1 of 2 ready". Nothing is stuck.
- **The tool's help for `sbx policy allow network`** says: "RESOURCES is a comma-separated list of hostnames, domains, IP addresses, or CIDR prefixes" (issue #324). **The form with several names was not tried.**
- `SECURITY.md` says in one sentence that GitHub's log storage is on the list by "the one name a run recorded", and two sentences on that it is on the list by twenty names.
- The line "Offers" of `running-man-worker status` does not name the sandbox kind.
- Each rebuild of the template leaves one more image of the tool's own (`sandbox-kit-assembled`): **five** on that host now.

### Reported as not run

Scale-set row S-21. The form of `policy allow` with several names.

### Reported as not shown

**The full report has not reached this project.** Not in the account that did: the steps of a launch other than the three above; whether the four launches were all with the template (they are recorded above as the account gives them); the port of the blocked storage name; whether `running-man-worker engine blocked` and the dashboard showed it; what GitHub's meta endpoint printed, word for word, and under which key; one whole entry of `sbx policy ls --format json` for a rule of one sandbox; the whole help text of `sbx policy allow network`; what the jobs' steps printed; which of this repository's workflow files, if any, the two workflows were; the five images as the tool lists them; whether the fifteen minutes were watched at a maximum of 1 only.

## Read from the code (this project's own reading; nothing here was observed on a Mac)

**"Starting - 1 of 2 ready" (#323).** The card's sentence is `poolStatus` (`shared/display.ts`). It compared the runners that are ready with the number **wanted of the kind on the host** — what was set on the card, and at most what the host allows — and said "Starting" for as long as fewer were ready. But how many standing runners are started there is settled by what is served: each repository or organization has a maximum, and the allocation (`shared/allocation.ts`) starts no more than those maximums add up to. With one served at a maximum of 1 and 2 wanted on the host, one runner is all that is ever asked for; the second slot is left free, which is where a scale set's job gets its runner. So the card compared 1 with 2 for ever, and nothing was stuck. The same comparison stood behind "pending" on the card's line "Confirmed by the host", behind the second slot drawn as wanted in the host's row, and behind "1 of 2 runners wanted" at the top of the home page.

**Why the 200-second job lost its log and the first did not.** Nothing in the worker chooses a storage account: GitHub names one to each job. The first job was sent to one of numbers 0 to 19; the second to number 30, which is on no list. The job passes all the same: what is blocked is only where its log is kept.

**The swap limit.** Nothing in the worker or the sandbox's settings is about swap. The worker gives a sandbox a size in memory (`--memory`), and what a job's own container is limited to is between that job and the engine inside the sandbox.

## What the build did with it (none of it run against a real `sbx` by this project)

- **The allow list in few commands (#324), on the tool's help alone.** A job's names are given to `sbx policy allow network --sandbox <name>` up to forty at a time, as one argument with a comma between them: two commands for the list of 46 names where there were 46. **Nobody was reported to have tried the form**, so the worker takes nothing of it on trust. After each such command it asks the tool (`policy check`) whether the last name it carried is allowed, and only an explicit yes counts. A command that is refused, or that is not seen to have done what it said, has its names — and all after them — allowed one command each, as before; the worker then remembers, for as long as it runs, not to try the form again, and says once in its log what the tool did, with the exact text to report. `running-man-worker check` tries the form on its stand-in and says what it found in a line of its own; a refusal there holds nothing. Forty is a choice (an argument of about 1.5 KB, and at most forty names to make again), not a measured limit.
- **Nothing reads back how the tool keeps such a command**, because that was not reported: one rule whose `resources` holds several names, or a rule for each. The reading of `sbx policy ls` recognises this host's own rules by the sandbox they are for and never by their resources or their number; "is it allowed" is asked of `policy check`, one name at a time; and no name of a job's list is ever taken away — a job's rules go with its sandbox. The rules that ARE taken away by name — the control's `localhost:<port>`, and the two names of a template's build — are still made one command each. The stand-in the tests drive does both ways of keeping behind a switch (a rule for each by default, which is what it always listed), a tool that refuses the form, and two that say yes and did less.
- **The card compares "ready" with what is asked for (#323).** How many runners what is served asks of a kind on a host, by the maximum of each repository or organization, is worked out by the rule the allocation itself follows (`askedInAll`, `shared/allocation.ts`; a test holds the two to each other). Where that is fewer than the kind may hold, the card says "Idle — 1 ready. What is served asks for 1 of the 2 wanted here, by the maximum of each repository or organization: the other slot is left free for a scale set's job, and nothing more is started."; "Starting" is said only while a runner that is asked for is not there; the host's count agrees from that many up to what the kind may hold; the free slot is drawn as spare in the host's row; and the home page's total counts what is asked for. Where as many are asked for as the kind may hold, every sentence is as it was. SIMULATED only.
- **"Offers" names every kind that is turned on.** The line of `running-man-worker status`, and the same line of `check`, said only what the machine's own container engine can run. It now goes on with each kind its owner turned on there — `linux/arm64/sbx-sandbox`, and macOS guests where they are on — read from the owner's own records, with no tool run for it. Such a kind is offered held or not; its own line and `check` say which.
- **The documents say what is true after this run.** `SECURITY.md` said in one paragraph that log storage is on the list by "the one name a run recorded" and in the next by twenty names: the first now points at the second, which also says that twenty is known not to be all. The guide, `SECURITY.md` and the upgrade notes no longer say that no job ran on a real machine: they say that the kind is experimental and not validated live, that real jobs were reported to pass on one Mac, that this project observed none of it, and that the checklist is not accepted. The marking "experimental" stays.
- **The tool's own images: one line in the guide, and no code.** The worker removes no image of the tool's, and that does not change. The guide now says that each rebuild of the template was reported to leave one more, that they are the operator's to remove by hand if they wish, and that the command for it is not confirmed: `sbx template rm <repository:tag> --force` was reported for the worker's own template only.
- **The swap limit: said in the guide, and no code.** Where the guide says what an engine runner is, it now says what a job gets in there as this run reported it, and the one thing that is not as on an ordinary Docker host: the sandbox's engine enforces no swap limit, so `memory.swap.max` reads `max`; the sandbox has no swap, so memory limits work as set; a job that asserts `0` fails. The worker sets nothing of it.
- **Log storage by one pattern — DECIDED by the owner on 2027-01-02, after this report.** Asked "Do you want the wildcard?", the owner answered "Yes, use the wildcard and release 0.15.2", and said of exact names: "It seems like we're playing whack-a-mole". The default list holds `*.blob.core.windows.net` in place of every storage name: 27 entries (four names and two patterns of GitHub's, and the 21 a build fetches from). With `--wildcards none` there is no pattern, and storage is 140 exact names made from three ranges (`RESULTS_STORAGE_RANGES`: 0 to 19, 30 to 49, 100 to 199 — the operator's report of GitHub's meta endpoint and nothing more): 171 entries, which can go stale. **The pattern `*.blob.core.windows.net` has NOT been seen accepted by the tool**: only `*.actions.githubusercontent.com` was reported accepted and matching. So each pattern goes to the tool first, in a command of its own and never as one of several; a tool that refuses it fails the launch with its own words, and `running-man-worker check` says so in a line of its own. What it opens — every storage account of that cloud, anybody's — is said in `SECURITY.md`. (An earlier commit of this branch prepared the 140 names as the default, as a proposal; this replaces it.)
- **This file, and the rows of the checklist the run answers** ([acceptance-sbx-mac.md](./acceptance-sbx-mac.md)): each says what was reported and stays pending for the rest. No row reads as passed.

## To learn next

In the order of what it would change. None of these was shown by any report when this was written. **The sixth run, of the same day, answered some of them**: a note under each says what, and the list is otherwise as it was written.

**First of all, since the owner's decision on storage: whether the tool takes `*.blob.core.windows.net`.** `running-man-worker check`, and its line "the tool takes the patterns of a job's allow list", word for word; then one job, and whether its log is at GitHub. If the tool refuses the pattern, no job starts until `engine sbx enable --wildcards none`. **Learned since, as reported** ([live-run-2027-01-02-sixth.md](./live-run-2027-01-02-sixth.md)): the tool took it — the line was received word for word — and the logs of two jobs were visible at GitHub; `--wildcards none` was not needed.

1. **Several names in one `policy allow`, as the worker now sends it.** After one job on the new worker: the line `sandbox step: 27 of 27 allowed name(s), 4 command(s), <seconds>` from `running-man-worker service logs` — or, if the tool does not take the form, the line that begins "Engine runners (sbx-sandbox): the tool did not take several names of the allow list in one command", whole. And the line "a job's allow list is made with several names in one command" of `running-man-worker check`. **Learned since, as reported** ([live-run-2027-01-02-sixth.md](./live-run-2027-01-02-sixth.md)): both lines were received; the form was taken, 27 names in 4 commands, 1.8 to 1.9 s.
2. **How the tool keeps such a command.** While a job runs: `sbx policy ls --format json`, and one whole entry of the job's sandbox recorded exactly — one rule whose `resources` lists forty names, or forty rules? And by hand, in a sandbox of your own: `sbx policy allow network --sandbox one a.example.com,b.example.com`, then `sbx policy rm network --sandbox one --resource a.example.com --force`, then `sbx policy check network --sandbox one b.example.com --json` — is one name of several taken away by itself, and what does the tool print? (The worker depends on neither answer; the stand-in its tests drive assumes the worst of each.) **Learned since, as reported** ([live-run-2027-01-02-sixth.md](./live-run-2027-01-02-sixth.md)): the first half — a rule for each name, each with an id of its own, and one whole entry. The by-hand half, taking one name of several away, was not run.
3. **The whole help text** of `sbx policy allow network --help`, word for word: whether a list has a longest length, and whether a port may follow a name.
4. **GitHub's storage names, word for word**: the part of the meta endpoint's answer that names them, and its key — so that the 140 can be compared by anybody, and a change of GitHub's seen.
5. **The port of a blocked storage name**, and what `running-man-worker engine blocked` and the Mac's card said of it. **Learned since, as reported** ([live-run-2027-01-02-sixth.md](./live-run-2027-01-02-sixth.md)): not the port. `check` still warns of a missing log for jobs from before the update (issue #333).
6. **The steps of a launch one by one** (row B-58): why "ssh agent" takes 6.4 seconds every time — the search for sockets, or the questions put to each — from `time` of the two by hand in a sandbox of your own. **Learned since, as reported** ([live-run-2027-01-02-sixth.md](./live-run-2027-01-02-sixth.md)): the steps of one launch one by one; "ssh agent" took 6.6 s and is the longest. Why was not said.
7. **How the tool's own images are reclaimed**: `sbx template ls` after a rebuild of the template, and the tool's help for removing an image it keeps for itself. **Learned since, as reported** ([live-run-2027-01-02-sixth.md](./live-run-2027-01-02-sixth.md)): in part — what the help says of `template rm` and `template prune`, and that one image was left of five. What removed the other four is not known (issue #330).
8. Scale-set row S-21; and the rows of the checklist this run did not reach.
