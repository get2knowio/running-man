# Validation Evidence

| Validation | Status | Evidence |
| --- | --- | --- |
| Positive: proof workflow completes on the paired Mac's runner and reports Linux / ARM64 / aarch64 ([quickstart.md](../quickstart.md) section B) | **LIVE VALIDATION PENDING** | — |
| Negative: amd64-only image is refused and no runner appears in GitHub ([quickstart.md](../quickstart.md) section C) | **LIVE VALIDATION PENDING** | — |

Neither live validation has been performed. They need an Apple Silicon Mac, a GitHub App and a private repository, none of which were available where this feature was implemented. The automated suite (quickstart section A) exercises the same flows against a fake GitHub and recorded command output; that is not a substitute for the live proof.

When you run them, save the dashboard's redacted evidence export here as `positive.json` and `negative.json`, replace the status above with the date, and add the redacted job log excerpt for the positive run.

## Automated test run (2026-12-24, no GitHub, no Mac)

| Command | Result |
| --- | --- |
| `bun tsc --noEmit` | clean |
| `bun test` | 270 pass, 0 fail, 33 files |
| `bun run build:worker` | built a Mach-O arm64 binary (cross-compiled, not run on a Mac) |
| `cd frontend && bun run build && bun run lint` | clean |
| `cd frontend && bun run test` | 29 pass, 0 fail, 5 files |
