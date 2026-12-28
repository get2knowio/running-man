# Specification Quality Checklist: Add and Update a Runner Host with One Command

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-12-27
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] No implementation details (languages, frameworks, APIs)
- [x] Focused on user value and business needs
- [x] Written for non-technical stakeholders
- [x] All mandatory sections completed

## Requirement Completeness

- [x] No [NEEDS CLARIFICATION] markers remain
- [x] Requirements are testable and unambiguous
- [x] Success criteria are measurable
- [x] Success criteria are technology-agnostic (no implementation details)
- [x] All acceptance scenarios are defined
- [x] Edge cases are identified
- [x] Scope is clearly bounded
- [x] Dependencies and assumptions identified

## Feature Readiness

- [x] All functional requirements have clear acceptance criteria
- [x] User scenarios cover primary flows
- [x] Feature meets measurable outcomes defined in Success Criteria
- [x] No implementation details leak into specification

## Notes

- First pass (after specifying): 13/16. Three questions had no safe default from the prompt alone: how the pairing code reaches the command; how the script itself is trusted; and where a host's maximum and limits live once the dashboard may change them.
- Second pass (after clarifying, unattended): 16/16. **Six entries are owner decisions** of 2026-12-27 (the install path; operator-started updates only; the dedicated service user in the `docker` group; one default image with an override per host; one contract for the command line and the Rust worker app; the goal of several mini PCs with nothing per-repository on a host) and were not re-opened. **Every other entry is an assumption made for this draft, not an owner decision**, marked so in the spec's Clarifications; the fifteen most likely to be overruled are ranked in `research.md` R14.
- The spec names GitHub releases, checksums (SHA-256), `systemd`, the `docker` group, the login Keychain and `sudo` because the owner's prompt and decisions name them or they are the subject matter: what an operator sees, types and consents to on a machine. Interfaces, storage, file locations, the form of the unit and screens are left to the plan and the contracts. The spec fixes one technical literal the prompt implies: the 2008-era processor baseline, because it decides which of the owner's machines can be hosts.
- Success criterion SC-011 mentions "machine-readable scenarios": that is the owner's fifth decision made measurable, not an implementation choice.
- Three statements of the prompt could not be met exactly as written and the spec says how each is met instead (`research.md` R14, "Could not be met as written"): the script cannot be verified before it runs by itself; a failure *after* the code is spent keeps the pairing; removal keeps the server's records and the engine.
- "Survives a reboot" on a Mac is specified as "after a restart and login". It is listed as needing the owner.
- Not verified where the spec was written: nothing was tried against a real `systemd`, `launchd`, release download, processor without AVX2, or Mac. Stated in the Assumptions and tracked row by row in `evidence/`.
- Third pass (after analysis): still 16/16; see the note at the end of `tasks.md`.
