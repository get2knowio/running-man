# Acceptance Report A: Several Apps, Served Repositories, One Pool Allocated by Demand (increment A, release 0.7.0)

> **Summary: NOT YET ACCEPTED.** Increment A is implemented as release 0.7.0 and its automated suite passes against an in-memory GitHub (section 3). No acceptance run against GitHub has been carried out: every live row below reads **LIVE VALIDATION PENDING**. No simulated row stands in for a live one.

Status values: `PASSED` · `FAILED` · `BLOCKED` (could not be carried out — give the reason) · `PENDING` (not yet attempted). A row is **live** if it was observed on a real installation against GitHub with real accounts and machines, and **simulated** if it comes from the automated suite running against stand-ins.

**Required** rows must be `PASSED` for the increment to be accepted. **Finding** rows record a fact the design could not verify; any outcome is acceptable provided the product's wording and the guide are corrected to match it, and the row then reads `PASSED` with the finding written in "Actual". A-06 is the exception among findings: it is **Required**, and if it fails, organization targets are not used.

## 1. What was tested

Accounts, repositories and hosts are written as the evidence export's placeholders, never by name.

| Item | Value |
| --- | --- |
| Date(s) of the run | PENDING |
| Carried out by | PENDING |
| Release tag; server version from `/health` | PENDING |
| Upgraded from (release, migration), or fresh | PENDING |
| Account 1: kind (organization), plan, number of private repositories served / not served | PENDING |
| Account 2: kind (personal), repositories served | PENDING |
| App of account 1: created by which release; permissions as GitHub lists them | PENDING |
| App of account 2: the same | PENDING |
| Hosts: for each, architecture **as its worker measured it**, capacity, worker version | PENDING |
| The shared extra label used by the workflows (withheld unless needed) | PENDING |
| Browser | PENDING |

## 2. Live checks

Job links are written as `<owner-n>/<repo-n>/actions/runs/<id>`.

