# Validation Guide: Add and Update a Runner Host with One Command

**Spec**: [spec.md](./spec.md) · **Contract**: [contracts/host-lifecycle.md](./contracts/host-lifecycle.md) · **Reports**: [evidence/](./evidence/)

Section A needs nothing but a checkout. Sections B to D need real machines and a published release, and every check in them is **LIVE VALIDATION PENDING** until someone has carried it out.

## A. Automated (no GitHub, no release, no engine, no service manager) — *simulated*

```sh
bun install --frozen-lockfile && (cd frontend && bun install --frozen-lockfile)
bun tsc --noEmit
bun test                                             # server, shared, worker, integration, the script under sh
bun scripts/lifecycle-vectors.ts --check             # protocol/host-lifecycle/ is what shared/lifecycle.ts says
(cd frontend && bun run lint && bun run test && bun run build)
bun scripts/scan-evidence.ts specs/*/evidence
```

What the suites show, by increment:

| Increment | Suite | Shows |
| --- | --- | --- |
| A | `scripts/install.test.ts` | each refusal of `S1`–`S5`; the asset chosen per measured machine; a wrong checksum runs nothing and leaves nothing; a truncated script does nothing; the token is in no argument |
| A | `tests/integration/host-lifecycle.test.ts` | every vector of `protocol/host-lifecycle/vectors/` against the command line: steps, order, results, reasons, the machine afterwards |
| A | `worker/lifecycle/*.test.ts` | the undo list; a second run; adoption; the switch is atomic; the guard's two triggers; self-roll-back; removal's order, waiting, `--now` |
| A | `worker/service-systemd.test.ts` | the unit's text; what is run with rights equals the fixed list |
| A | `tests/integration/setup-e2e.test.ts` | script → `setup` → stand-in server: a host appears; nothing secret in any argument, environment, log or output |
| A | `tests/integration/release.test.ts` | the workflow names the same four assets three times; the image copies the script; no route serves it; the script's version line |
| A | `shared/proposal.test.ts` | the table of machine sizes; never above the measurement |
| B | `tests/integration/update.test.ts`, `src/core/update.test.ts` | the state machine; nothing started while held; a busy runner never stopped; `apply` only with no runner; cancel; each failure; runs one at a time; a run stops at the first failure; nothing happens without a request; a 0.6.0 worker is never instructed |
| C | `tests/integration/fleet.test.ts`, `src/core/host-settings.test.ts`, `src/core/image.test.ts` | requests and refusals with figures; remote settings off; the image per host through verification; the default's change asks only its users; attention codes in order |
| all | `tests/integration/upgrade.test.ts`, `security.test.ts`, `docs.test.ts` | a 0.6.0 database through migrations 8 and 9 unchanged in behaviour; routes need the right credential; the guides say what they must |

None of this shows that a real `systemd`, `launchd`, processor, release download or Keychain behaves as the design read. That is sections B to D.

## B. Live acceptance, increment A — **LIVE VALIDATION PENDING**

Report: [evidence/acceptance-report-a.md](./evidence/acceptance-report-a.md).

### What you need

- A Running Man server at a **published** release ≥ 0.8.0 with a connected test repository.
- A Linux x64 machine with Docker Engine and `systemd`, freshly installed or never a host, with a user who may use `sudo`. Ideally an old mini PC without AVX2 (`grep -c avx2 /proc/cpuinfo` prints 0) for A-20.
- An Apple Silicon Mac with a container engine running. For A-13, one that is still paired by hand with a 0.6.0 worker.
- For A-06, A-18 and A-19: a directory served over HTTPS (or loopback) that mirrors the release's five files, where one can be altered — used through `RUNNING_MAN_RELEASE_BASE`.
- For A-17: a second published release, or the mirror holding two versions.
- A workflow in the test repository that runs a short job and a long one (ten minutes of `sleep`) on a label.

### Part 1 — A fresh Linux machine (A-01 to A-05, A-10, A-29)

