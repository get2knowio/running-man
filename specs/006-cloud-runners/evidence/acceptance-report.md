# Acceptance Report: Cloud Runner Switch and Spend Against a Budget

> **Summary: NOT YET ACCEPTED.** The feature is implemented and its simulated checks (section 3) were run on 2026-12-26. No acceptance run has been carried out against GitHub, a Mac or a provider. Every live row below reads **LIVE VALIDATION PENDING**. No simulated row stands in for a live one.

Status values: `PASSED` · `FAILED` · `BLOCKED` (could not be carried out — give the reason) · `PENDING` (not yet attempted). A row is **live** if it was observed on a real installation against GitHub and **simulated** if it comes from the automated suite running against stand-ins. A simulated row never changes the status of a live row.

**Required** rows must be `PASSED` for the feature to be accepted. **Finding** rows record a fact the design could not verify; any outcome is acceptable provided the product's wording and the guide are corrected to match it, and the row then reads `PASSED` with the finding written in "Actual".

## 1. What was tested

| Item | Value |
| --- | --- |
| Date(s) of the run | PENDING |
| Carried out by | PENDING |
| Release tag; server version from `/health`; worker version | PENDING |
| Server, worker and published tag are the same release | PENDING |
| Account kind of the test repository's owner (as GitHub reports it) | PENDING |
| GitHub App: owned by; created by which release; visibility as GitHub shows it | PENDING |
| Installation permissions as GitHub lists them, before and after | PENDING |
| Destinations defined (kind, declared architecture, rate — names withheld) | PENDING |
| Provider used for C-05, if any | PENDING |
| Credential route used for GitHub's figures (none / App permission / token kind) | PENDING |
| Mac model, macOS, container engine | PENDING |
| Browser | PENDING |

## 2. Live checks

Job links are written as `<owner>/<repo>/actions/runs/<id>`.

