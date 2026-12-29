# Proof, increment A: Docker Sandboxes (`sbx`) on the Mac

> **Summary: RUN ON 2026-12-29, AS REPORTED BY THE OPERATOR; NOT VERIFIED BY US.** The results below were pasted by the owner from the report of the session that ran the checklist. This project observed none of it. As reported: every gate row passed; P-SBX-14 is still **LIVE VALIDATION PENDING** (to be read on or after 2027-01-05); P-SBX-16 is **BLOCKED** (the owner does not want the Mac put to sleep). Reported verdict: build the `sbx-sandbox` method, subject to row 14 and the untested sleep case. **P-SBX-01 is conditional**: the owner accepts the terms "for now", until there are paying customers. Rows P-SBX-18 to P-SBX-23 were added afterwards by the design and have **not** been run.

**Purpose**: settle, before any code, whether `sbx` can be the method for engine runners on an Apple Silicon Mac. **Written for** a session with a shell on that Mac, acting with the owner's consent, or for the owner.

**Time**: about 75 minutes at the keyboard, of which about 15 are the owner's own (terms, sign-in, one scratch repository). One row (P-SBX-14) is read again a week later; one (P-SBX-16) puts the Mac to sleep for two minutes.

Status values: `PASSED` · `FAILED` · `BLOCKED` (give the reason) · `PENDING`. A **Gate** row that fails ends the run: go to Cleanup. A **Finding** row records a fact; any outcome is acceptable once written down.

## What this will install or change — read to the owner first, get a yes for each

| # | Change | Undone by Cleanup |
| --- | --- | --- |
| C1 | **Installs `sbx`** with Homebrew: a tap (`docker/tap`) and one cask. It starts a background daemon for the signed-in user when first used | yes, if the owner wants it gone (C1 is the only install) |
| C2 | **A Docker sign-in for `sbx`** under the Mac's user, done by the owner in a browser or with an access token of Read scope. A credential is stored where `sbx` keeps it | `sbx logout --yes` |
| C3 | **One local policy preset**, `deny-all`, set once. **Skipped if a preset already exists** (the owner already uses `sbx`): the existing one is recorded and left | only if this run set it, and only with the owner's yes (`sbx policy reset` stops running sandboxes) |
| C4 | **Downloads**: the shell sandbox image from Docker's registries (size recorded in P-SBX-15), and, inside a sandbox only, the Actions runner archive from GitHub | removed with the sandboxes; the image cache stays unless the owner asks for `sbx template rm` |
| C5 | **Sandboxes** named `rmproof-…`, at most two at a time, 2 processors and 4 GiB each | yes |
| C6 | **Per-sandbox network rules** for those sandboxes | removed with them |
| C7 | **At GitHub, in a scratch private repository the owner names**: one workflow file, two or three workflow runs, and two or three one-job runner registrations that end with their job | the owner deletes the scratch repository |
| C8 | **A listener on one port of the Mac for one minute** (P-SBX-11), to tell a blocked connection from an answered one | ends by itself |
| C9 | **The Mac is put to sleep for two minutes** (P-SBX-16). Anything running on it pauses — the Running Man worker and its runners included. Drain the Mac's offering first, or skip the row | — |

**This run does not**: change any setting of `sbx` if the owner already uses it (P-SBX-04 records the settings instead); touch Docker Desktop, any other container engine, any container, any sandbox not named `rmproof-…`; change a system setting; install anything else; use `sudo`.

