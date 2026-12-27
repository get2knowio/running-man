# Contract: Worker API (changes to 008's)

Base: `specs/008-runner-host-pool/contracts/worker-api.md` (`/worker/v1`). Everything added is optional on the wire: a 0.6.0 worker works unchanged against every server of this feature, and a worker of this feature works against a 0.6.0 server.

**Standing rule, restated for this feature.** The server never sends a program, a script or an address to a host, and never opens a connection to one. Since the owner's second round it states checksums — in `hello`, and in the update instruction of increment B — which a host requires **in addition to** the release's own. Every instruction is an answer to the host's own authenticated poll.

## Increment A (server 0.8.0, worker 0.8.0)

### `GET /worker/v1/hello` — new

Authenticated with the host credential. No effect: it does not count as contact, does not supersede a held poll, takes no instruction.

```jsonc
200 { "serverVersion": "0.8.0", "hostId": "host_…", "name": "mini-3", "deploymentLabel": "running-man-3",
      "checksums": { "running-man-worker-linux-x64": "<sha256>", "…": "…" } }      // of release/SHA256SUMS in the image; absent where the image has none
401 { "error": "unauthorized" }
```

Used by: setup `S11` on a second run (is the stored pairing still accepted?); update `U4` (the staged worker's self-test); `update` without `--version` (which version is the server's?). Against a server older than 0.8.0 it answers `404`; the worker then reports "this server is older and could not be asked" — setup gives `already` with a `warning`, the self-test passes that part, and `update` needs `--version`.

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
  "reason": "layout_not_managed" | "service_not_managed" | "program_not_writable"   // present when selfUpdate is false
}
```

A 0.8.0 server parses and ignores it (as `resources` has been since 0.6.0). A poll without it is a worker older than 0.8.0.

### `POST /worker/v1/poll` — the worker accepts `update` (**increment B**, moved there by the second round)

A worker of increment A does not understand this answer and treats it as "nothing to do"; the server sends it only from increment B and only to a worker whose install report says it can.

```jsonc
{ "command": "update", "updateId": "upd_…", "version": "0.9.0", "sha256": "<of the asset this host's install report names>", "action": "prepare" | "apply" | "cancel" }
```

- `version` must match `^\d+\.\d+\.\d+$` and `sha256` must be 64 hexadecimal digits; anything else is ignored and reported as `invalid_instruction`. The download must match `sha256` and the release's `SHA256SUMS`.
- `prepare`: steps `U1`–`U4`, in the background; the worker goes on serving and polling.
- `apply`: only for an update this worker has prepared. `U5` as a check — if it holds any runner it answers `busy` and changes nothing — then `U6`, `U7`.
- `cancel`: removes what was staged. After `apply` has been acted on it is ignored.

### `POST /worker/v1/updates/:updateId/events` — the worker reports

The worker calls it from 0.8.0; the route exists from increment B. Repeated until answered `200`; the same event twice is accepted once.

```jsonc
{ "type": "prepared" }
{ "type": "prepare_failed", "code": "checksum_mismatch", "detail": "…" }        // any refusal of U1–U4
{ "type": "apply_refused", "code": "busy" }
{ "type": "cancelled" }
{ "type": "confirmed", "version": "0.9.0" }                                     // by the new worker, after its first accepted poll
{ "type": "rolled_back", "cause": "did_not_start" | "no_contact" | "credential_unreadable" | "refused_by_server" | "by_hand",
  "from": "0.9.0", "to": "0.8.0" }                                               // by the old worker, started again
```

`detail` is at most 300 characters and scrubbed. A local `update` (no server instruction) reports `confirmed` or `rolled_back` under an identifier beginning `local_`; a server of increment B records it as a host event and shows it.

## Increment B (server 0.9.0)

No further change on the wire: the server begins to **send** `update` and to **serve** the events route.

- `update` is sent only to a host whose latest poll carried `install.selfUpdate: true`.
- `apply` is sent only when the poll being answered reports no runner at all (`runners` empty and `inventoryOk` true) and the server's records show none that has not ended.
- While an update is `waiting`, `applying` or `not_returned`, the host is given no `start`, and its idle runners are withdrawn with the existing `retire`.
- The restart is seen as any restart: a new `sessionId`, `resync`, reconciliation; nothing is started on the host before that is complete (unchanged).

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

What is in force is what the worker reports in its next poll (`maxRunners`, `engine.perRunner`), as since 0.5.1.

### `start` and `check`

Unchanged in shape. `imageRef` is the host's **effective** image — its own, or the pool's default.

## Errors (additions to `WorkerErrorCode`)

`not_drained`, `use_disable`, `unknown_update`, `unknown_request`.

## Compatibility table

| Worker | Server | Works as |
| --- | --- | --- |
| ≤ 0.6.0 | 0.8.0 – 0.10.0 | as against 0.6.0; never sent `update` or `configure`; shown as unable to update itself, with the command to run once |
| 0.8.0 | 0.6.0 | pairs and serves; `hello` and `leave` answer `404` and the worker says so (removal then cleans the machine and asks for a revoke on the dashboard) |
| 0.8.0 | 0.9.0 | updatable from the dashboard |
| 0.8.0, 0.9.0 | 0.10.0 | serves; the card says this worker does not report its resources or take settings from the dashboard, and offers the update |
