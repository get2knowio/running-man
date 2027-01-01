# Several repositories, several accounts

From 0.7.0 one Running Man serves several private repositories, of several
GitHub accounts, from one pool of hosts.

> **Not yet accepted against GitHub.** Everything here passes against an
> in-memory GitHub only. Every live check is pending: see the
> [acceptance report](../specs/010-several-repositories/evidence/acceptance-report-a.md)
> and [what the design read but could not try](../specs/010-several-repositories/evidence/README.md).
> Do the two boundary checks (A-05, A-06) before real work goes to an
> organization's runner group.

## In short

1. **Settings → GitHub Apps.** One App per account that needs its own. An
   organization's App is created with **Owned by organization**; **Add another
   GitHub App** adds one beside those you have. Adding an App never changes
   another: each keeps its key, its installations and its runners.
2. Install the App on the account, and accept the installation as yours.
3. **Dashboard → Add repositories.** Tick private repositories; save. The
   first repository is added here like any other.

That is all. Hosts are not paired again and workers are not changed.

## The dashboard is the whole landscape

The home page shows everything at once, and no repository is named in its
header:

- **The header** counts hosts, runners, and the repositories and accounts
  served; beside it, runners busy and idle and jobs waiting.
- **What needs a look**, in one strip: a host out of contact or held, an
  account suspended or whose App was removed or lacks a permission, a
  repository that is not being looked at, a job that has waited more than two
  minutes (with the labels no host offers, when that is why), a revoked host
  GitHub still lists, a budget mark, a cloud switch that needs a decision.
  "Nothing needs a look." when nothing does. A job that waits only behind a
  job its own scale set is running is said under the strip, in plain words:
  it is not counted and does not colour the strip
  ([scale-sets.md](./scale-sets.md)).
- **Activity**, as before.
- **Runners, by host.** Under each host, one line per runner: its state, and
  which repository its job comes from, or what it is ready for. A host that
  offers several kinds names the kind above its runners. A runner that has
  ended but whose cleanup did not finish stays listed: it says first how it
  ended, in the words of **Recent runners**, then why it is still there, with
  **Retry cleanup** beside it.
- **Jobs waiting**, in the header and on each repository, are jobs that wait
  for your own runners, whether or not a host offers what they name. A job
  that names a cloud runner is not counted here; the availability card counts
  those apart. The header reads "at least" when a served repository is not
  being looked at or has not been looked at in full.
