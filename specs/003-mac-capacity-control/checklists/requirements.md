# Specification Quality Checklist: Control Mac Runner Capacity from the Dashboard

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-12-25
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

- Validated on 2026-12-25. Three points met the bar for a [NEEDS CLARIFICATION] marker — where the local maximum lives and its range (FR-012), what happens when it is lowered below the current capacity (FR-015), and whether capacity may be zero / what Resume restores (FR-007, FR-026). Because the user was not available, all three were resolved unattended in the same pass and are recorded under `## Clarifications` in the spec, marked as auto-accepted; no marker remains in the file.
- Domain terms that are part of the requested outcome are kept and are not treated as implementation leakage: the GitHub runner labels, "Linux / ARM64", "container", "container engine", and the button names Start, Drain and Resume. The spec says "container engine" rather than naming a product, although the source prompt says "Docker availability".
- The source prompt's "on Hola" is deliberately not reflected in the title or requirements (FR-001); see the first clarification.
- Items left to `/speckit-plan` research rather than guessed here: how an idle runner is retired without losing a job that arrives at the same moment (FR-022), how two concurrent job containers are kept off each other's network (FR-036), and what exactly counts as the Mac's confirmation that nothing remains (FR-024).
- This spec depends on 002's launch path, whose live validation is still pending; the spec says so in its Overview and Assumptions and does not describe that path as proven.