1. Before: `getent passwd running-man; ls /opt/running-man /etc/systemd/system/running-man-worker.service` — nothing. Keep the output.
2. Dashboard: **Pair a runner host**, Linux, a name. Copy the one line. Note the expiry.
3. In a second terminal on the machine, start `while :; do ps -eo args | grep -F rmpair1 | grep -v grep; sleep 0.2; done` (A-10).
4. Paste the line. Save everything it prints. Time it from the paste to the last line (A-01).
5. `id running-man`; `ls -la /opt/running-man /var/lib/running-man/.config/running-man`; `systemctl status running-man-worker`; `systemctl is-enabled running-man-worker` (A-02). The watch of step 3 printed nothing (A-10).
6. Dashboard: the host with its measured facts, version, maximum and limits. Compare the limits with `nproc` and `free -b` and with what setup said it proposed (A-29).
7. Start capacity; run the short job on the host's label; it finishes (A-04).
8. `sudo reboot`. Time from the engine being up to "in contact". Five times (A-03).
9. Paste the same line again; then ask the dashboard for a new one and paste that. Compare `find /opt/running-man /var/lib/running-man /etc/systemd/system/running-man-worker.service -newer <a file touched before>`: nothing. The dashboard shows one host; the second code is still unused (A-05).

### Part 2 — Refusals (A-06 to A-09)

Each on a machine that is not a host; after each, repeat step 1 of Part 1 and compare.

- **A-06**: alter one byte of the worker in the mirror. Run the line with `RUNNING_MAN_RELEASE_BASE`. It stops at "Checksum"; the temporary directory is gone; nothing ran.
- **A-07**: alter one byte of the *script* in the mirror and fetch it from there with the dashboard's checksum. The line stops at `sha256sum -c`.
- **A-08**: `sudo systemctl stop docker docker.socket` and take `docker` off the `PATH`. Refused at "Engine", before a download.
- **A-09**: use a line whose code was already redeemed, then one left for eleven minutes. Refused at "Pair" with which it was; no account, no directory, no unit afterwards.

### Part 3 — A Mac (A-11 to A-13, A-22, A-23)

1. Dashboard: macOS. Paste the line. No password is asked (A-11). Note whether setup signed the worker (A-23).
2. Run a job. Restart the Mac, log in, time to "in contact" (A-12). `launchctl print gui/$(id -u)/io.get2know.running-man.worker` shows the launcher (A-22).
3. On the Mac still paired with 0.6.0: run the line without a code ("Ask for the code on the machine", then press return at the prompt). The dashboard shows the *same* host on the new version; its limit and its records are kept (A-13).

### Part 4 — Update on the host and the way back (A-17 to A-19, A-21)

1. `sudo -u running-man running-man-worker update --version <newer>`: staged, verified, self-tested, switched; `update status` shows it confirmed; two versions are kept (A-17).
2. Put a file that is not a program in the mirror as the newer worker, with a matching line in the mirror's `SHA256SUMS`. Update from the mirror: refused at the self-test (`not_runnable`), nothing switched, the staging directory gone. Then build a worker from a checkout at a raised version whose `run` exits at once (a one-line change, made for this check only and never released), put it and its checksum in the mirror, and update to it: it passes the self-test, is switched in, and does not stay up. The previous version is back within 5 minutes; `update status` says `rolled_back: did_not_start`; `journalctl -u running-man-worker` shows the guard at each start (A-18, A-21).
3. Start a long job. Run `update --version <newer> --wait`: it stages, self-tests and waits for the job. While it waits, block the server's address on this machine. When the job ends the worker switches; the new worker cannot reach the server; after three minutes the old version is back with `rolled_back: no_contact`. Unblock; the host reconciles and reports the roll-back (A-19).
4. With a long job running: `sudo kill -9 <worker pid>`. The job's container is still there; the restarted worker adopts it; the job finishes (A-21, `KillMode=process`).

### Part 5 — Removal (A-14 to A-16)

1. With a long job running: `sudo running-man-worker remove`. It names the job and waits; when the job has finished it goes on (A-15).
2. Afterwards: step 1 of Part 1 prints nothing; `docker ps -a --filter label=io.get2know.running-man` is empty; GitHub's runner list has none of this host's; the dashboard shows the host as unpaired with its records (A-14).
3. On another host: disconnect the network to the server, run removal. The machine is clean; the last line says to revoke the host on the dashboard (A-16).

### Part 6 — Findings and write-up (A-20, A-24 to A-28, A-30 to A-34)