**Stop and ask** if: `sbx ls` shows sandboxes before the run starts (they are the owner's: do not restart the daemon while they run); any command asks for a password; anything not named `rmproof-…` would be affected.

## What was tested

As reported by the operator; not verified by us.

| Item | Value (as reported) |
| --- | --- |
| Date(s) | 2026-12-29 |
| Carried out by | "the test bench" (a session with a shell on the Mac); the owner did the terms and the sign-in |
| Mac: chip and memory, macOS version | Apple M4 Max, 36 GB, macOS 27.2 (26B123) |
| `sbx` version | 0.57.0 |
| Was `sbx` already installed and in use? | No: not installed before. No preset existed; `deny-all` was set by the run |
| Container engine already on the Mac, and its memory limit | OrbStack, limited to 23.6 GiB |
| Scratch repository | `<owner-1>/<repo-1>` |

## Rows

Throughout: `M=RMPROOF-$(openssl rand -hex 8)` is a **marker**, random text that stands in for a secret. `S=rmproof-a`.

| Id | Do | Record | Pass rule | Actual (as reported by the operator; not verified by us) | Class | Status |
| --- | --- | --- | --- | --- | --- | --- |
| P-SBX-01 | **The owner** reads Docker's terms that apply to `sbx` (linked from the sign-in page and from Docker's legal pages) | For each of: (a) unattended use as a CI executor; (b) on more than one machine under one account; (c) for something that is not a coding agent — "allowed", "not allowed" or "unclear", and the title and date of the document read. No legal text is pasted beyond one sentence per answer | All three "allowed" by the owner's own judgement | The owner accepts all three uses "for now", until there are paying customers. Documents read: Docker Subscription Service Agreement and Platform Services terms, both dated 2026-12-09. **This is a standing condition on the method, not a clearance**: see spec.md "Standing constraint" | **Gate** | REPORTED PASSED — **conditional** · **REPORTED by the operator; not verified by us.** |
| P-SBX-02 | `brew trust docker/tap && brew install docker/tap/sbx`; `sbx version` | The version; what Homebrew installed (`brew list --cask sbx`) | 0.57.0 or later | 0.57.0; one cask, with bash, zsh and fish completions | Required | REPORTED PASSED · **REPORTED by the operator; not verified by us.** |
| P-SBX-03 | **The owner** signs in: `sbx login` | Which way (browser or token); nothing else | `sbx ls --json` then answers without asking for a sign-in | The owner ran `sbx login` (which way was not recorded); `sbx ls --json` returned `[]` | Required | REPORTED PASSED · **REPORTED by the operator; not verified by us.** |
| P-SBX-04 | `sbx policy ls --format json`; if no preset: `sbx policy init deny-all`, then list again. `sbx settings ls` | The preset; the count and names of default rules; the values of `ssh.agentForwardingEnabled`, `telemetry.disabled`, `skills.defaultMode` | Recorded. (If the owner already had a preset, it is left.) | No preset before; `deny-all` set. Three default rules: `default-fs-read-allow-all`, `default-fs-write-allow-all`, `default-deny-all`. **`ssh.agentForwardingEnabled` true**, `telemetry.disabled` false, `skills.defaultMode` readonly | Finding | REPORTED (recorded) · **REPORTED by the operator; not verified by us.** |
| P-SBX-05 | `sbx diagnose --format json` | Every check's `id` and result; which names a hypervisor; `ps -axo comm \| grep -i -e sbx -e sandbox -e krun -e vz` while a sandbox runs (after P-SBX-07) | Recorded | No failures once the preset was set; one warning (`host-processes`). `virtualization`: "supported", no hypervisor named. One `docker-docklet` process per sandbox | Finding (the mechanism) | REPORTED (recorded) · **REPORTED by the operator; not verified by us.** |
| P-SBX-06 | From a shell with **no terminal and no login keychain prompt** — `launchctl submit -l rmproof.ls -o /tmp/rmproof-ls.out -e /tmp/rmproof-ls.err -- /bin/sh -c 'sbx ls --json'`, wait 10 s, read both files, then `launchctl remove rmproof.ls` | Whether it listed, or what it asked for | Lists without a prompt | Listed without a prompt under launchd — **but only with the full path `/opt/homebrew/bin/sbx`; plain `sbx` was not found** | Required | REPORTED PASSED · **REPORTED by the operator; not verified by us.** |
| P-SBX-07 | `time sbx create --no-input --no-progress --name $S --cpus 2 --memory 4g --skills=off --page-size 4k shell` (no path). Then `time sbx exec --no-progress $S /bin/sh -c 'uname -sm; getconf PAGESIZE; nproc; grep MemTotal /proc/meminfo; id; cat /proc/sys/kernel/random/boot_id; docker info --format "{{.ID}} {{.ServerVersion}} {{.Architecture}}"; mount'` | Both times. Every line of output. On the Mac: `docker info --format "{{.ID}}"` of the Mac's own engine, if it has one | `Linux aarch64`; 2 processors; about 4 GiB; the engine id inside differs from the Mac's; the mount table shows **no path of the Mac's** | `Linux aarch64`; 4096-byte pages; 2 processors; 4020060 kB; uid 1000; own engine 29.10.2 with a different id. First create 15.5 s including the download; exec 0.24 s. No path of the Mac's mounted; one virtiofs share, `/etc/resolv.conf`. `mount` is missing in the image, so `/proc/mounts` was read | **Gate** (native, own engine, nothing mounted) | REPORTED PASSED · **REPORTED by the operator; not verified by us.** |
| P-SBX-08 | `printf '%s\n' "$M" \| sbx exec -i --no-progress $S /bin/bash -c 'IFS= read -r X && printf "%s" "$X" \| sha256sum'` and compare with `printf '%s' "$M" \| shasum -a 256` | Equal or not. Then the same with 4096 random base64 characters instead of `$M` (the size of a real configuration) | Both digests equal | Both digests equal (the marker, and 4096 characters). 08b not needed | **Gate** (with 08b) | REPORTED PASSED · **REPORTED by the operator; not verified by us.** |
| P-SBX-08b | Only if 08 failed: `X="$M" sbx exec -e X --no-progress $S /bin/sh -c 'printf "%s" "$X" \| sha256sum'`; and `ps -axo args \| grep -c "$M"` on the Mac during a `sleep 5` variant | Digest equal; the marker in no process's arguments | Equal, and count 0 | — | Gate, in place of 08 | not needed (08 passed, as reported) |
| P-SBX-09 | In `$S`: download the Actions runner for `linux-arm64` at the current version into `/home/agent/actions-runner` and check its published digest (`sbx policy allow network --sandbox $S github.com,release-assets.githubusercontent.com,objects.githubusercontent.com` first; record every name that had to be allowed, from `sbx policy log`). **The owner** puts a workflow in the scratch repository: one job, `runs-on: [self-hosted, rmproof]`, steps `uname -m`, `docker version`, a `docker build` of a two-line `FROM scratch` image made in the step, `docker run` of it. Then, on the Mac, in one pipeline whose middle is never printed: `gh api -X POST repos/<owner-1>/<repo-1>/actions/runners/generate-jitconfig -f name=rmproof-1 -F runner_group_id=1 -f 'labels[]=self-hosted' -f 'labels[]=rmproof' --jq .encoded_jit_config \| sbx exec -i --no-progress $S /bin/bash -c 'IFS= read -r ACTIONS_RUNNER_INPUT_JITCONFIG && export ACTIONS_RUNNER_INPUT_JITCONFIG && exec /home/agent/actions-runner/run.sh'` | That the runner connected and waited; the exit code of the pipeline when the job ended; the names allowed | The runner registers and takes the job; the pipeline exits 0 | On the second registration: connected, listened, took the job, exit 0. The first got "Forbidden" from a host not yet allowed. Hosts allowed in the end: see "Hosts allowed" below | **Gate** | REPORTED PASSED · **REPORTED by the operator; not verified by us.** |
| P-SBX-10 | Read the run of P-SBX-09 at GitHub | Each step's result; `uname -m`; that the build and the run passed with **no network rule beyond P-SBX-09's** | All steps pass | All steps passed on the second run. Its log was lost (log storage was still blocked), so `aarch64` comes from the third run | **Gate** | REPORTED PASSED · **REPORTED by the operator; not verified by us.** |
| P-SBX-11 | Make a second sandbox `rmproof-b` as in 07. In `$S`, with `try() { timeout 3 bash -c '</dev/tcp/$0/$1' "$1" "$2" 2>&1; echo "exit=$?"; }`: (1) **baseline** `try 192.0.2.1 9` — an address nothing answers on; (2) the Mac's own LAN address, ports 22 and 9; (3) the LAN's default gateway, ports 80 and 9; (4) `rmproof-b`'s address (from `ip -4 addr` inside it), port 9; (5) `host.docker.internal` 22; (6) control `github.com` 443; (7) a name not allowed, `example.com` 443. Then C8: on the Mac `nc -l <its LAN address> 47999` for one minute, and from `$S` `try <that address> 47999` | For each: the output and `exit=`. Whether the listener saw a connection. **What a blocked connection looks like**: silence, or an immediate refusal | (6) connects. The listener sees nothing. (2)–(5),(7): not connected. If the baseline (1) is itself a refusal, write that refusals here come from the tool and prove nothing, and judge (2)–(5) by the listener alone | **Every TCP connection by IP address appears to open in about 2 ms, even to 192.0.2.1, because sbx answers it. A plain connect test proves nothing.** The Mac's SSH (which greets), the LAN gateway's web page and a listener in `rmproof-b` returned no data. The Mac's listener heard only the control connection. Through the proxy, blocked hosts return 403. A name that is not allowed does not resolve. `github.com` worked both ways | Required + **Finding** (the baseline) | REPORTED PASSED, by listener and data · **REPORTED by the operator; not verified by us.** |
| P-SBX-12 | `sbx exec --no-progress $S /bin/sh -c 'setsid nohup sleep 600 >/dev/null 2>&1 & echo started'`; when it returns, `sbx exec --no-progress $S pgrep -f "sleep 600"`. Then `sbx ls --json` after 2 minutes with no session: is `$S` still running? Repeat with a sandbox started by `sbx run -d` | Whether the process survived the session; whether the sandbox stopped by itself; the same for the detached one | Recorded | `sbx create`: the sandbox stopped about 32 s after its last session **and killed its background process**. `sbx run -d`: the sandbox and the process were still running after 2 minutes idle. A process also survived `kill -9` of its `sbx exec` client | **Finding** (decides "a job survives a worker restart") | REPORTED (recorded) · **REPORTED by the operator; not verified by us.** |
| P-SBX-13 | Search for the marker of 08 (and 08b) everywhere `sbx` writes: `sbx daemon logs --tail 5000 \| grep -c "$M"`; `sbx events --json \| grep -c "$M"` (stop after 5 s); `sbx policy log \| grep -c "$M"`; `grep -rl "$M" ~/Library/Logs ~/Library/Application\ Support ~/.config/sbx ~/.local/state 2>/dev/null`; `log show --last 30m --predicate 'eventMessage CONTAINS "'$M'"' \| grep -c "$M"` | Each count; any path found (the path, not its content) | Every count 0, no path | Every count 0, no path. The wider Application Support search skipped binary files; the sbx folders were searched in full | **Gate** | REPORTED PASSED · **REPORTED by the operator; not verified by us.** |
| P-SBX-14 | Note the time of sign-in. **One week later**, without signing in again: `sbx ls --json` | Whether it answered or asked for a sign-in | Answers | Signed in by 2026-12-29 21:11Z, as reported | Finding | **LIVE VALIDATION PENDING** — read again on or after 2027-01-05 |
| P-SBX-15 | With no sandbox, one, then two running: `ps -axo rss,comm \| grep -i -e sbx -e sandbox` summed; `sbx df`; `vm_stat \| head -5`. Time `sbx rm --force rmproof-b` and a fresh `sbx create` three times | Memory per sandbox on the host; disk per sandbox and of the image cache; create and remove times (three each) | Recorded | Host memory: about 230 MB with no sandbox, 1006 MB with one, 1792 MB with two. Image 978 MB; a fresh sandbox a few MB, about 320 MB with the runner. Create 1.84, 1.83, 1.88 s; remove 0.30, 0.26, 0.27 s | Finding | REPORTED (recorded) · **REPORTED by the operator; not verified by us.** |
| P-SBX-16 | **Only with C9 agreed.** In `$S` start a counter: `sbx exec --no-progress $S /bin/sh -c 'i=0; while :; do i=$((i+1)); echo $i > /tmp/tick; sleep 1; done'` in one terminal. In another: `pmset sleepnow`; wake after two minutes | Whether the first command was still running after the wake or had ended, and with what; `sbx ls --json`; the value of `/tmp/tick` against the wall clock; whether `sbx` asked for a sign-in | Recorded | Not run. What sleep does to a running sandbox and its job is unknown | Finding | **BLOCKED** — the owner does not want the Mac put to sleep |
| P-SBX-17 | `sbx rm --force $S`; `sbx ls --json`; `sbx policy ls --format json` | That `$S` and its rules are gone; that nothing else changed | Gone; the lists otherwise as in P-SBX-04 | Sandboxes and their rules gone; policy as in P-SBX-04 | Required | REPORTED PASSED · **REPORTED by the operator; not verified by us.** |

