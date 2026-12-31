# Cloud runners and spend

Running Man can send the **new** jobs of the connected repository to runners that
are not yours — GitHub's own hosted runners, or another provider's — and back
again, and it reports what that cost against a budget you set.

It does this with one thing only: an Actions **repository variable**, by default
`RUNNING_MAN_RUNS_ON`, that your workflows read in `runs-on`. Running Man sets
the variable, removes it, and shows what GitHub holds. It never hands a job to
anyone, never starts, cancels or re-runs a job, and never talks to a provider.

> **Status: not yet accepted.** Everything below was built and tested against a
> simulated GitHub. Nothing has been tried against GitHub or a provider. The
> open checks are listed in the
> [acceptance report](../specs/006-cloud-runners/evidence/acceptance-report.md).

## What the switch is, and what it is not

- **It is a routing switch, not a security boundary.** A workflow can name a
  cloud label directly, whatever the switch says. Running Man does not read
  your workflows and cannot stop that.
- **A change affects only jobs queued afterwards.** Jobs already queued keep the
  labels they were queued with; running jobs stay where they are.
- **Own runners are the safe state.** "Own runners" means the variable does not
  exist. A workflow then uses its own fallback, which names your runners — on
  whichever of your hosts carries the labels that fallback lists
  ([several hosts](#several-hosts)).
- **Pull requests from forks do not receive the variable.** They use the
  fallback: your own runners.
- **Running Man cannot move, cancel or re-run a job.**
- **Never create an organization variable of the same name.** When the
  repository's variable is removed, an organization variable of that name would
  take over, and Running Man cannot see it.
- **One repository is switched.** The switch acts on the first repository
  connected only. What is *counted* is wider: waiting jobs, the spend estimate
  and the own-runner figures are those of every repository served (see
  [What is counted](#what-is-counted)). Spend figures from GitHub are for the
  whole account that owns the first repository, and say so.

If a workflow of yours is to choose between your own runners and a fallback
**by itself**, from evidence that a runner is alive, see the
[availability heartbeat](./availability-heartbeat.md). It is separate from the
switch, and off by default.

## Moving an existing workflow

Replace the job's `runs-on` line. Before:

```yaml
runs-on: [self-hosted, linux, ARM64, running-man-mac]
```

After:

```yaml
runs-on: ${{ fromJSON(vars.RUNNING_MAN_RUNS_ON || '["self-hosted","linux","ARM64","running-man-mac"]') }}
```

Settings → **The line in a workflow** shows this line with your own labels and
your variable name. A complete example is
[`proof-workflow/running-man-switch.yml`](./proof-workflow/running-man-switch.yml).

Things to know before you move a workflow:

- **The fallback is each workflow's own choice among your own runners**: one
  host by its label, or a kind of runner on any host
  ([the table](./hosts.md#labels-how-a-workflow-asks-for-a-host)). If you change
  a host's label on its card, change the fallback in every workflow that names
  it. A fallback that names labels no host carries leaves jobs waiting in
  GitHub's queue, listed on the dashboard as asked for **something no host offers**.
- **Pull requests from forks use the fallback**, so they run on your own
  runners whatever the switch says. If you do not want fork pull requests on
  your runners at all, exclude them with a job-level condition:

  ```yaml
  if: github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository
  ```

  **That condition is not a security control.** A pull request from a fork
  runs the workflow file as the fork wrote it, so its author can remove the
  condition or name your runners' labels directly. The same is true of any
  rule written in the workflow, including the `runs-on` line above. What keeps
  a fork's code off your runners is set on GitHub's side: a private repository
  with fork pull request workflows left off, or, on a public repository,
  "Require approval for all external contributors" under Settings → Actions →
  General. Approval is a person's decision and nothing more: an approved run
  still executes the fork's code on the runner. Running Man is for
  repositories whose contributors you trust.

- **A job that needs a particular architecture** must check it itself. A
  destination may have another CPU architecture than your Mac. Print or assert
  `RUNNER_ARCH` in the job; do not read the architecture from a label.

  ```yaml
  - run: test "$RUNNER_ARCH" = "ARM64"
  ```

- **Every workflow that reads the variable asks for the same kind of runner.**
  There is one variable and one list of labels. Jobs that need different
  runners at the same time cannot share it.
- **Re-running a job: not yet established.** Whether a re-run asks for the
  labels of its first attempt or for what the variable holds now has not been
  tried (check C-13 of the acceptance report). Until it has, assume either.
- **Later jobs of a run already started: not yet established** (check C-04).

## The permission

The switch needs one more permission on the GitHub App:

| As GitHub shows it | Why |
| --- | --- |
| Repository permissions → **Variables: Read and write** | To read, set and remove the one variable. |

What it covers: creating, changing and deleting **every** Actions variable of
the repositories the App is installed on. GitHub offers nothing narrower.
What Running Man does with it: reads, writes and removes only the one variable
of the connected repository. Variables are not secrets, and the permission
gives no access to secrets.

An App created by 0.5.0 or later requests it from the start. For an App created
earlier, **do not re-create the App**:

1. The App's owner opens the App's settings in GitHub → **Permissions &
   events** → Repository permissions → Variables → *Read and write*, and saves.
   Settings → **GitHub App installations** links there and says who the owner
   is.
2. Each account where the App is installed is asked by GitHub to approve the
   new permission, on its installation page. Until it does, that installation
   keeps its present permissions and everything that works today keeps working.
3. Running Man notices the approval within two minutes, or at once with
   **Check now**.

Without the permission the dashboard says what is missing and offers no
destination. Runners, capacity, draining, recovery and evidence are unaffected.
With read access only, the state is shown and changes are not offered.

## Several hosts

From 0.6.0 there may be several runner hosts, each with its own label and, per
host, its own measured architecture.

- **"Own runners" means every host's.** A job counts as asking for your own
  runners when at least one host's runners carry every label it names — not
  only when it names one exact list, as in 0.5.0. With one host and the four
  labels of 0.5.0, every result is what it was.
- **A destination's labels must not be labels your own runners would also
  match.** A destination whose label list is contained in some host's five
  labels is refused. If you pair or relabel a host so that it comes to carry an
  existing destination's labels, the destination keeps its meaning and the
  dashboard warns that the host serves those labels too.
- **Switching back** leaves each workflow on its own fallback; Running Man does
  not choose a host. When several hosts carry a fallback's labels, GitHub
  chooses among them.
- **The architecture confirmation** compares the destination's declared
  architecture with every architecture measured on your hosts, and names them
  all when they differ among themselves.
- **Availability** is shown in all and per host, with the reason a host cannot
  take a job now. A waiting job is told by what it asked for:
  - labels some host's runners carry: listed with the hosts that could run it,
    and why each is not taking it;
  - `self-hosted`, or a label only your runners carry, that no host offers in
    full: listed as asked for **something no host offers**; Running Man cannot
    serve or move such a job;
  - a cloud runner — exactly a destination's labels, another label that begins
    with the same word as a provider destination's (`acme-4vcpu-…` declared,
    `acme-2vcpu-…` asked for), or a name GitHub gives its own runners
    (`ubuntu-…`, `macos-…`, `windows-…`): never listed, only counted in one
    line, "N jobs are waiting for cloud runners", by destination. A job that
    has a runner is in no list;
  - any other label: a closed group, "asked for a label Running Man does not
    know". No provider's labels are built in; declare a destination to have
    its jobs counted as that provider's.

  The repositories table and the Activity panel count as waiting only the
  first two kinds. Identical asks are one row with a count; five rows show and
  the rest open in place. A row that is not about a job your runners should be
  taking can be hidden in your browser until that finding goes away.
- **Savings** are counted in total and per host, by the record of the runner
  that ran each job — never by labels. A revoked host keeps its line.

## Destinations

A destination is what you declare: a name, a kind, 1 to 10 runner labels, an
architecture, and optionally a rate, a budget and an included allowance.
Nothing is built in — no provider names, no labels, no prices. Running Man
writes the labels to the variable as you enter them and checks none of them.
The architecture is **declared by you, not measured**; the dashboard says so
wherever it shows it, and asks you to confirm a switch that changes it.

There can be one GitHub-hosted destination and up to eight providers.

### Example: GitHub-hosted

| Field | Value |
| --- | --- |
| Kind | GitHub-hosted |
| Labels | `ubuntu-24.04-arm` |
| Architecture | arm64 |
| Rate | `0.005` dollars a minute |

The label is one GitHub documents for its ARM64 Linux runners, and the rate is
the one GitHub listed when this was written. Check both against GitHub's own
pages for your plan: Running Man does not know them and does not verify them.

### Example: Blacksmith — **unverified**

**This example is unverified.** Blacksmith's documentation could not be opened
when this was written. The labels, the rate, the allowance and the usage sketch
below come from second-hand extracts, and nothing was tried. Take every value
from Blacksmith's own documentation and dashboard before you use it. Running
Man contains no Blacksmith-specific code, name, label or price.

| Field | Value (unverified) |
| --- | --- |
| Kind | provider |
| Labels | `blacksmith-4vcpu-ubuntu-2404-arm` |
| Architecture | arm64 |
| Rate | as Blacksmith lists it for that runner |
| Included allowance | as your Blacksmith plan states |
| Usage source | none (estimate), figures entered by hand, or a usage address |

A provider's runners must already be set up for your repository or organization
with that provider. Running Man changes nothing there. If the provider is not
serving the labels, jobs wait in GitHub's queue; the dashboard counts them as
waiting for cloud runners and, while that destination is on, says it is not
picking jobs up.

## Switching

On the dashboard, the **Cloud switch** card shows where new jobs go *as read
from GitHub* — never what Running Man last asked for — since when, who changed
it, and when it was last read.

- **Send new jobs to …** sets the variable. You choose a switch-back time
  (default four hours, or never). Running Man asks for confirmation when the
  architecture changes or is not stated, when a budget is already reached, and
  when it would replace a value it did not put there.
- **Switch back to own runners** removes the variable.
- At the **switch-back time** Running Man removes the variable by itself, if it
  can reach GitHub and may still change the variable. If it cannot, the
  dashboard says the switch-back is overdue and keeps trying.
- A destination left on for more than 24 hours with no switch-back time is
  warned about.
- **A change made in GitHub directly** is followed, not undone: another
  destination's labels show as that destination, "changed outside Running
  Man"; any other value shows word for word as unrecognised; a value that is
  not a list of labels is shown with the warning that jobs reading it will fail
  to start.
- Every change is recorded with its cause and who made it.

Running Man never switches because of load. The **Availability** card shows
whether your own runners can take a job now, how many jobs wait for them, and
which queued jobs nothing has picked up for more than two minutes. With several
hosts it says so for each ([several hosts](#several-hosts)).

## Spend

The **Spend** page shows, for each destination and calendar month (UTC, US
dollars): the figure, its **basis**, its source and when it was read.

| Basis | Meaning |
| --- | --- |
| reported | Read from the source: GitHub's billing usage, or a usage address. |
| entered by hand | Figures you typed in, with your name and the time. |
| estimate | Worked out by Running Man: minutes of the jobs it observed in every repository served, each rounded up to a whole minute, times the rate you declared. |
| unknown | Nothing to go on. Never shown as zero. |

**Figures lag.** Sources report with a delay, and each is read at most once a
minute and at least once an hour. A figure read more than six hours ago is
marked old. A failed reading is shown as a failure beside the last good figure.

### What is counted

With one repository served, everything on the page is of that repository, as
before. With several:

- **The estimate** adds the minutes of the jobs observed in **every repository
  served**, and lists each repository's part beneath the destination's figure.
  Budgets and their warnings are compared with all of it.
- **Your own runners** — jobs, minutes, by host and the estimated saving — count
  every repository, by account and repository beneath.
- **The dashboard's Availability card** lists the waiting jobs of every
  repository, each named, and says how many wait in each. That count is the
  same as the rows of the accounts table.
- A repository you stopped serving stays counted for the months it was served.

**Each repository is counted from when Running Man first looked at it, and no
earlier.** Jobs that ran before that are not in any figure; the page gives the
time for each repository under *What is counted*. Each repository is looked at
within its own App installation's request allowance (at most 600 requests an
hour for each installation), so the more repositories one installation serves,
the less often each is looked at. Counting every repository asks GitHub for
nothing more: the figures are built from what was already observed.

**A total that cannot be complete says so.** The headline then reads
"at least $X", is marked **incomplete**, and a list under it, *Not in the
total*, names each thing that is missing. It is never shown as a smaller figure
without the mark. What can be missing:

- **A repository whose jobs have not all been looked at** since a given time
  (GitHub did not answer, or the installation's allowance was used up): its
  part of an estimate may be short. This marks the total with one repository
  served too; before, it was only said beside the estimate.
- **A repository not looked at yet**: none of its jobs is counted so far.
- **A repository that is not being looked at**, with why: its GitHub App is not
  installed (the first repository's App was removed), or the installation of
  the App on its account is suspended, does not answer, or is being removed.
  Whatever runs in it meanwhile is in no estimate. Jobs last seen waiting in it
  are **not listed as waiting**: what was last seen says nothing about now. The
  dashboard warns with the same names and reasons, and the Availability card
  says which repositories it is not showing jobs for. This is said with one
  repository too.
- **An account GitHub's figures are not read for.** GitHub's billing figures
  are read for one account: the one that owns the first repository connected.
  When a GitHub-hosted figure is *reported*, minutes Running Man observed in
  repositories of another account are not in it. They are shown beside it with
  what they would cost at the rate you declared, and are **not added** to the
  reported figure: an estimate is never added to a reported figure. This stays
  so when that first repository's App is removed: the figure last read is
  still that account's. Reading GitHub's figures for each account is planned,
  not built.
- **A destination whose spend is unknown**: named in the same list.

The dashboard's cloud switch card says the same in short: "at least $X", the
mark, and the list.

**When more began to be counted.** Releases up to 0.9.0 counted the first
repository only, also when several were served. The first time a later release
runs with several repositories, the estimate rises by the minutes already
observed in the others, without more having been spent. Running Man writes
this once in the cloud switch's *Recent changes* ("Every repository served is
counted from here on"), with what the month's total was and became, and the
Spend page says since when.

**Nothing is switched back by the rise alone, and no budget is lost by it.**
For each budget that the wider count alone carried to its amount, Running Man
keeps how much of the budget's figure had been spent in the other repositories
before they were counted — the *excess*. That budget's switch-back **waits
only until the figure, less that excess, reaches the budget**. Example: a
total budget of $0.06; the first repository had spent $0.025 and the others
$0.05, so the figure became $0.075 and the excess is $0.05. The budget switches
back when the figure reaches $0.11 ($0.06 + $0.05). Everything spent after the
rise counts in full, in whichever repository: so the budget acts when the
count of releases up to 0.9.0 would have reached it at the latest, and sooner
when the new spend is in another repository.

- **Changing a budget ends its wait.** Set the budget's amount again (any
  amount other than the one it has) and it is compared with the whole figure
  from then on: if the figure is already past the new amount, the next tick
  switches back. *Recent changes* records who did it.
- **A waiting budget keeps no other budget from acting.** If the total waits
  and the budget of the destination that is on is reached by later spend, that
  budget switches back.
- **The wait is of the month the rise happened in.** From the next month every
  budget is compared with the whole figure.
- The warning on the dashboard and the budget's line on the Spend page give
  the excess and the figure at which it switches back. They say so only where
  a switch-back is what would otherwise happen: the action is "switch back",
  and new jobs are not on your own runners. With "warn only" there is nothing
  to wait.
- You can always switch back yourself.

**The excess is settled after each repository has been looked at once,
completely.** After an upgrade Running Man first looks at every repository
served: a job that finished in another repository while the server was down is
then part of the excess, not spend that followed. Until that is done (usually
the first minute or two) a budget acts exactly as the count of one repository
says, and the warning says the amount is still being worked out. A repository
that is not being looked at is not waited for, and none is waited for longer
than an hour; the entry in *Recent changes* says when it was written before
every repository had been looked at.

### Budgets

Set a total budget in Settings → **Budgets**, and optionally one per
destination. Running Man warns at the percentages you set (50, 80 and 100 by
default). When a budget is reached you choose what happens:

- **warn only**, or
- **warn, and switch new jobs back to own runners**.

**The budget action is not a cap.** It acts as of the last reading, which lags;
jobs already queued or running are not stopped; it acts once per budget and
month, and only for the total budget or for the destination that is on. After
it has acted you can turn a destination on again, with a confirmation.

**It needs the first repository connected.** The switch is that repository's
variable. If its GitHub App is removed, nothing can switch back: the warning
says that Running Man cannot change the variable, the log says once what
blocks it, and nothing is attempted until the repository is connected again.
Remove the variable in GitHub if new jobs should return to your own runners.

### What your own runners saved

The Spend page counts the jobs and minutes your own runners ran this month.
Choose a destination to compare with, and it shows what those minutes would
have cost at that destination's declared rate — **always an estimate**, with
the rate used. Other runners may be faster or slower. With several hosts the
count and the estimate are also shown per host; with several repositories the
headline is all of them, and each account and repository is listed beneath.

### Usage sources

**GitHub's figures** (for the GitHub-hosted destination) are for the whole
account that owns the first repository connected, and for that account only:
see [What is counted](#what-is-counted) for what the page says when
repositories of another account are served. Settings → **Usage sources** offers
three ways:

- **Not at all** — the default. Spend is an estimate or unknown.
- **With a read-only token you supply.** Stored encrypted, tried once before it
  is kept, never shown again, never logged. If GitHub reports that the token
  can do more than read, Running Man asks before keeping it. This works for a
  personal account too.
- **Through the GitHub App** — opt-in, organizations only. It needs the
  optional organization permission **Administration: Read-only**, which also
  lets the App read other organization settings. It is never part of the App
  by default: the App's owner adds it and the organization approves it, the
  same way as the Variables permission. Running Man uses it only to read
  billing usage. Whether GitHub answers an App this way is not yet established
  (check C-20); the token route stays available either way.

**A provider's figures** come from one of:

- **none** — estimate only;
- **figures entered by hand** — the month's totals as the provider shows them
  to you;
- **a usage address** — an `https` address that answers
  `GET <address>?period=YYYY-MM` with this document:

  ```json
  {
    "format": "running-man-usage/1",
    "period": "2026-12",
    "as_of": "2026-12-26T18:00:00Z",
    "currency": "USD",
    "minutes": 1240,
    "value": 3.10,
    "billed": 0.00,
    "covered": 3.10,
    "by_category":   [{ "name": "4vcpu-arm", "minutes": 1240, "value": 3.10 }],
    "by_repository": [{ "name": "owner/repo", "minutes": 1240, "value": 3.10 }],
    "by_workflow":   [{ "name": "ci.yml", "minutes": 900, "value": 2.25 }]
  }
  ```

  `format`, `period`, `as_of`, `currency` (`USD`), `minutes` and `value` are
  required; the rest is optional. Redirects are not followed, the answer may be
  at most 256 KB, and it must arrive within 20 seconds. An optional credential
  is sent as a bearer token to that address only; it is stored encrypted, tried
  once before it is kept and never shown again.

  What produces the document is yours to run, on a machine of your own.
  Nothing that produces it ships with Running Man. For Blacksmith, a small
  script around its command-line usage report might do it — **unverified**: no
  Blacksmith interface could be read when this was written.

## Installing the App on another account

Settings → **GitHub App installations** lists every installation of the App
with its account, its permissions and whether it is in use. Only the
installation that covers the connected repository is in use.

- **Install on another account** sends you to GitHub. An installation that
  appears there is listed and **not used** until you accept it as yours.
- If GitHub does not offer the other account, the App is restricted to its
  owner. The App's owner can make it installable by any account (this cannot
  be undone once another account has installed it) or move the App to the
  organization, both in the App's settings in GitHub. Running Man can do
  neither. From 0.7.0 you can add another App, owned by the organization,
  beside the one you have.
- **To keep the App private**, create it under the organization that is to
  install it: a private App can be installed on its owner's account, and an
  organization can be that owner. In Settings, type the organization's name
  under **Owned by organization**, next to **Create and install GitHub App**
  at first creation or next to **Add another GitHub App** later (0.7.0; the
  App you have is kept). Left empty,
  the App is created under your own account, as before.
- Others may install a public App. That gives them nothing in your Running
  Man: an installation is never used until an operator here accepts it.
- Connecting a repository of another account while the switch of the present
  repository is not on own runners asks you first: switch back, or leave the
  variable as it is, knowingly.

## Evidence

`GET /api/cloud/evidence?since=<ms>` exports the state, the change record,
the destinations and the spend of the period with identities replaced and
names withheld (`includeNames=1` adds destination, account and repository
names). It never contains a credential, a usage address or GitHub's error
text.

## Later: an organization-wide switch

Not in this release. It would be the same variable at organization level, with
a repository's own variable overriding it, and would need the organization
permission "Variables: Read and write". Until then, do not create an
organization variable of the same name by hand.
