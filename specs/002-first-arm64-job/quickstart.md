# Quickstart: Validating the First Native Linux ARM64 Job

Runnable validation for this feature. Details live in [contracts/](./contracts/) and [data-model.md](./data-model.md); install steps live in `docs/deploy/standalone.md` (and optionally `docs/deploy/hola.md`) and `docs/mac-worker.md`.

## A. Automated (no GitHub, no Mac)

```sh
bun install --frozen-lockfile
bun tsc --noEmit
bun test                       # server + worker + shared + integration
cd frontend && bun run build && bun run lint && bun run test
bun run build:worker           # cross-compiles dist/running-man-worker (darwin-arm64)
```

Expected: all green. The suite covers every refusal case in research R7 from recorded command output, single-use/expiry/wrong-host claims, "no GitHub call on refusal", one-runner-at-a-time, cleanup and retry, and an in-process end-to-end flow (pair → start → claim → busy → exit → cleanup) against a fake GitHub and a fake command runner.

## B. Live positive proof (needs a real Mac, GitHub account and a private repository)

Prerequisites: a host with Docker Compose for the server; an Apple Silicon Mac with a local Docker-compatible engine; a private repository you administer.

1. Install the server per `docs/deploy/standalone.md`. Open the dashboard through the proxy; `/health` reports `ok`.
2. **Settings → Connect GitHub**; create and install the App on the private repository; select that repository. Dashboard shows "connected, runner access OK".
3. Copy `docs/proof-workflow/running-man-arm64.yml` to `.github/workflows/` on the repository's default branch (change `running-man-mac` if you set a different label).
4. On the Mac: install the worker per `docs/mac-worker.md`, run `running-man-worker check` (all checks pass), click **Pair a Mac** in the dashboard, paste the command, then `running-man-worker run`. Dashboard shows the Mac as paired and in contact.
5. Click **Start one runner**. Within 2 minutes (image already pulled) the runner name appears under the repository's *Settings → Actions → Runners* as Idle with labels `self-hosted`, `linux`, `ARM64`, `running-man-mac`; the dashboard shows **waiting**.
6. Dispatch **Running Man ARM64 proof** manually. Dashboard shows **busy**, then **finished**. The job log prints `<runner name> Linux ARM64` and `Linux aarch64`; the name equals the dashboard's.
7. Within 1 minute: the runner is gone from the repository's runner list; on the Mac `docker ps -a --filter label=running-man.runner` is empty; the dashboard shows no new runner.
8. Open the runner record → **Download redacted evidence**; save it as `specs/002-first-arm64-job/evidence/positive.json` and update `evidence/README.md`.

## C. Live negative proof (amd64-only image)

1. In **Settings**, set the runner image to an amd64-only image (for example `amd64/ubuntu:24.04`).
2. Click **Start one runner**.
3. Expected: the dashboard shows **failed** with a reason naming the image platform (`image_missing_arm64` or `image_not_arm64`, with the observed value); the repository's runner list never shows a runner for this attempt (watch it during the attempt and check afterwards); the runner record shows no GitHub runner id.
4. Save the redacted evidence as `evidence/negative.json`; restore the default image.

## D. Spot checks

- Second claim / expired claim / unpaired caller: covered by tests; live, re-running a captured claim request returns `409 launch_already_claimed`.
- `curl -H 'Remote-User: someone' https://<server>/worker/v1/poll` → `401` (operator identity is not accepted on the worker channel).
- `curl https://<server>/api/state` without signing in → refused by the proxy or `401` by the app.
- Restart the server container while a runner is waiting: the dashboard shows the same runner in its true state afterwards.
- Re-apply the install procedure: repository connection and pairing are still there.

## Status

Section A is run in CI. Sections B and C require hardware and accounts that the implementation environment does not have; until someone runs them, `evidence/README.md` states **LIVE VALIDATION PENDING** for each.
