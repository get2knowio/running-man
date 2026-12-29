# An organization left served repository by repository after its permission was granted (release 0.8.2)

> **Summary: REPORTED by the operator, NOT VERIFIED by us. LIVE VALIDATION PENDING.** The state below was described to us by the operator of one installation. We have not seen that installation, its database or GitHub's answers. What 0.8.2 does about it was built and tested against the in-memory GitHub only; the live re-check in section 4 has not been carried out.

Accounts, repositories and hosts are written as placeholders, never by name: `<org-1>` is an organisation, `<repo-1>` its primary repository, `<repo-2>` a second private repository of it.

## 1. What was reported

| Item | As reported |
| --- | --- |
| How it came about | `<org-1>/<repo-1>` was the one connected repository. A second repository, `<org-1>/<repo-2>`, was added on the dashboard **before** the App had been granted the organisation permission "Self-hosted runners: Read and write". The permission was granted afterwards. |
| What the dashboard showed | Two targets of kind "repository" for `<org-1>`, the second with the note that the organisation is served repository by repository because the permission is missing; each host keeping one runner ready for each. Settings showed the permission as missing; after the grant the two rows stayed as they were. |
| What was expected | One runner group for `<org-1>` holding both repositories, one runner per host able to take a job of either. |
| Who reported it, when | the operator of that installation; date withheld |
| Seen by us | no |

## 2. What we read in the code (not an observation of that installation)

Up to 0.8.1 a repository served at repository level kept that for good: a later request for the same organisation found it "already on its own" and added the next one the same way, whatever GitHub had granted since, and the primary repository was never a member of a group. Nothing offered a way from that state into a group short of unticking every repository and ticking it again, which the primary repository does not allow.

## 3. Simulated results (automated suite, in-memory GitHub)

| What | Where | Status |
| --- | --- | --- |
| The reported sequence through the real routes: one repository alone; a second added without the permission (two repository rows, the reason on both); the permission granted (nothing moves; within ten minutes, or on opening Settings, both rows offer the move and Settings shows it granted); the move (one group restricted to exactly the two private repositories, public ones not allowed, read back before any registration; one runner per host for both; jobs of either taken; savings per repository kept) | `tests/integration/group-move.test.ts` | SIMULATED, passes |
| The permission there from the start: the second repository and the primary one go into one group in the same request | same | SIMULATED, passes |
| The plan refuses a group: both stay at repository level with the reason; "try again" asks GitHub only when pressed | same | SIMULATED, passes |
| A busy repository-level runner is left alone until its job ends | same | SIMULATED, passes |
| GitHub failing at each step of the move leaves everything served as it was; a repeated request is safe; two requests at once make one group | same | SIMULATED, passes |
| A group that holds the primary repository and is changed in GitHub afterwards stops the organisation, the primary repository included | same | SIMULATED, passes |
| A personal account, another organisation, a lone primary repository and a paused row are not touched | same | SIMULATED, passes |
| Each state 0.8.1 leaves is opened with no migration and nothing rewritten; the move from each | `tests/integration/upgrade.test.ts` | SIMULATED, passes |
| Databases written by the real 0.8.1 code opened by 0.8.2, and databases written by 0.8.2 (mid-move with a busy runner, primary in a group, primary alone in a group) run by the real 0.8.1 code with the same hosts: no second target for the primary repository, no repository-level runner beside the group, the rows of a move in progress settle, a repository is added to the group | scratch runs outside the suite (the builder's and the reviewer's), against the in-memory GitHub | SIMULATED, one-off, not repeated by the suite |
| The same under 0.8.1 with the group changed in GitHub: registration stops, but the idle runners already in the group are **not** withdrawn while nothing else is served (0.8.2 withdraws them); and 0.8.1 replacing a lone primary repository leaves the earlier one served in the group | the reviewer's scratch run; said in `docs/operator-guide.md` under going back | SIMULATED, one-off; a limit of going back, not fixed |
| A row that moved is not left "Removing" for good; a primary repository taken out of a group keeps a row; no second group while the earlier one is on its way out | `tests/integration/group-move-trouble.test.ts` | SIMULATED, passes |

A simulated row shows that the logic does what the design says. It does not show what GitHub answers, and none stands in for a live one.

## 4. Live re-check

**LIVE VALIDATION PENDING.** To be carried out on the reporting installation, or on one brought into the same state, after upgrading to 0.8.2:

| # | Check | Expected | Actual | Status |
| --- | --- | --- | --- | --- |
| G-01 | The dashboard after the upgrade, the permission already granted | two repository rows for `<org-1>`; within ten minutes, or after opening Settings, each says the permission is granted and offers "Move to a runner group"; nothing has moved | PENDING | PENDING |
| G-02 | Settings → GitHub App installations | the organisation permission shown as granted, no missing-permission notice | PENDING | PENDING |
| G-03 | What GitHub's installation listing returns for the permission once granted | the key the design expects (`organization_self_hosted_runners: write`); see README, "What the design read but could not try" | PENDING | PENDING |
| G-04 | "Move to a runner group" → "Move now" | one "organization group" row with `<repo-1>` (primary) and `<repo-2>`; a group at GitHub named `running-man-…`, selected repositories only, public not allowed, exactly those two | PENDING | PENDING |
| G-05 | The hosts over the next minutes | idle repository-level runners withdrawn, runners of the group registered; one ready runner per host and offering; a running job, if any, finished where it ran | PENDING | PENDING |
| G-06 | A job of `<repo-1>` and a job of `<repo-2>` | each taken by a runner of the group | PENDING | PENDING |
| G-07 | A job of a third, unserved private repository of `<org-1>` with the same labels | not taken (A-06 of the acceptance report: the boundary) | PENDING | PENDING |
| G-08 | Cloud switch, budgets, reported spend, heartbeat | still act on `<repo-1>`; the Spend page still lists both repositories with what was counted before the move | PENDING | PENDING |
| G-09 | The two former rows | gone from the list once their last registration is withdrawn | PENDING | PENDING |

## 5. Known and not changed in 0.8.2

- If GitHub creates the group and its answer is lost before it is recorded, the group stays at GitHub unrecorded and is never adopted (tasks.md, deferred item 21). The repositories stay served as they were; moving again creates a group with the next name.
- Whether an organisation's plan allows a group through the API at all is A-05 of the acceptance report, still pending.