- A-30: watch the release run: a draft until the last job; then the owner turns on **Settings → General → Releases → immutable releases** and tries to replace an asset.
- A-31, A-32: Part 1 is to be run as an ordinary user outside the `docker` group. Count the password prompts. Afterwards `sudo ls -l /var/lib/running-man/.config/running-man/` and `ls ~/.config/running-man` (the latter must not exist). Repeat on another machine as `root`.
- A-33: on a mirror (`RUNNING_MAN_RELEASE_BASE`), replace one worker and the matching line of `SHA256SUMS`; paste the dashboard's line.
- A-34: A-21's step with `KillMode=process`, then with `mixed` in a drop-in; `journalctl -u running-man-worker` for what systemd said.

- A-20: the processor's model and flags of the oldest machine on which the worker ran, and of any on which setup refused.
- A-24: the unit as installed; whether any hardening line had to go.
- A-25: the release page shows six assets; `gh attestation verify` on each; what `curl -sIL` shows for the download's final host.
- A-26: a Linux ARM64 machine, if there is one.
- A-27: carry the worker and `SHA256SUMS` to a machine without a route to GitHub; `./running-man-worker-linux-x64 setup`.
- A-28: save the outputs (the `--json` records are best); run `bun scripts/scan-evidence.ts specs/*/evidence`; fill the report.

## C. Live acceptance, increment B — **LIVE VALIDATION PENDING**

Report: [evidence/acceptance-report-b.md](./evidence/acceptance-report-b.md).

### What you need

- A server at a published 0.9.0 or later, and at least **three** hosts set up with an earlier release ≥ 0.8.0 (two will do for everything but SC-014's count); one host still on 0.6.0.

### Checks

1. **B-13** — upgrade the server. Nothing changes on any host for an hour.
2. **B-01** — each card shows its worker's version beside the server's.
3. **B-02** — update an idle host. Time from the confirmation to the new version shown.
4. **B-03** — start the long job on a host; update that host. The card says it is waiting for that job, with the link. The job finishes with its own result; then the host is on the new version and takes the next job.
5. **B-04** — the same, and cancel while it waits: the host takes work again at once.
6. **B-05** — block GitHub on one host; update it. It ends as failed, "cannot reach the release"; its runners were never withdrawn.
7. **B-06** — on a host using the mirror, make the new worker fail after the switch (as A-18). The card shows the roll-back and its cause.
8. **B-07** — update all, one at a time, with a job running somewhere. Record, every ten seconds, how many hosts are held and how many serve.
9. **B-08** — the same with the first host arranged to roll back: the others are not begun.
10. **B-09** — the 0.6.0 host shows why it cannot update and a command; running that command adopts it; it can then be updated from the dashboard next time.
11. **B-10** — leave a host behind for 24 hours without touching anything. It is still behind.
12. **B-11**, **B-12** — restart a host while its update waits, and once more just after the switch; pull a host's power just after the switch and read what the card says after 15 minutes.
13. **B-14** — export, scan, write up.

## D. Live acceptance, increment C — **LIVE VALIDATION PENDING**

Report: [evidence/acceptance-report-c.md](./evidence/acceptance-report-c.md).

1. **C-10** — upgrade the server; images, maxima and limits are what they were.
2. **C-01** — each card shows processors and memory as measured, and a proposal; compare with the machine.
3. **C-02** — change a host's maximum and limits on its card. Time until shown as in force. Start a runner; `docker inspect` shows the processors and memory given.
4. **C-03** — ask for more processors than the machine has, and for memory beyond it: both refused with the figures; `limits.json` and `resources.json` unchanged.
5. **C-04** — `running-man-worker remote-settings off` on a host; the card shows the fields as set on that host only.
6. **C-05** — drain a host, give it an image of its own, resume; the image is verified there; a job on its label runs in that image (`docker inspect` on the runner container).
7. **C-06** — change the pool's default image while that host is serving and the others are drained: accepted.
8. **C-07** — give a host an image with no build for its architecture: held on that host only.
9. **C-08** — pair a host with two extra labels and an image in the dialog: it has them at once.
10. **C-09** — with three or more hosts, read the table against the cards; put one host out of contact and hold another: both rows say so.
11. **C-11** — export, scan, write up.

## E. Spot checks at any time

```sh
sudo -u running-man running-man-worker status          # how it is installed; whether it can update itself; the last update
sudo -u running-man running-man-worker update status
systemctl cat running-man-worker                       # the unit as installed
cat /opt/running-man/install.json                      # what setup created
ls -l /opt/running-man                                 # versions/, current, known-good
```

## Status

Every check of sections B, C and D is **LIVE VALIDATION PENDING**. Nothing in this guide has been run on a real machine.
