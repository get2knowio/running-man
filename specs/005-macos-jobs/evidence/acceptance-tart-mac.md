# By-hand checklist: macOS guests with the built worker, on the owner's Mac

> **Every row below reads LIVE VALIDATION PENDING. Nothing here has been run on a Mac.** The `tart-vm` method was built on 2026-12-30 and is tested only against a scripted stand-in for `tart`. This list is for the Mac's owner to carry out by hand with the built Apple Silicon worker (`running-man-worker-darwin-arm64`). A row changes to a date only with the saved, redacted evidence named beside it ([README.md](./README.md) section 3); nobody but the person who ran it may change it.
>
> **No step puts the Mac to sleep, and none may be added that does.** What sleep does to a guest stays unmeasured (A-11). No step asks you to turn off, weaken or reconfigure a protection of macOS; where a protection stops a step, record that and stop.
>
> Save nothing that names a person, an organisation, a host or an address. Never save a one-job configuration; `bun scripts/scan-evidence.ts specs/*/evidence` must stay clean.

Before starting: the Mac is paired and serves Linux jobs as before; Tart and Softnet are installed **by you** (the worker installs neither and never uses `sudo`); the image `running-man-macos` is prepared with a public DNS server set in it ([docs/macos-jobs.md](../../../docs/macos-jobs.md)). Record: macOS version, `tart --version`, Softnet's version, the worker's version, the Mac's memory and the container engine's memory limit.

## 1. Turning it on

| Id | Do | Expect | Status | Evidence file |
| --- | --- | --- | --- | --- |
| T-01 | `running-man-worker macos status` before anything else | "not turned on"; the worker has run no `tart` | **LIVE VALIDATION PENDING** | — |
| T-02 | `running-man-worker macos enable` in your own shell | the permitted-use text and the Softnet note are shown first; the absolute paths of `tart` and of Softnet's directory, the image and its fingerprint are recorded; it says it is held until acknowledged; nothing was installed, no password was asked for | **LIVE VALIDATION PENDING** | `enable.txt` |
| T-03 | Restart the worker's service; open the Mac's card | a second kind, "macOS ARM64 in a virtual machine", held: not acknowledged, with the command; the Linux kind exactly as before; the host's "Last check" is still that of its containers | **LIVE VALIDATION PENDING** | screenshot |
| T-04 | `running-man-worker macos enable --acknowledge-own-use`; restart the service | held: the maximum of this kind is 0, with the `limit --offering` command | **LIVE VALIDATION PENDING** | — |
| T-05 | `running-man-worker limit --offering macos/arm64/tart-vm 3` | refused: 2 at most | **LIVE VALIDATION PENDING** | — |
| T-06 | `running-man-worker limit --offering macos/arm64/tart-vm 2` | accepted; the running worker picks it up; the card says "at most 2" | **LIVE VALIDATION PENDING** | — |

## 2. The Mac blocked for guests, proved by the worker's own probe

| Id | Do | Expect | Status | Evidence file |
| --- | --- | --- | --- | --- |
| T-09 | **Before T-10, the owner's decision.** The test starts a test guest (a fresh clone of your image, with no job and nothing of the Mac's) twice WITHOUT the block, as the control. It does so only after `--acknowledge-own-use`. If you do not accept that, do not run T-10 and say so: the kind then stays held as "not measured" | your yes or no, in your words | **AWAITING THE OWNER** | — |
| T-10 | `running-man-worker macos status --probe` (takes three starts of the test guest: allow five minutes) | a test guest is made and removed; the guest measured as macOS, ARM64, native, a virtual machine, not the Mac's identity, no share, the runner ARM64; `github.com` resolves and answers; **the control without the block arrived before and after, and the word sent with the block did not**: "not reached, proved by data (the control arrived before and after)"; a second line for the Mac's own addresses on its network, "not reached" or "not measured"; exit 0. `tart list` sampled during it shows the test guest started three times, the middle one with `--net-softnet-block=@host` (`ps`) | **LIVE VALIDATION PENDING** | `probe.txt` |
| T-11 | If T-10 says the control did **not** arrive | the kind stays held as "not measured". Record what the output says and **stop here**: do not change the Mac's firewall or any other protection to make it pass. This is then an open finding for the project, not for you to work around | **LIVE VALIDATION PENDING** | `probe.txt` |
| T-12 | After T-10, `tart list` | only your image and your own machines: no test guest, no clone left | **LIVE VALIDATION PENDING** | — |
| T-12a | `running-man-worker macos status` (no `--probe`) right after | it says that it made no test of the block and that the running worker makes its own; no test guest appears in `tart list`; exit 0 | **LIVE VALIDATION PENDING** | `status.txt` |
| T-12b | Restart the worker's service and watch the card | held as "not measured — no test has been made since the worker started" until the worker's first test is done (three starts of a test guest), then free, with nobody typing anything. Time it | **LIVE VALIDATION PENDING** | — |
| T-12c | Leave the Mac serving for 70 minutes with macOS started and idle; read the card's "Tested at" line twice | the time moves on about every 30 minutes; the kind is never held for age meanwhile | **LIVE VALIDATION PENDING** | screenshots |
| T-13 | The card after the next check | not held; the measured lines show Tart's version, the image, the guest's macOS and runner versions, the memory sum, **the Mac's free disk where Tart keeps guests, with what the guests allowed need**, the proof, the line for the Mac's own addresses, and when it was tested | **LIVE VALIDATION PENDING** | screenshot |

