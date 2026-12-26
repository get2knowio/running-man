# Quickstart: Validating macOS Jobs on the Paired Mac

Runnable validation for this feature. Details live in [contracts/](./contracts/), [data-model.md](./data-model.md) and [research.md](./research.md). The operator-facing versions are `docs/macos-target.md` (prerequisites and the choice of execution method) and `docs/macos-acceptance.md` (section B).

Order matters: **G** (the evaluation gate) comes before the macOS launch path is built; **A** runs in CI once it is; **B** is the live acceptance.

## G. Evaluation gate — **LIVE VALIDATION PENDING**

Not yet performed. It needs the Apple Silicon Mac, about half a day and a private repository you administer; it needs **no Running Man code**. Record every value in [evidence/tart-evaluation.md](./evidence/tart-evaluation.md); the thresholds are in [research.md](./research.md) R3.

1. Read, on the day, the licence of Tart, Softnet, the guest agent and the guest image at their sources, and Apple's licence terms for running macOS as a guest. Record where and when each was read and who judged the use permitted (G-03).
2. Install Tart and Softnet as their own instructions say; record versions and the Softnet permission step (G-02, G-12).
3. Choose a public macOS image that includes the guest agent and the Actions runner; `tart clone <image> running-man-macos-base`. Record size, time and the guest's macOS version (G-04).
4. Five times: `tart clone running-man-macos-base rm-eval-<n>`; `tart run rm-eval-<n> --no-graphics --no-audio --no-clipboard --net-softnet &`; time until `tart exec rm-eval-<n> /usr/bin/true` succeeds; then `tart stop`, `tart delete`. Record times, disk before and after, memory (G-05 to G-08).
5. In one guest, run the measurement commands of [contracts/macos-verification.md](./contracts/macos-verification.md) §2 through `tart exec` and record the raw output (G-15).
6. Delivery: `printf 'known-test-string\n' | tart exec -i <vm> /bin/bash -c 'IFS= read -r X; export X; sleep 60'`; while it sleeps, search `ps` on the Mac and in the guest, Tart's logs and the guest's disk for the string (G-09).
7. Register one runner by hand for the repository using a one-job configuration delivered that way; dispatch `docs/proof-workflow/running-man-macos.yml`; confirm it takes one job and exits (G-10).
8. Isolation, from a job or a `tart exec` shell: `mount`; read the clipboard; connect to a listener you start on the Mac bound to `0.0.0.0` using the guest's default-route address; connect to another device on your network; connect to GitHub. If the Mac listener is reachable, repeat with `--net-softnet-block=<that address>/32` and record whether DNS and GitHub still work (G-11).
9. Start a second and a third guest; record what happens (G-13). Start a guest detached, begin a long `tart exec` command, kill its parent shell; record what survives (G-14). Sleep the Mac for 1 and for 20 minutes with a guest idle and with a job running (G-16).
10. Record **GO** or **NO-GO**, the reasons, the date and who decided. On NO-GO, stop: the macOS launch path is not built, and the next candidate named in research R3 is filed as an issue.

## A. Automated (no GitHub, no Mac) — *simulated*

```sh
bun install --frozen-lockfile
bun tsc --noEmit
bun test                       # server + worker + shared + integration
cd frontend && bun run build && bun run lint && bun run test
bun run build:worker           # cross-compiles dist/running-man-worker (darwin-arm64)
bun scripts/scan-evidence.ts specs/*/evidence     # 004: no credential in any saved evidence
```

