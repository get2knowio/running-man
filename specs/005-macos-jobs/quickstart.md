# Validation Guide: macOS Jobs — One More Offering of a Host

> **Revised on 2026-12-29 onto hosts and offerings.** Section A was carried out on the owner's Mac on 2026-12-29 and is recorded as reported in [evidence/tart-evaluation.md](./evidence/tart-evaluation.md); the checklist is kept as it was run. A-16 and A-17 were added afterwards, run, and reported. Xcode has since been put out of scope: the image is `macos-tahoe-base`, and the steps that mention Xcode are not needed again. Sections B and C need the feature built.

## A. The evaluation on the Mac (about 2½ to 3½ hours, most of it one download)

**Who**: the Mac's owner, at the Mac, logged in. **Needs**: an Apple Silicon Mac, about 80 GB of free disk, Homebrew, a network that can pull ~25 GB. **Changes on the Mac**: installs Tart (A-01) and, in A-12, Softnet; pulls one image; everything made here is removed in A-14. No Running Man code is involved and no runner is registered, except in A-10, which registers one throwaway runner in a repository of the owner's choice and removes it.

**Record every answer** in [evidence/tart-evaluation.md](./evidence/tart-evaluation.md) under the same number: the command, its output with host names, user names, serial numbers and addresses replaced, and the date. A step that cannot be done is recorded as "could not be measured, because …". **Blocking** steps decide GO or NO-GO.

Set once: `export IMG=ghcr.io/cirruslabs/macos-sequoia-xcode:latest; export BASE=rm-eval-base; export VM=rm-eval-1`. Choose the image for the macOS the Mac itself runs or older.

