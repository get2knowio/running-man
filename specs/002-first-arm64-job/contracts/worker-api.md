# Contract: Worker API (`/worker/v1/*`)

Called only by the paired Mac's worker, always outbound from the Mac. The deployment's proxy must route this prefix to the app **without** operator sign-in; the app authenticates every call itself. Operator identity headers are ignored here. JSON in, JSON out. Protocol version is in the path; the worker also sends `X-Running-Man-Worker: <version>`.

Authentication: `Authorization: Bearer <host token>` on everything except `pair`. Unknown or revoked token → `401 {"error":"unauthorized"}` (and a `worker_bad_token` security event).

## `POST /worker/v1/pair`

Body: `{ code, host: { displayName, hardwareIdHash, model, chip, osVersion, hwArch, workerVersion } }`

- `201 { hostId, token, deploymentLabel }` — `token` is shown exactly once.
- `410 pairing_expired`, `409 pairing_used`, `404 pairing_invalid`, `409 host_already_paired`, `429 rate_limited`.

## `POST /worker/v1/poll`

Long poll, held up to 25 s. Body: `{ workerVersion, active?: { runnerId, container: "running" | "absent" } }`. Updates `last_seen_at`. A new poll ends the one still held with `none`, so a command never goes to a connection the Mac has given up on.

- `200 { command: "none" }`
- `200 { command: "start", runner: { id, name, launchId, launchExpiresAt, imageRef, labels } }` — moves the runner to `verifying`. Delivered once.
- `200 { command: "stop", runnerId }` — remove the container now. Sent again after 10 s if the runner has still not ended; repeating it is harmless.
- `200 { command: "cleanup", runnerId }` — re-run container cleanup and report.

## `POST /worker/v1/runners/:id/claim`

Body: `{ launchId, verification }` where `verification` is the measured-facts object:

```json
{
  "host":   { "hwOptionalArm64": "1", "unameM": "arm64", "procTranslated": "0", "processArch": "arm64", "chip": "Apple M2" },
  "engine": { "contextName": "desktop-linux", "endpoint": "unix:///Users/x/.docker/run/docker.sock", "dockerHostEnv": null, "osType": "linux", "architecture": "aarch64", "serverVersion": "29.1.0" },
  "image":  { "ref": "ghcr.io/actions/actions-runner:latest", "present": true, "id": "sha256:…", "repoDigests": ["…"], "os": "linux", "architecture": "arm64", "pullError": null },
  "runnerBinary": { "path": "/home/runner/bin/Runner.Listener", "containerUnameM": "aarch64", "elfMachine": "b7 00" },
  "errors": []
}
```

The server re-evaluates these facts; it does not accept a client-computed verdict.

- `200 { jitConfig, name, imageId }` — the only response that ever carries the launch secret. Runner → `starting`. Not cacheable; never logged.
- `422 { error: "verification_failed", reasons: [{ code, check, observed, message }] }` — runner → `failed`. **No GitHub call was made.**
- `409 launch_already_claimed`, `410 launch_expired`, `403 wrong_host`, `404 unknown_runner` — each recorded as a security event.
- `502 github_unavailable` — runner → `failed`.

## `POST /worker/v1/runners/:id/events`

Body: one of

- `{ type: "container_started", containerId }`
- `{ type: "container_exited", exitCode }`
- `{ type: "cleanup", containerRemoved: boolean, detail? }`
- `{ type: "start_failed", reason }`

`204`. Events for a runner that belongs to another host → `403`. Bodies must not contain the JIT config; the server rejects any body over 16 KiB.

## Ordering guarantees

1. `start` is delivered at most once per runner; the launch ticket can be claimed at most once.
2. The server calls GitHub's JIT endpoint only inside a `200` claim.
3. After `container_exited` the server retires the registration (404 from GitHub counts as retired) and then marks the runner ended.
