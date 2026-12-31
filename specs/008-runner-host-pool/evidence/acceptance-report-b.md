# Acceptance Report B: The Built-in Local Host (increment B)

> **Summary: NOT APPLICABLE — NOT IMPLEMENTED, NOT ACCEPTED.** The owner retired increment B on 2026-12-31 (section 0, issue #147): the built-in local host will not be built, so no row below will be run. Written with the design on 2026-12-26 and kept as its record. No automated check for this increment exists and no acceptance run was carried out; every row below still reads **LIVE VALIDATION PENDING** or `PENDING` as it was written, and none is a result.

Status values and row classes as in [acceptance-report-a.md](./acceptance-report-a.md).

## 0. Owner decisions (must be recorded before anything is built)

| # | Decision | Recorded answer | Date |
| --- | --- | --- | --- |
| 1 | The hard rule's new wording (a separate built-in worker, not the server process, has engine access) | **Not this wording.** The rule now reads "The server never talks to a container engine or a hypervisor. Only workers run containers or virtual machines." No built-in worker has engine access (#153) | 2026-12-31 |
| 2 | Linux x64 runners beside Linux ARM64 | Settled by building it: a host offers what it measures, and Linux x64 hosts have been served since 0.6.0 (increment A). No separate answer was recorded | — |
| 3 | Jobs on the machine that holds the GitHub credentials, under the stated conditions | **No.** Jobs never run on the machine that holds the GitHub credentials; workers are always separate paired hosts. The design of the built-in local host is retired (#147) | 2026-12-31 |

**Result: increment B is not applicable.** Nothing below is to be built or run.

## 1. What was tested

| Item | Value |
| --- | --- |
| Date(s) of the run | PENDING |
| Carried out by | PENDING |
| Release tag; server version from `/health`; worker versions | PENDING |
| Deployment form (standalone Compose / other) and how the local-host part was turned on | PENDING |
| Server machine: operating system, architecture **as the built-in worker measured it**, processors, memory | PENDING |
| Nested engine: image and digest, version, what its `info` reports (rootless or not, control-group version) | PENDING |
| Engine access as the worker measured it | PENDING |
| Paired Mac: model, macOS, container engine | PENDING |
| Runner limits and maximum set | PENDING |
| Whether the identity header is protected by a shared secret | PENDING |

## 2. Live checks

| Id | Check | Expected | Actual | Job link (redacted) | Class | Status | Spec |
| --- | --- | --- | --- | --- | --- | --- | --- |
| B-01 | With the deployment's local-host part running and not enabled, open the dashboard | "Offered, not enabled" with measured architecture, engine, processors, memory; nothing started | | | Required | **LIVE VALIDATION PENDING** | US6.2, FR-049 |
| B-02 | Enable; confirm the notice | Paired with no command copied, in under 2 minutes; starts nothing until reconciled; both hosts in the pool | | | Required | **LIVE VALIDATION PENDING** | US6.3–4, US10.1, SC-014 |
| B-03 | A job naming the local host's label that prints `uname -m` | Runs on the local host; prints the architecture the host measured | | | Required | **LIVE VALIDATION PENDING** | US10.2, SC-015 |
| B-04 | A job naming the Mac's label | Runs on the Mac | | | Required | **LIVE VALIDATION PENDING** | US10.2 |
| B-05 | One job for each, queued together | Run at once, one on each | | | Required | **LIVE VALIDATION PENDING** | US10.3, SC-015 |
| B-06 | Drain the local host; then resume it and drain the Mac | The other host keeps serving each time | | | Required | **LIVE VALIDATION PENDING** | US10.4 |
| B-07 | A job on the local host reads its own processor, memory and process ceilings; another tries to exceed its memory | The ceilings equal the limits set; the over-user is ended, the server and the other runner are unaffected | | | Required | **LIVE VALIDATION PENDING** | US8.3, SC-018 |
| B-08 | Compare the resources shown with the machine and with the ceiling placed on the engine's container | The dashboard shows the smaller; the ceiling is reported | | | Finding | **LIVE VALIDATION PENDING** | US8.1, FR-053, research R5 |
| B-09 | Set a maximum the rule does not carry | Refused, with the figures | | | Required | **LIVE VALIDATION PENDING** | US8.2, SC-019 |
| B-10 | A job on the local host looks for an engine socket and tries the engine's addresses on the usual ports | No socket; no answer | | | Required | **LIVE VALIDATION PENDING** | US7, US10.7, SC-016 |
| B-11 | A job tries the server's internal address and port | No answer | | | Required | **LIVE VALIDATION PENDING** | US7, SC-016 |
| B-12 | A job lists its mounts and environment and looks for the server's data, the application secret and the App's key | No mount; none of them present | | | Required | **LIVE VALIDATION PENDING** | US10.7, SC-016 |
| B-13 | A job tries the machine's private addresses, another application on the machine, and the metadata address | No answer; public internet still reachable | | | Required | **LIVE VALIDATION PENDING** | FR-057 |
| B-14 | Restart the nested engine; repeat B-10, B-11, B-13; compare with the worker's own findings | Same results; the worker re-measured after the restart and its findings agree with the job's | | | Finding (the mechanism) + Required (the result) | **LIVE VALIDATION PENDING** | FR-058, research R5 |
| B-15 | Read the runner-to-runner finding; start two runners and try from one to the other | The dashboard's finding matches; a warning is shown if they can | | | Finding | **LIVE VALIDATION PENDING** | FR-059 |
| B-16 | With a job on each host, restart the server's service only | The Mac's job is untouched; the local job continues and finishes; both hosts reconcile first | | | Required | **LIVE VALIDATION PENDING** | US9.3, US10.5, SC-021 |
| B-17 | With a job on each host, restart the whole deployment | The Mac's job is untouched; the local job is shown as interrupted (engine restarted), not resubmitted, its registration removed | | | Required | **LIVE VALIDATION PENDING** | US9.4–5, SC-021 |
| B-18 | Disable the local host | GitHub lists none of its registrations; the engine holds no container, network or image the worker made; the old credential is refused; the dashboard reads "offered, not enabled" and says what remains in the deployment | | | Required | **LIVE VALIDATION PENDING** | US6.6, US10.6, SC-020 |
| B-19 | Without enabling, present the enrolment secret by hand; then with a built-in host present | No credential either time; the attempts are recorded | | | Required | **LIVE VALIDATION PENDING** | US6.5, SC-023 |
| B-20 | Break the boundary on purpose (remove the engine's rules), ask for a measurement | The local host is held with the finding; nothing starts there; the Mac keeps serving | | | Required | **LIVE VALIDATION PENDING** | US7.3, SC-017 |
| B-21 | Export redacted evidence; run the credential scan | No credential, no enrolment secret | | | Required | **LIVE VALIDATION PENDING** | US10.8, SC-022 |

## 3. The Hola gate (the recipe stays "unconfirmed" until every row passes)

Run on a real Hola host. Questions are those of [research.md](../research.md) R1.

| Id | Question | Expected from what was read | Actual | Class | Status |
| --- | --- | --- | --- | --- | --- |
| H-01 | Does a declared, consented privileged engine service start, and can it run a container? | Yes | | Required for the recipe | **LIVE VALIDATION PENDING** |
| H-02 | Can a second, unprivileged service reach that engine through a socket in a directory under the application's data shared by the two? | Yes | | Required for the recipe | **LIVE VALIDATION PENDING** |
| H-03 | Can the worker service reach the server by its service name without passing the reverse proxy? | Yes | | Required for the recipe | **LIVE VALIDATION PENDING** |
| H-04 | Are the engine service's packet-filter rules accepted and effective there (B-10, B-11, B-13 repeated)? | Unknown | | Required for the recipe | **LIVE VALIDATION PENDING** |
| H-05 | Are processor, memory and process ceilings on a service accepted and enforced? | Not refused by the validator; otherwise unknown | | Finding | **LIVE VALIDATION PENDING** |
| H-06 | Is an optional group that carries a privileged service consented to at install, and what does changing it afterwards do? | Consent per service at install | | Finding | **LIVE VALIDATION PENDING** |
| H-07 | Which actions restart the whole application (upgrade, restart, rollback, restore)? | Unknown | | Finding | **LIVE VALIDATION PENDING** |
| H-08 | Is the engine's storage under the application's data backed up, and can it be excluded? | Excludable by declaration | | Finding | **LIVE VALIDATION PENDING** |

## 4. Simulated checks

| Id | Sequence | Suite | Status |
| --- | --- | --- | --- |
| SB-01 | The steps of User Story 10 in order, against stand-ins | `tests/integration/local-acceptance.test.ts` | PENDING (not implemented) |
| SB-02 | Enrolment: every refusal; the credential exactly once | `tests/integration/local-host.test.ts` | PENDING (not implemented) |
| SB-03 | Boundary findings to holds; fail closed | `shared/boundary.test.ts`, `src/core/boundary.test.ts` | PENDING (not implemented) |
| SB-04 | The Compose invariants | `tests/integration/compose.test.ts` | PENDING (not implemented) |
| SB-05 | The fixed command list: no mount, no privilege, limits present | `worker/docker.test.ts` | PENDING (not implemented) |

## 5. Findings and corrections

(None yet.)
