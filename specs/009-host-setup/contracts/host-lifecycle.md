# Contract: The Host Lifecycle — Setup, Update, Removal

**Spec**: FR-007 to FR-011, and every requirement that names a step · **Research**: R1, R3, R4, R5, R6, R10

This is the **one contract** for what happens on a machine when it becomes a host, moves to another version, and stops being a host. It is written without regard to what carries it out. Two things will:

- the command line (`running-man-worker setup | update | remove`, and `install.sh` for the first steps) — this feature;
- the Rust worker app's window (feature 007) — later, with the same steps, order, results and refusals.

A change to a step, its place, a result or a reason is a change to this file **and** to the vectors in `protocol/host-lifecycle/` (§7), in the same commit. An implementation that passes the vectors follows the contract.

## 1. Results

Every step reports exactly one:

| Result | Means | Procedure |
| --- | --- | --- |
| `done` | The step changed something. It says what. | continues |
| `already` | Nothing needed changing. | continues |
| `not_applicable` | The step has no meaning here. It says why. | continues |
| `warning` | Done, and there is something the person should know. | continues |
| `refused` | A named reason (§5) with its sentence: what was measured, what would fix it. | **ends**; what this run created is undone (§6) |
| `failed` | Something unexpected. The system's own message, scrubbed. | **ends**; as refused |

A person reads one line per step:

```text
[ 4/14] Checksum: done — running-man-worker-linux-x64 matches SHA256SUMS of v0.8.0
[10/14] Offer: done — linux/x64/docker-container (Docker 27.3, 4 CPUs, 7.6 GiB)
[11/14] Pair: refused [pairing_expired] — This pairing code has expired. Ask for a new command in the dashboard.
```

