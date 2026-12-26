# Validation Evidence

**The new worker is not qualified.** Nothing has been built, the evaluation gate has not been carried out, and no live check has been performed. Where this feature was specified and planned there was no Mac, no display, no Windows machine, no GitHub App and no Apple signing credential.

| What | Where | Status |
| --- | --- | --- |
| Evaluation before building (libraries as a menu bar app; every macOS assumption) | [library-evaluation.md](./library-evaluation.md) | Template. Every item **PENDING** |
| Qualification report (versions, every acceptance check, old-against-new parity, simulated versus live) | [qualification-report.md](./qualification-report.md) | Template. Every live row **PENDING** |
| Measured where the feature was designed (Linux; throw-away spikes) | [spike-measurements.md](./spike-measurements.md) | Recorded 2026-12-26. Not evidence about macOS |
| Procedure | [quickstart.md](../quickstart.md) | — |
| Behaviour inventory (what must be covered before the old worker goes) | [behaviour-inventory.md](../behaviour-inventory.md) | 158 behaviours listed; 0 covered by a new test |

Simulated results will come from the automated suites: Rust unit tests with fake clocks and a recording command runner, the shared protocol fixtures, and the end-to-end suite with the real server and the real engine against a stand-in container engine. They show that the logic does what the design says. They do not show what macOS, launchd, the Keychain, a real container engine, a display or Gatekeeper do. Those are what the live rows are for.

## When the evaluation is made

1. Follow [quickstart.md](../quickstart.md) section B with the evaluation spike.
2. Fill in [library-evaluation.md](./library-evaluation.md): every item `GO`, `NO-GO` or `GO WITH LIMITS`, with what was observed and the date; then the decisions.
3. Save screenshots and tool output under `evaluation/`, redacted.
4. Run `bun scripts/scan-evidence.ts specs/007-worker-menu-bar-app/evidence` and fix anything it reports before committing.

## When the qualification run is made

1. Follow [quickstart.md](../quickstart.md) section C. Parity checks are run twice — old worker, then new — on the same Mac.
2. Save the server's export (`/api/evidence/qualification?since=<start ms>`) for each half as `qualification-old.json` and `qualification-new.json`; redacted excerpts of the engine log and server log; `status --json` output with the host id replaced.
3. Run the evidence scan.
4. Fill in [qualification-report.md](./qualification-report.md): replace each **PENDING** with `PASSED`, `FAILED` or `BLOCKED` and the date; job links in the form `<owner>/<repo>/actions/runs/<id>`.
5. Only if every required live row is `PASSED`: change the report's summary and the first line of this file. That is also the condition for filing the removal of the old worker (deferred work D-4).

## Automated test run

None yet for this feature: no product code exists. The repository's existing suite was not changed by these documents. When the feature is implemented, record here the date, the platform and the result of:

```sh
bun install --frozen-lockfile && bun tsc --noEmit && bun test \
  && bun scripts/scan-evidence.ts specs/*/evidence \
  && (cd app && cargo fmt --check && cargo clippy --locked -- -D warnings && cargo test --locked) \
  && bun test tests/e2e-engine \
  && (cd frontend && bun run build && bun run lint && bun run test)
```
