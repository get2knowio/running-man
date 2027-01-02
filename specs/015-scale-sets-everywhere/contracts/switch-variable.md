# Contract: The Switch Variable (additions to 006's)

`specs/006-cloud-runners/contracts/switch-variable.md` stands. This adds the value for a scale set, a second form, and the automatic rule. **One variable, one name** (`RUNNING_MAN_RUNS_ON` unless the operator renamed it). No second variable is read or written. The owner confirmed the second form on 2027-01-02 ("May the variable hold an entry per runner type, with a one-time `runs-on` edit for Docker jobs that opt in?": "Yes").

A **request** is what a job asks for by the scale set it names: operating system, architecture, and container, sandbox or any (spec.md FR-059).

Everything about GitHub here is NOT MEASURED unless it says REPORTED; the checks are rows NF-01 to NF-13 of [../evidence/README.md](../evidence/README.md).

## 1. The two forms

| Form | Value | Who reads it |
| --- | --- | --- |
| **list** (today's; the default) | a JSON array of 1 to 10 labels | a line that hands the whole value to `runs-on` |
| **map** | a JSON object; each key a request, each value such an array | a line that picks its request's entry |

Keys: the request, lower case, `_` for every separator, the word `container` left out: `linux_arm64`, `linux_x64`, `linux_arm64_sandbox`, `linux_x64_sandbox`, `linux_arm64_any`, `linux_x64_any`. A key exists for every request the place has an own scale set or a fallback for. No other key is written. (If check NF-10 shows that `runs-on` accepts a mapping with further keys, the map also carries `labels` with the container request's list, so that a line that hands the whole value to `runs-on` keeps working; until then it does not.)

The value stays under 006's limit of 4096 characters: at most eight requests of at most ten labels of 64 characters do not.

## 2. The own value

For a request served by an own scale set: the one-element list with the scale set's name, prefix included: `["running-man-linux-arm64"]`, `["running-man-linux-arm64-sandbox"]`, `["running-man-linux-arm64-any"]`. For a place in the list form whose container type still has standing runners: as 006, the variable absent.

**Which request the list speaks for.** The container request, unless the operator chose the request "any" for the place and confirmed that every job whose line reads the variable may then run in a sandbox (spec.md FR-069). It is never a sandbox request. The own value of an entry is always the set of that entry's own request: the container entry never names a sandbox set or a set "any".

A value is recognised as **own** when it is one of these lists (or a map each of whose entries is the own list of its request), in addition to 006's rule for standing label sets. A map with some entries own and some a fallback is the state **mixed**, shown per request. Anything else is **not recognised**, as in 006, and is never overwritten without the operator's confirmation.

## 3. The lines

What the dashboard shows, with the place's own names filled in.

**List form, ordinary jobs. Today's line, unchanged:**

```yaml
runs-on: ${{ fromJSON(vars.RUNNING_MAN_RUNS_ON || '["running-man-linux-arm64"]') }}
```

A line whose literal still names standing labels keeps working while the variable is set. Its literal is used when the variable is absent (a pull request from a fork; a variable somebody removed), and should be changed to the scale set's name when the file is next edited.

**Map form, one line per request:**

```yaml
# ordinary jobs
runs-on: ${{ fromJSON(vars.RUNNING_MAN_RUNS_ON || '{}').linux_arm64 || 'running-man-linux-arm64' }}
# jobs that need a container engine
runs-on: ${{ fromJSON(vars.RUNNING_MAN_RUNS_ON || '{}').linux_arm64_sandbox || 'running-man-linux-arm64-sandbox' }}
# jobs whose author has seen them pass in a container and in a sandbox
runs-on: ${{ fromJSON(vars.RUNNING_MAN_RUNS_ON || '{}').linux_arm64_any || 'running-man-linux-arm64-any' }}
```

These lines are meant to work under both forms: while the list is still written, the entry is expected to read as nothing and the line falls to the own scale set (NF-08). So a repository edits its lines first and the place is moved to the map afterwards.

**Without routing at all ("fix runs-on"):** `runs-on: running-man-linux-arm64-sandbox`, or `runs-on: running-man-linux-arm64-any`. Such a job waits when nothing of the operator's can run it.

## 4. What is written, and when

| Cause | Write |
| --- | --- |
| The operator pins a request, releases a pin, changes a fallback, changes the form or the request the list speaks for, takes over | at once, then one reading |
| Automatic routing decides a change for a request (§5) | one write of the whole value, then one reading |
| Anything else: a tick, a restart, a setting | nothing |

A write is made only when the value to write differs from the value last read. Every write is followed by a reading, and only the reading moves the state shown (006). A reading that finds a value Running Man did not write pauses automatic routing for the place (`changed_outside`).

## 5. The automatic rule

Per place with automatic routing on, per request that has a fallback and no pin:

- **able** = the place's scale set of the request is listening and not held, and a host could start a runner that serves the request now (for "any": a container or a sandbox), or is draining for an update of its worker begun less than 10 minutes ago;
- own → fallback when not able for `unableAfterSeconds` (120) without a break;
- fallback → own when able for `ableAfterSeconds` (300) without a break;
- time in which it is not known (the first seconds after the server starts) counts toward neither;
- busy slots do not make a request "not able": its jobs wait (the owner, 2027-01-02: "Should jobs wait when every slot is busy?": "Yes");
- at most 6 automatic writes per place in any hour; the seventh is not made, the place is paused as `too_many_changes`, stays where it is, and says so until the operator looks.

The answer "able" is computed from the server's own record. No workflow is dispatched, and GitHub is asked nothing for it.

## 6. What this does not do

- It does not move a job that is queued. A change affects jobs queued afterwards (006).
- It does not act while the server is stopped: jobs routed to own scale sets wait at GitHub. The owner accepted this on 2027-01-02 ("Do you accept that jobs wait while the server is down?": "Yes"); no workflow-side check is built.
- It never sends a job that named a container set, or whose line reads the container entry, to a sandbox set or a set "any" (spec.md FR-001).
- In increment F it writes the first repository's variable only; every repository of an organization follows through 014's place (#141), as the owner ordered on 2027-01-02.
- It does not reach a workflow run that receives no variables.
- It is not a security boundary (006): a workflow can name any label.
- Whether a re-run of a job reads the variable again is not established (006's check C-13; NF-11).
