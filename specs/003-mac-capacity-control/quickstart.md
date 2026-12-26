# Quickstart: Validating Capacity Control

Runnable validation for this feature. Details live in [contracts/](./contracts/), [data-model.md](./data-model.md) and [research.md](./research.md). Installation is unchanged from 002: `docs/deploy/standalone.md` (optionally `docs/deploy/hola.md`) and `docs/mac-worker.md`.

## A. Automated (no GitHub, no Mac)

```sh
bun install --frozen-lockfile
bun tsc --noEmit
bun test                       # server + worker + shared + integration
cd frontend && bun run build && bun run lint && bun run test
bun run build:worker           # cross-compiles dist/running-man-worker (darwin-arm64)
```

Expected: all green. Beyond 002's suite, this covers: the capacity decision table (never above `min(target, local maximum)`; retire order; busy never selected); refusal above the local maximum; lowering of the capacity when the limit drops; back-off timing; the retirement race in both directions (GitHub says busy, the Mac says a job is running); drain confirmation requiring a fresh Mac inventory and a GitHub listing; "offline is never drained"; commands surviving a server restart; ten repeated requests; the worker's own limit enforcement, per-runner networks and the exact Docker argv; and an in-process two-slot run (three jobs, peak of two, drain during a long job, resume) against a fake GitHub and a fake command runner.

This is not a substitute for section B.

## B. Live two-slot acceptance — **LIVE VALIDATION PENDING**

Not yet performed. It needs a real Apple Silicon Mac, a GitHub account and a private repository, and it should be run only **after** 002's live proofs (`specs/002-first-arm64-job/quickstart.md` sections B and C) have passed, because every runner here uses that launch path.

Prerequisites:

- A server installed per `docs/deploy/standalone.md`, repository connected, Mac paired, `running-man-worker run` running (002 quickstart B, steps 1–4).
- A Mac its owner considers able to run two jobs at once.
- Two workflows on the repository's default branch, both `workflow_dispatch`, both `runs-on: [self-hosted, linux, ARM64, running-man-mac]`: the 002 proof workflow (`docs/proof-workflow/running-man-arm64.yml`) and the long one this feature adds (`docs/proof-workflow/running-man-long.yml`, which sleeps for a number of seconds given as input, default 300, and prints the runner name at start and end).
- The repository's *Settings → Actions → Runners* page open in a second window.

Record the time before step 1; it is the `since` value for step 14.

1. **Local maximum.** On the Mac: `running-man-worker limit` prints 1. The dashboard offers only capacity 1; ask for 2 with `curl -u <operator> -X PUT https://<server>/api/capacity -H 'Content-Type: application/json' -d '{"target":2}'` → `422 above_local_maximum`, naming a maximum of 1. On the Mac: `running-man-worker limit 2`. Within 30 s the dashboard shows local maximum 2.
2. **Start.** Click **Start**. Expected: desired 1; one runner goes starting → idle; it is listed Idle in GitHub with the four labels.
3. **Raise.** Set capacity to 2. Expected: a second runner becomes idle; desired 2 · actual 2 (2 idle).
4. **Three jobs.** Dispatch the long workflow three times in quick succession with `seconds=120`.
   Expected: two runs start, one stays queued; the dashboard shows 2 busy; GitHub's runner list never shows more than two runners of this pool; on the Mac `docker ps --filter label=running-man.runner` never lists more than two containers (watch it; macOS has no `watch`: `while true; do clear; date; docker ps --filter label=running-man.runner --format '{{.Names}}\t{{.Status}}'; sleep 2; done`).
5. **Fresh third runner.** When the first job ends: its runner shows finished, with a link to its run and the job's conclusion; a runner with a **new name** becomes idle and takes the third job. Its log prints that new name. Afterwards two fresh idle runners are waiting.
6. **Isolation.** Dispatch the long workflow twice (`seconds=180`). While both run, on the Mac:
   - `docker inspect -f '{{range .Mounts}}{{.Source}} {{end}}' <each container>` prints nothing (no mounts).
   - each container is on its own network: `docker inspect -f '{{json .NetworkSettings.Networks}}' <each>` shows `rm-<id>` and nothing shared.
   - network reachability between the two, as measured and as cross-checked by hand. Measured: `running-man-worker check` prints `Runners kept apart on the network: …` and the dashboard shows the same under **Runner isolation**. By hand: `docker exec <a> bash -c 'timeout 3 bash -c "</dev/tcp/<ip of b>/22"; echo "exit=$?"'`. `exit=0` or a line saying `Connection refused` means **reachable** (the other container answered); only `exit=124` with no such line, or `No route to host`, means **unreachable**. Never `… || echo unreachable`: a refused connection fails too. Expected, with the hand check agreeing with the measurement, is either **isolated** (silence; `INFO … isolated`; no warning in the dashboard) or **not isolated** (an answer; `WARN … not isolated`; the dashboard warns next to the capacity control while capacity is above 1, and both runners keep running). The second outcome is recorded as network isolation not provided by this engine (SC-013).
   - `docker exec <a> env | /usr/bin/grep -c -e rmh_ -e '<server hostname>'` prints `0` (no Running Man host token and no server URL). Do not paste the raw output of `docker exec <a> env` anywhere: it holds the runner's one-job configuration.