A program reads one JSON object per line (`--json`, or the app's own channel):

```jsonc
{ "procedure": "setup", "step": "verify", "index": 4, "of": 14, "result": "done",
  "detail": "running-man-worker-linux-x64 matches SHA256SUMS of v0.8.0", "changed": [] }
{ "procedure": "setup", "step": "pair", "index": 11, "of": 14, "result": "refused",
  "code": "pairing_expired", "detail": "This pairing code has expired. Ask for a new command in the dashboard." }
```

`changed` lists what the step created or altered, as `kind:path-or-name` (`file:/etc/systemd/system/running-man-worker.service`, `account:running-man`). No record ever contains the pairing code or the host credential; `detail` passes through the existing scrubber.

**Exit codes** of the command line, unchanged in meaning from 0.6.0: `0` every step `done`, `already`, `not_applicable` or `warning`; `2` refused; `1` failed; `3` reserved for `check`.

## 2. Setup — `S1` to `S14`

One procedure for a new machine, a machine that is already a host (repair), and a machine paired by hand with an earlier worker (adoption). The *state found* in `S6` decides which results the later steps give; the order never changes.

| # | Step | Does | Carried out by | Refuses with |
| --- | --- | --- | --- | --- |
| S1 | `platform` | Measures: operating system (`uname -s`); architecture (`uname -m`); on a Mac that the process is not translated and the chip is Apple Silicon; on Linux x64 the processor's flags, which choose between the two x64 workers (§9); the service manager present | script | `unsupported_os`, `unsupported_arch`, `not_apple_silicon`, `translated`, `cpu_too_old`, `no_service_manager` |
| S2 | `engine` | A container engine's command is present and answers. An engine that refuses **this user** is not refused here: the step is `done`, says so, and `S10` asks as the account that counts | script | `engine_missing`, `engine_not_answering` |
| S3 | `fetch` | Downloads the worker for the measured machine and `SHA256SUMS`, for this version, from the release | script | `release_not_found`, `asset_missing`, `download_failed`, `no_route_to_release` |
| S4 | `verify` | Where the command stated the server's value: compares the SHA-256 of `SHA256SUMS` with it. Then compares the worker's SHA-256 with the line of `SHA256SUMS` that names it. On refusal deletes the downloads | script | `server_checksum_mismatch`, `checksum_mismatch`, `checksum_missing` |
| S5 | `runnable` | Runs the verified worker once; it must answer with this version | script | `not_runnable`, `wrong_version` |
| S6 | `existing` | Finds what is already here: nothing; a managed install (paired or not); a pairing made by hand. Reads `install.json`, which anyone may read; needs no rights. Refuses where a worker it did not install would be replaced without its pairing being kept: one that holds its run lock with no service of the service's name, or (Linux) a unit of the service's name with no install record and no pairing in the typing user's home | worker | `other_worker_running` |
| S7 | `privileges` | Says what needs administrator rights and why, and that the service account controls the machine; then obtains them **once** (the worker starts itself again through `sudo`, the code still on standard input). Never as, or inside a shell of, the service account. **One record**: `done` is reported by the part that was given the rights, `refused` by the part that asked; never both | worker | `privileges_unavailable`, `privileges_declined` |
| S8 | `account` | Creates the service account; adds it to the engine's group | worker | `account_exists`, `engine_group_missing` |
| S9 | `program` | Puts the worker into the managed layout: `versions/<v>/`, `current`, `known-good`, `install.json`; makes it runnable | worker | `busy`, `cannot_sign` |
| S10 | `offer` | **As the account the service will run as**: the engine answers, is local, is native to the machine; at least one offering this release can run. Reports what is offered and the engine's CPUs and memory | worker | `engine_denied`, `engine_remote`, `engine_not_native`, `nothing_offered` |
| S11 | `pair` | **As the account the service will run as, whoever typed the command.** Where a pairing is stored: asks the server whether it is still accepted, and does nothing else. Otherwise takes the code from standard input; pairs once; stores the credential in that account's store | worker | `credential_refused`, `code_missing`, `pairing_invalid`, `pairing_expired`, `pairing_used`, `machine_already_paired`, `host_ceiling`, `name_taken`, `label_taken`, `server_unreachable`, `credential_store_unusable` |
| S12 | `defaults` | Proposes a maximum and per-runner limits from what `S10` measured; writes them where the host has none; or checks given ones | worker | `limits_exceed_measurement` |
| S13 | `service` | Installs, enables and starts the service | worker | `service_install_failed` |
| S14 | `contact` | Waits up to 60 s for the service's first accepted contact with the server; prints the summary | worker | — (a `warning` when the service has not reported in time, with where to look) |

**Order, and why it is this one.** Everything that can refuse without having changed anything comes first (`S1`–`S5`). The engine is looked at twice on purpose: `S2` cheaply, before a download; `S10` properly, as the service account, **before the code is spent**. `S11` is the only step that changes anything on the server. After it, a failure does not undo the pairing (§6).

**What each state found gives.**

| Step | Nothing here | Managed, paired, healthy (second run) | Managed, something broken | Paired by hand (adoption) |
| --- | --- | --- | --- | --- |
| S6 `existing` | `done` "nothing installed" | `already` "paired as <name>" | `already`, naming what is wrong | `done` "found a pairing made by hand, as <name>" |
| S8 `account` | `done` | `already` | `done` if the group membership was lost | `done` |
| S9 `program` | `done` | `already`; or `done` when this command's version is newer **and no runner is busy**; else `refused busy` | `done` | `done` (refused `busy` while a runner is busy) |
| S11 `pair` | `done` | `already` — **the code is not read and not sent** | `already` | `already` — the pairing, limits and journal are moved to the service account |
| S12 `defaults` | `done` "set …" | `already` — nothing changed | `already` | `already` — the values it had are kept |
| S13 `service` | `done` | `already` | `done` | `done`; an earlier unit or login item is stopped and disabled first |

**Never pairs twice.** If a stored credential is accepted by the server, `S11` is `already` whatever code was given. If it is refused (`credential_refused`), setup stops and names removal: it does not replace a pairing by itself.

**By hand, without the script** (a machine that cannot reach GitHub): `running-man-worker setup` run from a directory that holds the worker and `SHA256SUMS` performs `S1`, `S2`, then `S4` on itself, then `S6` onward. `S3` is `not_applicable`.

### 2.1 Before any step: a pairing code is never an argument

Owner decision, 2026-12-27. An implementation's `setup` and `pair` take the pairing code from standard input or from a prompt that does not show it, and from nowhere else. A command line that has any word after `pair` or `setup`, or a pairing code anywhere among its arguments, is refused **before `S1`**: before anything is read from the machine, run on it, or sent.

- Exit code 2. No step record, in plain lines or with `--json`: standard output is empty.
- Standard error is the sentence of `code_as_argument` (§5) and nothing else. The argument is never repeated, in whole or in part.
- The argument is not decoded and not used; a code that also waits on standard input is not read; no request is made, so the server does not count the code as used. The sentence still tells the person to treat it as exposed and to ask for a new command.
- It holds whatever the machine is and holds: a new machine, a managed host, a host paired by hand, any user.

`vectors/code-as-argument.json` lists command lines and what must be true after each (§7). It applies to every implementation of the worker's command line, and to an app's own equivalent: a pairing code is never placed on the command line of any process it starts.

## 3. Update — `U1` to `U9`

| # | Step | Does | Refuses with |
| --- | --- | --- | --- |
| U1 | `able` | The install is the managed one; the service is the managed one; the program can be replaced by the worker; no other update is in progress; the target differs from what runs; for an instruction from the server (increment B), the target is not older than what runs unless the instruction says an operator asked for that; the target is not below a version floor the worker knows (its own release's, and the one the server's release states in `hello`). With `--drain`: not together with `--from` (refused before anything is measured or sent), and the server says in `hello` that it can drain (asked before anything is fetched) | `drain_with_from`, `drain_unsupported`, `layout_not_managed`, `service_not_managed`, `program_not_writable`, `update_in_progress`, `already_current`, `downgrade_refused`, `below_floor` |
| U2 | `fetch` | As `S3`, the asset chosen by measuring again (§9), into `versions/<target>.staging/` when the service does it for the server's instruction, `versions/<target>.cli.staging/` when the command does it; each stager removes only its own | as `S3`, and `no_space` |
| U3 | `verify` | As `S4`: the worker against `SHA256SUMS`, **and** against the expected checksum where one was given (by the server, or by hand) | as `S4` |
| U4 | `selftest` | The running worker runs the staged one: it starts; it is the target version; it reads the pairing and the credential; the server accepts it (`GET /worker/v1/hello`) | `not_runnable`, `wrong_version`, `credential_unreadable`, `refused_by_server`, `server_unreachable` |
| U5 | `quiesce` | The host holds no runner. From the dashboard the server arranges it and tells the host when; locally the step refuses unless told to wait, or with `--drain` hands the rest to the server (`not_applicable`) | `busy`, `drain_unsupported`, `drain_refused` |
| U6 | `switch` | Records the update; `versions/<target>` in place; `current` repointed | — |
| U7 | `restart` | The service is restarted on `current` | — |
| U8 | `confirm` | The new worker's first accepted poll: the update is confirmed; `known-good` repointed; all but two versions removed; the server told | — |
| U9 | `rollback` | **Only instead of U8.** `current` repointed to `known-good`; the service runs the previous version; the cause recorded and told | reports `rolled_back` with `did_not_start`, `no_contact`, `credential_unreadable`, `refused_by_server` or `by_hand`; or with `never_switched` where the new program was never started (nothing was put back, or only the link) |

- `U1`–`U4` change nothing that runs. A refusal there removes the staging directory and leaves the host serving on its version.
- `U6` is the point of no return for cancelling, not for undoing.
- `U8` and `U9` are carried out by a different process from `U1`–`U7` — the new worker, or the old one started again — and are reported by whichever is running.
- The update never alters the pairing, the credential, the limits, the journal or the service's definition, and never ends a runner. `U7` in particular: the running worker starts again only at a contact at which the machine holds no running runner container, and until then says that it waits; the time the guard and the new worker count from (below) begins at that restart, not at `U6`.
- `--to` is a version (`MAJOR.MINOR.PATCH`) before it is any part of a path: anything else is refused and nothing on disk is looked at for it.
- Another release base is only what the environment of the command says (`RUNNING_MAN_RELEASE_BASE`, HTTPS or loopback). It is said in the output, never stored, and never read from `install.json`.

**Timing** (constants in `protocol/host-lifecycle/constants.json`): the guard rolls back on the **third** unconfirmed start or **5 minutes** after the switch; a running new worker rolls itself back after **3 minutes** without an accepted contact.

**The guard.** Before every start of the service, the program `known-good` points at is run as `update guard`. It reads the update record; with none, or a confirmed one, it does nothing. It never fails the start. A record that says `switched` while `current` does not point at its target — the machine stopped between recording and switching — is settled at once as `rolled_back` with the cause `never_switched` (the new program was never started: this is no roll-back, and `update status` and the server say so), and nothing is repointed; one whose target `known-good` already points at — the machine stopped between confirming and recording — is settled as `confirmed`.

## 4. Removal — `X1` to `X9`

| # | Step | Does | Notes |
| --- | --- | --- | --- |
| X1 | `drain` | Asks the server to drain this host; waits until it holds no runner, naming the jobs it waits for | `not_applicable` when the server cannot be reached or refuses the credential **and no runner container is running on the machine**. Where the server cannot be asked and one is: refuses with `busy_declined`, naming them, unless `--now` was given and the confirmation typed. With `--now`: names the jobs, asks for a typed confirmation, does not wait. Refuses with `busy_declined` when the person says no |
| X2 | `unpair` | Asks the server to unpair this host: registrations removed from GitHub, credential revoked, records kept | `not_applicable` as X1; the summary then says to revoke the host on the dashboard |
| X3 | `stop` | Stops the service and waits until it has ended | `already` when it was not running |
| X4 | `containers` | Removes every container and network marked as Running Man's, and the runner images the worker pulled where nothing else uses them | a `warning` names anything the engine would not remove |
| X5 | `service` | Removes the unit or the login item, and the launcher | |
| X6 | `credential` | Removes the Keychain item or the credential file | |
| X7 | `files` | Removes state, journal, logs, the program root, the link in `/usr/local/bin` | |
| X8 | `account` | Removes the service account and its home. `install.json` is the service account's to write, so what it says is checked before the administrator acts on it: the name must be a user name, and the account must be one as setup makes them (its home under `/var/lib`, no login shell) | `not_applicable` on a Mac; `already` when setup did not create the account, or it is not such an account; it is then left and named |
| X9 | `report` | What was removed; what was left on purpose: the engine, its group, other images, the records on the server | |

Removal needs administrator rights where setup did, asked for the same way after `X2`. Run again, every step is `already`. Run on a machine that was never a host, it reports that there is nothing to remove and exits 0.

## 5. Reasons

Identifiers are stable; sentences are the product's wording and live in `shared/lifecycle.ts`, one function per reason taking what was measured.

| Code | Sentence (shape) |
| --- | --- |
| `unsupported_os` | "This is <uname -s>. A runner host is Linux or macOS." |
| `unsupported_arch` | "This machine reports <uname -m>. A runner host is x64 or ARM64." |
| `not_apple_silicon` | "This Mac is not Apple Silicon (<measured>). A Mac host needs it." |
| `translated` | "This terminal runs under translation (<measured>). Open a native one." |
| `cpu_too_old` | "This processor (<model name>) lacks <flags>. The worker needs them." |
| `no_service_manager` | "No systemd was found (/run/systemd/system). The worker can be run by hand: <pointer>." |
| `engine_missing` | "No container engine was found (`docker` is not on the PATH). Install Docker Engine first; Running Man does not install it." |
| `engine_not_answering` | "`docker info` did not answer: <message>." |
| `release_not_found` | "There is no release v<version> of Running Man. The one-line setup needs a published release." |
| `asset_missing` | "Release v<version> has no worker for <os>/<arch> (<asset>)." |
| `download_failed`, `no_route_to_release` | "Could not download <asset>: <message>." / "This machine cannot reach GitHub's release downloads. <by-hand pointer>" |
| `checksum_mismatch` | "<asset> does not match SHA256SUMS of v<version>. Nothing was run. The download was deleted." |
| `checksum_missing` | "SHA256SUMS of v<version> does not list <asset>." |
| `server_checksum_mismatch` | "<file> of v<version> is not the one this server was built with. Nothing was run. The download was deleted." |
| `not_runnable` | "The verified worker does not run on this machine: <message>." |
| `wrong_version` | "The worker says it is <actual>, not <expected>." |
| `credential_refused` | "This machine is paired as <host>, and the server no longer accepts that pairing. Remove it first: <removal command>." |
| `other_worker_running` | "A worker that this command did not install is running here (<pid>). Stop it first." |
| `privileges_unavailable` | "This needs administrator rights and there is no `sudo`. As root, run: <command>." |
| `privileges_declined` | "Administrator rights were not given. Nothing was changed." |
| `account_exists` | "An account named <name> exists and was not created by setup. Choose another with `--account <name>`." |
| `engine_group_missing` | "There is no `docker` group, or the engine's socket is not its (<measured>). Setup does not change the engine's configuration." |
| `busy` | "A runner is busy on this host (<job>). Drain the host first, or wait." |
| `drain_unsupported` | "This server is older and cannot drain a host for an update. Nothing was changed. Without `--drain`, `update --wait` switches when the host holds no runner: drain it in the dashboard first and resume it afterwards." |
| `drain_refused` | "The server did not take the update: <message> Nothing was changed." |
| `cannot_sign` | "macOS will not run the worker and it could not be signed here: <message>." |
| `engine_denied` | "The account <name> cannot use the container engine: <message>." |
| `engine_remote`, `engine_not_native`, `nothing_offered` | the sentences of `check` in 0.6.0, unchanged |
| `code_missing` | "No pairing code was given. Ask for a command in the dashboard." |
| `code_as_argument` | Not a step's refusal: said before any step (§2.1). "A pairing code is never accepted on a command line. Nothing was sent to the server and nothing was paired. …", then why (other users of the machine can read an argument; the shell's history keeps it; treat the code as exposed and ask the dashboard for a new command) and the accepted ways, `pair`, `pair --code-stdin` and `setup`. The full text is in `reasons.json` |
| `pairing_invalid`, `pairing_expired`, `pairing_used`, `machine_already_paired`, `host_ceiling`, `name_taken`, `label_taken` | the server's sentences of 0.6.0, unchanged |
| `server_unreachable` | "Could not reach <url>: <message>." |
| `credential_store_unusable` | the sentence of `pair` in 0.6.0 for the Keychain, unchanged |
| `limits_exceed_measurement` | the sentence of `capacityRefusal` in 0.6.0, unchanged |
| `service_install_failed` | "The service could not be installed: <message>." |
| `layout_not_managed`, `service_not_managed` | "This worker was installed by hand. Run the setup command once: it keeps the pairing." |
| `program_not_writable` | "The worker cannot replace its own program (<path>, owned by <owner>)." |
| `update_in_progress` | "An update to <version> is in progress on this host." |
| `already_current` | "This host already runs <version>." |
| `downgrade_refused` | "This host runs <running>, and <version> is older. An older version is installed only when it is asked for as one." |
| `below_floor` | "<version> is below <floor>, the lowest version a host may be moved to: a release that fixes a vulnerability in the worker set that floor. Update to <floor> or later." |
| `drain_with_from` | "`--drain` and `--from` cannot be used together: with `--drain` the running service fetches the version from the release itself, so the carried files would be verified and thrown away. Nothing was changed. On a host that cannot fetch the release: drain it in the dashboard, run `update --from <directory> --wait`, and resume it afterwards." |
| `no_space` | "Not enough space in <path> for the new version." |
| `credential_unreadable`, `refused_by_server` | "The new worker could not read the pairing." / "The server did not accept the new worker." |
| `busy_declined` | "A job is running and removal was not confirmed. Nothing was changed." |

