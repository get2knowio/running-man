# Contract: Worker API (changes to 008's)

Base: `specs/008-runner-host-pool/contracts/worker-api.md` (`/worker/v1`). Everything added is optional on the wire: a 0.6.0 worker works unchanged against every server of this feature, and a worker of this feature works against a 0.6.0 server.

**Standing rule, restated for this feature.** The server never sends a program, a script or an address to a host, and never opens a connection to one. Since the owner's second round it states checksums — in `hello`, and in the update instruction of increment B — which a host requires **in addition to** the release's own. Every instruction is an answer to the host's own authenticated poll.

## Increment A (server 0.8.0, worker 0.8.0)

### `GET /worker/v1/hello` — new

Authenticated with the host credential. No effect: it does not count as contact, does not supersede a held poll, takes no instruction.

```jsonc
200 { "serverVersion": "0.8.0", "hostId": "host_…", "name": "mini-3", "deploymentLabel": "running-man-3",
      "checksums": { "running-man-worker-linux-x64": "<sha256>", "…": "…" },       // of release/SHA256SUMS in the image; absent where the image has none
      "supports": ["update_drain"],       // as built (issue 043): what a worker may ask of this server, by name. Absent: a server from before it said so, judged by its version (below). An unknown name is ignored
      "updateFloor": "0.13.2",            // as built (issue 044): the version floor for worker updates of this server's release; absent where it sets none
      "runnerImage": "ghcr.io/…@sha256:…" } // as built after 0.12.0: the image this server starts runners from (the one its operator named, or its release's default). Absent from a server before it
401 { "error": "unauthorized" }
```

`supports` is how `update --drain` learns, before it fetches anything, whether the server has `POST /worker/v1/updates`: it does not depend on how a missing route answers through a proxy. A server that lists `supports` without `update_drain`, that has no `hello`, or that lists nothing and states a version before 0.12.0, is refused `drain_unsupported` at `U1`. 0.12.0 has the route and does not list `supports`: it alone is asked as before, and a `404` or `405` from the route is `drain_unsupported` at `U5`. `updateFloor` is a constant of the release (`UPDATE_FLOOR` in `shared/release.ts`); a worker refuses a target below the higher of its own release's floor and this one (`below_floor`).

`runnerImage` is what `check` with no `--image` checks on a paired host; against a server that does not state it, the worker checks its own built-in default and says so. It is an image reference and nothing else: no program, script or address for the host to run or fetch from.

Used by: `check` with no `--image` (which image does the server start runners from?); setup `S11` on a second run (is the stored pairing still accepted?); update `U4` (the staged worker's self-test); `update` without `--version` (which version is the server's?). Against a server older than 0.8.0 it answers `404`; the worker then reports "this server is older and could not be asked" — setup gives `already` with a `warning`, the self-test passes that part, and `update` needs `--version`.

### `POST /worker/v1/leave` — new

Authenticated with the host credential. For removal (`X1`, `X2`).

```jsonc
// request
{ "action": "drain" }
// 200 — idempotent; asked again every few seconds while waiting
{ "runners": 1, "busy": [ { "runnerName": "rm-…", "jobUrl": "https://github.com/<owner>/<repo>/actions/runs/<id>/job/<id>" } ] }

// request
{ "action": "unpair", "force": false }
// 200 — the credential is revoked by this answer
{ "unpaired": true }
// 409 — runners remain and force is false
{ "error": "not_drained", "runners": 1 }
```

- `drain` does exactly what `PUT /api/hosts/:hostId/capacity` with "drain" does for every offering of that host, recorded as asked by the host itself (`requested_by = "host"`).
- `unpair` does exactly what `DELETE /api/hosts/:hostId` does; with `force: true`, what `POST /api/hosts/:hostId/revoke` does. Registrations are removed from GitHub by the server; records are kept.
- Both are refused for a built-in host (`use_disable`).

### `POST /worker/v1/poll` — request gains `install`

