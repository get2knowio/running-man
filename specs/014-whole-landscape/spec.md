# Feature Specification: The Whole Landscape — Every Runner, and Everyone Who Sends Jobs to Them

**Feature Branch**: `claude/whole-landscape` (feature directory `014-whole-landscape`)

**Created**: 2026-12-29

**Status**: Draft. Audit and design only: no product code. Every decision below that is not in the owner's own words is marked "decided by the design, for the owner to confirm".

**Input**: The owner's words, typed 2026-12-29 after looking at the lab's dashboard, which showed one repository:

- "The dashboard should be our entire landscape (not just one repo or just one org)"
- "It should be our entire collection of runners and the repos/orgs that are configured to send jobs to those runners."

On record from earlier features: "Runners should not be limited to just a single org"; "worker capacity can be grouped and allocated to N number of orgs"; first priority is reporting spend against credit or budget, second is runner availability; several hosts across operating systems and architectures are expected.

## Overview

Running Man began by serving one repository. Releases 0.7.0 to 0.8.2 made one pool of hosts serve several repositories of several accounts (010). The pool is shared properly: a slot goes to whichever account has jobs waiting. But one repository is still **the** one. Its name is in the header of the home page. The cloud switch is its variable. The budgets and reported spend are its account's. Only it may have a heartbeat. Only its waiting jobs are listed. Settings has a section to choose it.

The audit ([research.md](./research.md)) found more than wording. With two accounts and three repositories, run against a stand-in GitHub:

- cloud minutes used by the other two repositories were observed and **not counted** in spend (5 of 15 minutes shown);
- of three jobs waiting, the Availability card listed **one**;
- the other two repositories had **no cloud switch**, and GitHub's billing was never asked for the second account.

This feature makes the dashboard the whole landscape, in two senses:

