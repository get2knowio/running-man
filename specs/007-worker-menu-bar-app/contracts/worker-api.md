# Contract: the worker API (007 changes)

**Spec**: FR-003, FR-022 to FR-029 · **Builds on**: the worker API contracts of 002, 003 and 004, which stay in force · **Research**: R16, R17

Additive only. A 0.4.0 worker talking to a 007 server, and a 007 engine talking to a 0.4.0 server, both work (§4). No endpoint is added or removed. Body limits are unchanged.

## 1. `POST /worker/v1/poll`

Request — one optional field:

```jsonc
{
  "workerVersion": "0.5.0",
  "sessionId": "…",
  "maxRunners": 2,
  "inventoryOk": true,
  "runners": [ /* as 003 */ ],
  "engine": { /* as 003 */ },
  "paused": true            // NEW, optional. true: the owner has paused this machine. false or absent: not paused.
}
```

- Anything but the boolean `true` is "not paused" (tolerant, as `maxRunners` is).

Response — two optional keys beside `command` (the answer stays the flat object of `shared/protocol.ts` `PollResponse`):

```jsonc
{
  "command": "none",              // or start / stop / retire / cleanup / resync / check, each with its own fields as today
  "pauseAcknowledged": true,      // NEW. Present whenever the server understands `paused`; echoes what it now has recorded.
  "summary": {                    // NEW. This host's pool as the server sees it now.
    "enabled": true,
    "draining": false,
    "target": 2,
    "hold": null,                 // or { "kind": "needs_action", "code": "…", "message": "…" }
    "hostPausedAt": 1798300000000,
    "runners": [
      { "id": "rnr_…", "state": "busy", "job": { "runId": 123, "jobId": 456, "url": "https://github.com/…" } }
    ]
  }
}
```

- Both keys are added to **every** poll answer, whatever the command, including `resync` (where `summary` may be `null`: nothing is derived from a host that has not reconciled).
- `summary` holds no secret: `hold.message` is the message the dashboard shows, already scrubbed; `job.url` is the link the dashboard shows. The server stores no job title, and none is added.
- `runners` lists only this host's runners that occupy a slot (003 `occupiesSlot`), at most 32.
- **A poll whose `paused` differs from what the server had recorded is answered at once** (with whatever command is due, usually `none`), not held: the machine learns within one round trip that its pause was taken note of. Likewise a poll whose `maxRunners` differs, so that a limit changed in the window shows on the dashboard promptly (FR-031).
- A held poll is otherwise held as today; a change on the dashboard (Drain, a hold) that produces no command for this machine reaches it with the next answer, at most one hold interval (25 s) later (FR-017).

Server behaviour:

- `paused: true` on a host not yet marked: set `hosts.paused_at` to the server's time, append host event `host_paused`. `paused` false or absent on a marked host: clear it, append `host_resumed`.
- While `paused_at` is set, the planner treats this host as it treats a drained pool **for what to start and what to retire** (no `start`; idle runners `retire`d, registration withdrawn first, 003 guarantee 4; busy runners left), and reports `host_paused` as the reason nothing starts.
- `capacity.enabled`, `capacity.target`, the drain state, the launch back-off and holds are **not** changed by a pause.
- A pool that is disabled or draining stays so; pause adds nothing visible beyond the host's own line.

## 2. `POST /worker/v1/reconcile`

Request — the same optional `paused` field, with the same meaning, so that a machine paused while out of contact is known as paused **before** the server issues any `start` after the reconciliation (FR-026). The response is unchanged.

## 3. `POST /worker/v1/runners/:id/events`

One more accepted body:

```json
{ "type": "declined", "reason": "local_pause" }
```

- Recorded as a runner that was never started, like `local_limit`: no claim was made, no configuration issued.
- It is **not** a launch failure: no back-off step, no hold (FR-027).
- A server that does not know the reason answers 400 as for any unknown body; the engine drops the event (inventory B-180: a 4xx is "taken") — and this cannot occur in practice, because the engine refuses to pause against a server that never acknowledged (§4).

## 4. Compatibility

| Worker | Server | Result |
| --- | --- | --- |
| 0.4.0 (old) | 007 | Unchanged behaviour. `paused` never sent → never paused. Extra response keys are ignored by the old parser (to be proven by fixture `poll.response.007` parsed with 0.4.0's `shared/protocol.ts` in the upgrade suite) |
| 007 engine | 0.4.0 | Works. No `pauseAcknowledged` in any answer → pause is `unsupported`: `pause` is refused (FR-028). No `summary` → drained / held / job are shown as "not available from this server version"; busy is still measured locally |
| 007 engine | 007 | Everything |

`X-Running-Man-Worker` still carries the version; the server still records it and shows a difference (004 FR-047). No minimum version is enforced in either direction.

## 5. Ordering guarantees

All eleven of 002–004 stand. One is added:

12. **A pause is in force before it is acknowledged.** From the moment the owner pauses, the engine claims no launch. The server's acknowledgement changes what the server *asks for*, never what the engine *does*. So there is no interval in which a paused machine starts a runner, whatever the order of messages.

And one consequence to test: a `start` issued by the server before it learnt of the pause is answered `declined: local_pause`; the server must then not issue another until the pause is lifted.

## 6. Dashboard

- `HostCard`: one line when `pausedAt` is set — "Paused on the Mac by its owner since <time>."
- `CapacityCard`: the reason line "Nothing is starting: the Mac is paused by its owner. Resume it there." when that is the cause; Drain and Resume controls are unchanged and remain independent.
- No control is added (spec Out of Scope).

## 7. Tests

| Where | What |
| --- | --- |
| `shared/protocol.test.ts` | `paused` parsing (true / false / absent / junk); `declined: local_pause` |
| `shared/capacity.test.ts` | `hostPaused` plans like a drain for starts and retirements; changes neither target nor enabled; with drain as well; resume restores |
| `src/routes` worker tests | `paused_at` set and cleared once per transition; `pauseAcknowledged` and `summary` in every poll answer; summary lists only this host's occupying runners; no secret in it |
| `src/core` | `local_pause` is no failure: no back-off, no hold |
| `tests/integration/pause.test.ts` | the eight combinations of paused / drained / in contact (FR-029, SC-008), driven with the old worker's loop extended only in the test by a `paused` flag — and again in the end-to-end suite with the real engine |
| `tests/integration/upgrade.test.ts` | a 0.4.0-shaped worker against the new server; the new response parsed by 0.4.0's parser |
| frontend | `HostCard`, `CapacityCard` render the pause line and reason |
| fixtures | `poll.request.paused`, `poll.response.summary`, `reconcile.request.paused`, `events.declined.local_pause` |