Expected: all green, including every suite of 002, 003 and 004 **without edits to their assertions** — that is the automated form of "Linux unchanged". Beyond those, this covers: the offering table (the Linux row equals today's literals); every refusal code of [contracts/macos-verification.md](./contracts/macos-verification.md) with a fixture and a distinct sentence; `planHost` (never over the local maximum or the macOS maximum, Linux first, no busy runner retired, nothing moved between offerings); allocation refusals and the limit-lowering order; per-offering drain confirmation with the other offering still filling; the ten launch steps and every abort point leaving no VM; the exact argv of every `tart` call and the deny-list; the one-job configuration appearing only in one child's standard input; the VM ledger and the ownership addendum (look-alike VM and base image untouched); adoption, the retire guard and interrupted jobs for guests; the missing-image hold and **Retry now**; migration 5 from a 004 database; the dashboard with two offerings.

Every one of these is **simulated** against `FakeGitHub` and the fake Mac with a scripted guest. None is a substitute for sections G and B.

## B. Live acceptance — **LIVE VALIDATION PENDING**

Not yet performed. Prerequisites: sections G recorded as **GO**; 004's qualification environment (single-machine profile S is enough); the base image prepared on the Mac; `running-man-worker macos check` all PASS; local maximum set to 2 (`running-man-worker limit 2`); macOS maximum left at 1. Record every result in [evidence/README.md](./evidence/README.md) and save the redacted exports named there.

Conventions (as 004): **G** = runners of this installation listed under the repository's *Settings → Actions → Runners*; **V** = `tart list` entries named `running-man-rnr_…`; **D** = labelled runner containers (`docker ps -a --filter label=running-man.runner`); **R** = runners shown on the dashboard. Before M-08 create one look-alike: `tart clone running-man-macos-base running-man-lookalike`.

| Id | Do | Expect |
| --- | --- | --- |
| M-01 | Open the dashboard after upgrading server and worker to the same 0.5.x release. | Two targets on the one Mac. Linux exactly as before the upgrade. macOS "not started", showing macOS · ARM64 · fresh virtual machine per job, readiness all PASS with times, image name and fingerprint. No new pairing, no new GitHub permission. |
| M-02 | Add `docs/proof-workflow/running-man-macos.yml` and `running-man-macos-isolation.yml` to the repository beside the Linux proof. Start Linux at 1 (if not started). Click **Start** on macOS. | macOS: starting → idle within 5 minutes; GitHub lists a runner with labels `self-hosted, macOS, ARM64, running-man-macos`. Allocation shows 1 + 1 of 2. G = 2, V = 1, D = 1, R = 2. |
| M-03 | **macOS proof.** Dispatch the macOS proof workflow. | Success. Log shows the dashboard's runner name, `macOS ARM64`, `Darwin arm64` and a macOS version. Runner record shows host, macOS, ARM64, virtual machine, image fingerprint, guest version and build, and the run link. Within 2 minutes of the job ending: that VM is gone, the registration is gone, a new idle macOS runner exists. Record the start-to-online time. |
| M-04 | **Linux proof, unchanged.** Dispatch `running-man-arm64.yml` (`git diff` shows the file untouched since 002). | Success on a Linux runner: `Linux ARM64`, `aarch64`. |
| M-05 | **Limit.** Try to raise Linux to 2; try to raise macOS to 2. | Both refused: the first names the limit of 2 and the 1 + 1 split; the second names the macOS maximum of 1 and that it is set on the Mac. Nothing changes. |
| M-06 | **Drain only macOS.** Click **Drain** on macOS. During the drain dispatch the Linux proof; afterwards dispatch it again. | macOS idle runner gone from GitHub within 1 minute; macOS shows draining then drained only when V = 0. Linux never shows draining; its capacity stays 1; both Linux runs succeed. Allocation shows 1 unallocated. Then: raise Linux to 2 → accepted; **Resume** macOS → refused with the explanation; lower Linux to 1; **Resume** macOS → one macOS runner idle again. |
| M-07 | **Isolation between jobs.** Dispatch the isolation workflow with `mode=write`, `token=<random>`; when it has finished, dispatch it with `mode=check` and the same token. | Check job passes: none of the four marker files exists. Its printed inspection shows no host volume or shared mount, no `~/.config/running-man`, only the guest's own keychain; the connection to the Mac's listener and to the LAN device fail; the connection to GitHub succeeds. |
| M-08 | **Ownership.** With the look-alike VM present, **Drain** macOS, **Resume**, then run `running-man-worker cleanup` (answer no) and look at the dashboard. | `running-man-lookalike` and `running-man-macos-base` still exist and were never stopped. The dashboard lists the look-alike as unrecognised with the `tart delete` step. |
| M-09 | **Missing image.** With macOS idle, drain it; `tart rename running-man-macos-base rm-base-away` on the Mac; **Resume** macOS; dispatch the macOS proof. Wait 10 minutes. Rename it back; click **Retry now**. | Needs action, naming the image and the step, with no launch attempt and no registration in GitHub. The macOS job is still queued after 10 minutes. No extra Linux runner was started (D stays 1). After **Retry now**: one macOS runner within 5 minutes; the queued job runs. |
| M-10 | **Sleep, idle.** macOS and Linux idle. Sleep the Mac 3 minutes; wake. | As 004 Q-08 for both targets. Within 3 minutes of waking G, V + D and R agree; no duplicate; the macOS runner was either kept or replaced after its leftovers were removed. Record which. |
| M-11 | **Sleep during a macOS job.** Dispatch the long workflow of 003 on the macOS labels (`seconds=600`); when busy, sleep the Mac 20 minutes; wake. | Either the job survived (record it), or it is shown as **job interrupted** with a link that opens the correct run, and GitHub shows no further attempt made by Running Man. V returns to the macOS capacity. |
| M-12 | **Interrupted start.** Click **Drain** then **Resume** on macOS; while the runner is "starting — virtual machine booting", `kill -9` the worker (the service restarts it). | After reconciliation: the half-started VM is removed, no registration from it remains, the attempt is recorded with its reason, and a new macOS runner starts. V never exceeded 1. |
| M-13 | **Owner's limit.** `running-man-worker limit 1` on the Mac. Then `running-man-worker limit 2`. | Linux keeps its runner; macOS shows "waiting for room on the Mac" (not drained, not failed); a busy job would have been allowed to finish. After raising the limit, macOS fills again without a click. |
| M-14 | **Leak check.** During M-03's start, sample `ps -axww` on the Mac every second; afterwards search it, the worker log, the server log and the saved evidence for the launch configuration (`bun scripts/scan-evidence.ts`). In a `mode=check` job, the printed guest process list is inspected too. | No launch configuration and no other credential anywhere. |
| M-15 | **Evidence.** Download `/api/capacity/macos/evidence?since=<start>` and the Linux counterpart; save with redacted run links. | For M-03 the saved record alone answers: which host, which guest OS and version, which architecture, which execution method, which image, which run. |

If a step fails because Tart, the guest or GitHub behaves differently from what [research.md](./research.md) assumed, record what was observed and file an issue; do not mark the step passed.

## C. Spot checks

- `curl -X PUT https://<server>/api/capacity/macos -d '{"target":3}'` (signed in) → `422 invalid_target`.
- `curl -X PUT https://<server>/api/settings -d '{"macosImage":"ghcr.io/cirruslabs/macos-sequoia-base:latest"}'` → `422 invalid_macos_image`.
- `curl -X PUT https://<server>/api/settings -d '{"macosDeploymentLabel":"running-man-mac"}'` → `422 labels_must_differ`.
- `curl -X PUT https://<server>/api/capacity -d '{"target":1}'` still works and changes Linux only.
- `running-man-worker macos check` prints every check with its observed value; with Softnet's permission step undone it fails on network isolation and names the step.
- `running-man-worker limit --macos 3` exits 2.
- While a macOS runner is idle, `ps -axww | grep 'tart run'` shows exactly `--no-graphics --no-audio --no-clipboard --net-softnet` and no `--dir`.

## Status

Section A runs in CI once the feature is implemented. Sections G, B and C need the Mac; **none has been performed**. Until G is recorded, the macOS launch path is not built; until B is recorded, every row of [evidence/README.md](./evidence/README.md) reads **LIVE VALIDATION PENDING**. Features 002, 003 and 004 are themselves not validated live, and 003 and 004 are not yet implemented.
