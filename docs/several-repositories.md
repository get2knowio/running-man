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
3. **Dashboard → Add repositories.** Tick private repositories; save.

That is all. Hosts are not paired again and workers are not changed.

## Targets

What you tick decides the **targets**; you do not create them.

| The repository belongs to | Target | Where runners register | What a runner can take |
| --- | --- | --- | --- |
| an organization | one for the organization | the organization, in a runner group Running Man creates | jobs of the ticked repositories of that organization |
| a personal account | one per repository | that repository | jobs of that repository |

The first repository you connected (the one of 0.6.x) stays a target of its
own, registered with the repository, whatever account owns it.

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
personal account's are. The target's row says so.

**Public repositories are never served.** Only private ones can be ticked. A
served repository that becomes public is stopped, with a notice.

## The permission an organization target needs

Organization permission **Self-hosted runners: Read and write**. An App created
by 0.7.0 under an organization requests it. For an organization-owned App you
already have, add it in GitHub (the App's settings → Permissions & events) and
approve the request on the installation; **the App is not re-created**.
Settings shows it as granted, awaiting approval or not requested, as GitHub
reports it. Until it is granted, that organization's repositories are served
one by one.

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

The cloud switch, the budgets, reported spend and the availability heartbeat
act on the **primary repository** only: the one you connected first, marked
**primary**. With several repositories served you can make another served
repository the primary one in Settings; no runner is interrupted. Routing each
repository to the cloud by itself is planned, not built.

Own-runner jobs, minutes and the estimated saving are counted for every served
repository: per repository, per account and in total, on the Spend page. Each
repository is observed within its own installation's request allowance.

## Removing

Untick a repository to stop serving it: idle runners are withdrawn and a
running job finishes first. When an organization's last repository goes, its
runner group is deleted. An App that serves nothing can be removed in Settings:
its key is erased here; the App itself stays in GitHub until its owner deletes
it there.

## Limits of this release

Sixteen targets, fifty served repositories, eight Apps. A workflow selects
runners by labels exactly as before; labels are per host, not per account.
