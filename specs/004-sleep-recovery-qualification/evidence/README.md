# Validation Evidence

**The MVP is not yet qualified.** No live check has been performed. The qualification needs an Apple Silicon Mac, a GitHub App and a private repository, none of which were available where this feature was specified and planned.

| What | Where | Status |
| --- | --- | --- |
| Qualification report (versions, every check, expected versus actual, blocked checks, simulated versus live) | [qualification-report.md](./qualification-report.md) | Template. Every live row **PENDING** |
| Procedure | [quickstart.md](../quickstart.md) section B ([docs/qualification.md](../../../docs/qualification.md)) | — |
| Feature 002's live proofs (issue #16) | checks Q-04 and Q-05; also update `specs/002-first-arm64-job/evidence/README.md` | **LIVE VALIDATION PENDING** |
| Feature 003's two-slot test | check Q-07; also update `specs/003-mac-capacity-control/evidence/README.md` | **LIVE VALIDATION PENDING** |

Simulated results come from the automated suite, which drives the same sequences against a fake GitHub and a fake Mac. They show that the logic does what the design says. They do not show that a real Mac, a real container engine or GitHub behave as the design assumes, and no simulated row may stand in for a live one.

## When the run is made

1. Save the export from `/api/evidence/qualification?since=<start ms>` here as `qualification.json`.
2. Save redacted excerpts of the worker log and the server log as `worker.log.txt` and `server.log.txt`.
3. Run `bun scripts/scan-evidence.ts specs/004-sleep-recovery-qualification/evidence` and fix anything it reports before committing.
4. Fill in [qualification-report.md](./qualification-report.md): replace each **PENDING** with `PASSED`, `FAILED` or `BLOCKED` and the date; job links in the form `<owner>/<repo>/actions/runs/<id>`.
5. Only if every required live row is `PASSED`: change the report's summary and the first line of this file, and the README's status line.

## Automated test run

Run on 2026-12-25 on Linux x86_64 with Bun 1.4.5. **Simulated only.**

```sh
bun install --frozen-lockfile && bun tsc --noEmit && bun test && bun run build:worker \
  && bun scripts/scan-evidence.ts specs/*/evidence \
  && (cd frontend && bun run build && bun run lint && bun run test)
```

| Step | Result |
| --- | --- |
| Type check | clean |
| `bun test` (server, worker, shared, integration) | 701 passed, 0 failed, 75 files; same on 5 further runs |
| `build:worker` | built `darwin-arm64` (not run: no Mac) |
| Evidence scan | 6 files, clean |
| Frontend build and lint | clean |
| Frontend tests | 55 passed |

Never exercised outside stand-ins: the Keychain through `security -i`, the LaunchAgent and `launchctl`, sleep detection, and everything involving GitHub or a container engine.
