# Validation Evidence

Every row below is **LIVE VALIDATION PENDING**. None has been performed. They need an Apple Silicon Mac, a GitHub App and a private repository, and they depend on feature 002's live validation, which is itself still pending (`specs/002-first-arm64-job/evidence/README.md`).

| Validation ([quickstart.md](../quickstart.md) section B) | Spec | Status | Evidence |
| --- | --- | --- | --- |
| Capacity above the Mac's local maximum is refused; raising the limit on the Mac allows it (step 1) | SC-006 | **LIVE VALIDATION PENDING** | — |
| Start keeps one runner ready; capacity 2 keeps two (steps 2–3) | SC-003 | **LIVE VALIDATION PENDING** | — |
| Three queued jobs: at most two concurrent runners (step 4) | SC-001 | **LIVE VALIDATION PENDING** | — |
| The third job runs on a fresh runner when a slot frees up (step 5) | SC-002 | **LIVE VALIDATION PENDING** | — |
| Concurrent job containers share no files, cannot reach each other, hold no management credentials (step 6) | SC-013 | **LIVE VALIDATION PENDING** | — |
| Reducing capacity retires the idle runner and lets the job finish (step 7) | SC-010 | **LIVE VALIDATION PENDING** | — |
| Drain during a long job: the job finishes, both slots reach zero, then "drained" (step 8) | SC-004 | **LIVE VALIDATION PENDING** | — |
| A new matching job waits until Resume (steps 9–10) | SC-005 | **LIVE VALIDATION PENDING** | — |
| Repeated clicks are safe (step 11) | SC-007 | **LIVE VALIDATION PENDING** | — |
| Desired state survives a reload and a server restart (step 12) | SC-009 | **LIVE VALIDATION PENDING** | — |
| A stale or disconnected worker is never shown as confirmed stopped (step 13) | SC-008 | **LIVE VALIDATION PENDING** | — |
| A repository made public: idle runners leave GitHub within 90 s, a running job finishes, runners return once it is private again (section C) | SC-016 | **LIVE VALIDATION PENDING** | — |

The automated suite (quickstart section A) drives the same sequence against a fake GitHub and recorded command output. That is not a substitute for the live run.

## Assumptions only the live run can confirm

From [research.md](../research.md); record what was actually observed here when the run is made.

| Assumption | Where | Observed |
| --- | --- | --- |
| 002's launch path works on a real Mac (JIT configuration through the environment, engine context shape, runner binary path, App permissions) | R0 | **PENDING** (002) |
| GitHub refuses to delete the registration of a runner that is executing a job, and how it says so | R5 | **PENDING** |
| A job executing in a runner container is visible as a `Runner.Worker` process through `docker top` | R5 | **PENDING** |
| Two runner containers on separate user-defined networks cannot reach each other on Docker Desktop / OrbStack / Colima | R8 | **PENDING** |
| What GitHub answers when a registration is deleted after the App has lost the permission, the repository or the installation | R4 | **PENDING** |
| One runners listing per 5 s tick stays within GitHub's rate limit alongside job correlation | R10 | **PENDING** |

When the run is made: save the pool evidence export as `two-slot.json`, replace each status with the date, and add redacted excerpts as described in quickstart step 14.

## Automated test run

2026-12-25, Linux, no GitHub and no Mac. This is not live evidence.

| Command | Result |
| --- | --- |
| `bun install --frozen-lockfile` | no changes |
| `bun tsc --noEmit` | clean |
| `bun test` | 495 pass, 0 fail, 49 files |
| `bun run build:worker` | built `dist/running-man-worker` (darwin-arm64, cross-compiled, not run on a Mac) |
| `cd frontend && bun run build && bun run lint` | clean |
| `cd frontend && bun run test` | 46 pass, 0 fail, 6 files |
