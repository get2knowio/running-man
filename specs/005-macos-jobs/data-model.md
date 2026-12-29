# Data Model: macOS Jobs — One More Offering of a Host

> **Revised on 2026-12-29 onto hosts and offerings.** The first text re-keyed capacity by target and added `hosts.macos_max` and `settings.macos_deployment_label`. None of that is needed: capacity already belongs to an offering of a host, the ceiling is reported by the host, and the runner carries the host's label.

## 1. The database

**No change of shape is expected, and no migration is named.** What this offering stores goes where every offering's data already goes:

| Data | Where it already lives |
| --- | --- |
| Wanted number, Drain, Resume, holds, back-off | the capacity row of (host, `macos/arm64/tart-vm`) |
| What the host reports of the offering, its own maximum, when it was withdrawn | the host's reported offerings |
| The last check of this offering | `hosts.last_check` (`also`, by offering key — issue #59) |
| A runner: its offering, labels, state, instance id | the runner record; `runner_os = macos`, `runner_arch = arm64`, `execution_method = tart-vm` |
| The guest's measured facts | with the runner's verification facts |

If building finds the facts do not fit where a container's do, that is raised before any migration is written ([plan.md](./plan.md)).

## 2. In code

```ts
// shared/offerings.ts — the one new row
{ key: "macos/arm64/tart-vm", os: "macos", arch: "arm64", method: "tart-vm",
  labels: ["macOS", "ARM64", "tart-vm"], platform: "darwin/arm64" }   // the ordinary two-minute launch ticket: no launchTtlMs
```

`RESERVED_LABELS` gains `macOS` and `tart-vm`.

```ts
// shared/macos.ts
interface MacosGuestFacts { productName; productVersion; buildVersion; unameS; unameM; hwOptionalArm64; procTranslated;
  hvVmmPresent; hardwareIdHash; sharedMounts: string[]; runnerMagic; runnerVersion }
function evaluateMacos(facts, { hostHardwareIdHash }): Verdict   // pure; a missing fact fails
```

Refusal codes: those of [contracts/macos-verification.md](./contracts/macos-verification.md).

## 3. On the Mac

| Item | Where | Rule |
| --- | --- | --- |
| The guests' ledger | the worker's state directory, `vms.json` | an entry is written before `tart clone` and by nothing else; removed after `tart delete` succeeds |
| The owner's settings for this offering (how many, which image) | the worker's configuration file | never sent to the server except as the reported maximum and measured image facts |
| The image | `~/.tart/vms/<name>` | the owner's; never run, changed or deleted by the worker |
| A guest | `~/.tart/vms/running-man-<runner id>` | the worker's, by the ownership rule |

## 4. States

A macOS runner has the states of every runner. The one difference is before `claimed`: the time between `requested` and the claim includes making the guest ready (reported: about half a minute), within the ordinary two-minute ticket. Its exit code is always recorded as unknown ([research R8](./research.md)).
