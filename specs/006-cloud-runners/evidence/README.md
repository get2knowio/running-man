# Validation Evidence

**The feature is not yet accepted.** It is implemented and passes its automated suite against a simulated GitHub; no live check has been performed. The acceptance run needs a GitHub App installation, a test repository, a paired Apple Silicon Mac and, for some rows, a provider account and a billing credential — none of which were available where this feature was specified and planned.

| What | Where | Status |
| --- | --- | --- |
| Acceptance report (versions, every check, expected versus actual, blocked checks, simulated versus live) | [acceptance-report.md](./acceptance-report.md) | Simulated rows filled in. Every live row **LIVE VALIDATION PENDING** |
| Procedure | [quickstart.md](../quickstart.md) section B | — |
| The switch end to end (own → GitHub-hosted → provider → own; switch-back; outside change) | checks C-01 to C-07, C-17 | **LIVE VALIDATION PENDING** |
| Spend against a budget, with source and reading time; budget action | checks C-08, C-09 | **LIVE VALIDATION PENDING** |
| Own-runner minutes and estimated saving | check C-11 | **LIVE VALIDATION PENDING** |
| Permission missing, then approved without re-creating the App | checks C-14 to C-16 | **LIVE VALIDATION PENDING** |
| The App on a second account | check C-18 | **LIVE VALIDATION PENDING** |
| Facts read but not tried (research marks "secondary" and "unverified") | checks C-01, C-03, C-04, C-10, C-12 to C-14, C-16, C-20 to C-23, C-25 | **LIVE VALIDATION PENDING** |

Simulated results come from the automated suite, which drives the same sequences against a fake GitHub and fake usage sources with a controllable clock. They show that the logic does what the design says. They do not show that GitHub's variables, `runs-on` expressions, job listings, billing figures or App permissions behave as the design read them, and no simulated row may stand in for a live one.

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

Run on 2026-12-26 on Linux x86_64 with Bun 1.4.5. **Simulated only**: a fake GitHub, fake usage sources and a controllable clock. No GitHub, no Mac, no provider.

```sh
bun install --frozen-lockfile && bun tsc --noEmit && bun test && bun run build:worker \
  && bun scripts/scan-evidence.ts specs/*/evidence \
  && (cd frontend && bun run build && bun run lint && bun run test)
```

| Step | Result |
| --- | --- |
| Type check | clean |
| Server, shared and worker tests (`bun test`), three runs | each run: 1322 tests in 99 files, 8762 assertions — 1321 pass, **1 fail** |
| The one failure | `worker/loop-recovery.test.ts` "a launch whose container appears while the Mac is being listed is not lost sight of". It fails the same way before this feature (0.4.0: 809 of 810), is timing-sensitive, and is in code this feature does not touch (`worker/` is unchanged). It is being fixed separately. |
| This feature's own suites (`bun test src shared tests`) | 1146 tests in 79 files — all pass |
| Worker build | compiles (`bun-darwin-arm64`), 25 modules, unchanged sources |
| Evidence scan | `Scanned 8 file(s): clean.` |
| Frontend build | clean |
| Frontend lint | clean |
| Frontend tests | 178 tests in 20 files — all pass |

Also done by hand, **simulated**: the server was started with an empty database and no GitHub App, and separately over the test suite's fake GitHub, and the dashboard, Settings and Spend pages were driven in a headless browser (permission missing, permission granted, destinations defined, switch with confirmation, change made outside, switch back, GitHub unreachable). That shows the screens and the server agree with each other. It shows nothing about GitHub.

Assertions of earlier suites that were changed, because this feature deliberately changes what they describe: the App manifest's permissions now include `actions_variables: write` (`src/routes/github-app.test.ts`); repositories are listed with their installation and account (`src/routes/api.github.test.ts`); the list of routes the GitHub client may call gained the variable, run, job and billing reads (`src/github/client.test.ts`); the version is 0.5.0 (`shared/version.test.ts`, `src/core/snapshot.test.ts`); two frontend fixtures gained the new snapshot fields (`frontend/src/components/ConnectionCard.test.tsx`). No assertion about runners, capacity, draining, recovery or the worker protocol was changed.

## A result that somebody else observed: REPORTED

A result this project did not observe itself is never written as confirmed and never left out. It is recorded as **reported**, in the status cell of its row, in exactly this form:

```
**REPORTED by the operator, YYYY-MM-DD; not verified by us**: <what was reported, in the reporter's own terms>
```

The rule:

- The date is the day of the run as it was reported. A file whose summary line gives the date once may leave it out of its rows, and then says so in that summary.
- A row keeps what the report said it did **not** show, and any deviation from the step as written.
- **PASSED** is only for a run whose output is in this folder. A reported row never makes a report read accepted, and a row nobody reported stays **LIVE VALIDATION PENDING**.
- Nothing is reconstructed: a value enters only from the operator's own notes or pasted output. Not from memory, and not from a summary of a conversation. Without them the row stays pending.
- No real repository, organization, person, host name or address: placeholders such as `<owner-1>/<repo-1>` and `host-1`.
- Run `bun scripts/scan-evidence.ts specs/*/evidence` before committing.
