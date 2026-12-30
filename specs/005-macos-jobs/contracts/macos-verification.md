# macOS verification — facts, checks and refusal codes

> **Revised on 2026-12-29 onto hosts and offerings** ([spec.md](../spec.md)): "the paired Mac" is any Apple Silicon host, "the macOS target" is the offering `macos/arm64/tart-vm`, gate items G-nn are now items A-nn of [quickstart.md](../quickstart.md) section A, and requirement numbers are those of the revised spec. The rules themselves are unchanged.

The contract between what the Mac measures and what the server decides for the macOS offering (FR-022 to FR-026). It sits beside 002's verification (`shared/verification.ts`), which is unchanged for the Linux offering. The Mac reports **observations**; the server computes every verdict with the pure functions `evaluateMacosHost` and `evaluateMacos` in `shared/macos.ts`. A verdict computed on the Mac is used only to avoid pointless work there and is never trusted by the server.

Thresholds marked *(gate)* are provisional constants until [evidence/tart-evaluation.md](../evidence/tart-evaluation.md) is recorded; nothing here has been observed on a real Mac.

## 1. Host-side readiness — `evaluateMacosHost(macosHost, { imageName })`

Reported in `poll` and `reconcile`, and again inside every macOS claim.

| Check id | Facts | Passes when | Code on failure | Hold kind | What to do (shown to the operator) |
| --- | --- | --- | --- | --- | --- |
| `vm_tool` | `tartPath`, `tartVersion` | path present; version parses and is ≥ minimum *(gate G-02)* | `tart_missing` · `tart_unsupported` | `macos_prerequisite` | Install or update Tart on the Mac (`docs/macos-target.md`) |
| `host_os` | `hostOsVersion` | ≥ 14.0 | `host_os_unsupported` | `macos_prerequisite` | The Mac needs macOS 14 or later to host macOS jobs |
| `network_isolation` | `softnetPath`, `softnetMode`, `softnetOwner` | path present; owner `root`; mode has the set-user-ID bit | `network_isolation_unavailable` | `macos_prerequisite` | Install Softnet and complete its one-time permission step on the Mac |
| `guest_image` | `image.name`, `.present`, `.os`, `.state` | `name` equals the configured image; present; `os` is `darwin`; `state` is not `running` | `macos_image_missing` · `macos_image_not_macos` · `macos_image_in_use` | `image` | Prepare the image named `<name>` on the Mac, then **Retry now** · Choose a macOS image · Stop the base image; it must never be run |
| `host_resources` | `diskFreeBytes`, `memoryBytes` | disk ≥ 30 GB *(gate G-05)*; memory ≥ 16 GB *(gate G-06)* | `insufficient_disk` · `insufficient_memory` | `macos_prerequisite` | Free disk space on the Mac · This Mac has too little memory to host a macOS job |

`runningVms` and `foreignRunningVms` are reported for display and for the launch-time VM-limit decision; they fail no readiness check.