A reason not in this table may not be invented by an implementation; it is added here and to the vectors first.

## 6. What a refusal leaves behind

- A procedure keeps, in memory and in `install.json`, what **this run** created.
- On `refused` or `failed` in **setup before `S11` has succeeded** (an unexpected error of a command included): everything this run created is removed in reverse order — the program root, the account (if created), the downloads — and nothing that existed before the run is touched. The machine is as it was.
- On `refused` or `failed` in **setup after `S11` succeeded**: the pairing is kept, with the program and the account. The last line says that running the same command again completes the setup; no code is needed, since the machine is paired.
- On a **repair**, nothing is ever removed: what was right stays, what the run fixed stays fixed.
- On **update**: a refusal in `U1`–`U5` removes the staging directory only.
- On **removal**: there is nothing to undo; a step that fails is named, and running removal again continues.

## 7. Machine-readable form — `protocol/host-lifecycle/`

In the conventions of feature 007's `protocol/` directory (generated by a Bun script from `shared/lifecycle.ts`, committed, checked for staleness in CI; nothing in it is specific to a language):

```text
protocol/host-lifecycle/
├── steps.json        # procedures → ordered steps: id, title, who, the reasons it may refuse with
├── reasons.json      # code → sentence template and its placeholders
├── constants.json    # timings (guard starts, minutes), paths per platform, the proposal's figures
├── glossary.json     # every word a scenario's `given`, `after` and `command` is written in, and what it means
├── macos.json        # the macOS-guest offering (specs/005): its key, its ceiling, the measured keys, every hold with its sentence
└── vectors/
    ├── setup.<scenario>.json            # fresh (Linux, macOS), as root, second run, adoption
    ├── setup.refused.<scenario>.json    # those of §2 that a stand-in machine can be put into
    ├── update.ok.json
    ├── update.refused.<scenario>.json   # checksums, not managed, `--drain` with `--from`, below the version floor
    ├── update.never-switched.json       # the guard settling a switch that was recorded and never made
    ├── remove.<scenario>.json
    ├── remove.refused.<scenario>.json
    ├── assets.json                      # measured machine → the worker it takes, or the refusal (§9)
    ├── code-as-argument.json            # command lines refused before any step (§2.1), and what is true afterwards
    ├── proposal.json                    # machine sizes → proposed maximum and limits
    └── macos-offering.json              # the macOS-guest offering: facts → the hold and the verdict, a case for each decline
```

