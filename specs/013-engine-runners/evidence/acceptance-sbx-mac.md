# Acceptance checklist: engine runners in Docker Sandboxes on a Mac (013, increment B)

> **Summary: NOT YET ACCEPTED.** Increment B is implemented and its automated suite passes against a scripted stand-in for `sbx` (section 3). **Nothing in it was run against a real `sbx`, a real sandbox or GitHub by this project.** Every live row below reads **LIVE VALIDATION PENDING**. No simulated row stands in for a live one.

This is the by-hand run for the owner of a Mac, with the built worker. It is written to be followed top to bottom; each block leaves the Mac in the state the next one needs. Where a row says "record", the outcome is not known and whatever is seen is the finding.

Status values: `PASSED` · `FAILED` · `BLOCKED` (could not be carried out — give the reason) · `PENDING`. **Required** rows must be `PASSED` before this kind serves jobs that matter. **Finding** rows record a fact the build could not know; any outcome is acceptable provided the product's wording and the guide are corrected to match, and the row then reads `PASSED` with the finding in "Actual".

**Three things to know before starting:**

- The worker **never** changes a setting of `sbx`. Every `sbx settings`, `sbx secret`, `sbx policy init` and `sbx login` below is run by you, as the account the worker runs as.
- Turning SSH agent forwarding off costs that account the use of its SSH agent in **all** its sandboxes, your own included. Decide first whether the worker should run as a separate macOS account instead.
- Docker's terms: accepted for now; not for commercial or multi-tenant use until re-read. Run this on your own machine, for your own repository.

## 1. What was tested

| Item | Value |
| --- | --- |
| Date(s) of the run | PENDING |
| Carried out by | PENDING |
| Worker build (commit, and the version `running-man-worker status` prints); server version from `/health` | PENDING |
| The Mac: model, chip, macOS version, memory, **as its worker measured them** | PENDING |
| `sbx version`, and how it was installed | PENDING |
| The account the worker runs as; whether it is the owner's own or a separate one | PENDING |
| The Actions runner version and SHA-256 given to `engine sbx enable`, and where the digest was read | PENDING |
| Host maximum, engine maximum, sandbox size | PENDING |
| Repository visibility (must be private) | PENDING |

## 2. Live checks

Job links are written as `<owner>/<repo>/actions/runs/<id>`. Paste no token, no one-job configuration and no full sandbox log.

