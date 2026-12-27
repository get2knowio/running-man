# Research: Add and Update a Runner Host with One Command

**Spec**: [spec.md](./spec.md) · **Date**: 2026-12-27

Decisions are numbered R1 to R14. Each says what was decided, why, what else was weighed, and how sure the facts are. R14 ranks the decisions the owner is most likely to want to overrule and lists what truly needs the owner.

## Sources and how far each can be trusted

| Mark | Meaning |
| --- | --- |
| **code** | Read in this repository on `main` at 0.6.0 (the file is named). As sure as reading is. |
| **branch** | Read on `origin/claude/worker-app-rust` (feature 007, draft). Not changed by this feature. |
| **read** | From the vendor's documentation or source as remembered and, where possible, re-read; **not tried**. Each has a row in an acceptance report. |
| **owner** | The owner's decision of 2026-12-27. Not re-opened. |

Nothing in this design was run against a real `systemd`, a real `launchd`, a real release download or a processor without AVX2. There was no such machine where it was written.

## R0 — What is on `main` today

| Fact | Where | Mark |
| --- | --- | --- |
| The worker is one program built three ways: `bun-darwin-arm64` → `running-man-worker`, `bun-linux-x64` → `running-man-worker-linux-x64`, `bun-linux-arm64` → `running-man-worker-linux-arm64` | `package.json` `build:worker*` | code |
| A release is a tag `v<version>` with the three programs and `SHA256SUMS` (`sha256sum` format); the image is built in a parallel job; assets are uploaded with `--clobber` after the release already exists | `.github/workflows/publish.yml`, `release.yml`, `docs/releasing.md` | code |
| The final image copies `src/`, `shared/` and `package.json` only | `Dockerfile` | code |
| Pairing: the operator's `POST /api/pairing` returns `running-man-worker pair '<token>'`; the token is `rmpair1.` + base64url of `{url, code}`; the code is 160 bits, single-use, 10 minutes, and issuing a new one expires the previous unused one; only its hash is stored | `src/routes/api.ts`, `src/db/pairing.ts`, `shared/protocol.ts` | code |
| So **the pairing code is on a command line today**, as the one positional argument of `pair` | `worker/main.ts` | code |
| The host credential arrives only in the pairing answer; it is kept in the login Keychain on a Mac (written through `/usr/bin/security`), or in `worker.json` mode `0600` (Linux always; a Mac with `--token-store file`) | `worker/main.ts`, `worker/keychain.ts`, `worker/state.ts` | code |
| On a Mac `service install` writes a per-user LaunchAgent that runs `<this program> run`, `KeepAlive` unless it exited successfully, `AbandonProcessGroup` so that a dead worker's `docker run` children — and with them the jobs — are left alone and adopted by the next worker | `worker/service.ts` | code |
| On Linux `service …` prints a pointer to a documented unit and does nothing; that unit has no `KillMode`, so `systemd`'s default applies | `worker/platform/linux.ts`, `docs/linux-worker.md` | code |
| When the worker is told to stop (SIGTERM, Ctrl-C) it **removes every runner container first, including one running a job** | `worker/loop.ts` (end of `runLoop`), `docs/mac-worker.md` | code |
| A new worker process always reconciles before anything is started on its host; containers it finds are adopted | `src/routes/worker.ts` (`resync`), `worker/loop.ts` | code |
| The worker's poll carries `workerVersion`; the server records a change as a host event; the snapshot has `worker: { version, match, supported }` per host | `src/routes/worker.ts`, `src/core/snapshot.ts` | code |
| A poll answer the worker does not know is treated as "nothing to do" | `worker/loop.ts` (`default:`) | code |
| A host's maximum (`limits.json`, 1 to 8) and what each runner is given (`resources.json`: CPUs, memory, process limit, hardening) are **set on the host and by nothing else**; the worker reports them; `capacityRefusal` compares them with the engine's `NCPU` and `MemTotal` | `worker/limits.ts`, `worker/resources.ts`, `shared/resources.ts` | code |
| `ResourceReport` exists in the worker protocol and is "parsed and not used by this release" | `shared/protocol.ts` | code |
| The runner image is one setting; changing it needs every host drained | `src/routes/api.ts` (`PUT /settings`), 008 FR-031 | code |
| Stored-data changes: seven, append-only; the next is 8 | `src/db/schema.ts` | code |
| The docs test requires the sentence "a host's maximum is set on that host" in two guides | `tests/integration/docs.test.ts` | code |
| Feature 007: a Rust engine and app; `protocol/` holds fixtures both languages are tested against; its FR-069 says the app "MUST NOT update itself, MUST NOT look for updates, and MUST NOT contact any address other than the paired server's"; its release adds a signed `.dmg` and a zipped engine | `specs/007-worker-menu-bar-app/` | branch |

## R1 — How the pairing code reaches the command

**Decision.** The code is never a command-line argument again.

1. The dashboard's line gives the pairing token to the script as an **environment assignment in front of the script's own invocation** (`RUNNING_MAN_PAIR='rmpair1.…' sh "$d/install.sh"`).
2. The script never puts it in an argument. It starts the worker's `setup` with the token **on standard input** and removes the variable from the environment it passes on.
3. With no variable set, the script **asks at the terminal** (`/dev/tty`, echo off). The dialog offers this two-step form under "Ask for the code on the machine instead".
4. `running-man-worker pair` gains `--code-stdin`; the positional form stays for compatibility and for scripts that already use it, and the guides stop showing it.

