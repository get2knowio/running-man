# Acceptance Report A: One Command to Add, Repair and Remove a Host (increment A)

> **Summary: NOT YET ACCEPTED.** Increment A is implemented (release 0.8.0) and has not been run on a real host. No acceptance run on real machines has been carried out: every live row below reads **LIVE VALIDATION PENDING**. No simulated row stands in for a live one.

Status values: `PASSED` · `FAILED` · `BLOCKED` (could not be carried out — give the reason) · `PENDING` (not yet attempted). A row is **live** if it was observed on real machines against a published release and GitHub, and **simulated** if it comes from the automated suite running against stand-ins.

**Required** rows must be `PASSED` for the increment to be accepted. **Finding** rows record a fact the design could not verify; any outcome is acceptable provided the product's wording, the unit and the guides are corrected to match it, and the row then reads `PASSED` with the finding written in "Actual".

## 1. What was tested

| Item | Value |
| --- | --- |
| Date(s) of the run | PENDING |
| Carried out by | PENDING |
| Release tag; server version from `/health` | PENDING |
| Linux host: machine, processor model and flags, operating system, architecture **as setup measured them**, engine, `systemd` version | PENDING |
| Mac host: model, macOS, engine | PENDING |
| The mirror used for altered assets, if any | PENDING |
| The versions used for A-17 to A-19 | PENDING |
| Browser | PENDING |

## 2. Live checks

Job links are written as `<owner>/<repo>/actions/runs/<id>`. Procedures: [quickstart.md](../quickstart.md).

