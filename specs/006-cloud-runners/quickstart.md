# Quickstart: Validating Cloud Runner Switch and Spend

**Spec**: [spec.md](./spec.md) · **Contracts**: [contracts/](./contracts/) · **Data**: [data-model.md](./data-model.md)

Two kinds of validation, kept apart. Section A needs nothing but this repository and proves the logic against stand-ins. Section B needs a real GitHub repository, a paired Mac and — for some rows — a provider account, and is the only thing that proves GitHub behaves as [research.md](./research.md) read it. **No row of A may stand in for a row of B.**

## A. Automated (no GitHub, no Mac, no provider) — *simulated*

```sh
bun install --frozen-lockfile
bun tsc --noEmit
bun test
bun run build:worker
bun scripts/scan-evidence.ts specs/*/evidence
(cd frontend && bun run build && bun run lint && bun run test)
```

Expected: all green, including every suite of 002–004 **without edits to their assertions** — the automated form of "everything else works as today" (SC-010). Beyond those, this covers:

| What | Where |
| --- | --- |
| The state table of [contracts/switch-variable.md](./contracts/switch-variable.md), row by row; label-set comparison; job classification; permission comparison | `shared/cloud.test.ts` |
| Minutes, figures, totals, budgets and thresholds as pure rules | `shared/spend.test.ts` |
| The neutral usage format, field by field | `shared/usage-format.test.ts` |
| Migration 6 from a 0.4.0 database; nothing is written to GitHub by an upgrade | `src/db/schema.test.ts`, `tests/integration/upgrade.test.ts` |
| Choose, read back, unconfirmed, refused; outside change; unrecognised left alone; own = absent | `src/core/cloud-switch.test.ts`, `tests/integration/cloud.test.ts` |
| Switch-back due, overdue, after restart; budget action once per period; 24-hour warning | `src/core/cloud-guards.test.ts` |
| Observer within 600 requests an hour; unserved list; not picking up; coverage | `src/core/job-observer.test.ts`, `src/core/request-budget.test.ts` |
| Figures, basis, totals, thresholds, savings; failed reading never zero | `src/core/spend.test.ts`, `src/usage/*.test.ts` |
| Installations, acceptance, permission comparison, repository from another installation | `src/core/installations.test.ts`, `src/routes/github-app.test.ts` |
| No credential in any response, log line, change record or export | `tests/integration/security.test.ts` |
| The nine acceptance steps of User Story 9 in order, against the fakes | `tests/integration/cloud-acceptance.test.ts` |
| The reference workflow parses, falls back to exactly the own-runner labels, prints measured facts | `tests/integration/workflows.test.ts` |
| Screens: cloud card in every state, limits always visible, basis badges, write-only credential fields | `frontend/src/**/*.test.tsx` |

## B. Live acceptance — **LIVE VALIDATION PENDING**

Every row of [evidence/acceptance-report.md](./evidence/acceptance-report.md) starts PENDING. Run this once the feature is implemented.

### What you need