**Why not the prompt as the only way.** It is the safest: the code touches neither the process list nor the shell's history. But it makes "one command" into "one command and one paste", and the owner asked for one command for many machines. The environment form keeps one paste and removes the exposure that matters: an argument is readable by **every local user** through the process list for as long as the command runs; a process's environment is readable only by that user and the administrator. What remains is the shell's own history file and the terminal's scroll-back, which belong to the person who typed it, for a code that is spent seconds later and dead after ten minutes.

**The threat, stated.** Someone who reads a live code before it is redeemed can pair *their* program as a host and would then be handed one-job runner configurations for the connected repository. The mitigations in place are unchanged — single use, ten minutes, a new code ending the old one — and the operator sees a host they did not expect. On a host dedicated to runners there is no other local user to read anything.

**Alternatives.** (a) Keep the argument: simplest, existing practice, rejected for the process list. (b) A file with the token: one more thing to delete. (c) The code typed by hand: 27 characters of base32 would be possible, but the token also carries the server's URL; not worth a second format.

**The credential** is not touched by any of this: it is returned by the server to the worker's own HTTPS request and written by the worker to the Keychain or the private file, as today (code). On Linux the pairing runs as the service account, so the file is that account's from the start.

## R2 — How the script is published, pinned and trusted

**Published.** `scripts/install.sh` in the repository is uploaded, byte for byte, as the release asset `install.sh`. It carries its version on one line (`VERSION=…`), which a test compares with `package.json`. `SHA256SUMS` lists the three workers **and the script**.

**Pinned.** The dashboard shows a URL that names the server's version: `https://github.com/get2knowio/running-man/releases/download/v<version>/install.sh`. Never `latest`: the host must get the worker that matches the server.

**Trusted — what can and cannot be said.**

- **A script cannot verify itself.** Whatever it checks, it checks after it is already running.
- So the *command* checks it, against a SHA-256 that the **server** states. The image carries a copy of `scripts/install.sh` (one `COPY` line); the server hashes it at start and puts the hash in the command. The copy is never served — a test asserts that no route returns it. The script is thereby trusted exactly as far as the server the operator already runs and whose image they already pulled, and a release asset swapped later no longer matches.
- The script checks the **worker** against the release's `SHA256SUMS` (the owner's decision). That proves the download is intact and is the asset the release lists. It does **not** prove the release was not tampered with: whoever can replace a worker asset can replace the checksum file beside it. The script, pinned by the server, cannot be replaced that way; the worker can.

**What would close the remaining gap, weighed.**