```jsonc
"install": {
  "layout": "managed" | "manual",        // the program is in the managed layout, or was put somewhere by hand
  "service": "managed" | "manual" | "none",
  "asset": "running-man-worker-linux-x64-baseline",   // which release asset this machine takes, as measured
  "selfUpdate": true,                     // this worker can replace itself (`update`)
  "remoteUpdate": 1,                      // as built, increment B: it takes the `update` answer below. Sent only with selfUpdate true on a managed install
  "account": "running-man",               // as built, increment B: the account the install records (a managed Linux host); `^[a-z_][a-z0-9_-]{0,31}$`, else dropped
  "root": "/opt/running-man",             // as built, increment B: the directory of a managed install; a plain absolute path, else dropped
  "updateFloor": "0.13.2",                // as built (issue 044): the version floor of this worker's release, where it sets one; MAJOR.MINOR.PATCH, else dropped. The server does not ask such a host to go below it (`409 below_floor`)
  "reason": "layout_not_managed" | "service_not_managed" | "program_not_writable"   // present when selfUpdate is false
}
```

A 0.8.0 server parses and ignores it (as `resources` has been since 0.6.0). A poll without it is a worker older than 0.8.0.

### `POST /worker/v1/poll` — the worker accepts `update` (**increment B**, moved there by the second round)

