# Tasks: Cloud Runner Switch and Spend Against a Budget

**Input**: Design documents in `specs/006-cloud-runners/` — [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Tests**: Included. "The state shown is a reading, never a request", "an unrecognised value is never overwritten except through three paths", "nothing is written to GitHub but the one variable", "no figure worked out by Running Man appears without the word estimate", "no credential ever leaves the server" and "everything of 0.4.0 works without the new permission" are only meaningful if test-backed.

**Prerequisite**: release 0.4.0 (features 002–004) on `main`, migration 5. Feature 005 is **not** a prerequisite. If 005 has landed first, the migration number and the release number in these documents must be raised by one before starting (T001; research R11).

**Phase order**: Stories are built in dependency order, not strict priority order. Reading the variable and reporting the permission (US4, P2) is what the switch stands on, so it comes first. Then US1 (P1, the switch — the MVP), US2 (P1, spend against a budget — the owner's first aim), US3 (P1, the guards; its budget action needs US2's figures), US6 (P2, what own runners saved), US5 (P2, availability), US7 (P2, the App on more accounts), US8 (P2, reference workflow and guides), US9 (P1 in importance, last in sequence: the acceptance evidence).

**Conventions**: `[P]` = different files, no dependency on an unfinished task. Tests are co-located (`foo.test.ts` beside `foo.ts`) except the integration tests. Dependencies are injected (`GitHubPort`, `UsageSource`, `Clock`); do not use `mock.module`. Nothing here needs a real GitHub, Mac or provider; what does is in [quickstart.md](./quickstart.md) section B and stays **LIVE VALIDATION PENDING** in [evidence/acceptance-report.md](./evidence/acceptance-report.md). Do not edit `specs/001-*` to `specs/005-*`. Do not change anything under `worker/`. No source file may gain a `TODO`; deferred work is listed at the end to be filed as issues. Field constraints are cited as `data-model.md` `table.column` and are not repeated here.

---

## Phase 1: Setup

- [ ] T001 Confirm the starting point before changing anything: `package.json` says `0.4.0` and `SCHEMA_VERSION` in `src/db/schema.ts` is 5; if feature 005 has been built first (a migration 6 exists or the version is already 0.5.0), stop and renumber this feature's documents (migration 7, release 0.6.0) rather than colliding (no file changes; research R11)
- [ ] T002 Confirm the starting point is green: `bun install --frozen-lockfile && bun tsc --noEmit && bun test && bun run build:worker && bun scripts/scan-evidence.ts specs/*/evidence && (cd frontend && bun run build && bun run lint && bun run test)`; if anything fails, stop and report (no file changes)
- [ ] T003 Set the release version to `0.5.0` in `package.json` (read by `shared/version.ts`); add a test in `shared/version.test.ts` that the minimum worker version of 0.4.0 is unchanged — this feature must not require a new worker (FR-003, FR-073)

---

## Phase 2: Foundational (blocks every story)

- [ ] T004 Add migration 6 to `src/db/schema.ts` exactly as `data-model.md` "Migration 6": the two `github_app` columns (`data-model.md` `github_app.created_public`, `github_app.created_owner`), the tables `github_installations`, `cloud_settings` (single row inserted), `cloud_destinations`, `cloud_events`, `usage_readings`, `budget_marks`, `job_observations` with every `CHECK` and index listed there (`data-model.md` `github_installations.account_type`, `cloud_settings.reading_access`, `cloud_settings.budget_action`, `cloud_settings.github_usage_via`, `cloud_destinations.kind`, `cloud_destinations.declared_arch`, `cloud_destinations.included_kind`, `cloud_destinations.usage_source`, `cloud_events.cause`, `usage_readings.period`, `usage_readings.source`, `usage_readings.basis`, `budget_marks.mark`, `budget_marks.basis`, `job_observations.status`), and the seeding of the installation already in use; tests in `src/db/schema.test.ts`: a 0.4.0 database upgrades with every existing row intact, no destination, no budget, no stored reading, one accepted installation when one was installed, none otherwise (FR-011, FR-073)
- [ ] T005 [P] Create `shared/cloud.ts` with the pure state functions of `contracts/switch-variable.md`: `sameLabelSet`, `parseVariableValue`, `deriveState` (all eight rows, `stale`, the 5-minute rule) and `classifyLabels` (own / destination / other, by set equality only — no pattern on any name); table tests in `shared/cloud.test.ts`, one case per row of the contract's state table plus letter case, order, duplicates, a cut value (`data-model.md` `cloud_settings.good_value`) and an empty array (FR-010, FR-018, research R7)
- [ ] T006 [P] Create `shared/spend.ts`: micro-dollar conversion from a decimal with at most 6 places (half away from zero), `periodOf(ms)` in UTC, `jobMinutes(startedAt, completedAt)` (round up, at least 1), `chooseFigure`, allowance and budget "left", and `evaluateBudgets` per `data-model.md` "Derived values"; table tests in `shared/spend.test.ts` including: a failed reading never chosen; an estimate never added to a reported figure; no rate → `unknown`; month boundary at 23:59:59.999 UTC (FR-034, FR-036, FR-037, FR-040, FR-044, research R9)
- [ ] T007 [P] Create `shared/usage-format.ts`: the validator of `running-man-usage/1` exactly as the field table in `contracts/usage-source.md`, returning a `UsageReading` or one failure class (`data-model.md` `usage_readings.failure`); tests in `shared/usage-format.test.ts`, one per rule: wrong format, wrong period, future `as_of`, non-USD currency, negative or over-precise numbers, breakdown exceeding the total, more than 200 entries, unknown fields ignored (FR-039, FR-048)
- [ ] T008 Create `src/db/cloud.ts`: read and patch `cloud_settings` (validating `data-model.md` `cloud_settings.variable_name`, `cloud_settings.thresholds`, `cloud_settings.switch_back_at`, `cloud_settings.budget_total_micros`, `cloud_settings.github_excluded_skus`, `cloud_settings.comparison_destination_id`), store a reading attempt and a good reading (value through the redaction guard, cut per `data-model.md` `cloud_settings.good_value`), and create / update / soft-remove destinations validating `data-model.md` `cloud_destinations.name`, `cloud_destinations.kind`, `cloud_destinations.labels`, `cloud_destinations.declared_arch`, `cloud_destinations.rate_micros_per_minute`, `cloud_destinations.budget_micros`, `cloud_destinations.included_kind`, `cloud_destinations.included_value`, `cloud_destinations.usage_source`, `cloud_destinations.usage_url`; tests in `src/db/cloud.test.ts`: each constraint refused with its field; label lists equal to the own-runner labels or to another destination's refused; second `github_hosted` and ninth provider refused; a removed destination stays readable (FR-005, FR-006, FR-007, FR-009)
- [ ] T009 [P] Create `src/db/cloud-events.ts`: append (through the redaction guard) and page the change record with the types and causes of `data-model.md` `cloud_events.type` and `cloud_events.cause`; no update or delete function exists; tests in `src/db/cloud-events.test.ts`: `by` is kept only for cause `operator`; a credential-shaped string in `detail` is masked; entries page newest first, 50 at a time (FR-032)
- [ ] T010 [P] Create `src/db/usage.ts`: insert and read `usage_readings` (`data-model.md` `usage_readings.period`, `usage_readings.source`, `usage_readings.basis`, `usage_readings.failure`), keep only the latest failure per destination, apply the retention rule of `data-model.md` "usage_readings", and read / write / clear `budget_marks` (`data-model.md` `budget_marks.mark`, `budget_marks.basis`); tests in `src/db/usage.test.ts`: `entered` only with source `manual`; a failure never replaces a good reading; changing a budget clears only that budget's marks of the current period; closing figures of 13 periods survive pruning (FR-042, FR-043, FR-048, FR-049)
- [ ] T011 [P] Create `src/db/jobs.ts`: upsert and query `job_observations` (`data-model.md` `job_observations.status`, `job_observations.labels`, `job_observations.asked_for`, `job_observations.minutes`), never re-deriving `asked_for` after the first observation, with the queries the derived values need (queued by `asked_for`; completed in a period by `asked_for` and by `own_runner`) and the retention rule; tests in `src/db/jobs.test.ts` (FR-050, FR-055)
- [ ] T012 Export the App key's encryption from `src/github/credentials.ts` as `createSecretBox(appSecret)` (`seal`, `open`), unchanged in format, so usage credentials are protected the same way; tests in `src/github/credentials.test.ts`: a key sealed by 0.4.0's code opens; a tampered value fails; the same plaintext seals to different text each time (FR-046)
- [ ] T013 Extend `GitHubPort` and its Octokit implementation in `src/github/client.ts` per `contracts/github-port.md`: `variableAccess`, `getVariable`, `setVariable`, `deleteVariable`, `listRuns`, `listRunJobs`, `organizationBillingUsage`, each returning the typed failures of the contract and never GitHub's message text; tests in `src/github/client.test.ts` against a stub `fetch`: 404 on get → absent; `PATCH` then `POST` on 404; `DELETE` 404 = done; 403 without a rate limit → `not_permitted`; a rate-limited 403 → `rate_limited`; no value appears in any log line (FR-012, FR-013, FR-025)
- [ ] T014 Extend `src/github/credentials.ts`: `listInstallations()` and `getApp()` with the App's own credentials, and `installationToken(installationId?)` with one cached token per installation (default: the installation in use); tests in `src/github/credentials.test.ts`: two installations get distinct tokens; `forgetToken` drops all; a suspended or gone installation yields `gone`, not a throw (FR-060, FR-065)
- [ ] T015 Extend `src/github/fake.ts` per `contracts/github-port.md` "The fake": variables with `updatedAt` and a per-installation permission level, `changeOutside`, runs and jobs with labels and runner assignment (`queueJob`, `assign`, `complete`), installations and the App's owner and requested permissions, organization billing usage per month, per-method `not_permitted` / `unreachable` switches, and a log of every request by method; tests in `src/github/fake.test.ts`
- [ ] T016 [P] Create `src/core/request-budget.ts`: a 600-an-hour token bucket with the priorities of research R4 (variable reading last to starve), returning `skipped` rather than throwing, and exposing what has been skipped since when; tests in `src/core/request-budget.test.ts` with a fake clock: never more than 600 charges in any rolling hour; under pressure the order of sacrifice is sweeps, per-run jobs, run listings, variable (FR-058, SC-017)
- [ ] T017 Create `src/usage/port.ts` (`UsageSource`, `UsageReading`, failure classes, per `contracts/usage-source.md`) and `src/usage/fake.ts`; add `usageSources` and `requests` to `Core` in `src/core/context.ts`, wire them in `src/server.ts` and in the test support (`tests/support.ts`); tests in `src/usage/fake.test.ts`
- [ ] T018 Create `src/core/job-observer.ts`: within the request budget, list queued and in-progress runs every 60 s and their jobs (at most 4 runs a tick, least recently observed first), sweep completed runs every 5 min taking each job once; on first sight set `asked_for` with `classifyLabels` and `routed` from the switch state at the job's `created_at` (from the change record; `NULL` when unknown); set `own_runner` only when `runner_id` equals a runner record's GitHub id; set `minutes` and `period` on completion; maintain `observer_complete_since` and `observer_behind_since`; ignore jobs of any repository but the connected one; tests in `src/core/job-observer.test.ts` with the fake and a fake clock: a job run by a foreign runner whose *name* looks like Running Man's is not counted as own; a gap moves `complete_since` forward; the observer makes no request when no repository is connected (FR-004, FR-022, FR-050, FR-052, FR-055, FR-058; research R4)
- [ ] T019 Add the `cloud` summary of `data-model.md` "Dashboard snapshot" at its basic level in `shared/snapshot.ts`, `src/core/snapshot.ts` and a new `src/core/cloud-view.ts` — `access: 'unknown'`, `state: unknown`, empty warnings — and update `frontend/src/test/fixtures.ts`; tests in `src/core/snapshot.test.ts`: the snapshot still contains no secret field, and no field named like a credential (FR-046)
- [ ] T020 Create `src/routes/cloud.ts` with `GET /api/cloud` returning the view of T019, mounted in `src/routes/api.ts` behind the existing operator authentication; tests in `src/routes/cloud.test.ts`: refused without sign-in exactly like the existing routes

**Checkpoint**: `bun tsc --noEmit && bun test` green; frontend builds. Behaviour is still 0.4.0's; nothing has been asked of GitHub that 0.4.0 did not ask.

---

## Phase 3: User Story 4 — The one extra permission is explained first, and nothing breaks without it (P2, prerequisite)

**Goal**: Running Man knows whether it may read and write the variable, says so, and loses nothing when it may not.

**Independent test**: with the fake withholding the permission, every 0.4.0 suite passes unchanged and the cloud panel explains; granting it makes the switch available without a restart.

- [ ] T021 [P] [US4] Write the "permission absent" integration tests in `tests/integration/cloud.test.ts`: with level `none`, a full 002–004 flow (start, job, drain, resume, evidence) behaves as before; the fake's log shows zero requests on variables over 10 simulated minutes; with level `read`, only `GET`s (FR-025, SC-010)
- [ ] T022 [US4] Create `src/core/cloud-switch.ts` with `readVariable()`: take the access level from `variableAccess` (stored in `data-model.md` `cloud_settings.reading_access`), skip the request entirely at level `none`, otherwise `getVariable` charged to the request budget, store the attempt and the good reading, and write `access_changed` when the level changes; call it from a new cloud tick invoked by `src/core/reconciler.ts` every 60 s without touching pool logic; tests in `src/core/cloud-switch.test.ts`: a failed attempt keeps the last good reading and marks it stale; after 5 minutes the state is `unknown` with the last known value beside it (FR-016, FR-026, FR-027)
- [ ] T023 [US4] Add `comparePermissions(granted, requested)` to `shared/cloud.ts` with the table of `data-model.md` "Permission comparison" (`granted` / `approval_pending` / `not_requested` / `not_applicable`; the optional organization permission `not_applicable` for a personal account) and put the comparison for the installation in use into the cloud view in `src/core/cloud-view.ts`; table tests in `shared/cloud.test.ts` (FR-063)
- [ ] T024 [US4] Add `actions_variables: "write"` to `APP_PERMISSIONS` in `src/routes/github-app.ts` and nothing else (in particular not `organization_administration`); keep `checkRunnerAccess` in `src/github/client.ts` blind to the new permission so its absence never fails "runner access"; tests in `src/routes/github-app.test.ts` and `src/github/client.test.ts` (FR-023, FR-025, FR-067)
- [ ] T025 [US4] Add `POST /api/cloud/refresh` to `src/routes/cloud.ts`: drop cached installation tokens, read the variable now, return the view; tests in `src/routes/cloud.test.ts`: after the fake grants the permission, one refresh makes `access` `write` with no restart; without a refresh it happens within 2 simulated minutes (FR-026, SC-015)
- [ ] T026 [P] [US4] Create `frontend/src/components/PermissionExplainer.tsx`: the permission's name as GitHub shows it, that it covers every Actions variable of the installation's repositories, that Running Man reads, writes and removes only its one variable, that variables are not secrets, what does not work without it, and the steps to add and approve it (who, where, that nothing changes until approved); test in `frontend/src/components/PermissionExplainer.test.tsx` asserting each statement is present (FR-024, FR-064)
- [ ] T027 [US4] Create `frontend/src/components/CloudCard.tsx` and `frontend/src/components/CloudLimits.tsx` and place the card on `frontend/src/pages/Dashboard.tsx`: at `none` it shows the explainer and offers no destination; at `read` it shows the state with no controls; when the permission is lost while the last reading was not own runners it shows the prominent warning with the reading's age and that switch-back and budget action cannot act; the limits of FR-021 are rendered in every state; tests in `frontend/src/components/CloudCard.test.tsx` (FR-021, FR-025, FR-027)

**Checkpoint**: an installation without the permission is indistinguishable from 0.4.0 except for an explanatory card.

---

## Phase 4: User Story 1 — Send new jobs to a cloud destination and back, and see what GitHub actually holds (P1) 🎯 MVP

**Goal**: define destinations, choose one, and always see a reading.

**Independent test**: against the fake — define, choose, see the variable written and read back; change it outside and see the dashboard follow; switch back and see it gone.

- [ ] T028 [P] [US1] Write the switch integration tests in `tests/integration/cloud.test.ts`: (a) a fresh start and an upgrade write nothing; (b) choosing a destination issues `GET`, write, `GET` in that order and the view shows the destination only after the second `GET`; (c) a write that fails, or a read-back that shows something else, leaves the view on the last reading with `pending` then `switch_unconfirmed`; (d) own runners is a `DELETE` and the variable is absent afterwards; (e) an unrecognised value is byte-for-byte unchanged after 200 ticks and a server restart; (f) across the whole file the fake's log contains no request outside the allowed list of `contracts/github-port.md` (FR-002, FR-011, FR-012, FR-013, FR-018, SC-011)
- [ ] T029 [US1] Add destination routes to `src/routes/cloud.ts` — `POST /api/cloud/destinations`, `PUT /api/cloud/destinations/:id`, `DELETE /api/cloud/destinations/:id` — using `src/db/cloud.ts`, refusing removal or a label change of the destination GitHub currently holds (`destination_in_use`), and writing one change-record entry each; tests in `src/routes/cloud.test.ts` for every refusal in `contracts/operator-api.md` (FR-005, FR-006, FR-007, FR-032)
- [ ] T030 [US1] Implement `choose(target, shownReadingAt, by)` and `switchToOwn(...)` in `src/core/cloud-switch.ts` per `contracts/switch-variable.md` "Operations": read and compare with the value at `shownReadingAt` (`switch_refused` on difference), record `switch_requested`, write the destination's labels as a compact JSON array or delete, read back, record `switch_confirmed` or `switch_unconfirmed`, set and clear `pending`; tests in `src/core/cloud-switch.test.ts`: a crash between request and read-back leaves `switch_requested` without a confirmation and the next reading tells the truth; going from one destination directly to another is one write and leaves exactly one on (FR-012, FR-013, FR-014, FR-019)
- [ ] T031 [US1] Detect changes made elsewhere in `src/core/cloud-switch.ts`: when a good reading differs from the previous one and no pending request explains it, write `external_change` with both values, set `changed_outside`, and keep `state_key` / `state_since` (for own runners: first read absent); re-derive at once when the own-runner labels change through `PUT /api/settings` in `src/routes/api.ts`; tests in `src/core/cloud-switch.test.ts`: to another destination, to unknown labels, to non-JSON, deleted; a late reading older than the stored one is ignored (FR-015, FR-017, FR-020, SC-009)
- [ ] T032 [US1] Add `confirmationsFor(current, target, ownMeasuredArch, marks)` to `shared/cloud.ts` (architecture changes — naming both and which is declared; target declares none; replaces an unrecognised value) and implement `PUT /api/cloud/switch` in `src/routes/cloud.ts` with the order of checks of `contracts/operator-api.md`; the own runners' architecture comes from the measured host facts, never from a label; tests in `shared/cloud.test.ts` and `src/routes/cloud.test.ts`: each error in order; a destination with `data-model.md` `cloud_destinations.declared_arch` = `unstated` always needs confirmation (FR-008, FR-018, FR-019)
- [ ] T033 [US1] Add `PUT /api/cloud/variable-name` to `src/routes/cloud.ts`, allowed only while the state is own runners and validated by `data-model.md` `cloud_settings.variable_name`; recorded; tests in `src/routes/cloud.test.ts` (FR-009)
- [ ] T034 [US1] Complete the view in `src/core/cloud-view.ts` and the snapshot summary in `src/core/snapshot.ts`: state with `since`, `sinceFrom` (`github` for a destination, `observed` for own runners), duration, `readingAt`, `stale`, `lastKnown`, `usable`, `explicit`, `changedOutside`, who made the change when it was made here, `pending`, destinations with declared architecture marked as declared, the `jobs_will_fail` warning for an unusable value, and the latest 50 change-record entries; tests in `src/core/cloud-view.test.ts`: no response field is ever filled from a request rather than a reading (FR-015, FR-016, FR-018)
- [ ] T035 [US1] Add "not routed by the switch" to the view in `src/core/cloud-view.ts` from `job_observations.routed = 0`, with the labels asked for, and the `not_routed` warning while the state is own runners; tests in `src/core/cloud-view.test.ts` (FR-022)
- [ ] T036 [P] [US1] Create `frontend/src/components/DestinationForm.tsx` and a "Cloud destinations" section in `frontend/src/pages/Settings.tsx`: name, kind, labels, declared architecture (worded "as you declare it — Running Man does not measure it"), rate; no provider name, label or price is offered or prefilled; tests in `frontend/src/components/DestinationForm.test.tsx` (FR-001, FR-005, FR-008)
- [ ] T037 [P] [US1] Create `frontend/src/components/SwitchDialog.tsx`: the choice of own runners or a destination, each confirmation of `confirmation_required` shown with its details, and `state_changed` shown as "this changed while you were looking" with the new state; tests in `frontend/src/components/SwitchDialog.test.tsx` (FR-008, FR-018, FR-019)
- [ ] T038 [US1] Complete `frontend/src/components/CloudCard.tsx` and create `frontend/src/components/ChangeRecord.tsx`; extend `frontend/src/api/client.ts`: every state (own, explicit own, destination, unrecognised usable / unusable, unknown with last known, stale, requested-not-confirmed) with the labels GitHub holds, since when and how it is known, duration, reading time, and "changed outside Running Man — author not known here"; tests in `frontend/src/components/CloudCard.test.tsx`, one per state (FR-012, FR-015, FR-016, FR-017)

**Checkpoint**: the switch works end to end against the fake. This is the MVP.

---

## Phase 5: User Story 2 — See what cloud runners have cost this period, against a budget (P1)

**Goal**: every figure with its source, its basis and its reading time.

**Independent test**: against a fake billing source and a fake usage address — budgets set, every figure on the page checked, including "no source", "source failed" and "estimate only".

- [ ] T039 [P] [US2] Write `src/core/spend.test.ts` first: each destination's representing figure in the order reported → entered → estimate → unknown; totals flagged `includesEstimate` / `incomplete`; a failing source shows the last good figure with its age and the failure class, never zero; a reading older than 6 hours is `old`; a new period starts from zero with the previous one still readable; thresholds recorded once per budget, threshold and period (FR-036, FR-037, FR-042, FR-045, FR-048, FR-049)
- [ ] T040 [P] [US2] Create `src/usage/github-billing.ts` per `contracts/usage-source.md` "github_billing": through `organizationBillingUsage` when `data-model.md` `cloud_settings.github_usage_via` is `installation`, through an injected `fetch` with the supplied token when it is `token` (the user or organization endpoint chosen from the account kind GitHub reported), not at all when `none`; count Actions minute items minus `data-model.md` `cloud_settings.github_excluded_skus`; map to a `UsageReading` with per-SKU and per-repository breakdowns and `byWorkflow: null`; reject inconsistent items; tests in `src/usage/github-billing.test.ts` with recorded-shape fixtures taken from the interface description's examples (FR-038, FR-041, FR-048)
- [ ] T041 [P] [US2] Create `src/usage/http-json.ts` per `contracts/usage-source.md` "http_json": `https` only, no redirects, 20 s, 256 KB, optional bearer from the secret box, body validated by `shared/usage-format.ts`; tests in `src/usage/http-json.test.ts` with a stub `fetch`: a redirect is `refused`; an `http://` address is refused before any request; the credential appears in no log line or error (FR-039, FR-046)
- [ ] T042 [US2] Create `src/core/spend.ts`: read each destination's source hourly and on demand (never more than once a minute per source), store readings through `src/db/usage.ts`, compute the estimate from `job_observations` (`asked_for` the destination, completed in the period) × `data-model.md` `cloud_destinations.rate_micros_per_minute`, choose figures, totals, budget and allowance left, per-workflow observation for the connected repository marked as an estimate, evaluate thresholds and write `threshold_crossed` with marks; make T039 pass (FR-036, FR-037, FR-040, FR-041, FR-042, FR-044, FR-045)
- [ ] T043 [US2] Add the spend routes to `src/routes/cloud.ts` per `contracts/operator-api.md`: `PUT /api/cloud/budget`, `PUT /api/cloud/github-usage` (one trial reading before anything is stored; scopes GitHub reports kept in `cloud_settings.github_token_scopes`; `confirmation_required` for a token reported as able to do more than read; `installation` refused for a personal account), `PUT` and `DELETE /api/cloud/destinations/:id/credential`, `POST /api/cloud/destinations/:id/readings`, `GET /api/cloud/spend`; every change recorded (the fact, never the value); tests in `src/routes/cloud.test.ts` for each refusal in the contract (FR-035, FR-038, FR-039, FR-046, FR-047)
- [ ] T044 [US2] Extend `tests/integration/security.test.ts`: after saving a GitHub token and an `http_json` credential, neither value nor its sealed form appears in any `/api/cloud*` response, the snapshot, the event stream, any log line at `debug`, the change record or the evidence export; the switch works with both removed and the spend view then says "unknown" with what would make it known (FR-046, SC-013)
- [ ] T045 [US2] Add the spend summary and the `threshold` and `over_budget` warnings to the snapshot in `src/core/cloud-view.ts` and `src/core/snapshot.ts`; tests in `src/core/cloud-view.test.ts` (FR-042)
- [ ] T046 [P] [US2] Create `frontend/src/components/BudgetForm.tsx` and `frontend/src/components/UsageSourceForm.tsx` and their sections in `frontend/src/pages/Settings.tsx`: total and per-destination budgets, included allowance as minutes or an amount, thresholds, action; GitHub's figures by none / App permission (organizations only, with what "Administration: read" covers) / token; provider source none / entered / address; credential fields are write-only and show only "configured, saved by, at" and the scopes GitHub reported; tests in `frontend/src/components/UsageSourceForm.test.tsx` and `frontend/src/components/BudgetForm.test.tsx` (FR-035, FR-038, FR-039, FR-046, FR-047)
- [ ] T047 [US2] Create `frontend/src/pages/Spend.tsx` and `frontend/src/components/SpendTable.tsx`, linked from `frontend/src/components/Topbar.tsx` and routed in `frontend/src/main.tsx`: per destination minutes, value, billed, left of budget and allowance, source, reading time, a basis badge (reported / entered / estimate) on every figure, "old" and "failed — showing figures from …", breakdowns or "not reported by this source", the total with what part is estimated or unknown, period selector for the previous 12, and the standing statements (calendar month in UTC, US dollars, sources report with a delay, the budget action acts as of the last reading and cannot cap spend); tests in `frontend/src/pages/Spend.test.tsx`: no money or minute figure renders without source, basis and time (FR-034, FR-036, FR-037, FR-041, FR-045, FR-049, SC-006)

**Checkpoint**: spend is reported with or without any credential.

---

## Phase 6: User Story 3 — A cloud destination cannot be left on by accident (P1)

**Goal**: duration, a switch-back time, a budget action, and a record of every change.

**Independent test**: fake GitHub and a controllable clock — a switch-back falls due; a reading crosses a budget; the variable, the view and the change record are checked after each.

- [ ] T048 [P] [US3] Write `src/core/cloud-guards.test.ts` first: a due switch-back deletes, reads back and records within one tick; with GitHub unreachable it retries no more often than every 15 s and no less often than every 60 s and shows `overdue since`; due while the server was down → done on the first tick after start; an outside change to own runners clears the time, to anything else keeps it; no switch-back time after 24 hours on → warning; the budget action fires once per budget per period, only for the total or the on-destination's budget, and says "based on an estimate" when it is; with no write access nothing is attempted and the view says the guard cannot act (FR-027, FR-030, FR-031, FR-033, FR-043, FR-044)
- [ ] T049 [US3] Create `src/core/cloud-guards.ts` with the switch-back part and call it from the cloud tick: when `data-model.md` `cloud_settings.switch_back_at` is due and the state is not own runners, `DELETE`, read back, record `auto_switch_back` with its outcome; back-off and overdue fields as in the data model; add `PUT /api/cloud/switch-back` and the `switchBack` field of `PUT /api/cloud/switch` (required, `null` allowed, 5 minutes to 30 days) in `src/routes/cloud.ts`; tests in `src/routes/cloud.test.ts` (FR-029, FR-030)
- [ ] T050 [US3] Apply FR-031 in `src/core/cloud-switch.ts`: any change to own runners clears the switch-back time (`switch_back_time_cleared` with the reason); an outside change to another value keeps it; a change made here sets the one chosen in the request; tests in `src/core/cloud-switch.test.ts` (FR-031)
- [ ] T051 [US3] Add the budget action to `src/core/cloud-guards.ts`: after every reading, entry, estimate or budget change, when `evaluateBudgets` says to act and `data-model.md` `cloud_settings.budget_action` is `switch_back`, `DELETE`, read back, record `budget_switch_back` with the budget, figure and basis, and write the `action` mark; add the `over_budget` confirmation to `confirmationsFor` in `shared/cloud.ts`, writing `overbudget_confirmed` and the `override` mark (`data-model.md` `budget_marks.mark`) when the operator turns a destination on again; tests extend `src/core/cloud-guards.test.ts` (FR-043, FR-044, SC-007)
- [ ] T052 [US3] Add duration and the `on_without_switch_back` warning to `src/core/cloud-view.ts`, treating an unrecognised value as "not own runners"; add `GET /api/cloud/events` to `src/routes/cloud.ts`; add a test in `src/routes/cloud.test.ts` that walks every mutating route of this feature and asserts each success writes exactly one change-record entry with the right cause and, for an operator, the signed-in identity (FR-018, FR-028, FR-032, FR-033)
- [ ] T053 [US3] Extend the frontend: `frontend/src/components/SwitchDialog.tsx` preselects 4 hours and makes "no automatic switch-back" a separate, explicit choice, and shows the over-budget confirmation; `frontend/src/components/CloudCard.tsx` shows how long the state has lasted, the switch-back time with a way to change or clear it, and "overdue since"; `frontend/src/components/ChangeRecord.tsx` words each cause (an operator by identity, the switch-back time, the budget with figure and basis, outside Running Man); tests in the three components' test files (FR-028, FR-029, FR-030, FR-032, FR-043)

**Checkpoint**: P1 complete — switch, spend and guards.

---

## Phase 7: User Story 6 — See what my own runners saved (P2)

**Goal**: own-runner minutes and an estimated saving, with the rate.

**Independent test**: jobs completed on Running Man's runners and elsewhere; only the former counted, rounded up, multiplied by the named destination's rate.

- [ ] T054 [P] [US6] Add the savings tests to `src/core/spend.test.ts`: only jobs whose runner matches a server runner record count; each job rounded up to a minute; saving = minutes × the comparison's rate with basis `estimate`; no comparison or no rate → minutes only; `completeSince` reflects observation gaps (FR-050, FR-051, FR-052, SC-008)
- [ ] T055 [US6] Implement own-runner jobs, minutes, saving and `completeSince` in `src/core/spend.ts` and expose them in `GET /api/cloud/spend` (`src/routes/cloud.ts`), with `data-model.md` `cloud_settings.comparison_destination_id` set through `PUT /api/cloud/budget`; make T054 pass (FR-050, FR-051, FR-052)
- [ ] T056 [P] [US6] Create `frontend/src/components/SavingsCard.tsx` on `frontend/src/pages/Spend.tsx`: jobs, minutes, the saving labelled "estimate" with the rate and the destination's name, "complete since …", and what to set when there is no comparison or rate; test in `frontend/src/components/SavingsCard.test.tsx` (FR-051, FR-052)

---

## Phase 8: User Story 5 — See when lighting up a cloud destination would help, and when it is not helping (P2)

**Goal**: own runners can take work or not; what is waiting; what nothing is serving.

**Independent test**: jobs queued for own labels, a destination's labels and unknown labels; clock advanced; counts, ages and warnings checked.

- [ ] T057 [P] [US5] Write the availability tests in `src/core/cloud-view.test.ts`: can-take-work yes with the idle count, and no with the first applicable reason (not in contact, pool off, draining, held, all busy); waiting count and oldest; a job unserved after 2 minutes listed with labels, `asked_for`, wait and link; "not picking jobs up" after 5 minutes on the destination that is on; "a cloud destination would help" only while on own runners; a job gone after GitHub cancelled it leaves the list; nothing in any of these paths changes the switch (FR-053, FR-054, FR-055, FR-056, FR-057, SC-012)
- [ ] T058 [US5] Implement availability, waiting, unserved, `not_picking_up`, `cloud_would_help` and `observation_behind` (from the request budget and `observer_behind_since`) in `src/core/cloud-view.ts` and the snapshot summary, deriving "can take work" from the existing pool status and runner list without changing them; make T057 pass (FR-053 to FR-058)
- [ ] T059 [P] [US5] Create `frontend/src/components/AvailabilityCard.tsx` and `frontend/src/components/UnservedJobs.tsx` on `frontend/src/pages/Dashboard.tsx`: the wording for "not picking jobs up" states that Running Man cannot move the job and lists what the operator can do; the "would help" note offers no automatic action; "figures are behind since …" when observation is slowed; tests in `frontend/src/components/AvailabilityCard.test.tsx` and `frontend/src/components/UnservedJobs.test.tsx` (FR-055, FR-056, FR-057, FR-058)

---

## Phase 9: User Story 7 — Bring more accounts under the existing GitHub App, and approve new permissions without re-creating it (P2)

**Goal**: install on another account, list installations, choose the repository from any accepted one, see granted against needed, be led through approval.

**Independent test**: a fake App with two installations of differing permissions — the list, the comparison, connecting a repository from the second, and the guidance for a restricted App.

- [ ] T060 [P] [US7] Write `src/core/installations.test.ts` first: every installation GitHub lists is returned with account, kind (`data-model.md` `github_installations.account_type`), selection, suspended and its permission comparison; exactly one is `inUse`; an installation not accepted is never asked for its repositories (the fake's log shows no token minted for it); an installation that disappears is marked gone and never used; the App's owner is shown and `createdPublic` is `null` for an App of an earlier release (FR-060, FR-062, FR-063, FR-065)
- [ ] T061 [US7] Create `src/core/installations.ts` (list with a 60 s cache, accept, comparison of granted / requested / needed using `comparePermissions`, the three links with the App-settings address marked as not confirmed) and add `GET /api/github/installations` and `POST /api/github/installations/:id/accept` to `src/routes/api.ts`; add `github.installations` (count, whether any approval is pending) to the snapshot in `src/core/snapshot.ts`; make T060 pass (FR-060, FR-063, FR-064, FR-065)
- [ ] T062 [US7] Change `src/routes/github-app.ts`: add `GET /github-app/install` (redirect to the existing App's installation page with a fresh state); make `/github-app/installed` verify the installation belongs to this App as today, mark it accepted, and set it in use **only when none is**; accept `owner=<organization>` on `/github-app/new` to register under an organization; store `data-model.md` `github_app.created_public` and `github_app.created_owner`; tests in `src/routes/github-app.test.ts`: a second installation leaves the first in use and the connected repository untouched; an installation id that is not this App's is refused; the App row is unchanged by an additional installation (FR-059, FR-062, FR-066, SC-014)
- [ ] T063 [US7] Extend `GET /api/github/repos` and `PUT /api/github/repo` in `src/routes/api.ts`: list private repositories of every accepted, not suspended installation with `installationId` and `account`; on choosing, move the installation in use; refuse with `cloud_switch_on` / `cloud_state_unknown` while the switch in the repository being left is not on own runners unless `leaveVariable` is sent (recording `repository_left_with_variable`); clear cloud readings and observations' relevance for the previous repository; today's conditions unchanged; tests in `src/routes/api.github.test.ts` (FR-061)
- [ ] T064 [P] [US7] Create `frontend/src/components/InstallationsSection.tsx` replacing the single line and lone "Re-create" button in `frontend/src/pages/Settings.tsx`: the list with "in use" / "accepted" / "not in use", permissions grouped (needed for runners; needed for the cloud switch; optional, for reading spend) with the three distinct messages and their links; "Install on another account"; the guidance for an App restricted to its owner — the owning account, the three ways forward, that making it installable by anyone cannot be undone once others installed it, and that Running Man cannot do it; the note that others may install a public App and gain nothing; "Re-create" last and worded as the last resort; the repository picker showing each repository's account; tests in `frontend/src/components/InstallationsSection.test.tsx` and `frontend/src/pages/Settings.test.tsx` (FR-059 to FR-066)

---

## Phase 10: User Story 8 — A reference workflow and a short guide for moving an existing workflow (P2)

**Goal**: a workflow that reads the variable with a safe fallback, and a guide short enough to follow in one sitting.

**Independent test**: the suite checks the reference workflow; a reviewer follows the guide on a workflow that names the own-runner labels.

- [ ] T065 [P] [US8] Create `docs/proof-workflow/running-man-switch.yml`: `runs-on` exactly as `contracts/switch-variable.md` "The line in a workflow", `permissions: {}`, a step printing `RUNNER_NAME`, `RUNNER_OS`, `RUNNER_ARCH`, `RUNNER_ENVIRONMENT` and `uname -s -m`; extend `tests/integration/workflows.test.ts`: the file parses, its fallback literal equals `buildLabels` of the default deployment label, and it asserts nothing about architecture (a destination may differ) (FR-068)
- [ ] T066 [P] [US8] Create `docs/cloud-runners.md` with the short guide "Moving an existing workflow": the one line before and after; pull requests from forks (they use the fallback — your own runners — and how to exclude them with a job-level condition); a job that needs a particular architecture (print or assert `RUNNER_ARCH` in the job; do not read it from a label); never create an organization variable of the same name; re-running a job — stated as not yet established, with a pointer to the acceptance report; every workflow reading the variable asks for the same kind of cloud runner; changing the deployment label means changing the fallback (FR-069, SC-018)
- [ ] T067 [US8] Add to `docs/cloud-runners.md` and link from a new chapter "Cloud runners and spend" in `docs/operator-guide.md`: defining destinations with two worked examples — GitHub-hosted, and Blacksmith marked in so many words as **unverified** (labels, rate, allowance and the usage-address sketch come from sources that could not be opened); the permission and how to approve it without re-creating the App; the limits of FR-021; budgets, thresholds, the budget action and why it is not a cap; usage sources, the neutral format, credentials and the optional organization permission with what it covers; installing the App on further accounts; how an organization-wide switch would fit later, and that this release covers one connected repository and its owning account (FR-001, FR-004, FR-039, FR-070)
- [ ] T068 [P] [US8] Update `README.md`, `SECURITY.md` and `docs/deploy/standalone.md`: what the new permission covers and what Running Man does with it; that two kinds of credential may now be stored (encrypted, write-only); that no environment variable was added; that the switch is not a security boundary (FR-021, FR-024, FR-046)

---

## Phase 11: User Story 9 — Accept the feature on a test repository, with redacted evidence (P1, last in sequence)

**Goal**: an export that cannot leak, a simulated acceptance run, and a report that cannot claim more than was observed.

**Independent test**: the report exists with every live row pending; the export holds no credential; the scan passes.

- [ ] T069 [P] [US9] Write `tests/integration/cloud-acceptance.test.ts`: the nine steps of User Story 9 in order against the fakes with a fake clock — own-runner job; GitHub-hosted chosen, a new job asks for its labels while an earlier queued job keeps its own; provider chosen; switched back; switch-back at the set time; spend against budget per destination with source and reading time and the budget action as chosen; own-runner minutes and saving with the rate; a change made in GitHub directly; permission absent — asserting after each the variable in the fake, the view and the change record (SC-001 to SC-010)
- [ ] T070 [US9] Create `src/core/cloud-evidence.ts` and `GET /api/cloud/evidence` in `src/routes/cloud.ts` per `data-model.md` "Redacted evidence": built from an explicit list of fields and scrubbed again as a whole; identities → `operator`; destination, account and repository names withheld unless `includeNames=1`; never a credential, a usage address or GitHub's error text; tests in `src/core/cloud-evidence.test.ts`: the export of a database seeded with tokens, addresses and names passes `scan()` from `scripts/scan-evidence.ts` and contains none of the seeded strings (FR-071, SC-013)
- [ ] T071 [P] [US9] Extend `tests/integration/upgrade.test.ts`: a 0.4.0 database with a paired Mac, a connected repository and runners is opened by this release; the fake's log shows no write and no variable; the worker protocol accepted is unchanged (FR-073, SC-016)
- [ ] T072 [US9] Update `specs/006-cloud-runners/evidence/README.md` "Automated test run" with the command, date, platform and counts of the suite — marked **simulated only** — and fill section 3 of `specs/006-cloud-runners/evidence/acceptance-report.md` (S-01 to S-11) from the run; leave every live row **LIVE VALIDATION PENDING** and the summary "NOT YET ACCEPTED"; run `bun scripts/scan-evidence.ts specs/006-cloud-runners/evidence` (FR-072)

---

## Phase 12: Polish

- [ ] T073 Add a whole-suite assertion in `tests/integration/cloud.test.ts` that, over a simulated day with jobs queued, this feature's requests never exceed 600 in any rolling hour and the reconciler's own requests are unchanged from 0.4.0 (FR-058, SC-017)
- [ ] T074 [P] Check every string the feature shows against the spec's wording rules in one pass over `frontend/src/components/Cloud*.tsx`, `frontend/src/pages/Spend.tsx` and `frontend/src/components/InstallationsSection.tsx`: "declared" wherever a destination's architecture appears; "estimate" wherever Running Man worked a figure out; "jobs queued afterwards", never "runs started afterwards"; "not a security boundary" present in every state; add missing assertions to the components' tests (FR-008, FR-021, FR-040)
- [ ] T075 [P] Search the change for `TODO`, `FIXME` and `XXX` and remove any; confirm no file under `worker/` and no file under `specs/001-*` to `specs/005-*` was changed; confirm `package.json` has no new dependency (FR-001, FR-003)
- [ ] T076 Run the full sequence of [quickstart.md](./quickstart.md) section A and fix what it finds; confirm every suite of 002–004 passes with no edit to its assertions (SC-010)
- [ ] T077 File the deferred work below as GitHub issues and replace this list's titles with their numbers (no file changes beyond this document)

---

## Dependencies

- **Setup → Foundational → stories.** T004 (migration) and T005–T007 (pure functions) block everything; T013–T015 (GitHub port and fake) block every story's tests; T018 (observer) blocks US2's estimates, US5 and US6.
- **US4 → US1**: the switch needs the reading and the access level (T022).
- **US1 → US3**: guards act on the switch (T030, T031).
- **US2 → US3 (T051 only)**: the budget action needs figures (T042). T048–T050, T052, T053 need only US1.
- **US2 → US6**: savings live in the spend module and page (T042, T047).
- **US5** needs only Foundational and US1's view (T034).
- **US7** needs T014, T015, T023; otherwise independent of the switch — it can be built in parallel with US1–US3.
- **US8** needs nothing but the contracts; it can be written at any time after Phase 2.
- **US9** comes last: T069 needs US1–US6; T070 needs every table to be in use.

## Parallel examples

- After T004: T005, T006, T007, T009, T010, T011, T016 together (different files).
- US1: T036 and T037 (frontend) alongside T029–T035 (server).
- US2: T040 and T041 (the two sources) together; T046 alongside T042–T045.
- US7 (T060–T064) and US8 (T065–T068) alongside US2 and US3 by a second pair of hands.

## Implementation strategy

1. **MVP** = Phases 1–4: the switch with honest state. Usable on its own: the operator can route new jobs and see what GitHub holds.
2. **The owner's first aim** = Phase 5: spend against a budget, working with no credential (estimates) and better with one.
3. **Safe to leave** = Phase 6: switch-back time and budget action. Do not encourage real use of a cloud destination before this phase.
4. Phases 7–10 in any order; Phase 9 early if the operator's App lacks the new permission, since it is the gentlest way to add it.
5. Phase 11, then the live acceptance of [quickstart.md](./quickstart.md) section B. The feature is **not accepted** until the report says so.

## Deferred work to be filed as issues (T077)

1. **Organization-wide cloud switch** — the same variable at organization level with per-repository override; needs Organization "Variables: write".
2. **Serve several repositories or organizations with one runner pool; organization-level runners** — today one connected repository.
3. **Route different jobs to different destinations** — several switch variables or label lists (for example ARM64 and x64 jobs at once).
4. **Automatic overflow to a cloud destination by load** — switch when jobs wait or own runners are unavailable, within a budget.
5. **Hard blocking of cloud labels through runner groups** — make the switch an enforced boundary rather than a routing aid.
6. **Read a personal account's GitHub spend through the App's user authorization** — instead of a supplied token ("Plan: read" is a user permission).
7. **Provider usage adapter once an HTTP interface is verified (Blacksmith first)** — today only the neutral address, entered figures or an estimate.
8. **Billing periods other than the calendar month; currencies other than US dollars.**
9. **Send budget and guard warnings outside the dashboard** — mail or chat.
10. **Show GitHub's own budgets beside Running Man's** — readable with the same optional organization permission.
11. **Remove or suspend an App installation from Settings.**
12. **Renumber feature 005's migration and version** — its documents say "migration 5" and 0.5.0, both now taken or contested.

## Analysis notes

`/speckit-analyze` was run on 2026-12-26 over spec.md, plan.md, tasks.md, data-model.md and the contracts. No constitution principle applies (the constitution file is the unfilled template); the hard rules of `CLAUDE.md` were checked instead and none is violated. What it found and what was changed:

| # | Finding | Severity | Change |
| --- | --- | --- | --- |
| A1 | FR-004 (scope: one connected repository; say how organization-wide would fit) had no task | medium | Cited and worded in T018 and T067 |
| A2 | SC-014 (App on a second account) had no task | medium | Cited in T062; live check C-18 already covers it |
| A3 | FR-014 was cited but "directly from one destination to another" had no test | low | Test added to T030 |
| A4 | plan.md said "six new tables"; data-model.md has seven (`github_installations` was added for accepted installations) | medium | plan.md corrected |
| A5 | research.md said the report has checks C-01 to C-24; it has C-01 to C-25 | low | research.md corrected |
| A6 | Tasks placed the secret box in a new `src/secrets.ts`; plan.md exports it from `src/github/credentials.ts` | low | T012 follows the plan |
| A7 | Tasks used `shared/spend.ts`, absent from plan.md's source tree | low | Added to plan.md |
| A8 | operator-api.md adds `github.installations` to the snapshot; data-model.md and the tasks did not | low | Added to data-model.md and T061 |

After these: 73 of 73 functional requirements and 18 of 18 success criteria are cited by at least one task; every column with a `CHECK` in data-model.md is cited by the task that creates or validates it; no task lacks a file path except the gates T001, T002, T076 and T077. Not resolved here because they need the owner: the release and migration numbers shared with feature 005 (T001), and everything marked secondary or unverified in research.md, which only the live acceptance can settle.
