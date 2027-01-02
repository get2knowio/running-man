# Tasks: Engine Runners

**Input**: [spec.md](./spec.md), [plan.md](./plan.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/)

**Nothing is done.** Every box is unchecked. Increment A writes no product code. Increments B and C are each gated on A's verdict for their method and on the launch-method seam (issue #59) being merged; whichever method A clears first is built first, sbx preferred (spec, D1).

Format: `[ID] [P?] [Story] Description`. **[P]** may run in parallel with its neighbours.

---

# Increment A — the proofs (no product code)

A box is ticked here only for work this project did or saw. **The Mac rows were run by another session and reported to us by the owner: they are marked "reported", not ticked.**

## Phase 1: Consent and preparation

- [ ] T001 [US1] The owner's yes or no per item C1–C9 of [evidence/proof-sbx-mac.md](./evidence/proof-sbx-mac.md) — *reported done on 2026-12-29 (the run took place); the per-item answers were not passed on* — **Reconciled 2026-12-31:** the per-item answers: #155
- [ ] T002 [US1] Read "What this will install or change" of [evidence/proof-proxmox-lab.md](./evidence/proof-proxmox-lab.md) to the owner; record a yes or no per item N1–N7, H1–H3 — **Reconciled 2026-12-31:** #138
- [ ] T003 [US1] A scratch private repository for the real-job rows — *reported: `<owner-1>/<repo-1>` for the Mac; the lab's still to be named* — **Reconciled 2026-12-31:** the Mac's: #137; the lab's: #138

## Phase 2: The Mac — reported by the operator, not verified by us

- [ ] T004 [US1] P-SBX-01 — *reported passed, **conditionally**: "for now", until there are paying customers* — **Reconciled 2026-12-31:** reported by the operator, not verified by us; left unticked until the live run: #137
- [ ] T005 [US1] P-SBX-02 to P-SBX-07 — *reported passed or recorded* — **Reconciled 2026-12-31:** reported by the operator, not verified by us; left unticked until the live run: #137
- [ ] T006 [US1] P-SBX-08 — *reported passed; 08b not needed* — **Reconciled 2026-12-31:** reported by the operator, not verified by us; left unticked until the live run: #137
- [ ] T007 [US1] P-SBX-09, P-SBX-10 — *reported passed, on the second registration and second run* — **Reconciled 2026-12-31:** reported by the operator, not verified by us; left unticked until the live run: #137
- [ ] T008 [US1] P-SBX-11 — *reported passed by data; connecting proves nothing* — **Reconciled 2026-12-31:** reported by the operator, not verified by us; left unticked until the live run: #137
- [ ] T009 [US1] P-SBX-12, P-SBX-13, P-SBX-15 — *reported* — **Reconciled 2026-12-31:** reported by the operator, not verified by us; left unticked until the live run: #137
- [x] T010 [US1] P-SBX-16: sleep — **blocked**: the owner does not want the Mac put to sleep — **Reconciled 2026-12-31:** closed as **not applicable by the owner's choice** — no sleep test will be run; nothing was measured and nothing is claimed (#157)
- [ ] T011 [US1] P-SBX-17 and Cleanup — *reported passed* — **Reconciled 2026-12-31:** reported by the operator, not verified by us; left unticked until the live run: #137
- [ ] T012 [US1] P-SBX-14 — **pending**: read on or after 2027-01-05 — **Reconciled 2026-12-31:** #137
- [x] T012a [US1] The owner's yes or no to C10 (agent forwarding turned off for the installation, the daemon restarted) — **Reconciled 2026-12-31:** #155 — **Done 2027-01-01:** the owner's yes; the owner turned forwarding off for the installation on the Mac and restarted the tool (reported, not observed by this project; spec, Clarifications, session 2027-01-01)
- [ ] T012b [US1] **P-SBX-18 (gate)**: the SSH agent, four cases — **Reconciled 2026-12-31:** reported by the operator for the rows the proof file records as reported; the live run and the corrections: #137
- [ ] T012c [US1] **P-SBX-19 (gate)**: stored credentials and the placeholder — **Reconciled 2026-12-31:** reported by the operator for the rows the proof file records as reported; the live run and the corrections: #137
- [ ] T012d [US1] P-SBX-20, P-SBX-21, P-SBX-22: no folder; wildcards and the blocked-connection log's fields; a saved template — **Reconciled 2026-12-31:** reported by the operator for the rows the proof file records as reported; the live run and the corrections: #137
- [ ] T012e [US1] **P-SBX-23 (gate)**: the probe by data, by hand, exactly as [contracts/launch-method.md](./contracts/launch-method.md) §5.2 — **Reconciled 2026-12-31:** reported by the operator for the rows the proof file records as reported; the live run and the corrections: #137
- [ ] T012f [US1] Record T012b–e in the proof file; correct [contracts/sbx-method.md](./contracts/sbx-method.md) at each ◇; scan the evidence — **Reconciled 2026-12-31:** reported by the operator for the rows the proof file records as reported; the live run and the corrections: #137

