# Contract: Operator API (changes to 0.15.2's)

Only what changes. Everything else of `specs/011-scale-sets/contracts/operator-api.md` and of 006's operator API stands. Every route needs the operator's sign-in as today; every write is recorded with who made it. With `SCALE_SETS` unset the routes of increments B to E and G answer as 011's do when the feature is off.

A **runner type** is `<os>/<arch>/<class>` (`linux/arm64/container`, `linux/arm64/sandbox`). A **request** is `<os>/<arch>/<container, sandbox or any>`. In a path each is written with its slashes (`/api/requests/linux/arm64/any/scale-sets`).

## Increment A

None.

## Increment B — a position per organization and runner type

| Route | Does |
| --- | --- |
| `GET /api/targets/{id}/positions` | For each runner type the organization has a scale set for, or a host offers: the position (`standing`, `beside`, `scale_set_only`), the scale set and its `runs-on` line, and for each move that is possible what it would do: the idle standing runners that would leave, the busy ones that would finish, the jobs of the last seven days that asked for standing runners of the type (count per repository, and "as far as seen"), the jobs the scale set has been given that have no runner. |
| `POST /api/targets/{id}/positions` `{ type, position, confirm: true }` | Moves one organization and runner type. Without `confirm`: `confirm_required`, with the same facts. Refused: `not_an_organization`; `no_scale_set` (to `beside` or `scale_set_only` with none); `heartbeat_on` (to `scale_set_only` while the heartbeat is on for a repository of the organization; names the repository); `move_in_progress`; `type_unknown`; `no_position` (a request `…/any` was given: the set "any" has no position). Asks nothing of GitHub itself: the sessions and the allocation follow. |
| `GET /api/targets/{id}/mode`, `POST /api/targets/{id}/mode` | **Kept for one release, then removed.** `GET` answers the position of the organization's first scale set in 011's words (`registration`, `beside`, `scale_set`). `POST` with `registration` or `beside` moves every runner type of the organization that has a scale set; with `scale_set` it is refused with `use_positions`, no longer `not_in_this_release`. |
| `PUT /api/heartbeat` | Turning the heartbeat on for a repository of an organization that is in `scale_set_only` for any runner type: `409 scale_set_only`, with the reason (FR-075). |

The snapshot gains, per target and runner type, the position and whether a move is refused; and per host `ready` where no standing runner is due (FR-017).

`POST /api/hosts/{hostId}/update` and "Update all" (`POST /api/updates`): a host on which no standing runner is due counts as back when its worker is in contact on the new version and each of its kinds can be started. "Go on" stays for a host on which a runner is due and does not appear.

## Increment C — the sandbox scale set

| Route | Change |
| --- | --- |
| `POST /api/targets/{id}/scale-sets` `{ kind }` or `{ request }` | `request` is accepted (`linux/arm64/sandbox`); a `kind` is mapped to the request of its runner type. The sandbox request is no longer refused. **The macOS guest is still refused: `422 kind_not_yet`**, with the reason and the issue. Refused as before: `no_name_for_kind`, `exists` (now: one per organization and request), `ceiling`, `name_is_host_label`, `kind_unknown` without `confirm`. Until increment E a request `…/any` is refused with `not_in_this_release`. |
| `POST /api/requests/{request}/scale-sets` `{ confirm: true }` | Creates the scale set of that request for every organization served from a runner group that has none, one after another. Answers one result per organization; one failure neither undoes nor hides the others. Without `confirm`: the list of what would be created. |
| `GET /api/scale-sets`, `GET /api/scale-sets/{id}/jobs` | Each set carries its `request`. A job record gains `claimedAt` (when the host claimed its runner). A set's row gains `times`: for its last ten jobs, assigned to claimed and assigned to started, their medians, and `slow: true` when the median to claimed is above 150 seconds; and `withoutTemplate`: the hosts that make sandboxes for it with no saved template. |

## Increment D — a host's slots shared by its kinds

| Route | Change |
| --- | --- |
| `PUT /api/hosts/{hostId}/offerings/{os}/{arch}/{method}/capacity` (the wanted number of a kind) | For a kind of which no standing runner is kept on the host, the number is **the most of that kind at once**, and the numbers of a host's kinds may add up to more than the host's limit. A number is still refused above the host's own maximum for the kind (`over_offering_maximum`). |
| The snapshot, per host | `open` (slots no kind holds), per kind `usable`, `shared` (whether any slot can be used by more than one kind) with the number to raise when none is, and `memory`: the most its limits allow at once, the mix that does it, the host's memory, `warning` above three quarters, `unknown` where a size was not reported. |
| `GET /api/scale-sets` | `capacity` is the number of FR-024; `sharing` says with how many other scale sets, of which requests and organizations, its free slots are shared. |

## Increment E — the scale set "any"

