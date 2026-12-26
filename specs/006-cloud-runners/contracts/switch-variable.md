# Contract: The Switch Variable

The one thing Running Man writes to GitHub for this feature, and the only source of the switch's state. A reviewer should be able to check the implementation against this page alone.

## The variable

| | |
| --- | --- |
| Where | Actions **repository** variable of the connected repository. |
| Name | `RUNNING_MAN_RUNS_ON` by default (data-model `cloud_settings.variable_name`). |
| Value written by Running Man | A JSON array of the chosen destination's labels, in the order the operator entered them, compact, e.g. `["ubuntu-24.04-arm"]`. Nothing else is ever written. |
| "Own runners" | The variable **does not exist**. Running Man deletes it; it never writes the own-runner labels. |
| Never touched | Any other variable; organization and environment variables; secrets. |

## The line in a workflow

```yaml
runs-on: ${{ fromJSON(vars.RUNNING_MAN_RUNS_ON || '["self-hosted","linux","ARM64","running-man-mac"]') }}
```

The literal is the own-runner labels of the installation (`self-hosted`, `linux`, `ARM64`, the deployment label). It is the fallback whenever the variable is absent, empty, or not delivered to the run (a pull request from a fork). Running Man does not read or edit workflows.

## Value grammar and state

`parseVariableValue(value)` → `{ kind: 'labels', labels: string[] }` when the value is a JSON array of 1–10 non-empty strings, each at most 64 characters; otherwise `{ kind: 'unusable', why }`.

`deriveState(...)` — first matching row wins. "Equals" means equal as sets, ignoring letter case.

| # | Latest reading | State shown |
| --- | --- | --- |
| 1 | The installation has no read access to variables | `unknown` (reason `permission`) with the last good state, if any, beside it |
| 2 | No good reading yet, or the last good reading is more than 5 minutes old | `unknown` (reason from the failed attempt) with the last good state beside it |
| 3 | Variable absent | `own` |
| 4 | Value empty or only whitespace | `own` (GitHub hands workflows the empty string; the fallback applies) |
| 5 | `labels` equal the own-runner labels | `own`, `explicit: true` |
| 6 | `labels` equal a live destination's labels | that destination |
| 7 | `labels`, matching nothing | `unrecognised`, `usable: true` |
| 8 | `unusable`, or the stored value was cut | `unrecognised`, `usable: false` — "jobs that read this variable will fail to start" |

Between a good reading and a newer failed attempt, rows 3–8 still apply, with `stale: true` and the reading's age shown.

## Operations

| Operation | Requests to GitHub, in order | Recorded |
| --- | --- | --- |
| **Read** (every 60 s, and on demand) | `GET` variable (404 = absent) | `external_change` if the value differs from the previous good reading and no request explains it; `access_changed` if the level changed |
| **Choose destination D** | `GET` (compare with what the operator was shown) → `PATCH` if it exists, else `POST` → `GET` | `switch_requested`; then `switch_confirmed`, `switch_unconfirmed` or `switch_refused` |
| **Choose own runners** | `GET` (compare) → `DELETE` (404 counts as done) → `GET` | as above |
| **Switch-back time due** | `GET` → `DELETE` → `GET`, if the state is not `own` | `auto_switch_back` with its outcome |
| **Budget action fires** | `GET` → `DELETE` → `GET`, if the state is not `own` | `budget_switch_back` with figure and basis |

Rules that hold for every operation:

1. The state shown is derived from a `GET`, never from the success of a `POST`, `PATCH` or `DELETE`.
2. Running Man writes only on an operator's request, and deletes only on an operator's request, a due switch-back time, or a firing budget action. No reading, tick, restart, upgrade or setting change ever writes.
3. A value that matches no destination is left exactly as it is by every tick.
4. No operation is attempted without write access to variables; none is retried more often than every 15 seconds.
5. Nothing here cancels, re-runs or otherwise touches a job or a workflow run.

## What a change does and does not do

- It affects jobs **queued after** the change. A job already queued keeps its labels. A later job of a run already in progress is queued later and may follow the new value.
- A workflow that names labels directly is unaffected. The switch is a routing aid, **not a security boundary**.
- A pull request from a fork does not receive the variable and uses the workflow's fallback.
- An organization variable of the same name would be handed to workflows whenever the repository's is absent. Running Man cannot see it. Do not create one.
- Whether re-running a job reads the variable again is not established (acceptance check C-13).

## Later: organization-wide (not built)

The same name as an organization variable, with a repository's own variable overriding it. See research R6.
