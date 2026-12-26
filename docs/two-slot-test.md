# Two-slot test

A live test on a real Mac that two runners work side by side, that capacity can
be taken back without losing a job, and that "drained" means drained.

**This test has not been run.** It stays unrun until
[the evidence file](../specs/003-mac-capacity-control/evidence/README.md) records
a date for each step. Do the one-runner proofs
([quickstart of the first feature](../specs/002-first-arm64-job/quickstart.md),
sections B and C) first: every runner here uses that launch path.

## Before you start

- A server installed per [standalone.md](deploy/standalone.md), the repository
  connected, the Mac paired, the worker running (`running-man-worker run`, or the
  login service).
- A Mac you consider able to run two jobs at once.
- On the repository's default branch, both
  [the proof workflow](proof-workflow/running-man-arm64.yml) and
  [the long workflow](proof-workflow/running-man-long.yml).
- GitHub's **Settings → Actions → Runners** page open in a second window.

Note the time before step 1: it is the `since` value of step 14.

## Steps

1. **Local maximum.** `running-man-worker limit` prints 1. In the dashboard the
   **Runners to keep ready** list offers only 1. Asking for more is refused:
   `curl -u <operator> -X PUT https://<server>/api/capacity -H 'Content-Type: application/json' -d '{"target":2}'`
   answers `422 above_local_maximum`. Run `running-man-worker limit 2`; within 30 seconds
   the dashboard shows local maximum 2 (allow up to 40 seconds: the limit is
   read once per poll).
2. **Start.** Click **Start**. One runner goes starting → idle, and GitHub lists
   it Idle with the four labels.
3. **Raise.** Choose 2 in **Runners to keep ready** and click **Set capacity**. A second runner becomes idle.
4. **Three jobs.** Dispatch the long workflow three times with `seconds=120`. Two
   run, one stays queued. Watch the Mac (macOS has no `watch`):
   `while true; do clear; date; docker ps --filter label=running-man.runner --format '{{.Names}}\t{{.Status}}'; sleep 2; done`
   never lists more than two, and neither does GitHub.
5. **Fresh third runner.** When the first job ends its runner shows finished,
   with a link to the run and its conclusion, and a runner with a new name takes
   the third job.
6. **Isolation.** Dispatch the long workflow twice (`seconds=180`). While both
   run, on the Mac:
   - `docker inspect -f '{{range .Mounts}}{{.Source}} {{end}}' <container>`
     prints nothing for either;
   - `docker inspect -f '{{json .NetworkSettings.Networks}}' <container>` shows a
     different `rm-<id>` network for each;
   - network reachability, measured and then cross-checked by hand:
     - `running-man-worker check` prints a line `Runners kept apart on the
       network: …`, and the Mac's card in the dashboard shows the same under
       **Runner isolation**;
     - by hand:
       `docker exec <a> bash -c 'timeout 3 bash -c "</dev/tcp/<ip of b>/22"; echo "exit=$?"'`.
       Read it like this: `exit=0`, or any line saying `Connection refused`,
       means **reachable** (b answered; nothing listening on the port is still an
       answer). Only `exit=124` with no such line (three seconds of silence), or
       `No route to host`, means **unreachable**. Do not use
       `… || echo unreachable`: a refused connection also fails, and would be
       read as unreachable.

     Expected is one of two outcomes, and the hand check must agree with what
     was measured:
     - **isolated**: the hand check is silent (`exit=124`), `check` prints
       `INFO … isolated`, and the dashboard shows no warning;
     - **not isolated**: the hand check is answered, `check` prints
       `WARN … not isolated`, and the dashboard shows the warning that runners
       on this Mac's container engine can reach each other, next to the capacity
       control, while capacity is above 1. Both runners keep running: the
       warning limits nothing. Record this outcome as the isolation requirement
       **not met on this engine**;
   - `docker exec <a> env | /usr/bin/grep -c -e rmh_ -e '<server hostname>'` prints `0`: no
     Running Man token and no server URL. Do not paste the raw output of
     `docker exec <a> env` anywhere: it holds the runner's one-job configuration.
7. **Reduce.** With one long job running and one runner idle, set capacity 1. The
   idle runner leaves GitHub and `docker ps` within a minute and shows as
   retired; the job continues; when it ends exactly one replacement appears. Set
   capacity 2.
8. **Drain during a long job.** Dispatch the long workflow (`seconds=300`). Once
   it is busy and the other runner idle, click **Drain**. The idle runner goes;
   the dashboard shows draining and names the job; the job succeeds; nothing is
   replaced; within a minute of its end the dashboard shows drained, and GitHub
   and `docker ps -a --filter label=running-man.runner` list nothing.
9. **A new job waits.** Dispatch the proof workflow. It stays queued for at least
   5 minutes.
10. **Resume.** Click **Resume with 2**. Capacity 2 returns and the queued job runs within 2 minutes.
11. **Repeated clicks.** Click **Drain** and **Resume** quickly several times.
    The runner count never exceeds 2, and the recent changes show one entry for
    each real change.
12. **Reload and restart.** Reload the browser, then restart the server
    container. The same desired state and runners return; nothing extra starts.
13. **Disconnected worker.** Dispatch the long workflow (`seconds=300`); once it
    is busy click **Drain**, then turn the Mac's Wi-Fi off, or put the Mac to
    sleep. (Ctrl-Z works only for a worker started in a terminal with `run`, not
    for the login service; never Ctrl-C, which removes the containers.) The dashboard shows
    offline with the last contact, never drained and never stopped. Restore it:
    the job's outcome is recorded and only then is the pool drained.
14. **Evidence.** The dashboard has no button for this export. Fetch
    `https://<server>/api/capacity/evidence?since=<time of step 1 in ms>` and
    save it as
    `specs/003-mac-capacity-control/evidence/two-slot.json`. Check that
    `peakConcurrent` is 2, add redacted log excerpts for steps 5 and 8 and the
    outputs of step 6, and record the date of each step in the evidence file.

If the Mac or GitHub behaves differently from what a step expects, record what
you saw in the evidence file, open an issue, and do not mark the step passed.
