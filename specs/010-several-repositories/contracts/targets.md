# Contract: Targets, Runner Groups and the Allocation of a Host's Capacity

**Spec**: [../spec.md](../spec.md) · **Research**: [../research.md](../research.md) R2, R3 · **Data**: [../data-model.md](../data-model.md)

**Public repositories are never served** (owner: "decide later"; an override is deferred): the picker offers private repositories only; the group is created with public repositories not allowed; a repository target whose repository became public registers nothing more, has its idle runners withdrawn and says so.

**When the plan refuses a runner group** (creation answered with a refusal) or the organization permission is not granted, the repository is served through a repository-level target with `fallback_reason` set, and the dashboard says that this organization is served repository by repository. *From 0.8.2* that is a state an operator can leave: §6.

**The primary repository** (0.8.2) is a `repository` target while it is the only repository served of its account, and from then on may be a member of its organization's `organization` target like any other repository. Being primary decides what the cloud switch, the budgets, reported spend and the heartbeat act on, and nothing about registration.

## 1. What a target is

| Kind | Where runners are registered | Who can reach an idle runner | Needs from the installation |
| --- | --- | --- | --- |
| `organization` | `POST /orgs/{org}/actions/runners/generate-jitconfig` with `runner_group_id` = the group Running Man created | every member repository of that group, and no other | Organization "Self-hosted runners: Read and write"; Repository "Actions: Read", "Metadata: Read" on the members |
| `repository` | `POST /repos/{owner}/{repo}/actions/runners/generate-jitconfig` with `runner_group_id: 1` (as 0.6.1) | that repository | Repository "Administration: Read and write", "Actions: Read", "Metadata: Read" |

Targets are derived from served repositories (FR-015). No route creates one by itself.

## 2. The runner group of an organization target

**Name**: `running-man-<instance_id>` (`groupName` in `shared/targets.ts`; `settings.instance_id` is eight characters of `0-9a-z`, made the first time it is asked for). If a group of that name exists, whoever created it, it is not touched and never adopted: the new group's name gets a further suffix (`-2`, `-3`).

**Created with** `visibility: "selected"`, `selected_repository_ids:` every repository of that organization the request adds, `allows_public_repositories: false`, `restricted_to_workflows: false`. The id and name GitHub returns are recorded in `targets.runner_group_id` / `runner_group_name` and the member ids in `targets.group_written`, in the one transaction that records the whole request (`changeServed` in `src/core/targets.ts`; there is no `setting_up` state: a target exists only once its group does).

*As built, and deferred (tasks.md item 21):* if the server stops between GitHub creating the group and that transaction, the group exists at GitHub with no record here. It is **not** listed anywhere in Running Man and is never adopted or written to; no runner is ever registered into it. What the operator sees: the request did not complete, the repositories are not served; serving them again creates a second group named `running-man-<instance_id>-2`, and the first one stays in the organization's runner-group settings, with the members it was created with and no runners, until somebody deletes it there.

**Expected** (compared at every reading, `groupDifferences` in `shared/targets.ts`): `visibility = "selected"`; `allows_public_repositories = false`; `restricted_to_workflows = false`; member ids, as a set, equal `group_written` (a member list GitHub cut short counts as a difference).

`default` and `inherited` are read and **not compared**. The group is always addressed by the id GitHub returned when Running Man created it, never by name and never id 1; a group created in an organization is neither its default group nor one inherited from an enterprise, and neither property can be changed by editing the group. Comparing them would add a hold that "Put back" has no way to clear, for a state the recorded id already excludes.

**Read** (`GET …/runner-groups/{id}` and `GET …/runner-groups/{id}/repositories`):

- before every registration for the target, unless a reading younger than 10 seconds exists;
- every 60 seconds while the target has a runner that is not ended, or could launch one.

**On a difference**: `hold_code = group_changed` (or `group_missing` when the group is gone or was never recorded) with the differences said in words in `hold_detail`, from the codes `visibility`, `public_allowed`, `workflows_restricted`, `members_added`, `members_removed`; no registration; the target's idle runners are withdrawn. It is recorded as a **target event** of the same name (`group_changed` / `group_missing`, with the detail) and logged as one **warn line** `runner_group_held` (target id, code, detail), once for each distinct difference. It is *not* written to the security events table: that table's records are about a host, and this is about a target; the target row on the dashboard says it and needs the operator. Nothing is written to the group.

