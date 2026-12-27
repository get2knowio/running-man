# Contract: Worker API — no change

**Research**: [../research.md](../research.md) R7.

The worker interface of 0.6.1 (`/worker/v1/pair`, `/poll`, `/runners/:id/claim`, `/reconcile`, `/reconcile/:id/result`, `/checks`, `/runners/:id/events`) is **unchanged in every increment of this feature**: no new field, no new route, no new command, no change of meaning.

| Question | Answer |
| --- | --- |
| Is the worker told the target, the account or the repository? | No. `start` carries what it carries today: runner id, name, launch id and expiry, image, labels, offering. |
| Where does the target matter? | Only in the server's `claimLaunch`: it mints the one-job configuration for the runner's target and returns it once, as today. The configuration is opaque to the worker. |
| Do labels differ by target? | No (FR-035). |
| Does a 0.6.0 or 0.6.1 worker work? | Yes, unchanged, for every target (FR-060). The minimum worker version is not raised. |
| Does a host report anything per target? | No. Its inventory lists containers by runner id; the server knows each runner's target. |
| New refusals a worker may see on claim? | The existing `409` shape with new codes in `error` (as built: `group_changed`, `group_missing`, `permission_missing`, `suspended`, `unreachable`, `target_removed`). A 0.6.x worker treats an unknown code as it treats `runner_access_missing`: it reports nothing started and polls again. |
| The ten-minute stop of an unreachable target's idle runners (FR-048)? | The existing `stop` command for a runner id. |

## What never crosses this interface

As before: an App key, an installation token, any long-lived GitHub credential. New in this feature and equally excluded: the name or id of a target, an account, a repository or a runner group.

## Required tests

- A recorded 0.6.1 poll, claim and event sequence replays against the new server for a repository target and for an organization target (`shared/protocol.test.ts`, `tests/integration/upgrade.test.ts`).
- No response of any worker route contains an account or repository name (`tests/integration/security.test.ts`).