| Id | Check | Expected | Actual | Job link (redacted) | Class | Status | Spec |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A-01 | Upgrade a 0.6.1 installation with one App, a connected repository and paired hosts | The App is first in the list with its key working; the repository is served and primary; every host paired; nothing withdrawn; nothing new at GitHub | | | Required | **LIVE VALIDATION PENDING** | US6.1–3, SC-008 |
| A-02 | Run a job with a host's 0.6.1 worker, not updated | The job runs | | | Required | **LIVE VALIDATION PENDING** | US6.4, SC-011 |
| A-03 | Add an App for the second account while runners of the first are serving | A second App is listed; the first target's runners untouched; zero re-registrations | | | Required | **LIVE VALIDATION PENDING** | US1.1, SC-001 |
| A-04 | Give the organization's App Organization "Self-hosted runners: Read and write" (added to an existing App, or requested by a new one through the manifest) and register a runner at organization level | Registration succeeds; record every permission the App holds at that moment and whether the manifest accepted the permission | | | Required + Finding (which permissions suffice) | **LIVE VALIDATION PENDING** | US2.1, research U3 |
| A-05 | Serve the first repository of the organization | A runner group is created: selected repositories, public not allowed, one member. Record the organization's plan. If GitHub refuses: the repository is served at repository level and the dashboard says this organization is served repository by repository | | | Finding (plans) | **LIVE VALIDATION PENDING** | US2.1, US2.9, research U1 |
| A-06 | Queue a job, asking the hosts' labels, in a private repository of the organization that is **not** served, with idle organization runners present; wait 10 minutes | It stays queued; no own runner takes it | | | **Required** (the boundary) | **LIVE VALIDATION PENDING** | US2.5, US7.2, SC-005, research U2 |
| A-07 | Serve a further repository of the organization and run its job | Added to the group by one write; no runner re-registered; the job runs. Record any permission error | | | Required + Finding (permission of the member write) | **LIVE VALIDATION PENDING** | US2.3, research U6 |
| A-08 | One host at capacity 1, others drained; one job in each of two served repositories of the organization | Both run there, one after the other, with no change by the operator | | | Required | **LIVE VALIDATION PENDING** | US2.2, SC-003 |
| A-09 | Open the records of the two runners of A-08; compare with the jobs at GitHub | Each record names its job's repository; the job's runner id equals the record's | | | Required + Finding (ids) | **LIVE VALIDATION PENDING** | US4.2, FR-041, research U4 |
| A-10 | Ask for the withdrawal of an organization runner while it runs a job (drain its host) | The job is not stopped; record the status GitHub answered | | | Finding | **LIVE VALIDATION PENDING** | FR-030, research U5 |
| A-11 | Serve the personal account's repository through its own App; queue a job there and one in the organization | Each runs on a runner of its own target; neither is taken by the other's | | | Required | **LIVE VALIDATION PENDING** | US3.8, US7.1 |
| A-12 | Two targets, nothing waiting, on a host with capacity 3 | Three idle runners, at least one for each target | | | Required | **LIVE VALIDATION PENDING** | US3.1 |
| A-13 | Two targets on a host with capacity 1; then queue a job for the target without a runner there | One runner, for the first in order; the other target says it has no runner there. With the job waiting and nothing waiting for the first, the slot moves and the job runs | | | Required | **LIVE VALIDATION PENDING** | US3.2, FR-032 |
| A-14 | Over at least 30 jobs across both targets and two hosts, sample each host's runners against its capacity (evidence export) | Zero samples above capacity or maximum, over all targets | | | Required | **LIVE VALIDATION PENDING** | US3.4, SC-004 |
| A-15 | Suspend the organization App's installation at GitHub | The personal target keeps serving and gets the freed slots; the organization target reads unreachable; after 10 minutes its idle runners are stopped and listed. Record whether a still-registered runner took a job in between | | | Required + Finding (suspended App's runners) | **LIVE VALIDATION PENDING** | US5.1, US5.2, SC-007, research U7 |
| A-16 | Unsuspend it | The target serves again without the operator, after its group was read | | | Required | **LIVE VALIDATION PENDING** | US5.6 |
| A-17 | Suspend the personal account's App installation | The organization target keeps serving | | | Required | **LIVE VALIDATION PENDING** | US7.3 |
| A-18 | Two hours of normal use with every repository served; read "requests left" per installation | Under half of each installation's hourly allowance used; record any secondary limit met | | | Required + Finding | **LIVE VALIDATION PENDING** | SC-010, research U8 |
| A-19 | Remove "Administration" from the organization's App at GitHub, once the organization target works | The organization target keeps registering and serving; record whether a re-installation or approval was asked for | | | Finding | **LIVE VALIDATION PENDING** | Owner decision 2, research U9 |
| A-20 | Two hosts each with an idle organization runner; 10 jobs | Each runs on one of them; record the split | | | Finding | **LIVE VALIDATION PENDING** | research U10 |
| A-21 | At GitHub, open the runner group to all repositories | Within 2 minutes: nothing new registered there, idle runners withdrawn, the difference shown; "Put back" restores it and the target serves | | | Required | **LIVE VALIDATION PENDING** | US2.6, SC-006 |
| A-22 | Make a served throwaway repository public | It leaves the group and the served list, with the reason | | | Required if a throwaway repository is available; else `BLOCKED` with reason | **LIVE VALIDATION PENDING** | US2.7, FR-022 |
| A-23 | Drain a host holding runners of both targets | Idle runners of both withdrawn; busy finish; "drained" confirmed | | | Required | **LIVE VALIDATION PENDING** | US3.5, FR-034 |
| A-24 | Spend view for the month of the run | Savings per repository, per account and total; each within one minute per job of the jobs' durations at GitHub; the sum equals the total | | | Required | **LIVE VALIDATION PENDING** | US4.1, US7.4, SC-009 |
| A-25 | Stop serving one repository; remove the personal target; remove its App | The group loses the member; the target's registrations are gone; the App's key is erased and the dashboard says the App still exists at GitHub | | | Required | **LIVE VALIDATION PENDING** | US1.5, US2.4, FR-025 |
| A-26 | Export the evidence, save it here, scan it | The scan is clean; no real account, repository or host name appears | | | Required | **LIVE VALIDATION PENDING** | US7.5, FR-057, SC-012 |
| A-27 | Two targets on one host, capacity 3, all idle; queue three jobs for one target at once | The first starts at once on the standing runner; within four minutes idle runners of the other target (above its minimum) are withdrawn and runners registered for the waiting target; the other target keeps one idle runner throughout. Record the times | | | Required + Finding (delay) | **LIVE VALIDATION PENDING** | US9.1, US9.3, SC-014, research U11 |
| A-28 | Then queue jobs for the other target; repeat the two bursts alternately for 30 minutes | Slots return; no slot goes back and forth within two minutes; no busy runner is stopped; GitHub refuses or throttles nothing. Record registrations per minute | | | Required + Finding (churn) | **LIVE VALIDATION PENDING** | US9.2, US9.7, FR-079, research U12 |