## Phase 3: The lab

- [ ] T013 [P] [US1] Part 0 (the owner): network, template, pool, user, roles, token; P-PVE-01, P-PVE-02 — **Reconciled 2026-12-31:** the lab proofs: #138
- [ ] T014 [US1] P-PVE-03 to P-PVE-06: reach and trust from the guest; privileges read back; forbidden calls refused — **Reconciled 2026-12-31:** the lab proofs: #138
- [ ] T015 [US1] P-PVE-07 to P-PVE-09, P-PVE-12: clone, start, measure inside, destroy — three times, timed — **Reconciled 2026-12-31:** the lab proofs: #138
- [ ] T016 [US1] P-PVE-10: the channel, with a marker, at three sizes — **Reconciled 2026-12-31:** the lab proofs: #138
- [ ] T017 [US1] P-PVE-13 (the owner, on the node): the marker search — **gate with no fallback** — **Reconciled 2026-12-31:** the lab proofs: #138
- [ ] T018 [US1] P-PVE-11: a real job — **Reconciled 2026-12-31:** the lab proofs: #138
- [ ] T019 [US1] P-PVE-14 (both passes if the owner adds rules), P-PVE-15, P-PVE-16 — **Reconciled 2026-12-31:** the lab proofs: #138
- [ ] T020 [US1] Cleanup, both halves; P-PVE-17 — **Reconciled 2026-12-31:** the lab proofs: #138

## Phase 4: Verdict

- [ ] T021 [US1] The lab's Verdict table; `bun scripts/scan-evidence.ts specs/*/evidence` — *the Mac's is filled, as reported* — **Reconciled 2026-12-31:** the lab's table: #138
- [X] T022 [US1] research.md, the sbx contract and the spec's Decisions corrected for the Mac report (research.md R11; this revision) — *the lab's half remains*
- [X] T023 [US1] [contracts/launch-method.md](./contracts/launch-method.md) reconciled with the seam on `claude/macos-jobs` (§1a)
- [x] T024 [US1] The owner confirms or changes decisions D1 to D21; record each in the spec's Clarifications in their words — **Reconciled 2026-12-31:** #155 — **Done 2027-01-01:** reviewed one at a time and recorded (spec, Clarifications, session 2027-01-01). Changed: D4 (the label is `linux-sandbox`, per host `<host label>-sandbox`) and D11 (the default allow list also has Docker Hub and package registries). Not asked, held until the hypervisor kind is built: D5, D6, D7

**Checkpoint for B**: T012a–f done with the three gates passed, and the seam merged. Nothing of B's Phase 6 is merged before that; Phase 5 may be written meanwhile.

---

# Increment B — `sbx-sandbox` on the Mac

Files are named against the seam as it is on `claude/macos-jobs` (`worker/method.ts`, `worker/methods/`). Every task carries its tests. No task reads an outcome from an exit code. Recorded transcripts used as fixtures come from T012b–f and from the acceptance run, scrubbed.

## Phase 5: What the seam and the server need first

