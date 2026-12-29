# Research: The Whole Landscape

**Date**: 2026-12-29 · **Read at**: `main` at release 0.8.3 (commit `cf38568`). Line numbers are of that commit.

Two parts: the **audit** (R1–R4: every place where the product reads the primary repository, or
shows, counts, decides or acts for one repository or one account while several are served), and the
**decisions** the design takes from it (R5–R14).

How it was checked. Every row was read in the code. The rows marked **run** were also checked by
running the 0.8.3 server against the in-memory GitHub (`src/github/fake.ts`) with stand-in hosts:
two accounts, three repositories (one repository of a personal account as the primary one; two
repositories of an organization in one runner group), two hosts, one GitHub-hosted destination at a
declared rate, a total budget. **Simulated: it shows what the logic does, and nothing about GitHub.**
Nothing was tried against GitHub.

Classes used in the tables:

- **(a)** already the whole landscape;
- **(b)** follows the primary repository by accident of history: nothing at GitHub makes it so;
- **(c)** one repository or one account by nature at GitHub. For these the table says what "the whole
  landscape" should mean.

"A second repository" below means any served repository that is not the primary one.

---

## R1. What the run showed

Set up: 5 minutes of a cloud-labelled job in the primary repository, 10 minutes of one in a second
repository; one finished own-runner job in the primary repository and one in a second repository;
three jobs waiting for labels no host offers, one in each repository; one job running for the group.

| Asked | Answer of 0.8.3 | What is true |
| --- | --- | --- |
| Spend, GitHub-hosted, this month | **$0.03, 5 minutes**, "observed in <primary> only" | 15 minutes were used; the 10 of the second repository are stored in `job_observations` and not added |
| Jobs waiting more than two minutes (Availability card) | **1** | 3; the rows of the table "Serving 3 repositories of 2 accounts" say "1 waiting" and "2 waiting" beside it |
| "N jobs are waiting for them" (Availability card) | of the primary repository only | — |
| Jobs "the switch did not route" | of the primary repository only; `routed` is never told for another repository (stored as unknown) | — |
| Own runners, headline of the Spend page | **1 job, 3 minutes**, of the primary repository; by host: of the primary repository | 2 jobs, 6 minutes; said one line lower as "Every repository served" |
| Cloud switch | one variable, in the primary repository | the second and third repository have none that Running Man reads or writes |
| GitHub's billing figures | asked for the primary repository's owner only | the organization's are never asked for |
| Heartbeat | settable for the primary repository only | — |
| Page header | the primary repository's name, tagged "primary" | — |

So: **allocation is whole-landscape (a slot does go to the organization's waiting jobs), and the
money and the "what is waiting" cards are not.** The wording on the cards is honest in small print
("Jobs are those of <primary> only", "observed in <primary> only"); the headline figures above the
small print are not the landscape's.

Screenshots of 0.8.3 in this state are in the session's scratch folder (`land-shots/`,
`today-home-1440.png`, `today-spend-1440.png`, `today-settings-1440.png`); they are not kept in the
repository.

---

## R2. Audit: server

### Settings, credentials, the "primary" itself

