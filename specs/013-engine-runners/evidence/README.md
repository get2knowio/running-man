# Validation Evidence

**Nothing is accepted, and nothing has been run.** This feature is a design. Its first increment is two live proofs, and neither has been carried out: every row below reads **LIVE VALIDATION PENDING**. No machine of the owner's, no `sbx` program and no Proxmox node was available where the design was written.

| What | Where | Status |
| --- | --- | --- |
| Increment A, the Mac: Docker Sandboxes (`sbx`) as a method | [proof-sbx-mac.md](./proof-sbx-mac.md) | Every row **LIVE VALIDATION PENDING** |
| Increment A, the lab: a throwaway Proxmox machine as a method | [proof-proxmox-lab.md](./proof-proxmox-lab.md) | Every row **LIVE VALIDATION PENDING** |
| Verdict of increment A: which method is built first, or neither | written into both files' summaries after the runs | **LIVE VALIDATION PENDING** |
| Acceptance report, increment B (the first method) | written when B is planned | not yet written |
| Acceptance report, increment C (the second method) | written when C is planned | not yet written |
| Procedure | [quickstart.md](../quickstart.md) | — |

No simulated row may stand in for a live one. When methods are built, their automated suites will drive a scripted `sbx` and an in-memory Proxmox node; those show that the worker does what the contracts say. They do not show that `sbx` or Proxmox behave as the contracts read them.

## What the design read but could not try

Kept here so that nobody mistakes the design's confidence for knowledge. Sources are in [research.md](../research.md); R10 there lists each with what happens if it is otherwise.

**About `sbx`** — none of it observed:

- That Docker's terms allow `sbx` to run unattended, as a CI executor, on several machines. **The terms were not read at all** (the site could not be reached). **P-SBX-01**, a gate.
- That `sbx exec -i` carries a pipe to the command inside, and that neither that nor an exec's environment is written to any log. **P-SBX-08, P-SBX-13**, gates.
- That the daemon serves the worker's account without a person at the keyboard. **P-SBX-06**.
- That a sandbox on Apple Silicon is a native ARM64 guest, and what its page size is. **P-SBX-07**.
- That an Actions runner started this way takes a job, and that `docker build` and `docker run` work inside as its user. **P-SBX-09, P-SBX-10**, gates.
- That the host, the local network and another sandbox are not reached from inside — and what a blocked connection even looks like from inside (silence, or an answer from the tool's proxy). **P-SBX-11**.
- Whether a job outlives the session that started it. **P-SBX-12**.
- How long a sign-in lasts. **P-SBX-14**.
- Start time, memory, disk. **P-SBX-15**.
- What sleep does to a running sandbox. **P-SBX-16**.

**About Proxmox** — none of it observed:

- That the documented privilege set is enough, and that nothing less is, on the owner's version. **P-PVE-04 to P-PVE-12**.
- That every call outside that set is refused. **P-PVE-05**, a gate.
- That the node can be reached and its certificate verified from a worker that is itself a guest. **P-PVE-03**.
- Whether the owner's storage makes linked clones; how long clone, boot and destroy take; that space is freed. **P-PVE-07 to P-PVE-09, P-PVE-12**.
- That the guest agent accepts a command with data on its standard input, of the size of a real one-job configuration. **P-PVE-10**, a gate.
- **That nothing of that data is written anywhere at the node.** **P-PVE-13**, a gate with no fallback.
- That a runner started this way takes a job with a working engine. **P-PVE-11**, a gate.
- What a job machine can reach on the owner's network as it is, and with the owner's rules. **P-PVE-14**.

**About both**:

- That the Actions runner accepts its configuration from the environment variable at all — inherited from 002 and still without a live row of its own.
- What an engine runner adds to a job's start time.

## When a run is made

1. Read the proof file's "What this will install or change" to the owner and get a yes for each numbered item before the first command. A no to one item skips the rows that need it; they stay pending.
2. Fill "What was tested" first — with placeholders, never a real host, account, repository, organisation, address or person.
3. Run the rows in order. Write "Actual" as observed, not as expected. Stop at the first failed **gate** row and go to Cleanup.
4. Never paste a secret, a token, a one-job configuration, an address of the owner's network or a Docker account into the file. Markers are fine: they are random text made for the run.
5. Run the Cleanup section whether the run finished or not, and record that it left nothing.
6. Run `bun scripts/scan-evidence.ts specs/*/evidence` before committing.
7. Correct [research.md](../research.md), the contracts and the spec's Decisions wherever a row came out differently from what was read. Only then write the summary line.
