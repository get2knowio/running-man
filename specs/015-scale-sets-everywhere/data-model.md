# Data Model: Scale Sets for Every Kind of Runner, With No Standing Runners

Additions to 011's model (`specs/011-scale-sets/data-model.md`) and to 006's switch (`specs/006-cloud-runners/`). Names are proposals for the build; the rules are the specification's. Nothing here is built.

## The migrations

`main` is at stored-data change 12. This feature adds **one change per increment that stores something**, each additive, each leaving every existing row as it was; the numbers are the next free ones when each increment is built (13, 14 and 15 if nothing else lands between).

| Increment | Change | Adds |
| --- | --- | --- |
| A | none | — |
| B | first | `target_positions`; `scale_sets.request`; `scale_set_jobs.claimed_at` and `served_by`; rows of `target_positions` filled from `targets.mode` |
| C | none | — (`claimed_at` is written from here on; a request's name comes from a table in code) |
| D | none | — (what is shared is computed; nothing new is stored) |
| E | none | — (`served_by` is written from here on; the class of a launch is computed) |
| F | second | `routing_places`, `routing_entries`, `routing_events` |
| G | third | `targets.started_with` |

As since 0.7.0, an older server refuses a newer database and changes nothing; going back a release means restoring the copy taken before the upgrade. With `SCALE_SETS` unset nothing reads or writes the new tables, and a test holds the server to asking GitHub exactly what 0.15.2 asks.

## Tables

### `target_positions` (new, increment B)

| Column | |
| --- | --- |
| `target_id` | references `targets(id)`; organization targets only |
| `runner_type` | `<os>/<arch>/<class>`, for example `linux/arm64/container`. Never a request `…/any`: the set "any" has no position |
| `position` | `standing`, `beside`, `scale_set_only` |
| `changed_at`, `changed_by` | |

Primary key (`target_id`, `runner_type`). **No row means `standing`** for a target whose `started_with` is `standing` (every target that exists when increment G is installed), and "not served until its scale set exists" for one whose `started_with` is `scale_sets` (increment G). The migration writes one row for each existing scale set: `beside` where its target's `mode` is `beside`, `standing` otherwise. `targets.mode` is kept, written no more, and read by nothing after the migration; it is not dropped (a column cannot be taken back by an older server, and dropping gains nothing).

Rules: `beside` and `scale_set_only` need a scale set of that target, for the request of the same name as the type (the container set for the container type), that is not removed. Removing the scale set sets the position to `standing`.

### `scale_sets` (extended, increment B)

`request TEXT`: `<os>/<arch>/<container, sandbox or any>`. Filled by the migration from `offering` (`linux/arm64/docker-container` → `linux/arm64/container`). The unique index "one per kind" becomes one per (`target_id`, `request`). `offering` is kept for rows that exist; a scale set created from this release on stores the request, and the kind it was asked for only as a note. A row with the request `…/any` is created from increment E on.

### `scale_set_jobs` (extended, increment B)

`claimed_at`: when the host claimed the runner that was started for the set's count (written from increment C on; null before). `served_by`: the offering key of the runner that ran the job, for example `linux/arm64/sbx-sandbox` (written from increment E on for every set; it is what the row of a set "any" reads "in a container" or "in a sandbox" from). Both are null for rows that exist.

### `targets` (extended, increment G)

`started_with TEXT`: `standing` (the default, and the value of every row that exists) or `scale_sets`. Set once, when the organization is added; an organization added with `SCALE_SETS=true` under increment G gets `scale_sets` unless the operator chose "start with standing runners". For such a target a runner type with a scale set is in `scale_set_only` from the row written when its set is created, and is never given a standing runner by the absence of a row. Personal accounts and a repository served on its own always have `standing`.

### `routing_places` (new, increment F)

One row per place the variable is written in. In increment F there is one: the first repository, where `cloud_settings` already holds the readings.

| Column | |
| --- | --- |
| `place_key` | `first` in increment F; the id of 014's switch place once #141 is built |
| `form` | `list` (default) or `map` |
| `list_request` | in the list form: the request the list speaks for. The container request unless the operator chose `…/any` for the place and confirmed (FR-069); never a sandbox request |
| `automatic` | 0 or 1; 0 by default |
| `unable_after_seconds`, `able_after_seconds` | null: the defaults, 120 and 300 |
| `changes` | times of the automatic changes of the last hour, for the limit of six |
| `paused_reason` | null, `changed_outside`, `too_many_changes`, `no_write_access` |

### `routing_entries` (new, increment F)

| Column | |
| --- | --- |
| `place_key`, `request` | primary key |
| `fallback_destination_id` | references `cloud_destinations(id)`; null: none, such jobs wait |
| `pinned` | null (automatic decides), `own`, `fallback`; with who and when |
| `wanted` | `own` or `fallback`: what the rule last decided |
| `able_since`, `unable_since` | since when the answer has been what it is; both null while it is not known |
| `written` | what was last written for this entry, as read back |

### `routing_events` (new, increment F)

`place_key`, `request`, `at`, `cause` (`automatic_unable`, `automatic_able`, `pinned`, `released`, `form_changed`, `taken_over`, `limit_reached`, `list_request_changed`), `by`, and `detail`: the facts the change rested on (which hosts, since when, the scale set's state). No token and no value beyond labels.

### Unchanged

`scale_set_job_ids`, `scale_set_events`, `runners`, `targets` (but for `mode` being read no more, and `started_with`), `cloud_settings`, `cloud_destinations`, everything of hosts and offerings. A host's limit and each kind's numbers are stored as today.

## State machines

### A position

```text
standing ──create the scale set, "Start listening"──▶ beside ──"Scale set only" (confirmed)──▶ scale_set_only
    ▲                                                   │  ▲                                       │
    └───────"Standing runners only" (confirmed)─────────┘  └────"Keep standing runners again"──────┘
    ▲                                                                                               │
    └──────────────────────────"Standing runners only" (confirmed)─────────────────────────────────┘
```

`standing → scale_set_only` in one step is allowed when the scale set exists, with the same confirmation. To `scale_set_only` is refused while the heartbeat is on for a repository of the target (`heartbeat_on`). One move at a time per target.

For a target whose `started_with` is `scale_sets` the first state of a runner type is `scale_set_only`, entered when its scale set is created in the step that adds the organization; the same moves lead out of it.

### A routing entry

```text
            no host able for unable_after          a host able for able_after
   own ───────────────────────────────▶ fallback ───────────────────────────▶ own
```

Only while the place is `automatic`, the entry is not pinned, has a fallback, and the place is not paused. Time in which the answer is not known counts toward neither. A pin sets the entry at once and stops the rule for it.

## Derived values (pure functions)

### `typeOf(offering)`, `servedBy(request)`, `scaleSetNameOf(request, prefix)`

`typeOf`: `<os>/<arch>/<method>` → the runner type `<os>/<arch>/<class>` by research.md R3's table; null for a method that is not in it. `servedBy`: a request → the runner types that serve it: one for `container` and `sandbox`, the two of that system and architecture for `any`, in the order container, sandbox. `scaleSetNameOf` replaces the table keyed by method: no ending for `container`, `-sandbox`, `-any`; nothing for a request that is not in the table; `-sbx` and `-vm` are made by nothing.

### `hostRoom(host)`: what each kind may use on one host

Input: the host's limit *L*; per kind its maximum *m*, occupied *o*, standing asked *s*, whether it can be started now, and the order the numbers were set. Output per kind: `held` and `usable`, and the host's `open`, by research.md R4. Properties tested: Σ held ≤ max(*L*, Σ *o*); usable never lets a kind pass *m* or the host pass *L*; with every kind's *s* ≥ *m* the result equals today's `allocate(hostMax, offerings)`; a kind that cannot be started has usable 0.

### `planScaleSets`: extended (increment D; the request "any" in increment E)

Today it is called per kind with hosts `{ free }`. It becomes one call over all requests:

- hosts: `{ hostId, open, kinds: [{ type, usable, max, occupied }] }`;
- sets: as today, each with its `request`;
- starts: while some set is owed a runner and some host has a slot a type serving its request can use: the set longest owed first, one per account per round (as today); the host by FR-027: fewest other runner types that could use the slot, then most open, then a stable order; each start takes one from `open` and from its kind's `usable`;
- **a set "any"** (increment E): its start is a container kind if any host has one usable, on the host FR-027 gives among those; otherwise a sandbox kind, and only after every owed sandbox set that could use that slot has been started for in this pass (FR-065); otherwise none. Each start says which kind it chose;
- capacity of a set: `counted runners + Σ over hosts of min(Σ usable of the types serving its request, open)` after the starts, capped by its account's maximum; reported to every set that could use the slot (`all`). For a set "any" the inner sum runs over both classes, so a slot either could fill is counted once (FR-063). `one_at_a_time` and the two other rules of 011 keep their meaning within one request and are not extended across requests; the log says so at start when one is set.

Properties added to 011's: no sandbox start for a container set and no container start for a sandbox set (FR-001, FR-002); for a set "any", no sandbox start while a container kind is usable anywhere, and none while an owed sandbox set could use that slot (FR-060, FR-065); the number of a set "any" never above the hosts' open slots plus its counted runners (FR-063); no host above *L*; no kind above *m*; an owed set that can use a free slot is started for before anything else, FR-065 apart (FR-025); deterministic.

### `canTake(place, request)` (FR-050)

True when the place's scale set of the request is listening and not held, and some host has a kind of a type serving that request (for `any`: of either class) that could be started now, or is draining for an update of its worker begun less than ten minutes ago. Unknown while no host has been checked since the server started. Reads stored data and memory only.

### `routeDecision(entry, canTake, now)` and `variableValue(place, entries)`

The first gives `own`, `fallback` or "no change" by the state machine above. The second gives the text to write: in the list form the list of `list_request`'s entry; in the map form an object with one key per entry, the request with `/` and `-` written `_` and the word `container` left out (`linux_arm64`, `linux_arm64_sandbox`, `linux_arm64_any`). Both are tested with tables; `variableValue` never yields a container entry that names a sandbox set or a set "any", a sandbox entry that names any other set, or an entry "any" whose own value is not the set "any".

## Dashboard snapshot (additions)

- Per target and runner type: the position, what a move would do (the facts of FR-011 and FR-014), and whether a move is refused and why; from increment G, whether the organization started with scale sets, and for stage 2 the line that standing runners for organizations are deprecated, with what stands in the way of the move.
- Per scale set: its request; for a sandbox set and a set "any" the recent times of FR-036 and hosts without a template; for a set "any" which classes serve it now and why one does not, and for each recent job which class and host served it, with the count over the last ten (FR-064, FR-066).
- Per host: `open` slots, per kind `usable`, whether any slot is shared, the most memory its limits allow and the warning of FR-029; "ready" where nothing stands (FR-017).
- Per routing place: form, which request the list speaks for, automatic or not, per request the entry, what is written, since when able or not, the pin, the reason it is paused; the `runs-on` line for each request.
- The home page: a job that asks for standing runners nobody keeps (FR-013).

## Redacted evidence

The new tables hold no credential. The redaction guard and the evidence scan cover them as they cover 011's.