| # | Where | Today | Class | A second repository today | Whole landscape |
| --- | --- | --- | --- | --- | --- |
| S1 | `src/db/schema.ts:78-79` `settings.repo_id`, `repo_full_name`; `src/db/settings.ts:36` | The one connected repository of 0.6.x: "the primary repository" | b | Not it | Internal only: "the first repository", never shown; see R6 |
| S2 | `src/db/schema.ts:507-508` `settings.primary_installation_id`; `src/github/credentials.ts:149-151, 172-200, 294-304, 365-370` | "The installation in use": every GitHub call that names no installation goes through it | b | Reached through its own installation, passed explicitly | Internal default while the uniform path is built (R6); no call should need a default at the end |
| S3 | `src/core/targets.ts:122-127` `isPrimaryTarget`; `:134-145` `isSingle`; `:934-962` `syncPrimaryTarget`; `:970-973` `placeOfRunner` | The primary repository's own repository-level target is asked about "as 0.6.x asked": by name alone, with `core.access`, `core.listing`, `core.requests` | b | Has its own monitor, listing and request budget in `core.targets.*` | One path for every target (increment F) |
| S4 | `src/core/targets.ts:356-363` | The primary repository is never left without a target: taken out of a group it gets a row of its own | b | Is simply stopped, with a notice | Every repository behaves as "a second repository" does |
| S5 | `src/core/targets.ts:556-562` (`409 primary_repository`), `src/routes/api.ts:204-298` `PUT /api/github/repo`, `:339-341` (`409 no_primary_repository`), `:310` (an App that "serves the primary repository" cannot be removed) | The primary repository cannot be unticked; the first repository must be connected in Settings before any can be added on the dashboard | b | Ticked and unticked freely | Any repository can be removed, the last one included; the first is added where the others are (R6) |
| S6 | `src/core/installations.ts:83-102, 166, 180, 218-222` `permissionsInUse`; `:121` `inUse` | "In use for the primary repository"; the permission comparison shown on the Cloud card and for the heartbeat is the primary installation's | b | Its installation's permissions are listed in Settings only | Permissions per installation, shown where a feature needs them for that account |
| S7 | `src/core/spend.ts:272-277` `accountTypeInUse` | Kind of the account that owns the primary repository | b | — | Per account |

### The pool, allocation, registrations

| # | Where | Today | Class | A second repository today | Whole landscape |
| --- | --- | --- | --- | --- | --- |
| P1 | `src/core/demand.ts:36-50`, `src/core/capacity.ts` (shares per target) | Waiting jobs per target and host kind; slots move to where jobs wait | **a** | Served; **run**: a runner was registered for the group and took its job | — |
| P2 | `src/core/snapshot.ts:654-695` `targetsView`: runners, waiting, state, rate per target | Every target | **a** (waiting is one sum per target, not per repository) | Counted in its target's row | Add per-repository waiting, running, served today (R8) |
| P3 | `src/core/snapshot.ts:613-633` `pool`, `hosts`, `runners`, `recentRunners`; `:637-642` `targetOfRunner` | Every host and runner, each with the target it serves; a group's runner names the repository once it has a job | **a** | Listed | — |
| P4 | `src/core/reconciler.ts:373-381` one listing per place; `:415-423` targets | Every place is listed | **a** | Listed | — |
| P5 | `src/core/listing.ts:81-83`; `src/core/snapshot.ts:497-527` `counts` | "The counts of the dashboard are the primary repository's": `core.listing`; with other places, `unrecognised: 0` is written without looking | b | Its registrations are counted as owned; a registration there that looks like ours and is not is **never reported** | Unrecognised registrations looked for in every place |
| P6 | `src/core/snapshot.ts:541-554` `unrecognised` | Registrations "not ours, not touched" from the primary repository's listing only; the link goes to the primary repository's settings | b | Not looked for | Every place, each with its own link |
| P7 | `src/core/snapshot.ts:570-603` `lastRevocation` (`:581` `core.listing`) | After a revocation, "GitHub status" of an outstanding registration is read from the primary repository's listing | b | Reads "unknown" for a runner of another target | Each from its own place's listing |
| P8 | `src/core/reconciler.ts:350-357, 404-409` | A drain waiting for GitHub, and a host waiting for GitHub to answer, ask the primary repository first | b (0.7.0 added every other place for drains: `capacity.ts:55-70, 577-580`) | Its listing is asked too | One rule for every place |
| P9 | `src/core/access.ts:45`; `src/core/snapshot.ts:320-325, 617-622`; `src/core/listing.ts:94-98`; `src/core/claim.ts:24-34` | `snapshot.github.accessOk` and `missing` answer for the primary repository; `capacityView` puts its refusal on every host | b | Its own state is on its target row | "Connection" is per account and App; nothing on a host for one repository's trouble while others can be served |
| P10 | `src/core/start.ts:25-38`, `src/core/lifecycle.ts:32-35` `repoName` | A runner with no target is the primary repository's; its name follows a rename | b | Named from `target_repositories` | One rule |
| P11 | `src/core/capacity.ts:556-558` | "Untrusted" with several targets is "no target may be served" | **a** | — | — |