1. **The home page** is the entire collection of runners, and every repository and organization configured to send jobs to them, with the link between the two readable. No repository is in the header. Spend, the cloud switch and availability are rolled up beneath it.
2. **Every feature that followed the primary repository** either counts everything (where nothing at GitHub made it one repository's), or becomes a roll-up over what GitHub keeps per repository or per account: a switch per repository that one control can set for many; spend and budgets per billing account with an overall figure; a heartbeat per repository.

"Primary repository" stops being a word the operator ever reads.

A mock-up of the home page with invented data, for one repository, for two accounts with three repositories and a runner group, and for ten repositories of three accounts: [mockups/home.html](./mockups/home.html).

## Clarifications

### Session 2026-12-29

**The owner's words** (verbatim):

- Q: What should the dashboard be? → A: "The dashboard should be our entire landscape (not just one repo or just one org)"
- Q: Meaning what, on the page? → A: "It should be our entire collection of runners and the repos/orgs that are configured to send jobs to those runners."

**Relayed by the coordinating session with the second sentence** (the owner's intent as passed on, not a quotation): the home page is two things, side by side or stacked — every host, every kind, every runner, busy or idle, whoever it is serving; and every repository and organization configured to send jobs to them: what each is, how it reaches the pool (repository-level or an organization's runner group, through which App), its demand now, what it has been served, and anything wrong with it. No repository or organization is "the" one. The link between the two must be readable: which runners are serving whom now, and which repositories a host or kind can take jobs from. Spend, the cloud switch and availability are secondary on this page: rolled up, not leading.

**Decided by the design, for the owner to confirm** (ranked by how much rests on each):

1. **The home page is two lists and a strip.** Left: runners, grouped by host, one line per runner saying whom it serves. Right: accounts, each with how it reaches the pool and one line per repository (waiting, running, served today, runners now). Beneath: four tiles (spend against budget, minutes still on cloud runners, minutes run on own runners, where new jobs go). Side by side from 1180 pixels, stacked below. *Decided by the design, for the owner to confirm.*
2. **"Primary repository" is removed from everything the operator reads**, at once. It survives only as an internal pointer to the first repository until the last increment, and decides nothing visible after increment E. *Decided by the design, for the owner to confirm.*
3. **The cloud switch: one organization variable per organization served from a runner group**, limited to the group's repositories; a repository's own variable overrides it; a personal account has one variable per repository; one variable name everywhere so workflows never change. One control sets many, each write read back. It needs one more organization permission, asked for as the runner-group permission was. *Decided by the design, for the owner to confirm. Read from GitHub's documentation; not tried.* **Owner, 2026-12-31: confirmed — one switch per organization (an organization variable) with repository overrides (#141).**
4. **Spend and budgets are per billing account**, because GitHub bills accounts: a figure and an optional budget per account, the existing per-destination budgets, and one overall figure and budget in US dollars. An account that cannot be read makes the total "incomplete", never smaller. *Decided by the design, for the owner to confirm.* **Owner, 2026-12-31: confirmed — per billing account with one overall figure in US dollars; built after the cloud switch of decision 3 (#142).**
5. **Counting everything comes before the new controls**: increment B makes waiting jobs, the spend estimate and savings count every served repository, with no migration. The spend figure will go **up** on the day of that upgrade wherever a second repository has used cloud minutes. *Decided by the design, for the owner to confirm.*
6. **A "Show" selector** (everything, an account, a repository) filters the home page; it is in the address and remembered. Not sections, not tabs. *Decided by the design, for the owner to confirm.*
7. **A Cloud page** takes the switch, the waiting-jobs detail and the heartbeat list off the home page. *Decided by the design, for the owner to confirm.* **Owner, 2026-12-31: confirmed — the switch is on its own Cloud page (#141).**
8. **The heartbeat becomes a list, one per repository that wants one**, each dispatched only while a runner for that repository is idle. *Decided by the design, for the owner to confirm.* **Owner, 2026-12-31: dropped — no heartbeat per repository; automatic routing replaces it (#151), built after scale sets are live and brought forward only if a live check shows a job fails when nothing is listening (#143).**
9. **With one repository nothing reads as a roll-up**: no selector, no per-account lists, no "1 of 1". *Decided by the design, for the owner to confirm.*
10. **Accounts get no colour.** Colour stays for state; the link between runners and repositories is made by words, by pointing, and by "Show". *Decided by the design, for the owner to confirm.*

## User Scenarios & Testing *(mandatory)*

Increments: **A** the home page; **B** count everything; **C** the cloud switch for everything; **D** spend and budgets per account; **E** the heartbeat per repository; **F** the first repository becomes a repository like any other.

### User Story 1 - See every runner and whom it serves (Priority: P1, increment A)

The operator opens the dashboard and sees every host, the kinds it offers, and every runner on it: busy with which repository and run, or ready for which account or repository.

**Why this priority**: It is the first half of what the owner asked for.

**Independent Test**: With stand-ins — three hosts, an organization's group and a personal repository — every runner appears once, a busy runner names the repository of its job, an idle one names what it is registered for, and the counts in the header equal the lines.

**Acceptance Scenarios**:

1. **Given** seven runners on three hosts serving two accounts, **When** the page loads, **Then** seven runner lines are shown under their hosts, and the header reads "3 hosts · 7 runners · 3 repositories of 2 accounts" with no repository's name.
2. **Given** a runner of an organization's group that has taken a job, **When** the job is found, **Then** its line names the repository and links to the run.
3. **Given** a host that is not in contact, **When** the page loads, **Then** its runners are shown as not confirmed, and it is listed under what needs a look.
4. **Given** a host that offers two kinds, **When** the page loads, **Then** its runners are grouped by kind.

### User Story 2 - See everyone who sends jobs here, and how (Priority: P1, increment A)

The operator sees every account and repository configured to send jobs to the pool: organization or personal account; runner group or each repository on its own; through which App; for each repository what is waiting, what is running and where, and what it was served today; and anything wrong.

**Why this priority**: It is the second half of what the owner asked for.

**Independent Test**: With stand-ins, queue, run and finish jobs in three repositories; each repository's line shows its own waiting, running and served-today figures; a repository its App cannot see says so on its line and under what needs a look.

**Acceptance Scenarios**:

1. **Given** an organization served from a runner group with two repositories, **When** the page loads, **Then** the account's block says "organisation · runner group <name> · App <slug>", the group's runners are stated once, and each repository has its own line.
2. **Given** two jobs waiting in one repository of the group and none in the other, **When** the page loads, **Then** the first line reads two waiting with the age of the oldest and the second reads none.
3. **Given** a waiting job that asks for a kind no host offers, **When** it has waited two minutes, **Then** its repository's line says which kind is missing.
4. **Given** an organization that has not granted the permission a runner group needs, **When** the page loads, **Then** its block says each repository is served on its own and why, as its row does today.

### User Story 3 - Read the link in both directions (Priority: P1, increment A)

The operator can tell which runners are serving a repository now, and which repositories a host or kind can take jobs from.

**Independent Test**: Choose an account under "Show": only its repositories and the runners registered for it remain, the count of runners not shown is stated, and the address holds the choice. Reload: the choice is kept.

**Acceptance Scenarios**:

1. **Given** "Show: an account", **When** the page filters, **Then** the runners' list shows only runners registered for that account, says how many others are not shown, and the metric rail counts what is shown.
2. **Given** the pointer over a group's line, **When** it rests there, **Then** the group's runners are marked in the runners' list; and the reverse.
3. **Given** a bookmarked address with a scope that no longer exists, **When** it is opened, **Then** everything is shown and a line says the repository is no longer served.
4. **Given** any state, **When** the operator reads the line under the runners, **Then** it says that every host can take jobs from every repository listed, for the kinds it offers.

### User Story 4 - Know at a glance what needs a look (Priority: P1, increment A)

One strip under the header lists what is wrong anywhere: a host out of contact, a repository its App cannot see, a job waiting for a kind nobody offers, a budget nearly reached. Each links to its line.

**Acceptance Scenarios**:

1. **Given** nothing wrong, **Then** the strip reads "Nothing needs a look."
2. **Given** four things wrong, **Then** four entries, each naming what and why in one phrase.

### User Story 5 - One repository still looks like one repository (Priority: P1, increment A)

An operator with one host and one repository sees no selector, no breakdowns and no "1 of 1".

**Acceptance Scenarios**:

1. **Given** one served repository, **When** the page loads, **Then** there is no "Show" control, the right-hand list is one block naming the repository in full, and each tile shows a figure without a list beneath.

### User Story 6 - Nothing is called primary (Priority: P1, increment A)

No page, dialog, message or guide shows the words "primary repository". The first repository is added where the others are.

**Acceptance Scenarios**:

1. **Given** an upgraded installation with three repositories, **When** the operator reads the dashboard, Spend and Settings, **Then** the word "primary" appears nowhere.
2. **Given** a new installation with an App installed, **When** the operator presses "Add repositories" and ticks one, **Then** it is served, with no visit to Settings.
3. **Given** increment A only, **When** a card still acts on one repository (the switch, the heartbeat), **Then** it names that repository plainly and says the others are not covered yet.

### User Story 7 - Every repository's jobs and minutes are counted (Priority: P1, increment B)

Waiting jobs, jobs nobody is picking up, the estimate of cloud spend, and own-runner minutes by host count every served repository.

**Why this priority**: Spend against budget is the owner's first priority, and today it is short without saying so in the figure.

**Independent Test**: The run of research.md R1: after B it shows 15 minutes, three waiting jobs each with its repository, and savings by host of both repositories.

**Acceptance Scenarios**:

1. **Given** cloud minutes observed in three repositories, **When** spend is estimated, **Then** the figure is their sum, and each repository's part is listed.
2. **Given** a budget that the larger figure crosses, **When** the upgrade is done, **Then** the threshold is recorded once, the change in what is counted is in the record with that budget's excess, and no switch-back is made by the upgrade itself.
   - **Given** that budget, **When** later spend brings the figure less the excess to the budget, **Then** it switches back; **When** an operator changes the budget's amount, **Then** it is compared with the whole figure at once.
   - **Given** that budget withheld, **When** another budget is reached by later spend, **Then** that other budget switches back.
3. **Given** a repository whose observation is behind, **Then** the figure is marked incomplete and the repository is named.

### User Story 8 - Send new jobs of everything, an account or one repository to the cloud, and back (Priority: P2, increment C)

One control sets where new jobs go for a chosen scope. Each repository's state is read from GitHub and shown; the roll-up counts them.

**Independent Test**: With stand-ins, three repositories on two accounts: switch one, switch an organization with one write, switch all, fail one write in the middle, let a switch-back time pass; check each repository's state, the record, and that one failure hides nothing.

**Acceptance Scenarios**:

1. **Given** an organization with the permission granted, **When** the operator switches the organization, **Then** one variable is written, read back, and every repository of the group shows the new state.
2. **Given** a repository switched apart from its organization, **When** the organization is switched back, **Then** that repository keeps its own state and says "set for this repository", with "Follow the organization again" offered.
3. **Given** "switch everything" and one write refused, **Then** the others are confirmed each by a reading, the refused one is shown as not switched with the reason, and nothing is retried silently.
4. **Given** a variable set in a repository by someone else, **Then** it is shown as "set in the repository, not by Running Man" and is not changed by an organization-wide switch.
5. **Given** an organization without the permission, **Then** its repositories are switched one by one and its row says what to grant.

### User Story 9 - Spend against budget for every account, and overall (Priority: P2, increment D)

Each billing account has its figure, its basis and time, its included allowance and an optional budget. The overall figure is their sum.

**Acceptance Scenarios**:

1. **Given** two accounts, one read from GitHub and one estimated, **Then** each is shown with its basis, and the total says it includes an estimate.
2. **Given** one account that cannot be read, **Then** the total is marked incomplete and the account is named; the other account's figure is unchanged.
3. **Given** an account budget reached with the action "switch back", **Then** only that account's repositories are switched back, each confirmed.
4. **Given** an upgrade, **Then** the former total budget is the overall budget and the former source is the source of the account that owned the first repository.

### User Story 10 - A heartbeat for each repository that wants one (Priority: P3, increment E)

**Acceptance Scenarios**:

1. **Given** heartbeats set for two repositories of different accounts, **When** only one account has an idle runner, **Then** only that one is dispatched.
2. **Given** one stopped by GitHub's answer, **Then** it is named under what needs a look, and the other goes on.

### User Story 11 - The first repository is a repository like any other (Priority: P3, increment F)

Any repository can stop being served, the first one included; the last one too. Nothing the operator sees changes.

**Acceptance Scenarios**:

1. **Given** three repositories, **When** the one that was connected first is unticked, **Then** it stops being served as any other does, and everything else goes on.
2. **Given** an upgrade from 0.8.3, **Then** no runner is exchanged and no host is paired again.

### Edge Cases

- No host paired, repositories served: the runners' list invites pairing; the right-hand list is complete.
- Hosts paired, nothing served: the right-hand list invites adding repositories; no card says "connect a repository first".
- Sixteen hosts, fifty repositories (the limits of 010): both lists scroll with the page; "Show" is how one is found.
- A repository renamed at GitHub: its line follows; a bookmarked scope by the old name falls back to everything.
- A row that is "Removing": shown in its account's block as leaving; its runners keep their lines until they end.
- Two repositories of one organization, each served on its own: one account block, two lines, each with its own runners.
- A busy group runner whose job has not been found yet: "busy, job not yet known".
- A scope chosen while something outside it needs a look: the strip still lists it.
- An organization variable and a repository variable disagree: the repository's line shows what its workflows read, and says which of the two it is.
- An account billed in another currency: out of scope (issue #53); the page says figures are US dollars.
- An open tab of 0.8.3 after the upgrade: it still receives `repo` and renders.

## Requirements *(mandatory)*

### Functional Requirements

**The home page (A)**

- **FR-001**: The home page MUST NOT show any one repository's or account's name in its header. The header MUST state the number of hosts, runners, repositories and accounts.
- **FR-002**: The home page MUST list every host with the kinds it offers and its contact, and under it every runner that occupies a slot, each with its state.
- **FR-003**: A busy runner's line MUST name the repository of its job and link to the run once known. Any other runner's line MUST name the account or repository it is registered for, and say when that is an organization's group.
- **FR-004**: The home page MUST list every account with a served repository: organization or personal account; runner group (by name) or each repository on its own, and why when an organization is not grouped; the App it is reached through; its state.
- **FR-005**: Each served repository MUST have a line with: jobs waiting and the age of the oldest; jobs running and on which host; jobs and minutes served today on own runners; the runners registered for it now (stated once for a group).
- **FR-006**: The page MUST state that every host can take jobs from every repository listed, for the kinds it offers, and MUST say for a waiting job that no host's kind can take which kind is missing.
- **FR-007**: Pointing at, or focusing, a repository's or group's line MUST mark its runners, and the reverse, without relying on colour alone.
- **FR-008**: A "Show" control MUST filter both lists and the metric rail to everything, one account or one repository; MUST be held in the address; MUST be remembered in the browser; MUST say how many runners are not shown; and MUST be absent when one repository is served.
- **FR-009**: One strip MUST list everything that needs a look across hosts, accounts and repositories, whatever the scope, each entry linking to its line; with nothing to list it MUST say so in one line.
- **FR-010**: Spend against budget, minutes on cloud runners, minutes on own runners with the estimated saving, and where new jobs go MUST each be one tile beneath the lists, each linking to the page where it is acted on. They MUST always be of everything, and say so when a scope is chosen.
- **FR-011**: With one served repository the page MUST show no selector, no per-account breakdown and no count "of 1".
- **FR-012**: The page MUST keep the visual language of 0.6.2: 13-pixel text, hairlines, colour for state only, monospace for what is typed into a workflow. Accounts MUST NOT be given colours.
- **FR-013**: At 390 pixels wide every figure of FR-002 to FR-005 MUST be readable without sideways scrolling.
- **FR-014**: The Activity panel (0.9.0) MUST keep its place at the top of the page and its own host selector; this feature MUST NOT change it.

**No "primary" (A)**

- **FR-015**: The words "primary repository" MUST NOT appear in the dashboard, its dialogs, its messages, the API's error texts or the guides, except in the upgrade notes.
- **FR-016**: The first repository MUST be added through "Add repositories". Settings MUST NOT have a section to choose one repository.
- **FR-017**: Until its increment arrives, a feature that still acts on one repository MUST name that repository and say that the others are not covered.
- **FR-018**: `repo`, `github.owner`, `github.accessOk` and `github.missing` of the snapshot and `PUT /api/github/repo` MUST keep working for one release after A and be documented as deprecated.

**Count everything (B)**

- **FR-019**: Jobs waiting, the oldest waiting, jobs waiting more than two minutes and the warnings built from them MUST cover every served repository; each job shown MUST name its repository.
- **FR-020**: The estimate of a destination's spend MUST be built from the observed jobs of every served repository, with each repository's part listed.
- **FR-021**: Own-runner jobs, minutes and saving MUST have the total over every repository as their headline; "by host" MUST count every repository.
- **FR-022**: "Observation is behind" and "complete since" MUST be said per repository and rolled up; a figure that includes a repository that is behind MUST be marked incomplete. The rule is the same whatever the number of repositories served: with exactly one, an estimate that includes it while it is behind reads "at least" too (decided by the owner on 2026-12-31; until then one repository alone said it only beside the estimate).
- **FR-023**: The upgrade to B MUST record that more is counted from then on, MUST NOT itself switch anything back, and the release notes MUST say that the spend figure can rise.
  - **FR-023a (the hold rule)**: For each budget that the wider count alone carries to its amount, the record MUST keep what the wider count added to that budget's figure (its *excess*: the figure of every repository less the figure of the first repository alone). The budget's action MUST be withheld only while its figure less that excess is under its amount; it MUST act as soon as that is no longer so. A budget protection is therefore never lost: the budget acts when the count of one repository would have reached it at the latest.
  - **FR-023b**: A withheld budget MUST NOT keep any other budget from acting.
  - **FR-023c**: Changing a budget's amount MUST end its hold for the period, and MUST be recorded. The hold is of the period the count widened in only.
  - **FR-023d**: The excess MUST be settled only after every served repository that is being looked at has had its first complete look; until then a budget MUST act exactly as the first repository's count says. A repository that is not being looked at MUST NOT be waited for, none MUST be waited for longer than an hour, and the record MUST say how many repositories had not been looked at when it was written.
  - **FR-023e**: A record without an excess (written before this rule) MUST be read as: the total budget's excess is the difference between its two totals; a destination's budget has none, and its hold ends.
  - **FR-023f**: The hold MUST be said only where a switch-back is what would otherwise happen (the action is "switch back", new jobs are not on own runners, the budget is the total or that of the destination that is on).
- **FR-022a**: A served repository that is not being looked at (the first repository's App is not installed; an account's installation is suspended, unreachable or being removed) MUST be named with its reason as missing from any total that includes an estimate, with one repository too; jobs last seen waiting in it MUST NOT be listed as waiting. A reported figure read for an account that is no longer connected MUST still name other accounts' minutes as not in it.
- **FR-022b**: A total that is incomplete for any reason, a destination of unknown spend included, MUST read "at least", carry the mark, and list what is not in it, on the Spend page and on the dashboard.
- **FR-024**: Registrations that look like Running Man's and are not MUST be looked for in every place runners are registered, each with a link to that place.

**The cloud switch (C)**

- **FR-025**: Every served repository MUST have a state — own runners, a destination, not recognised, not known — derived only from readings of GitHub, with the time of the reading.
- **FR-026**: The variable's name MUST be the same for every repository and organization, so that one `runs-on` line works everywhere.
- **FR-027**: For an organization served from a runner group, with the permission granted, the switch MUST be one organization variable limited to exactly the group's repositories, kept in step with the group.
- **FR-028**: A repository's own variable MUST be read and shown as overriding. Running Man MUST write one only when the operator switches that repository apart, MUST offer "Follow the organization again", and MUST NOT change one it did not write unless told to.
- **FR-029**: The operator MUST be able to switch everything, one account or one repository. Each write MUST be followed by its own reading; one failure MUST be shown for that one and MUST NOT undo or hide the others; nothing MUST be retried silently.
- **FR-030**: A switch-back time and the budget action MUST apply to every repository in their scope that is not on own runners, each confirmed and each overdue on its own.
- **FR-031**: An organization without the permission MUST have its repositories switched one by one, with its row saying what to grant; moving to the organization variable MUST be offered, never done by itself.
- **FR-032**: Whether the switch routed a job MUST be told for every repository from its own readings.
- **FR-033**: The roll-up MUST be a count of repositories on own runners and the exceptions by name. Repositories in different states MUST NOT be summarised as one state.
- **FR-034**: A repository that stops being served while its switch is on a destination MUST need the operator's confirmation, as leaving the primary repository does today.
- **FR-035**: The routing guide MUST give workflow authors one line that needs no change when a repository is added, moved into a group or switched.

**Spend and budgets (D)**

- **FR-036**: Spend MUST be kept per billing account and destination, each figure with its basis (reported, entered, estimate, unknown) and time.
- **FR-037**: How GitHub's figures are read MUST be set per account; a stored token MUST be kept for one account, encrypted, tried once, never shown again.
- **FR-038**: Each account MAY have a budget and an included allowance; the per-destination budgets and the overall budget MUST remain.
- **FR-039**: The overall figure MUST be the sum of the accounts' figures in US dollars; an account that could not be read MUST mark it incomplete and MUST NOT be counted as zero.
- **FR-040**: A reported figure MUST say that it covers the whole account, including repositories not served here.
- **FR-041**: An account budget's action MUST act on that account's repositories only; the overall budget's on all.
- **FR-042**: The upgrade MUST carry the total budget, the source and the token over unchanged in effect.

**Heartbeat (E)**

- **FR-043**: The heartbeat MUST be settable for any served repository, off by default, each with its own workflow, branch, interval and label.
- **FR-044**: A repository's heartbeat MUST be dispatched only while a runner registered for that repository, or for its group, is idle on a host that counts, and within its installation's request allowance.
- **FR-045**: One repository's heartbeat stopping MUST NOT stop another's.

**The first repository (F)**

- **FR-046**: Any served repository MUST be removable, the first and the last included.
- **FR-047**: Observation, usage reading and the heartbeat MUST run for whatever is served, whether or not the first repository still is.
- **FR-048**: The upgrade MUST NOT exchange a runner, pair a host again or change what any workflow reads.

**Throughout**

- **FR-049**: Long-lived GitHub credentials MUST stay on the server; nothing in this feature gives a host anything per repository.
- **FR-050**: Each increment MUST be releasable on its own, MUST be openable by the release before it after a roll-back, and MUST update the guides it makes untrue.
- **FR-051**: Wording MUST be plain and short and keep "repository", "account", "host", "runner" and "kind".

### Key Entities

- **Runner line**: one runner, its host and kind, its state, and whom it serves: the repository of its job, or what it is registered for.
- **Sender**: an account with served repositories: its kind, how it reaches the pool, its App, its state, its repositories.
- **Repository activity**: per served repository: waiting, oldest waiting, running (with host), served today.
- **Scope**: everything, one account or one repository; a filter, never a setting.
- **Switch place**: where a variable is kept: an organization (limited to its group's repositories) or a repository.
- **Repository switch state**: what a repository's workflows read now, from which place, as of which reading.
- **Billing account**: an account GitHub bills: how its figures are read, its allowance, its budget.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On the home page of an installation with several repositories, no repository's name appears above the two lists, and the word "primary" appears nowhere in the product.
- **SC-002**: For any runner, the operator can say whom it is serving or ready for without opening anything. For any repository, the operator can say what is waiting, what is running and where, within five seconds of the page loading.
- **SC-003**: With ten repositories of three accounts on six hosts, both lists fit in two screens at 1440 × 900, and everything is readable at 390 wide.
- **SC-004**: With one repository, the page has no control or figure that exists only because there could be several.
- **SC-005**: After B, the run of research.md R1 shows every observed cloud minute and every waiting job: 15 of 15 minutes, 3 of 3 jobs.
- **SC-006**: After C, an organization of any number of served repositories is switched with one write, and a switch of everything reports each repository's outcome within one minute.
- **SC-007**: After D, the overall spend equals the sum of the accounts' figures, and an unreadable account never lowers it.
- **SC-008**: An upgrade through every increment exchanges no runner and needs nothing done on any host.

## Decisions

Each is "decided by the design, for the owner to confirm"; the reasons and what was rejected are in [research.md](./research.md) R5–R14. The ten in Clarifications are the ones that need the owner; the rest follow from them.

## Assumptions

- The limits of 010 stand: sixteen hosts, sixteen targets, fifty repositories, eight Apps.
- The Activity panel and its sample store ship before increment A (0.9.0); several kinds of runner per host ship independently. The page is designed to hold both; it depends on neither.
- "Served today" is own-runner jobs since midnight UTC, as periods elsewhere are UTC.
- What GitHub's documentation says of organization variables holds (research.md R9). It was read, not tried; increment C has a live check before it is relied on, and the per-repository way works without it.

## Out of Scope

- Changing the Activity panel, or filtering it by account or repository (deferred; see tasks.md).
- Limiting an account to chosen hosts, or a minimum and maximum per host (010, increment D).
- Currencies other than US dollars and billing periods other than the calendar month (issue #53).
- Routing different jobs of one repository to different destinations at once (issue #49); enforcing the switch with runner groups (issue #50).
- Notifications (issue #30); webhooks.
- Enterprise-level runner groups or variables.
- Public repositories.