- **Accounts and repositories.** One block per account, saying how it reaches
  the pool (an organization's runner group, or each repository on its own) and
  which App it is reached through; beneath it each repository with jobs
  waiting, jobs running and where, what was served today (jobs ended on your
  own runners since midnight by the clock of the browser you read it in) and
  the runners that serve it. The waiting figures are the
  same count as the Availability card's and the header's. Pointing at a block,
  or at a runner, marks its counterpart in the other list.
- **Cost and cloud**: spend against budget, minutes still on cloud runners,
  minutes run on your own, where new jobs go.

On a phone each host and each account is one line until you open it; one that
needs a look, or has jobs waiting, is opened for you.

With more than one repository served, **Show** narrows the page to one account
or repository; the choice is in the address and remembered in the browser.
With one repository there is nothing to choose and the page reads as it did.

## Targets

What you tick decides the **targets**; you do not create them.

| The repository belongs to | Target | Where runners register | What a runner can take |
| --- | --- | --- | --- |
| an organization | one for the organization | the organization, in a runner group Running Man creates | jobs of the ticked repositories of that organization |
| a personal account | one per repository | that repository | jobs of that repository |

A repository that is the only one served of its account is served **alone**
exactly as 0.6.x served it: registered with the repository, no group. From
0.8.2, once its organization has a second repository served, every one of
them is a member of the organization's runner group. A personal account's
repositories are always one target each. Which repository the cloud switch is
kept in (see [below](#what-still-acts-on-one-repository)) says nothing about
where runners register.

**The runner group is the boundary** for an organization. Running Man creates
it restricted to selected repositories, with public repositories not allowed,
and puts exactly the ticked repositories in it. It reads the group back before
every registration (a reading less than ten seconds old is used again) and once
a minute. If anyone changes it in GitHub (opens it
to all repositories, allows public ones, adds or removes a repository, deletes
it), Running Man registers nothing more for that organization, withdraws its
idle runners, lets running jobs finish, and says what differs. Only **Put the
group back** on the dashboard ends that; it is never done by itself. It never
adopts a group it did not create.

**If the organization cannot have such a group** (its plan refuses it, or the
App lacks the permission below), its repositories are served one by one, as a
personal account's are. Each row says so, why, and what to do.

### Moving an organization into its runner group (0.8.2)

An organization served one by one stays that way until **you** move it:
Running Man never creates a group or exchanges runners because a permission
appeared at GitHub. What it does by itself is notice. It lists its
installations again every ten minutes and whenever Settings is opened; when
the permission is there, Settings shows it as granted and each row of that
organization changes from "the permission is missing" to:

> **Move to a runner group**

Press it, read what it will do, press **Move now**. Then:

1. Running Man creates the group — selected repositories only, public ones not
   allowed, exactly the organization's served private repositories in it — and
   reads it back before registering anything, as for any group.
2. The repositories move into one **organization group** row. Their history
   stays: jobs, minutes and the estimated saving per repository, how far each
   was looked at, and the record of what happened to the rows they had.
3. The rows they had read "Removing", and say that their repository is served
   from the group now: their **idle** runners
   are withdrawn and the pool registers runners of the group in their place, a
   few per step as for any change of slots. A **busy runner is not touched**:
   its job finishes, and its slot then goes to the group.
4. The group's **minimum** is the largest minimum the rows had, its
   **maximum** the smallest maximum anybody had set (none if nobody had), the
   minimum lowered to the maximum if need be. Several repositories that each
   kept one runner ready now share one, since a runner of the group takes a
   job of any of them. The row's history records what was merged; change
   either number in the row afterwards.

If the organization's **plan refuses** a group, the rows say so and offer
**Try a runner group again**: GitHub is asked only when you press it. If
GitHub fails part-way, nothing is half-moved: the repositories stay served as
they were and the answer says what failed; pressing again is safe. A paused
row is left where it is: resume it first.

**One way per organization.** Adding a repository of an organization that
already has some served one by one asks for the group too, and the ones served
one by one join it together with the new one — the dialog says so before you
save. An organization with a group and one repository served on its own
beside it (as 0.7.0 to 0.8.1 left it) offers **Move to a runner group** on
that repository's row.

**From two repositories back to one.** The remaining repository stays in the
group, which shrinks to it: no runner is exchanged for the sake of tidiness.
Replacing a lone repository in Settings (with the pool drained, as always)
removes the group.

**Public repositories are never served.** Only private ones can be ticked. A
served repository that becomes public is stopped, with a notice. The
repository the cloud switch is kept in is the one exception to "stopped":
when it becomes
public, or leaves the App's reach, while it is in a group, it is taken out of
the group and gets a row of its own that says what is wrong. Nothing is
registered for it while that lasts. Once it is private and within reach again
it is served on its own, and its row offers **Move to a runner group**.

**A row that reads "Removing" for a long time.** It goes when its last runner
has ended and GitHub no longer lists a registration of it. Running Man asks
GitHub about that once a minute; while GitHub refuses or does not answer for
that repository, the row stays. While an organization's earlier *group* row is
still "Removing", a new group for that organization is refused: try again when
the row has gone.

## The permission an organization target needs

Organization permission **Self-hosted runners: Read and write**. An App created
by 0.7.0 under an organization requests it. For an organization-owned App you
already have, add it in GitHub (the App's settings → Permissions & events) and
approve the request on the installation; **the App is not re-created**.
Settings shows it as granted, awaiting approval or not requested, as GitHub
reports it. Until it is granted, that organization's repositories are served
one by one; once it is, see
[Moving an organization into its runner group](#moving-an-organization-into-its-runner-group-082).
An organization **owner** approves the request: GitHub → the organization →
Settings → GitHub Apps → the App → **Review request**.

## One pool of capacity

A host's capacity is not split between accounts. For each host and each kind of
runner it offers:

- every target that can be served keeps a **minimum** of runners ready there
  (1 unless you change it);
- the rest goes **where jobs are waiting**: a slot nobody needs is withdrawn
  from one target and registered for another, the target whose job has waited
  longest first;
- a target may have a **maximum**.

Moving a slot means withdrawing an **idle** runner and registering a new one. A
busy runner is never touched. At most two slots move per host in one step, and
a slot does not move back within two minutes. A host never holds more runners
than its capacity, whatever the targets.

Set a target's minimum and maximum, or **Pause** it, in its row. Both numbers
are per host.

**No minimum for one repository of a runner group.** A minimum for one repository of a runner group is not possible: GitHub gives a runner of the group to a job of any of its repositories.
The group's minimum keeps that many runners ready for all of them together.
Only a repository served on its own has runners that take nothing but its
jobs, and an organization's repositories are served one way (see "One way per
organization" above): a repository cannot be taken out of its group to be
served on its own beside it.

## One account's trouble is its own

An App suspended, an installation GitHub does not answer for, a group changed,
a permission withdrawn: that target stops, its slots go to the others, and it
comes back by itself once GitHub answers again (a changed group excepted). Idle
runners of a target that cannot be reached are stopped after ten minutes; their
registrations are listed as not confirmed removed.

**"App cannot see it"** on a target means GitHub answered and refused: the
repository is not, or no longer, within reach of its App. Give the App access
to it, or choose repositories it can reach. It is not the same as GitHub being
unreachable, and hosts do not wait for it. Such a target is asked about again
with a growing delay (up to five minutes), not every few seconds, and the
withdrawals of its idle runners wait for the same answer instead of being asked
for one by one. A GitHub that does not answer at all is asked at least every
thirty seconds, so its return is noticed within that.

## What still acts on one repository

The cloud switch and its variable, the budget action, GitHub's reported spend
and the availability heartbeat still act on **one repository** only: the one
you served first, unless you chose another. The dashboard names it wherever
that matters ("The cloud switch is kept in …") and says the others are not
covered yet. With several repositories served you can keep the switch in
another served repository: **Settings → Where the cloud switch is kept**; no
runner is interrupted or moved, also when both are in one runner group. That
repository's block on the dashboard has a link, **Keep the switch elsewhere**,
that leads there, and it is the one repository **Add repositories** will not
untick: stop serving it last, or keep the switch elsewhere first. Covering
every repository with the switch, the billing figures and the heartbeat is
planned, not built.

## What counts every repository

Everything that is counted rather than switched:

- **Waiting jobs.** The Availability card lists the jobs of every served
  repository that have waited more than two minutes, each with its repository,
  and says how many wait in each. The count is the same as the **waiting**
  figures of the repositories on the dashboard and as its header's.
- **The spend estimate** and the budgets compared with it: the cloud minutes
  observed in every served repository, each repository's part listed.
- **Own-runner jobs, minutes and the estimated saving**: the headline and the
  figures by host are of every repository; per account and per repository
  beneath.
- **Registrations that look like Running Man's and are not its own**, and what
  is left in GitHub after a host is revoked: looked for in every repository
  and runner group where runners are registered, each with a link to the
  right settings page.

Each repository is observed within its own installation's request allowance,
and counted from when it was first looked at. A total that cannot be complete
reads "at least", is marked **incomplete** and names what is missing. A
repository that is not being looked at — its App removed, or its account's
installation suspended, unreachable or being removed — is one of the things
named, and jobs last seen waiting in it are not listed as waiting; see
[What is counted](./cloud-runners.md#what-is-counted).

Two things about waiting jobs still follow the one repository the switch is
kept in: *Jobs the switch did not route* lists that repository's jobs only, and the hint that switching to a destination would help is given
only for a job the switch could move.

## Removing

Untick a repository to stop serving it: idle runners are withdrawn and a
running job finishes first. When an organization's last repository goes, its
runner group is deleted. An App that serves nothing can be removed in Settings:
its key is erased here; the App itself stays in GitHub until its owner deletes
it there.

## Limits of this release

Sixteen targets, fifty served repositories, eight Apps. A workflow selects
runners by labels exactly as before; labels are per host, not per account.