### Jobs: observing, waiting, unserved, routing

| # | Where | Today | Class | A second repository today | Whole landscape |
| --- | --- | --- | --- | --- | --- |
| J1 | `src/core/job-observer.ts:110-131` `observeJobs`, `:139-170` `observeServed` | Every served repository is observed, each within its installation's request budget; the primary one with the cursors kept in `cloud_settings` | **a** for the looking; b for where the cursors live | Observed; less often the more repositories share an installation | — |
| J2 | `src/core/cloud-guards.ts:95-96` `cloudTick` returns when there is no connected (primary) repository | Observation, usage reading and the heartbeat all stop | b | **Not observed at all** while the primary repository is missing or its App is not installed | The tick runs for whatever is served |
| J3 | `src/core/job-observer.ts:72-96` `record` (`:84-85`), `:99-107`, `:261` `settleRouting` | Whether the switch routed a job is told for the primary repository only: "The switch variable is the primary repository's" | c (follows the switch) | `routed` stays unknown; **run**: every job of the other two repositories | Follows the switch of that repository (R9) |
| J4 | `src/core/cloud-view.ts:180-190` `assemble` | `queued = queuedJobs(primary)`: `availability.waiting`, `oldestWaitingSince`, `unserved`, `notRouted` | **b** | **Not counted, not listed** (**run**: 1 shown of 3) | Every served repository, each job with its repository |
| J5 | `src/core/cloud-view.ts:213-236` warnings `not_picking_up`, `cloud_would_help`, `not_routed` | Built from J4 | b | Never raised for it | From every repository, naming it |
| J6 | `src/core/cloud-view.ts:244` `observation_behind`; `:309-314` `observation` | The primary repository's cursors and `core.requests` (the primary installation's request count) | b | Behind or not, it is not said here (it is in `ownRunners.all`) | Per repository, rolled up as "complete for N of M" |
| J7 | `src/core/cloud-view.ts:155-175` `jobView` | Which hosts carry a job's labels | **a** in what it computes | Not called for its jobs (J4) | — |

### The cloud switch

| # | Where | Today | Class | A second repository today | Whole landscape |
| --- | --- | --- | --- | --- | --- |
| C1 | `src/core/cloud-switch.ts:83` `connectedRepo`; `:165-198` `readOnce` (`:177` `getVariable(repo.fullName, …)`); `:364` write; `:373, 489` | One Actions variable, in the primary repository; one state in `cloud_settings` (`src/db/schema.ts:273-310`) | **c**: a variable belongs to one repository, or to one organization | **No switch.** Its workflows read their own variable, which Running Man neither reads nor writes | One switch that acts on many; state per repository, rolled up (R9) |
| C2 | `src/core/cloud-switch.ts:85-92` `stateFrom`; `:203-206` | "Repository gone" for the switch is the primary repository's access | b | — | Per repository |
| C3 | `src/core/cloud-guards.ts:30-80` switch-back; `:70-83` budget action | Act on the one variable | c | Not switched back | Each repository that is not on own runners, each confirmed (R9) |
| C4 | `src/routes/cloud.ts:66-109` `POST /cloud/refresh`, `PUT /cloud/switch`, `PUT /cloud/switch-back` | No scope: the primary repository | c | — | A scope: everything, an account, a repository |
| C5 | `src/core/cloud-view.ts:293-297` `repository`, `variableName`, `workflowLine` | One name for the variable; the workflow line is the same for every repository | **a** for the name and the line | The line works there too once a variable exists | One name everywhere (R9) |
| C6 | `src/routes/api.ts:252-275` | Leaving the primary repository while its switch is not on own runners needs a confirmation | b | — | Asked when a repository stops being served while its switch is on cloud |
| C7 | `src/core/cloud-switch.ts:57-70` own label sets | Every host and kind | **a** | — | — |
| C8 | `cloud_destinations` (`src/db/schema.ts:311-331`) | Destinations are defined once | **a** | The same destinations would apply | — |

