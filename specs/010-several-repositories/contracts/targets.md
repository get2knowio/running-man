# Contract: Targets, Runner Groups and the Division of a Host

**Spec**: [../spec.md](../spec.md) · **Research**: [../research.md](../research.md) R2, R3 · **Data**: [../data-model.md](../data-model.md)

## 1. What a target is

| Kind | Where runners are registered | Who can reach an idle runner | Needs from the installation |
| --- | --- | --- | --- |
| `organization` | `POST /orgs/{org}/actions/runners/generate-jitconfig` with `runner_group_id` = the group Running Man created | every member repository of that group, and no other | Organization "Self-hosted runners: Read and write"; Repository "Actions: Read", "Metadata: Read" on the members |
| `repository` | `POST /repos/{owner}/{repo}/actions/runners/generate-jitconfig` with `runner_group_id: 1` (as 0.6.1) | that repository | Repository "Administration: Read and write", "Actions: Read", "Metadata: Read" |

Targets are derived from served repositories (FR-015). No route creates one by itself.

## 2. The runner group of an organization target

**Name**: `Running Man <instance_id>` (`settings.instance_id`, eight hexadecimal characters). If a group of that name exists that Running Man did not create, it is not touched and the name gets a further suffix (`-2`, `-3`).

**Created with** `visibility: "selected"`, `selected_repository_ids: [<the first served repository>]`, `allows_public_repositories: false`, `restricted_to_workflows: false`. The id GitHub returns is recorded in `targets.runner_group_id` and the member ids in `targets.group_written` in the same transaction as the target leaves `setting_up`. If the server stops between the creation and the record, the next start finds a group of its own name with no record: it is listed as unrecognised for the operator, never adopted.

**Expected** (compared at every reading): `visibility = "selected"`; `allows_public_repositories = false`; `restricted_to_workflows = false`; `default = false`; `inherited = false`; member ids, as a set, equal `group_written`.

**Read** (`GET …/runner-groups/{id}` and `GET …/runner-groups/{id}/repositories`):

- before every registration for the target, unless a reading younger than 10 seconds exists;
- every 60 seconds while the target has a runner that is not ended, or could launch one.

**On a difference**: `hold_code = group_changed_outside` (or `group_missing` on 404) with the differences as codes (`visibility`, `public_allowed`, `workflows_restricted`, `members_added`, `members_removed`); no registration; the target's idle runners are withdrawn; a `hold_set` event and a security event `runner_group_changed`. Nothing is written to the group.

**Put back** (operator): `PATCH` the group to the expected settings, `PUT …/repositories` with the expected members, read again; the hold clears only when the reading is as expected. On `group_missing`: create anew, record the new id.

**Changing members** (FR-019): read; if the reading is not as expected → hold, stop. Otherwise `PUT …/repositories` with the whole new list, record `group_written`, read again. Adding and removing are the same operation.

**Deleting**: only when the target is being removed, GitHub lists no runner in the group, and the group's id is the recorded one.

**Never**: a write to a group whose id is not recorded; a registration with any other `runner_group_id` for an organization; `visibility` other than `selected`; `allows_public_repositories: true`.

## 3. Checks before a registration (in `claimLaunch`, after the host's own checks pass)

| Target kind | Asked of GitHub | Refusal → the runner ends as |
| --- | --- | --- |
| both | a token for the installation | `target_unreachable` (the target becomes unreachable) |
| both | the installation's repositories (one listing, at most 60 s old) | — |
| `repository` | is it listed, private, under the same name | `repo_unavailable`, `repo_not_private`, `repo_renamed` (as 0.6.1) |
| `organization` | every member listed and private | the member is removed first; the registration then proceeds for the remaining members, or ends `no_repositories` |
| `organization` | the group as expected (§2) | `group_changed_outside`, `group_missing` |

A refusal ends that one launch with a reason and sets the target's hold or backoff; it never sets a hold on the host offering (FR-033).

## 4. Dividing a host offering

`apportion(effective, servingTargets)` — [data-model.md](../data-model.md). Required table tests:

| Case | Expect |
| --- | --- |
| one target, any capacity 0–8 | the target's part = capacity (0.6.1's behaviour) |
| capacity < number of targets | the first by order get 1, the rest 0 |
| shares 2:1, capacity 1…8 | 1:0, 1:1, 2:1, 3:1, 3:2, 4:2, 5:2, 5:3 |
| shares 1:1:1, capacity 4 | 2:1:1 (the extra slot to the first in order) |
| any input | parts sum to capacity; each part ≥ 0 |
| capacity + 1 | no part decreases |
| a target stops serving | no other part decreases |
| share outside 1–8, duplicate positions | refused before the function is called |

## 5. A target that is not serving

| State | New registrations | Idle runners | Busy runners | Its part |
| --- | --- | --- | --- | --- |
| `paused` | none | withdrawn at GitHub | finish | to the others |
| `held` | none | withdrawn at GitHub | finish | to the others |
| `unreachable` | none | left for 10 minutes after `answered_at`, then stopped on their hosts and listed as "registration not confirmed removed" | left; shown as last known | to the others at once |
| `removing` | none | withdrawn | finish; then registrations removed, then the group | to the others |

Returning to `serving` withdraws only idle runners of other targets that are above their new part.

## 6. Moving a repository between kinds (FR-024)

Operator action with a confirmation that names the runners to be withdrawn. Order: stop registering for the old place → withdraw its idle runners → wait for busy ones or the operator's explicit "do not wait" → for *repository → organization*: add to the group (§2), then drop the repository target; for *organization → repository* (increment D): remove from the group, read back, then create the repository target. At no moment is the repository reachable through both.

## 7. What a workflow writes

Unchanged from 008's `contracts/labels.md`: the same `runs-on` line in every served repository. Example with a shared extra label:

```yaml
runs-on: [self-hosted, <extra label>]
```

A job reaches only the runners of its own repository's target.
