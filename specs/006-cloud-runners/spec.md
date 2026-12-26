# Feature Specification: Cloud Runner Switch and Spend Against a Budget

**Feature Branch**: `006-cloud-runners`

**Created**: 2026-12-26

**Status**: Draft

**Input**: User description: "In get2knowio/running-man, let me decide from the dashboard whether my workflows may use cloud runners. Cloud runners are any runners that are not my own hosts: GitHub's own hosted runners and third-party providers such as Blacksmith. Treat all of them as costing money, even where a plan includes free minutes. My first aim is to control what I spend; my second is to have capacity when GitHub's runners are not available. By default jobs should run on my own runners and nothing should go to a cloud runner. When I need more capacity I want to choose a cloud destination in the dashboard, see clearly which one is on and since when, and switch back to my own runners. Running Man cannot hand jobs to anyone else and must not try; it only controls which runner labels new jobs ask for. Keep Running Man a standalone app with no dependency on any provider or hosting platform; GitHub-hosted and Blacksmith are the first two destinations, set by configuration. Use a GitHub Actions variable that workflows read in runs-on, holding a list of labels, with my own runner labels as the fallback when the variable is unset, so that my own runners are the safe state. Let the operator define the destinations (a name and its labels) and pick one at a time: own runners, GitHub-hosted, or a named provider. Running Man sets the variable, reads it back, and shows what GitHub actually holds, never what it last asked for. Say what happens when someone changes the variable outside Running Man or sets a value that matches no defined destination. Ask for the smallest extra GitHub permission this needs, explain it before the operator approves it, and keep working as today when it has not been granted. Start with the connected repository; say how an organization-wide switch would fit later. Be honest about the limits. A change affects only jobs queued afterwards. A workflow can still name a cloud label directly, so this is a routing switch and not a security boundary: say so on the dashboard. Pull requests from forks do not receive variables and must fall back to a safe label. A destination may have a different CPU architecture from my own runners; show each destination's architecture as the operator declared it and warn when switching changes it. A job that asks for a provider that is not serving it waits in GitHub's queue rather than failing; show queued jobs that nothing is serving and for how long. Guard against leaving a cloud destination on. Show how long it has been on, let me set a time after which it switches back to my own runners by itself, and record every change with who made it. Report spend against a budget, because that is what I am optimising. Let me set a budget or credit for the billing period, for all cloud runners together and optionally per destination. For each destination show what has been used and spent this period, what is left of the budget or of included minutes, and when the figures were last read, using what GitHub and the provider themselves report; confirm which interfaces and permissions give those figures before choosing, and never estimate silently: label an estimate as one. Show which repositories and workflows the spend came from where the source says. Warn at thresholds I set, and let me choose that reaching the budget switches back to my own runners. Also show what my own runners saved: the job minutes they ran this period and what those minutes would have cost on a cloud destination I name, always labelled as an estimate with the rate used. Where a source needs a credential, use a read-only one, keep it on the server, never log it, and keep the switch working without it, saying plainly that spend is unknown. For availability, show whether my own runners can take work now and how many jobs are waiting, so I can see when lighting up a cloud destination would help, and say when a cloud destination I have switched to is not picking jobs up. Ship a reference workflow that uses the variable with a safe fallback, and a short guide for moving an existing workflow to it. Accept when, on a test repository, with the switch on my own runners a job runs there; after choosing GitHub-hosted, a newly queued job runs on a GitHub-hosted runner and a job queued before the change keeps its labels; after choosing the provider, a newly queued job asks for the provider's labels; switching back sends the next job to my runner; the automatic switch-back happens at the set time; spend for the period is shown against the budget for each destination with its source and reading time, and reaching the budget does what I chose; the minutes run on my own runners and their estimated saving are shown with the rate used; a change made in GitHub directly is shown correctly; and without the extra permission the dashboard explains what is missing and everything else works. Capture redacted evidence and mark live checks pending until run. Leave automatic overflow by load, hard blocking through runner groups, and any change to a provider's own settings out of this step."

**Owner's addition** (typed afterwards, looking at the Settings page, which shows "GitHub App — Installed on <account>" and offers only "Re-create GitHub App"): "Should this include a way to update the app to include more orgs?" — taken into this feature as User Story 7, with the bounds stated there.

**Owner's priorities**, in their words: first optimise spend (reporting spend against a credit or budget is the most valuable part); second runner availability.

## Overview

Running Man today runs the operator's jobs on the operator's own Mac and knows nothing about any other place a job could run. This feature gives the operator one switch, and the figures needed to decide when to use it:

1. **A routing switch.** Workflows ask for their runner through one GitHub Actions variable. When the variable is not set, each workflow falls back to the operator's own runner labels — that is the safe state and the default. When the operator chooses a *cloud destination* in the dashboard, Running Man writes that destination's labels into the variable, reads the variable back, and shows what GitHub actually holds. Switching back removes the variable.
2. **Spend against a budget.** For the billing period, the dashboard shows what each cloud destination has used and cost, against a budget for all of them together and optionally for each, with the source of every figure and when it was read. A figure that is an estimate is labelled as one. Reaching the budget does what the operator chose: warn, or switch back to own runners.
3. **Guards against leaving it on.** How long a destination has been on, a time at which it switches back by itself, and a record of every change with who made it.
4. **What the operator needs to see to decide.** Whether their own runners can take work now, how many jobs are waiting, which queued jobs nothing is serving and for how long — and what their own runners saved this period.
5. **The GitHub App on more than one account.** Install the existing App on further accounts or organizations, see every installation and what it has granted, choose the connected repository from any of them, and approve the one new permission this feature needs — without re-creating the App.

**What this is not.** Running Man cannot hand a job to anyone and does not try. It never cancels, moves, re-queues or re-runs a job, never registers a cloud runner, and never changes a provider's settings. It changes which labels *new* jobs ask for, and nothing else. A workflow that names a cloud label directly ignores the switch entirely; the switch is a routing aid, **not a security boundary**, and the dashboard says so.

**Cloud runners all cost money here.** A cloud runner is any runner that is not one of the operator's own hosts: GitHub's hosted runners and third-party providers alike. Usage that a plan includes "free" is still counted at its listed value, and the amount actually billed is shown beside it.

Running Man remains a standalone Dockerized application. It has no dependency on Hola and none on any runner provider: a destination is a name and a list of labels the operator types in. GitHub-hosted runners and Blacksmith are the first two destinations the documentation walks through, as examples of configuration, not as built-in integrations.

The scope stays one operator, one connected private repository and the account that owns it, one paired Mac.

**State of what this builds on.** Features 002, 003 and 004 are implemented at release 0.4.0 and covered by automated tests; most of their live checks are still pending (`specs/004-sleep-recovery-qualification/evidence/`). Feature 005 (`specs/005-macos-jobs`) exists on paper only. This feature does not depend on 005. Both 005 and this feature were written to be "the next release" and "the next database change"; whichever is built second must renumber (see Assumptions).

## Clarifications

### Session 2026-12-26

Answered unattended: the owner was not available interactively, so for every question the most defensible option was chosen and accepted automatically. The first two entries record decisions already stated by the owner and take precedence over the wording of the prompt.

