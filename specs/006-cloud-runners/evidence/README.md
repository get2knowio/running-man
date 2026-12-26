# Validation Evidence

**The feature is not yet accepted.** It is not implemented, and no live check has been performed. The acceptance run needs a GitHub App installation, a test repository, a paired Apple Silicon Mac and, for some rows, a provider account and a billing credential — none of which were available where this feature was specified and planned.

| What | Where | Status |
| --- | --- | --- |
| Acceptance report (versions, every check, expected versus actual, blocked checks, simulated versus live) | [acceptance-report.md](./acceptance-report.md) | Template. Every live row **LIVE VALIDATION PENDING** |
| Procedure | [quickstart.md](../quickstart.md) section B | — |
| The switch end to end (own → GitHub-hosted → provider → own; switch-back; outside change) | checks C-01 to C-07, C-17 | **LIVE VALIDATION PENDING** |
| Spend against a budget, with source and reading time; budget action | checks C-08, C-09 | **LIVE VALIDATION PENDING** |
| Own-runner minutes and estimated saving | check C-11 | **LIVE VALIDATION PENDING** |
| Permission missing, then approved without re-creating the App | checks C-14 to C-16 | **LIVE VALIDATION PENDING** |
| The App on a second account | check C-18 | **LIVE VALIDATION PENDING** |
| Facts read but not tried (research marks "secondary" and "unverified") | checks C-01, C-03, C-04, C-10, C-12 to C-14, C-16, C-20 to C-23, C-25 | **LIVE VALIDATION PENDING** |

Simulated results will come from the automated suite, which drives the same sequences against a fake GitHub and fake usage sources with a controllable clock. They show that the logic does what the design says. They do not show that GitHub's variables, `runs-on` expressions, job listings, billing figures or App permissions behave as the design read them, and no simulated row may stand in for a live one.

## What the design read but could not try

Kept here so that nobody mistakes the design's confidence for knowledge. Sources and marks are in [research.md](../research.md).

- Whether an App installation can read an **organization's** billing usage: GitHub's permission tables say yes (Organization "Administration: read"); GitHub's tutorial says the endpoints take a classic personal token, and Apps only at enterprise level. **C-20.**
- Whether any **read-only** token is accepted for billing usage. **C-21.**
- That a personal account's billing **cannot** be read by an installation (no contradiction found; not tried).
- `fromJSON(vars.X || '[…]')` in `runs-on`; that queued jobs keep their labels; what later jobs of a running workflow and re-runs do; that fork pull requests receive no variables. **C-01, C-03, C-04, C-12, C-13.**
- Everything about Blacksmith: labels, rates, allowance, and any way to read usage. Its documentation could not be reached. **C-05, C-25.**
- The addresses of GitHub's App settings pages. **C-16.**

## When the run is made

1. Save the export from `/api/cloud/evidence?since=<start ms>` here as `cloud.json`.
2. Save redacted excerpts of the server log as `server.log.txt`. Job links in the form `<owner>/<repo>/actions/runs/<id>`.
3. Run `bun scripts/scan-evidence.ts specs/006-cloud-runners/evidence` and fix anything it reports before committing. No token, credential, usage address, account name or operator identity belongs in this folder.
4. Fill in [acceptance-report.md](./acceptance-report.md): replace each **PENDING** with `PASSED`, `FAILED` or `BLOCKED` and the date.
5. Where a live result contradicts the research, change the mark in `research.md` and the wording in `docs/cloud-runners.md` in the same commit.
6. Only if every required live row is `PASSED`: change the report's summary and the first line of this file.

## Automated test run

**None yet.** The feature has not been implemented; there is no simulated result to report. When it is, record here the command, the date, the platform, and the counts, as `specs/004-sleep-recovery-qualification/evidence/README.md` does — marked **simulated only**.