## 3. Each hold shown, and cleared

Each row: make the condition, wait for the card (a few minutes at most) or run `macos status`, see the hold with its command, undo it, see it cleared without anything else being typed unless the row says so.

| Id | Do | Expect | Status | Evidence file |
| --- | --- | --- | --- | --- |
| T-20 | `running-man-worker macos enable --softnet <a directory without softnet>` (Softnet itself is not moved or removed) | refused, nothing recorded, the earlier settings stand | **LIVE VALIDATION PENDING** | — |
| T-21 | `tart rename running-man-macos rm-held-aside`; then rename it back | held: image missing, and no other image is substituted; cleared after the rename back (same fingerprint) | **LIVE VALIDATION PENDING** | — |
| T-22 | Start the image once by hand and shut it down again (its disk changes) | held: not the image that was pinned; cleared by `running-man-worker macos enable`, which says the fingerprint it replaced. **This row also shows whether the worker's fingerprint of an image is stable across a plain restart of the worker and the Mac's normal use: record if the kind became held without the image being touched** | **LIVE VALIDATION PENDING** | — |
| T-23 | Remove the DNS servers from a copy of the image and `macos enable --image <that copy>`; `macos status --probe` | held: a test guest could not resolve `github.com`; cleared by enabling the prepared image again | **LIVE VALIDATION PENDING** | — |
| T-24 | Raise the container engine's memory limit until the sum no longer fits (or read the sum if it already does not) | held: memory, with the sum in the reported figures' form; cleared by lowering it. Record the sum shown against what the Mac and the engine really have | **LIVE VALIDATION PENDING** | — |
| T-25 | `running-man-worker limit --offering macos/arm64/tart-vm 0`, then back to 2 | held: maximum 0; cleared | **LIVE VALIDATION PENDING** | — |
| T-26 | Only if it happens by itself: free disk under 20 GB a guest | held: disk. Do not fill the disk on purpose | **LIVE VALIDATION PENDING** | — |

## 4. Jobs

| Id | Do | Expect | Status | Evidence file |
| --- | --- | --- | --- | --- |
| T-30 | On the card, Start macOS with 1 | a guest `running-man-<runner id>` in `tart list`; an idle runner with `self-hosted, macOS, ARM64, tart-vm` and the host's label; time from Start to idle recorded | **LIVE VALIDATION PENDING** | — |
| T-31 | A workflow with `runs-on: [self-hosted, macOS, ARM64]` that prints `sw_vers` and `uname -m` | green; ran in the guest; afterwards the guest is gone from `tart list`, the runner is recorded finished with the job's conclusion, and a fresh guest replaces it | **LIVE VALIDATION PENDING** | `macos-job.json` |
| T-32 | The Linux proof workflow, unchanged, while a macOS runner is idle | green in a container, as before | **LIVE VALIDATION PENDING** | — |
| T-33 | Set macOS to 2; dispatch two macOS jobs at once | two guests, two jobs green; the card says 2 of 2 busy | **LIVE VALIDATION PENDING** | — |
| T-34 | While two guests run: try to set macOS to 3 on the card; and start a third virtual machine of your own by hand | the card refuses 3 with the numbers; Tart itself refuses the third. With a machine of your own running and one guest, the worker declines a second guest and says the Mac runs as many as it can | **LIVE VALIDATION PENDING** | — |
| T-35 | A job that fails (`exit 1`), and a job cancelled from GitHub while running | each recorded as GitHub says; neither is shown as interrupted | **LIVE VALIDATION PENDING** | — |
| T-36 | Drain macOS only, dispatch a Linux job; then the reverse | the other kind serves | **LIVE VALIDATION PENDING** | — |

## 5. A guest across the worker (C-16: the worker's own start in a session of its own)

This is the part that no test here could show: that a guest started **by the real worker under launchd** outlives it.