| Id | Check | Expected | Actual | Job link (redacted) | Kind | Class | Status | Spec |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C-01 | Variable not set; reference workflow queued | Runs on the operator's own runner; log shows Linux / ARM64 / aarch64; the `runs-on` line is accepted by GitHub | — | — | live | required | **LIVE VALIDATION PENDING** | SC-001, FR-068 |
| C-02 | GitHub-hosted chosen; job queued afterwards | Dashboard shows GitHub-hosted as held within 30 s; the job runs on a GitHub-hosted runner (note the runner group name GitHub reports) | — | — | live | required | **LIVE VALIDATION PENDING** | SC-002 |
| C-03 | A job queued before the change | Keeps the own-runner labels and runs on the own runner | — | — | live | required | **LIVE VALIDATION PENDING** | SC-002, FR-021 |
| C-04 | A later job (`needs`) of a run started before the change | Record which labels it asks for | — | — | live | finding | **LIVE VALIDATION PENDING** | FR-021 |
| C-05 | Provider chosen; job queued afterwards | GitHub lists the provider's labels for the job | — | — | live | required | **LIVE VALIDATION PENDING** | SC-003 |
| C-06 | Switch back | GitHub holds no variable; the next job runs on the own runner | — | — | live | required | **LIVE VALIDATION PENDING** | SC-004 |
| C-07 | Switch-back time, dashboard closed | Variable gone within 2 min of the time; change record shows the timer as cause | — | — | live | required | **LIVE VALIDATION PENDING** | SC-005 |
| C-08 | Spend view with budgets | Each destination: minutes, value, billed, left of budget and allowance, source, reading time, basis; figures agree with the source's own page; estimates labelled with rate | — | — | live | required | **LIVE VALIDATION PENDING** | SC-006 |
| C-09 | Budget reached | "Switch back": variable gone within 2 min of the reading, cause recorded with figure and basis. "Warn only": warning, no change | — | — | live | required | **LIVE VALIDATION PENDING** | SC-007 |
| C-10 | A queued job nothing serves | Listed within 3 min of its 2-minute mark; wait correct to 1 min; "not picking jobs up" after 5 min on a destination | — | — | live | required | **LIVE VALIDATION PENDING** | SC-012 |
| C-11 | Own-runner minutes and saving | Jobs and minutes equal GitHub's job list, each rounded up; saving = minutes × rate, labelled estimate with the rate | — | — | live | required | **LIVE VALIDATION PENDING** | SC-008 |
| C-12 | Pull request from a fork while a destination is on | Record the labels its job asks for (expected: the workflow's fallback) | — | — | live | finding | **LIVE VALIDATION PENDING** | FR-021, FR-069 |
| C-13 | Re-run of a job after the switch changed | Record whether the new attempt asks for the old or the new labels | — | — | live | finding | **LIVE VALIDATION PENDING** | FR-069 |
| C-14 | Name of the permission as GitHub reports it for an installation | Record the key; expected `actions_variables` | — | — | live | finding | **LIVE VALIDATION PENDING** | FR-023, FR-063 |
| C-15 | Without the permission, then with it | Before: the panel explains; runners, capacity, drain, recovery, evidence all work. After approval: switch available within 2 min, nothing restarted | — | — | live | required | **LIVE VALIDATION PENDING** | SC-010, SC-015 |
| C-16 | Adding the permission without re-creating the App | The guidance and links lead there; the App id is unchanged; record any address or wording that did not match GitHub | — | — | live | required | **LIVE VALIDATION PENDING** | FR-064 |
| C-17 | Variable changed in GitHub directly | Another destination's labels → that destination, "changed outside"; unknown labels → unrecognised, exact value; not JSON → "jobs will fail to start"; deleted → own runners. Each within 2 min, none altered by Running Man | — | — | live | required | **LIVE VALIDATION PENDING** | SC-009, SC-011 |
| C-18 | The App on a second account | Installed without re-creating; listed; repository connected from it in under 10 min; record the path taken if the App was restricted | — | — | live | required | **LIVE VALIDATION PENDING** | SC-014 |
| C-19 | Upgrade from 0.4.0 | No variable created; nothing changed in GitHub or on the Mac | — | — | live | required | **LIVE VALIDATION PENDING** | SC-016 |
| C-20 | Organization billing usage through the App | Record whether Organization "Administration: read" makes the reading succeed | — | — | live | finding | **LIVE VALIDATION PENDING** | FR-038 |
| C-21 | Billing usage with a supplied token | Record which kind of token GitHub accepts (fine-grained, classic), the scopes shown, for an organization and for a personal account | — | — | live | finding | **LIVE VALIDATION PENDING** | FR-038, FR-047 |
| C-22 | Own-runner usage in GitHub's figures | Record whether it appears, and under which category | — | — | live | finding | **LIVE VALIDATION PENDING** | FR-038 |
| C-23 | Delay of GitHub's figures | Record how long after a job its usage appears | — | — | live | finding | **LIVE VALIDATION PENDING** | FR-045 |
| C-24 | Request count and evidence | At most 600 requests in any hour for this feature; the saved evidence passes the credential scan | — | — | live | required | **LIVE VALIDATION PENDING** | SC-017, SC-013 |
| C-25 | A provider's usage through the neutral address (optional) | Figures agree with the provider's own page; record how they were produced | — | — | live | finding | **LIVE VALIDATION PENDING** | FR-039 |

## 3. Simulated checks

Filled in from the automated suite run of 2026-12-26 (Linux x86_64, Bun 1.4.5; counts in [README.md](./README.md)). Every row is **simulated**: a fake GitHub, fake usage sources, a controllable clock.

| Id | What the suite shows | Where | Status |
| --- | --- | --- | --- |
| S-01 | The nine acceptance steps of User Story 9, in order, against the fakes | `tests/integration/cloud-acceptance.test.ts` | PASSED (simulated) 2026-12-26 |
| S-02 | State table of the switch variable, every row | `shared/cloud.test.ts` | PASSED (simulated) 2026-12-26 |
| S-03 | An unrecognised value survives every tick; only the three stated paths replace it | `tests/integration/cloud.test.ts` | PASSED (simulated) 2026-12-26 |
| S-04 | No forbidden request to GitHub in the whole suite | `tests/integration/cloud.test.ts` | PASSED (simulated) 2026-12-26 |
| S-05 | Switch-back: due, overdue, after restart | `src/core/cloud-guards.test.ts` | PASSED (simulated) 2026-12-26 |
| S-06 | Budget action once per budget per period; estimate-based action says so | `src/core/cloud-guards.test.ts`, `src/core/spend.test.ts` | PASSED (simulated) 2026-12-26 |
| S-07 | Every figure has source, basis and reading time; a failed reading is never zero | `src/core/spend.test.ts` | PASSED (simulated) 2026-12-26 |
| S-08 | At most 600 requests an hour, also over a simulated day with jobs queued; the variable reading starves last | `src/core/request-budget.test.ts`, `tests/integration/cloud.test.ts` | PASSED (simulated) 2026-12-26 |
| S-09 | Without the permission every 0.4.0 suite passes unchanged | whole suite | PASSED (simulated) 2026-12-26, with the two exceptions in section 5 |
| S-10 | No credential in any response, log, change record or export | `tests/integration/security.test.ts` | PASSED (simulated) 2026-12-26 |
| S-11 | Upgrade from a 0.4.0 database writes nothing to GitHub | `tests/integration/upgrade.test.ts` | PASSED (simulated) 2026-12-26 |

## 4. Blocked checks

None recorded. A check that cannot be carried out is listed here with the reason and what would unblock it.

## 5. Findings and corrections

For each *finding* row: what was observed, and which line of `research.md`, `docs/cloud-runners.md` or the dashboard's wording was changed as a result.

| Check | Finding | Corrected where |
| --- | --- | --- |
| S-09 (simulated) | One test of the whole suite fails: `worker/loop-recovery.test.ts` "a launch whose container appears while the Mac is being listed is not lost sight of". It fails the same way without this feature, is timing-sensitive, and `worker/` is unchanged here. | Not corrected here; fixed separately. |
| S-09 (simulated) | A few assertions of earlier suites were changed because the feature deliberately changes what they describe (manifest permissions, repository list entries, the client's route list, the version). None concerns runners, capacity, draining, recovery or the worker protocol. | Listed in [README.md](./README.md) "Automated test run". |
| design (simulated) | Corrections to the design documents found while building. | `data-model.md`, `contracts/operator-api.md`, `contracts/github-port.md`: "Corrections made during implementation". |
