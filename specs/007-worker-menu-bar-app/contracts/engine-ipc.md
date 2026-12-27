# Contract: the channel between interface and engine

**Spec**: FR-005 to FR-012, FR-016, FR-017, FR-043 · **Research**: R1, R6 · **Shapes**: [data-model.md](../data-model.md) §2

New in 007. The only consumer is this project's own interface, shipped in the same app as the engine; the contract exists so that the two are tested against one description and so that a mismatch of versions is detected rather than guessed at.

## 1. Transport

- A Unix-domain stream socket at `~/.config/running-man/engine.sock` (on Windows: a named pipe `\\.\pipe\running-man-engine-<user sid>`; built and unit-tested only).
- Created by `run` **after** it holds the run lock; a file already there is removed first (only the lock holder may do that). Mode 0600 inside the 0700 state directory. Removed on exit.
- The engine accepts a connection only when the peer's user id equals its own; otherwise it closes it without answering and logs one line.
- At most 4 connections; a fifth is closed with `{"type":"error","code":"too_many"}`.
- If the socket cannot be created (path too long, directory not writable), `run` logs why and **continues without it**: the engine does its work; the interface shows *worker not running — cannot be reached* with the reason from `status`. The channel is never a reason for the engine to stop.

## 2. Framing

- UTF-8 JSON, one object per line, `\n` terminated, no embedded newlines.
- A line longer than 256 KiB, or one that is not a JSON object, closes the connection. The engine continues.
- Every client message has `id` (integer chosen by the client); the reply carries the same `id`. Messages pushed by the engine have no `id`.

## 3. Handshake

Client first:

```json
{ "id": 1, "type": "hello", "protocol": 1, "client": "app", "clientVersion": "0.5.0" }
```

Engine:

```json
{ "id": 1, "type": "hello", "protocol": 1, "engineVersion": "0.5.0", "compatible": true, "capabilities": ["pause", "set_limit", "run_checks", "log_tail", "stop"] }
```

- `compatible` is false when `protocol` differs. The client may then send only `snapshot` and must offer only reading and quitting (FR-010). Any other request is answered `{"type":"error","code":"incompatible"}`.
- `clientVersion` ≠ `engineVersion` with the same `protocol` is compatible; the interface shows both versions.
- Before `hello` the engine answers nothing else.

## 4. Requests

| `type` | Fields | Reply | Effect |
| --- | --- | --- | --- |
| `snapshot` | — | `{ type: "snapshot", snapshot }` | None |
| `subscribe` | — | `{ type: "ok" }`, then a `snapshot` push now and after every change (≤ 4/s; identical consecutive snapshots are not sent) | None |
| `set_limit` | `maxRunners` 1..8 | `{ type: "ok", warning? }` or `error invalid` | As `limit <n>`: writes `limits.json`; cuts the held poll short so the server learns at once |
| `pause` | `by` | `{ type: "ok", acknowledged }` or `error unsupported` / `error not_paired` | As `pause` |
| `resume` | — | `{ type: "ok", stillDrained }` | As `resume` |
| `run_checks` | — | `{ type: "ok" }` at once; the result arrives in a later snapshot (`Snapshot.checks`) | As `check`: measures, contacts no server for it, stores isolation. One at a time; a second request while one runs is absorbed |
| `log_tail` | `lines` 1..500 | `{ type: "log", lines: string[], path }` | None. Lines are already scrubbed on disk |
| `stop` | `confirm: "remove_runners"` | `{ type: "ok", runners, busy }` then the engine stops as on `SIGTERM` | Every runner removed and reported first. Under the service the caller must instead run `service stop` (see below) |

Deliberately **not** on the channel — the interface runs the command line for these, so that each has one implementation and works when no engine is running:

| Action | Command the interface runs |
| --- | --- |
| Pair | `running-man-worker pair --token-stdin [--ca-cert <file>] [--allow-insecure-loopback]`, code on standard input |
| Unpair | `running-man-worker service stop` (if running), then `unpair` |
| Start at login on / off | `service install` / `service uninstall`, and the interface's own agent |
| Start the worker | `service start` (or `service install` when not installed) |
| Stop the worker (Quit → stop) | `service stop`; `stop` over the socket only when the engine was started by hand |
| Take-over, rollback | `migrate`, `rollback` |
| State with no engine | `status --json` |

The interface builds these argument lists from constants; no value typed by the user is ever placed on a command line except a file path chosen in a file dialog (`--ca-cert`), which is passed as one argument.

## 5. Errors

```json
{ "id": 7, "type": "error", "code": "invalid", "message": "maxRunners must be a whole number from 1 to 8." }
```

Codes: `invalid`, `incompatible`, `unsupported`, `not_paired`, `busy` (a check is running), `too_many`, `internal`. `message` is fixed text or scrubbed text ≤ 200.

## 6. What never crosses

- The host token; a launch configuration; a pairing code (pairing does not use the channel); GitHub credentials (the machine never has them).
- Free text from a container engine or a server that has not passed the scrubber.

Tests (engine side): every message type the engine can emit is produced from a state seeded with a host token, a launch configuration and a pairing code, and the bytes are scanned for each.

## 7. Guarantees

1. **The engine never waits for a client.** Writes to a slow or stuck client are bounded (a per-connection queue of 8 snapshots, oldest dropped); a client that does not read for 30 s is disconnected.
2. **A client's death changes nothing.** Closing a connection — cleanly or not — triggers no action in the engine other than freeing it.
3. **Requests are applied in the order received per connection; across connections and the command line, the last write wins** and every subscriber receives the resulting snapshot.
4. **A snapshot is self-contained.** A client that connects at any moment needs no history.
5. **No request blocks the loop.** `run_checks` and `log_tail` run beside it, as the `check` command already does (inventory B-163).

## 8. Tests

| Where | What |
| --- | --- |
| `rm-engine` unit | handshake; incompatible protocol; each request; malformed, oversized and pre-hello input; fifth client; slow client dropped; peer with another uid refused (injected peer credential) |
| `rm-engine` unit | a client killed mid-request leaves runners untouched (US4) |
| `rm-app` unit | the client side against a scripted fake engine: reconnect with back-off after the engine goes away; `not_running` shown; incompatible shown |
| end-to-end (Linux) | a test client subscribes to the real engine through a launch to completion and sees `idle → busy → idle` in snapshots |
| live | L-04, L-05, L-06 ([quickstart.md](../quickstart.md)) |
