# Evaluation Record: a fresh Tart macOS virtual machine per job

> **Decision: NONE — the evaluation has not been carried out.** Every item below reads **PENDING**. Nothing in this file is a measurement. This is the template the evaluation fills in ([quickstart.md](../quickstart.md) section G; thresholds from [research.md](../research.md) R3).

Status values: `PASSED` · `FAILED` · `PENDING` (not yet attempted) · `BLOCKED` (could not be carried out — give the reason).

## 1. Decision

| Item | Value |
| --- | --- |
| Decision (GO / NO-GO) | PENDING |
| Date | PENDING |
| Decided by | PENDING |
| Reasons | PENDING |
| If NO-GO: failed items, and the issue opened for the next candidate (research R3) | PENDING |
| If GO with changes: which provisional values in `shared/macos.ts`, FR-037 or SC-003 were revised | PENDING |

## 2. What was read before the evaluation (not measurements)

Read from source on 2026-12-25 without a Mac, recorded so the evaluation can check it has not changed. Details in [research.md](../research.md) R1.

| Subject | Source read | As read |
| --- | --- | --- |
| Tart licence | `cirruslabs/tart` at `8d593cdecdc9c3c77b3183acd072ff4caee45b4d`, file `LICENSE` | Functional Source License 1.1, ALv2 Future License; copyright OpenAI; permitted for any purpose other than a competing commercial product or service; converts to Apache-2.0 two years after each release |
| Softnet licence | `cirruslabs/softnet` HEAD `1736ab2…`, `LICENSE` | FSL-1.1-ALv2 |
| Guest agent licence | `cirruslabs/tart-guest-agent` HEAD `9feaf9a…`, `LICENSE` | FSL-1.1-ALv2 |
| Image templates licence | `cirruslabs/macos-image-templates` at `e3586db155306e699191a96a3bf367df38e6b010`, `LICENSE` | MIT (templates only; the images contain macOS) |
| Apple's terms for macOS guests; the limit on concurrent macOS guests | **Not read** — source not reachable | Assumed: permitted on Apple hardware; at most two at once. To be confirmed in G-03 and G-13 |

## 3. Measurements

| Id | Item | Threshold for GO | Measured | Status |
| --- | --- | --- | --- | --- |
| G-01 | Mac model, chip, memory, macOS version | Apple Silicon; macOS ≥ 14 | PENDING | PENDING |
| G-02 | Tart, Softnet, guest-agent versions; how installed | Recorded | PENDING | PENDING |
| G-03 | Licences read on the day (Tart, Softnet, guest agent, image, Apple), with sources; named person's statement that this use is permitted | Statement present | PENDING | PENDING |
| G-04 | Guest image chosen; guest macOS version and build; download size and time; exact preparation steps; files used for the fingerprint exist | Reproducible | PENDING | PENDING |
| G-05 | Disk: base image; one job's clone at start and after a build; free space before and after teardown; whether `TART_NO_AUTO_PRUNE=1` prevents all pruning | Returns to within 1 GB | PENDING | PENDING |
| G-06 | Memory and CPU: one guest idle and under the proof job while a Linux runner container is busy | Mac stays usable | PENDING | PENDING |
| G-07 | Startup ×5: clone → run → agent answers → runner online | Agent < 3 min, online < 5 min, all five | PENDING | PENDING |
| G-08 | Teardown after success, after stop mid-job, after `kill -9` of `tart run`, after sleep | Nothing left in `tart list`, `~/.tart/vms`, process list | PENDING | PENDING |
| G-09 | Delivery through `tart exec -i` standard input: intact; absent from `ps` (Mac and guest), logs, guest disk | Runner environment only | PENDING | PENDING |
| G-10 | Runner accepts the configuration from the environment variable and takes exactly one job | Proof workflow passes | PENDING | PENDING |
| G-11 | Isolation: mounts; clipboard; Mac listener via gateway; LAN device; Linux container; second guest; internet. If the Mac listener is reachable: result with the gateway block | Only the internet reachable | PENDING | PENDING |
| G-12 | Softnet with SUID under a LaunchAgent; error text when Softnet is missing | Works without `sudo` | PENDING | PENDING |
| G-13 | Second and third guest; exact error text at the limit | Recorded; matches the detector | PENDING | PENDING |
| G-14 | Detached `tart run` and a running `tart exec` command after the parent is killed | Recorded (either way) | PENDING | PENDING |
| G-15 | Raw output of the guest measurement; runner path; first eight bytes of the runner program; whether the VM name `running-man-rnr_…` is accepted | Matches `evaluateMacos` | PENDING | PENDING |
| G-16 | Sleep 1 min and 20 min with a guest idle and with a job running | Recorded (not a criterion) | PENDING | PENDING |

## 4. Prerequisites to document if GO

To be copied into `docs/macos-target.md` with the versions measured: PENDING.

## 5. Assumptions the evaluation contradicted

PENDING. (List each assumption of [research.md](../research.md) that turned out differently, and the issue or design change that followed.)
