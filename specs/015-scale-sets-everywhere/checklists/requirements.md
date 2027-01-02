# Specification Quality Checklist: Scale Sets for Every Kind of Runner, With No Standing Runners

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2027-01-02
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

- Written in one unattended pass (research, specify, plan, tasks) on 2027-01-02, and revised the same day with the owner's answers. No `.specify` script was run and `.specify/feature.json` was not created, as for 011 and 013. `CLAUDE.md` changed in the first draft in one place only: the words in brackets that name today's highest-numbered feature directory. The revision did not change it.
- **The eight questions of the first draft are answered.** The owner's words are in spec.md, Clarifications, second session, each with the question as it was put. No question is left with the owner, and no part of the spec rests on a default the owner has not seen.
- **Answer 4 changed the design**: three scale sets for each architecture (a container only, a sandbox-class runner only, either), a virtual machine and a sandbox as one class. FR-001 was rewritten; the earlier and the later sentence of the owner are both quoted, with the later one said to refine the earlier. FR-059 to FR-069 are the set "any".
- **Answer 7 added an increment**: a new organization starts with scale sets, and standing runners for organizations are deprecated in stages, each gated on named rows, with no dates (FR-070 to FR-075). The last stage is not built here and is an issue text.
- **Six rules were chosen by the design to complete answers 4 and 7**, and are listed under the answers in spec.md and in plan.md, with the three the owner should look at first and what each alternative would cost. They are specified, not left undecided.
- The numbers FR-001 to FR-058 are those of the first draft, so that references hold; FR-059 to FR-075 stand in the section they belong to, out of numeric order.
- "No implementation details" is met in the sense used by 006, 008, 010, 011 and 013: the spec states what must be true. The scale set names, the `runs-on` lines and the variable's two forms are in the spec and its contracts because a workflow author writes them. `SCALE_SETS=true` is named because the owner named it.
- **Nothing was executed against GitHub by this project.** Every figure in "Numbers" is REPORTED (with its evidence file), a setting or constant of the product, GitHub's documentation as 011 cites it, or NOT MEASURED with the row that would measure it. Two reports of 2027-01-02 are folded in: the sandbox kind on 0.15.2 (a launch of about 21 seconds; 2 minutes 46 seconds without a runner after a worker's update), and check S-21 on 0.15.2 (reported as expected for the Drain button; the update's drain not run).
- No private repository, organization, person or host is named; no deployment platform and no provider of hosted runners is named. The lab is "one organization", "host A", "host B"; a fallback is "a destination".
- Three statements about GitHub's workflow expressions are NOT MEASURED and the design says what it does either way: a list holding one scale set's name in `runs-on` (NF-01), an entry read from a list (NF-08), and a `runs-on` mapping with further keys (NF-10).
- That GitHub gives scale sets to organizations only is **not** stated as a fact: 011's check L-11 was not run. Personal accounts and repositories served on their own keep standing runners because it is NOT MEASURED (FR-021, FR-074).
- New deferred work has no issue number yet, because this session may not write to GitHub: the spec says "to be filed" with the number of the text in the accompanying report, and research.md R10 and the end of tasks.md list the six titles.
