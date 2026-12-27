# Quickstart: Validating Several Repositories Across Several Accounts

**Spec**: [spec.md](./spec.md) · **Report**: [evidence/acceptance-report-a.md](./evidence/acceptance-report-a.md)

Section A needs nothing but this repository. Section B needs real accounts and hosts and is **LIVE VALIDATION PENDING** until someone runs it. Account, repository and host names are never written into the report: use the placeholders the evidence export gives (`<owner-1>`, `<owner-1>/<repo-2>`).

## A. Automated (no GitHub, no engine, no second machine) — *simulated*

```bash
bun install --frozen-lockfile
bun tsc --noEmit
bun test
bun run build:worker
bun scripts/scan-evidence.ts specs/*/evidence
(cd frontend && bun run build && bun run lint && bun run test)
```

What the suite shows for this feature, once implemented:

| Area | Where |
| --- | --- |
| The allocation of a host offering between targets (table and fuzz) | `shared/allocation.test.ts` |
| A burst on one target pulls idle capacity from another, and it returns | `tests/integration/targets.test.ts` "burst" |
| The runner group: creation, comparison, hold, put back, member writes, plan refusal → repository level | `src/core/targets.test.ts` |
| Two Apps, never mixed up; no key in any response, log or export | `src/github/credentials.test.ts`, `tests/integration/security.test.ts` |
| An organization target, a personal-account target, two hosts | `tests/integration/targets.test.ts` |
| Failure of one target contained | `tests/integration/targets.test.ts` "failure" |
| Upgrade from 0.6.1 and 0.6.0; a 0.6.1 worker unchanged | `tests/integration/upgrade.test.ts` |
| Savings per repository | `src/core/spend.test.ts` |

These run against an in-memory GitHub. They show that the logic does what the design says, not that GitHub behaves as the design read it.

## B. Live acceptance, increment A — **LIVE VALIDATION PENDING**

### What you need

- A Running Man 0.6.1 installation with at least two paired hosts, to be upgraded (or a fresh installation of the new release; then A-01 and A-02 are `BLOCKED` with that reason).
- An organization with at least three private repositories, one of which will **not** be served, and the right to install a GitHub App on it and to see its runner groups.
- A personal account with one private repository.
- A workflow in each repository whose job asks for the hosts' shared extra label and prints `uname -m` and the repository's name.
- Optional, for A-22: a throwaway private repository in the organization that may be made public for a minute.

Run the parts in this order: Part 2 decides whether organization targets can be used at all.

### Part 1 — Upgrade (A-01, A-02)

1. Back up the data directory. Upgrade the server. Do not update the workers.
2. Check: the App is listed in Settings → GitHub Apps; the repository is served and marked primary; every host is paired; nothing was withdrawn. In the organization's and the repository's runner settings at GitHub, nothing new appeared.
3. Queue the repository's workflow: it runs on a host with its 0.6.1 worker.

### Part 2 — The organization target and its boundary (A-03 to A-10)

1. If the organization's App is the one already stored: at GitHub, add **Organization permission "Self-hosted runners: Read and write"** to it and approve the request on the organization. If not: Settings → Add a GitHub App, owner = the organization; install it on the repositories to be served. Note which permissions GitHub's page lists (A-03, A-04).
2. Add repository → tick two of the organization's repositories → save. Note whether the group was created or refused, and the plan the organization is on (A-05). At GitHub: the group exists, "Selected repositories", public repositories not allowed, two members.
3. Queue the workflow in the **unserved** repository of the organization. It must stay queued for ten minutes with idle runners present, then cancel it (A-06). **If an own runner takes it, stop: do not use organization targets, and report.**
4. Serve the third repository; confirm no runner was re-registered; queue its workflow (A-07).
5. Set one host's capacity to 1, drain the others; queue one job in each of two served repositories: they run one after the other on that host (A-08). Open each runner's record: it names the repository; compare the job's runner id at GitHub with the record's (A-09).
6. While a job runs on an organization runner, drain its host and watch the server log line for the withdrawal attempt: record the status GitHub answered (A-10).

### Part 3 — The personal account beside it, and capacity that follows jobs (A-11 to A-14, A-27, A-28)

1. Settings → Add a GitHub App, owner field empty, signed in to GitHub as the personal account; install on the one repository; accept the installation; serve the repository.
2. Queue its workflow; it runs. Queue the organization's: never taken by the personal target's runner (A-11).
3. With nothing waiting, a host with capacity 3 holds three idle runners, at least one per target (A-12). Capacity 1: the second target says it has no runner there; queue a job for it and the slot moves (A-13).
4. Capacity 3 on one host, all idle: queue three jobs for one target at once and time it (A-27); then alternate bursts between the two targets for 30 minutes and watch for slots going back and forth, and for any refusal by GitHub (A-28).
5. Over at least 30 jobs across both targets and two hosts, export each host's evidence and check that no sample is above capacity (A-14).

### Part 4 — Failure and limits (A-15 to A-18, A-21, A-22)

1. At GitHub, suspend the organization App's installation. The personal target keeps serving; the organization target reads unreachable. Before the ten minutes are over, queue an organization job and note whether a still-registered runner takes it (the finding of A-15). After ten minutes its idle runners are stopped and listed (A-15). Unsuspend: it serves again by itself (A-16). Repeat with the personal App (A-17).
2. Leave everything serving for two hours with normal use; read "requests left" per installation and compare with GitHub's `rate_limit` answer if you can (A-18).
3. At GitHub, change the runner group to "All repositories". Within two minutes the target is held and its idle runners withdrawn. "Put back"; it serves again (A-21).
4. With the throwaway repository served, make it public: it leaves the group and the served list (A-22).

### Part 5 — Findings, housekeeping, write-up (A-19, A-20, A-23 to A-26)

1. Remove "Administration" from the organization's App at GitHub; the organization target keeps working (A-19).
2. Two hosts with an idle organization runner each; ten jobs; record on which host each ran (A-20).
3. Drain a host that holds runners of both targets; "drained" is confirmed (A-23).
4. Spend → this month: savings per repository, per account, total; compare with the jobs' durations at GitHub (A-24).
5. Stop serving one repository; remove the personal target; remove its App. The group shrinks; the target's registrations are gone; the dashboard says the App still exists at GitHub (A-25).
6. Export evidence; save it under `evidence/`; run `bun scripts/scan-evidence.ts specs/*/evidence`; check that no real account or repository name appears (A-26).

## C. Spot checks

```bash
# No key, token or one-job configuration in the stored data's text columns or the logs of a test run
bun test tests/integration/security.test.ts
# The worker interface did not change
git diff --stat <0.6.1 tag> -- worker/ shared/protocol.ts
# No inline deferred-work marker
bun test tests/integration/security.test.ts -t "deferred"
```

## Status

Section A runs and passes for release 0.7.0. Nothing in section B has been run: every live check is **LIVE VALIDATION PENDING**.
