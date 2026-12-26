# Implementation Plan: Cloud Runner Switch and Spend Against a Budget

**Branch**: `claude/modest-rubin-z0lev0` (feature directory `006-cloud-runners`) | **Date**: 2026-12-26 | **Spec**: [spec.md](./spec.md)

## Summary

Running Man gains one routing switch and the figures to use it well. The switch is a single GitHub Actions variable of the connected repository (`RUNNING_MAN_RUNS_ON`) that workflows read in `runs-on` with their own-runner labels as the fallback; "own runners" is the variable being absent. On the server: a **cloud switch** that writes or deletes the variable, always reads it back, and derives the displayed state from that reading alone through one pure function; **guards** on the existing tick — a switch-back time, a budget action, and warnings; a **job observer** that lists the repository's runs and jobs within a fixed request budget and feeds the unserved list, own-runner minutes and estimates; **spend** read through a small `UsageSource` port (GitHub's billing usage for the account; figures entered by hand; a neutral JSON address) with every figure tagged *reported*, *entered* or *estimate*; and **installations** — listing every installation of the App, comparing permissions granted, requested and needed, and choosing the connected repository from any accepted installation. In the browser: a Cloud card and an Availability card on the dashboard, a Spend page, and three new Settings sections (destinations and budgets, usage sources, GitHub App installations). Around it: a reference workflow, a migration guide, an operator-guide chapter, and an acceptance report whose live rows all start pending.

The server stays a single standalone container with no container-engine access, no dependency on Hola and none on any runner provider: a destination is a row the operator typed. The Mac worker is not changed.