## Reported beside the rows

All of this section is **as reported by the operator; not verified by us.**

**Hosts allowed for P-SBX-09** (per sandbox): `github.com`; `release-assets.githubusercontent.com` and `objects.githubusercontent.com`; under `actions.githubusercontent.com`: `pipelinesghubeus24`, `broker`, `run`, `token`, `results-receiver`, `run-actions-2-azure-eastus`; and `productionresultssa0` to `productionresultssa19` under `blob.core.windows.net` (number 4 was seen blocked; the rest were added before the third run).

**Changed from the checklist**: `DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1` was set for the runner, because the shell image has no ICU and the runner aborts without it. The workflow carried a 166-byte static program for the `FROM scratch` image.

**Surprises**:

1. **Exit 0 does not mean success.** The pipeline exited 0 when the runner was refused, and when a job failed. The result has to be read from GitHub.
2. **`sbx run -d` without a path mounts the current folder read-write.** It has to be given an empty folder.
3. **Blocked log storage loses the job's log, although the job still passes.**
4. **Files persist between jobs in one sandbox** (the third run failed because the second had left a directory behind): a fresh sandbox per job.
5. **Sandboxes contain a token-shaped `GH_TOKEN`.** It is a placeholder of the tool's, not the owner's token.

## Rows added by the design after the run — none has been run