> **Built on 2026-12-30 against a scripted stand-in for `sbx`; nothing here was run against a real one.** T025–T046 are ticked as *built and tested by the automated suite*; T047 is written but not run. After the operator reported rows P-SBX-18 to 23 from the Mac (the second round in [evidence/proof-sbx-mac.md](./evidence/proof-sbx-mac.md): reported, not verified by us), the build was changed the same day to the shapes reported, and T042 was built. Where the build differs from a task's words, it is said here, and [contracts/launch-method.md](./contracts/launch-method.md) §1a is the corrected account of the seam:
>
> - T025: the hold and the measurements travel in `Offered.evidence` as text keys (`shared/separation.ts`), not as new members of `Offered`; the server's limit on evidence keys rose from 20 to 32.
> - T027: a kind that must be asked for reports a maximum of 0 through `MethodContext.offeringMax`; the range of `limit --offering` is 0 to 8, and `--clear` removes it.
> - T032: `unset` and `cwd` were added to the shared process runner (`worker/exec.ts`), additively, instead of a second runner.
> - T034, second round: settings are read with `--json` (`value`); the stored credentials from the reported object, and anything stored at all holds; `SBX_SSH_AGENT_SOCK` in the worker's environment holds.
> - T034: the worker does **not** start the daemon (changed after the security review: a daemon it started would carry the worker's environment). A stopped daemon is the hold `engine_daemon_down`, with `sbx daemon start` for the operator. No setting is ever written.
> - T036, second round: the default sandbox has **no folder** (`create` with no path, then `run -d --name`), and `ready` reads its mounts from inside before anything else; the default allow list was three names and two patterns, and is now four names, one pattern and one storage name (below).
> - Second review (same day): the agent's socket is searched on every filesystem; a value never sent is not "did not arrive", and the neighbour has a control of its own; a sandbox is gone only on two listings a pause apart and a runner ended only on two reads; an unknown key in the credentials list holds; any policy rule that is not `default-deny-all` or this host's own holds, at check and launch; a template is used only with the runner it was saved with; no pattern for log storage on any list; `release-assets.githubusercontent.com` on the default list by the owner's decision.
> - T036: without a template, `ready` also downloads the Actions runner in the sandbox and verifies its SHA-256 (the conservative variant for P-SBX-22). The version and digest are given by the operator: this release names none, because the runner's release could not be read where this was built. The runner is fetched while the sandbox may reach only `github.com` and `release-assets.githubusercontent.com`, and the rest of the list is applied afterwards; `objects.githubusercontent.com` is on no list (if GitHub serves the archive from it, the launch fails and `engine blocked` names it).
> - T038: the sweep removes probe sandboxes and unused folders only; a runner's sandbox is listed and left to the server's reconciliation. A test's sandbox or folder younger than five minutes is left (a `check` run by hand in another process may be making it), and no folder is deleted unless the list of sandboxes was read after any removal.
> - T040: the probes run in `measure` with `purpose: "check"`, not in `isolation`.
> - T045: the reserve is printed (`max × memory`); it is not compared with the host's memory (no three-quarters warning). Deferred with S11.
> - The mark in a sandbox's name is the first 8 hexadecimal digits of the SHA-256 of the host id.
> - T047's report is [evidence/acceptance-sbx-mac.md](./evidence/acceptance-sbx-mac.md): 57 rows, and before them 37 rows of "shapes the build assumes" (S-01…S-37: every output and flag of `sbx` the build relies on without having seen it), every one **LIVE VALIDATION PENDING**.
>
> **What was reported decides the defaults; what is measured decides whether a job runs.** P-SBX-18 and P-SBX-19 stay gates measured on the host at every check (held until true), reported passed or not; P-SBX-23 is the check itself (a control failing ⇒ held, findings "not measured"). P-SBX-20, 21 and 22, reported passed, are now the defaults (`folder: "none"`, `wildcards: "all"`, and a template once `engine sbx template` has saved one), each with its earlier variant as a switch — and each backed by a measurement that does not rest on the report: the mounts read from inside every sandbox, a name on no list seen not to answer, the runner's machine code read in the sandbox.

- [x] T025 **Held offerings (S3).** `worker/method.ts`: `Offered` gains optional `hold: {code, detail}` and `measured` (the object of [data-model.md](./data-model.md), at most 2 KB). `worker/main.ts`/the report path: a held offering is reported with its evidence, not dropped. Server: `host_offerings.measured` stores it through `redactMeasured`; `start` is never sent for a held offering; a job waiting on one is listed with the hold. Tests: a method returning a held offering; an older worker's report unchanged
- [x] T026 **`judge()` by method.** `src/core/offerings.ts`: for an offering whose method is not `docker-container`, the verdict comes from `measured` — native architecture by `uname` and `runner_elf`, `engine_is_hosts = no`, `host_mounts = none`, `host_agent = not_reachable`, `sep.how = by_data` where the method requires it, no `hold`. Container offerings: byte for byte as now, with a test that says so. `usesEngine()` stays false for the new methods
- [x] T027 **A maximum per offering (S14).** `worker/limits.ts` and `worker/main.ts`: `limit --offering <key> [<0-8>]`, stored beside the host maximum; default **0** for any offering whose method is not `docker-container`. `MethodContext.maxRunners()` gains the offering; the host maximum still bounds the sum. Tests: default 0 means the offering is reported with `max: 0` and never placed
- [x] T028 [P] `shared/offerings.ts`: `linux/arm64/sbx-sandbox` in `KNOWN_OFFERINGS` with labels `linux-sandbox`, `ARM64`, `sbx-sandbox` (x64 and Proxmox rows are **not** added in B); `labelsOf` and `hostOnlyLabels` for the engine kind per [contracts/launch-method.md](./contracts/launch-method.md) §4 (no `linux`, no host label, no extra labels; `<label>-sandbox`); `linux-sandbox` and `sbx-sandbox` reserved; the `-sandbox` suffix refused; `confusable()` still empty for all known rows; table tests
- [x] T029 [P] `shared/separation.ts`: the findings, the rule "control failed ⇒ everything not measured", the sentences for `check` and the dashboard, `sep.how`; tests for every row of the §5.2 table
- [x] T030 [P] `shared/reasons.ts`: the hold codes of [contracts/launch-method.md](./contracts/launch-method.md) §6 that sbx can produce, one sentence and one fix each
- [x] T031 Server and dashboard: the offering line, the findings (with "not measured" for the network), outgoing and `egress_blocked` with the missing-log sentence, the hold; "the launcher ended" in place of an exit status for engine runners (FR-049); `label_collision`; operator API delta; frontend tests; a test that the server's outgoing destinations did not grow

## Phase 6: The method

- [x] T032 `worker/methods/sbx-env.ts`: a `CommandRunner` wrapper that runs `sbxPath` only, with `SSH_AUTH_SOCK`, `GH_TOKEN`, `GITHUB_TOKEN`, `DOCKER_*`, `SBX_*` absent from the child's environment, `--no-input`, a time limit. Test with a fake `sbx` that prints its environment and argv
- [x] T033 `worker/engine-config.ts`: `engine-sbx.json` (mode `0600`): `sbxPath`, sizes, template name, extra allowed names. `engine sbx enable`: resolves `sbx` in the operator's shell to an absolute path and records that path as the shell gave it (not where its links lead today); ownership and mode of what it leads to are checked at every check and launch; installs nothing, signs in to nothing, changes no setting; makes `engine-sbx/` `0700`. `engine disable sbx`. `remove` (009) deletes all of it
- [x] T034 `worker/methods/sbx-check.ts`: the commands of [contracts/sbx-method.md](./contracts/sbx-method.md) §3 in that order, each mapped to its hold; parsers for the JSON of `version`, `diagnose`, `ls`, `policy ls`, `settings get`, `secret ls --global`, `template ls`, bounded and tolerant of unknown fields. Tests: one fixture per hold, including forwarding **on** and a global secret present
- [x] T035 `worker/methods/sbx-folder.ts`: make, verify and remove the runner's folder exactly as §5 step 1 and §7. Tests: exists already; not empty; a symbolic link in place of `ws`; a parent writable by group; removal that meets a symbolic link pointing outside, and a file on another filesystem — nothing outside `engine-sbx/` is ever touched
- [x] T036 `worker/methods/sbx.ts`, `ready`: folder, `run -d` with exactly the argv of §5 step 2 (asserted in a test, flag by flag, with no `-e`, mount or port), the scoped allow rules; on any failure §7; honours `stopped` and `deadline`. `place`: refuses at the offering's maximum
- [x] T037 `worker/methods/sbx.ts`, `run`: `exec -i` with the configuration on standard input and the fixed launcher as a constant; a test of the launcher's bytes; a test that the configuration is in no argv and no child environment of any call in a whole launch; `neverStarted` only for the tool's own failures (125, 127); then runner-ended confirmed by the process check; then blocked connections read; then §7
- [x] T038 `worker/methods/sbx.ts`, `list`, `leftovers`, `wait`, `job`, `remove`, `removeInstance`, `sweep`: by name and mark only; tests with a person's own sandboxes and folders present and untouched, a sandbox with our mark and no record, a folder with no sandbox; never `--all`, `prune` or `reset` (asserted over every argv the method can produce)
- [x] T039 `worker/methods/probe-listener.ts`: the listener of [contracts/launch-method.md](./contracts/launch-method.md) §5.2. Tests: binds only loopback and the host's own address; closes after its window and on abort; reads at most 256 bytes; writes nothing; says "did not arrive" only while open and with no connection turned away (the sixty-fifth is, and from then on it says it cannot tell); nothing read appears in any log
- [x] T040 `worker/methods/sbx-probe.ts`, called from `isolation(measurement)`: two probe sandboxes, tests N1–N6 and C1–C2, the agent-socket and mounts checks, the inner engine build and run; removal in every outcome. Tests from fixtures: control fails ⇒ `separation_not_measured`; a nonce arrives ⇒ `separation_failed`; a socket found ⇒ `host_agent_reachable`
- [x] T041 `measure({purpose: "launch"})`: no probe; re-reads the version, forwarding, the socket path and global secrets; a change since the check refuses the launch with the hold
- [x] T042 `engine sbx template`: §4, as built — the runner's version defaults to the one reported to work (2.339.1) and its SHA-256 is **given by the operator** (no release pins one: deferred item 15); the digest is verified inside before unpacking; both download rules are taken away and verified, the sandbox is stopped and seen stopped, `template save`, the template seen listed, the sandbox removed whatever happened. `--remove` removes the template, with `--force`, and no other image (since the second live run, 2027-01-01: the other image is the tool's own cache). Not built: the warning in `check` when the template's runner is older than GitHub requires (deferred item 15)
- [x] T043 The allow list: the constant of §9; `engine allow <name>`, `engine allow --list`, `engine blocked`; refusal of `localhost`, private ranges, `*` and bare IP addresses; blocked names kept for 20 jobs on the machine and classified into the three kinds — a test that a name of a job's choosing reaches the server only as `other:<n>`
- [x] T044 `worker/methods/index.ts`: `sbxSandbox` added to `METHODS`; offered only on `darwin`/`arm64` in B (`runs()` false elsewhere); `offerings()` returns the offering held with `engine_tool_missing` only when `engine-sbx.json` exists — a Mac that never ran `enable` reports nothing
- [x] T045 `check` and `status` output for the offering (FR-040): ready or held with the fix; versions; every measurement with what was seen; the reservation `max × 4 GiB` and the three-quarters warning; the count of allowed names; the blocked kinds
- [x] T046 [P] Documents: the guide's chapter — **opening with the standing constraint on Docker's terms and the date of the reading** — then preparation (including turning agent forwarding off and what that costs), labels and `runs-on`, the allow list and "a job that passes with no log", what is not measured, sizes, sleep and sign-in as open; SECURITY.md "Engine runners" with F1–F7; `tests/integration/docs.test.ts` rows for each
- [ ] T047 [US8] `evidence/acceptance-report-b.md` with every live row pending; then the live run on the Mac ([quickstart.md](./quickstart.md) D), adding: a job across a worker restart; two jobs at once; a job with a host deliberately blocked; forwarding turned on mid-way and the hold seen — **Reconciled 2026-12-31:** the live run: #137

