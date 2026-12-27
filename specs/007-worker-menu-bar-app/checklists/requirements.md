# Specification Quality Checklist: Turn the Worker into a Menu Bar App

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-12-26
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

- First pass (after `/speckit-specify`): 15/16. Three `[NEEDS CLARIFICATION]` markers were open — how pausing on the machine relates to Drain on the dashboard (FR-022 to FR-028), what Quit does while jobs are running (FR-021), and what is released when signing credentials are missing (FR-065, FR-066).
- Second pass (after `/speckit-clarify`, unattended): 16/16. All three were resolved with the recommended option and two further questions were recorded (no change to today's commands and exit codes; how long the old worker is kept and what makes a switch safe). See spec "Clarifications".
- "Rust", "egui", "the Keychain", "Developer ID", "notarized" and "Gatekeeper" appear because the source prompt makes them the subject of the request (as 004 names the Keychain and login). The spec states them once as the request and otherwise speaks of the engine, the interface, the toolkit, the credential and the system's verification. Libraries, the process model, file locations and the protocol between interface and engine are left to the plan; FR-008 asks the plan for the one-process-or-two decision instead of taking it.
- Command names (`pair`, `run`, `status` …) appear because FR-040 is a compatibility requirement on an existing public command line.
- "Hola" appears only to state that there is no dependency on it (FR-001).
- The spec depends on features 002–004 as released in 0.4.0, whose live validation is incomplete, and is written to be deliverable before or after 005, which is not built. Both facts are stated in the Overview and Assumptions.
- The `after_specify` hook (`speckit.agent-context.update`) is optional and was **not** run: it rewrites the plan pointer in `CLAUDE.md`, which another branch is changing.
- Third pass (after `/speckit-analyze`, 2026-12-26): no critical finding. Fixed in the documents: seven requirements (FR-002, FR-004, FR-005, FR-008, FR-041, FR-045, FR-046), one success criterion (SC-010) and one inventory row (B-234) had no task citing them — each now has one; FR-072 said "no work on the interface" while the tasks let interface logic that draws nothing proceed — the requirement now names what is gated; FR-062 now also refuses `pair` on Windows, as the platform contract already did; "the job's name" became "its run and a link", because the server stores no job title and nothing is added to obtain one; counts made consistent (158 inventory rows, 137 tasks, 16 listed command-line differences, 14 deferred issues).