- The reference installation of this release, with the server and the Mac worker of the same version, a paired Apple Silicon Mac, and capacity 1.
- A **test** private repository in an account you own — an organization for rows C-18 and C-20 — connected in Settings.
- The GitHub App **as it exists before this release** (so that the permission is genuinely missing at the start).
- `docs/proof-workflow/running-man-switch.yml` copied to the repository's default branch, plus a copy with two jobs joined by `needs` for C-04, and one long job (`running-man-long.yml` from 004) to hold the runner for C-03 and C-10.
- For C-05: a provider account whose runners serve that repository (the guide's example is Blacksmith). Without one, C-05 is still valid — it checks what the job *asks for* — and the job is cancelled by hand afterwards.
- For C-20/C-21: willingness to grant Organization "Administration: read" to the App, or to create a token; otherwise mark those rows BLOCKED with that reason.

### Part 1 — Before the permission (C-19, C-15, C-14, C-16)

1. Upgrade from 0.4.0. In GitHub, confirm the repository has no variable named `RUNNING_MAN_RUNS_ON`. Record C-19.
2. Open the dashboard. The cloud panel names the missing permission and how to grant it; start a runner, run the 002 proof job, drain and resume — all as before. Record the first half of C-15.
3. Follow the steps in Settings to add "Variables: read and write" to the App **without re-creating it**, and approve it for the installation. Note every place where the wording or a link did not match GitHub. Record C-16.
4. Without restarting anything, time how long until the switch becomes available. Record the second half of C-15. In Settings, read the permission as listed for the installation and note the key GitHub uses. Record C-14.

### Part 2 — The switch (C-01 to C-07, C-17)

5. With the switch on own runners, run the reference workflow. It runs on your runner; the log shows Linux / ARM64. Record C-01.
6. Define a GitHub-hosted destination (labels `ubuntu-24.04-arm`, architecture ARM64). Start the long job so the own runner is busy, then queue the reference workflow (job J1, waiting for the own runner). Choose GitHub-hosted with a switch-back in 30 minutes. Queue the reference workflow again (J2).
7. J2 runs on a GitHub-hosted runner; note the runner group name GitHub shows for it. Record C-02. J1 still asks for the own-runner labels and runs on your runner when it is free. Record C-03.
8. Start the two-job workflow while on own runners; while its first job runs, choose GitHub-hosted. Note which labels the second job asks for. Record C-04 (either answer is acceptable; the guide is corrected to match).
9. Define the provider destination. Choose it. Queue the reference workflow; in GitHub, read the labels the job asks for. Record C-05.
10. Choose own runners. Confirm in GitHub the variable is gone. Queue the reference workflow; it runs on your runner. Record C-06.
11. Choose GitHub-hosted with a switch-back 10 minutes ahead and leave the dashboard closed. At that time + 2 minutes, confirm in GitHub the variable is gone and read the change record. Record C-07.
12. In GitHub's own settings: set the variable to the provider's labels; then to `["something-else"]`; then to `not json`; then delete it. After each, wait up to 2 minutes and compare the dashboard. Record C-17.

### Part 3 — Availability (C-10)

13. On own runners with the runner busy, queue the reference workflow and watch the unserved list: note when the job appears and the wait shown against a stopwatch. With the provider destination on and no provider serving, queue a job and wait for the "not picking jobs up" warning. Record C-10. Cancel leftover jobs in GitHub by hand.

### Part 4 — Spend and savings (C-08, C-09, C-11, C-20 to C-23, C-25)

14. Set a rate on each destination and a total budget. Open the Spend page with no credential: each destination reads "unknown — not reported" with a labelled estimate. Record the estimate part of C-08.
15. Enable GitHub's figures through the App permission (organization). Record whether the reading succeeds (C-20). If you prefer or it fails, supply a token: try a fine-grained one first, then a classic one, and note for each what GitHub accepted and what scopes were shown (C-21).
16. Compare the Spend page with GitHub's own billing page for the same month: minutes, value, billed, by SKU, by repository. Note any SKU that holds your own runners' minutes (C-22) and, by running one short GitHub-hosted job and re-reading every 15 minutes, how long it takes to appear (C-23). Record C-08.
17. Set the total budget just above the current figure with the action "switch back to own runners", turn GitHub-hosted on, run jobs until a reading crosses it (or lower the budget below the figure). Record what happened and when (C-09). Repeat with "warn only".
18. Name GitHub-hosted as the comparison. Check own-runner jobs and minutes against GitHub's job list for the month, and the saving against minutes × rate. Record C-11.
19. Optional: point the provider destination's usage source at an address returning the neutral format and compare with the provider's own page. Record C-25, or leave it PENDING / BLOCKED.

### Part 5 — Accounts, forks, re-runs, limits (C-18, C-12, C-13, C-24)

20. From Settings, install the App on a second account you own without re-creating it; if GitHub does not offer the account, follow the guidance for a restricted App and note which path you took. Connect a repository there, then return to the first. Record C-18 with the time taken.
21. If the account allows forks of the private repository: open a pull request from a fork while GitHub-hosted is on and read the labels its job asks for. Record C-12, or BLOCKED.
22. With GitHub-hosted on, re-run a job that originally ran on your own runner; read the labels of the new attempt. Record C-13.
23. Leave the installation running for an hour with a few jobs queued; read the request count from the evidence export. Save the export and logs under `evidence/`, run the scan. Record C-24.

### Write it up

Follow [evidence/README.md](./evidence/README.md): save the export, run `bun scripts/scan-evidence.ts specs/006-cloud-runners/evidence`, and fill in the report. Where a live result contradicts [research.md](./research.md), correct the research table's mark and the guide in the same change.

## C. Spot checks

- **Nothing written at rest**: stop the server, delete `RUNNING_MAN_RUNS_ON` in GitHub, start the server, wait five minutes — the variable is still absent.
- **Credential never returned**: `curl` every `/api/cloud*` route as the operator and search the bodies for the token you supplied.
- **Limits visible**: the routing-switch-not-a-security-boundary sentence is on screen in every state of the cloud card, including "permission missing".

## Status

| Section | Status |
| --- | --- |
| A. Automated | Run on 2026-12-26 — **simulated only**. Counts in [evidence/README.md](./evidence/README.md). |
| B. Live acceptance | **LIVE VALIDATION PENDING** — every row. |