A scenario is: the machine as found and what is true of it afterwards, each as a list of words defined in `glossary.json`; the command line; whether a pairing token arrives on standard input; and the expected exit code and list of steps with their results and reason codes (§1). The words are deliberately not the answers of particular commands: how a harness brings a machine into the state a word names is the implementation's own.

**What the vectors do not cover in this increment**, and the TypeScript tests alone hold: the refusals of the script's steps `S1`–`S5` (covered for the script in `scripts/install.test.ts`, and `assets.json` for the choice of worker); the pairing refusals of `S11`; `U8` and `U9` with each rollback cause but `never_switched` (`update.never-switched.json` has that one, as the guard settles it); the guard's other interrupted-update case of §3 (confirmed and not recorded); `drain_unsupported` and `drain_refused`, which need a server that answers in a particular way (`worker/lifecycle/update.test.ts`); and the floor a server states in `hello` (the vector has the worker's own). An implementation in another language must take those from this document until scenarios for them exist.

No vector contains a real code or credential; placeholders are typed as in 007's fixtures (`<PAIRING_CODE>`, `<HOST_TOKEN>`).

## 8. What differs per platform and per carrier (bindings, not steps)

| | Linux, command line | macOS, command line | The worker app (007), later |
| --- | --- | --- | --- |
| `S3`–`S5` at setup | the script | the script | `not_applicable`: the app is installed and running when it sets up |
| `S7`, `S8` | `sudo` once; the account `running-man` | `not_applicable` | the platform's own request for rights, where a platform needs any |
| Program root | `/opt/running-man` | `~/Library/Application Support/running-man` | the app bundle; "switch" replaces the bundle; "verify" adds the platform's signature check |
| Credential | a `0600` file of the service account | the login Keychain | 007's `CredentialStore` |
| Service | a `systemd` system unit; the guard is `ExecStartPre=` | a per-user login item that starts a launcher: guard, then the current worker | 007's `LoginItem` |
| "Starts again after a restart" | at boot, no login | when its user logs in (the owner: "After login is enough") | as the platform's login item does |
| Where the release is fetched from | fixed in the script and the worker; never named by the server | the same | the same: the app fetches from the project's GitHub release itself (007's FR-069 to be reworded on its branch) |
| The code reaches `S11` | standard input, from the script's environment or a prompt | the same | typed or pasted into the window; never an argument of any process |