| Id | Check | Expected | Actual | Spec | Class | Status |
| --- | --- | --- | --- | --- | --- | --- |
| B-01 | Record `sbx version`, the Mac's model and macOS version, and the worker's version (`running-man-worker status`). As the worker's account: `sbx settings get ssh.agentForwardingEnabled`; `sbx settings get ssh.agentSocketPath`; `sbx secret ls --global --json`; `sbx policy ls --format json`; `sbx ls --json` | Written down exactly as printed, before anything is changed. The worker parses these outputs and they were never seen by this project | | Finding | spec FR-052 | **LIVE VALIDATION PENDING** |
| B-02 | With `sbx` installed and the worker **not** told about it: `running-man-worker check`, `running-man-worker status`; look at the Mac's card | No engine kind anywhere; the worker runs no `sbx` command (nothing of its mark in `sbx ls`); container runners serve as before | | Required | T044, SC: one kind unchanged | **LIVE VALIDATION PENDING** |
| B-03 | `running-man-worker engine sbx enable --runner-version <x.y.z> --runner-sha256 <digest>` from a login shell, forwarding still **on** | Prints the constraint on Docker's terms word for word; the absolute path of `sbx` it recorded; what it read of each setting; that the kind is held and the two commands to run; maximum 0. `engine-sbx.json` is mode 0600 in the worker's state directory. No setting of `sbx` changed (repeat the commands of B-01 and compare) | | Required | T033, FR-046, FR-052 | **LIVE VALIDATION PENDING** |
| B-04 | Restart the worker's service. Look at the Mac's card at 1440 px and on a phone | A second kind, "Linux ARM64 engine runner (Docker Sandboxes)", with the constraint, **Held: no job is given one**, the reason `host_agent_forwarded`, the exact commands as text to copy, and what turning it off costs. The container kind beside it is unchanged and serving | | Required | T031, FR-016 | **LIVE VALIDATION PENDING** |
| B-05 | Hold `host_agent_forwarded`, then cleared: on the dashboard press Start for the engine kind with 1 wanted while held; then run `sbx settings set ssh.agentForwardingEnabled false` and `sbx daemon restart` yourself | While held: Start is accepted and nothing is started; `sbx ls` shows no sandbox of the worker's mark; the row says why. After: within 5 minutes without touching the worker (or at once after `running-man-worker check`) the hold changes to the next reason or clears | | Required | FR-016, T034, T041 | **LIVE VALIDATION PENDING** |
| B-06 | `sbx settings set ssh.agentSocketPath /tmp/x` (then set it back to unset) | Held with `host_agent_forwarded` while a path is set; record how an **unset** key prints, which the worker reads as "unset" only if empty, `null`, `""` or an error saying it is not set | | Required | F1; output shape not observed | **LIVE VALIDATION PENDING** |
| B-07 | Hold `host_credential_injectable`: store a throwaway value under a throwaway name for all sandboxes (`sbx secret --help` gives the command); `running-man-worker check`; then remove it | Held with that reason and `sbx secret ls --global` named as the command; cleared after removal. The value appears nowhere in the worker's output or log | | Required | F2, P-SBX-19 | **LIVE VALIDATION PENDING** |
| B-08 | Hold `engine_policy_not_set`: only on a Mac where no policy was ever initialised — `running-man-worker check` before `sbx policy init deny-all` | Held with that reason and the command; the worker did not initialise a policy itself | | Finding | T034 | **LIVE VALIDATION PENDING** |
| B-09 | Hold `engine_sign_in_needed`: `sbx logout`, `running-man-worker check`, `sbx login` | Held with that reason; cleared after signing in | | Required | T034, P-SBX-14 | **LIVE VALIDATION PENDING** |
| B-10 | Hold `engine_tool_missing`: move the `sbx` program aside (or point `--sbx-path` at a file that is group-writable), `running-man-worker check`; put it back | Held with that reason; the worker did not search the path for another `sbx` | | Required | FR-052 | **LIVE VALIDATION PENDING** |
| B-11 | Hold `template_missing`: `engine sbx enable` with no runner named on a fresh state directory | Held with that reason and the enable command with both options | | Required | T042 fallback | **LIVE VALIDATION PENDING** |
| B-12 | Hold `label_collision` (only if you have two hosts): give another host the label `<this host's label>-engine` — the dashboard must refuse it | Refused at pairing and at renaming: the rule says nothing ending in `-engine` | | Required | FR-006 | **LIVE VALIDATION PENDING** |
| B-13 | All holds above cleared, maximum still 0: `running-man-worker check` | Two sandboxes `rm-<mark>-probe-…-a` and `-b` appear in `sbx ls` and are gone at the end, also when you interrupt the check with Ctrl-C and run it again. Record how long the check takes | | Required | T040, P-SBX-23 | **LIVE VALIDATION PENDING** |
| B-14 | Read that check's output line by line | The control **arrived**; each of the five values that must not arrive did **not**; your local network reads **not measured**; the SSH agent **not reachable**; mounts: none but the empty folder; the engine inside built and ran an image and is not the Mac's; the secret channel test value arrived intact; `uname -m` is `aarch64` and the runner's ELF machine is `b7 00` | | Required | FR-050, P-SBX-18, P-SBX-23 | **LIVE VALIDATION PENDING** |
| B-15 | While that check runs, and again while the runner of B-19 starts, in another terminal: `ps -Ao args | grep sbx` repeatedly; afterwards `grep -rE '[A-Za-z0-9+/=]{200,}'` over the worker's log and state directory | Every `sbx exec -i` shows only the fixed launcher text; no long encoded value appears in any argument list, log line or file | | Required | FR-012 | **LIVE VALIDATION PENDING** |
| B-16 | Record what the sandbox really offers that the probe assumes: inside a sandbox of your own, `command -v curl nc pgrep ps sha256sum ssh-add od`, `hostname -i`, `nc -h 2>&1 | head -2` | All present, and `nc` accepts `-l -p <port>`; anything missing is written here, with the finding the check gave for it (it must have been "not measured" and a hold, never a pass) | | Finding | sbx-probe.ts assumptions, not observed | **LIVE VALIDATION PENDING** |
| B-17 | Make the control fail on purpose: block the worker's listener with the macOS firewall for the length of one check | Held with `separation_not_measured`; every finding reads **not measured**; none reads "not reached" | | Required | FR-050 | **LIVE VALIDATION PENDING** |
| B-18 | The dashboard after a passing check | Held block gone; findings in three values; "Your local network: Not measured…"; "Its maximum on <host> is 0, so nothing can be started" with the command | | Required | T031 | **LIVE VALIDATION PENDING** |
| B-19 | `running-man-worker limit --offering linux/arm64/sbx-sandbox 1`; on the dashboard Start with 1 wanted | One sandbox `rm-<mark>-<runner id>`; one folder `engine-sbx/<runner id>/ws`, mode 0700, empty at creation; the runner online at GitHub with exactly `self-hosted, linux-engine, ARM64, sbx-sandbox, <host label>-engine`. Record seconds from Start to online (the runner is downloaded per sandbox) | | Required | T036, FR-005, FR-051 | **LIVE VALIDATION PENDING** |
| B-20 | Run `docs/proof-workflow/running-man-engine.yml` | Served by that runner; prints `aarch64`; `docker build` and `docker image inspect` succeed inside; the job's **log is present** at GitHub | | Required | US: first job, P-SBX-10 | **LIVE VALIDATION PENDING** |
| B-21 | In that job (add a step): `env | grep -i -e SSH_AUTH -e GH_TOKEN -e GITHUB_TOKEN | cut -c1-24`; `ssh-add -l`; `ls -la /var/run/docker.sock && docker info --format '{{.Name}} {{.OperatingSystem}}'`; `cat /proc/mounts` | No SSH agent; no host token (a placeholder `GH_TOKEN` of the tool's own may be present: record what the launcher's `unset` left); the engine is the sandbox's, not Docker Desktop of the Mac; no folder of the Mac's but the empty one | | Required | F1, F2, F3 | **LIVE VALIDATION PENDING** |
| B-22 | After the job | The sandbox is gone from `sbx ls`; its folder is gone; the runner's record says "Launcher ended with …" and shows the job's result from GitHub; a new runner is started for the next job in a **new** sandbox | | Required | FR-049, FR-051, F7 | **LIVE VALIDATION PENDING** |
| B-23 | A job that fails (`exit 1`) and a job cancelled from GitHub | Each shown with GitHub's result; neither is shown as passed because the launcher ended with 0; record what the launcher ended with in each case | | Required | FR-049, F5 | **LIVE VALIDATION PENDING** |
| B-24 | A job routed with `runs-on: [self-hosted, linux, ARM64]` and one with `runs-on: [self-hosted, <host label>]`, with the engine kind idle and the container kind drained | Neither is taken by the engine runner; both wait | | Required | FR-005 | **LIVE VALIDATION PENDING** |
| B-25 | A job routed with `runs-on: [self-hosted, <host label>-engine]` | Taken by this host's engine runner | | Required | FR-006 | **LIVE VALIDATION PENDING** |
| B-26 | `limit --offering linux/arm64/sbx-sandbox 2`, host maximum at least 3, 2 wanted; queue two engine jobs and one container job within a minute | Two sandboxes at once, each with its own folder; the three jobs overlap; each job's files are absent from the other's sandbox; memory pressure on the Mac recorded (Activity Monitor) against the worker's printed sum | | Required | T038, FR-029, FR-030 | **LIVE VALIDATION PENDING** |
| B-27 | With both engine runners busy, lower `limit --offering … 1` | No job is stopped; after they end only one is started | | Required | S14 | **LIVE VALIDATION PENDING** |
| B-28 | Host maximum 2, container kind wanting 2 and engine kind wanting 2 | Refused on the dashboard with how many the other kind has; never more than 2 runners on the Mac in all | | Required | one host maximum | **LIVE VALIDATION PENDING** |
| B-29 | Start a job that sleeps 5 minutes on an engine runner; after 1 minute `running-man-worker service stop`, wait 30 s, `service start` | Record what happens — this was never observed. Expected if the sandbox and its runner survive: the worker says it keeps what is already running, the job finishes and passes, the sandbox and folder are removed afterwards. If the job dies with the worker: it is shown as interrupted with the reason, the sandbox and folder are removed, and nothing else of yours in `sbx ls` is touched | | Finding | FR-023, FR-024; `survives_worker` not measured | **LIVE VALIDATION PENDING** |
| B-30 | Kill the worker (`kill -9`) while an idle engine runner waits; start it again | The leftover sandbox is found by its name, reported, and kept or removed as the server decides; no second sandbox is made for the same runner; no sandbox without the worker's mark is touched (keep one of your own running throughout) | | Required | T038, FR-024 | **LIVE VALIDATION PENDING** |
| B-31 | Leave a probe sandbox behind (kill the worker in the middle of `check`); start the worker | The leftover probe sandboxes and their folders are removed by the next sweep | | Required | T038 | **LIVE VALIDATION PENDING** |
| B-32 | A job that runs `curl -m 10 https://example.com` and `docker pull alpine` | Both fail in the job; `running-man-worker engine blocked` names the hosts; the dashboard row says how many connections to other names were blocked | | Required | FR-053, T043 | **LIVE VALIDATION PENDING** |
| B-33 | `running-man-worker engine allow registry-1.docker.io` (and the other names `engine blocked` showed for the pull); run the job again | The pull works in new sandboxes; `sbx policy ls` shows the rules scoped to the worker's sandboxes only, and no rule of yours changed | | Required | T043 | **LIVE VALIDATION PENDING** |
| B-34 | Deliberately block log storage: this needs a build with the storage names removed, or wait for a name GitHub adds | The job passes at GitHub with no log; the dashboard says "A job's log may be missing" | | Finding | F6 | **LIVE VALIDATION PENDING** |
| B-35 | `engine allow '*'`, `engine allow localhost`, `engine allow 10.0.0.5` | Each refused; nothing changed | | Required | T043 | **LIVE VALIDATION PENDING** |
| B-36 | With an engine runner idle and a second job queued: `sbx settings set ssh.agentForwardingEnabled true` and `sbx daemon restart` | Within about a minute the kind is held on the dashboard with `host_agent_forwarded`; no new engine runner is started or registered while it is; record what happened to the idle runner and its sandbox across the daemon restart | | Required | T041, F1 | **LIVE VALIDATION PENDING** |
| B-37 | The same while an engine job is **running** | The running job is not stopped by the worker; record whether the daemon restart itself ended it. After it ends nothing new starts until forwarding is off again | | Finding | T041 | **LIVE VALIDATION PENDING** |
| B-38 | Turn forwarding off again; do nothing else | The kind opens by itself within 5 minutes and the queued job is served | | Required | HELD_CHECK_RESEND_MS | **LIVE VALIDATION PENDING** |
| B-39 | P-SBX-20 as the product does it: `engine sbx enable --no-folder`, restart, `check`, one job | Record whether a sandbox made without a folder stays up and what is mounted. Until this row passes, `--no-folder` is not to be used: the default gives every sandbox its own empty folder | | Finding | P-SBX-20 switch | **LIVE VALIDATION PENDING** |
| B-40 | P-SBX-21: `engine sbx enable --wildcards actions`, then `--wildcards all`; `check`; one job with its log | Record whether each pattern is accepted and matches. Until then the default (`none`) lists every name | | Finding | P-SBX-21 switch | **LIVE VALIDATION PENDING** |
| B-41 | P-SBX-22: make a template by hand as the proof row describes, `engine sbx enable --template <name>`; `check`; one job | Record creation time from the template and that no download host was needed. Until then each sandbox downloads the runner and verifies its SHA-256 | | Finding | P-SBX-22 switch | **LIVE VALIDATION PENDING** |
| B-42 | A wrong digest: `engine sbx enable --runner-version <x.y.z> --runner-sha256 <one digit changed>`; Start | No runner is registered at GitHub; the reason says the download could not be verified; the sandbox and folder are removed | | Required | T036, S16 | **LIVE VALIDATION PENDING** |
| B-43 | Drain the engine kind; `running-man-worker engine disable sbx` once while a sandbox is still there, once after | Refused the first time, saying to drain; the second time the kind is no longer offered and the worker runs no `sbx` command. Settings of `sbx` are as you left them | | Required | T033 | **LIVE VALIDATION PENDING** |
| B-44 | Sleep the Mac for 10 minutes with an idle engine runner, then with a running job | Record what happens. Nothing about sleep was observed for this kind | | Finding | P-SBX-16 | **LIVE VALIDATION PENDING** |

