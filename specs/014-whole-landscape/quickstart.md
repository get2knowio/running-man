# Validation Guide: The Whole Landscape

How to see each increment work. Stand-in checks run against the in-memory GitHub and stand-in hosts
and are **simulated**: they show what the logic does and nothing about GitHub. Live checks are on
the lab and are reported with redacted names; no simulated row may stand in for a live one.

## The mock-up

Open [mockups/home.html](./mockups/home.html) in a browser (no network is used). The bar at the top
chooses the case:

- `?case=one` — one repository;
- `?case=three` — two accounts, three repositories, one runner group (the default);
- `?case=ten` — three accounts, ten repositories, six hosts, one host with two kinds, four things that need a look.

"Show" works (`&scope=account:example-org`, `&scope=repository:example-org/ios`). Point at a
repository or a runner to see its counterpart marked. Every name and figure is invented; the page
says "Mock-up, invented data". The tiles show the roll-ups as they stand after increment D; in
increment A they hold what the server has then (see A-9).

## The fixture used throughout

Two accounts, three repositories: a personal account with one repository (the first connected), an
organization with two repositories in one runner group; two hosts with two slots each; one
GitHub-hosted destination at a declared rate; an overall budget. `tests/targets-support.ts`
(`severalAccounts`, `fleet`) and `tests/cloud-support.ts` already provide it.

## Increment A — the home page

Stand-in:

| # | Do | Expect |
| --- | --- | --- |
| A-1 | Open the home page with the fixture | Header "2 hosts · 4 runners · 3 repositories of 2 accounts"; no repository's name above the lists |
| A-2 | Queue a job in each repository of the group; let one be taken | That runner's line names the repository and the run; the other repository's line reads 1 waiting with its age |
| A-3 | Finish the job | "Served today" of that repository rises by one job; the runner's line goes; a new idle line appears |
| A-4 | Queue a job asking for a kind no host offers | Its repository's line says which kind; it is listed under what needs a look after two minutes |
| A-5 | "Show": the organization | Only its block; only its runners; "N other runners not shown"; the address holds `scope=`; reload keeps it |
| A-6 | Open an address with a scope that does not exist | Everything is shown, with one line saying so |
| A-7 | Let one host fall silent | Its runners read "not confirmed"; it is under what needs a look |
| A-8 | Search the built page, Settings and Spend for "primary" | Not found |
| A-9 | Read the "Where new jobs go" tile | It names the one repository the switch still acts on and says the others are not covered yet |
| A-10 | New database: create an App, accept the installation, press "Add repositories", tick one | Served; Settings was not needed |
| A-11 | One repository only | No "Show"; no per-account lists; no "of 1" |
| A-12 | 390 pixels wide, each of the three cases | No sideways scrolling; every figure readable |
| A-13 | A tab of 0.8.3 left open across the upgrade | Still renders |

Live (lab): L-A1 the header and both lists match what the hosts and GitHub show; L-A2 a real job of
a group repository is named on its runner's line within a minute of being taken.

## Increment B — count everything

| # | Do | Expect |
| --- | --- | --- |
| B-1 | The run of research.md R1 | Spend estimate 15 minutes, not 5; each repository's part listed |
| B-2 | Same | Three jobs waiting more than two minutes, each with its repository |
| B-3 | Same | Own runners: 2 jobs, 6 minutes as the headline; by host counts both |
| B-4 | Start the release on a database where the wider figure crosses a threshold | One `counting_widened` entry, with the budget's excess; the threshold recorded once; nothing switched back |
| B-4a | Then spend until the figure less the excess reaches the budget | Switched back, once; before that figure, not |
| B-4b | Instead, change the budget's amount | The hold ends (`counting_hold_released`); the budget is compared with the whole figure |
| B-4c | With the total held, let the on destination's own budget be reached by later spend | That budget switches back |
| B-4d | A job finishes in a second repository while the server is down for the upgrade | Its minutes are in the excess; nothing switched back |
| B-5 | Put one repository's observation behind | The figure is marked incomplete and names it |
| B-5a | Remove the first repository's App; or suspend an account's installation | "At least", incomplete, the repository named with why; its waiting jobs not listed; a warning on the dashboard |
| B-6 | Register a look-alike runner in the organization | Listed as "not ours, not touched", with a link to the organization's runners |

## Increment C — the cloud switch

| # | Do | Expect |
| --- | --- | --- |
| C-1 | Grant the organization permission; press "Move the switch to the organization" | One organization variable, limited to the two repositories; read back; both show the state "from the organization" |
| C-2 | Switch the organization to the destination | One write; both repositories on the destination; the personal repository unchanged; roll-up "1 of 3 on own runners" |
| C-3 | Switch one repository of the organization back alone | Its own variable is written; its line says "set for this repository"; "Follow the organization again" deletes it |
| C-4 | Switch everything, with the personal repository's write failing | Outcomes: organization confirmed, repository refused with the reason; nothing retried |
| C-5 | Set a variable in a repository from outside | Shown as "set in the repository, not by Running Man"; an organization switch leaves it |
| C-6 | Add a third repository to the group | The variable's list of repositories follows the group; read back |
| C-7 | A switch-back time for everything; let it pass with one place unreachable | The others go back; that one is overdue by itself |
| C-8 | Without the permission | Each repository switched by its own variable; the row says what to grant |
| C-9 | Untick a repository that is on the destination | Refused until confirmed |
| C-10 | Upgrade from B with the switch on a destination | The first repository's place holds the same state, since the same time; nothing was written to GitHub |

Live, before C is relied on: **C-L1** an organization variable limited to selected repositories is
readable by a workflow of a selected repository and not by one of another; **C-L2** a repository
variable of the same name wins; **C-L3** the App writes it with the organization permission
"Variables: Read and write" and is refused without. If any fails, C ships with the per-repository
way only and the organization way is withdrawn from the page.

## Increment D — spend and budgets per account

| # | Do | Expect |
| --- | --- | --- |
| D-1 | Read GitHub's figures for the organization; none for the personal account | Two accounts: one "reported", one "estimate"; the total says it includes an estimate |
| D-2 | Make the organization's reading fail | The total is "incomplete"; the last good figure stays, with its time; never zero |
| D-3 | Give the organization a budget and cross it with the action "switch back" | Only the organization's repositories are switched back |
| D-4 | Store a token for the personal account | Tried once; never shown again; that account's figure becomes "reported" |
| D-5 | Upgrade from C | The overall budget and the first account's source are as before; no threshold is recorded again |

Live: D-L1 the organization's figure equals what GitHub's billing page shows for the period.

## Increment E — heartbeat per repository

| # | Do | Expect |
| --- | --- | --- |
| E-1 | Turn it on for one repository of each account; make only one account's runners idle | Only that repository is dispatched |
| E-2 | Remove the workflow file from one | That one stops and is named under what needs a look; the other goes on |
| E-3 | Upgrade with a heartbeat on | It is on for the same repository, with the same setting |

## Increment F — the first repository like any other

| # | Do | Expect |
| --- | --- | --- |
| F-1 | Untick the repository that was connected first, with two others served | It stops as any other; observation, spend and heartbeats of the others go on |
| F-2 | Upgrade a single-repository installation | No runner is exchanged; every existing suite for single mode passes unchanged |
| F-3 | Go back to the release before | It opens the database and finds a served repository where it looks for one |

## Checks that must pass on this branch (documents only)

```sh
bun tsc --noEmit
bun test tests/integration/docs.test.ts
bun scripts/scan-evidence.ts specs/*/evidence
```