| Id | Check | Expected | Actual | Job link (redacted) | Class | Status | Spec |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A-01 | One pasted line on a fresh Linux x64 machine with a container engine | Every step reports a result in the contract's order; the host is serving within 5 minutes, image download apart; the only thing typed is the administrator's password, asked once at the terminal after the reasons were printed | | | Required | **LIVE VALIDATION PENDING** | US1, US10.1, SC-001, FR-028, FR-038 |
| A-02 | What exists after setup | The account `running-man`, not able to log in, in the `docker` group; the program root and state owned by it; the credential file `0600`; the unit enabled and active, running the worker as that account | | | Required | **LIVE VALIDATION PENDING** | US1.3, FR-035, FR-036 |
| A-03 | Reboot, five times | Serving again within 3 minutes of the engine being up, nobody logged in, nothing typed, 5 of 5; nothing started before the host reported what it holds | | | Required | **LIVE VALIDATION PENDING** | US1.5, SC-003, FR-027 |
| A-04 | A job on the new host | Runs there and finishes with its own result | | | Required | **LIVE VALIDATION PENDING** | US10.1 |
| A-05 | The same line a second time; then a line with a new code | Every step `already`; no file, account or record changed; no pairing request sent; the new code still unused | | | Required | **LIVE VALIDATION PENDING** | US3.6, US10.2, SC-004, FR-026, FR-030 |
| A-06 | A worker asset altered by one byte | Stops at the checksum; the download is deleted; no downloaded byte was run; the machine is as before | | | Required | **LIVE VALIDATION PENDING** | US3.3, US10.3, SC-005, FR-014 |
| A-07 | A script altered by one byte | The command's own check stops; the script is not run | | | Required | **LIVE VALIDATION PENDING** | US3.4, SC-005, FR-015 |
| A-08 | No container engine | Refused before anything is fetched, saying that Running Man does not install one; the machine is as before | | | Required | **LIVE VALIDATION PENDING** | US3.1, FR-021 |
| A-09 | A used code; an expired code | Refused at pairing, saying which; the account, directories and program this run created are gone | | | Required | **LIVE VALIDATION PENDING** | US3.5, SC-006, FR-029 |
| A-10 | Where the code and the credential were visible | The process list never showed the code; the credential is only in its file (Linux) or the Keychain (Mac); neither is in the output, the journal or the log | | | Required | **LIVE VALIDATION PENDING** | US1.7, SC-007, FR-023, FR-024 |
| A-11 | One pasted line on an Apple Silicon Mac | A serving host; no password asked; nothing written outside the user's home | | | Required | **LIVE VALIDATION PENDING** | US2.1, SC-002, FR-042 |
| A-12 | Restart the Mac and log in | Serving again within 3 minutes of login, nothing typed; setup said that the service starts at login | | | Required | **LIVE VALIDATION PENDING** | US2.2, SC-003, FR-043 |
| A-13 | A Mac paired by hand with a 0.6.0 worker: the line without a code | The same host on the dashboard, on the new version; its maximum, its per-runner limits and its records kept; no pairing request sent | | | Required | **LIVE VALIDATION PENDING** | US2.5, FR-031 |
| A-14 | Removal on a Linux host | No service, unit, credential, state, program, account, runner container or network of Running Man's; GitHub lists none of its registrations; the host's records remain on the dashboard; a second run reports nothing to remove | | | Required | **LIVE VALIDATION PENDING** | US4.1, US4.4, US10.6, SC-008, FR-052, FR-056 |
| A-15 | Removal while a job runs | Names the job and waits; the job finishes with its own result; then removal completes | | | Required | **LIVE VALIDATION PENDING** | US4.2, FR-053 |
| A-16 | Removal with the server unreachable | The machine is cleaned; the last line says to revoke the host on the dashboard | | | Required | **LIVE VALIDATION PENDING** | US4.3, FR-055 |
| A-17 | Update on the host to a newer published version | Fetched, verified, self-tested, switched; confirmed after the first accepted contact; two versions kept; pairing and limits untouched | | | Required | **LIVE VALIDATION PENDING** | US5.1, US5.6, FR-046, FR-048, FR-049 |
| A-18 | A new worker that passes the self-test and does not stay up | The previous version is serving again within 5 minutes with nothing typed; `update status` says rolled back and why | | | Required | **LIVE VALIDATION PENDING** | US5.4, SC-009, FR-047 |
| A-19 | A new worker that starts and cannot reach the server | After three minutes it puts the previous version back itself; the host reports the roll-back when the server is reachable again | | | Required | **LIVE VALIDATION PENDING** | US5.5, SC-009, FR-047 |
| A-20 | A processor without AVX2; the oldest processor tried | Setup chose the baseline worker and said so; it runs. Record the processor's model and flags; record any machine on which setup refused and what it said | | | Finding | **LIVE VALIDATION PENDING** | SC-010, FR-017, research R3 |
| A-21 | `systemd` as the design read it | `ExecStartPre=` runs at every automatic restart; after `kill -9` of the worker a job's container is still running and is adopted; a deliberate stop is not restarted | | | Finding | **LIVE VALIDATION PENDING** | FR-036, research R6 |
| A-22 | `launchd` as the design read it | The launcher runs at each relaunch; record the interval between relaunches | | | Finding | **LIVE VALIDATION PENDING** | FR-043, research R4, R6 |
| A-23 | The fetched worker on a Mac | It runs as fetched, or after setup signed it ad hoc; record which; nobody was told to disable a security setting | | | Finding | **LIVE VALIDATION PENDING** | FR-044, research R6 |
| A-24 | The unit's hardening lines | `docker` works under them; record any line that had to be removed | | | Finding | **LIVE VALIDATION PENDING** | research R6 |
| A-25 | The release as published | Six assets; `SHA256SUMS` lists five files; the image's `release/SHA256SUMS` is byte for byte the release's; `gh attestation verify` passes for each; record the host the downloads are finally served from | | | Finding | **LIVE VALIDATION PENDING** | FR-012, FR-018, research R2 |
| A-26 | A Linux ARM64 machine, if one is available | As A-01, with the ARM64 worker and offering | | | Finding | **LIVE VALIDATION PENDING** | US1.8 |
| A-27 | Setup from two carried files on a machine with no route to GitHub | The same steps from the verified worker onward; a serving host | | | Finding | **LIVE VALIDATION PENDING** | FR-034 |
| A-28 | Evidence | Saved redacted; the credential scan reports zero findings; every check is marked live or simulated | | | Required | **LIVE VALIDATION PENDING** | US10.7, FR-060 |
| A-29 | The limits setup proposed, against what the machine has | Runners × processors each ≤ processors; runners × memory each ≤ memory less the reserve; setup said what it set and from which figures | | | Required | **LIVE VALIDATION PENDING** | FR-058, SC-018 |
| A-30 | A release made by the changed workflow | It was a draft until every asset was on it; it was published as the last step; nothing was uploaded afterwards. Then, with the repository's immutable-releases setting turned on by the owner: an attempt to change an asset is refused | | | Required | **LIVE VALIDATION PENDING** | FR-099, research R15 |
| A-31 | The line pasted in the operator's own login: an ordinary user who may use `sudo` and is **not** in the `docker` group | Setup completes. One password prompt. No second shell, no account switched, no group joined by hand. The engine was checked as `running-man` | | | Required | **LIVE VALIDATION PENDING** | US1.9, US1.10, FR-101 |
| A-32 | Where the credential is after A-31; and the same as `root` and as a member of `docker` | In `/var/lib/running-man/.config/running-man/worker.json` (`0600`, `running-man`) and in no other home; the service found it; the host was paired once | | | Required | **LIVE VALIDATION PENDING** | US1.11, US1.12, FR-101 |
| A-33 | A release whose `SHA256SUMS` and one worker were both replaced (on a mirror) | Refused: the checksum file is not the one the server was built with; nothing ran | | | Required | **LIVE VALIDATION PENDING** | FR-100, research R15 |
| A-34 | `KillMode=process` against `mixed` | After `kill -9` of the worker: what happened to its `docker run` children and to the job under each setting; whether systemd complained of left-over processes at the next start | | | Finding | **LIVE VALIDATION PENDING** | research R15 |