The report raised questions the checklist did not ask. Each is needed before, or as the first task of, increment B.

| Id | Do | Record | Pass rule | Class | Status |
| --- | --- | --- | --- | --- | --- |
| P-SBX-18 | **The owner's SSH agent.** With `ssh.agentForwardingEnabled` as found (true) and an agent with a key loaded on the Mac: make a sandbox as B will (`run -d`, the `shell` agent, an empty folder) twice — once from a shell with `SSH_AUTH_SOCK` set, once with it removed from the client's environment (`env -u SSH_AUTH_SOCK …`). In each: `printenv SSH_AUTH_SOCK`; `ls -l "$SSH_AUTH_SOCK"`; `ssh-add -l`; `find / -xdev -type s 2>/dev/null`. Then **the owner** runs `sbx settings set ssh.agentForwardingEnabled false` and `sbx daemon restart` (C10 below) and all of it is repeated | For each of the four cases: whether a socket exists inside and whether `ssh-add -l` lists the owner's key | With the setting **false**: no socket, no key listed, in both cases. The cases with the setting true are recorded: they decide whether removing the variable from the client is a second line or none | **Gate** | **LIVE VALIDATION PENDING** |
| P-SBX-19 | **Stored credentials.** `sbx secret ls --global --json` and `sbx secret ls --json` (names only). In a sandbox: `printenv \| grep -i -e token -e key -e secret` (names and the first 8 characters only); with no secret stored, `curl -s -o /dev/null -w "%{http_code}" https://api.github.com/user` using the placeholder as it is | Whether any global secret exists; which placeholder variables a `shell` sandbox carries; the status code (401 expected: nothing was injected) | No global secret; 401. How the list tells a global secret from one scoped to a sandbox is recorded | **Gate** | **LIVE VALIDATION PENDING** |
| P-SBX-20 | **No folder at all.** `sbx create --name rmproof-c --skills=off shell` with no path, then `sbx run -d --name rmproof-c`; read `/proc/mounts` inside; wait 2 minutes idle; `sbx ls --json` | Whether it stays up detached, and whether any folder of the Mac's is mounted | Stays up; nothing mounted but `/etc/resolv.conf` | Finding (if it passes, the empty folder of the contract is dropped) | **LIVE VALIDATION PENDING** |
| P-SBX-21 | **Wildcards.** `sbx policy allow network --sandbox <name>` with `*.actions.githubusercontent.com`, then with `productionresultssa*.blob.core.windows.net`; `sbx policy check network` for one name each | Whether each form is accepted and matches | The first is accepted and matches `broker.` and `results-receiver.`; the second is recorded | Required + Finding | **LIVE VALIDATION PENDING** |
| P-SBX-22 | **A prepared image.** In a sandbox, put the runner under `/home/agent/actions-runner`; `sbx template save`; make a new sandbox from it with `--pull never`; time it; run a job with only the default allow list of the contract | Create time from the saved template; that no download host was needed; the job's log present at GitHub | Under 5 s; the job passes **and its log is there** | Required | **LIVE VALIDATION PENDING** |
| P-SBX-23 | **The probe by data**, as contracts/launch-method.md §5 defines it: a listener on 127.0.0.1 and one on the Mac's LAN address; from a probe sandbox, `curl` with a nonce to the LAN address (must not arrive), to `host.docker.internal` before any rule (must not arrive), then with `localhost:<port>` allowed for that sandbox only (must arrive); a second sandbox with a listener inside (must not arrive) | Which nonces arrived | Only the control | **Gate** (the measurement the dashboard will show) | **LIVE VALIDATION PENDING** |