### Spend, budgets, usage sources, savings

| # | Where | Today | Class | A second repository today | Whole landscape |
| --- | --- | --- | --- | --- | --- |
| M1 | `src/core/spend.ts:72-99` `parts` (`:88` `minutesAskedFor(primary)`), `:162` | The estimate of a destination's spend: observed minutes of the primary repository × the declared rate | **b** | **Its cloud minutes are observed, stored and not counted** (**run**: 5 of 15 minutes) | Every served repository; per repository and per account beneath |
| M2 | `src/core/context.ts:131-139` billing account; `src/usage/github-billing.ts:98-160`; `src/core/spend.ts:42-66` `readUsage` | GitHub's billing figures are read for the account that owns the primary repository | **c**: GitHub bills an account | Its account is never asked, unless it is the same account | One reading per account that has a served repository (R10) |
| M3 | `src/core/spend.ts:101-131` `budgetsNow`, `evaluateSpend`; `cloud_settings.budget_total_micros`, `cloud_destinations.budget_micros` | A total budget and one per destination, compared with M1 or M2 | b (the figures) | Counted only if its account is the primary one's and GitHub reports for the account | A budget per account, one per destination, one overall (R10) |
| M4 | `src/core/spend.ts:133-149` `spendSummary` → `snapshot.cloud.spend` | The Cloud card's "Spend this period" | b | As M1–M3 | The overall figure |
| M5 | `src/core/spend.ts:193-207` `ownRunners.jobs`, `minutes`, `byHost` (`:198`) | Own-runner jobs, minutes and saving of the primary repository; **by host: the primary repository only** | **b** | Counted in `all`, not in the headline nor by host | The headline and by host are of every repository |
| M6 | `src/core/spend.ts:210-234` `ownRunners.all` | Per repository, per account and in total, with each one's completeness | **a** | Counted (**run**) | Becomes the figure, not a second line |
| M7 | `src/core/spend.ts:158, 173, 246` `account`, `repository`; `src/core/cloud-view.ts:321-329` `githubUsage.account` | One account, one repository named on the Spend page and in Settings → Usage sources | c | — | A list of accounts, each with how its figures are read |
| M8 | `cloud_settings.github_usage_via`, `github_token_*` (`src/routes/cloud.ts:259-323`) | One way of reading GitHub's figures and one stored token | c: a token reads the accounts it was given | — | Per account (R10) |
| M9 | `cloud_settings.comparison_destination_id` | The rate savings are estimated at | **a** | Same rate | — |
| M10 | `src/core/cloud-evidence.ts:28-45` | The redacted record withholds the primary repository's name and owner | b | Its name is withheld only where the pool evidence lists served names (`evidence.ts`) | Every served name withheld |

### Heartbeat

| # | Where | Today | Class | A second repository today | Whole landscape |
| --- | --- | --- | --- | --- | --- |
| H1 | `src/core/heartbeat.ts:50-56, 160-170, 252, 290-296`; `src/db/heartbeat.ts:15-39`; `src/routes/api.ts:433-443` | One setting, kept with the repository it was set for; it applies only while that repository is the primary one | **c**: a workflow is dispatched in one repository, and a router there reads that repository's runs | **Cannot have one** | A setting per repository that wants one; a list, rolled up (R11) |
| H2 | `src/core/heartbeat.ts` `localReason`, `hostAvailability` | "Can a runner take it": any host, or those with the named label | b: it does not ask whether a runner *of that repository's target* is idle | — | Idle runner of that repository's account or repository |
| H3 | `src/core/heartbeat.ts:58-61` `permission` | The primary installation's "Actions: Read and write" | b | — | That repository's installation |

### Records for sharing

| # | Where | Today | Class | A second repository today | Whole landscape |
| --- | --- | --- | --- | --- | --- |
| E1 | `src/core/evidence.ts:94-103, 184-191, 254-265` | Names withheld: the runner's, the primary repository's, and every served name | **a** | Withheld | — |
| E2 | `src/core/evidence.ts:272-273` | Link to a run built from `runner.repoFullName` | b | **A runner of an organization's group has an empty repository name** (`start.ts:28`): the link has no repository in it | Use the repository the job was found in |

