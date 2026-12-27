# Qualification

**Nothing here has been run until the
[qualification report](../specs/004-sleep-recovery-qualification/evidence/qualification-report.md)
says so.** This procedure also settles the live evidence still pending from the
first ARM64 job (issue #16) and from capacity control (Q-07).

002 and 003 quickstart steps referred to below are in
[002](../specs/002-first-arm64-job/quickstart.md) and
[003](../specs/003-mac-capacity-control/quickstart.md).

This procedure qualifies an installation with **one** host, a Mac. Several hosts
at once, a Linux host, and the upgrade of a 0.5.0 installation are accepted
separately, by the checks of the
[pool's acceptance report](../specs/008-runner-host-pool/evidence/acceptance-report-a.md)
(procedure: [quickstart](../specs/008-runner-host-pool/quickstart.md), section B);
none of those has been run either. From 0.6.0 the dashboard's controls named
below are on the host's card, and the evidence export covers every host under a
replacement name (`host-1`, `host-2`, …) with labels withheld unless
`includeLabels=1` is asked for.

It needs an Apple Silicon Mac with a local Docker-compatible engine, a GitHub account and a private repository you administer. **Nothing else**: no second machine, no public address, no cloud service (profile **S**). Record every result in [the qualification report](../specs/004-sleep-recovery-qualification/evidence/qualification-report.md) under the check's id.

Conventions:

- **Counts** — after each check, record three numbers and compare them with the expected value: **G** = runners of this pool listed under the repository's *Settings → Actions → Runners* (names shown on the dashboard); **D** = lines of `docker ps -a --filter label=running-man.runner -q | wc -l` on the Mac; **R** = runners shown as active on the dashboard. Also note the dashboard's own **Counts** panel; it is under test, not evidence.
- **Look-alikes** — before Q-08, register one unrelated self-hosted runner in the repository named `rm-lookalike-000000` (GitHub's own `config.sh` on any machine, left offline) and start one unrelated container on the Mac: `docker run -d --name rm-lookalike-container alpine sleep 86400`. Both must still exist, unchanged, at Q-26.
- **Sleep** — use *Apple menu → Sleep* (or close the lid with no external display). Note the wall-clock times.
- Record the start time in milliseconds before Q-01; it is the `since` value for the evidence export.

### Part 1 — Install and prove (follow [the operator guide](./operator-guide.md) only)

| Id | Do | Expect |
| --- | --- | --- |
| Q-01 | Clean install of one tagged release, single-machine profile: server in the Mac's own engine, `tls internal`, sign in. | `/health` is `ok` and reports the tag's version; the dashboard is refused without sign-in. |
| Q-02 | Create and install the GitHub App on the private repository; select it. | "connected, runner access OK"; the permissions shown by GitHub are exactly those the guide lists. |
| Q-03 | Install the worker binary of the same tag; `check`; pair; `service install`. | Paired and in contact without a terminal left open; the dashboard shows server and worker versions equal; `status` says the token is in the Keychain; `grep -r` for the token prefix in `~/.config/running-man` finds nothing. |
| Q-04 | **Smoke job**: 002 quickstart B steps 5–8 (with **Start** from 003 in place of Start one runner). | The proof workflow passes and prints `Linux ARM64` / `aarch64`; runner name matches. Settles issue #16 (positive). Counts G = D = R = capacity. |
| Q-05 | **Negative**: 002 quickstart C. | Refused with the image reason; GitHub never lists a runner. Settles issue #16 (negative). |
| Q-06 | **Representative build**: add `docs/proof-workflow/running-man-build.yml` and `sample/`; dispatch it. | Builds and tests natively; output shows Linux, ARM64, aarch64 and an AArch64 build product; conclusion `success`. |
| Q-07 | **Two-slot behaviour**: 003 quickstart B steps 1–13. | As listed there; record each step in 003's evidence table as well. |

### Part 2 — Interruptions (capacity 2 unless stated)

| Id | Do | Expect |
| --- | --- | --- |
| Q-08 | **Short sleep, idle.** Two idle runners. Sleep the Mac 3 minutes; wake. | While asleep (watch from a phone or after waking, in the contact record): offline within 90 s, last-known state with its time, nothing shown as stopped. After waking: in contact within 60 s; the same two runner names are still idle; a contact episode says "was asleep ~3 min; kept 2". G = D = R = 2. |
| Q-09 | **Long sleep, idle.** Sleep 30 minutes; wake. | The episode shows the two idle registrations withdrawn at 10 minutes. After waking: old containers removed first, then two **new** names within 3 minutes; never more than 2 in GitHub or Docker. G = D = R = 2; zero registrations or containers from before the sleep. |
| Q-10 | **Short sleep during a job.** Dispatch the long workflow (`seconds=600`); when busy, sleep 1 minute; wake. | The job continues on the same runner and concludes `success`. Record how long GitHub showed the runner offline. |
| Q-11 | **Lost job.** Dispatch the long workflow (`seconds=600`); when busy, sleep the Mac for 20 minutes; wake. | Either the job survived (record that and how long GitHub tolerated the silence), or it is shown as **job interrupted** with a link that opens the right run, a fresh runner replaces the lost one, and 30 minutes later the run has no additional attempt. |
| Q-12 | **Engine restart during a job.** Dispatch the long workflow; when busy, quit the container engine; wait 1 minute; start it. | Dashboard: engine unavailable since <time>, starts held. After restart: the job is **interrupted** (cause: engine), leftovers removed, two fresh runners. G = D = R = 2. In profile S the server restarted too: record as a combined check. |
| Q-13 | **Server restart during a job.** Dispatch the long workflow; when busy, `docker compose -f deploy/compose.yaml restart app`. | The job is untouched and concludes `success`; after the restart the dashboard shows "checking what is running" briefly, then the same runners; no extra runner was started. G = D = R = 2 throughout. |
| Q-14 | **Worker restart during a job.** Dispatch the long workflow; when busy, `kill -9` the worker process. | The service restarts it within about a minute; the container is not removed; the runner is shown as adopted; the job concludes `success`. |
| Q-15 | **Drain while offline.** Two idle runners. Turn Wi-Fi off (or sleep); on another device click **Drain**; restore after 2 minutes. | While offline the dashboard shows the drain as wanted, not confirmed, and never "drained". After return: no runner is started; idle runners go; then **drained**. G = D = R = 0. **Resume** afterwards. |
| Q-16 | **Repeated control requests.** During Q-13's restart window and again during a sleep, click Start/Resume, Drain, Resume and the same capacity value five times each. | Final state equals one click of the last distinct action; the runner count never exceeded the capacity. |
| Q-17 | **Failed job.** Dispatch a workflow whose step runs `exit 1`. | Runner **finished**; job result **failure**; not "interrupted"; replaced normally. |

### Part 3 — Checks, holds and security

| Id | Do | Expect |
| --- | --- | --- |
| Q-18 | **Hold.** Drain; set the runner image to `amd64/ubuntu:24.04`; Resume. | At most 3 attempts; then **needs action** with the image reason, observed value and recovery action; no attempt for the next 10 minutes; GitHub never lists a runner. Restore the image: the hold clears (or click **Retry now**) and one runner is idle within 2 minutes. |
| Q-19 | **Re-check at reconnect and after an image update.** (a) Sleep and wake: the dashboard shows a new check time. (b) On the Mac, `docker pull` a newer tag of the runner image under the same name (or re-tag another ARM64 runner image to it). | (a) Host and engine re-checked before any start. (b) "image changed … verified <time>" before the next launch; existing runners undisturbed. |
| Q-20 | **Permission lost.** In GitHub, remove the App's access to the repository (or suspend the installation). | Launches held at once with the missing access named and a link; no failing runners accumulate. Restore access: hold clears. |
| Q-21 | **Replay and unauthorised control.** (a) Paste the original pairing command again on the Mac after `unpair` on a scratch copy — or `curl` the pair endpoint with the used code. (b) `curl -X POST -H 'Remote-User: x' https://<server>/worker/v1/poll` (the route is POST-only; a GET answers 404). (c) `curl -X PUT https://<server>/api/capacity` without signing in, and again with `Authorization: Bearer <anything>`. (d) Re-send a captured `claim` request (from a debug proxy or the worker's own retry). | (a) `409 pairing_used` or `410 pairing_expired`; (b) `401`; (c) refused both times; (d) `409 launch_already_claimed`. (a), (b) and (d) appear in the evidence export's security counts. Behind the reference proxy, (c) is answered `401` by the proxy before the app sees it, so the app's counts may not include it. |
| Q-22 | **Revocation.** One idle runner, one busy (long workflow). Click **Revoke**; confirm the busy warning. | The Mac's next request is refused; the worker stops its runners and says it is no longer paired; the idle registration is gone from GitHub within 1 minute; the busy one is shown with what GitHub reports and is gone once GitHub releases it; the job is **interrupted (revoked)**; the dashboard lists the steps for the Mac. `curl` any worker endpoint with the old token: `401`. No launch credential was issued after the click (evidence export). On the Mac: `running-man-worker cleanup` lists nothing or removes what is left. G = D = 0. |
| Q-23 | **Look-alikes.** Check the two look-alikes created before Q-08. | Both exist and are unchanged; the dashboard lists the registration under "not ours — not touched". |

### Part 4 — Login, removal, report

| Id | Do | Expect |
| --- | --- | --- |
| Q-24 | **After login.** Pair again; `service install`; Start. Log out and in (then, separately, reboot). Open no terminal. | In contact within 2 minutes of the engine being available; pool refilled within 2 more. `service status` and `service logs` work; the log is free of credentials. |
| Q-25 | **Redaction.** Save the server log (`docker compose logs app`), the worker log and the evidence export; run `bun scripts/scan-evidence.ts <folder>`. | Zero findings. |
| Q-26 | **Removal.** Follow the guide's removal chapter. | No Running Man runner in the repository; the App is uninstalled and deleted; on the Mac no labelled container or network, no LaunchAgent, no `~/.config/running-man`, no log folder, no Keychain item (`security find-generic-password -s io.get2know.running-man.worker` → not found); on the server host no container or volume. The two look-alikes are still there; remove them yourself. |
| Q-27 | **Report.** Download `/api/evidence/qualification?since=<start>` before Q-26; fill in the report: versions table, every row's actual result, status and redacted link; list blocked checks with reasons. | The report's summary says **qualified** only if every required live row is `PASSED`. |

### Optional profiles (do not affect the result)

- **H — separate home server**: repeat Q-01, Q-04, Q-12 (now a pure engine restart) and Q-13 with the server on another machine on the home network.
- **X — Hola recipe**: deploy per `docs/deploy/hola.md`; repeat Q-01, Q-04 and Q-13 (restart the app from Hola). Record under "Optional checks". The recipe's facts have not been exercised against a live Hola host; updating the catalog entry is issue #15 in another repository.

If a check fails because the Mac, the engine or GitHub behaves differently from what [research](../specs/004-sleep-recovery-qualification/research.md) assumed (R2 sleep detection, R5 GitHub's tolerance of a silent runner, R7 adoption, R11 the LaunchAgent, R12 the Keychain), record what was observed in the report's "Assumptions only the live run can confirm" table and open an issue. Do not mark the check passed.
