# Worker API — changes for macOS jobs

Relative to `specs/002-first-arm64-job/contracts/worker-api.md` as changed by 003 and 004. Base path `/worker/v1`, bearer host token, body limit 16 KiB (`MAX_WORKER_BODY_BYTES`, `shared/protocol.ts:9`) — unchanged. A worker that sends none of the new fields is a pre-0.5.0 worker: it keeps serving the Linux offering exactly as before and is never sent a macOS `start`.

## `POST /worker/v1/poll` — request additions

```json
{
  "workerVersion": "0.5.0",
  "maxRunners": 2,
  "maxMacosRunners": 1,
  "runners": [
    { "runnerId": "rnr_…", "container": "running" },
    { "runnerId": "rnr_…", "environment": "vm", "vm": "running", "runnerProcess": true }
  ],
  "unrecognisedVms": ["running-man-old-experiment"],
  "macosHost": {
    "measuredAgoMs": 12000,
    "facts": {
      "tartPath": "/opt/homebrew/bin/tart", "tartVersion": "…",
      "hostOsVersion": "15.2",
      "softnetPath": "/opt/homebrew/bin/softnet", "softnetMode": "-rwsr-xr-x", "softnetOwner": "root",
      "image": { "name": "running-man-macos-base", "present": true, "os": "darwin", "state": "stopped", "fingerprint": "sha256:…" },
      "diskFreeBytes": 181000000000, "memoryBytes": 34359738368,
      "runningVms": 0, "foreignRunningVms": 0
    },
    "errors": []
  }
}
```

| Field | Meaning | Server behaviour |
| --- | --- | --- |
| `maxMacosRunners` | The Mac owner's macOS maximum, read from `limits.json` before this poll | 1 or 2 is stored. Missing or anything else → treated as 1. If lower than the saved macOS `target`, the target is lowered in the same transaction ([data-model.md](../data-model.md)) |
| `runners[]` with `environment: "vm"` | One entry per VM-ledger entry: `vm` = `running` · `stopped` · `absent` as listed by `tart list` now; `runnerProcess` = whether the runner's listener is alive in the guest (`null` if it could not be asked) | Stored with arrival time. The Mac's half of the drain confirmation for the macOS offering, and the source of `stop` for guests of ended runners. Entries without `environment` are containers, as in 003 |
| `unrecognisedVms` | Names in `tart list --source local` that start with `running-man-`, are not the configured base image and are not in the ledger. At most 16 | Shown on the dashboard with the manual removal step. Never the subject of a command |
| `macosHost` | Host-side readiness facts ([macos-verification.md](./macos-verification.md) §1), with the age of the measurement. Sent whenever re-measured: at start, after a reconcile, on `check`, when the image name in a `start` differs from the last one measured, and at most every 60 s otherwise | Stored; the server computes the verdict. A failing verdict sets a hold on the macOS offering without a launch attempt; a passing one after a failing one clears it |

`inventoryOk` (003) covers the VM listing too: if `tart list` failed while Tart is installed, `inventoryOk` is `false` and the server concludes nothing from absences. If Tart is not installed, the VM part of the inventory is trivially empty and `inventoryOk` reflects the container listing alone.

## `POST /worker/v1/poll` — response changes

`start` gains one field:

```json
{ "command": "start",
  "runner": { "id": "rnr_…", "name": "rm-…", "offering": "macos",
              "launchId": "…", "launchExpiresAt": 1766650600000,
              "imageRef": "running-man-macos-base",
              "labels": ["self-hosted", "macOS", "ARM64", "running-man-macos"] } }
```

- `offering` absent means `linux` (`StartRunner`, `shared/protocol.ts:102-109`).
- A macOS `start` is sent only to a worker whose last poll reported `workerVersion` ≥ 0.5.0, only while the host's launch gate (004) is open, the macOS offering has no hold and `planHost` allows a launch.
- `launchExpiresAt` is 10 minutes after issue for `macos`, 2 minutes for `linux`.
- `stop`, `retire` (003), `cleanup`, `resync` and `check` (004) are unchanged in shape and apply to a runner of either offering; the worker acts on the container or the guest according to what it holds for that runner id. `check` additionally makes the worker re-measure `macosHost`.
- Order when several apply is unchanged: `resync` → `stop` → `retire` → `cleanup` → `check` → `start`; among `start`s, Linux before macOS.

## `POST /worker/v1/runners/:id/claim` — request is a union

