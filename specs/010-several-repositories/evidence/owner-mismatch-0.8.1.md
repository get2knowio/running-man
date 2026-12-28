# A first target whose account is not its repository's owner (release 0.8.1)

> **Summary: REPORTED by an operator, NOT VERIFIED by us. LIVE VALIDATION PENDING.** The state below was described to us by the operator of one installation. We have not seen that installation, its database or GitHub's answers. The fix in 0.8.1 was built and tested against the in-memory GitHub only; the live re-check in section 4 has not been carried out.

Accounts and repositories are written as placeholders, never by name: `<owner-1>` is an organisation, `<owner-2>` is a personal account.

## 1. What was reported

| Item | As reported |
| --- | --- |
| How it came about | Under 0.6.x the GitHub App was replaced by an App owned by and installed on an organisation (`<owner-1>`), while the connected repository still belonged to a personal account (`<owner-2>/<repo-1>`). The installation was then upgraded through 0.7.0 to 0.8.0. |
| What the dashboard showed | One target, listed under `<owner-1>`, kind "repository", with the repository `<repo-1>`, in the state "App cannot see it". |
| Who reported it, when | the operator of that installation; date withheld |
| Seen by us | no |

## 2. What we read in the code (not an observation of that installation)

Migration 9 (0.7.0) creates the first target from two places: the account from the App's recorded installation owner, the repository from the settings. Where the two had come apart, the row it wrote names `<owner-1>` as the account of a repository of `<owner-2>`. Every later reading took the account from that column. An App installed on `<owner-1>` cannot be given access to a repository of `<owner-2>`, so the advice the row gave ("give the App access to it") could not be followed.

## 3. Simulated results (automated suite, in-memory GitHub)

| What | Where | Status |
| --- | --- | --- |
| No migration: the row stays as written and is read under the repository's owner; going back to 0.8.0 finds it unchanged | `tests/integration/owner-mismatch.test.ts`, `tests/integration/upgrade.test.ts` | SIMULATED, passes |
| The dashboard's state names the owner, and says in one line which account the App is installed on | `tests/integration/owner-mismatch.test.ts`, `frontend/src/components/TargetList.test.tsx` | SIMULATED, passes |
| The way out through the real routes: add a private repository of the organisation while the primary one is out of reach; make it primary; stop serving the old one — one target left, no orphan rows, hosts start, the cloud switch, budgets and heartbeat follow | `tests/integration/owner-mismatch.test.ts` | SIMULATED, passes |
| The same where the organisation's App lacks the permission for runner groups (repository-level fallback) | `tests/integration/owner-mismatch.test.ts` | SIMULATED, passes |
| No writer records an account that is not the repository's owner; lookups and the one-organisation-target constraint do not confuse the stale row with the organisation's own target | `tests/integration/owner-mismatch.test.ts` | SIMULATED, passes |
| Redacted records name neither account | `tests/integration/owner-mismatch.test.ts` | SIMULATED, passes |

A simulated row shows that the logic does what the design says. It does not show what GitHub answers, and none stands in for a live one.

## 4. Live re-check

**LIVE VALIDATION PENDING.** To be carried out on the reporting installation, or on one brought into the same state, after upgrading to 0.8.1:

| # | Check | Expected | Actual | Status |
| --- | --- | --- | --- | --- |
| M-01 | The dashboard after the upgrade | the target is listed under `<owner-2>`, with "Reached through an App installed on `<owner-1>`, which cannot see it." | PENDING | PENDING |
| M-02 | What GitHub answers when the App of `<owner-1>` asks about `<owner-2>/<repo-1>` | 401, 403 or 404, so that the state reads "App cannot see it" (see README, "What the design read but could not try") | PENDING | PENDING |
| M-03 | Choose repositories: tick a private repository of `<owner-1>` | accepted without a drain; an organisation target appears, or a repository-level one with the reason if the App lacks the runner-group permission | PENDING | PENDING |
| M-04 | Settings → Primary repository: choose it | asks to confirm leaving the switch variable of `<owner-2>/<repo-1>`, which cannot be read; once confirmed, accepted; the message says what now acts on it and that the heartbeat is off until set | PENDING | PENDING |
| M-05 | Choose repositories: untick `<owner-2>/<repo-1>` | listed with the reason, accepted; one coherent target remains | PENDING | PENDING |
| M-06 | Start a host; run a job of the newly served repository | a runner registers and takes the job | PENDING | PENDING |
| M-07 | The cloud switch after M-04 | reads and writes the variable of the new primary repository; the old repository's variable untouched | PENDING | PENDING |

## 5. Said differently in 0.8.1 while the primary repository is out of reach

Both SIMULATED (`tests/integration/owner-mismatch.test.ts`), neither seen live:

- The cloud switch panel. GitHub's "not found" for a variable is the same answer for a variable that is not set and for a repository the App cannot see. Where the repository itself was just reported out of the App's reach, that answer is no longer stored as a reading: the panel reads "Not known: the repository can no longer be reached" instead of "the variable is not set", and leaving that repository asks for a confirmation (M-04). A reading 0.8.0 stored there as "not set" grows old after five minutes and is not renewed. Whether GitHub answers 404 there is M-02.
- A host held for that repository is told the three steps of section 4, not to give the App access. The words name no account.

## 6. Known and not changed in 0.8.1

- After M-05 the old target is removed once none of its runners has a registration left to withdraw. If the database still holds an ended runner of `<owner-2>/<repo-1>` whose registration was never confirmed withdrawn, the server asks GitHub about it through the App of `<owner-1>`: "not found" counts as withdrawn; any other refusal leaves the target listed as "Removing". Not seen, not simulated beyond a scratch run; to be looked at with M-02 and M-05.