## 3. Simulated checks

**No row of this section stands in for a live check.** Every live check of section 2 stays LIVE VALIDATION PENDING.

### Automated suites (run 2026-12-27; results in the pull request)

| Requirement | Covered by |
| --- | --- |
| The script: measurement, the asset chosen, download, both checksums, the test run, every refusal in the contract's words, the token on standard input only, a truncated file does nothing (FR-012 to FR-018, FR-023, FR-099, FR-100) | `scripts/install.test.ts`, the real script under `dash` and `bash --posix`, against a file server on the same machine and stand-in `uname`/`sysctl`/`docker` |
| The dashboard's line: the script is fetched, checked against the server's checksum, and only then run (FR-019, FR-102) | `scripts/install.test.ts` "the line the dashboard shows"; `src/core/setup-command.test.ts` |
| `setup` from the operator's login: one escalation, the account, the layout, pairing as the account, limits within the measurement, the unit; again: nothing changes; refusals leave nothing (FR-020 to FR-043, FR-101) | `worker/lifecycle/setup.test.ts`, `tests/integration/host-lifecycle.test.ts` (17 vectors), `worker/service-systemd.test.ts` |
| `update`: both checksums, the self-test, no switch while a runner is held, the guard, confirmation, roll-back (FR-044 to FR-050, FR-103) | `worker/lifecycle/update.test.ts` |
| `remove` and the server's `leave` (FR-055 to FR-063) | `worker/lifecycle/remove.test.ts`, `tests/integration/security.test.ts` |
| The release: draft, upload, check, publish; five checksums; attestations; the image carries the manifest only | `tests/release-assets.test.ts`; `actionlint` on the workflows |
| The dialog | `frontend/src/components/PairDialog.test.tsx`, `HostCard.test.tsx` |

### Run in a sandbox on 2026-12-27 — real programs, a stand-in service manager

