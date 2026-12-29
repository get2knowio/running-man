# Specification Quality Checklist: Activity Graphs

**Purpose**: Validate the specification before the panel is planned in detail
**Created**: 2026-12-29
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] Written around what the operator sees and what a host reports, not around the code
- [x] The owner's two statements are quoted in their words and kept apart from the design's decisions
- [x] Every decision the owner did not make is marked "decided by the design, for the owner to confirm"
- [x] All mandatory sections completed

## Requirement Completeness

- [x] No [NEEDS CLARIFICATION] markers remain; the one open question (the layout) is stated as open and has a recommendation
- [x] Requirements are testable; FR-001 to FR-020 each have a test in 0.9.0
- [x] FR-021 to FR-030 (the panel) are testable and deliberately unbuilt
- [x] Success criteria are measurable, and each says whether it was measured, simulated or is pending
- [x] Edge cases: wrong clocks, sleep, lost polls, restarts, revoked hosts, unreadable sources, nothing served
- [x] Scope bounded; out-of-scope items listed
- [x] Assumptions listed, with the unverified one (macOS counters) called out

## Feature Readiness

- [x] "Not reported" and "out of contact" are distinguished from zero at every layer: wire, storage, API, mock-up
- [x] Compatibility in both directions is specified and tested where it can be
- [x] Security and privacy note in the plan: what leaves a host, what cannot
- [x] Hard rules checked one by one in the plan
- [x] Deferred work is listed for issues, not left as TODOs

## Notes

- What is real and what is not: Linux measurement compared on one machine; macOS measurement from documentation only; record size and write cost measured through the real functions with simulated input; the panel is built and checked in a browser against the real server with stand-in hosts (simulated), not on a fleet.
- The mock-up is not in the repository; it was the decision aid the owner approved ("I like the look of the mockups!").