### What is not there

- **Webhooks**: none. `src/routes/github-app.ts:70-71` creates the App without a hook; everything is polled.
- **Notifications**: none (issue #30 is open).
- **Worker protocol**: nothing is scoped to a repository. A worker receives a single-use runner
  configuration and never a repository name (`src/core/dispatch.ts`, `src/routes/worker.ts`;
  `protocol/host-lifecycle/` names none). **(a)**, and nothing in this feature changes it.

---

## R3. Audit: operator API

| # | Route | Today | Class | Whole landscape |
| --- | --- | --- | --- | --- |
| A1 | `GET /api/state` → `repo`, `github.owner`, `github.accessOk`, `github.missing` | The primary repository and its access | b | Kept for older tabs for one release, then removed; nothing new reads them |
| A2 | `GET /api/state` → `targets[].primary`, `targets[].repositories[].primary`; `GET /api/github/repos` → `primary`; `GET /api/github/apps` → `primary` | Marks the primary one | b | Not sent once nothing acts on it |
| A3 | `GET /api/state` → `cloud` (state, pending, switch-back, warnings, availability, unserved, spend), `heartbeat` | The primary repository's | b/c | Roll-ups with counts; detail from `/api/cloud` |
| A4 | `PUT /api/github/repo` | Connects the first repository, or chooses the primary one | b | Kept as "serve this as the first repository" for a caller of an earlier release; not used by the page |
| A5 | `PUT /api/served-repositories` | Refuses until a primary repository exists; refuses to remove the primary one | b | Serves the first one too, and removes any |
| A6 | `GET /api/cloud`, `POST /api/cloud/refresh`, `PUT /api/cloud/switch`, `PUT /api/cloud/switch-back`, `PUT /api/cloud/variable-name` | The primary repository's variable | c | A scope on each; per-repository states in the view |
| A7 | `GET /api/cloud/spend` | M1–M7 | b/c | Per account and per repository; a scope parameter |
| A8 | `PUT /api/cloud/budget`, `PUT /api/cloud/github-usage`, `POST /api/cloud/destinations/:id/readings` | One total, one account's source, figures entered for one account | c | An account on each |
| A9 | `PUT /api/heartbeat`, `POST /api/heartbeat/retry` | The primary repository's | c | A repository on each |
| A10 | `GET /api/cloud/evidence` | The primary repository's switch record | c | Every repository's, names withheld |
| A11 | `PUT /api/targets/:id`, `POST …/group/restore`, `POST …/group/move`, hosts, pairing, runners | By target, host or runner | **a** | — |

---

## R4. Audit: dashboard, documents, first run

| # | Where | Today | Class | A second repository today | Whole landscape |
| --- | --- | --- | --- | --- | --- |
| U1 | `frontend/src/pages/Dashboard.tsx:21` | The header shows the primary repository's name, tagged "primary" when there are several | **b** | Not in the header | No repository in the header: counts of hosts, runners, repositories and accounts |
| U2 | `Dashboard.tsx:22-29` metric rail | Hosts, wanted, idle, busy | **a** | Counted | Add jobs waiting |
| U3 | `components/HostList.tsx`, `HostCard.tsx`, `CapacityCard.tsx:12-13` | Every host; "Connect GitHub and select a repository first" blocks capacity while there is no primary repository | **a**, but for that one gate | — | The gate is "nothing is served yet" |
| U4 | `components/TargetList.tsx:231` | The table of accounts is hidden until a primary repository exists; `:138-139, 181-187` "primary" tags, "Change the primary repository", and the note of what acts on it | b | Shown without the tag | No tag, no note, no link |
| U5 | `components/RunnerList.tsx:46-70` | "Serves" column once there are several targets | **a** | Named | Always part of each runner's line |
| U6 | `components/CloudCard.tsx:28-37, 79` | "Cloud switch · <primary>"; "Connect a repository first" | c | None | Roll-up on the home page; the control on its own page (R9) |
| U7 | `components/AvailabilityCard.tsx:16, 60-67` | Hidden without a primary repository; waiting and unserved jobs "of <primary> only"; request count of the primary installation | b | Not listed | Every repository's jobs, each naming its repository |
| U8 | `components/HeartbeatLine.tsx`, `HeartbeatSettings.tsx:78-79` | One line; "for <primary>" | c | — | "On for N repositories", and the ones in trouble |
| U9 | `components/RecoveryCard.tsx` | Last revocation; per-host recovery | **a**, but for P6, P7 | — | — |
| U10 | `components/ConnectionCard.tsx:9-17` | "GitHub connection: <primary>", "connected, runner access OK" | b | Its trouble is on its row only | No card: each account's row says how it is reached and whether it answers |
| U11 | `pages/Spend.tsx:127`, `components/SavingsCard.tsx:20, 34-52`, `SpendTable.tsx:35, 46, 51, 103` | "Jobs of <primary>…", "observed in <primary> only", "for the whole account <primary's owner>" | b/c | In "Every repository served" only | Overall first; by account; by repository |
| U12 | `pages/Settings.tsx:32-141` "Primary repository" section; `:79-83` "The cloud switch, the budgets and reported spend now act on …" | Chooses the primary one | b | Can be made primary | Section removed (R6) |
| U13 | `components/InstallationsSection.tsx:45, 253, 257` | "in use for the primary repository", "serves the primary repository" | b | "serving repositories" | "serving N repositories" for all |
| U14 | `components/ServeDialog.tsx:112-120, 138` | The primary repository's tick is disabled: "primary: changed in Settings" | b | Ticked freely | Every tick is free |
| U15 | `components/UsageSourceForm.tsx:137-149`, `BudgetForm.tsx`, `CloudSettings.tsx:84`, `DestinationForm.tsx:90` | One account, one total | c | — | Per account |
| U16 | `pages/RunnerRecord.tsx` | One runner, with whom it serves | **a** | — | — |
| U17 | First run: Settings → create and install an App → **Primary repository** picker → dashboard → **Add repositories** | Two places to say what is served | b | — | One: **Add repositories** |
| U18 | `docs/several-repositories.md` ("What still acts on one repository"), `docs/cloud-runners.md:3, 34, 244, 276, 331`, `docs/availability-heartbeat.md:30, 159, 222`, `docs/operator-guide.md:214-249, 319-354, 479`, `README.md:4, 23, 51`, `docs/mac-worker.md:45`, `docs/linux-worker.md:150` | "the connected repository", "the primary repository", "one repository" | b | — | Rewritten with each increment that makes them untrue |

---

## R5. The owner's words decide the page

"The dashboard should be our entire landscape (not just one repo or just one org)." and, right after:
"It should be our entire collection of runners and the repos/orgs that are configured to send jobs to
those runners."

**Decision.** The home page is two things: every runner, and every repository and organization that
sends jobs to them, with the link between the two readable. Spend, the cloud switch and availability
are rolled up beneath and acted on elsewhere. No repository or organization is "the" one.

**Rejected.** (1) Keeping the present page and only removing the name from the header: the right-hand
cards would still be one repository's. (2) A page per account with a switcher that always has one
account selected: that is "the" one again, one level up. (3) Leading with spend, the owner's first
priority overall: the owner said what this page is, and it is the runners and who sends jobs.

## R6. The end of "primary"

What `settings.repo` still decides at 0.8.3, and when each goes:

| It decides | Goes with |
| --- | --- |
| The name in the header; tags; the Settings section; the disabled tick | A |
| Which jobs count as waiting; which cloud minutes are estimated; savings by host | B |
| Which variable is the switch; which jobs are told "routed" | C |
| Which account's billing is read; whose kind is asked | D |
| Which repository may have a heartbeat | E |
| The 0.6.x path for one target (`isPrimaryTarget`, `core.access`, `core.listing`, `core.requests`, cursors in `cloud_settings`); whether the tick runs at all; the first repository being connected in Settings | F |

**Decision.** "Primary repository" stops being shown in increment A and stops deciding anything the
operator can see by the end of E. The column stays as **an internal pointer to the first repository**
until F makes every target go one way; then it is unused and left in place (columns are not dropped:
an earlier release must still open the database after a roll-back).

What needs a default, and what gets it:

- **First run.** "Add repositories" serves the first repository as it serves the tenth. Internally
  the first one fills the pointer while it exists.
- **An installation with one repository.** Nothing is asked: with one repository every roll-up is
  that repository's figure, shown without a breakdown (R13).
- **API.** `snapshot.repo`, `github.accessOk` and `PUT /api/github/repo` stay for one release for an
  open tab or a script of an earlier release, documented as deprecated, then go.
- **Migrations.** Additive only. Each new table is filled from what the primary repository had, so
  the day after the upgrade everything reads as the day before.

**Rejected.** Removing the column and the 0.6.x path first: it is the riskiest change (every
single-repository installation runs on that path), it shows the owner nothing, and a roll-back to
0.8.x would meet a database without a repository.

## R7. Scope: a selector, not sections

**Decision.** One control on the home page, "Show: Everything / an account / a repository". It
filters both lists and the metric rail. It is in the address (`?scope=account:<login>` or
`?scope=repository:<owner>/<name>`), so a view can be bookmarked and shared, and the last choice is
remembered in the browser. A scope that no longer exists falls back to Everything and says so. With
one repository served there is no selector. The cost tiles are always of everything and say so when
a scope is chosen. The same parameter is taken by the Cloud and Spend pages.

**Rejected.** Sections per account: with ten repositories the page is long before anything is found,
and a host belongs to no account, so the runners could not be placed. Tabs per account: one is
always selected.

**The Activity panel** (0.9.0, its own host selector) is not changed here. Its jobs-waiting and
runners charts could later follow "Show"; CPU and memory are a host's and cannot be divided by
account. That is listed as deferred work, not designed.

## R8. The link between runners and who sends jobs

Facts of the product that the page must not blur:

1. A runner is registered for **one target at a time**: one organization's runner group, or one
   repository. Idle, it can take only that target's jobs.
2. **Every host can serve every target**, for the kinds it offers: capacity is one pool and a slot
   nobody needs is re-registered where jobs wait. (Limiting a target to chosen hosts is deferred work
   of 010.)
3. A group's idle runner serves whichever of the group's repositories asks first; which repository a
   busy one serves is known once its job is found.

**Decision.** On the runners' side each runner is one line: busy with which repository and run, or
ready for which account or repository. On the other side each account says how it reaches the pool
(runner group or each repository on its own; through which App), and each repository its waiting
jobs, what is running and on which host, and what it was served today; a group's runners are stated
once for the group. Pointing at either side marks its counterpart, and "Show" filters both. One
sentence under the runners states fact 2. A waiting job that no host's kind can take says which kind
is missing.

No colour is given to accounts: in this console colour is for state only.

## R9. The cloud switch across the landscape

Read from GitHub's documentation, **not tried**: an Actions variable can be set for a repository or
for an organization; an organization's variable can be limited to selected repositories; where both
exist the repository's wins; a workflow reads either with the same `vars.<NAME>`. An App writes an
organization's variable with the organization permission "Variables: Read and write". A personal
account has no account-level variables.

**Decision.**

- **One variable name everywhere**, so the line a workflow author writes never depends on where the
  switch is kept: `runs-on: ${{ fromJSON(vars.RUNNING_MAN_RUNS_ON || '<own labels>') }}`, as today.
- **An organization served from a runner group: one organization variable**, limited to exactly the
  repositories of the group. One write switches them all. It needs a permission the App does not
  request today; until the organization grants it, its repositories are switched one by one, exactly
  as 0.8.2 handles the missing permission for a runner group: said on the row, with the move offered
  once it can be made, never done by itself.
- **A repository's own variable overrides its organization's.** Running Man reads both. It writes a
  repository's variable only when the operator switches that one repository apart from its
  organization, and "Follow the organization again" deletes it. One it did not write is shown as
  "set in the repository, not by Running Man" and is not touched unless the operator says so.
- **A personal account: one variable per repository.**
- **State is per repository**: what its workflows would read now, derived only from readings. The
  roll-up is a count ("9 of 10 repositories on own runners") and the exceptions by name. Repositories
  in different states are never summarised as one.
- **One control applied to many.** The operator chooses a scope (everything, an account, a
  repository) and a destination. Running Man makes the smallest set of writes, reads each back, and
  shows each as confirmed or not, with the reason. A failure for one neither undoes nor hides the
  others; nothing is retried silently. Switch-back times and the budget action apply to every
  repository not on own runners in their scope, each confirmed and each overdue on its own.

**Rejected.** A variable per repository everywhere (010's first plan): ten writes to switch one
organization, ten places to drift. One organization variable open to all its repositories: it would
route repositories Running Man does not serve.

## R10. Spend, budgets and credit across accounts

GitHub bills an **account**. A repository has no bill.

**Decision.**

- **A figure per account and destination**, chosen as today: reported by the source if there is one,
  else entered, else estimated from observed minutes, each with its basis and time. The estimate is
  built from **every** served repository of that account.
- **How GitHub's figures are read is set per account**: through that account's installation (an
  organization that granted it), with a read-only token stored for that account, or not at all.
- **Budgets**: one optional budget per account, the per-destination budgets as today, and one
  overall. The included allowance ("credit") of GitHub-hosted minutes is per account.
- **The overall figure** is the sum of the accounts' figures, in US dollars (GitHub bills in US
  dollars; other currencies are issue #53). An account that could not be read marks the total
  "incomplete": it is never counted as zero.
- **A reported figure covers the whole account**, including repositories Running Man does not serve.
  That is said beside it, as today.
- **The budget action** switches back the repositories of the account whose budget was reached; the
  overall budget switches back all.
- **Savings** are per repository, per account and overall already; the overall becomes the headline,
  and "by host" counts every repository.
- **Upgrade**: the existing total budget becomes the overall budget; the existing way of reading
  GitHub's figures, and the stored token, become those of the account that owns the repository that
  was primary.

## R11. Availability and the heartbeat

- "Can the pool take a job" is a property of hosts and is whole-landscape already. What is added:
  **can a job of this account be taken now** (it has an idle runner, or a slot can move to it), and
  **waiting jobs of every repository**. The roll-up: "Every account has a runner ready", or the
  accounts that do not.
- **The heartbeat is per repository by nature.** It becomes a list: off everywhere unless turned on;
  each with its own workflow, branch, interval and label; each dispatched only while a runner of
  **that repository's** account or repository is idle; each within its installation's request
  allowance. The roll-up: "on for N repositories", and any that is stopped or failing, by name.
  Nothing is installed on any host for it.

## R12. A page for the switch

The Cloud and Availability cards are the two tallest things on today's home page and both are one
repository's. With a state per repository they are a table, not a card.

**Decision.** A **Cloud** page beside Spend holds: where new jobs go for each account and repository
with the switch, switch-back times, waiting and unrouted jobs with their repository, and the
heartbeat list. The home page keeps one tile that rolls it up and links there. Destinations, usage
sources and budgets stay in Settings.

**Rejected.** Keeping both cards on the home page with a selector inside each: two more scopes to
keep in mind beside "Show".

## R13. One repository

An installation with one repository must not read as a roll-up of one. **Decision**: no "Show"
selector; the header says "1 host · 2 runners · 1 repository"; the right-hand list is one block with
the repository's full name; tiles show the figure without a per-account list ("Own runners", not
"1 of 1 repositories on own runners"); nowhere does the word "account" introduce a breakdown.

## R14. Order

A first, because it is what the owner asked for and needs no migration; B next, because it is where
figures are silently short today and it too needs no migration; C to E are the three things that
are one repository's or one account's at GitHub, each with its migration and its live check; F last.
See plan.md.