On one Linux x86-64 container (root; AVX2; no `systemd` running), with a **real Docker engine** (`dockerd` 29.10.2 started by hand, `vfs` storage, no bridge), the **real server** (`createApp` over HTTP on loopback, with the test suite's fake GitHub behind it), the **compiled worker** (`bun build --compile`, `bun-linux-x64`), the **real `install.sh`**, and a file server on loopback standing in for the GitHub release:

| What ran | Result |
| --- | --- |
| The dashboard's line as root on the machine as it is | refused at step 1, `no_service_manager`; nothing created |
| The same line as a new unprivileged user, not in the `docker` group, with real `sudo` (a `NOPASSWD` rule, so **no password prompt was exercised**), real `useradd`, `usermod`, `runuser`, `chown` — and **a shell script in place of `systemctl`** that started the unit's `ExecStartPre` and `ExecStart` as the unit's user | all fourteen steps; the account, `/opt/running-man`, the unit file and the pairing as the account were as designed; the server showed the host in contact at 0.8.0; the script's temporary directory was gone; the token was in no file |
| `running-man-worker setup` again, by name | everything `already`, except the service (the stand-in had not recorded `enable`) |
| Process list sampled during a third setup (862 lines of `ps -eo args`) | the token in no program's arguments. It **was** in the environment of the `sh install.sh` process, as the pasted line puts it there: readable by that user and root |
| `update --to 0.8.1 --sha256 <wrong>` then with the right checksum, from a directory, with a second compiled worker of 0.8.1 | refused `server_checksum_mismatch` with nothing staged; then seven steps, the running worker ended itself at its next contact, **the stand-in was started again by hand** (there was no `Restart=on-failure`), the guard ran, and the new worker confirmed at its first contact: known-good moved to 0.8.1 |
| `running-man-worker remove` as the unprivileged user | nine steps; the host gone at the server; the account, the program, the unit and the state gone; the `docker` group left |

What this did **not** exercise: `systemd` itself — the unit's directives (`KillMode`, `Restart`, `ProtectSystem`, `ProtectHome`, `ReadWritePaths`, `SupplementaryGroups`), `enable` at boot, a restart of the machine, the journal — a password prompt of `sudo`, a real GitHub release, a real GitHub repository, a job, a Mac, ARM64, a CPU without AVX2. `systemd-analyze verify` read the generated unit without complaint beyond the two program paths not existing; that is a syntax check.

`KillMode=process` is kept from the design. Its reasoning is from `systemd`'s documented behaviour as this session remembers it (`systemd.kill(5)`: with `process`, only the main process is signalled on stop, and remaining processes of the unit are left running) — the manual pages were not available in the sandbox and nothing was observed. Whether a job really survives a worker crash under it, and whether `systemd` logs its warning about left-over processes, are for the live checks.

### Run again by the review on 2026-12-28 — the same sandbox, after the merge of 0.7.0

Again one Linux x86-64 container with **no `systemd` running**. Real: `dash` as `sh`, `curl`, `sha256sum`, `sudo`, `useradd`, `usermod`, `userdel`, `runuser`, `dockerd` 29.10.2 (started by hand), the compiled worker, the server over HTTP on loopback. **Stand-ins**: a file server on loopback for the GitHub release (the line's address replaced, and `RUNNING_MAN_RELEASE_BASE` set); the test suite's fake GitHub behind the server; the directory `/run/systemd/system` made by hand; and **a shell script in place of `systemctl`**, which this time also did what `Restart=on-failure` with `RestartSec=5` does, and applied none of the unit's sandboxing.

| What ran | Result |
| --- | --- |
| The dashboard's line as an ordinary user, the machine as it is | refused at step 1, `no_service_manager`; no temporary directory left |
| The same with `sudo` needing a password and no terminal | steps 1–6, then `privileges_declined` as **one** record; nothing created; no temporary directory left |
| The same with `sudo` working (a `NOPASSWD` rule: **no password prompt was exercised**) | all fourteen steps; the user was not added to the `docker` group and has no pairing in its home; `/opt/running-man` and the pairing belong to `running-man`, `worker.json` is `0600`, the home `0700` |
| The line again, with a new code, as the user and as root | everything `already`; one host at the server; the code not used |
| A release with one byte of the worker changed; one with the checksum file changed to match | `checksum_mismatch`; `server_checksum_mismatch`; nothing run, no temporary directory left |
| The line with the script's stated checksum changed; without `curl` and `wget`; without `sha256sum` | the line stops before `sh`; `download_failed`; step 4 `failed` |
| `update --to 0.8.1` as the service account, the release named in the environment | seven steps, the address said; the running worker ended with 75, was started again by the stand-in, and confirmed |
| `update --to 0.8.2`, then the pairing file made unreadable, then the service started | first attempt (before the fix this found): an uncaught error and a trace, put back by the guard on the third start as `did_not_start`. After the fix: put back at the first start as `credential_unreadable`, exit 75, the previous version runs once the file is readable |
| `update --to 0.8.2`, then the server process stopped (`SIGSTOP`), then the service started | the new worker retried for three minutes and eight seconds, put the previous version back as `no_contact`, ended with 75, and the previous version ran; no further restart |
| `sudo running-man-worker remove` as the user | nine steps; the host gone at the server; the account, program, unit and state gone; the one runner image the worker pulled removed, two other images and the `docker` group left |
| `systemd-analyze verify` on the unit setup wrote | exit 0, nothing said |

None of this is a live check: every row of section 2 stays **LIVE VALIDATION PENDING**.

## 4. Findings and corrections

- A proposal of one byte of memory for a machine with nothing left after the reserve: now no proposal, with a warning.
- `status` from the operator's own login on a managed Linux host said "Not paired": now it says which user to run it as.
- The `rm` in the session's `PATH` was a wrapper, which broke the script's test under a restricted `PATH`: the tests resolve tools from the system's own directories.

## 5. Evidence saved

None yet. Saved files must pass `bun scripts/scan-evidence.ts specs/*/evidence`.