**Order**: T025–T031 in any order, T028–T030 in parallel; then T032, T033 → T034, T035 → T036 → T037 → T038; T039 → T040 → T041; T042–T045 after T037; T046 alongside; T047 last.

---

# Increment C — the second method (Proxmox, if cleared)

## Phase 7

- [ ] T048 [US2] `worker/methods/proxmox-client.ts`: the thirteen requests of [contracts/proxmox-method.md](./contracts/proxmox-method.md) §3 and no other; a pinned authority or fingerprint with no way to skip verification; bounded bodies; tests against an in-memory node that checks privileges by path as the source read does — **Reconciled 2026-12-31:** not built — the hypervisor method: #149
- [ ] T049 [US2] `worker/methods/proxmox.ts`: the sequences of §4; machine first, claim second (S16); the guest process id kept where the seam allows (the machine's own description, not the journal: the seam keeps a method's notes out of it); re-attachment after a worker restart — **Reconciled 2026-12-31:** not built — the hypervisor method: #149
- [ ] T050 [US3] Probes through the guest agent; `sep.hypervisor`; `clone`; `egress = not_limited` said in those words — **Reconciled 2026-12-31:** not built — the hypervisor method: #149
- [ ] T051 [US4] Ownership: pool, range, name and record together; sweep; a second worker's machines and a foreign member left alone; removal retried with a growing delay — **Reconciled 2026-12-31:** not built — the hypervisor method: #149
- [ ] T052 [US5] Holds for Proxmox: unreachable, refused, certificate changed, token too wide (by `GET /access/permissions`, per version), template missing, no free id, inner engine missing — **Reconciled 2026-12-31:** not built — the hypervisor method: #149
- [ ] T053 [US7] `engine proxmox enable` and `disable`; the token never echoed, argued, logged or reported; `check` output — **Reconciled 2026-12-31:** not built — the hypervisor method: #149
- [ ] T054 [P] Documents: the node preparation, the template script (operator-run), the two scripts' exact content, the privilege table by version, what the token can and cannot do; SECURITY.md — **Reconciled 2026-12-31:** not built — the hypervisor method: #149
- [ ] T055 [US8] `evidence/acceptance-report-c.md` with every live row pending; then the live run on the lab — **Reconciled 2026-12-31:** not built — the hypervisor method: #149