| # | Do | Record | Time |
| --- | --- | --- | --- |
| A-01 **blocking** | `sw_vers; uname -m; sysctl -n hw.memsize hw.ncpu machdep.cpu.brand_string; df -h ~; brew install openai/tools/tart` | macOS version and build; `arm64`; memory; cores; chip; free disk | 5 min |
| A-02 | `tart --version; brew info openai/tools/tart \| head -5; find "$(brew --prefix)"/Cellar/tart* -iname 'LICENSE*' -exec head -12 {} \;` | the version; the licence name and copyright line **as shipped with that version** | 2 min |
| A-03 **blocking** | Read the whole licence found in A-02, and the licence shown by macOS in the guest at first use of Xcode if any. Answer in writing, with your name and the date: *Is lending runners to my own repositories with Running Man a permitted use of Tart for me? Do I accept the licences of what the image contains?* | the two answers, the name, the date | 15 min |
| A-04 **blocking** | (a) Open `https://www.apple.com/legal/sla/`, the agreement for the Mac's macOS version; find the paragraph on virtualisation ("virtual operating system environments"); copy the sentence that gives the number of instances and the permitted purposes. (b) After A-05: `tart clone $BASE rm-eval-2; tart clone $BASE rm-eval-3`; run all three with `tart run --no-graphics <name> &`, one after another, ten seconds apart | the sentence, the document's title and date; how many guests ran; the exact error of the one that did not | 15 min |
| A-05 **blocking** | `time tart clone $IMG $BASE; du -sh ~/.tart/vms/$BASE ~/.tart/cache; tart get $BASE --format json` | pull time; sizes on disk; the image's CPUs, memory, disk, system | 30–90 min |
| A-06 **blocking** | `tart clone $BASE $VM; tart run --no-graphics --no-audio --no-clipboard $VM &` then, when it answers: `tart exec $VM sw_vers; tart exec $VM uname -sm; tart exec $VM sysctl -n hw.optional.arm64 sysctl.proc_translated kern.hv_vmm_present; tart exec $VM /bin/bash -c 'ls ~/actions-runner \| head; cat ~/actions-runner/.runner 2>/dev/null; file ~/actions-runner/bin/Runner.Listener; xcodebuild -version; mount \| grep -c virtiofs; pgrep -fl tart-guest-agent'`; and on the Mac `ioreg -rd1 -c IOPlatformExpertDevice \| grep -c IOPlatformUUID` and the same inside the guest, comparing the two UUIDs yourself (record only "same" or "different") | each output; whether the runner is there and its version; the `file` line (must say arm64 only); Xcode's version; `0` shares; the agent's process; "different" | 10 min |
| A-07 | With the guest of A-06 deleted (`tart stop $VM; tart delete $VM`): `time tart clone $BASE $VM`, then `time (tart run --no-graphics $VM & until tart exec $VM true 2>/dev/null; do sleep 1; done)`. Three times. Then once with `tart clone --stacked` if the version has it | clone time ×3; time to an answering agent ×3; the same for a stacked clone | 15 min |
| A-08 | Before and after one clone-run-delete cycle: `du -sh ~/.tart/vms ~/.tart/cache; tart list; ls ~/.tart/vms`. Then `env \| grep -i tart; tart clone --help \| grep -i prune` | disk used by one guest while it exists; that nothing is left after delete; that the pulled image is still listed; the pruning options that exist | 5 min |
| A-09 | With one guest running idle, then running `xcodebuild -version` in a loop for a minute: Activity Monitor → Memory, or `ps -axo rss,comm \| grep -i virtualization \| sort -n \| tail -3; memory_pressure \| tail -3`. If Docker runs on this Mac: `docker info --format '{{.MemTotal}}'` | resident memory of an idle and of a working guest; the memory pressure line; Docker's total | 10 min |
| A-10 **blocking** | Delivery. (a) `printf 'line-one-%s\n' "$(head -c 3000 /dev/urandom \| base64 \| tr -d '\n')" > /tmp/rm-eval-in; shasum -a 256 /tmp/rm-eval-in; tart exec -i $VM /bin/bash -c 'IFS= read -r x; printf "%s\n" "$x" \| shasum -a 256' < /tmp/rm-eval-in` (b) `log show --last 5m --predicate 'process CONTAINS "tart"' \| grep -c line-one; grep -rl line-one ~/.tart 2>/dev/null \| wc -l; tart exec $VM /bin/bash -c 'grep -rl line-one /var/log ~/Library/Logs 2>/dev/null \| wc -l'; rm /tmp/rm-eval-in` (c) Optional, with a repository of yours: get a one-job configuration with `gh api -X POST repos/<owner>/<repo>/actions/runners/generate-jitconfig -f name=rm-eval -F runner_group_id=1 -f 'labels[]=self-hosted' -f 'labels[]=rm-eval' --jq .encoded_jit_config \| tart exec -i $VM /bin/bash -c 'IFS= read -r ACTIONS_RUNNER_INPUT_JITCONFIG; export ACTIONS_RUNNER_INPUT_JITCONFIG; cd ~/actions-runner && exec ./run.sh'` — it must say it is listening; stop it with Ctrl-C and confirm the runner is gone from the repository's settings | the two hashes (must be equal); the three counts (must be 0); for (c) the line that says it listens — **never the configuration itself** | 15 min |
| A-11 | Sleep. With a guest running `tart exec $VM /bin/bash -c 'while true; do date; sleep 5; done' > /tmp/rm-eval-sleep.log &`: `pmset sleepnow`, wait three minutes, wake the Mac | whether the guest still runs; the gap in the dates; whether `tart exec` still answers; the guest's clock against the Mac's | 10 min |
| A-12 **blocking** | Reach. On the Mac: `python3 -m http.server 8765 --bind 0.0.0.0 &`. In the guest (default network): `GW=$(netstat -nr \| awk '/default/{print $2; exit}'); curl -m 5 -s -o /dev/null -w '%{http_code}\n' http://$GW:8765/; curl -m 5 -sI https://github.com \| head -1`. Then install Softnet as Tart's documentation for your version says (it asks for your password once: record exactly what it asks to change), restart the guest with `--net-softnet`, and repeat both `curl`s; if the first still answers `200`, repeat with `--net-softnet-block=$GW/32` added. With two guests running: from one, `ping -c 2 <the other's tart ip>` and `nc -z -G 3 <it> 22`. Finally a device on your home network: `nc -z -G 3 <its address> <an open port>` | for each of the three networks: can the guest reach the Mac's service (must end as "no"), GitHub (must be "yes"), the other guest, the device; what Softnet's setup changed | 30 min |
| A-13 | Survival. Start a guest with `nohup tart run --no-graphics $VM >/dev/null 2>&1 &` from a terminal, start the loop of A-11 inside with `tart exec`, close the terminal, open another | whether the guest and the loop survived the terminal; whether the `tart exec` child survived (it should not: record what the loop inside did) | 5 min |
| A-14 | Clean up: `for v in rm-eval-1 rm-eval-2 rm-eval-3; do tart stop $v 2>/dev/null; tart delete $v 2>/dev/null; done; tart list; kill %1 2>/dev/null`. Keep `$BASE` if the decision is GO (rename later), else `tart delete $BASE` | `tart list` at the end | 2 min |
| A-15 **blocking** | The decision | **GO** or **NO-GO**, your name, the date; for GO: the supported versions (macOS host, Tart, image), the ceiling from A-04, the launch ticket from A-07, the reserve from A-09, the network flags from A-12 | 5 min |

NO-GO when: A-03 is answered no; A-04 finds no permission or a ceiling of 0; A-06 shows a guest that is not native arm64 macOS or has no agent; A-10's hashes differ or any count is not 0 (then the fallback channel is evaluated before deciding); A-12 ends with the Mac's service reachable under every option (then the owner decides as [research R11](./research.md) says).

### A-16 and A-17 — sent to the operator after the report; **run and reported**

| # | Do | Record |
| --- | --- | --- |
| A-16 **blocking** | A real job with the runner **detached inside the guest**, the guest on `--net-softnet --net-softnet-block=@host` with a public DNS server set. A launcher run with `tart exec -i` reads one line (the one-job configuration) from standard input, starts the runner detached and returns. Try (a) `nohup` in its own session; (b) a per-user launchd job. Then end the `tart exec` client and dispatch a small workflow to the runner. Also: how the Mac learns the runner ended — (i) polling for `Runner.Listener` with `tart exec`; (ii) the guest shutting itself down when the runner exits | for (a) and (b): did the runner outlive the client, take the job, finish it; is the configuration in any file, job definition, argument list or log in the guest (must be none); for (i) and (ii): how soon after the job's end the Mac knew; what `tart list` showed |
| A-17 **blocking** | A worker restart, with a throwaway launchd agent as the parent of `tart run` and a job running in the guest: (1) plain child, then `launchctl kickstart -k`; (2) the same with `AbandonProcessGroup`; (3) `tart run` in its own session and process group; (4) `bootout` then `bootstrap`; (5) `tart run` as its own transient launchd job | for each: did the guest survive, did the job finish, what was left registered with launchd |

## B. Automated (after the build)

```sh
bun tsc --noEmit
bun test
bun run build:worker
bun scripts/lifecycle-vectors.ts --check
bun scripts/scan-evidence.ts specs/*/evidence
cd frontend && bun run build && bun run lint && bun run test
```

## C. Live acceptance on the Mac (after the build)

| # | Do | Expect |
| --- | --- | --- |
| C-01 | Update the worker; `running-man-worker check --probe` | the macOS offering listed with the tool, Softnet, the image, the session, free disk, the memory sum; the probe: GitHub resolved and reached, the word did **not** arrive. Then once with a guest started by hand on the default network and the same probe script: the word **does** arrive (the probe can tell) |
| C-02 | The host's card | a second kind, "macOS ARM64 in a virtual machine", not started; Linux as before |
| C-03 | Start, 1 | an idle runner with the labels of FR-010 within SC-003's time; counts agree |
| C-04 | Dispatch the macOS proof workflow | SC-001 |
| C-05 | Dispatch the Linux proof workflow, unchanged | SC-002 |
| C-06 | Ask for more than the ceiling; more than the host's maximum across both kinds | both refused with the numbers |
| C-07 | Isolation workflow: write, then check | SC-007 |
| C-08 | Make `running-man-lookalike` by hand; Drain; Resume; restart the worker | it and the image untouched (SC-010) |
| C-09 | Rename the image away; dispatch a macOS job | SC-009; then restore and Retry |
| C-10 | Drain macOS only; dispatch a Linux job. Then the reverse | SC-004 |
| C-11 | Sleep with an idle runner; sleep during a job | counts agree within three minutes of waking; an interrupted job is recorded, never re-run |
| C-12 | Stop the worker during a start | no guest left, no registration |
| C-13 | Lower the Mac's maximum to 1 with both kinds started; raise it | issue #59's rule: the kind changed last gives way |
| C-14 | Search logs, process lists sampled during a start, evidence | SC-008 |
| C-16 | Restart the worker (`launchctl kickstart -k`) while a job runs in a guest **the worker itself started** | the same `tart run` process goes on (its parent is 1); the job finishes green; the worker finds the guest again by name, waits for it, deletes it. This proves the worker's own detached start, which A-17 showed only with the evaluation's means |
| C-17 | A job that fails, and a job that is cancelled | recorded as GitHub says; no outcome was taken from an exit status |
| C-15 | A workflow that names only the host's label, with both kinds idle | it runs on either; the documentation's warning is accurate |