Any fact that is missing, or listed in `errors` for its check, yields `check_incomplete` for that check (002's code), which is treated as a failure and as a transient launch failure, not a hold — except `vm_tool`, where an unreadable `tart --version` is `tart_missing`.

## 2. Per-runner verification — `evaluateMacos(facts, { hostHardwareIdHash, imageName, offering })`

Evaluated by the server at `claim`. All of §1 is re-evaluated on the facts in the claim, then:

| Check id | Facts | Passes when | Code on failure |
| --- | --- | --- | --- |
| `host` | 002's `host` object | 002's `checkHost` (`shared/verification.ts:177`) | `host_not_apple_silicon` |
| `worker` | 002's `host.processArch`, `procTranslated` | 002's `checkWorker` (`shared/verification.ts:191`) | `worker_translated` |
| `guest_vm` | `vm.name`, `vm.os`, `vm.running` | name is `running-man-` + this runner's id; `os` is `darwin`; running | `guest_start_failed` |
| `guest_os` | `guest.productName`, `guest.unameS`, `guest.productVersion` | `macOS`; `Darwin`; version parses | `guest_not_macos` |
| `guest_arch` | `guest.unameM`, `guest.hwOptionalArm64` | `arm64`; `1` | `guest_not_arm64` |
| `guest_translation` | `guest.procTranslated` | `0` | `guest_translated` |
| `guest_is_vm` | `guest.hvVmmPresent` | `1` | `guest_not_vm` |
| `guest_distinct` | `guest.hardwareIdHash` | present and **different from** the paired host's stored `hardware_id_hash` | `guest_is_host` |
| `guest_no_host_share` | `guest.sharedMounts` | empty array | `guest_host_share` |
| `runner_binary` | `guest.runnerPath`, `guest.runnerMagic` | path present; first eight bytes are `cf fa ed fe 0c 00 00 01` (thin 64-bit Mach-O, ARM64) | `runner_binary_missing` · `runner_binary_not_arm64` |

Dependent checks follow 002's rule (`shared/verification.ts:276`): if `guest_vm` fails, the guest checks are not evaluated and are reported as not run; if `guest_os` fails, `runner_binary` is not evaluated.

The result is 002's shape — `{ ok, checks: [{ id, ok, observed, code? }], refusal? }` — stored in `runners.verification` with the facts. The first failing check in table order is the runner's `state_reason`.

`guest.productVersion`, `guest.buildVersion` and `guest.unameM` from a passing claim are what the dashboard and the evidence show as the runner's measured operating system and architecture (FR-008). The offering's configured values are never shown as if they had been measured.

## 3. Launch failures that are not verification refusals

Reported by the worker with `launch_refused` before any claim, or concluded by the server.

| Code | When | Class (003 / 004) | What to do |
| --- | --- | --- | --- |
| `declined` (003) with detail `local_limit` or `macos_limit` | The Mac's own limits do not allow another runner | Not a failure of the image; no hold | The Mac owner's limit; shown with both limits |
| `vm_limit_reached` | Two VMs already run on the Mac, or `tart run` reported the system limit | Transient; 003 back-off; never a hold | Another virtual machine is running on the Mac; the runner starts when there is room |
| `guest_start_failed` | `tart clone` or `tart run` failed or the VM is not running | Counted; 3 identical → `image` hold (004) | Shown with Tart's message (scrubbed) |
| `guest_unreachable` | The guest agent did not answer within 3 minutes | Counted; 3 identical → `image` hold | The image may lack the guest agent, or the Mac is too slow; see `macos check --guest` |
| `guest_start_timeout` | The start exceeded 5 minutes overall | Counted; 3 identical → `image` hold | As above |
| `launch_expired` (002) | The 10-minute ticket ran out unclaimed | As 002 | — |
| `container_start_timeout` (002's code, `src/core/reconciler.ts:68`; the sentence says "virtual machine" for a macOS runner) | The runner was not seen online 3 minutes after the claim | As 002 | — |
| `delivery_failed` | Writing the one-job configuration to the guest failed | Counted; 3 identical → `image` hold | See `macos check --guest`; nothing is retried by another method |

Guest refusal codes of §2 are `image`-class: three consecutive identical ones hold the macOS offering with the image fingerprint recorded; a different fingerprint or **Retry now** allows one attempt (004 research R9).

## 4. Guarantees (each has a test)

1. For every refusal code in §1–§3 there is a fixture, a distinct operator-facing sentence and a "what to do" (`shared/reasons.ts`) — SC-010.
2. `evaluateMacos` never returns `ok: true` when any fact is missing.
3. No code path mints a configuration for a macOS runner without a passing `evaluateMacos` result for facts carried by that very claim.
4. A claim whose `guest.hardwareIdHash` equals the host's is refused even if every other check passes.
5. The image name, labels and operator settings are inputs to *what is expected*, never evidence that a check passed.
6. No fact, check result or reason string contains a credential; the facts object passes the event redaction guard unchanged.