- Q: What is Running Man's relationship to Hola and to runner providers in this feature? → A: None built in. No provider's name, labels, prices or interfaces are part of the product; "GitHub-hosted" and "Blacksmith" are documentation examples of destinations the operator defines (owner decision, in the prompt and carried from 2026-12-24).
- Q: Should this feature include a way to bring more accounts and organizations under the existing GitHub App? → A: Yes, bounded: install the existing App on further accounts, list every installation, choose the connected repository from any of them, see permissions granted against permissions needed, and approve an updated permission request without re-creating the App. Serving several repositories or organizations at once, organization-level runners and an organization-wide switch are out of scope (owner's addition, scoped as recommended).
- Q: When the operator switches back to their own runners, should Running Man write the own-runner labels into the variable, or remove the variable? → A: Remove it. "Own runners" is the state in which the variable is absent, so that the safe state needs nothing from Running Man, each workflow uses its own fallback, and a pull request from a fork (which receives no variables) behaves exactly like any other job. A variable that somebody set to exactly the own-runner labels is also shown as "own runners" (auto-accepted).
- Q: What does Running Man do when the variable is changed outside Running Man, or holds a value that matches no defined destination? → A: It shows what GitHub holds, word for word, as "changed outside Running Man" (who changed it is not something GitHub tells Running Man). A value that matches a destination is shown as that destination. Any other value is "unrecognised": it counts as *not own runners* for every warning and guard, and Running Man never overwrites it on its own judgement — only when the operator chooses a destination (after a confirmation), when a switch-back time the operator set falls due, or when the budget action the operator chose fires. An outside change *to* own runners cancels a pending switch-back time; an outside change to anything else keeps it (auto-accepted).
- Q: What does a budget count? → A: The listed value of cloud usage before any included allowance is subtracted ("treat all of them as costing money"), for the whole billing account that the source reports on, per calendar month in UTC, in US dollars. The amount actually billed is shown beside it where the source reports it, and the connected repository's share is shown where the source breaks usage down by repository (auto-accepted).
- Q: Which credential reads GitHub's own spend, given that the switch itself needs only one small repository permission? → A: None by default — spend from GitHub is then "unknown" and an estimate, labelled as one, is shown instead. The operator may enable a reported figure in one of two ways: for a repository owned by an organization, by adding one optional read-only organization permission to the App; for a repository owned by a personal account (where GitHub does not let an App installation read billing), by supplying a read-only token that is kept on the server. Neither is ever required for the switch (auto-accepted; see research R3).
- Q: When a destination has no reported spend, only an estimate, may the budget action act on the estimate? → A: Yes. The operator's first aim is to control spend, and a budget that can never fire for a provider without a usage source would be a false comfort. The action, the warning and the change record all say "based on an estimate". The default budget action is "warn only" (auto-accepted).
- Q: How does Running Man learn a third-party provider's usage and spend without depending on that provider? → A: Through a *usage source* the operator chooses per destination: none (estimate only); figures the operator enters by hand from the provider's own page; or a web address the operator controls that returns the figures in a documented neutral format. The server never runs a provider's program. No provider interface was verified for this spec; the Blacksmith example is documented as unverified (auto-accepted; see research R5).
- Q: Is there a default time after which a cloud destination switches back by itself? → A: Yes — 4 hours is preselected whenever a destination is turned on; the operator can change it or choose "no automatic switch-back" explicitly. A destination that is on with no switch-back time raises a warning after 24 hours (auto-accepted).
- Q: How many destinations, and how many label lists, can there be? → A: At most one destination of the kind "GitHub-hosted" (its spend comes from one source, GitHub's billing for the account) and up to eight named providers. There is one variable holding one list of labels, so every workflow that reads it asks for the same kind of cloud runner; workflows that need different kinds of runner at the same time are a stated limit of this step (auto-accepted).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Send new jobs to a cloud destination and back, and see what GitHub actually holds (Priority: P1)

The operator defines a destination — a name, the labels its runners answer to, the architecture they declare for it — and picks one at a time from the dashboard: own runners, GitHub-hosted, or a named provider. The dashboard shows which one GitHub holds right now, since when, and for how long, and next to the switch it states the limits of what a switch can do.

**Why this priority**: This is the mechanism. Without it there is nothing to budget, guard or report on. It is also where trust is won or lost: a dashboard that shows what it last asked for rather than what GitHub holds would be worse than no dashboard.

**Independent Test**: With a stand-in for GitHub, define a GitHub-hosted destination, choose it, and see the variable written, read back and shown; change the variable behind Running Man's back and see the dashboard follow; switch back and see the variable gone. Delivers a working switch on its own.

**Acceptance Scenarios**:

1. **Given** a fresh installation or an upgrade, **When** the operator opens the dashboard, **Then** the switch shows "own runners", no variable has been created in GitHub, and no destination exists until the operator defines one.
2. **Given** a defined destination, **When** the operator chooses it, **Then** Running Man writes its labels to the variable, reads the variable back, and shows the destination as on with the time GitHub reports for the change — and until the reading confirms it, shows the change as "requested, not yet confirmed" rather than as done.
3. **Given** a destination is on, **When** the operator chooses own runners, **Then** the variable is removed, the removal is confirmed by a reading, and the dashboard shows own runners.
4. **Given** a destination whose declared architecture differs from the measured architecture of the operator's own runners, **When** the operator chooses it, **Then** a warning names both architectures, says the destination's is declared and not measured, and requires a confirmation.
5. **Given** GitHub refuses or does not answer the write, **When** the operator chooses a destination, **Then** the dashboard says the change did not happen, shows what GitHub held at the last reading and how old that reading is, and does not show the destination as on.
6. **Given** the variable is changed in GitHub directly to another destination's labels, **When** the next reading arrives, **Then** the dashboard shows that destination as on, marked "changed outside Running Man", within 2 minutes.
7. **Given** the variable is set in GitHub to a value that matches no destination, **When** the next reading arrives, **Then** the dashboard shows the value word for word as unrecognised, says whether workflows can use it at all, and leaves it untouched.
8. **Given** any state, **When** the operator looks at the switch, **Then** the limits are stated beside it: only jobs queued afterwards are affected; a workflow can name a cloud label directly, so this is a routing switch and not a security boundary; pull requests from forks do not receive the variable; Running Man cannot move or cancel a job.

---

### User Story 2 - See what cloud runners have cost this period, against a budget (Priority: P1)

The operator sets a budget for the billing period — for all cloud runners together, and optionally for each destination — and optionally the allowance a plan includes. For each destination the dashboard shows what has been used and what it cost this period, what is left, where the figures came from and when they were read. A figure that Running Man worked out itself is labelled an estimate, with the rate it used.

**Why this priority**: The owner's first aim, in their words. A switch without spend figures invites exactly the mistake it exists to prevent.

**Independent Test**: With stand-ins for GitHub's billing figures and for a provider's usage source, set budgets and check every figure on the page against the stand-in's numbers, including the cases "no source", "source failed" and "estimate only". Delivers spend reporting even if the switch is never used.

**Acceptance Scenarios**:

1. **Given** a budget for all cloud runners and a usage source that reports this period's usage, **When** the operator opens the spend view, **Then** each destination shows minutes used, value of usage, amount billed, what is left of its budget and of its included allowance, the name of the source and the time of the reading.
2. **Given** a destination with no usage source, **When** the operator opens the spend view, **Then** its spend reads "unknown — not reported", and beside it an estimate from the job minutes Running Man observed and the rate the operator declared, labelled "estimate" with the rate and what it covers.
3. **Given** a source that reports usage by repository, **When** the operator opens the breakdown, **Then** spend is listed by repository as the source reports it; **and given** the source does not report by workflow, **Then** the workflow breakdown says "not reported by this source" and offers only Running Man's own observation for the connected repository, labelled as an estimate.
4. **Given** thresholds of 50 %, 80 % and 100 %, **When** a reading shows spend crossing one, **Then** a warning appears on the dashboard once for that threshold in that period, and the crossing is recorded.
5. **Given** a usage source stops answering, **When** the operator opens the spend view, **Then** the last good figures are shown with their age and the reason the newer reading failed — never a zero.
6. **Given** no credential has been supplied for a source that needs one, **When** the operator uses the switch, **Then** the switch works exactly as in User Story 1 and the spend view says plainly that spend is unknown and what would make it known.
7. **Given** a new billing period begins, **When** the operator opens the spend view, **Then** figures start from zero for the new period and the previous period remains viewable.

---

### User Story 3 - A cloud destination cannot be left on by accident (Priority: P1)

The operator sees how long a destination has been on, sets a time after which Running Man switches back to own runners by itself, can choose that reaching the budget switches back, and can read a record of every change: what, when, from what to what, and who or what caused it.

**Why this priority**: The most likely way to overspend is not a wrong decision but a forgotten one. This is the part of spend control that works while nobody is looking.

**Independent Test**: With a stand-in for GitHub and a controllable clock, turn a destination on with a switch-back time and advance the clock; set a budget with "switch back" and feed a reading above it; check the variable, the dashboard and the change record after each. Delivers the guards independently of real spend figures.

**Acceptance Scenarios**:

1. **Given** the operator turns a destination on, **When** the dialog opens, **Then** a switch-back time of 4 hours from now is preselected, and choosing "no automatic switch-back" takes a deliberate selection.
2. **Given** a switch-back time, **When** it falls due, **Then** within 2 minutes the variable is removed, the removal is confirmed by a reading, and the change record shows a switch to own runners caused by the timer.
3. **Given** GitHub cannot be reached when the switch-back falls due, **When** the operator looks at the dashboard, **Then** it says the switch-back is overdue and since when, Running Man keeps trying, and the switch-back happens as soon as GitHub answers.
4. **Given** the server was stopped when the switch-back fell due, **When** it starts again, **Then** the switch-back happens at once.
5. **Given** the budget action is "switch back to own runners" and a destination is on, **When** a reading shows the budget reached, **Then** within 2 minutes the variable is removed and the change record shows the cause as the budget, the figure that triggered it and whether that figure was reported or estimated.
6. **Given** the budget action already fired this period, **When** the operator turns a destination on again, **Then** a confirmation says the budget has been reached, and after confirming the action does not fire again for that budget in that period.
7. **Given** a destination has been on for 24 hours with no switch-back time, **When** the operator opens the dashboard, **Then** a warning says so.
8. **Given** any change to the switch — by an operator, the timer, the budget action, or outside Running Man — **When** the operator opens the change record, **Then** the change is listed with its time, the state before and after, and its cause; for a change made in Running Man, the signed-in operator; for a change made outside, "outside Running Man — author not known here".

---

### User Story 4 - The one extra permission is explained first, and nothing breaks without it (Priority: P2)

The switch needs one permission the GitHub App does not have today. Before the operator approves anything, Running Man says what the permission is, what it lets Running Man do, what Running Man will actually do with it, and what it does not cover. Until it is granted, everything Running Man does today keeps working and the dashboard explains what is missing.

**Why this priority**: The switch cannot be used without it, but an installation that never grants it must lose nothing.

**Independent Test**: With a stand-in for GitHub that withholds the permission, check that every existing function behaves as before and that the cloud panel explains; grant it in the stand-in and check that the switch becomes usable without a restart.

**Acceptance Scenarios**:

1. **Given** an installation without the permission, **When** the operator opens the dashboard, **Then** runners, capacity, drain, recovery and evidence all work as in the previous release, and the cloud panel says which permission is missing, what it is for and how to grant it.
2. **Given** an installation without the permission, **When** the operator opens the cloud panel, **Then** no choice of destination is offered as if it could work, and Running Man makes no attempt to write the variable.
3. **Given** the operator has approved the permission in GitHub, **When** they press "check again" or two minutes pass, **Then** the switch becomes available without restarting anything.
4. **Given** the permission is withdrawn while a destination is on, **When** the next reading fails, **Then** the dashboard says Running Man can no longer read or change the variable, shows the last reading and its age, and says that a pending switch-back cannot happen until the permission returns.

---

### User Story 5 - See when lighting up a cloud destination would help, and when it is not helping (Priority: P2)

The operator sees whether their own runners can take work now, how many jobs are waiting and for how long, and — whichever destination is on — which queued jobs no runner has picked up. If the destination they switched to is not picking jobs up, the dashboard says so.

**Why this priority**: The owner's second aim. It is also the only protection against the quiet failure this design allows: a job that asks for a provider that is not serving it waits in GitHub's queue rather than failing.

**Independent Test**: With a stand-in for GitHub's job listing and a controllable clock, queue jobs asking for own labels, for a destination's labels and for unknown labels, advance the clock, and check the counts, ages and warnings.

**Acceptance Scenarios**:

1. **Given** the Mac is in contact with an idle runner, **When** the operator opens the dashboard, **Then** it says own runners can take work now and how many are idle; **and given** the Mac is offline, drained, held or full, **Then** it says they cannot, and why.
2. **Given** jobs are queued asking for the own-runner labels, **When** the operator opens the dashboard, **Then** it shows how many are waiting and how long the oldest has waited.
3. **Given** a job has been queued for more than 2 minutes and no runner has picked it up, **When** the operator opens the dashboard, **Then** the job is listed with the labels it asks for, which destination those labels belong to (own runners, a named destination, or none known), how long it has waited, and a link to it.
4. **Given** a destination is on and a job asking for its labels has waited more than 5 minutes, **When** the operator opens the dashboard, **Then** a warning names the destination as not picking jobs up and says that Running Man cannot move the job: the operator can wait, cancel and re-run it in GitHub, or switch — which affects only jobs queued afterwards.
5. **Given** own runners cannot take work, or jobs have waited longer than the threshold, while the switch is on own runners, **When** the operator opens the dashboard, **Then** it notes that a cloud destination would take new jobs — as information only; nothing is switched automatically.

---

### User Story 6 - See what my own runners saved (Priority: P2)

The operator sees the job minutes their own runners ran this period and what those minutes would have cost on a cloud destination they name — always labelled as an estimate, with the rate used.

**Why this priority**: It is the other half of the spend picture and the reason for running one's own hardware at all; it needs no credential.

**Independent Test**: With a stand-in for GitHub's job listing, complete jobs on Running Man's own runners and elsewhere, and check that only the former are counted, rounded as stated, and multiplied by the named destination's rate.

**Acceptance Scenarios**:

1. **Given** jobs ran on Running Man's runners this period, **When** the operator opens the spend view, **Then** it shows the number of jobs and the total minutes, each job's time rounded up to a whole minute.
2. **Given** the operator named a comparison destination with a declared rate, **When** they open the spend view, **Then** the saving is shown as minutes × rate, labelled "estimate", with the rate and the destination's name.
3. **Given** no comparison destination or no rate, **When** they open the spend view, **Then** the minutes are shown without a money figure and the page says what to set.
4. **Given** Running Man was not observing jobs for part of the period, **When** they open the spend view, **Then** it says since when the figures are complete.

---

### User Story 7 - Bring more accounts under the existing GitHub App, and approve new permissions without re-creating it (Priority: P2)

Today Settings shows "GitHub App — Installed on <account>" and offers only "Re-create GitHub App". The operator wants to install the same App on another account or organization, see every installation the App has, choose the connected repository from any of them, see what each installation has actually granted against what this release needs, and be led through approving an updated permission request — all without re-creating the App.

**Why this priority**: The new permission of User Story 4 has to reach an existing App somehow, and re-creating the App — which today is the only path offered — is the heaviest possible way. The same screen is where "add my organization" belongs.

**Independent Test**: With a stand-in for GitHub holding one App with two installations of differing permissions, check the list, the permission comparison, choosing a repository from the second installation, and the guidance shown for a private App.

**Acceptance Scenarios**:

1. **Given** an App installed on one account, **When** the operator chooses "Install on another account" in Settings, **Then** they are taken to GitHub's own installation page for the existing App, and on return the new installation appears in the list — the App was not re-created and the existing installation is untouched.
2. **Given** the App has several installations, **When** the operator opens Settings, **Then** every installation is listed as GitHub reports it: the account and its kind, whether it covers all or selected repositories, whether it is suspended, and when the list was read.
3. **Given** several installations, **When** the operator picks the connected repository, **Then** private repositories from every installation the operator has accepted as theirs are offered, each shown with its account, and choosing one from another installation follows the same rules as changing repository today.
4. **Given** the App can only be installed on the account that owns it, **When** the operator wants to add another account, **Then** Settings says so, names the account that owns the App, and gives the ways forward: change the App to be installable by any account in GitHub, move the App to the organization, or re-create it (installable by any account, or owned by the organization) — and says that Running Man cannot make this change itself.
5. **Given** an installation that has not granted a permission this release uses, **When** the operator opens Settings, **Then** that installation shows each permission as granted or missing, grouped as: needed for runners; needed for the cloud switch; optional, for reading spend.
6. **Given** a missing permission, **When** the operator follows the guidance, **Then** it says who can change the App's permissions and where, that each account where the App is installed must then approve the request, that nothing changes until it does, and Running Man shows the permission as granted once GitHub reports it — without the App having been re-created.
7. **Given** an App that anyone may install, **When** somebody else installs it on their own account, **Then** that installation appears in the list as not in use and not accepted, and Running Man asks nothing of it and does nothing with it.

---

### User Story 8 - A reference workflow and a short guide for moving an existing workflow (Priority: P2)

The operator gets a workflow file that reads the variable with a safe fallback, and a guide short enough to follow in one sitting for changing an existing workflow to do the same.

**Why this priority**: The switch does nothing until a workflow reads the variable, and the fallback is what makes own runners the safe state.

**Independent Test**: A reviewer follows the guide on a workflow that names the own-runner labels directly; the automated suite checks that the reference workflow parses, that its fallback is exactly the own-runner labels, and that it prints what the job measured about its runner.

**Acceptance Scenarios**:

1. **Given** the reference workflow in a repository where the variable is not set, **When** it runs, **Then** it asks for the own-runner labels.
2. **Given** an existing workflow that names the own-runner labels directly, **When** the operator follows the guide, **Then** one line changes, and the workflow behaves as before while the variable is not set.
3. **Given** the guide, **When** the operator reads it, **Then** it covers pull requests from forks, what a job that needs a particular architecture should do, why an organization variable of the same name must not exist, and what re-running a job does.

---

### User Story 9 - Accept the feature on a test repository, with redacted evidence (Priority: P1, last in sequence)

The feature is accepted only when a fixed list of checks has been run against a real test repository and written up, with simulated results kept apart from live ones.

**Why this priority**: Several facts this design rests on could only be read, not tried, where it was written. The live run is what turns them into knowledge.

**Independent Test**: The report template exists with every live row marked pending; the evidence export contains no credential; the scan passes.

**Acceptance Scenarios**:

1. **Given** the switch on own runners, **When** a job is queued in the test repository, **Then** it runs on the operator's own runner.
2. **Given** GitHub-hosted is chosen, **When** a job is queued afterwards, **Then** it runs on a GitHub-hosted runner; **and** a job that was queued before the change keeps the labels it asked for.
3. **Given** the provider is chosen, **When** a job is queued afterwards, **Then** it asks for the provider's labels.
4. **Given** the operator switches back, **When** the next job is queued, **Then** it goes to the operator's own runner.
5. **Given** a switch-back time, **When** it falls due, **Then** the switch-back happens.
6. **Given** budgets, **When** the operator opens the spend view, **Then** spend for the period is shown against the budget for each destination with its source and reading time, and reaching the budget does what the operator chose.
7. **Given** jobs ran on own runners, **When** the operator opens the spend view, **Then** their minutes and the estimated saving are shown with the rate used.
8. **Given** the variable is changed in GitHub directly, **When** the operator looks at the dashboard, **Then** the change is shown correctly.
9. **Given** the extra permission has not been granted, **When** the operator uses Running Man, **Then** the dashboard explains what is missing and everything else works.
10. **Given** the run is complete, **When** the evidence is saved, **Then** it is redacted, passes the credential scan, and the report states for every check whether it was observed live or simulated.

---

### Edge Cases

- **The variable holds something workflows cannot use** (not a list of labels, or an empty list): the dashboard says that jobs reading it will fail to start, not merely go elsewhere.
- **An organization variable of the same name exists**: when the repository's variable is removed, GitHub hands workflows the organization's value instead. Running Man cannot see organization variables in this step. It says so beside the switch, the guide says never to create one, and jobs that keep asking for cloud labels while the switch reads "own runners" are shown (FR-022) — that is how this case becomes visible.
- **A run that started before the change still has jobs to come**: a job's labels are fixed when that job is queued, not when its run starts, so later jobs of an earlier run may follow the new value. The dashboard's wording is "jobs queued afterwards", not "runs started afterwards".
- **A job is re-run**: whether a re-run reads the variable again was not established for this spec; the live run measures it and the guide records the answer.
- **Two operators, or an operator and an outside change, at once**: Running Man reads the variable immediately before writing; if it is not what the operator was shown, the change is refused and the new state is shown.
- **The destination that is on is edited or removed**: refused while GitHub holds its labels; its labels and name cannot change under a running state.
- **The own-runner labels change** (the deployment label is edited in Settings): an explicitly-set variable holding the old labels becomes "unrecognised"; workflows' own fallbacks are the operator's to update, and the guide says so.
- **The connected repository is changed while a destination is on**: refused until the switch reads "own runners" in the repository being left, or the operator confirms leaving the variable behind, in which case the dashboard of the new repository says nothing about the old one and the change record keeps the fact.
- **The repository's owner changes kind or the installation is suspended or removed**: readings fail; the dashboard shows the last reading with its age and why newer ones fail; a pending switch-back is shown as unable to act.
- **A reading arrives late or out of order**: only a reading newer than the one shown replaces it.
- **GitHub limits how often Running Man may ask**: job observation slows first, variable readings last; the dashboard says which figures are behind and since when.
- **Spend figures lag behind use**: the reading time is always shown; the budget action acts on the latest reading and is described as "as of the last reading", never as a cap.
- **A usage source reports in a currency other than US dollars, or figures that do not add up**: the reading is rejected and shown as failed with the reason; nothing is converted.
- **The budget is lowered below what is already spent**: the thresholds crossed are warned once, and the budget action fires if it is set to switch back and a destination is on.
- **The period turns over while a destination is on**: the destination stays on; spend starts from zero; a budget action that fired last period may fire again.
- **A job asks for labels that match two destinations, or the own runners and a destination**: cannot happen — label lists must differ (FR-006) — and a job whose labels match nothing known is listed as "none known".
- **A queued job is older than GitHub will keep it**: GitHub cancels a job that waited a day; it then leaves the list of unserved jobs and is not counted as served.
- **A stranger installs a public App**: listed, never used, and described as such (FR-065).
- **The token the operator supplied can do more than read**: Running Man shows what GitHub reports about it and asks for confirmation before keeping it (FR-047).

## Requirements *(mandatory)*

### Functional Requirements

**Scope and standing rules**

- **FR-001**: Running Man MUST remain a standalone Dockerized application with no built-in or expected dependency on Hola, on any hosting platform, or on any runner provider. No provider's name, labels, prices, programs or interfaces may be built into the product; a destination is data the operator enters. Everything in this spec MUST be achievable on the reference installation.
- **FR-002**: Running Man MUST NOT hand over, move, cancel, re-queue or re-run any job, MUST NOT register, start or stop any cloud runner, and MUST NOT change any setting of a provider or of GitHub other than the single variable of FR-009. Its only effect on routing is the value of that variable.
- **FR-003**: The standing rules of earlier features MUST hold unchanged: the server contacts no container engine; long-lived GitHub credentials stay on the server; a runner's one-job launch configuration is never stored, logged or put on a command line. This feature MUST NOT change the Mac worker's behaviour or its protocol.
- **FR-004**: This release MUST apply the switch, the observation of jobs and the spend figures to the connected repository and the account that owns it — one operator, one connected private repository, one paired Mac. The documentation MUST describe how an organization-wide switch would fit later (FR-070) without building it.

**Destinations**

- **FR-005**: The operator MUST be able to define, edit and remove cloud destinations in the dashboard. A destination has: a name; a kind (GitHub-hosted, or provider); a list of 1 to 10 runner labels; a declared CPU architecture (ARM64, x64, or not stated); optionally a rate per minute in US dollars; optionally a budget and an included allowance (FR-035); and, for a provider, a usage source (FR-039). There MUST be no destination until the operator defines one. At most one destination of the kind GitHub-hosted and at most eight providers may exist.
- **FR-006**: A destination's name MUST be unique. Its label list MUST differ, compared without regard to order or letter case, from the own-runner labels and from every other destination's label list, and each label MUST satisfy the same rules of form Running Man already applies to labels. An invalid destination MUST be refused with the reason.
- **FR-007**: A destination whose labels GitHub currently holds in the variable MUST NOT be removed and its labels MUST NOT be changed. A removed destination MUST remain readable in the change record and in past spend figures.
- **FR-008**: A destination's architecture MUST be shown wherever the destination is shown, worded as declared by the operator and not measured, and MUST never be derived from a label or a name. Before a change of destination that would change the architecture — compared with the measured architecture of the operator's own runners when switching from them, or with the declared architecture of the destination being left — or whose target declares no architecture, Running Man MUST warn, naming both, and require a confirmation.

**The switch**

- **FR-009**: The switch MUST be one GitHub Actions variable of the connected repository, holding a list of runner labels in the form workflows can pass to `runs-on`. Its name MUST default to `RUNNING_MAN_RUNS_ON` and MAY be changed by the operator only while the switch reads "own runners".
- **FR-010**: The state of the switch MUST be derived only from what GitHub returns when the variable is read, and MUST be exactly one of: **own runners** (the variable is absent, or holds exactly the own-runner labels); **a named destination** (it holds exactly that destination's labels); **unrecognised** (it holds anything else); **unknown** (GitHub could not be read, or Running Man is not permitted to read it).
- **FR-011**: Running Man MUST NOT create or change the variable until an operator chooses a cloud destination. Installing or upgrading MUST write nothing to GitHub.
- **FR-012**: When the operator chooses a destination, Running Man MUST write that destination's labels to the variable and then read the variable back. The dashboard MUST show as current only what a reading returned; between the write and the confirming reading it MUST show "requested, not yet confirmed", and if the write or the reading fails it MUST say the change is not confirmed and show the last reading with its age.
- **FR-013**: When the operator chooses own runners, Running Man MUST remove the variable and confirm by a reading that it is absent.
- **FR-014**: Exactly one destination can be on at a time. The operator MUST be able to go from one destination directly to another.
- **FR-015**: The dashboard MUST show, for the current state: which destination is on (or own runners); the labels GitHub holds; since when, using the time GitHub reports for the variable's last change, or for "own runners" the time Running Man first read it absent, worded as such; for how long; and, where the change was made in Running Man, by whom.
- **FR-016**: Running Man MUST read the variable at least every 60 seconds while it is permitted to, and at once when the operator asks. Every display of the state MUST carry the time of the reading it rests on. When GitHub has not answered, the last reading MUST be shown marked as not current with its age, and after 5 minutes without a reading the state MUST be shown as unknown with the last known value beside it.
- **FR-017**: A change of the variable that Running Man did not make MUST be detected at the next reading, shown within 2 minutes as "changed outside Running Man", and recorded with the value before and after. Running Man MUST say that the author of such a change is not known to it.
- **FR-018**: An unrecognised value MUST be shown word for word (up to a stated length, with anything shaped like a credential masked), together with whether it is a usable list of labels; when it is not, the dashboard MUST say that jobs reading the variable will fail to start. An unrecognised value MUST count as "not own runners" for FR-028 to FR-033 and FR-043. Running Man MUST NOT overwrite or remove it except: when the operator chooses a destination or own runners, after a confirmation that shows the value being replaced; when a switch-back time falls due (FR-030); or when the budget action fires (FR-043).
- **FR-019**: Before any write or removal that an operator requested, Running Man MUST read the variable and, if it differs from what that operator was shown, refuse the change and show the new state.
- **FR-020**: When the own-runner labels are changed in Settings while the variable holds a value, the state MUST be re-derived at once from the stored reading.
- **FR-021**: Beside the switch, in every state, the dashboard MUST state these limits in plain words: a change affects only jobs queued afterwards; a workflow can name a cloud label directly, so the switch is a routing switch and **not a security boundary**; pull requests from forks do not receive the variable and use the workflow's own fallback; Running Man cannot move, cancel or re-run a job; an organization variable of the same name would take over when the repository's is removed, and Running Man cannot see it.
- **FR-022**: Jobs that Running Man observes asking for labels that are neither the own-runner labels nor the labels the variable held when they were queued MUST be shown as "not routed by the switch", with the labels they asked for — while the switch reads "own runners", any job asking for other labels MUST be shown in this way.

**The permission**

- **FR-023**: The switch MUST require exactly one permission beyond those Running Man already has: read and write access to the Actions variables of the repositories the installation covers. No other permission may be requested for the switch. A GitHub App created by this release MUST request it from the start; an existing App MUST be led through adding it (FR-064).
- **FR-024**: Before the operator is sent to GitHub to approve anything, Running Man MUST explain: the permission's name as GitHub shows it; that it allows creating, changing and deleting every Actions variable of those repositories, not only Running Man's; that Running Man reads, writes and removes only the one variable of FR-009; that variables are not secrets and the permission gives no access to secrets; and what will not work without it.
- **FR-025**: Without the permission, every function of the previous release MUST work unchanged; the cloud panel MUST say which permission is missing, what it is for and how to grant it; no destination may be offered as selectable; and Running Man MUST NOT attempt a write it knows will be refused. With read access only, the state MUST be shown and changes not offered.
- **FR-026**: Running Man MUST notice that the permission has been granted within 2 minutes, or at once when the operator asks it to check, without being restarted.
- **FR-027**: When the permission is absent or withdrawn while the last reading showed anything other than own runners, the dashboard MUST show a prominent warning: the last reading and its age, that the state can no longer be read or changed, and that a switch-back time or budget action cannot act until the permission returns.

**Guards**

- **FR-028**: While the state is anything other than own runners, the dashboard MUST show how long it has been so.
- **FR-029**: The operator MUST be able to set, change and clear a switch-back time, when turning a destination on and at any time while one is on, as a duration or a clock time between 5 minutes and 30 days ahead. When a destination is turned on, 4 hours MUST be preselected, and having no switch-back time MUST take an explicit choice.
- **FR-030**: When a switch-back time falls due and the state is not own runners, Running Man MUST remove the variable, confirm by a reading, and record the change with the timer as its cause — within 2 minutes of the time when GitHub is reachable. When GitHub is not reachable or refuses, it MUST keep trying, no more often than every 15 seconds and no less often than every 60, and the dashboard MUST show the switch-back as overdue and since when. A switch-back that fell due while the server was not running MUST happen when it starts.
- **FR-031**: A change to own runners, by anyone, MUST clear the switch-back time. A change made outside Running Man to any other value MUST keep it. A change of destination made in Running Man MUST set the switch-back time the operator chose in that dialog.
- **FR-032**: Every change of the switch's state and every change of its settings — destinations, budgets, thresholds, budget action, switch-back time, usage sources and their credentials (the fact, never the value) — MUST be recorded and never altered afterwards: when; what before and after; the cause (an operator, the switch-back time, the budget action, or outside Running Man); and for an operator, the signed-in identity. The dashboard MUST show at least the latest 50 entries.
- **FR-033**: While the state is not own runners and no switch-back time is set, the dashboard MUST show a warning once the state has lasted 24 hours.

**Spend against a budget**

- **FR-034**: The billing period MUST be the calendar month in UTC, and all money MUST be in US dollars. The dashboard MUST state both.
- **FR-035**: The operator MUST be able to set, for the period: one budget for all cloud destinations together; optionally a budget for each destination; and optionally for each destination an included allowance, as minutes or as an amount. Any of these MAY be left unset.
- **FR-036**: For each destination the spend view MUST show, for the current period: minutes used; the listed value of that usage before any allowance; the amount billed, where the source reports it; what is left of the destination's budget; what is left of its included allowance; the name of the source; the time of the reading; and the basis of each figure — **reported** by the source, **entered** by the operator, or an **estimate** by Running Man.
- **FR-037**: The spend view MUST show the total for all destinations against the overall budget. When any part of the total is an estimate or unknown, the total MUST say so and name the part.
- **FR-038**: For the GitHub-hosted destination, the reported figures MUST be GitHub's own billing figures for the account that owns the connected repository, read with a read-only credential: either a read-only permission the operator has chosen to add to the App, where GitHub lets an App read an account's billing, or a read-only token the operator supplies. Which of the two is in use, or that neither is, MUST be shown. Neither MUST ever be needed for the switch. The figures MUST be shown by the usage categories the source itself reports, and the operator MUST be able to exclude a category from the count (for example one that turns out to hold their own runners' usage).
- **FR-039**: For a provider destination, the operator MUST be able to choose a usage source: none; figures entered by hand, each with the time they applied to; or a web address under the operator's control that returns figures in a documented, provider-neutral format, optionally with a read-only credential. The server MUST NOT run any program supplied by a provider. Documentation for a particular provider MUST say plainly where its interface was not verified.
- **FR-040**: Running Man MUST never present a figure it worked out as if a source had reported it. An estimate MUST be the job minutes Running Man itself observed for that destination in the connected repository, each job rounded up to a whole minute, multiplied by the rate the operator declared; it MUST be labelled "estimate" wherever it appears and show the rate, the minutes and that it covers the connected repository only. Where a destination has no declared rate, no money estimate MUST be shown, only minutes.
- **FR-041**: The spend view MUST show which repositories the spend came from where the source reports it, and which workflows where the source reports it. Where a source does not report one of these, the view MUST say "not reported by this source" and MAY show Running Man's own observation for the connected repository, labelled as an estimate.
- **FR-042**: The operator MUST be able to set warning thresholds as percentages of a budget (50, 80 and 100 by default). When a reading or an estimate first shows a budget's threshold crossed in a period, the dashboard MUST show a warning naming the budget, the threshold, the figure and its basis, and record it — once per threshold, per budget, per period.
- **FR-043**: The operator MUST be able to choose what reaching a budget does: **warn only** (the default) or **switch back to own runners**. With the latter, when the overall budget — or the budget of the destination that is on — is reached while the state is not own runners, Running Man MUST remove the variable, confirm by a reading, and record the change with the budget as its cause, the figure, and its basis, within 2 minutes of the reading. The action MUST fire at most once per budget per period; afterwards the operator MAY turn a destination on again after a confirmation that states the budget has been reached.
- **FR-044**: The budget action and the thresholds MUST act on the reported or entered figure where there is one, and on the estimate where there is none; in the second case every message and record MUST say "based on an estimate".
- **FR-045**: Reported figures MUST be read at least once an hour and at once when the operator asks, though no more often than once a minute per source. Every figure MUST show the time of its reading; a reading older than 6 hours MUST be marked as old. The spend view MUST state that sources report with a delay and that the budget action acts as of the last reading and cannot cap spend.
- **FR-046**: A credential for a usage source MUST be read-only as far as its issuer allows, MUST be kept only on the server, protected at rest in the same way as the GitHub App's key, and MUST never be logged, sent to a browser, written to a change record or included in evidence. The operator MUST be able to replace and remove it. Without any such credential the switch and everything else MUST work, and the spend view MUST say plainly that spend is unknown and what would make it known.
- **FR-047**: When the operator supplies a token, Running Man MUST try one reading with it before keeping it, MUST show what the issuer reports about what the token may do where the issuer reports that, and MUST require a confirmation before keeping a token reported as able to do more than read.
- **FR-048**: When a source fails, refuses, or returns figures that are malformed, inconsistent or not in US dollars, the reading MUST be discarded, the last good figures shown with their age, and the kind of failure shown. A failed reading MUST never appear as zero spend.
- **FR-049**: When a new period begins, the figures MUST start from zero for it, thresholds and the budget action MUST re-arm, and the closing figures of at least the previous 12 periods MUST remain viewable.

**What own runners saved**

- **FR-050**: The spend view MUST show, for the current period, the number of jobs that ran on Running Man's own runners and their total minutes, counting a job only when the runner that ran it is one this installation's server has a record of starting, and rounding each job's time up to a whole minute.
- **FR-051**: The operator MUST be able to name one destination as the comparison. The saving MUST be shown as those minutes multiplied by that destination's declared rate, labelled "estimate", with the rate and the destination's name. With no comparison or no rate, only the minutes MUST be shown, with what to set.
- **FR-052**: Where Running Man did not observe jobs for part of the period — before this release was installed, while it was not running, or while GitHub limited its requests — the figures of FR-040 and FR-050 MUST say since when they are complete.

**Availability**

- **FR-053**: The dashboard MUST show whether the operator's own runners can take a job now — yes with the number idle, or no with the reason (the Mac is not in contact, the pool is off, draining or held, or every runner is busy).
- **FR-054**: The dashboard MUST show how many jobs of the connected repository are queued asking for the own-runner labels and how long the oldest has waited.
- **FR-055**: The dashboard MUST list every job of the connected repository that has been queued for more than 2 minutes without a runner picking it up: the labels it asks for; whether those are the own-runner labels, a named destination's, or none known; how long it has waited; and a link to it in GitHub.
- **FR-056**: While a destination is on, when a job asking for that destination's labels has waited more than 5 minutes, the dashboard MUST show a warning that the destination is not picking jobs up, naming it and the wait, and stating that Running Man cannot move the job and what the operator can do.
- **FR-057**: While the state is own runners, when own runners cannot take a job or a job asking for their labels has waited more than 5 minutes, the dashboard MUST note that a cloud destination would take new jobs. This MUST be information only: nothing may be switched because of load.
- **FR-058**: Observing jobs MUST stay within a stated share of the requests GitHub allows the installation each hour (at most 600 an hour for everything this feature adds). When that is not enough, observation MUST slow down before readings of the variable do, and the dashboard MUST show which figures are behind and since when.

**The GitHub App on more than one account**

- **FR-059**: From Settings, the operator MUST be able to install the existing GitHub App on a further account or organization, through GitHub's own installation page, without the App being re-created and without the existing installation or the connected repository being affected.
- **FR-060**: Settings MUST list every installation of the App as GitHub reports it: the account and whether it is a person or an organization; whether all or selected repositories are covered; whether it is suspended; the permissions it has granted; and when the list was read.
- **FR-061**: The operator MUST be able to choose the connected repository from the private repositories of any installation that is not suspended and that the operator has accepted (FR-065), each shown with its account. Choosing one MUST follow today's rules for changing the repository and, in addition, MUST be refused while the switch in the repository being left reads anything other than own runners, unless the operator confirms leaving that variable as it is; the fact MUST be recorded.
- **FR-062**: Where the App can be installed only on the account that owns it, Settings MUST say so, show which account owns the App, and describe the ways to add another account — make the App installable by any account in GitHub's settings for the App, move the App to the organization, or re-create it, either as installable by any account or owned by the organization — stating that only the App's owner can do the first two, in GitHub, and that Running Man cannot. Where Running Man does not know whether the App is restricted to its owner (an App created by an earlier release), it MUST say so and say how to find out.
- **FR-063**: For each installation, Settings MUST show each permission this release uses as granted or missing, exactly as GitHub reports the installation's permissions, grouped as: needed for runners; needed for the cloud switch; optional, for reading spend from GitHub.
- **FR-064**: Where a permission is missing, Settings MUST guide the operator to add it without re-creating the App: who may change the App's permissions and where in GitHub; that each account where the App is installed must then approve the request, and where; that until then the installation keeps its present permissions; and Running Man MUST show the permission as granted once GitHub reports it (FR-026).
- **FR-065**: Running Man MUST use only the installation that covers the connected repository. Every other installation MUST be shown as not in use and never acted on, and Running Man MUST ask GitHub for the repositories of an installation only once the operator has accepted that installation as theirs — by returning from GitHub's installation page in the same signed-in session, or by an explicit choice in Settings. Where the App may be installed by anyone, Settings MUST say that others can install it and that such installations give them nothing in this Running Man.
- **FR-066**: Re-creating the App MUST remain available under its present conditions and MUST be presented as the last resort, after the paths of FR-062 and FR-064.
- **FR-067**: A GitHub App created by this release MUST request the permission of FR-023 and MUST NOT request the optional permission for reading spend; that one is added only by an operator who chooses to (FR-038).

**Reference workflow and guides**

- **FR-068**: The release MUST include a reference workflow that asks for its runner through the variable, falls back to exactly the own-runner labels when the variable is unset or not delivered, and prints what the job itself measured about the runner it ran on (operating system and architecture).
- **FR-069**: The release MUST include a short guide for moving an existing workflow to the variable: the one line to change; pull requests from forks; what a job that needs a particular architecture should do; why no organization variable of the same name may exist; what is and is not known about re-running a job; and the limit that all workflows reading the variable ask for the same kind of cloud runner.
- **FR-070**: The operator guide MUST gain a chapter covering: defining destinations, with GitHub-hosted and one third-party provider as worked examples; the permission and how to approve it; the limits of FR-021; budgets, thresholds and the budget action; usage sources and their credentials; installing the App on further accounts; and how an organization-wide switch would fit later.

**Evidence and upgrade**

- **FR-071**: The operator MUST be able to export a redacted record of this feature — states of the switch, the change record, readings of spend with their source, basis and time, and the observed jobs behind the estimates — with operators' identities replaced, the repository's and accounts' names withheld unless asked for, and no credential in any form.
- **FR-072**: The release MUST include an acceptance report listing every check of User Story 9 and the facts this design could not verify, each live row starting as pending, with simulated results kept apart from live ones. Saved evidence MUST pass the existing credential scan before it is committed.
- **FR-073**: Upgrading to this release MUST change nothing in GitHub and nothing on the Mac, MUST keep every existing record, and MUST leave the switch reading whatever GitHub holds.

### Key Entities

- **Cloud destination**: a place other than the operator's own hosts where a job can run. A name, a kind (GitHub-hosted or provider), a list of labels, a declared architecture, optionally a rate, a budget, an included allowance and a usage source.
- **The switch variable**: the one Actions variable of the connected repository that workflows read. What GitHub holds for it — absent, or a value and the time it was last changed — is the only source of the switch's state.
- **Switch state**: own runners, a named destination, unrecognised, or unknown; always tied to the reading it came from.
- **Reading**: one answer from GitHub or from a usage source, with its time. Every figure and state shown rests on a reading.
- **Change record entry**: one change of the switch or of its settings: when, before, after, cause, and who where known.
- **Switch-back time**: the moment at which Running Man returns the switch to own runners by itself.
- **Budget**: an amount for the period, for all destinations together or for one; with thresholds and one action.
- **Included allowance**: the minutes or amount a plan includes for a destination, as the operator declared it.
- **Usage source**: where a destination's reported spend comes from: GitHub's billing for the account, figures the operator enters, or a web address returning them in the neutral format.
- **Usage reading**: one period's figures from a source: minutes, value, billed amount, breakdowns, time, basis.
- **Observed job**: a job of the connected repository as GitHub lists it: the labels it asked for, when it was queued, started and finished, and which runner ran it. The basis of estimates, of own-runner minutes and of the unserved list.
- **Installation**: one account's installation of the GitHub App, as GitHub reports it, with the permissions it has granted. Exactly one is in use: the one covering the connected repository.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On a test repository with the switch on own runners, a newly queued job of the reference workflow runs on the operator's own runner.
- **SC-002**: After the operator chooses GitHub-hosted, the dashboard shows it as what GitHub holds within 30 seconds; a job queued afterwards runs on a GitHub-hosted runner; a job that was already queued keeps the labels it asked for.
- **SC-003**: After the operator chooses the provider, a job queued afterwards asks for the provider's labels, as GitHub itself lists them for that job.
- **SC-004**: After the operator switches back, the next queued job runs on the operator's own runner, and GitHub holds no variable.
- **SC-005**: A switch-back set for a given time has happened, and is confirmed by a reading, within 2 minutes of that time.
- **SC-006**: Every money or minute figure in the spend view carries its source, its basis (reported, entered or estimate) and the time of its reading; in a review of the view, zero figures lack any of the three.
- **SC-007**: When a reading shows a budget reached, the chosen action — a warning, or the switch back to own runners — is visible within 2 minutes of that reading.
- **SC-008**: The minutes run on own runners this period and their estimated saving are shown with the rate used, and the minutes equal the sum, job by job, of what GitHub lists for the jobs those runners ran, each rounded up to a minute.
- **SC-009**: A change made to the variable in GitHub directly is shown correctly — as the right destination, as own runners, or as unrecognised with its exact value — within 2 minutes.
- **SC-010**: Without the extra permission, the dashboard names what is missing and how to grant it, and every function of the previous release behaves as before: the previous release's automated checks pass unchanged.
- **SC-011**: In every automated scenario and in the live run, an unrecognised value is never changed by Running Man except through the three stated paths, and no job is ever cancelled, moved or re-run by Running Man: zero such requests are made to GitHub.
- **SC-012**: A queued job that no runner picks up appears in the unserved list within 3 minutes of passing the 2-minute mark, with a waiting time correct to within 1 minute.
- **SC-013**: No credential appears in any log, export, change record or saved evidence: the credential scan reports zero findings.
- **SC-014**: An operator can install the existing App on a second account and connect a repository there in under 10 minutes, with the App not re-created.
- **SC-015**: After a permission request is approved in GitHub, the switch becomes available within 2 minutes without anything being restarted.
- **SC-016**: Upgrading an installation creates zero variables and changes nothing in GitHub.
- **SC-017**: Everything this feature adds makes at most 600 requests to GitHub in any hour.
- **SC-018**: An existing workflow that names the own-runner labels directly is moved to the switch by changing one line, and behaves as before while the variable is not set.

## Assumptions

- **Releases 002 to 004 are the base.** This feature is specified against release 0.4.0. It would be release 0.5.0 and the next change to the stored data after the one in 0.4.0. Feature 005 (macOS jobs), which exists on paper only, claims the same release number and the same position in the sequence of data changes; whichever is built second takes the next number. Nothing here depends on 005.
- **The connected repository is private and trusted**, as since 002. A pull request from a fork of it runs the workflow's fallback labels — the operator's own runners — exactly as it does today; this feature does not change who can run code on the Mac, and the guide says how to keep fork pull requests off it.
- **One list of labels for every workflow.** All workflows that read the variable ask for the same destination's runners. Routing different jobs to different kinds of cloud runner is left for later.
- **The billing period is the calendar month in UTC and the currency is US dollars**, which is how GitHub's own figures are organised. An account whose provider bills on another cycle will see that provider's figures cut at month boundaries.
- **A budget measures listed value, not the bill.** Usage covered by a plan's included allowance counts toward the budget; the amount billed is shown beside it.
- **GitHub's billing figures cover the whole account**, not one repository. The budget is for the account's cloud usage as the source reports it; the connected repository's share is shown where the source gives it.
- **Reported figures lag.** How far GitHub's and a provider's figures run behind actual use was not established; the reading time is always shown and the budget action is never described as a cap.
- **Warnings appear on the dashboard only.** Sending them elsewhere (mail, chat) is left for later.
- **Facts about GitHub and providers were read, not tried.** GitHub's documentation and interface description were read from their public repositories on 2026-12-26; nothing could be exercised against GitHub, and the provider's documentation could not be reached at all. Each fact carries its confidence in `research.md`, and each unverified one has a row in the acceptance report.
- **The operator is the only user** and is identified as today, by the sign-in in front of Running Man.
- **Rates are the operator's.** Running Man ships no price list; a rate is what the operator typed for a destination, and estimates are only as good as it.

## Out of Scope

- **Automatic overflow by load**: switching because jobs are waiting or runners are busy. This step informs; the operator decides.
- **Hard blocking through runner groups** or any other enforcement that would stop a workflow naming a cloud label directly.
- **Any change to a provider's own settings**, including turning a provider on or off at the provider.
- **Serving several repositories or organizations at once** with the runner pool; **organization-level runners**; **an organization-wide variable switch** (described in the guide only, FR-070).
- **Routing different jobs to different destinations at the same time** (several variables or several label lists).
- **Reading a provider's usage by running the provider's program on the server**, and any built-in adapter for a particular provider.
- **Billing periods other than the calendar month, currencies other than US dollars, and a shipped price list.**
- **Notifications outside the dashboard.**
- **Removing or suspending installations of the App from Running Man.**
- **Changing GitHub's own budgets or spending limits.**
- **Measuring a destination's architecture.** It is shown as declared; the reference workflow prints what each job measured.

Each of these that is worth doing later is listed in `research.md` R12 to be filed as a GitHub issue.