**Research came first.** The decisions here follow [research.md](./research.md), which reads GitHub's documentation sources, permission tables and interface description. Its central finding: an App installation can *probably* read an **organization's** billing usage with Organization "Administration: read" (two of GitHub's own sources disagree), and **cannot** read a personal account's. Spend from GitHub is therefore optional, off by default, and never needed for the switch.

**Numbering conflict**: this feature is written as release **0.5.0** and **migration 6**. Feature 005 (on paper) also claims 0.5.0 and says "migration 5", which main has since used. Whichever is built second renumbers (research R11).

## Technical Context

**Language/Version**: TypeScript 5 on Bun 1.x (server, shared); React 19 + Vite (frontend) — unchanged. The worker is not modified.

**Primary Dependencies**: Hono 4, `@octokit/rest` 22, `bun:sqlite`; frontend: react-router 7, Tailwind 4. **No new runtime dependencies.** No provider SDK or program.

**Storage**: the existing SQLite file under `DATA_DIR`; **migration 6** (`PRAGMA user_version` 5 → 6), additive: seven new tables and two columns on `github_app` ([data-model.md](./data-model.md)). Usage-source credentials are encrypted with `APP_SECRET` exactly like the App key. No new environment variable.

**Testing**: `bun test` (server, shared, integration); Vitest + Testing Library (frontend); `bun tsc --noEmit`; oxlint (frontend); `bun scripts/scan-evidence.ts specs/*/evidence`. Dependencies injected (`GitHubPort`, `UsageSource`, `Clock`); no `mock.module`. The fake GitHub gains variables, runs and jobs, installations and billing usage.

**Target Platform**: Server — Linux container, `linux/amd64` and `linux/arm64`. Nothing new on the Mac.

**Project Type**: Web service + SPA + companion CLI in one repository (unchanged)

**Performance Goals**: switch shown as GitHub holds it < 30 s after the choice (SC-002); outside change shown < 2 min (SC-009); switch-back and budget action < 2 min after due (SC-005, SC-007); unserved job listed < 3 min after its 2-minute mark (SC-012); permission grant noticed < 2 min (SC-015); at most 600 GitHub requests an hour for everything this feature adds (SC-017); variable read every 60 s; billing usage read hourly.

**Constraints**: no dependency on Hola or on any provider; no provider program on the server; Running Man never cancels, moves, re-queues or re-runs a job and writes nothing to GitHub but the one variable; the state shown is always a reading, never a request; an unrecognised value is never overwritten except by an operator's choice, a due switch-back or a firing budget action; architecture of a destination is declared and worded as declared, never inferred from labels; no figure worked out by Running Man is shown without the word "estimate"; credentials never logged, never sent to the browser, never in evidence; the switch works with no spend credential; everything of 0.4.0 works without the new permission; upgrading writes nothing to GitHub.

**Scale/Scope**: 1 operator, 1 connected repository and its account, 1 paired Mac; ≤ 1 GitHub-hosted destination and ≤ 8 providers; job observations kept for 13 periods; change record kept indefinitely (50 shown); typically < 1,000 jobs a month.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

`.specify/memory/constitution.md` is still the unfilled Spec Kit template, so the project has ratified no principles and there are no gates to evaluate. **Result: PASS (vacuous)**, before and after design. The project's hard rules in `CLAUDE.md` are treated as binding and checked instead:

| Hard rule | How this design keeps it |
| --- | --- |
| No built-in dependency on Hola; standalone Dockerized app | Nothing here mentions Hola. By the same reasoning no provider is built in: destinations are data; the provider usage source is a neutral port (research R5, R10). |
| The server never talks to a container engine | Unchanged; the feature is server-and-GitHub only. |
| Long-lived GitHub credentials stay on the server; the JIT config is never stored, logged or on a command line | The launch path is untouched. New credentials (a billing token, a usage-source bearer) are encrypted at rest, write-only in the API, absent from logs, snapshots and evidence. |
| Architecture is established by measurement, never from labels or names | A destination's architecture is the operator's *declaration*, always worded so and never parsed from a label (FR-008). Own runners' architecture stays measured. Jobs are classified by comparing label *sets* with configured sets and by runner *id* against server records — never by pattern. The reference workflow prints what each job measured. |
| Deferred work becomes GitHub issues, never inline TODOs | Research R12 lists twelve; tasks.md ends with them; a task forbids TODOs. |
| `specs/001-runner-management-ui/` is historical reference only | Not used. |

The working rules of 002–004 continue: every functional requirement that can be tested without live systems gets an automated test; everything that cannot is a row in the acceptance report that starts **LIVE VALIDATION PENDING**.

## Project Structure

### Documentation (this feature)

```text
specs/006-cloud-runners/
├── spec.md
├── plan.md                 # this file
├── research.md             # Phase 0: sources, facts with confidence, decisions
├── data-model.md           # Phase 1: migration 6, tables, derived values, snapshot, evidence
├── quickstart.md           # Phase 1: automated run + live acceptance procedure
├── contracts/
│   ├── operator-api.md     # routes the dashboard uses
│   ├── switch-variable.md  # the variable: name, value grammar, state table, workflow line
│   ├── github-port.md      # what Running Man asks of GitHub, with which permission
│   └── usage-source.md     # the UsageSource port and the neutral JSON format
├── checklists/requirements.md
├── evidence/
│   ├── README.md           # status: LIVE VALIDATION PENDING
│   └── acceptance-report.md
└── tasks.md                # Phase 2 (/speckit-tasks)
```

### Source Code (repository root)

```text
shared/
├── cloud.ts                 # NEW: pure — label sets, parseVariableValue, deriveState, classifyLabels,
│                            #      confirmationsFor, comparePermissions, constants
├── cloud.test.ts            # NEW: table tests for every function above
├── spend.ts                 # NEW: pure — micro-dollars, periods, job minutes, chooseFigure, evaluateBudgets
├── spend.test.ts            # NEW
├── usage-format.ts          # NEW: parser/validator of the neutral usage format
├── usage-format.test.ts     # NEW
├── snapshot.ts              # EXTEND: `cloud` summary on the dashboard snapshot
├── scrub.ts                 # EXTEND: token shapes of supplied credentials (if not already matched)
└── version.ts               # reads package.json (0.5.0)

src/
├── db/
│   ├── schema.ts            # EXTEND: migration 6
│   ├── cloud.ts             # NEW: cloud_settings, cloud_destinations, the stored variable reading
│   ├── cloud-events.ts      # NEW: append-only change record
│   ├── usage.ts             # NEW: usage_readings, budget_marks
│   └── jobs.ts              # NEW: job_observations, observer cursor and coverage
├── github/
│   ├── client.ts            # EXTEND GitHubPort: variables, runs/jobs listing, organization billing usage
│   ├── fake.ts              # EXTEND: variables, runs/jobs, installations, billing, permission levels
│   └── credentials.ts       # EXTEND: listInstallations, getApp, token per installation, secret box export
├── usage/
│   ├── port.ts              # NEW: UsageSource, UsageReading
│   ├── github-billing.ts    # NEW: through the installation, or through a supplied token
│   ├── http-json.ts         # NEW: neutral JSON over https
│   └── fake.ts              # NEW: for tests
├── core/
│   ├── request-budget.ts    # NEW: 600/h token bucket with priorities
│   ├── cloud-switch.ts      # NEW: read, choose, switch back, compare-before-write, outside changes
│   ├── cloud-guards.ts      # NEW: tick — due switch-back, budget action, 24 h warning
│   ├── job-observer.ts      # NEW: runs/jobs → job_observations; unserved; coverage
│   ├── spend.ts             # NEW: reading schedule, figures, totals, thresholds, savings
│   ├── installations.ts     # NEW: list, accept, permission comparison, connect from any
│   ├── cloud-view.ts        # NEW: the API view and the snapshot summary
│   ├── cloud-evidence.ts    # NEW: redacted export
│   ├── context.ts           # EXTEND: Core gains `usageSources`, `requests`
│   ├── reconciler.ts        # EXTEND: call the cloud tick (no change to pool logic)
│   └── snapshot.ts          # EXTEND: `cloud` summary
├── routes/
│   ├── cloud.ts             # NEW: /api/cloud/*
│   ├── api.ts               # EXTEND: mount; /api/github/installations; repo picker across installations
│   └── github-app.ts        # EXTEND: manifest permission; install-on-another-account; owner=organization;
│                            #         do not replace an installation in use; record created_public
└── server.ts                # EXTEND: wire usage sources and the request budget

frontend/src/
├── components/
│   ├── CloudCard.tsx            # NEW: state, since, duration, reading time, switch, switch-back time
│   ├── CloudLimits.tsx          # NEW: the limits of FR-021, always visible
│   ├── SwitchDialog.tsx         # NEW: choice, 4 h preselected, architecture and over-budget confirmations
│   ├── PermissionExplainer.tsx  # NEW: FR-024 text and the steps of FR-064
│   ├── AvailabilityCard.tsx     # NEW: own runners can take work; waiting; hint
│   ├── UnservedJobs.tsx         # NEW
│   ├── ChangeRecord.tsx         # NEW
│   ├── SpendTable.tsx           # NEW: per destination, basis badges
│   ├── SavingsCard.tsx          # NEW
│   ├── DestinationForm.tsx      # NEW
│   ├── BudgetForm.tsx           # NEW
│   ├── UsageSourceForm.tsx      # NEW: write-only credential fields
│   └── InstallationsSection.tsx # NEW
├── pages/
│   ├── Dashboard.tsx        # EXTEND: Cloud and Availability cards
│   ├── Spend.tsx            # NEW
│   └── Settings.tsx         # EXTEND: destinations & budgets, usage sources, installations
└── api/client.ts            # EXTEND: types and calls

tests/integration/
├── cloud.test.ts            # NEW: switch, outside change, guards, permission absent — against fakes
├── cloud-acceptance.test.ts # NEW: the nine acceptance steps of US9, simulated
├── upgrade.test.ts          # EXTEND: 0.4.0 database → migration 6, nothing written to GitHub
├── security.test.ts         # EXTEND: credentials never leave; evidence scan
└── workflows.test.ts        # EXTEND: the reference workflow

docs/
├── cloud-runners.md                       # NEW: destinations, limits, permission, budgets, sources, moving a workflow
├── proof-workflow/running-man-switch.yml  # NEW: reference workflow
├── operator-guide.md                      # UPDATE: chapter "Cloud runners and spend"; installations
└── deploy/standalone.md                   # UPDATE: one paragraph — no new environment variable
README.md, SECURITY.md                     # UPDATE: what the new permission covers; stored credentials
package.json                               # version 0.5.0
CLAUDE.md                                  # UPDATE: pointer to this plan
```

**Structure Decision**: Keep the layout of 002–004. The decisions that must never be wrong — *which state the variable is in*, *which destination a job asked for*, *which figure represents a destination and on what basis*, *whether a budget is reached* — are pure functions in `shared/cloud.ts`, tested as tables, and the variable has a contract of its own so a reviewer can check behaviour against one page. Everything that talks to the outside goes through a port with a fake: `GitHubPort` (extended) and the new `UsageSource`. A new `src/usage/` directory holds the three sources so that "no provider-specific code" is visible in the tree.

## Design Notes

- **The state is a reading.** `deriveState(reading, ownLabels, destinations)` is the only producer of the switch's state; nothing stores "what we set" as state ([contracts/switch-variable.md](./contracts/switch-variable.md), research R7). Writes are `switch_requested` → request → read-back → `switch_confirmed` | `switch_unconfirmed`.
- **Own runners = no variable.** Switching back is a `DELETE`; the two automatic paths (timer, budget) do the same and never write a value (research R1, R8).
- **Nothing is tidied.** An unrecognised value survives every tick. Three paths may replace it; each is a named function with a test that the others cannot.
- **One permission, reported separately.** `actions_variables` is read from the installation's permissions next to, not inside, `checkRunnerAccess`, so its absence never degrades runner access (FR-025). Levels: none → explain; read → show state, no changes; write → full.
- **Spend is a port, and basis is data.** `UsageSource.read(period)` returns a `UsageReading` or a typed failure. Every stored figure has `basis ∈ reported | entered` and estimates are computed, never stored as readings, so a figure cannot change basis by accident ([contracts/usage-source.md](./contracts/usage-source.md), research R9).
- **GitHub billing is optional twice over**: by credential (none / App with organization "Administration: read" / supplied token) and by account kind, which is read from GitHub's installation record (`target_type`), not guessed (research R3).
- **The observer has a budget, and the variable is last to starve.** One token bucket, priorities in research R4. What is skipped is shown as "behind since".
- **Jobs are classified by sets and ids.** Asked-for = label set equality with configured sets; ran-on-own = `runner_id` equals a server runner record's GitHub id. No pattern on names (hard rule).
- **Guards ride the existing tick** (`src/core/reconciler.ts`), in a separate function that cannot touch pool logic and is skipped entirely when the permission is absent.
- **Money is integer micro-dollars; periods are `YYYY-MM` UTC.**
- **Installations**: "in use" stays a single stored id; "accepted" is a flag per installation so a stranger's installation of a public App is never asked anything (research R6).
- **Secrets**: two new kinds, both write-only through the API and encrypted with the App key's method. The snapshot and the cloud view carry only `configured: true|false`, the kind, who saved it and when.
- **Migration 6 is additive** and writes nothing derived: after an upgrade the first tick reads the variable and shows whatever GitHub holds.

## What this changes in earlier features

Listed in [research.md](./research.md) R11. In short: the App manifest requests one more permission; `/github-app/installed` no longer replaces an installation that is in use; the repository picker spans accepted installations; `PUT /api/github/repo` takes an installation id and refuses while the switch in the repository being left is not on own runners (unless confirmed). The worker, its API, the launch path, capacity, drain, reconciliation, holds and revocation are unchanged. `specs/002-*` to `specs/005-*` are not edited.

## Risks and how they are handled

| Risk | Handling |
| --- | --- |
| `fromJSON(vars.X \|\| '[…]')` in `runs-on` does not behave as assumed | It is the first live check (C-01); the guide's line is the only place it lives, and the alternative (two single-label variables) is noted in research R1. |
| An App installation cannot in fact read organization billing (GitHub's sources disagree) | Spend never depends on it: a supplied token is the second route and the labelled estimate the third. Running Man shows a route as working only after a reading succeeded. Live check C-20. |
| No read-only token is accepted for billing | The dashboard shows the scopes GitHub reports and asks for confirmation; the operator may decline and keep estimates. Live check C-21. Flagged to the owner (research R14). |
| Own-runner usage appears in GitHub's figures and inflates "cloud" spend | Figures are shown per SKU as reported and any SKU can be excluded from the count. Live check C-22. |
| Reported spend lags; the budget action fires late | Stated on the page (FR-045); the estimate from observed jobs is shown beside reported figures; the action is described as "as of the last reading". |
| An organization variable of the same name overrides "own runners" | Stated beside the switch and in the guide; FR-022 shows jobs still asking for cloud labels. |
| The variable is deleted but jobs of a running workflow still go to the cloud | By design a change affects jobs queued afterwards; wording fixed in FR-021; live checks C-03, C-04. |
| The provider's usage cannot be read at all | `none` and `manual` always work; `http_json` needs only something that prints the neutral format. The Blacksmith example is marked unverified. |
| Job observation exhausts GitHub's rate limit and starves the pool | Separate 600/h bucket with priorities; the reconciler's own requests are outside it and unchanged; a test asserts the ceiling. |
| A stranger installs a public App | Listed as not accepted; never asked for repositories; never used. |
| Making the App public cannot be undone once others installed it | Said before the operator leaves for GitHub (FR-062), with the two alternatives (transfer, organization-owned re-create). |
| Addresses of GitHub's App settings pages are not documented | Links are accompanied by the click path in words; live check C-16. |
| 005 and this feature both claim 0.5.0 and the next migration | Stated in spec, plan, research R11 and tasks; T001 stops if main is not at migration 5 / 0.4.0. |
| Live acceptance cannot run in CI | Simulated acceptance test against fakes + written procedure + a report whose live rows start pending and whose summary cannot say "accepted" without them. |

## Complexity Tracking

No constitution violations to justify.