**Put back** (operator): `PATCH` the group to the expected settings, `PUT …/repositories` with the expected members, read again; the hold clears only when the reading is as expected. On `group_missing`: create anew, record the new id.

**Changing members** (FR-019): one `PUT …/repositories` with the whole new list for each group a request changes, additions and removals together, then `group_written` is recorded. When the request adds a member the group is read first: if the reading is not as expected → hold, and the whole request is refused (`409 target_held`) with nothing written. A request that only removes members writes the shorter list without reading first, and a held group is not written to at all: what it should hold is recorded for when it is put back. The next timed reading compares the group with what was recorded.

**Deleting**: only when the target is being removed, none of its runners is still active and every one of its registrations is recorded as removed, and the group's id is the recorded one. If GitHub does not delete it within ten minutes the target is removed all the same, with a `group_left_behind` event naming the group. A group created by a request that is then refused for want of room (`too_many_targets`) is deleted again at once.

**Never**: a write to a group whose id is not recorded; a registration with any other `runner_group_id` for an organization; `visibility` other than `selected`; `allows_public_repositories: true`.

## 3. Checks before a registration (in `claimLaunch`, after the host's own checks pass)

| Target kind | Asked of GitHub | Refusal → the runner ends as |
| --- | --- | --- |
| both | a token for the installation | `suspended` or `unreachable` once the target is in that state; before that the claim answers `502 github_unavailable` and the launch ends `github_unavailable` |
| both | the installation's repositories (one listing, at most 60 s old) | — |
| `repository` | is it listed, private, under the same name | `repo_unavailable`, `repo_not_private`, `repo_renamed` (as 0.6.1) |
| `organization` | every member listed and private | a member that turned public or is no longer listed is removed from the group and from the served list first, with a notice; the registration then proceeds for the remaining members, or ends `no_repositories` |
| `organization` | the group as expected (§2) | `group_changed`, `group_missing`, `permission_missing` |
| both | the target paused or being removed since the launch was planned | `target_removed` |

A refusal ends that one launch with a reason and sets the target's hold or backoff; it never sets a hold on the host offering (FR-033).

## 4. Allocating a host offering's capacity

`allocate(input)` in `shared/allocation.ts` — signature in [data-model.md](../data-model.md), rule in [research.md](../research.md) R3. Constants: default minimum 1; hysteresis 120 s; at most 2 moves per host offering per step.

Required tests (`shared/allocation.test.ts`):

| Case | Expect |
| --- | --- |
| one target, any capacity 0–8 | every launch is for it; nothing withdrawn (0.6.1's behaviour) |
| two targets, capacity 3, nothing waiting | at least one standing runner each; the pool is full |
| capacity 1, two targets with minimum 1, nothing waiting | the first by order holds the slot; the other has no runner there |
| the same, a job waits for the second and none for the first | the pool cannot hold both minimums, so the minimum slot goes to the target with a job waiting: the first's idle runner gives way (one move), and not back within 120 s |
| X has 3 waiting, Y holds 3 idle above… | Y keeps its minimum; at most 2 moves in one step; the rest next step |
| a busy runner | never in `withdraw`, whatever the input |
| maximum 1 | never more than one runner (busy + standing) for that target |
| a target not serving | all its standing runners withdrawn, uncapped; its slots given to the others |
| moved Y→X, then Y has a job | not moved X→Y within 120 s; a free slot is still given to Y |
| both waiting, one free slot | to the target whose job is oldest |
| fuzz (thousands of states) | `add ≤ free`; no busy withdrawn; minimum and maximum hold; the simulation settles; no A→B→A within the window |

## 5. A target that is not serving

| State | New registrations | Idle runners | Busy runners | Its slots |
| --- | --- | --- | --- | --- |
| `paused` | none | withdrawn at GitHub | finish | to the others |
| `held` | none | withdrawn at GitHub | finish | to the others |
| `unreachable` | none | left for 10 minutes after `answered_at`, then stopped on their hosts and listed as "registration not confirmed removed" | left; shown as last known | to the others at once |
| `removing` | none | withdrawn | finish; then registrations removed, then the group | to the others |

Returning to `serving` gives it free slots first; an idle runner of another target gives way only by the rule of §4.

## 6. Moving a repository between kinds (FR-024)

*Built in 0.8.2 for repository → organization; the other direction stays with increment D.*

**When it is offered.** A `repository` target of an organization's installation, not paused and not being removed, where that organization has either an `organization` target already or at least two such repository targets. `GET /api/state` says so per row in `groupMove: { state, repositories, group }`: `ready`; `permission_missing` (the installation's listing, as GitHub last returned it, does not show Organization "Self-hosted runners: write"); `group_refused` (a creation was refused, and the permission is there). The listing is the one Settings shows, asked for again every ten minutes and whenever Settings is opened. Nothing is moved because it changed.

