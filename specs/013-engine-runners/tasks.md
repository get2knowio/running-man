# Tasks: Engine Runners

**Input**: [spec.md](./spec.md), [plan.md](./plan.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/)

**Nothing is done.** Every box is unchecked. Increment A writes no product code. Increments B and C are each gated on A's verdict for their method and on the launch-method seam (issue #59) being merged; whichever method A clears first is built first, sbx preferred (spec, D1).

Format: `[ID] [P?] [Story] Description`. **[P]** may run in parallel with its neighbours.

---

# Increment A — the proofs (no product code)

## Phase 1: Consent and preparation

- [ ] T001 [US1] Read "What this will install or change" of [evidence/proof-sbx-mac.md](./evidence/proof-sbx-mac.md) to the owner; record a yes or no per item C1–C9
- [ ] T002 [US1] Read "What this will install or change" of [evidence/proof-proxmox-lab.md](./evidence/proof-proxmox-lab.md) to the owner; record a yes or no per item N1–N7, H1–H3
- [ ] T003 [US1] The owner names a scratch private repository for the two real-job rows, or declines them (they stay pending, and the method is not cleared)

## Phase 2: The Mac

- [ ] T004 [US1] P-SBX-01: the owner's reading of Docker's terms — **gate**; if any answer is not "allowed", stop here and record the verdict
- [ ] T005 [US1] P-SBX-02 to P-SBX-07: install, sign-in, policy, diagnosis, unattended listing, the first sandbox measured
- [ ] T006 [US1] P-SBX-08 (and 08b): the channel, with a marker
- [ ] T007 [US1] P-SBX-09, P-SBX-10: a real job with `docker build` and `docker run`
- [ ] T008 [US1] P-SBX-11: the baseline, then what is reached
- [ ] T009 [US1] P-SBX-12, P-SBX-13, P-SBX-15: session survival, the marker search, sizes and times
- [ ] T010 [US1] P-SBX-16 (if agreed): sleep
- [ ] T011 [US1] P-SBX-17 and Cleanup; record that nothing named `rmproof-` remains
- [ ] T012 [US1] P-SBX-14, one week later

## Phase 3: The lab

- [ ] T013 [P] [US1] Part 0 (the owner): network, template, pool, user, roles, token; P-PVE-01, P-PVE-02
- [ ] T014 [US1] P-PVE-03 to P-PVE-06: reach and trust from the guest; privileges read back; forbidden calls refused
- [ ] T015 [US1] P-PVE-07 to P-PVE-09, P-PVE-12: clone, start, measure inside, destroy — three times, timed
- [ ] T016 [US1] P-PVE-10: the channel, with a marker, at three sizes
- [ ] T017 [US1] P-PVE-13 (the owner, on the node): the marker search — **gate with no fallback**
- [ ] T018 [US1] P-PVE-11: a real job
- [ ] T019 [US1] P-PVE-14 (both passes if the owner adds rules), P-PVE-15, P-PVE-16
- [ ] T020 [US1] Cleanup, both halves; P-PVE-17

## Phase 4: Verdict

- [ ] T021 [US1] Fill both Verdict tables; `bun scripts/scan-evidence.ts specs/*/evidence`
- [ ] T022 [US1] Correct research.md (each UNVERIFIED becomes CONFIRMED with the row, or the fallback is taken), the two method contracts, and the spec's Decisions, wherever a row differed from what was read
- [ ] T023 [US1] Reconcile [contracts/launch-method.md](./contracts/launch-method.md) §1 with the seam as merged for issue #59; list what is missing
- [ ] T024 [US1] The owner confirms or changes decisions D1 to D15; record each in the spec's Clarifications in their words

**Checkpoint**: a recorded verdict per method. Nothing below starts without it.

---

# Increment B — the first method (sbx, if cleared)

## Phase 5: Shared foundation (blocks both methods)

- [ ] T025 Anything of [contracts/launch-method.md](./contracts/launch-method.md) §1 that the seam lacks (T023), added to the seam with its tests
- [ ] T026 [P] `shared/offerings.ts`: `kind`; the three known offerings; `labelsOf` for the engine kind; the three reserved labels; the `-engine` suffix refused; table tests of §4, including "the container offerings' labels are byte for byte what they were"
- [ ] T027 [P] `shared/separation.ts` and its tests: findings, the baseline rule, the sentences for `check` and the dashboard
- [ ] T028 [P] `shared/reasons.ts`: the hold codes with one sentence and one fix each; `shared/scrub.ts`: a hypervisor token's pattern, with tests
- [ ] T029 `worker/engine-config.ts`: the method files, mode `0600`; a secret read from a prompt without echo or from standard input, never from an argument; `remove` (009) deletes them
- [ ] T030 `worker/methods/probe.ts`: the in-instance measurements of [contracts/launch-method.md](./contracts/launch-method.md) §5 behind a small "run this inside" interface each method implements
- [ ] T031 Server: no launch for a held offering; `label_collision`; a job waiting on a held offering listed with the hold; the measurements through `redactMeasured`; a test that the server's set of outgoing destinations did not grow
- [ ] T032 Snapshot and operator API delta ([contracts/operator-api.md](./contracts/operator-api.md)); label refusals on host and pairing routes
- [ ] T033 Dashboard: the offering line, findings, outgoing, hold; frontend tests