What may **not** differ: the steps, their order, the result each reports, the reasons and their sentences, what is undone on a refusal, the timings of §3, and the choice of asset (§9).

## 9. Which worker a machine gets — by measurement, at setup and again at update

| Measured | Asset |
| --- | --- |
| Linux, x86-64, `avx2` among the processor's flags | `running-man-worker-linux-x64` |
| Linux, x86-64, no `avx2`, `sse4_2` and `popcnt` present | `running-man-worker-linux-x64-baseline` |
| Linux, x86-64, `sse4_2` or `popcnt` missing | refused `cpu_too_old` |
| Linux, ARM64 | `running-man-worker-linux-arm64` |
| macOS, Apple Silicon, not translated | `running-man-worker` |

`protocol/host-lifecycle/vectors/assets.json` holds the table as cases. Installed, the program is always `versions/<v>/running-man-worker`, whichever asset it came from.

## 10. From the operator's own login (FR-101)

Whoever types the command — an ordinary user outside the engine's group, a member of it, or `root` — the result is the same host: the credential in the service account's private file and in nobody else's home; the engine checked as that account; administrator rights asked for once; no second shell; no account switched by hand. `vectors/setup.fresh-linux-x64.json` is run from a login outside the engine's group; `vectors/setup.as-root.json` from `root`.