**The action**: `POST /api/targets/:id/group/move`, an operator's request with a confirmation on the row. Decided whole before anything is written, as §2's request is:

1. Members = every repository target of that organization's installation that is neither paused nor being removed. Each is checked against GitHub's listing: still private, still within the App's reach.
2. No group yet: one is created as §2 says with exactly the members, and read back. A group exists: it is read, must be as expected (§2), and its member list is written with the members added, then read back.
3. In one transaction: each member's row in `target_repositories` is closed (`removed_reason = "moved_to_group"`) and opened in the group with its observer cursors; the group's `group_written` is the new member list; each former target gets `remove_requested_at`. Events: `moved_to_group` on each former target, `repository_moved_in` on the group, and for a new group `limits_merged`.
4. From then on nothing is registered for the former targets. Their idle runners are withdrawn (`target_not_serving`) and the allocation registers runners of the group; a busy runner finishes; a former target is removed when its last registration is withdrawn. At no moment can a runner take a job it could not take before: a repository-level runner reaches its repository only, a group runner the group's members only.

**The new group's minimum and maximum**: the largest `min` of the members' targets; the smallest `max` any of them had set, `null` if none had; `min` lowered to `max` if larger. Its position in the list is the first member's. An existing group keeps its own.

**Refusals**: `404 unknown_target`; `409 already_in_group`; `409 target_removing` (this row is on its way out, or the organization's earlier group still is: no second organization target is created beside it, by the move or by `PUT /api/served-repositories`, and nothing is written at GitHub); `409 target_paused`; `409 not_an_organization` (a personal account's repository); `409 nothing_to_move` (the only repository served of its organization: single mode is not a fallback); `409 permission_missing`; `409 group_refused` (asked now, refused again: the rows keep the reason); `409 target_held` (the existing group is not as expected: "Put the group back" first); `502 github_unavailable` (nothing was written here; if GitHub had created a group whose answer was lost, that is tasks.md item 21).

**Also by `PUT /api/served-repositories`**: a request that creates or extends an organization's group takes that organization's repository targets (step 1's members) with it, by the same steps. If the group cannot be had, everything named is served at repository level as before, and `fallback` says why.

**The primary repository leaves a group by what it became** (public, or out of its App's reach; §3): it is removed from the group as any member is, and in the same step gets a `repository` target of its own again (event `left_group`), whose state says why nothing is registered for it. `settings.repo` set with an installation always has a target. It is served on its own once it may be, and joins a group only by the action above.

**A former target is removed** when none of its runners is active and every registration of them is recorded as removed. A registration that is not (GitHub did not answer when the runner ended; a record older than such records) is asked about by `settleTargets` against the listing of its own place, at most once a minute for each target: listed, it is removed there; not listed, it is recorded as gone. A place GitHub refuses or does not answer for leaves the target `removing`.

**From two members back to one**: the group stays, with one member. **Replacing a primary repository that is alone in a group** (`PUT /api/github/repo` with one repository served, the pool drained) removes the group target; its group is deleted at GitHub when the target is removed.

## 7. What a workflow writes

Unchanged from 008's `contracts/labels.md`: the same `runs-on` line in every served repository. Example with a shared extra label:

```yaml
runs-on: [self-hosted, <extra label>]
```

A job reaches only the runners of its own repository's target.