| Option | What it adds | Cost | Verdict |
| --- | --- | --- | --- |
| **Build attestations** (GitHub artifact attestations: signed provenance tying each asset to the workflow run and commit that built it) | Anyone can check that an asset was built by this repository's release workflow | One step in `publish.yml` and two permissions. Checking on a host needs the `gh` program or a Sigstore verifier there | **Generate them in increment A; do not depend on them.** A mini PC has no `gh`. The guide shows the by-hand check. Verifying inside the worker is a follow-up (R13) |
| **Checksums pinned by the server** (the image carries the checksums of the workers built for its version; the script, and later the update, must match both the release's file and the server's) | A worker asset replaced after the release no longer installs anywhere — the same protection the script already has | The image must be built *after* the workers, and the checksums copied into it; a server built from a checkout has none | **Recommended as the next hardening, and not in this step**: it means the server states a checksum in an update instruction, which goes beyond "the server sends a version" as decided. It needs the owner's word (R14) |
| **Immutable releases** (a repository setting under which a published release's assets cannot be changed) | Removes "replaced later" for everyone, with no code on the host | The workflows upload assets *after* publishing, with `--clobber`; they would have to create a draft, upload, then publish — and re-running a failed publish would no longer work | Follow-up (R13); it is a repository setting, so it is the owner's (read; not tried) |
| A detached signature with a project key (minisign, cosign with a key) | Independent of GitHub | A key to keep, rotate and lose | Rejected for now: attestations give the same without a key |

**Piping into a shell.** The command downloads to a file, checks, then runs. It does not pipe `curl` into `sh`: a pipe cannot be checksummed first, and a cut-off download would run half a script. As a second defence the script's whole body is a function called on its last line.

**The command** (Linux; macOS uses `shasum -a 256`):

```sh
d=$(mktemp -d) && curl -fsSL -o "$d/install.sh" https://github.com/get2knowio/running-man/releases/download/v0.7.0/install.sh && echo "<sha256>  $d/install.sh" | sha256sum -c - >/dev/null && RUNNING_MAN_PAIR='rmpair1.…' sh "$d/install.sh"
```

It needs `curl` or `wget`, `sha256sum` or `shasum`, `mktemp`, `uname`, `sh`. The script says which is missing.

**A server that is not a release** (built from a checkout): its version has no release, the URL answers 404, `curl -f` fails, nothing runs. The dialog says that the one-line command needs a published release.

**Where downloads come from.** `github.com` redirects release downloads to a second GitHub host (read; the name has changed over the years, so the guides say "where GitHub serves release downloads from" and name what `curl -v` shows). A host's firewall must allow both.

**A fork or a mirror.** The script and the worker read the base address from a constant. The script accepts `RUNNING_MAN_RELEASE_BASE` (HTTPS only, or loopback for tests); the worker remembers it in its install record for later updates. It is set on the host by the host's administrator and **never by the server**.

## R3 — Old mini PCs: which processors the Linux x64 worker runs on

**The problem.** `bun build --compile --target=bun-linux-x64` produces a program that needs AVX2 — processors from 2013 on, and not the low-power Celeron, Pentium and Atom chips that fill small old machines even when newer. On those it dies with "Illegal instruction" before printing anything. Bun's `bun-linux-x64-baseline` target needs only the 2008-era set (SSE4.2, POPCNT) (read; not tried).

**Decision.** From 0.7.0 the **one** asset `running-man-worker-linux-x64` is the baseline build. No second asset.

- *Why one and not two.* Two assets mean the script must choose, the updater must choose again the same way, and `SHA256SUMS` and every guide name both. The worker waits on the network and on containers; nothing it does is helped by AVX2.
- *What setup measures.* `/proc/cpuinfo` flags: `sse4_2` and `popcnt` must be present, otherwise it refuses (`cpu_too_old`) with the processor's name as measured. This is a measurement, not a name: no list of chips.
- *The catch-all.* After the checksum passes, the script runs the worker once (`--version`) and compares the answer with the version it expects. A program that cannot run here — a processor the flags missed, a C library that is not GNU's, a 32-bit userland on a 64-bit kernel, a `noexec` temporary directory — is refused (`not_runnable`) with what the system said, before anything is installed.

**Related facts, not this feature's to fix, each an acceptance finding:** the runner inside the job container is a .NET program with processor requirements of its own (read: recent .NET needs about the same 2008-era set); a 64-bit kernel with 32-bit userland on small ARM boards; and Linux distributions built on a C library other than GNU's, which Bun's Linux builds do not run on (out of scope, R13).

**ARM64** has one build and no levels that matter here. **macOS**: Apple Silicon only, as since 0.2.0; an Intel Mac and a translated process are refused by measurement, as today (code).

## R4 — Updating a host: replace, check, way back, and what the protocol needs

### The layout

A worker installed by setup lives in a directory per version, with two pointers (symbolic links):

```text
<program root>/
├── versions/0.7.0/running-man-worker
├── versions/0.8.0/running-man-worker
├── current     -> versions/0.8.0     # what the service starts
├── known-good  -> versions/0.7.0     # what last had an accepted contact with the server
└── install.json                      # what setup created (for repair and removal)
```

`<program root>` is `/opt/running-man` on Linux, owned by the service account, and `~/Library/Application Support/running-man` on a Mac. Switching is `rename(2)` of a freshly made link over `current`: it happened or it did not.

**The program is owned by the account that runs it.** On Linux that account is in the `docker` group and so already controls the machine (R5); letting it replace its own program gives it nothing it lacked, and avoids a second, root-owned component that fetches from the network. This is the reason the worker can update itself without administrator rights. It is re-examined when rootless engines are supported (R13).

### The steps (the contract's U1 to U9)

1. **Fetch** the worker for the target version and `SHA256SUMS` from the release, into `versions/<target>.staging/`.
2. **Verify** the SHA-256. A mismatch removes the staging directory and ends the update; nothing else has changed.
3. **Self-test**: the *running* worker starts the *staged* one as `update selftest --expect <target>`. It must run on this machine, print that version, read the pairing and the credential, and be accepted by the server on `GET /worker/v1/hello` (an authenticated request with no effect; new, R4 "protocol"). This happens **before** anything is switched, while the host is still serving, and it catches most of what "does not start or cannot reach the server" means.
4. **Quiesce**: the host must hold no runner. From the dashboard the server arranges that (below). Locally, `update` refuses while a runner is busy unless `--wait`.
5. **Switch**: write `update.json` (`id`, `from`, `to`, `switchedAt`, `starts: 0`); rename `versions/<target>.staging` to `versions/<target>`; repoint `current`.
6. **Restart** the service. With no runner left, the worker's usual "remove my runners first" on stop has nothing to remove.
7. **Confirm**: the new worker, at its **first accepted poll**, marks the update confirmed, repoints `known-good`, removes every version except the running one and the one before, and tells the server.
8. **Or roll back** — three independent ways, so that it works even when the new program cannot run at all:
   - **The guard.** Before every service start, the *known-good* program runs `update guard`. If an update is switched and unconfirmed, it counts the start; on the third start, or once five minutes have passed since the switch, it repoints `current` to `known-good` and records `rolled_back: did_not_start`. On Linux this is the unit's `ExecStartPre=`; on a Mac the login service starts a three-line shell launcher that runs the guard and then `exec`s `current` (launchd has no pre-start hook). The guard is the *old* program, which is known to run.
   - **The new worker itself.** If it runs but has had no accepted contact three minutes after the switch, it repoints `current`, records `rolled_back: no_contact` (or `credential_unreadable`, `refused_by_server`), and exits with an error so that the service starts the old one.
   - **By hand**: `running-man-worker update rollback` does the same on request.
9. The old worker, started again, finds the record, **says so** (`status`, the log, and the server), and serves.

*Unverified*: that `ExecStartPre=` runs on every restart as assumed; that a login service restarted by `launchd` re-runs its launcher; the restart intervals (`RestartSec=5`; `ThrottleInterval` 30 s), which decide how fast the third start comes. Each is a live check.

*A false roll-back* happens when the server is down for everyone during the three minutes. It costs one repeated update and nothing else; preferred to a host that sits on a new version unable to tell anyone.

### What the server sends, and what it never sends

Through the answer to the host's own authenticated poll, and no other way:

```jsonc
{ "command": "update", "updateId": "upd_…", "version": "0.8.0", "action": "prepare" }   // fetch, verify, self-test; go on serving
{ "command": "update", "updateId": "upd_…", "version": "0.8.0", "action": "apply" }     // switch and restart; refused by the worker if it holds a runner
{ "command": "update", "updateId": "upd_…", "version": "0.8.0", "action": "cancel" }    // drop what was staged
```

A version and an identifier. No program, no script, no address, no checksum (R2 weighs the last). The address is built by the worker from its own constant and the version, which must look like `MAJOR.MINOR.PATCH`. The worker reports each outcome with `POST /worker/v1/updates/:id/events` and repeats it until the server has answered.

### The server's side (increment B)

```text
requested → preparing → waiting → applying → done
                │           │         ├→ rolled_back (cause)
                └→ failed   └→ cancelled   └→ not_returned → done | rolled_back
```

- `preparing`: the host is **not** held; it serves while it downloads. A failure here leaves it untouched.
- `waiting`: the server starts nothing on the host and withdraws its idle runners — the same path as a drain — **without changing the operator's desired state**, as feature 007 does for "paused by its owner". It waits for the host to report no runner. No time limit: a job is never cut short for an update. The card names the job and since when.
- `applying`: sent only when the host's own report shows no runner; the worker checks again and answers `busy` if one appeared, which returns the update to `waiting`.
- The restart is an ordinary worker restart: a new session, reconciliation before anything is started (code). The update is `done` at the worker's `confirmed` event, and the hold is released.
- `not_returned`: no event 15 minutes after `apply`. The host is out of contact anyway; the card says to look at the machine and names `status` and the service's log.

### A job that is running

Never touched. Stopping the worker removes its runners (code), so the design does not stop the worker while one exists. The alternative — let the worker die *without* removing its containers and have the new one adopt them, as after a crash — would make an update faster and was rejected: it relies on behaviour of `launchd` and `systemd` towards orphaned `docker run` children that has never been observed on a real machine (008's A-12; 004's R11), and an update is not worth a job.

### Update all

A run holds the hosts' updates in order. One at a time: the next host begins `preparing` only when the previous is `done`. A `failed`, `rolled_back` or `not_returned` host **stops the run** — a release that does not start on one mini PC probably does not start on its twin — and the rest stay as they were. Hosts that cannot update (below) and hosts out of contact are skipped, each with its reason. "All at once" is a choice in the dialog whose confirmation says that the pool may stop serving; it exists because a pool with nothing running can be done in a minute.

Order: hosts with no busy runner first, then by name — the idle ones are done before a long job on another is waited for.

### Workers that cannot update themselves

The worker reports, in each poll, an **install report**: whether its layout and its service are the managed ones and whether it can update itself, with a reason if not. A worker that sends no such report is older than 0.7.0.

| What the server sees | Shown on the host | What to run on the machine |
| --- | --- | --- |
| No install report (≤ 0.6.0) | "This worker cannot update itself (it is older than 0.7.0)" | The setup line without a code: it adopts the pairing and moves the worker into the managed layout (FR-031) |
| `layout: manual` or `service: manual` | "The worker was installed by hand" | The same |
| `program_not_writable` | "The worker cannot replace its own program" | The same, or fix the ownership it names |
| `prepare` failed with `no_route_to_release` | "This host cannot reach the release on GitHub" | Carry the two files over; `running-man-worker update --from <directory>` |
| `release_not_found`, `asset_missing` | "There is no published worker of this version for this host" | Nothing to run: the release is at fault |

No instruction is ever sent to a worker without an install report (FR-076). Such a worker would ignore it (code), but the server does not rely on that.

**From 0.7.0 on, no hand visit.** The worker's half — layout, guard, the local `update`, and acting on the instruction — is in increment A, so that a host set up with 0.7.0 is updated from the 0.8.0 dashboard. The server's half is increment B. Until B is released, `sudo -u running-man running-man-worker update` on the machine does the same thing.

### Feature 007

The app's engine will follow the same steps. Two things differ, and the contract marks them as bindings rather than steps: the program is a signed bundle, so "replace" swaps the bundle and "verify" adds the platform's own signature check; and 007's FR-069 forbids the app from contacting anything but the paired server. An operator-started update contacts GitHub, so that rule needs rewording when the app gains updating. It is the owner's decision and is listed in R14; this feature does not change 007's documents.

## R5 — Administrator rights on Linux

**What needs them**: creating the service account; adding it to the `docker` group; creating `/opt/running-man` and giving it to the account; writing the unit under `/etc/systemd/system`; `systemctl daemon-reload`, `enable`, `start`; and acting *as* the service account (pairing must be done by the account that will keep the credential).

**What does not**: measuring the machine, downloading, verifying, running the verified program once.

**Decision.**

1. The script runs as whoever typed it. It measures, downloads, verifies and test-runs **without** rights.
2. It hands over to the verified worker's `setup`, still without rights. `setup` looks at what is already there, then prints what needs administrator rights and why — including the sentence that the service account will be in the `docker` group and therefore controls the machine — and starts itself again **once** through `sudo` (`sudo <verified worker> setup --system`), the token still on standard input. `sudo` asks for the password at the terminal.
3. `setup`, as the administrator, does only the list above. For everything that talks to the network or to the engine — the engine check, pairing, the first start — it becomes the service account (`runuser -u running-man -- …`), so the pairing request, the credential file and every `docker` command are that account's.
4. Already root: no question is asked. No `sudo` and not root: refused (`privileges_unavailable`) with the single command to run as root.
5. On a Mac none of this applies: the account step is "not applicable" and nothing outside the user's home is written.

**Alternatives.** (a) `curl … | sudo sh`: the whole script, the download and the unverified program's first run as root — rejected. (b) A user-level `systemd` service with lingering, no service account: fewer rights at setup, but the owner decided on a dedicated service user, and the pairing would then live in a person's home. (c) Ask for rights step by step: several password prompts for no gain.

**The service account**: `running-man`, a system account, home `/var/lib/running-man`, shell `nologin`, no password. The pairing, the limits and the journal live in its `~/.config/running-man/`, mode `0700`, the credential file `0600` — the same files as today, in another home. An account of that name that setup did not create is refused (`account_exists`), with `--account <name>` to choose another. Setup records in `install.json` whether it created the account, so that removal deletes only its own.

**Root-equivalence, said where it is decided.** The line printed before `sudo`:

> The worker runs as a user of its own, `running-man`, which is added to the `docker` group. Anyone who can use Docker on a machine can take control of it. Use this machine for runners only.

**Day-to-day commands** need the service account's files, so they are run as it: `sudo -u running-man running-man-worker status`. Setup's summary prints these lines. `setup`, `remove` and `service install|uninstall` are run by the administrator. A link in `/usr/local/bin` points at the current program.

## R6 — The service: `systemd`, `launchd`, and a reboot

### Linux (`service install`, new)

```ini
[Unit]
Description=Running Man worker
After=network-online.target docker.service
Wants=network-online.target docker.service

[Service]
User=running-man
Group=running-man
SupplementaryGroups=docker
Environment=RUNNING_MAN_SERVICE=systemd
ExecStartPre=/opt/running-man/known-good/running-man-worker update guard
ExecStart=/opt/running-man/current/running-man-worker run
Restart=on-failure
RestartSec=5
KillMode=process
TimeoutStopSec=70
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=/opt/running-man /var/lib/running-man

[Install]
WantedBy=multi-user.target
```

- **`Restart=on-failure`** mirrors the Mac's "restart unless it exited successfully": a worker that stops because its credential was refused exits successfully after recording why, and must stay stopped (code).
- **`KillMode=process`** is the `systemd` counterpart of `AbandonProcessGroup`. With the default, a worker that dies takes its `docker run` children with it; they pass the signal on and the jobs are cancelled. The documented unit of 0.6.0 has the default, which is very likely a defect of that unit (008's A-12 has not been run). With `process`, only the worker is signalled; on a deliberate stop the worker removes its runners itself, as on a Mac, within the 60 seconds it has always been given (`TimeoutStopSec=70`). (read; not tried)
- `Wants=docker.service` rather than `Requires=`: when the engine restarts the worker should notice and reconcile, as it does on a Mac, not be stopped.
- The hardening lines confine the worker's own process and are honest window-dressing next to membership of the `docker` group; they cost nothing. If any of them stops `docker` from working on a real machine it is dropped (a live check).
- Logs go to the journal (`journalctl -u running-man-worker`); `service logs` reads it. The Mac's log file sink is used only there.
- `service install` needs the administrator; run otherwise, it refuses with the command. `service status` works for anyone.
- Detection is a measurement: `systemd` is "present" when `/run/systemd/system` exists, not when a distribution's name suggests it.

### macOS (changed only in what it points at)

The LaunchAgent of 0.4.0 stays (code), with two changes: its program is the launcher in the managed layout (guard, then `exec` the current worker), and it is written by `setup` as well as by `service install`. A LaunchDaemon — which would start at boot without a login — was rejected: the container engines for the Mac run in a user's session and the credential is in that user's login Keychain.

**So "survives a reboot" on a Mac means: after a restart, once its user is logged in.** For an unattended Mac that means automatic login, which is the Mac owner's choice; setup says so and does not switch it on.

**Making the fetched worker runnable on a Mac.** A file fetched with `curl` carries no quarantine mark, so Gatekeeper does not ask about it; and Apple Silicon runs only signed code, where an ad-hoc signature is enough. Whether the cross-built worker carries a valid ad-hoc signature has not been observed. Setup therefore checks (`codesign --verify`) and, where that fails, signs the installed copy ad hoc (`codesign --force --sign -`) — a local act on a file whose download was already verified. It never tells anyone to disable a security setting. Feature 007's signed and notarized app replaces this. (read; not tried — a live check)

## R7 — A runner image per host

**Decision.** `hosts.runner_image` — empty means "the pool's default". `settings.runner_image` stays the default.

- **Effective image** of a host: its own if set, otherwise the default. Everything that today reads the setting for a host — the `check` instruction, the `start` instruction, the holds for `image` and `architecture` — reads the effective image instead. Both instructions already carry the image reference (code), so **the worker does not change** for this.
- **Verification** is what it is today, per host and per offering: the server asks the host to check the effective image; the host measures machine, process, engine, image and runner program and they must agree; a failure holds that host's offering only.
- **Changing a host's image** needs that host drained, like its label. **Changing the default** needs only the hosts that use the default to be drained; hosts with their own are not asked.
- Validation is the existing `isValidImageRef`. An override equal to the default is stored as "none".
- At pairing, the image may be given in the dialog and is stored with the pairing code, like the name and the label.

**Alternative**: an image per offering. Not needed until a host has two offerings that this release can run; `host_offerings` can take the column then.

This closes 008's deferred item 3.

## R8 — Defaults from measurement, and changing them from the dashboard

### What is measured

What the engine says it has: `NCPU` and `MemTotal` of `docker info` — the machine itself on Linux, the engine's virtual machine on a Mac. This is the same measurement the existing limits are checked against (code), so a proposal can never be refused by the check it will later face. One rule, `fitsMeasurement`, is used for the proposal's own guarantee, for values given to setup, and for values asked from the dashboard; it is stricter than the command line's existing check, which lets the machine's owner give runners memory limits that together exceed the engine's.

### The proposal

```text
reserve      = max(1 GiB, 15 % of memory)            # left to the machine and the engine
usable       = memory − reserve
runners      = clamp(min(floor(cpus / 2), floor(usable / 4 GiB)), 1, 8)
cpus each    = floor(cpus / runners)                 # at least 1
memory each  = floor(usable / runners), down to a multiple of 256 MiB
```

| Machine | Proposed |
| --- | --- |
| 2 CPUs, 4 GiB | 1 runner: 2 CPUs, 3 GiB |
| 4 CPUs, 8 GiB | 1 runner: 4 CPUs, 6.75 GiB |
| 4 CPUs, 16 GiB | 2 runners: 2 CPUs, 6.75 GiB each |
| 8 CPUs, 32 GiB | 4 runners: 2 CPUs, 6.75 GiB each |
| 16 CPUs, 64 GiB | 8 runners: 2 CPUs, 6.75 GiB each |

`runners × cpus each ≤ cpus` and `runners × memory each ≤ memory − reserve`, always. Where the memory for one runner would fall below 1 GiB the proposal is still made and marked with a warning. Runners keep their own processors, as today (`cpusetFor`, code), which is why processors are divided and not shared.

Two processors and four gibibytes per runner is a judgement — about what a hosted runner for a private repository offers — and is the first thing to change if the owner's jobs are lighter or heavier (R14).

### Where the values live

**Unchanged: on the host**, in `limits.json` and `resources.json`, enforced by the worker. Three writers, one store:

1. **Setup** (increment A) writes the proposal on a host that has no values yet, says what it set and from which figures, and accepts `--max`, `--cpus`, `--memory` in its place — refused when they exceed the measurement. On a host that has values it changes nothing.
2. **The command line** on the host, as today.
3. **The dashboard** (increment C): the operator's values go to the host as an instruction, `{ "command": "configure", "requestId": …, "maxRunners": 2, "cpus": 2, "memoryBytes": … }`. The worker checks them against its own measurement — runners × processors and runners × memory, less the reserve, never above what it measured — writes the same two files, and answers. The server keeps the request and its result, not the values; the card shows what the host *reports*, which is already in every poll (code).

*Why not keep them on the server and send them with each start.* The host must refuse what it cannot carry whatever the server believes, so the check lives on the host either way; two stores would then have to agree. One store, on the machine that enforces it, cannot disagree with itself. It also keeps the guides' sentence "a host's maximum is set on that host" true: the dashboard asks; the host sets.

**The owner of a machine keeps the last word.** `running-man-worker remote-settings on|off` decides whether the worker accepts `configure` at all. Set up by this feature: on, said at setup. Paired before it (a Mac someone also works on): off until its owner turns it on — the rule of 003 that only the Mac's owner raises its maximum is not changed behind anyone's back.

**Not from the dashboard**: hardening and the process limit. Turning hardening off lets jobs gain privileges on that machine; that stays a decision made at the machine.

**Server-side check.** Before sending, the server refuses values that exceed the host's last resource report, with the figures, so that the operator is told at once. The host's own check is the one that counts.

This gives every host what 008's increment B planned for the built-in host alone (`dashboard_max`, `runner_cpus_milli`, `runner_memory_mb`); when that increment is built it uses this mechanism and no longer needs those columns (R12).

## R9 — The fleet view and the host cards

**Decision.** A table above the cards, shown when two or more hosts are paired. One row per host; activating a row scrolls to its card. The cards stay as they are and keep every control. A switch narrows the table to rows that need attention.

| Column | From |
| --- | --- |
| Name | `host.name` |
| Kind | paired or built in; the operating system the worker measured |
| Architecture | measured; never from a label |
| Offers | offerings, with "not supported by this release" where so |
| Labels | the host's own, then the extra ones |
| Capacity | wanted / maximum |
| Running | idle and busy runners |
| Contact | in contact, or out of contact since when |
| Worker | version; same as, behind or ahead of the server's; update state (increment B) |
| Attention | the reasons of FR-094, most urgent first, in words |

Everything is derived from the snapshot the cards already use; the server computes the attention list once (`src/core/fleet.ts`) so that the table, the cards and an export cannot disagree. No new rule.

**Alternatives.** A separate page: one more place to look. Replacing the cards: a row cannot hold a host's controls and records.

In increments A and B the existing cards carry the new facts (removal help; versions and the update button). The table is increment C because it needs nothing the others do not already produce, and they do not need it.

## R10 — Removal: order, and what "leaves nothing behind" covers

**Order** (the contract's X1 to X9), chosen so that an interruption at any point leaves something that removal can finish:

1. **Drain**: `POST /worker/v1/leave { "action": "drain" }` — the server drains every offering of this host, as the dashboard's Drain does, and answers how many runners remain and which jobs. The running service goes on receiving its instructions and withdraws idle runners. Removal waits for the count to reach zero, naming the jobs it waits for.
2. **Unpair**: `POST /worker/v1/leave { "action": "unpair" }` — the server does what Unpair on the dashboard does: removes the host's registrations from GitHub, revokes the credential, keeps the records.
3. **Stop** the service.
4. **Containers**: every container and network carrying Running Man's label (the existing `cleanup`), and the runner images recorded as pulled by the worker, where no other container uses them.
5. **Service**: disable and remove the unit, reload; on a Mac unload and remove the login item and the launcher.
6. **Credential**: the Keychain item or the file.
7. **Files**: state, journal, logs, the program root, the link in `/usr/local/bin`.
8. **Account** (Linux): the service account and its home — only if `install.json` says setup created it.
9. **Report**: what was removed, and what was left on purpose.

**Not waiting.** `remove --now` names the running jobs, asks for a typed confirmation, then unpairs with `force` (the server treats it as Revoke) and continues; the jobs end with the containers. Never without the option and the answer.

**Server unreachable, or the credential already refused** (the host was unpaired on the dashboard first): steps 1 and 2 report "not applicable" with the reason, the machine is cleaned, and the last line says to revoke the host on the dashboard if it is still listed.

**Left on purpose, and said**: the container engine and its configuration; the `docker` group; images the worker did not pull; an account setup did not create; the host's records on the server, which Unpair keeps.

**Who may ask to leave.** Only the host itself, with its own credential. A stolen credential could unpair its own host — less than what it could already do.

## R11 — Security review

What each step defends, and what it does not.

| # | Threat | Defence | Left over |
| --- | --- | --- | --- |
| 1 | A tampered **script** (asset replaced, download altered) | The dashboard's command checks the script against a SHA-256 the server states, before running it; HTTPS to GitHub | A compromised server image. Then the operator has larger problems: the server holds the GitHub credentials |
| 2 | A tampered **worker** asset | SHA-256 against the release's `SHA256SUMS`, before the worker runs for any purpose; at setup by the pinned script, at update by the installed worker | **A release whose assets and checksum file were both replaced.** Not defended in this step. Attestations are published for a by-hand check; server-pinned checksums and immutable releases are the recommended next steps (R2) |
| 3 | A truncated or partial download | Downloaded to a file and checksummed; the script's body runs only from its last line | — |
| 4 | The **pairing code** read by another local user | Never an argument; environment of one process, then standard input; or a no-echo prompt. Single-use, ten minutes, superseded by the next code | The typing user's own shell history, for a code already spent |
| 5 | The **host credential** exposed | Only in the pairing answer over HTTPS; written by the worker to the Keychain or a `0600` file owned by the service account; never an argument, an environment variable, a log line or output; the log is scrubbed as today | Root on the host, and — on Linux — the service account itself and anyone in the `docker` group |
| 6 | Something that merely reaches the server **adds itself as a host** | Unchanged: only a code issued by a signed-in operator creates a host. `leave` and `hello` need a host's own credential; `update` and `configure` are answers to an authenticated poll | — |
| 7 | A compromised **server** installs code on hosts | The server can name only a version. The host builds the address itself and accepts only a release asset that matches the release's checksums. No address, program or checksum is taken from the server | A compromised server can start updates and hand out one-job configurations — as it could before. It cannot make a host run a program that is not a published release of this project |
| 8 | A **downgrade** to a vulnerable worker | The target is always the server's own version; an operator cannot name another; a compromised server could name an older *published* version | Accepted; noted. A floor ("never below the version that is known good") is a possible follow-up |
| 9 | Setup run as root does too much | Rights are asked for once, after download and verification, with what they are for; pairing and every engine command run as the service account | The verified worker's `setup` does run as root for five named actions; it is the program whose checksum was just checked |
| 10 | The **service account** as a way to root | Stated, not defended: membership of the `docker` group is root-equivalent. The account cannot log in and has no password. The machine is to be dedicated to runners | A job that escapes its container reaches the engine and so the machine. Hardening (on by default since 0.5.1) narrows the ways out. Rootless engines are the follow-up |
| 11 | The service account can **rewrite its own program** | Deliberate (R4): it is already root-equivalent; in exchange no root-owned updater fetches from the network | When rootless engines arrive this is no longer free and must be decided again |
| 12 | An update that **bricks a host** | Self-test before the switch; guard run by the old program before every start; self-roll-back without contact; two versions always kept; the pairing and limits never touched | A release that passes the self-test, reaches the server and then misbehaves. It is confirmed like any other. "Update all" one at a time, stopping at the first failure, limits how far a bad release spreads |
| 13 | An update or a removal **ends a job** | An update switches only when the host holds no runner, checked by the server and again by the worker. Removal waits unless told not to, by option and confirmation | — |
| 14 | An update happens **without anyone asking** | No timer, no setting, no reaction to a release. Only `POST` by a signed-in operator with a confirmation creates an update; recorded with the operator | — |
| 15 | The dashboard **overloads a host** | A request beyond the last measurement is refused by the server; the host checks again against its own; hardening and the process limit cannot be changed remotely; a machine's owner can switch remote settings off | — |
| 16 | An **image** that is not what the host can run | Unchanged: verified natively on each host before any start; per-host images go through the same check | — |
| 17 | A **mirror** address as a way in | `RUNNING_MAN_RELEASE_BASE` is read on the host only, HTTPS only, and never sent by the server | Whoever administers the host could already replace the worker |
| 18 | Secrets in **evidence** | No new secret is shown anywhere. The setup line contains the single-use token: the dialog shows it once and removes it when redeemed (code); exports never contain it; the scan runs over saved evidence | — |

`SECURITY.md` gains: what the checksums prove and do not; the service account; that a Linux host is to be dedicated; the update path and who can start it.

## R12 — Versions and numbers; order with 008-B, 007 and 005

**The code's convention**: one minor release per increment (008: A as 0.6.0); stored-data changes are append-only and numbered by position; `release.yml` refuses a version that already has a tag.

| Increment | Release | Stored-data change |
| --- | --- | --- |
| A — setup, repair, removal, local update | 0.7.0 | none |
| B — update from the dashboard | 0.8.0 | 8 |
| C — per-host defaults, fleet view | 0.9.0 | 9 |

**The clash.** 008 pencilled its increment B (the built-in local host) as 0.7.0 with change 8. Nothing of it is built, and it is gated on three owner decisions. 008's own rule settles it: "whichever merges second takes the next number", and "the first setup task stops if `main` has moved" (008 research R9, tasks T074). This feature therefore claims the numbers above; when 008-B is taken up it renumbers to whatever is next — and its change shrinks, because this feature's increment C supplies the dashboard-set maximum, the per-runner limits and the resource report for every host (R8). 008's documents are not edited by this feature; an issue records the renumbering and the overlap (R13). Each increment here begins with a task that stops if `main`'s version or schema is not what it expects.

**007** (worker app, draft): no clash in stored data. Its engine must gain what this feature adds to the worker — the install report, `leave`, `hello`, the `update` and `configure` instructions — and its `protocol/` fixtures are where the lifecycle vectors of this feature live (`protocol/host-lifecycle/`), in its conventions. If 007 merges first, this feature's worker work is done in the new engine as well as, or instead of, the old one; the contract does not change. Terms are aligned with 007: *machine*, *engine*, *interface*, *local maximum*, *pause* (the machine owner's) versus *drain* (the operator's); this feature's "held for an update" is a third, separate reason nothing starts, shown as such.

**005** (macOS jobs, paper): untouched. A Mac host set up by this feature gains that offering later like any Mac.

**Compatibility kept**: a 0.6.0 worker against a 0.7.0, 0.8.0 or 0.9.0 server works unchanged (every addition is optional on the wire, as since 008); a 0.7.0 worker against a 0.6.0 server pairs and serves, and its `hello` self-test treats "not found" as "this server is older" and passes on a successful poll instead.

## R13 — Deferred, to be filed as issues

1. **Rootless container engines for Linux hosts** — a service account that is not root-equivalent; re-decide who owns the worker's program (R4, R11).
2. **Verify build attestations on the host** before a worker is installed or switched in.
3. **Worker checksums pinned by the server** — the image carries its version's checksums; setup and update must match both. Needs the owner's word on the wording of "the server sends only a version" (R2).
4. **Immutable releases** — draft, upload, publish; the repository setting.
5. **Setup, update and removal from the Rust worker app's window**, following `contracts/host-lifecycle.md`; reword 007's FR-069 for operator-started updates.
6. **Renumber 008 increment B** and drop from its stored-data change what increment C here supplies.
7. **Linux hosts without `systemd`**, and distributions whose C library is not GNU's.
8. **A mirror or an offline bundle for fleets that cannot reach GitHub**, beyond carrying two files.
9. **A version floor for updates**, so that a host is never moved below a version marked as fixing a vulnerability.
10. **Hand over running jobs across a worker restart** (adopt instead of wait), once the service managers' behaviour towards a dead worker's children has been observed (008 A-12).
11. **Hardening and the process limit from the dashboard**, if ever wanted, behind a confirmation of its own.
12. **A runner image per offering**, when a host has two that a release can run.
13. **Windows hosts.**
14. **Correct the 0.6.0 unit in `docs/linux-worker.md`** (`KillMode`) for anyone who keeps a hand-written unit — superseded by the managed service, and to be confirmed by a live check first.
15. **Fleet-wide settings**: apply one proposal or one image to several hosts at once.

Closed by this feature, from 008's list: a managed service for the Linux worker (11); a runner image per host (3). Already closed by 0.5.1: limits for runners on paired hosts (4).

## R14 — Decisions the owner may want to overrule, and what needs the owner

### Made here, ranked by how likely they are to be overruled

1. **The code travels in the script's environment on one pasted line** (R1), with the prompt as the offered alternative — not the prompt as the default. Overrule to: prompt by default (safer, two pastes).
2. **The server states only a version in an update, and no checksum** (R2, R4), so a release whose assets *and* checksum file were replaced is not caught. Overrule to: server-pinned checksums now (needs the image built after the workers).
3. **The worker's half of updating ships in increment A** (R4), making A the largest increment, so that no host needs a hand visit at 0.8.0. Overrule to: a smaller A, and one `update` typed on each host later.
4. **A host's maximum and limits stay on the host; the dashboard asks** (R8), and hosts paired before this feature refuse the dashboard until their owner allows it. Overrule to: values kept on the server; or remote settings on for every host.
5. **"Update all" stops at the first failure** (R4). Overrule to: carry on and report at the end.
6. **An update waits for running jobs with no time limit and never hands a job over** (R4). Overrule to: a deadline after which the operator is asked.
7. **One Linux x64 worker, the baseline build** (R3). Overrule to: two assets and a choice at setup.
8. **The proposal's runner size: 2 CPUs and 4 GiB, 15 % reserve** (R8).
9. **The service account owns and may replace the worker's program** (R4, R11).
10. **`KillMode=process`, `Restart=on-failure`, `Wants=` rather than `Requires=`** in the unit (R6) — until a real machine says otherwise.
11. **The account's name and the paths**: `running-man`, `/opt/running-man`, `/var/lib/running-man` (R5).
12. **Removal deletes the runner images the worker pulled** (R10).
13. **The fleet view is a table above the cards, from two hosts up, and arrives in increment C** (R9).
14. **Releases 0.7.0, 0.8.0, 0.9.0; stored-data changes 8 and 9; 008-B renumbers** (R12).
15. **Hardening and the process limit are not settable from the dashboard** (R8).

### Needs the owner

- **"Survives a reboot" on a Mac** is met as "after a restart and login" (R6). If the owner needs a Mac that serves with nobody logged in, that is a different service and a different place for the credential, and it does not fit Docker Desktop or OrbStack.
- **Feature 007's rule that the app contacts only the paired server** must change for the app to update itself as this contract says (R4). Reword it, or keep the app updated by hand.
- **Repository settings**: attestations need two permissions in the release workflow (in this feature's tasks); immutable releases are a setting only the owner can turn on, and need the workflow change first (R13).
- **Whether a release must be cut for 0.6.0 first.** The one-line command exists from 0.7.0. Hosts on 0.6.0 run the 0.7.0 setup line once to become managed.

### Could not be met as written

- **"Verifies it against the release's published checksums before running anything"** holds for the worker. The script itself runs before it can verify anything; it is checked by the command, against the server's checksum, instead (R2).
- **"Without leaving half an install behind"** holds for every refusal. One case is deliberately different: when the code was spent and the pairing stored and a *later* step fails, undoing would strand a host on the server; setup keeps the pairing and says that running the command again completes it (FR-029).
- **"Leaves no service, credential, runner or container behind"** is met on the machine. The host's *records* stay on the server, as Unpair has always kept them, and the engine is not Running Man's to remove.