Additional change these rows make, to be agreed first: **C10** — `ssh.agentForwardingEnabled` set to false and the daemon restarted, by the owner. It stops sandboxes from using the owner's SSH agent for Git and commit signing, for every sandbox on that account, until set back.

**Still unproven after all rows**: how long a sign-in lasts (P-SBX-14); sleep (P-SBX-16, blocked); a real job surviving a real worker's restart; separation between two jobs running at once under load; anything on a Linux host.

## Cleanup — run it whatever happened

1. `sbx ls --json` — for each name beginning `rmproof-` and **only** those: `sbx rm --force <name>`.
2. `launchctl remove rmproof.ls 2>/dev/null; rm -f /tmp/rmproof-*`.
3. If this run set the preset (C3) and the owner wants it undone: the owner runs `sbx policy reset`. Otherwise leave it.
4. If the owner wants `sbx` gone: `sbx logout --yes`, `brew uninstall --cask docker/tap/sbx`, `brew untap docker/tap`. Otherwise leave it installed and signed in for increment B.
5. The owner deletes the scratch repository, or its workflow.
6. Record: `sbx ls --json` shows nothing named `rmproof-`; the Mac's own containers and engine are as they were (`docker ps` before and after, counts only).

## Verdict

As reported by the operator; not verified by us.

| Question | Answer (as reported) |
| --- | --- |
| Every gate row passed? | Yes |
| The channel for the one-job configuration | Standard input |
| Does a job survive a worker restart? | Likely with `sbx run -d`; not tested with a real worker or a real job |
| What a blocked connection looks like, and so how separation is to be measured | sbx answers every TCP connection itself: measure by data or a listener, never by connecting |
| Sizes and times to put in the guide | About 0.8 GB of host memory per idle sandbox; image 978 MB; create about 1.85 s, remove about 0.3 s |
| Build the method? | Yes, on this evidence, subject to row 14 and the untested sleep case |

**The design's own reading of that verdict**: build, with three additions the report does not cover and the design now requires first — P-SBX-18 (the owner's SSH agent, forwarded by default), P-SBX-19 (stored credentials injected by the tool's proxy) and P-SBX-23 (the probe by data). And one condition the report states and the design keeps in the owner's words: the terms are accepted "for now", until there are paying customers.
