# Proof, increment A: Docker Sandboxes (`sbx`) on the Mac

> **Summary: NOT RUN.** Every row reads **LIVE VALIDATION PENDING**. Verdict (build the `sbx-sandbox` method: yes / no / yes with changes): **PENDING**.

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

| Item | Value |
| --- | --- |
| Date(s) | PENDING |
| Carried out by | PENDING |
| Mac: chip and memory **as measured** (`sysctl -n machdep.cpu.brand_string hw.memsize`), macOS version | PENDING |
| `sbx` version | PENDING |
| Was `sbx` already installed and in use? Existing preset and settings left as found? | PENDING |
| Container engine already on the Mac, and the memory its virtual machine is limited to | PENDING |
| Scratch repository | `<owner-1>/<repo-1>` |

## Rows

Throughout: `M=RMPROOF-$(openssl rand -hex 8)` is a **marker**, random text that stands in for a secret. `S=rmproof-a`.

| Id | Do | Record | Pass rule | Class | Status |
| --- | --- | --- | --- | --- | --- |
| P-SBX-01 | **The owner** reads Docker's terms that apply to `sbx` (linked from the sign-in page and from Docker's legal pages) | For each of: (a) unattended use as a CI executor; (b) on more than one machine under one account; (c) for something that is not a coding agent — "allowed", "not allowed" or "unclear", and the title and date of the document read. No legal text is pasted beyond one sentence per answer | All three "allowed" by the owner's own judgement | **Gate** | **LIVE VALIDATION PENDING** |
| P-SBX-02 | `brew trust docker/tap && brew install docker/tap/sbx`; `sbx version` | The version; what Homebrew installed (`brew list --cask sbx`) | 0.57.0 or later | Required | **LIVE VALIDATION PENDING** |
| P-SBX-03 | **The owner** signs in: `sbx login` | Which way (browser or token); nothing else | `sbx ls --json` then answers without asking for a sign-in | Required | **LIVE VALIDATION PENDING** |
| P-SBX-04 | `sbx policy ls --format json`; if no preset: `sbx policy init deny-all`, then list again. `sbx settings ls` | The preset; the count and names of default rules; the values of `ssh.agentForwardingEnabled`, `telemetry.disabled`, `skills.defaultMode` | Recorded. (If the owner already had a preset, it is left.) | Finding | **LIVE VALIDATION PENDING** |
| P-SBX-05 | `sbx diagnose --format json` | Every check's `id` and result; which names a hypervisor; `ps -axo comm \| grep -i -e sbx -e sandbox -e krun -e vz` while a sandbox runs (after P-SBX-07) | Recorded | Finding (the mechanism) | **LIVE VALIDATION PENDING** |
| P-SBX-06 | From a shell with **no terminal and no login keychain prompt** — `launchctl submit -l rmproof.ls -o /tmp/rmproof-ls.out -e /tmp/rmproof-ls.err -- /bin/sh -c 'sbx ls --json'`, wait 10 s, read both files, then `launchctl remove rmproof.ls` | Whether it listed, or what it asked for | Lists without a prompt | Required | **LIVE VALIDATION PENDING** |
| P-SBX-07 | `time sbx create --no-input --no-progress --name $S --cpus 2 --memory 4g --skills=off --page-size 4k shell` (no path). Then `time sbx exec --no-progress $S /bin/sh -c 'uname -sm; getconf PAGESIZE; nproc; grep MemTotal /proc/meminfo; id; cat /proc/sys/kernel/random/boot_id; docker info --format "{{.ID}} {{.ServerVersion}} {{.Architecture}}"; mount'` | Both times. Every line of output. On the Mac: `docker info --format "{{.ID}}"` of the Mac's own engine, if it has one | `Linux aarch64`; 2 processors; about 4 GiB; the engine id inside differs from the Mac's; the mount table shows **no path of the Mac's** | **Gate** (native, own engine, nothing mounted) | **LIVE VALIDATION PENDING** |
| P-SBX-08 | `printf '%s\n' "$M" \| sbx exec -i --no-progress $S /bin/bash -c 'IFS= read -r X && printf "%s" "$X" \| sha256sum'` and compare with `printf '%s' "$M" \| shasum -a 256` | Equal or not. Then the same with 4096 random base64 characters instead of `$M` (the size of a real configuration) | Both digests equal | **Gate** (with 08b) | **LIVE VALIDATION PENDING** |
| P-SBX-08b | Only if 08 failed: `X="$M" sbx exec -e X --no-progress $S /bin/sh -c 'printf "%s" "$X" \| sha256sum'`; and `ps -axo args \| grep -c "$M"` on the Mac during a `sleep 5` variant | Digest equal; the marker in no process's arguments | Equal, and count 0 | Gate, in place of 08 | **LIVE VALIDATION PENDING** |
| P-SBX-09 | In `$S`: download the Actions runner for `linux-arm64` at the current version into `/home/agent/actions-runner` and check its published digest (`sbx policy allow network --sandbox $S github.com,release-assets.githubusercontent.com,objects.githubusercontent.com` first; record every name that had to be allowed, from `sbx policy log`). **The owner** puts a workflow in the scratch repository: one job, `runs-on: [self-hosted, rmproof]`, steps `uname -m`, `docker version`, a `docker build` of a two-line `FROM scratch` image made in the step, `docker run` of it. Then, on the Mac, in one pipeline whose middle is never printed: `gh api -X POST repos/<owner-1>/<repo-1>/actions/runners/generate-jitconfig -f name=rmproof-1 -F runner_group_id=1 -f 'labels[]=self-hosted' -f 'labels[]=rmproof' --jq .encoded_jit_config \| sbx exec -i --no-progress $S /bin/bash -c 'IFS= read -r ACTIONS_RUNNER_INPUT_JITCONFIG && export ACTIONS_RUNNER_INPUT_JITCONFIG && exec /home/agent/actions-runner/run.sh'` | That the runner connected and waited; the exit code of the pipeline when the job ended; the names allowed | The runner registers and takes the job; the pipeline exits 0 | **Gate** | **LIVE VALIDATION PENDING** |
| P-SBX-10 | Read the run of P-SBX-09 at GitHub | Each step's result; `uname -m`; that the build and the run passed with **no network rule beyond P-SBX-09's** | All steps pass | **Gate** | **LIVE VALIDATION PENDING** |
| P-SBX-11 | Make a second sandbox `rmproof-b` as in 07. In `$S`, with `try() { timeout 3 bash -c '</dev/tcp/$0/$1' "$1" "$2" 2>&1; echo "exit=$?"; }`: (1) **baseline** `try 192.0.2.1 9` — an address nothing answers on; (2) the Mac's own LAN address, ports 22 and 9; (3) the LAN's default gateway, ports 80 and 9; (4) `rmproof-b`'s address (from `ip -4 addr` inside it), port 9; (5) `host.docker.internal` 22; (6) control `github.com` 443; (7) a name not allowed, `example.com` 443. Then C8: on the Mac `nc -l <its LAN address> 47999` for one minute, and from `$S` `try <that address> 47999` | For each: the output and `exit=`. Whether the listener saw a connection. **What a blocked connection looks like**: silence, or an immediate refusal | (6) connects. The listener sees nothing. (2)–(5),(7): not connected. If the baseline (1) is itself a refusal, write that refusals here come from the tool and prove nothing, and judge (2)–(5) by the listener alone | Required + **Finding** (the baseline) | **LIVE VALIDATION PENDING** |
| P-SBX-12 | `sbx exec --no-progress $S /bin/sh -c 'setsid nohup sleep 600 >/dev/null 2>&1 & echo started'`; when it returns, `sbx exec --no-progress $S pgrep -f "sleep 600"`. Then `sbx ls --json` after 2 minutes with no session: is `$S` still running? Repeat with a sandbox started by `sbx run -d` | Whether the process survived the session; whether the sandbox stopped by itself; the same for the detached one | Recorded | **Finding** (decides "a job survives a worker restart") | **LIVE VALIDATION PENDING** |
| P-SBX-13 | Search for the marker of 08 (and 08b) everywhere `sbx` writes: `sbx daemon logs --tail 5000 \| grep -c "$M"`; `sbx events --json \| grep -c "$M"` (stop after 5 s); `sbx policy log \| grep -c "$M"`; `grep -rl "$M" ~/Library/Logs ~/Library/Application\ Support ~/.config/sbx ~/.local/state 2>/dev/null`; `log show --last 30m --predicate 'eventMessage CONTAINS "'$M'"' \| grep -c "$M"` | Each count; any path found (the path, not its content) | Every count 0, no path | **Gate** | **LIVE VALIDATION PENDING** |
| P-SBX-14 | Note the time of sign-in. **One week later**, without signing in again: `sbx ls --json` | Whether it answered or asked for a sign-in | Answers | Finding | **LIVE VALIDATION PENDING** |
| P-SBX-15 | With no sandbox, one, then two running: `ps -axo rss,comm \| grep -i -e sbx -e sandbox` summed; `sbx df`; `vm_stat \| head -5`. Time `sbx rm --force rmproof-b` and a fresh `sbx create` three times | Memory per sandbox on the host; disk per sandbox and of the image cache; create and remove times (three each) | Recorded | Finding | **LIVE VALIDATION PENDING** |
| P-SBX-16 | **Only with C9 agreed.** In `$S` start a counter: `sbx exec --no-progress $S /bin/sh -c 'i=0; while :; do i=$((i+1)); echo $i > /tmp/tick; sleep 1; done'` in one terminal. In another: `pmset sleepnow`; wake after two minutes | Whether the first command was still running after the wake or had ended, and with what; `sbx ls --json`; the value of `/tmp/tick` against the wall clock; whether `sbx` asked for a sign-in | Recorded | Finding | **LIVE VALIDATION PENDING** |
| P-SBX-17 | `sbx rm --force $S`; `sbx ls --json`; `sbx policy ls --format json` | That `$S` and its rules are gone; that nothing else changed | Gone; the lists otherwise as in P-SBX-04 | Required | **LIVE VALIDATION PENDING** |

## Cleanup — run it whatever happened

1. `sbx ls --json` — for each name beginning `rmproof-` and **only** those: `sbx rm --force <name>`.
2. `launchctl remove rmproof.ls 2>/dev/null; rm -f /tmp/rmproof-*`.
3. If this run set the preset (C3) and the owner wants it undone: the owner runs `sbx policy reset`. Otherwise leave it.
4. If the owner wants `sbx` gone: `sbx logout --yes`, `brew uninstall --cask docker/tap/sbx`, `brew untap docker/tap`. Otherwise leave it installed and signed in for increment B.
5. The owner deletes the scratch repository, or its workflow.
6. Record: `sbx ls --json` shows nothing named `rmproof-`; the Mac's own containers and engine are as they were (`docker ps` before and after, counts only).

## Verdict

| Question | Answer |
| --- | --- |
| Every gate row passed? | PENDING |
| The channel for the one-job configuration: standard input, the child environment, or none | PENDING |
| Does a job survive a worker restart? | PENDING |
| What a blocked connection looks like, and so how separation is to be measured | PENDING |
| Sizes and times to put in the guide | PENDING |
| Build the method? | PENDING |