## 3. Simulated checks

From the automated suite of release 0.7.0 (in-memory GitHub, stand-in workers, controllable clock). **Nothing here may be used to mark a row of section 2.**

| Area | Where | Result |
| --- | --- | --- |
| Upgrade of a 0.6.x database: one App with its sealed key unchanged, one repository, a paired host and its runner kept; nothing asked of or written to GitHub; an older worker unchanged | `src/db/schema.test.ts`, `tests/integration/targets-trouble.test.ts`, `tests/integration/upgrade.test.ts` | simulated: pass |
| Upgrade with an App that cannot see the connected repository: said as that on the target and the host, not as waiting for GitHub; asked again with a growing delay; logged on change and then slowly; repositories offered | `tests/integration/targets-trouble.test.ts` | simulated: pass |
| Several Apps: add, list, remove (refused in use); keys sealed, erased, in no answer or log line | `src/github/credentials.test.ts`, `src/routes/github-app.test.ts`, `tests/integration/apps.test.ts` | simulated: pass |
| Allocation: table cases and fuzzed properties | `shared/allocation.test.ts` | simulated: pass |
| An organization and two further accounts on two hosts; a job reaches only a runner whose target reaches its repository | `tests/integration/targets.test.ts` | simulated: pass |
| A burst on one target pulls idle capacity from another and it returns; no host above its capacity; no busy runner withdrawn | `tests/integration/targets.test.ts` | simulated: pass |
| Runner group changed outside (four ways), deleted, a name not adopted; put back by the operator only | `tests/integration/targets-trouble.test.ts` | simulated: pass |
| One App suspended, one installation unreachable or rate-limited: the other targets keep serving and take its slots | `tests/integration/targets-trouble.test.ts` | simulated: pass |
| The plan refuses a runner group, or the permission is missing → repository-level targets, said on the target | `tests/integration/targets-trouble.test.ts` | simulated: pass |
| A public repository is refused; a served one that turns public is stopped | `tests/integration/targets-trouble.test.ts` | simulated: pass |
| Savings per repository, per account and in total; each repository observed within its installation's allowance | `tests/integration/targets.test.ts` | simulated: pass |
| The redacted host record names targets by placeholder | `tests/integration/apps.test.ts` | simulated: pass |
| Dashboard: targets table, add-repository dialog, Apps panel, the runner's target | `frontend/src/components/TargetList.test.tsx`, `frontend/src/components/InstallationsSection.test.tsx` | simulated: pass |
| The real server with an in-memory GitHub in a browser: two Apps, three then four served repositories, two hosts | by hand, 2026-12-27; nothing of GitHub involved | simulated: observed |

## 4. Findings and corrections

PENDING.