| Route | Change |
| --- | --- |
| `POST /api/targets/{id}/scale-sets` `{ request: "linux/arm64/any" }` | Creates the set "any" of that architecture for the organization, under the name of the table. Refused: `no_host` (no host offers a container or a sandbox runner of that architecture); `exists`; `ceiling`; `name_is_host_label`. |
| `POST /api/architectures/{os}/{arch}/scale-sets` `{ confirm: true }` | Creates, for every organization served from a runner group, the sets of that architecture it lacks: the container set where a host offers containers, the sandbox set where a host offers the sandbox class, and the set "any" where a host offers either. Without `confirm`: the list. Where the ceiling of 32 would be passed it says which sets are left out; the sets "any" are left out first. `POST /api/requests/{request}/scale-sets` keeps working for one request. |
| `GET /api/scale-sets` | A set "any" carries `servedNow`: the classes that can serve it at this moment (`container`, `sandbox`), and for one that cannot, the reason in the words of the host's card (held, at a maximum of 0, no host offers it, drained, out of contact); and `servedLastTen`: how many of its last ten jobs ran in each class. |
| `GET /api/scale-sets/{id}/jobs` | Every job record gains `servedBy`: the class (`container` or `sandbox`), the kind, and the host of the runner that ran it. Null for records from before this increment. |

Nothing lets the operator, or a job, choose the class of one launch for a set "any": the plan does (contracts/host-slots.md §5).

## Increment F — routing

| Route | Does |
| --- | --- |
| `GET /api/routing` | Each place (in increment F: one): the variable's name, its form, which request the list speaks for, whether automatic routing is on, the thresholds, why it is paused if it is; per request: the own scale set, the fallback or none, the pin, what is written and when it was read, whether own runners can take a job now and since when, and the exact `runs-on` line. |
| `PATCH /api/routing/{place}` `{ automatic?, unableAfterSeconds?, ableAfterSeconds? }` | Turns automatic routing on or off for the place; sets the thresholds (30 to 3600 seconds). Refused: `no_write_access`; `changed_outside` (a value Running Man did not write stands: take it over first). |
| `POST /api/routing/{place}/form` `{ form, confirm: true }` | Moves the place between `list` and `map`. To `map` without `confirm`: what will break (a line not yet edited does not start its job), and the lines to use. Writes the variable in the new form and reads it back. |
| `POST /api/routing/{place}/list-request` `{ request, confirm: true }` | In the list form: which request the list speaks for: the container request (the default) or the request "any" of the same architecture. To "any" without `confirm`: that every job whose line reads the variable may then run in a sandbox, and what differs there. Refused: `no_scale_set` (the place has no set "any"); `class_mismatch` (a sandbox request). Writes and reads back. |
| `PUT /api/routing/{place}/requests/{request}` `{ fallback?, pinned? }` | Chooses the request's fallback among the destinations, or none; pins the entry to `own` or `fallback`, or releases it (`null`). A pin is written at once and read back. Refused: `fallback_is_own` (a destination whose labels an own scale set or standing runner answers to, whatever its request; so no own set is ever the fallback of another, and FR-001 cannot be got round by a fallback). |
| `POST /api/routing/{place}/take-over` `{ confirm: true }` | For a place paused as `changed_outside`: writes the value the entries call for over the one found, which is shown first. |
| `GET /api/routing/{place}/events` | The record of changes, with cause and facts. |

The routes of 006 that switch by hand (`PUT /api/cloud/switch`, `PUT /api/cloud/switch-back` and the budget action) keep working for a place in the list form: a switch made there is a pin of the request the list speaks for, and a switch-back is its release. `PUT /api/heartbeat` answers `not_offered` with the reason for a place with automatic routing on.

## Increment G — a new organization starts with scale sets

| Route | Change |
| --- | --- |
| The route that adds an organization (010's, unchanged in path and body but for one field) | With `SCALE_SETS=true`: without `confirm` it answers, beside what it answers today, `scaleSets`: the sets that would be created in the organization's runner group, by name, and `standing`: the runner types that would keep standing runners and why (no scale set for that kind yet; not in this release's list). With `confirm`: the organization is added, the sets are created one after another, each runner type with a set is recorded as `scale_set_only`, and no standing runner is registered for it. `startWith: "standing"` adds the organization as today; the answer marks it `deprecated`. A set that could not be created is in the answer with its reason; its runner type is not served, and nothing stands in for it. With `SCALE_SETS` unset, for a personal account and for a repository served on its own: as today, and `scaleSets` is empty with the reason. |
| `GET /api/targets/{id}/positions` | Gains `startedWith` (`standing` or `scale_sets`); and, from the release that switches stage 2 on, per runner type `deprecated: true` where standing runners are kept and a scale set could serve, with `blockedBy` (the heartbeat on for a named repository; jobs of seven days that named standing labels, per repository). |

No route moves an organization that exists. No route removes the standing mode.

## What no route does

Cancels, re-runs or moves a job. Creates anything at GitHub without a confirmation. Sends a job that named a container set into a sandbox, or one that named a sandbox set into a container. Writes a variable on a tick for a place whose automatic routing is off. Changes the position of an organization at an upgrade. Returns a token, a one-job configuration, or a value of the variable longer than 006 allows to be shown.
