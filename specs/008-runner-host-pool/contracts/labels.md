# Contract: Offerings, Labels, and How Jobs Are Matched

One page a reviewer can check behaviour against. Implemented as pure functions in `shared/offerings.ts` and `shared/labels.ts`, tested as tables. No function here reads a name, an image reference or a label to learn an operating system or an architecture.

## 1. A runner's labels

`labelsOf(offering, deploymentLabel)` returns, in this order:

| # | Label | From |
| --- | --- | --- |
| 1 | `self-hosted` | fixed |
| 2 | operating system: `linux` (feature 005: `macOS`) | the offering's measured `runner_os` |
| 3 | architecture: `ARM64` or `X64` | the offering's measured `runner_arch` (`arm64` → `ARM64`, `x64` → `X64`) |
| 4 | execution method: `docker-container` (feature 005: `tart-vm`) | the offering's `execution_method` |
| 5 | the host's deployment label | `hosts.deployment_label` |
| 6… | the host's extra labels, in the operator's order (0 to 8) | `hosts.extra_labels` |

`labelsOf(offering, deploymentLabel, extraLabels)` appends the extra labels. A runner is registered with exactly these: five, and at most thirteen with extra labels (GitHub accepts 1 to 100 for a just-in-time runner). Labels 2–4 exist only for a known offering whose native check passed on that host for the image in use (FR-019).

## 2. Reserved labels

A deployment label may not equal, without regard to case: `self-hosted`, `linux`, `macOS`, `windows`, `ARM64`, `ARM`, `X64`, `docker-container`, `tart-vm`; nor another host's deployment label; nor the full label list of a cloud destination when that list has one label.

## 2a. Extra labels

A host has zero to eight extra labels, set by a signed-in operator (`PUT /api/hosts/:hostId`, `extraLabels`), only while every offering of that host is drained. **Several hosts may have the same extra label**: a job that names it is eligible for a runner of each.

An extra label is refused when, without regard to case, it:

| Is | Why |
| --- | --- |
| not of the form of a deployment label | the same pattern, 1–64 characters |
| a reserved label of §2 | Running Man assigns those from measurements |
| a name of GitHub's own runners: `ubuntu-…`, `macos-…`, `windows-…` | a job naming one is GitHub's |
| a label of any cloud destination | a job naming it may be meant for that destination |
| the deployment label of any host not revoked, this host's included, or one promised to a pairing still open | "this host only" stays exact |
| listed twice for the host | |
| the ninth | a runner is registered with thirteen labels at most |

Conversely a deployment label may not be an extra label of any host. A host that changes its deployment label may keep the old one as an extra label in the same change.

**Mixed architectures.** When hosts that measured different architectures share an extra label, GitHub gives a job that names only that label to any idle runner that carries it, of **either** architecture. Nothing is refused: such a job must not depend on the architecture. One that does names the architecture too (`[self-hosted, <label>, X64]`) or checks `RUNNER_ARCH` in its first step. Each host that shares such a label is shown a warning (`sharedLabels[].mixedArchitectures`), worked out from what the offerings measured and never from a label or a name.

## 3. What a workflow writes

| To run on | `runs-on` | Notes |
| --- | --- | --- |
| one named host | `[self-hosted, <deployment label>]` | Only that host's runners carry the label |
| any host that has an extra label | `[self-hosted, <extra label>]` | Whichever of those hosts has an idle runner; of either architecture when they differ (§2a) |
| hosts that have an extra label, of one architecture | `[self-hosted, <extra label>, X64]` | |
| Linux ARM64, on any host that offers it | `[self-hosted, linux, ARM64]` | |
| Linux x64, on any host that offers it | `[self-hosted, linux, X64]` | |
| any Linux runner of the operator's | `[self-hosted, linux]` | The job must not care about architecture |
| macOS, on any host that offers it (after feature 005) | `[self-hosted, macOS, ARM64]` | |
| the four labels of 0.5.0 | `[self-hosted, linux, ARM64, <label>]` | Still matches the same host (FR-036) |
| through the cloud switch | `${{ fromJSON(vars.RUNNING_MAN_RUNS_ON \|\| '["self-hosted","<label>"]') }}` | The fallback is that workflow's own choice among the rows above |

A job is eligible for a runner that carries **every** label the job names. When several runners qualify, GitHub chooses; Running Man does not, and does not predict. `[self-hosted]` alone matches every self-hosted runner of the repository, including ones Running Man did not start.

When no host offers what a job names, the job waits in GitHub's queue. Running Man lists it as "no host offers this" and cannot serve or move it.

## 4. Comparing job labels with own runners

All comparisons ignore letter case and order, and treat a list as a set.

- **Own label sets**: `labelsOf(o, h.deployment_label, h.extra_labels)` for every host `h` not revoked and every offering `o` of `h` that is known and not withdrawn.
- `contains(set, labels)`: every label of `labels` is in `set`.
- `eligible(labels)`: the (host, offering) pairs whose own label set contains `labels`.

| Function (0.5.0 name) | 0.5.0 | Now |
| --- | --- | --- |
| `classifyLabels(labels, own, destinations)` | `own` if `labels` **equals** the one own set | 1. a destination whose label set **equals** `labels` → that destination; 2. else `own` if `eligible(labels)` is not empty; 3. else `other` |
| `stateOfValue` / `deriveState` | `own, explicit` if the value **equals** the own set | a destination whose set equals the value → that destination; else `own, explicit` if `eligible(value)` is not empty, with the hosts it reaches; else `unrecognised` |
| `wasRouted(labels, own, held)` | `labels` equals own, or equals what the variable held | `eligible(labels)` not empty, or `labels` equals what the variable held |
| destination validation | labels must differ from the own set | labels must not be **contained** in any own label set, and must differ from every other destination's |
| `confirmationsFor` (architecture) | compares with the one measured architecture | compares the destination's declared architecture with the **set** of architectures of all own offerings; names every one |

Rule 1 before rule 2 in `classifyLabels` keeps a destination defined before a host was paired meaning what it meant; where both hold, the view carries the warning `destination_also_served_by_host` (FR-038).

`job_observations.asked_for` is still set once, at first sight, and never re-derived.

## 5. Table tests required

- one host, one offering: every result equals 0.5.0's for the four 0.5.0 labels;
- two hosts, same offering: `[self-hosted, linux, ARM64]` eligible for both; each deployment label for one;
- two hosts, different architectures: `[self-hosted, linux]` eligible for both; `[…, X64]` for one;
- a label no host carries → `other` / "no host offers this";
- a withdrawn or unknown offering contributes no own label set;
- a revoked host contributes none;
- letter case and order ignored; duplicates ignored;
- a destination equal to a job's labels wins over containment;
- a deployment label equal to a reserved label is refused, in any case;
- two hosts of different architectures with one extra label: a job naming it is eligible for both; with an architecture named, for one; with the label on no host, `other`;
- a value of the variable that names an extra label is `own, explicit`;
- every refusal of §2a.