7. **Reduce.** With one long job running and one runner idle, set capacity to 1. Expected: the idle runner disappears from GitHub and from `docker ps` within 1 minute and is shown as retired; the job keeps running; when it ends exactly one replacement appears. Set capacity back to 2.
8. **Drain during a long job.** Dispatch the long workflow once (`seconds=300`); when it is busy and the other runner is idle, click **Drain**.
   Expected: the idle runner is gone from GitHub within 1 minute; the dashboard shows **draining** and names the running job as what it is waiting for; the job completes with conclusion `success`; no replacement appears; within 1 minute of the job ending the dashboard shows **drained**, 0 runners, and GitHub's runner list and `docker ps -a --filter label=running-man.runner` are both empty.
9. **A new job waits.** Still drained: dispatch the 002 proof workflow. Expected: it stays **Queued** in GitHub for at least 5 minutes; the dashboard shows no new runner.
10. **Resume.** Click **Resume with 2**. Expected: desired 2 again; two runners start; the queued job runs within 2 minutes.
11. **Repeated clicks.** Click **Drain** five times quickly, then **Resume** five times quickly, then set capacity 2 five times. Expected: the state after each burst is the same as after one click; the runner count never exceeds 2; the list of recent changes shows one entry per actual change.
12. **Reload and restart.** Reload the browser: same desired state. Restart the server container: afterwards the dashboard shows the same desired state and the same runners in their true states; no extra runner was started.
13. **Disconnected worker.** Dispatch the long workflow (`seconds=300`); once it is busy, click **Drain**, then immediately stop the worker's network (turn Wi-Fi off, or put the Mac to sleep; Ctrl-Z works only for a worker started in a terminal with `run`, not for the login service — do not Ctrl-C, which removes the containers).
    Expected: within 90 s the dashboard shows **offline** with the time of last contact and the last known runners; it does **not** show drained and does not show the runner as stopped or removed, however long you wait. Restore the connection (Wi-Fi on / wake / `fg`): the worker reports, the job's outcome is recorded, and only then does the pool reach **drained**.
14. **Evidence.** Fetch `https://<server>/api/capacity/evidence?since=<start time in ms>` (the dashboard has no button for it); save it as `specs/003-mac-capacity-control/evidence/two-slot.json`; confirm `peakConcurrent` is 2; add redacted log excerpts for steps 5 and 8 and the outputs of step 6; update [evidence/README.md](./evidence/README.md) with the date for each row.

If a step fails because the Mac behaves differently from what [research.md](./research.md) R5 or R8 assumed (how GitHub answers a delete of a busy runner; whether a job process is visible; whether two networks are really separate on this engine), record what was observed in `evidence/README.md` and open an issue; do not mark the step passed.

## C. Spot checks

- `curl -X PUT https://<server>/api/capacity -H 'Content-Type: application/json' -d '{"target":9}'` (signed in) → `422 invalid_target`; `{"target":3}` with a local maximum of 2 → `422 above_local_maximum` with `"max":2`.
- The same `PUT` without signing in → refused by the proxy or `401`.
- Nothing under `https://<server>/worker/v1/` sets capacity or the local maximum: a `PUT` to `/worker/v1/capacity` with the Mac's token → `404`.
- On the Mac, `running-man-worker limit 9` → exit code 2, limit unchanged.
- With capacity 2 running, on the Mac `running-man-worker limit 1`: within 30 s the dashboard shows capacity 1 and a "lowered by the Mac's limit" entry; raise the limit back to 2 — capacity stays 1.
- Changing the runner image is refused while the pool is started (`409 capacity_enabled`). Drain, set it to an amd64-only image (for example `amd64/ubuntu:24.04`), Resume: runners fail with the image reason, GitHub never lists one, and after three identical failures the dashboard shows **needs action** and stops trying (since 0.4.0; before that, "failing to start" with the next attempt time growing to at most 5 minutes). Drain, restore the image, Resume, and **Retry now** if it is still held: one runner comes up and the warning clears.
- Quit the container engine on the Mac while the pool is started: the dashboard shows the engine as unavailable and holds new starts for that reason.
- With a throw-away private repository connected, one runner busy and one idle, and no dashboard open, make the repository public. Within 90 s the idle runner is gone from GitHub; the job finishes; nothing replaces either; the dashboard then shows **needs action** with the reason. Make the repository private again: within about a minute runners start by themselves.

## Status

Section A runs in CI. Sections B and C need hardware and accounts the implementation environment does not have; until someone runs them, [evidence/README.md](./evidence/README.md) states **LIVE VALIDATION PENDING** for every step. 002's own live validation is also still pending and comes first.