## Phase 6: User Stories 2–7 for `sbx-sandbox`

- [ ] T034 [US2] `worker/methods/sbx.ts`: check, launch, observe, remove, list, sweep exactly as [contracts/sbx-method.md](./contracts/sbx-method.md); tests against the transcripts recorded in increment A; a test that no argv of any call contains the configuration
- [ ] T035 [US2] The channel as P-SBX-08 settled it; the fixed launcher as a constant with a test of its bytes
- [ ] T036 [US3] Probes for sbx; `engine_is_hosts`, `host_mounts`, `sep.*`, `egress`; the listener of D15 if the proof showed a baseline refusal
- [ ] T037 [US3] The allow list: default, per-sandbox rules, `engine allow`; never `localhost`, a private range or `*`
- [ ] T038 [US4] Ownership and sweep by record; start, wake and contact-restored; "interrupted" on wake; tests with a person's own sandboxes present and untouched
- [ ] T039 [US5] Every hold of [contracts/launch-method.md](./contracts/launch-method.md) §6 that applies to sbx, produced in a test, with its lifting
- [ ] T040 [US6] The engine maximum (default 0), under the host maximum; `check`'s reservation and its warning
- [ ] T041 [US7] `engine sbx enable`, `engine disable sbx`; the setup's one line; `check` and `status` output (FR-040)
- [ ] T042 [US2] The worker's self-update waits for an sbx job, unless the proof showed a job survives (D14)
- [ ] T043 [P] Documents: the operator guide's chapter (labels and `runs-on`, the allow list and what does not work, sizes, sleep), the runner template's Dockerfile, SECURITY.md "Engine runners"; `tests/integration/docs.test.ts` rows for them
- [ ] T044 [US8] `evidence/acceptance-report-b.md` written with every live row pending; then the live run on the Mac ([quickstart.md](./quickstart.md) D)

---

# Increment C — the second method (Proxmox, if cleared)

## Phase 7

- [ ] T045 [US2] `worker/methods/proxmox-client.ts`: the thirteen requests of [contracts/proxmox-method.md](./contracts/proxmox-method.md) §3 and no other; a pinned authority or fingerprint with no way to skip verification; bounded bodies; tests against an in-memory node that checks privileges by path as the source read does
- [ ] T046 [US2] `worker/methods/proxmox.ts`: the sequences of §4; machine first, claim second (S16); the guest process id in the journal; re-attachment after a worker restart
- [ ] T047 [US3] Probes through the guest agent; `sep.hypervisor`; `clone`; `egress = not_limited` said in those words
- [ ] T048 [US4] Ownership: pool, range, name and record together; sweep; a second worker's machines and a foreign member left alone; removal retried with a growing delay
- [ ] T049 [US5] Holds for Proxmox: unreachable, refused, certificate changed, token too wide (by `GET /access/permissions`, per version), template missing, no free id, inner engine missing
- [ ] T050 [US7] `engine proxmox enable` and `disable`; the token never echoed, argued, logged or reported; `check` output
- [ ] T051 [P] Documents: the node preparation, the template script (operator-run), the two scripts' exact content, the privilege table by version, what the token can and cannot do; SECURITY.md
- [ ] T052 [US8] `evidence/acceptance-report-c.md` with every live row pending; then the live run on the lab

---

# Increment D — polish

## Phase 8

- [ ] T053 [P] `check` shows the template's age and the runner version measured inside, and warns against GitHub's minimum
- [ ] T054 [P] The redacted pool export carries the engine fields; a scan test
- [ ] T055 [P] The first job's workflow change, written as guidance for its repository's owner: `runs-on`, and the x64 conditions of the spec
- [ ] T056 Grep: no inline deferred-work marker in anything this feature added; file the issues below
- [ ] T057 Move the pointer in `CLAUDE.md` and `.specify/feature.json` when implementation of B starts (not before)

---

## Deferred work (to be filed as GitHub issues, never as inline notes)

From [research.md](./research.md) R9:

1. An outgoing allow list for the Proxmox method.
2. Extra labels on engine runners.
3. Linux guests by Tart as a third method for a Mac, if sbx is ruled out.
4. A throwaway machine by the host's own KVM for bare-metal Linux, if sbx is ruled out.
5. Image caching between jobs.
6. Per-job processor and memory by label.
7. Public repositories on this kind (with issue #26): the items of plan.md "Towards untrusted code".
8. More than one Proxmox node per host; clusters.
9. Credential patterns of further hypervisors in the redaction guard.

## Dependencies

- T004 gates T005–T012. T017 gates increment C whatever else passed.
- T021–T024 gate everything after.
- T025–T033 block both methods. Increment C needs none of T034–T044.
- The seam (issue #59) must be merged before T025.

## Notes

- A method is "built" only with its acceptance report; a report cannot read accepted with a required live row pending (FR-044).
- No task here installs `sbx`, signs in to Docker, or prepares anything at a hypervisor as part of the product: those are the operator's, in the guides.