A worker that does not know this answer treats it as "nothing to do" (every worker's loop ignores a command it does not know; `worker/lifecycle/remote.test.ts` shows it for one placed by hand). **As built**, the server sends it only to a worker whose install report carries `selfUpdate: true` **and** `remoteUpdate: 1`: the workers released as 0.8.0 to 0.9.0 have the `update` command but not this handler, so a capability the worker states — not its version number — decides (`shared/update.ts`, `REMOTE_UPDATE`).

```jsonc
{ "command": "update", "updateId": "upd_…", "action": "prepare" | "apply" | "cancel",
  "version": "0.10.0", "sha256": "<of the asset this host's install report names>",
  "downgrade": true }   // present only when an operator confirmed taking a host back to an older version
```

That is all of it. There is no address, no file name and no program in it, and the worker reads no other field.

- `updateId` must match `^upd_[A-Za-z0-9_-]{6,40}$`, `version` `^\d+\.\d+\.\d+$`, and `sha256` 64 lowercase hexadecimal digits; anything else is reported as `invalid_instruction` and nothing is fetched (an unusable `updateId` is dropped in silence: there is nothing to report under).
- `prepare`: steps `U1`–`U4`, in the background; the worker goes on serving and polling. `U1` refuses a version older than the one running (`downgrade_refused`) unless `downgrade` is true, and the version already running (`already_current`). `U2` fetches `SHA256SUMS` and this machine's own asset from `https://github.com/get2knowio/running-man/releases/download/v<version>/` — the address is built into the worker; **the remote path ignores `RUNNING_MAN_RELEASE_BASE` and has no `--from`**. `U3` is the verification of the local `update` unchanged (the asset's SHA-256 is the one the release's `SHA256SUMS` lists for it) **and** the asset's SHA-256 equals `sha256` (`server_checksum_mismatch` otherwise). Both must hold; neither replaces the other. `U4` runs the staged program's self-test.
- `apply`: only for the update this worker has prepared (`apply_refused`/`not_prepared` otherwise, for instance after the worker was restarted). **As built after review**: before the switch is recorded the worker checks that what it staged is still there and hashes it again, against the release's checksum it verified and against the `sha256` of this very instruction; if it is gone or differs, or an update typed on the machine has switched and is unconfirmed, it removes its own staging and answers `not_prepared`: nothing is switched. On `not_prepared` the server sends `prepare` again **once** per update (`host_updates.prepare_again`), keeping a drain that had begun; a second `not_prepared` ends the update `failed`/`not_prepared`, whose sentence says that nothing was switched. The server also sends `prepare` again when the poll's `sessionId` is not the one that was told (`host_updates.session`): a worker that started again has nothing staged. A `waiting` update goes back to `preparing` for that, drain kept; if it is not prepared again within 15 minutes it fails as `prepare_again_timeout`. What the service stages is `versions/<target>.staging`; what the `update` command stages is `versions/<target>.cli.staging`, and each removes only its own. `U5` as a check — if it holds any runner, has a launch it has not released, or holds anything else a launch method reports through `others()` (a macOS test guest), it answers `busy` with the count and changes nothing — then `U6`, `U7`. After a `busy` the server sends `apply` again after 30 seconds, not at every poll, and shows what the worker answered.
- `cancel`: removes what was staged. After `apply` has been acted on it is ignored.
- A second `prepare` under another identifier while one is being prepared is refused: `update_in_progress`.

### `POST /worker/v1/updates/:updateId/events` — the worker reports

The worker calls it from 0.8.0; the route exists from increment B. Repeated until answered `200`; the same event twice is accepted once.

```jsonc
{ "type": "progress", "phase": "fetching" | "verifying" | "installing" | "restarting" }   // as built: what it is doing now; only the latest matters
{ "type": "prepared" }
{ "type": "prepare_failed", "code": "checksum_mismatch", "detail": "…" }        // any refusal of U1–U4
{ "type": "apply_refused", "code": "busy" | "not_prepared", "runners": 2 }
{ "type": "cancelled" }
{ "type": "confirmed", "version": "0.9.0" }                                     // by the new worker, after its first accepted poll
{ "type": "rolled_back", "cause": "did_not_start" | "no_contact" | "credential_unreadable" | "refused_by_server" | "by_hand",
  "from": "0.9.0", "to": "0.8.0",                                                // by the old worker, started again
  "switched": false }                                                            // as built (issue 041), optional and only ever false: the new program was never started
```

`switched: false` is sent with the cause `did_not_start` when the update was recorded as switching and the new program was never started (the switch failed or was cut short). A server that knows the field ends the update as `failed` with the code `never_switched`, never as `rolled_back`; a server from before it ignores the field and reads the roll-back it always read, which is why no new cause is put on the wire (that server answers an unknown cause with `400`, and the answer would be lost). A worker from before this never sends the field.

`detail` is at most 300 characters and scrubbed. A local `update` (no server instruction) reports `confirmed` or `rolled_back` under an identifier beginning `local_`; a server of increment B records it as a host event and shows it.

### `POST /worker/v1/updates` — the host asks to be drained and updated (issue #119)

`running-man-worker update --drain`. Authenticated as the host; the update is of that host and the request has no field that names one.

```jsonc
{ "version": "0.x.y", "sha256": "<of the worker this host fetched and verified>" }
// 202
{ "updateId": "upd_…", "version": "0.x.y", "state": "requested", "draining": false, "waitsItsTurn": false, "runners": 2, "busy": 1, "message": null }
```

It starts the operation `POST /api/hosts/:hostId/update` with `hold` starts, with `origin = host`. Refusals: `400 invalid_request`; `409 not_server_version` (only the server's own version), `checksum_differs` (not the checksum the server was built with for that host's asset), `already_current`, `downgrade_not_confirmed`, `cannot_update`, `run_in_progress`, `update_in_progress` (another version is in flight). The same request again answers with the update it already has; if that one was not asked to drain, it is now. **A server before this answers `404`**, and the command says the server is too old and changes nothing. A host is answered `429 too_many_requests` once it has started three updates of itself within an hour (the same request repeated is one update and is not counted); the sentence says when the next is taken and that an operator can start it in the dashboard. `confirmed` and `rolled_back` events for an update the server does not know (one typed on the machine) are written to the host's history once per identifier, a `confirmed` only for the version the host reports, and at most six an hour.

### `GET /worker/v1/updates/:updateId` — how it goes (issue #119)

The same body as above, for `--wait`. `404 unknown_update` for an update that is not this host's.

## Increment B (server 0.9.0)

**As built** (branch `claude/worker-update`; migration 11; the release number is the owner's to give — `package.json` was not changed). The server begins to **send** `update` and to **serve** the events route.

- An update exists only because a signed-in operator asked for it with `confirm: true` ([operator-api.md](./operator-api.md)). Nothing in the server creates one otherwise: not a newer server, not a schedule, not a worker.
- The target is always this server's own version. The checksum is the line for the host's asset in `release/SHA256SUMS`, which the server's image has carried since 0.8.0 (`core.config.releaseManifest`; it is what the setup command already shows). **No secret, and no network**: the server never reaches github.com for it. A server not built from a release has no such file and asks nothing: every host then shows `no_checksum` with the line to run on the machine.
- `update` is sent only to a host whose latest poll carried `install.selfUpdate: true` and `install.remoteUpdate: 1`, whose asset the manifest lists.
- `apply` is sent only when the poll being answered reports no runner at all (`runners` empty and `inventoryOk` true) and the server's records show none that has not ended.
- **Waiting does not hold by itself.** After `prepared` the host goes on serving ("update when idle") until the operator asks for "drain, then update" (`hold`), which an "update all" always does. While an update holds, or is `applying` or `not_returned`, the host is given no `start` (launch gate `updating`) and its idle runners are withdrawn with the existing `retire` (reason `host_updating`). A runner with a job is never told anything. The operator's capacity rows are not written: when the update ends, what was asked for resumes.
- A line the dashboard shows for a host names the account and the directory **only as that host's install report states them**; a worker that states neither (one that does not report `remoteUpdate`: 0.8.0 up to the release before increment B's) is shown the command alone and told to run it as the account the worker runs as. **As built after review**: what a host reports is the host's word, and one of these lines is run with `sudo`. An account is put into a line only if it matches `^[a-z_][a-z0-9_-]{0,31}$`; a directory only if it is the managed root (`/opt/running-man`, or `/Users/<name>/Library/Application Support/running-man`). Anything else yields no command and the plain sentence (`shared/update.ts` `commandAccount`, `commandRoot`).
- A cancelled or timed-out update whose worker had been told to prepare is owed a `cancel`: `host_updates.cancel_requested_at` is set until the worker answers `cancelled`, a new update is asked for, or ten minutes pass. It is read from the database at each poll, so a server started again in between still sends it.
- What the update path logs on the host or reports to the server passes through `worker/secrets.ts`, like everything the loop says. Whether the host holds a runner is the loop's `runningNow()`: "cannot tell" is never read as none — the worker answers `apply_refused`/`busy` without a count and says what it waits for.
- `prepare` and `cancel` are sent again every 30 seconds until the worker says something; a host that says nothing for 15 minutes after `prepare` fails with `prepare_timeout`, never having been held.
- 15 minutes after `apply` with nothing heard: `not_returned`. The host stays held until its worker reports (a poll on the target version is `done`; `rolled_back` is `rolled_back`) or an operator stops waiting.
- The restart is seen as any restart: a new `sessionId`, `resync`, reconciliation; nothing is started on the host before that is complete (unchanged).
- An event under another host's update, or an unknown one, is `404 unknown_update`; a body that is not one of the events above is `400`.

### Threat model (increment B)

What is defended: a host must not be made to run code by anyone but the project's release process, including by a compromised or buggy Running Man server.

1. **The only trigger is an operator's click.** The request needs a session and `confirm: true`; a host's own credential cannot make it; the server has no timer that creates an update (tested over a simulated week).
2. **The server can name a version and nothing else.** No URL, path, file name or command is read from the instruction; the release address is a constant of the worker. A hostile server can therefore at most ask for *some released version of this project*, and an older one only with `downgrade` — which the dashboard sends only after an operator confirmed it. It cannot supply bytes.
3. **Two checksums must agree.** What is fetched must be the asset the release's own `SHA256SUMS` lists, and must have the checksum the server stated. A server that lies about the checksum makes the update fail; it cannot make another file pass.
4. **What is not defended, and was not before:** whoever can publish a release of this project (or break GitHub's TLS) can ship a worker. The host verifies checksums, not signatures: **increment A does not verify the build attestation on the host** (it is published, and an operator can check it with `gh attestation verify`; see tasks.md "Not built"), so this path does not either. Nothing here weakens that check, and nothing here adds it.
5. **A new version that is bad is put back by the host**, not by the server: self-test before the switch, the guard and the three-minute no-contact rule after it (increment A, unchanged). The update runs as the worker's own unprivileged account; it asks for no administrator rights, and a host that lacks the right to replace its program says so with the one line an administrator can run.

## Increment C (server 0.10.0, worker 0.10.0)

### `POST /worker/v1/poll` — request

- `resources` — the `ResourceReport` that has existed, unused, since 0.6.0, now sent by the worker and used by the server: `cpus` and `memoryBytes` are the engine's `NCPU` and `MemTotal`; `memoryAvailableBytes` where the platform can say; `measuredAgoMs`.
- `remoteSettings: boolean` — whether this host accepts `configure`.

### `POST /worker/v1/poll` — answer `configure`

```jsonc
{ "command": "configure", "requestId": "set_…", "maxRunners": 2, "cpus": 2, "memoryBytes": 7247757312 }
```

`cpus` and `memoryBytes` may be `null` (no limit of that kind). Sent only to a host that reported `remoteSettings: true`. The worker checks the values against **its own** measurement with `fitsMeasurement` (`shared/proposal.ts`; the rule is in [operator-api.md](./operator-api.md)), writes `limits.json` and `resources.json` (hardening and the process limit untouched), and answers:

### `POST /worker/v1/settings/:requestId/result`

```jsonc
{ "result": "applied" }
{ "result": "refused", "code": "limits_exceed_measurement" | "remote_settings_off" | "invalid", "detail": "…" }
```

What is in force is what the worker reports in its next poll (`maxRunners`, `engine.perRunner`), as since 0.5.1. From the release after 0.12.0 the poll's `engine` may also carry `reserved`: `{ kinds: [{ method, max, cpus, memoryBytes, totalMemoryBytes }], hostCpus, hostMemoryBytes }` (at most eight kinds; `shared/resources.ts` `Reserved`) — what every kind of runner on the host reserves together, beside what the machine has. It is shown on the host's card and never decided on. Optional and additive: a worker before it leaves it out, and a server before it drops the field.

### `start` and `check`

Unchanged in shape. `imageRef` is the host's **effective** image — its own, or the pool's default.

## Errors (additions to `WorkerErrorCode`)

`not_drained`, `use_disable`, `unknown_update`, `unknown_request`.

## Compatibility table

| Worker | Server | Works as |
| --- | --- | --- |
| ≤ 0.6.0 | 0.8.0 – 0.10.0 | as against 0.6.0; never sent `update` or `configure`; shown as unable to update itself, with the command to run once |
| 0.8.0 | 0.6.0 | pairs and serves; `hello` and `leave` answer `404` and the worker says so (removal then cleans the machine and asks for a revoke on the dashboard) |
| 0.8.0 up to the release before increment B's, 0.11.1 included (no `remoteUpdate`) | with increment B | serves as before; never sent `update`; shown as "can update itself but does not take the instruction from the dashboard yet" with `running-man-worker update --to <version>` to run once |
| with increment B, set up by the setup command | with increment B | updatable from the dashboard |
| with `update --drain` | before `POST /worker/v1/updates` | `--drain` is refused `drain_unsupported` and nothing changes; `update` without the flag is as it was |
| asks `hello` for `supports` (issue 043) | 0.12.0: has `POST /worker/v1/updates`, no `supports` in `hello` | `--drain` works as before: the worker stages and asks, judged by how the route answers |
| asks `hello` for `supports` (issue 043) | before 0.12.0 | `--drain` is refused `drain_unsupported` before anything is fetched or staged |
| `update --drain` of 0.12.0 (does not read `supports`) | says `supports` | as before: it stages, asks, and is answered |
| sends `switched: false` (issue 041) | before the field | the update ends `rolled_back` (`did_not_start`), as it did |
| before `switched` | reads the field | `rolled_back` is read as before |
| states `install.updateFloor` (issue 044) | before the field | the field is dropped; the worker itself still refuses a target below its floor (`prepare_failed`, `below_floor`, shown as its code) |
| before `update --drain` (but with `remoteUpdate`) | with the drain for an update | updated from the dashboard, drained and resumed by the server: the instruction to the worker (`prepare`, `apply`, `cancel`) is unchanged |
| 0.8.0, 0.9.0 | 0.10.0 | serves; the card says this worker does not report its resources or take settings from the dashboard, and offers the update |
