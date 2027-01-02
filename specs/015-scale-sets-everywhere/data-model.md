# Data Model: Scale Sets for Every Kind of Runner, With No Standing Runners

Additions to 011's model (`specs/011-scale-sets/data-model.md`) and to 006's switch (`specs/006-cloud-runners/`). Names are proposals for the build; the rules are the specification's. Nothing here is built.

## The migrations

`main` is at stored-data change 12. This feature adds **one change per increment that stores something**, each additive, each leaving every existing row as it was; the numbers are the next free ones when each increment is built (13, 14 and 15 if nothing else lands between).

| Increment | Change | Adds |
| --- | --- | --- |
| A | none | — |
| B | first | `target_positions`; `scale_sets.runner_type`; rows of `target_positions` filled from `targets.mode` |
| C | none | — (the type's name comes from a table in code) |
| D | none | — (what is shared is computed; nothing new is stored) |
| E | second | `routing_places`, `routing_entries`, `routing_events` |

As since 0.7.0, an older server refuses a newer database and changes nothing; going back a release means restoring the copy taken before the upgrade. With `SCALE_SETS` unset nothing reads or writes the new tables, and a test holds the server to asking GitHub exactly what 0.15.2 asks.

## Tables

### `target_positions` (new, increment B)

| Column | |
| --- | --- |
| `target_id` | references `targets(id)`; organization targets only |
| `runner_type` | `<os>/<arch>/<class>`, for example `linux/arm64/container` |
| `position` | `standing`, `beside`, `scale_set_only` |
| `changed_at`, `changed_by` | |

Primary key (`target_id`, `runner_type`). **No row means `standing`.** The migration writes one row for each existing scale set: `beside` where its target's `mode` is `beside`, `standing` otherwise. `targets.mode` is kept, written no more, and read by nothing after the migration; it is not dropped (a column cannot be taken back by an older server, and dropping gains nothing).

Rules: `beside` and `scale_set_only` need a scale set of that target and type that is not removed. Removing the scale set sets the position to `standing`.

### `scale_sets` (extended, increment B)

`runner_type TEXT`: filled by the migration from `offering` (`linux/arm64/docker-container` → `linux/arm64/container`). The unique index "one per kind" becomes one per (`target_id`, `runner_type`). `offering` is kept for rows that exist; a scale set created from this release on stores the type, and the kind it was asked for only as a note.

### `routing_places` (new, increment E)

One row per place the variable is written in. In increment E there is one: the first repository, where `cloud_settings` already holds the readings.

| Column | |
| --- | --- |
| `place_key` | `first` in increment E; the id of 014's switch place once #141 is built |
| `form` | `list` (default) or `map` |
| `list_type` | in the list form: the type the list speaks for (the place's ordinary type) |
| `automatic` | 0 or 1; 0 by default |
| `unable_after_seconds`, `able_after_seconds` | null: the defaults, 120 and 300 |
| `changes` | times of the automatic changes of the last hour, for the limit of six |
| `paused_reason` | null, `changed_outside`, `too_many_changes`, `no_write_access` |

### `routing_entries` (new, increment E)

| Column | |
| --- | --- |
| `place_key`, `runner_type` | primary key |
| `fallback_destination_id` | references `cloud_destinations(id)`; null: none, such jobs wait |
| `pinned` | null (automatic decides), `own`, `fallback`; with who and when |
| `wanted` | `own` or `fallback`: what the rule last decided |
| `able_since`, `unable_since` | since when the answer has been what it is; both null while it is not known |
| `written` | what was last written for this entry, as read back |

### `routing_events` (new, increment E)

`place_key`, `runner_type`, `at`, `cause` (`automatic_unable`, `automatic_able`, `pinned`, `released`, `form_changed`, `taken_over`, `limit_reached`), `by`, and `detail`: the facts the change rested on (which hosts, since when, the scale set's state). No token and no value beyond labels.

### Unchanged

`scale_set_jobs`, `scale_set_job_ids`, `scale_set_events`, `runners`, `targets` (but for `mode` being read no more), `cloud_settings`, `cloud_destinations`, everything of hosts and offerings. A host's limit and each kind's numbers are stored as today.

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

### A routing entry

```text
            no host able for unable_after          a host able for able_after
   own ───────────────────────────────▶ fallback ───────────────────────────▶ own
```

Only while the place is `automatic`, the entry is not pinned, has a fallback, and the place is not paused. Time in which the answer is not known counts toward neither. A pin sets the entry at once and stops the rule for it.

## Derived values (pure functions)

### `typeOf(offering)`: kind to type

`<os>/<arch>/<method>` → `<os>/<arch>/<class>` by research.md R3's table; null for a method that is not in it. `scaleSetNameOf(type, prefix)` replaces the table keyed by method.

### `hostRoom(host)`: what each kind may use on one host

Input: the host's limit *L*; per kind its maximum *m*, occupied *o*, standing asked *s*, whether it can be started now, and the order the numbers were set. Output per kind: `held` and `usable`, and the host's `open`, by research.md R4. Properties tested: Σ held ≤ max(*L*, Σ *o*); usable never lets a kind pass *m* or the host pass *L*; with every kind's *s* ≥ *m* the result equals today's `allocate(hostMax, offerings)`; a kind that cannot be started has usable 0.

### `planScaleSets`: extended (increment D)

Today it is called per kind with hosts `{ free }`. It becomes one call over all types:

- hosts: `{ hostId, open, kinds: [{ type, usable, max, occupied }] }`;
- sets: as today, each with its `type`;
- starts: while some set is owed a runner and some host has a slot its type can use: the set longest owed first, one per account per round (as today); the host by FR-027: fewest other types that could use the slot, then most open, then a stable order; each start takes one from `open` and from its kind's `usable`;
- capacity of a set: `counted runners + Σ over hosts of min(usable of its type, open)` after the starts, capped by its account's maximum; reported to every set that could use the slot (`all`). `one_at_a_time` and the two other rules of 011 keep their meaning within one type and are not extended across types; the log says so at start when one is set.

Properties added to 011's: no sandbox start for a set whose type is not of the sandbox class and the reverse (FR-001, FR-002); no host above *L*; no kind above *m*; an owed set that can use a free slot is started for before anything else (FR-025); deterministic.

### `canTake(place, type)` (FR-050)

True when the place's scale set of the type is listening and not held, and some host has a kind of that type that could be started now, or is draining for an update of its worker begun less than ten minutes ago. Unknown while no host has been checked since the server started. Reads stored data and memory only.

### `routeDecision(entry, canTake, now)` and `variableValue(place, entries)`

The first gives `own`, `fallback` or "no change" by the state machine above. The second gives the text to write: in the list form the list of `list_type`'s entry; in the map form an object with one key per entry, the type with `/` and `-` written `_` and the class `container` left out (`linux_arm64`, `linux_arm64_sandbox`). Both are tested with tables; `variableValue` never yields an own ordinary entry that names a sandbox scale set, or a sandbox entry that names an ordinary one.

## Dashboard snapshot (additions)

- Per target and type: the position, what a move would do (the facts of FR-011 and FR-014), and whether a move is refused and why.
- Per scale set: its type; for a sandbox set the recent times of FR-036 and hosts without a template.
- Per host: `open` slots, per kind `usable`, whether any slot is shared, the most memory its limits allow and the warning of FR-029; "ready" where nothing stands (FR-017).
- Per routing place: form, automatic or not, per type the entry, what is written, since when able or not, the pin, the reason it is paused; the `runs-on` line for each type.
- The home page: a job that asks for standing runners nobody keeps (FR-013).

## Redacted evidence

The new tables hold no credential. The redaction guard and the evidence scan cover them as they cover 011's.