| Id | Do | Expect | Status | Evidence file |
| --- | --- | --- | --- | --- |
| T-40 | Dispatch a macOS job that runs for five minutes. While it runs: `ps -o pid,ppid,pgid,sess,command -p <pid of tart run>` | the `tart run` process is in a session of its own, not the worker's | **LIVE VALIDATION PENDING** | `session.txt` |
| T-41 | Still during the job: `launchctl kickstart -k gui/$(id -u)/<the worker's service label>` | the same `tart run` pid goes on; the worker's log says it found the runner again; the job finishes green; the guest is deleted once; GitHub shows one registration for it, not two | **LIVE VALIDATION PENDING** | `restart-job.json` |
| T-42 | Another five-minute job; during it `running-man-worker service stop`, then `service start` | as T-41. The worker's log at stop says the runner was left running | **LIVE VALIDATION PENDING** | — |
| T-43 | Another five-minute job; during it, update the worker from the dashboard (or `running-man-worker update`) | the update waits for the guest's job, or — if started regardless by hand — the guest and its job go on and are found again; say which was done | **LIVE VALIDATION PENDING** | — |
| T-44 | Only if T-41 fails (the guest dies with the worker): `running-man-worker macos enable --own-session perl`, restart, repeat T-40 and T-41 | record both outcomes; this decides which way is the default | **LIVE VALIDATION PENDING** | — |
| T-45 | A Linux job in a container across `service stop` / `start` | as before this feature: the container is removed when the worker stops | **LIVE VALIDATION PENDING** | — |

## 6. A guest that dies, and nothing left behind

| Id | Do | Expect | Status | Evidence file |
| --- | --- | --- | --- | --- |
| T-50 | During a five-minute macOS job: `tart stop running-man-<runner id>` | the guest is deleted once the worker has seen it stopped on two looks (seconds); within about a minute the runner is recorded as failed with its job interrupted (no exit status invented); a fresh one replaces it; GitHub fails the job by itself (reported: after about ten minutes) and it is never re-run by Running Man | **LIVE VALIDATION PENDING** | `guest-killed.json` |
| T-51 | Stop the worker's service in the seconds between Start and the runner going idle | no clone left in `tart list`, no registration left on GitHub | **LIVE VALIDATION PENDING** | — |
| T-52 | Make a machine named `running-man-lookalike` by hand (a clone of your image); Drain; Resume; restart the worker | it is never stopped or deleted; it is reported as unrecognised and counts toward the two | **LIVE VALIDATION PENDING** | — |
| T-53 | Search: the worker's log, `ps` sampled during a start, the guest's `/private/tmp/tart-guest-agent.log` (in a guest kept by hand for this), the worker's state directory | no one-job configuration anywhere; the agent log shows the launcher's command text only | **LIVE VALIDATION PENDING** | scan output |
| T-54 | Drain macOS; when empty: `tart list`, GitHub's runner list, `ls` of the worker's state directory | no `running-man-` guest, no registration, an empty guests ledger; your image and your machines as they were; nothing pruned | **LIVE VALIDATION PENDING** | — |
| T-55 | `running-man-worker macos disable`; restart the service | the kind is no longer offered; Tart, Softnet and the image untouched; Linux as before | **LIVE VALIDATION PENDING** | — |

## 7. Added after the engine kind's reviews (2026-12-30)

| Id | Do | Expect | Status | Evidence file |
| --- | --- | --- | --- | --- |
| T-60 | During a five-minute macOS job, run `tart list` yourself a few times, and once `tart stop` + `tart run` of a machine of YOUR OWN (not a `running-man-` one) | the job's guest is never stopped or deleted by the worker; the job finishes | **LIVE VALIDATION PENDING** | — |
| T-61 | With macOS idle at 1: start the image once by hand and shut it down (its fingerprint changes), then dispatch a macOS job | no new guest is cloned from the changed image; the card says "not the image that was pinned"; the idle runner that was already up may still take the job | **LIVE VALIDATION PENDING** | — |
| T-62 | A workflow with `runs-on: [self-hosted, ARM64]` while one Linux and one macOS runner are idle | it is given to either; this is what the guide warns of. Record which, then do not use that line | **LIVE VALIDATION PENDING** | — |
| T-63 | Read the worker's log on the Mac after T-20 to T-26 | what Tart printed is there; the card shows fixed sentences and figures only, and no path of the Mac | **LIVE VALIDATION PENDING** | `worker.log` |
| T-64 | Only if the Mac's firewall is on: T-10 | if a control does not arrive, the kind is held as "not measured". **Stop there**; do not change the firewall. This is an open item for the project | **LIVE VALIDATION PENDING** | `probe.txt` |

## Not in this list

Sleep (the owner does not want the Mac put to sleep). Xcode. Whether two guests can reach each other, and what a guest can reach on the rest of the network (neither is measured by the worker). The licences of what the base image contains (A-03, second half: the owner's to answer, still open).