---

# Increment D — polish

## Phase 8

- [ ] T056 [P] `check` shows the template's age and the runner version measured inside, and warns against GitHub's minimum — **Reconciled 2026-12-31:** not built: #193
- [ ] T057 [P] The redacted pool export carries the engine fields; a scan test — **Reconciled 2026-12-31:** not built: #242
- [ ] T058 [P] The first job's workflow change, written as guidance for its repository's owner: `runs-on`, and the x64 conditions of the spec — **Reconciled 2026-12-31:** partly: the guides now say which kind a job that builds container images needs (`docs/operator-guide.md`, `docs/engine-runners.md`; #241); the note for the first job's repository is not written
- [x] T059 Grep: no inline deferred-work marker in anything this feature added; file the issues below — **Reconciled 2026-12-31:** the issues are filed (numbers below); a guard over `src/`, `shared/`, `worker/`, `frontend/src/` and `scripts/` is `tests/integration/no-inline-deferrals.test.ts`
- [x] T060 Move the pointer in `CLAUDE.md` and `.specify/feature.json` when implementation of B starts (not before) — **Reconciled 2026-12-31:** built differently: `CLAUDE.md` no longer names one spec as current; `.specify/feature.json` is per-checkout state and not in the repository

---

## Deferred work (to be filed as GitHub issues, never as inline notes)

From [research.md](./research.md) R9:

1. An outgoing allow list for the Proxmox method. — #149
2. Extra labels on engine runners. — #195
3. Linux guests by Tart as a third method for a Mac, if sbx is ruled out. — #150
4. A throwaway machine by the host's own KVM for bare-metal Linux, if sbx is ruled out. — #150
5. Image caching between jobs. — #198
6. Per-job processor and memory by label. — #199
7. Public repositories on this kind (with issue #26): the items of plan.md "Towards untrusted code". — #26
8. More than one Proxmox node per host; clusters. — #149
9. Credential patterns of further hypervisors in the redaction guard. — #149
10. `sbx-sandbox` on a bare-metal Linux host, x64 or ARM64: the whole proof checklist there first; nothing reported for the Mac carries over. — #150 — the owner, 2026-12-31: tried first, on one bare-metal Linux host
11. (Done since: one table in `resources`, the sum in `check` and `status`, and the rows in the host's report — `worker/reserved.ts`.) — #184
12. The sleep case for sbx (P-SBX-16), if the owner later allows the Mac to be put to sleep. — #157 — not applicable by the owner's choice (2026-12-31): no sleep test will be run
13. Re-reading Docker's terms before any commercial or multi-tenant use (FR-046): an issue that stays open as the reminder. — #154

From building increment B (2026-12-30):

14. (Done with the second round: `engine sbx template`, T042.)
15. The Actions runner's version and SHA-256 as constants of a release, so that the operator does not have to give them to `engine sbx enable`; and a warning when the recorded runner is older than GitHub still accepts. — #193
16. `running-man-worker remove` should remove this host's sandboxes (today the operator runs `engine disable sbx` first, and the guide says so). — #194
17. (Done since, with item 11: `WARN  Reserved together` in `check` when every kind at its maximum reserves more than three quarters of the host's memory.) — #184
18. The server's sentences for a runner that ended say "container" for an engine runner too ("The container ended (code …)"); they should name the kind. — #197
19. The host row's short name for the kind ("engine") and the dashboard's wording, once a second engine method (Proxmox) exists. — #149
20. `survives_worker`: measure whether a job comes through a restart of the worker (acceptance row B-29), then report it instead of "not measured" and let the worker's self-update rely on it or not. — #190, #176
21. The SSH-agent test of P-SBX-18: the probe asks every socket in the sandbox with `ssh-add -l` and also judges sockets by their names. Where the sandbox's image has no `ssh-add`, only the names and `SSH_AUTH_SOCK` are judged: once the row has been run, say in the finding which of the two it was, or bring an `ssh-add` along. — #186
22. The allow list is one report's list (of GitHub's own: four names, one pattern and — since the owner's decision of 2027-01-01 — twenty exact storage names by default; since the owner's decision of 2027-01-02, two patterns and no storage name by default, 140 exact storage names with `--wildcards none`);twenty exact storage names by default; 140 as **PROPOSED, awaiting the owner**, since the fifth run); a way to learn of names GitHub adds before a job loses its log. — #192

From the security review of increment B (2026-12-30):

23. A Mac with no container engine of its own cannot show that the engine in a sandbox is another one (the test compares the two engines' ids), so the kind stays held there (`separation_not_measured`). Decide whether "the host has no engine at all" may count as the engine inside being its own, and how that is measured. — #164 — decided by the owner, 2026-12-31: a **measured** "the host has no engine" counts as separation. The code still holds the kind there (`separation_not_measured`) until the change is built
24. ~~A check of the engine kind every five minutes makes and removes two test sandboxes every five minutes on every host that offers it, also while its runners are busy. Measure what that costs on a Mac (acceptance row B-16a) and decide the interval and the fifteen-minute limit with that number. Reported from the first live run (2027-01-01): about thirty seconds of two test sandboxes about every five minutes, also while the kind is held at maximum 0 and nothing can be started. Whether to check less often at maximum 0 is the owner's to decide with it, because the spec promises that a hold lifts within five minutes (SC-007). Reported again the same day, of 0.14.0 at maximum 0: passes about 6 minutes apart start to start, 30 to 45 seconds of two running test sandboxes each, about 1 MB received per pass.~~ — #189 — **built, 2027-01-01, by the owner's decision of that day** ("Can we not build those checks into sandbox creation and validate before we hand it over as a runner?"; [spec.md](./spec.md) Clarifications): every sandbox is validated before it is given a runner (FR-017a, [contracts/launch-method.md](./contracts/launch-method.md) §5.3); no stand-in sandbox is made on a timer, at any maximum; the fifteen-minute limit is withdrawn; SC-007 is reworded. Acceptance row B-16a is closed as overtaken with the reported numbers (a check of 54 s; two test sandboxes for about thirty seconds about every five minutes). What the new rule adds to a job's start is not measured on a real machine: acceptance row B-58. By the owner's further answer of that day ("Yes to all"): one automatic full check per hold, no sooner than five minutes after it began, and only while the kind's maximum is above 0 — built; acceptance row B-61
25. The server judges the age of a probe by the host's word (`probed_at`, the host's clock). A limit kept by the server's own clock, from when the check arrived. — #197 — overtaken for a worker that validates each sandbox (item 24): no age of a probe is judged for it by anybody. It still stands for a worker of 0.14.1 or before
26. `sbx exec` is given the command without `--` before it: whether the tool accepts `--` there is not known. If it does, add it to the fixed shapes (acceptance row S-12). — #186
27. Whether the Actions runner clears `ACTIONS_RUNNER_INPUT_JITCONFIG` from the environment of a job's steps inside the sandbox (acceptance row S-19). If it does not, the launcher must hand the configuration over in a way that does not leave it in the runner's environment. — #187
28. (Done with the second round: a rule is removed with `--force` and verified.) Still open from it: the exact argument order of `policy rm` and `policy check` with `--sandbox`, of `stop`, `template save` and `template rm`, which no report gives (acceptance rows S-23, S-24). (Done with the first live run, 2027-01-01: `policy check` was reported to exit 1 beside "not allowed", and is read at exit 0 or 1.) (Done with the second live run, 2027-01-01: the removal takes the target after `--resource`; `policy check` with `--sandbox`, `policy allow`, `stop` and `rm --force` were reported with their statuses; `template rm` carries `--force`, by the tool's help.) Still open: the corrected removal and `template rm --force` run by the worker, the form of `template save`, and every exit status no report gives (acceptance rows S-23, S-24, S-39). — #186
29. Stored credentials: tell one for all sandboxes from one for a single sandbox in the tool's list, once its shape with entries has been recorded (acceptance row S-05); until then any stored credential holds the kind. — #186
30. (Decided by the owner, 2026-12-30: `release-assets.githubusercontent.com` is on the default list, by its exact name.)
31. Whether `SBX_SSH_AGENT_SOCK` does anything, and whether SSH agent forwarding works at all on this installation (it was never seen working): what removing `SSH_AUTH_SOCK` is worth depends on it (acceptance row S-04). — #186
32. A job that checks out, uses actions and uploads an artifact with only the default list (acceptance row B-40). The reported job of P-SBX-22 ran with both patterns; the storage pattern is no longer allowed. — #192
33. **Log storage by exact names.** The default list holds the one account a run recorded as used (`productionresultssa4`); decision D16 of the spec was "the twenty numbered names reported", nineteen of which were allowed in that run without being seen. Check GitHub's published list of storage accounts for self-hosted runners (this session could not reach it) and, if the twenty are on it, put them on the default list as exact names — never the pattern, which matches an account anybody registered. Until then jobs lose logs, artifacts and caches that go to another account, and say so. **Done in part, 2027-01-01, by the owner's decision after the first real jobs** (a job was given account number 9 and lost its log): the twenty names `productionresultssa0` to `19` are on the default list, each exact. Still open: the comparison with GitHub's published list, which no session of this project could reach. **2027-01-02, DECIDED by the owner** ("Yes, use the wildcard"): a second job lost its log (number 30), and the default list now holds the one pattern `*.blob.core.windows.net` in place of exact names; 140 exact names (0 to 19, 30 to 49, 100 to 199, as the operator reported GitHub's meta endpoint to name) stay for `--wildcards none`. Still open, and still this item: GitHub's published guidance could not be read by any session of this project, so neither the pattern nor the 140 was compared with it; and the tool was never reported to take that pattern. — #192
34. How `sbx policy ls --format json` lists a rule of **one sandbox** (acceptance row S-25): only global rules were reported. The worker recognises its own by a scope that is not global and an `applies_to` (or `sandbox`) that is exactly its sandbox's name; if the real tool lists them otherwise, the kind is held whenever one of its own sandboxes has a rule — a second runner could not start while a first runs. Also unseen: the name of the field that holds allow or deny (row S-34; read by value meanwhile). — #186
35. How `sbx template ls` lists a template saved as `running-man-runner:<x.y.z>` (row S-35), and what a `sandbox-kit-assembled` image is (row S-26). Until seen, a save that is not found where it is looked for records nothing and says what to remove. Reported from the first live run (2027-01-01): such an image was there after a command that never saved, so the command lists the images before it makes its sandbox. Reported from the second live run (the same day): the image is the tool's cache of the stock kit, which making a sandbox brings back — so the worker removes none and records none, and names one that is new. Still open: how a saved template is listed. — #186
36. Whether `sbx ls --json` answers `[]` while the daemon restarts (acceptance row S-27); the worker already needs two listings and a failed question before it takes a sandbox for gone. — #186
37. A deciding test for a route from a sandbox to the host that goes past the tool's proxy: none exists; the probe tries named routes only. — #191
38. Whether the stock image has `pgrep`, `nc`, `ssh-add`, `timeout` and `find` (acceptance row S-28): without `pgrep` or `nc` the kind is held at the check; without `ssh-add` an agent's socket under an unusual name is not recognised. (Done with the first live run, 2027-01-01: the image was reported to hold no `nc` and no `hostname`, and `python3` and `socat`; the listener inside a test sandbox is now the first of `python3`, `socat`, `nc`, its address read by the first of four means, and the check names what it used or what was missing.) Still open: the listener has not run in a real sandbox, and of the three only the `python3` one has run anywhere; `ip`, `env -u` and the contents of `/etc/hosts` in the image are unseen (acceptance rows S-18, S-38). — #186
39. A loop test that failed once in a run and not in sixteen more (`worker/sbx-loop.test.ts`, "while SSH agent forwarding is on…"): find the race. **One cause was found and removed before 0.10.0** (not by the later work on the shapes the tool prints, which leaves this test as it was): the test waited for the engine kind's check to be the *last* one posted, and the server asks for one kind a poll, so the containers' check could be posted right behind it and the wait never ended (seen when it stalled: container, sbx, sbx, container); it now waits for a check of the engine kind made since the setting was turned off. **Looked for again afterwards, and not found in that test**: 400 runs of the test alone and 240 of its file, twelve at once on four cores, and twelve runs with every request of one kind (`poll`, `checks`, `events`) delayed by 20 and by 120 ms before or after the server's answer — every one passed, all of them with that wait already in place. Two neighbouring tests did fail in 48 runs of all of `worker/` under the same load, and were tests reading too early, not the product: "when the tool fails and prints the secret itself…" listed the worker's directory twice while the worker was replacing a file in it (it now reads once the worker has stopped), and `worker/two-offerings.test.ts` read the latest report before the one that names both runners (it now waits for that report). The changed wait may answer #196 — it explains a stall of exactly this test, and the test failed in none of the runs above — but the output of the one failure this item was written for was not kept, so it cannot be said to be the same one. — #196

Added by the owner's decisions of 2026-12-31:

40. An Incus (LXC) kind for Linux hosts — a throwaway instance per job that can build container images — beside the hypervisor method, which stays wanted: #243 and #149. Order: `sbx` on one bare-metal Linux host first (#150).

From the third report and the review of the launcher:

41. Whether a sandbox made from the template lacks `python3-venv` and `zstd` (acceptance row S-37; the container image is being given both). Measure first; if they are missing, decide whether `engine sbx template` installs them before the save — which would mean one more allowed host during the build, taken away again like the download's. **Measured in part, as reported from the first real jobs (2027-01-01; not verified by us)**: `python3 -m venv` works; `zstd` is missing; the image's own apt source is `dhi.io`. Not built; what it would take is described in the pull request that recorded the report. — #290
42. The mode of the sandbox user's home and of the runner's directory, and the `umask` there (row S-36): the launcher closes both to group and others meanwhile, without knowing whether it has to. — #291


## Dependencies

- T012a–f gate everything in Phase 6 being merged. T017 gates increment C whatever else passed.
- The seam (issue #59, `claude/macos-jobs`) must be merged before T025.
- T025–T031 serve both methods. Increment C needs none of T032–T047.
- T024 (the owner on D1–D21) before T047.

## Notes

- A method is "built" only with its acceptance report; a report cannot read accepted with a required live row pending (FR-044).
- No task here installs `sbx`, signs in to Docker, or prepares anything at a hypervisor as part of the product: those are the operator's, in the guides.