The blocks, in order: B-01… before, and turning it on; B-05… each hold shown and cleared; B-13… the test with two sandboxes; B-19… one real job; B-26… two at once; B-29… a job across a restart of the worker; B-32… a deliberately blocked host; B-36… forwarding turned on mid-way; B-39… the switches for the rows of the proof that were never run; B-43… turning it off; sleep.

## 3. Simulated checks (they show what the worker does, not what `sbx` does)

| What | Where |
| --- | --- |
| The method against a scripted `sbx`: the configuration in no argument, log, journal or report, also when `sbx` fails; the folder rules; every hold; the test by data; list, wait, remove and sweep; two sandboxes at once; leftovers after a restart | `worker/methods/sbx.test.ts` |
| The same through the real run loop and a real server: held while forwarding is on and opening by itself; one job; `unable` while containers keep serving; a job across a restart; the owner's commands | `worker/sbx-loop.test.ts` |
| The server: labels, the held gate, a claim refused when the hold appears between start and claim, the maximum of its own, a label collision | `tests/integration/engine-kind.test.ts` |
| The dashboard: each hold with its command, findings in three values, the constraint, a maximum of 0 | `frontend/src/components/EngineOffering.test.tsx` |
| A Mac that never turned the kind on says and runs what it did before | `worker/darwin-compat.test.ts` |
| The documents | `tests/integration/docs.test.ts` |

## 4. What this checklist cannot settle

- Whether the allow list is complete for your jobs: it is the list one report gave, and GitHub can add names.
- Whether Docker's terms allow your use: read them.
- Anything about a Linux host: this kind is offered on an Apple Silicon Mac only.
