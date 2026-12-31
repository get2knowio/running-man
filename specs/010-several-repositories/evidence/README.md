# Validation Evidence

**No increment is accepted.** Increment A is implemented as release 0.7.0 and its automated suite passes against an in-memory GitHub; **no live check has been performed**, and every row of the acceptance report is LIVE VALIDATION PENDING. The acceptance run needs two GitHub accounts (an organization and a personal account), a GitHub App on each, at least three private repositories in the organization, and two paired hosts — none of which were available where this feature was specified and planned.

| What | Where | Status |
| --- | --- | --- |
| Acceptance report, increment A — two Apps, an organization target, a personal-account target, two hosts | [acceptance-report-a.md](./acceptance-report-a.md) | Every row **LIVE VALIDATION PENDING** |
| Acceptance reports, increments B and D | written when each is planned | not yet written |
| A first target whose account is not its repository's owner (0.8.1): reported by an operator, not verified by us | [owner-mismatch-0.8.1.md](./owner-mismatch-0.8.1.md) | Reported; simulated fix; live re-check **LIVE VALIDATION PENDING** |
| An organization left served repository by repository after its permission was granted (0.8.2): reported by the operator, not verified by us | [group-move-0.8.2.md](./group-move-0.8.2.md) | Reported; simulated; live re-check **LIVE VALIDATION PENDING** |
| Procedure | [quickstart.md](../quickstart.md) section B | — |
| Upgrade from 0.6.1; a 0.6.1 worker unchanged | A-01, A-02 | **LIVE VALIDATION PENDING** |
| A second App beside the first | A-03 | **LIVE VALIDATION PENDING** |
| Organization-level registration with the organization permission; a runner group created on the owner's plan | A-04, A-05 | **LIVE VALIDATION PENDING** |
| **The boundary: an unserved repository of the same organization is never served** | A-06 | **LIVE VALIDATION PENDING** |
| Several repositories on one idle runner; which repository a runner served | A-07, A-08, A-09 | **LIVE VALIDATION PENDING** |
| What GitHub answers when a busy organization runner is withdrawn | A-10 | **LIVE VALIDATION PENDING** |
| A personal-account repository beside the organization; allocation by demand with a standing minimum; capacity never exceeded | A-11 to A-14, A-27, A-28 | **LIVE VALIDATION PENDING** |
| One App suspended leaves the other serving; return without the operator | A-15, A-16, A-17 | **LIVE VALIDATION PENDING** |
| Requests against GitHub's allowance | A-18 | **LIVE VALIDATION PENDING** |
| The narrower permission set; GitHub's choice among idle runners | A-19, A-20 | **LIVE VALIDATION PENDING** |
| The group changed outside; a member turned public | A-21, A-22 | **LIVE VALIDATION PENDING** |
| Drain over two targets; savings per repository; removal; redacted export | A-23 to A-26 | **LIVE VALIDATION PENDING** |

Simulated results, once the feature is implemented, come from the automated suite driving the same sequences against an in-memory GitHub that models organizations, runner groups and several Apps, stand-in workers and a controllable clock. They show that the logic does what the design says. They do not show that GitHub's runner groups, permissions, limits or listings behave as the design read them, and no simulated row may stand in for a live one.

## What the design read but could not try

Kept here so that nobody mistakes the design's confidence for knowledge. Sources and marks are in [research.md](../research.md) (R13 lists them with what happens if each is otherwise).

- That an organization on the owner's plan can create a runner group through the API: GitHub's documents disagree about plans. **A-05.**
- That a just-in-time runner registered in a group for selected repositories is offered jobs of those repositories only. The whole organization model rests on it. **A-06.**
- That Organization "Self-hosted runners: Read and write" alone is enough to register organization runners, and that the App manifest accepts it. **A-04, A-19.**
- That writing a group's whole member list needs no further permission. **A-07.**
- That a job's runner id is the id the registration returned, at organization level as at repository level. **A-09.**
- What GitHub answers when a runner that is running a job is removed at organization level. **A-10.**
- Whether runners already registered still receive jobs while their App's installation is suspended. **A-15.**
- How many requests the design really spends, and whether registering runners meets a secondary limit. **A-18.**
- Which idle runner GitHub chooses among several of one group. **A-20.**
- That a waiting job is listed soon enough, with its labels, for capacity to follow it within the stated delay. **A-27.**
- That withdrawing an idle runner and registering another a few times a minute is not throttled or penalised. **A-28.**
- That GitHub answers 401, 403 or 404 (and not a rate limit) when an App lists the runners of a repository or organization it cannot see: "App cannot see it" rests on it. Reported once by an operator as "Not Found"; not observed by us. If it is otherwise, such a target reads "No answer" instead, and is still asked about with a growing delay. **LIVE VALIDATION PENDING.**
- That a permission granted to an installation after the fact shows in the list of the App's installations within minutes, under the key the design expects, without a new token being asked for: the offer of the move (0.8.2) rests on it. If it is otherwise the rows go on saying the permission is missing, and nothing is moved. **G-03** of [group-move-0.8.2.md](./group-move-0.8.2.md).
- That an existing organization-owned App can gain the organization permission and that the grant reads back under the key the design expects. **A-04.**

## When a run is made

1. Fill section 1 of the report (what was tested) before anything else — with placeholders, never real account, repository or host names.
2. Carry out the checks in the order of [quickstart.md](../quickstart.md); write "Actual" as observed, not as expected. **Run A-05 and A-06 before putting real work on an organization target.**
3. Export the redacted evidence from the dashboard; save it here; run `bun scripts/scan-evidence.ts specs/*/evidence` before committing.
4. Correct the product's wording and the guides wherever a **Finding** row came out differently from what the design read, then mark it.
5. Only then change the report's summary line.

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
