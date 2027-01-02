# Contract: Operator API (changes to 0.15.2's)

Only what changes. Everything else of `specs/011-scale-sets/contracts/operator-api.md` and of 006's operator API stands. Every route needs the operator's sign-in as today; every write is recorded with who made it. With `SCALE_SETS` unset the routes of increments B to D answer as 011's do when the feature is off.

## Increment A

None.

## Increment B — a position per organization and type

| Route | Does |
| --- | --- |
| `GET /api/targets/{id}/positions` | For each type the organization has a scale set for, or a host offers: the position (`standing`, `beside`, `scale_set_only`), the scale set and its `runs-on` line, and for each move that is possible what it would do: the idle standing runners that would leave, the busy ones that would finish, the jobs of the last seven days that asked for standing runners of the type (count per repository, and "as far as seen"), the jobs the scale set has been given that have no runner. |
| `POST /api/targets/{id}/positions` `{ type, position, confirm: true }` | Moves one organization and type. Without `confirm`: `confirm_required`, with the same facts. Refused: `not_an_organization`; `no_scale_set` (to `beside` or `scale_set_only` with none); `heartbeat_on` (to `scale_set_only` while the heartbeat is on for a repository of the organization; names the repository); `move_in_progress`; `type_unknown`. Asks nothing of GitHub itself: the sessions and the allocation follow. |
| `GET /api/targets/{id}/mode`, `POST /api/targets/{id}/mode` | **Kept for one release, then removed.** `GET` answers the position of the organization's first scale set in 011's words (`registration`, `beside`, `scale_set`). `POST` with `registration` or `beside` moves every type of the organization that has a scale set; with `scale_set` it is refused with `use_positions`, no longer `not_in_this_release`. |

The snapshot gains, per target and type, the position and whether a move is refused; and per host `ready` where no standing runner is due (FR-017).

`POST /api/hosts/{hostId}/update` and "Update all" (`POST /api/updates`): a host on which no standing runner is due counts as back when its worker is in contact on the new version and each of its kinds can be started. "Go on" stays for a host on which a runner is due and does not appear.

## Increment C — the sandbox scale set

| Route | Change |
| --- | --- |
| `POST /api/targets/{id}/scale-sets` `{ kind }` or `{ type }` | `type` is accepted (`linux/arm64/sandbox`); a `kind` is mapped to its type. The sandbox class is no longer refused. **The macOS guest is still refused: `422 kind_not_yet`**, with the reason and the issue. Refused as before: `no_name_for_kind`, `exists` (now: one per organization and type), `ceiling`, `name_is_host_label`, `kind_unknown` without `confirm`. |
| `POST /api/types/{type}/scale-sets` `{ confirm: true }` | Creates the scale set of that type for every organization served from a runner group that has none, one after another. Answers one result per organization; one failure neither undoes nor hides the others. Without `confirm`: the list of what would be created. |
| `GET /api/scale-sets`, `GET /api/scale-sets/{id}/jobs` | Each set carries its `type`. A job record gains `claimedAt` (when the host claimed its runner). A set's row gains `times`: for its last ten jobs, assigned to claimed and assigned to started, their medians, and `slow: true` when the median to claimed is above 150 seconds; and `withoutTemplate`: the hosts of a sandbox set that make sandboxes with no saved template. |

## Increment D — a host's slots shared by its kinds

| Route | Change |
| --- | --- |
| `PUT /api/hosts/{hostId}/offerings/{os}/{arch}/{method}/capacity` (the wanted number of a kind) | For a kind of which no standing runner is kept on the host, the number is **the most of that kind at once**, and the numbers of a host's kinds may add up to more than the host's limit. A number is still refused above the host's own maximum for the kind (`over_offering_maximum`). |
| The snapshot, per host | `open` (slots no kind holds), per kind `usable`, `shared` (whether any slot can be used by more than one kind) with the number to raise when none is, and `memory`: the most its limits allow at once, the mix that does it, the host's memory, `warning` above three quarters, `unknown` where a size was not reported. |
| `GET /api/scale-sets` | `capacity` is the number of FR-024; `sharing` says with how many other scale sets, of which types and organizations, its free slots are shared. |

## Increment E — routing

| Route | Does |
| --- | --- |
| `GET /api/routing` | Each place (in increment E: one): the variable's name, its form, whether automatic routing is on, the thresholds, why it is paused if it is; per type: the own scale set, the fallback or none, the pin, what is written and when it was read, whether own runners can take a job now and since when, and the exact `runs-on` line. |
| `PATCH /api/routing/{place}` `{ automatic?, unableAfterSeconds?, ableAfterSeconds? }` | Turns automatic routing on or off for the place; sets the thresholds (30 to 3600 seconds). Refused: `no_write_access`; `changed_outside` (a value Running Man did not write stands: take it over first). |
| `POST /api/routing/{place}/form` `{ form, confirm: true }` | Moves the place between `list` and `map`. To `map` without `confirm`: what will break (a line not yet edited does not start its job), and the lines to use. Writes the variable in the new form and reads it back. |
| `PUT /api/routing/{place}/types/{type}` `{ fallback?, pinned? }` | Chooses the type's fallback among the destinations, or none; pins the entry to `own` or `fallback`, or releases it (`null`). A pin is written at once and read back. Refused: `fallback_is_own` (a destination whose labels an own scale set or standing runner answers to); `class_mismatch` (FR-001: a sandbox scale set as the fallback of an ordinary type). |
| `POST /api/routing/{place}/take-over` `{ confirm: true }` | For a place paused as `changed_outside`: writes the value the entries call for over the one found, which is shown first. |
| `GET /api/routing/{place}/events` | The record of changes, with cause and facts. |

The routes of 006 that switch by hand (`PUT /api/cloud/switch`, `PUT /api/cloud/switch-back` and the budget action) keep working for a place in the list form: a switch made there is a pin of the place's ordinary type, and a switch-back is its release. `PUT /api/heartbeat` answers `not_offered` with the reason for a place with automatic routing on.

## What no route does

Cancels, re-runs or moves a job. Creates anything at GitHub without a confirmation. Writes a variable on a tick for a place whose automatic routing is off. Returns a token, a one-job configuration, or a value of the variable longer than 006 allows to be shown.