```json
{ "launchId": "…", "sessionId": "…", "offering": "macos",
  "verification": {
    "host":      { "hwOptionalArm64": "1", "unameM": "arm64", "procTranslated": "0", "processArch": "arm64", "chip": "Apple M2" },
    "macosHost": { "…": "as in poll.facts" },
    "vm":        { "name": "running-man-rnr_…", "os": "darwin", "running": true },
    "guest": {
      "productName": "macOS", "productVersion": "15.2", "buildVersion": "24C101",
      "unameS": "Darwin", "unameM": "arm64",
      "hwOptionalArm64": "1", "procTranslated": "0", "hvVmmPresent": "1",
      "hardwareIdHash": "sha256:…",
      "sharedMounts": [],
      "runnerPath": "/Users/admin/actions-runner/bin/Runner.Listener", "runnerMagic": "cffaedfe0c000001"
    },
    "errors": []
  } }
```

- `offering` absent → the body is 002's (`ClaimRequest`, `shared/protocol.ts:117-120`) and is handled exactly as today.
- The server refuses with `409 offering_mismatch` if `offering` differs from the runner row's.
- For `macos` the server parses with `parseMacosFacts`, evaluates with `evaluateMacos` ([macos-verification.md](./macos-verification.md)), and applies everything else of 002–004 unchanged: ticket valid, unclaimed, this host, this session, launch gate open; on a failed evaluation the runner ends `failed` with the refusal and **no registration is requested** (`src/core/claim.ts:49-57`); on a pass the configuration is minted with the runner's own labels (`src/core/claim.ts:68-77`).
- Response is unchanged: `200 { jitConfig, name, imageId }` (`shared/protocol.ts:122-127`); `imageId` echoes the image fingerprint.
- The response is the only place the one-job configuration appears on this channel. The worker must pass it to nothing but the standard input of the runner launch in the verified guest ([worker-cli.md](./worker-cli.md) §3).

## `POST /worker/v1/runners/:id/events` — additions

Existing bodies (002: `container_started`, `container_exited`, `launch_refused`; 003: `declined`, `retire_declined`; 004: adoption and null exit codes) are reused for macOS runners with the same meaning — "container" read as "guest". Additional bodies, all optional progress or failure reports:

| Body | Meaning | Server behaviour |
| --- | --- | --- |
| `{ "type": "guest_created", "vm": "running-man-rnr_…" }` | The ledger entry is written and the clone exists | Runner event; no state change |
| `{ "type": "guest_ready", "ms": 74000 }` | The guest agent answered | Runner event; recorded for SC-003 |
| `{ "type": "launch_refused", "code": "<macOS code>", "detail": "…" }` | A local or host-side check failed before any claim, or the start was aborted | Runner → `failed` with that reason; counts as a launch failure of the macOS offering; hold rules apply |
| `{ "type": "container_exited", "exitCode": 0 \| null, "containerRemoved": true \| false }` | The runner process ended and the guest was (or could not be) removed | As 002/003/004. `containerRemoved: false` keeps the slot occupied |

No event body may contain the launch configuration; the existing server-side guard rejects credential-shaped content (`src/db/events.ts:56-68`).

## `POST /worker/v1/reconcile` — additions (004)

Request gains `maxMacosRunners`, `macosHost` (fresh), and:

```json
"vms": [ { "runnerId": "rnr_…", "vmName": "running-man-rnr_…", "state": "running", "runnerProcess": true, "ledgerHostId": "host_…" } ],
"unrecognisedVms": [ "running-man-old-experiment" ]
```

`launching` (004) lists macOS launches in flight as well. The response's decisions use 004's vocabulary — `keep`, `adopt`, `remove` — addressed by runner id; for a VM, `remove` means stop and delete the ledger VM of that runner. The decision table is 004's with the additions in [ownership.md](./ownership.md). The result call (`/reconcile/:id/result`) is unchanged.

## `POST /worker/v1/checks` (004)

Unchanged: it remains the Linux image preflight. macOS host-side readiness travels in `poll` and `reconcile` because it has no image to inspect ahead of a guest; guest facts are only ever measured in a job's own guest, at claim.

## Ordering guarantees (additions to 002's three, 003's four and 004's)

1. A macOS registration is requested from GitHub only after facts measured **inside the guest created for that runner** passed the server's evaluation.
2. The server never issues a `start` for an offering whose launch would make the Mac's occupied slots exceed the local maximum, or macOS guests exceed the macOS maximum; the worker checks both again before creating anything and answers `declined` if they do not hold.
3. A command about a runner of one offering never causes an action on an environment of the other.
4. Nothing in any request or response on this channel lets the server reach the Mac's hypervisor: the server names runners; the Mac decides which of its own virtual machines that means, through its ledger.
