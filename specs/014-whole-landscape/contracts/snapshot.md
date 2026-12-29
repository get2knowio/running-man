# Contract: the dashboard snapshot (`GET /api/state`, and each event of `GET /api/events`)

Delta against 0.8.3 (`shared/snapshot.ts`). Everything not named is unchanged. Additions are
additive: a tab of an earlier release ignores them.

## Increment A

### Added: `landscape`

```ts
landscape: {
  /** What the header says. */
  totals: { hosts: number; runners: number; busy: number; idle: number; starting: number; repositories: number; accounts: number; waiting: number };
  /** Everything that needs a look, most pressing first. `ref` says which line it is about. */
  attention: Array<{
    kind: "host" | "account" | "repository" | "job" | "budget" | "switch" | "heartbeat";
    ref: string;            // a host id, an account login, or "<owner>/<name>"
    name: string;           // what to show: the host's name, the account, the repository
    line: string;           // one phrase, in the page's words
  }>;
  /** Every account that has a served repository, in the stable order of its first target. */
  senders: Array<{
    account: string;
    accountType: "User" | "Organization" | null;
    /** How its repositories reach the pool. */
    via: "runner_group" | "each_repository";
    /** Why an organization is not served from a group; null otherwise. As `TargetView.fallback`. */
    fallback: "group_refused" | "permission_missing" | null;
    app: { ref: string; slug: string; installedOn: string | null };
    state: "serving" | "attention" | "paused" | "removing" | "checking";
    targets: Array<{
      id: string;                       // as `targets[].id`: actions go to /api/targets/:id as today
      group: { name: string } | null;
      runners: { idle: number; busy: number; starting: number };
      /** Hosts that hold a runner for it now, by id. */
      hosts: string[];
      repositories: Array<{
        id: number;
        fullName: string;
        waiting: number;
        oldestWaitingSince: number | null;
        /** Jobs running on own runners now. */
        running: Array<{ runnerId: string; hostId: string; since: number; url: string | null }>;
        servedToday: { jobs: number; minutes: number };
        /** A waiting job asks for labels no host's kind carries: the labels, once per distinct set. */
        noHostOffers: string[][];
        /** Figures before this time are not complete; null when never observed. */
        completeSince: number | null;
        behind: boolean;
        /** What is wrong with it, in one phrase; null when nothing is. */
        trouble: string | null;
      }>;
    }>;
  }>;
}
```

### Changed: `runners[]`, `recentRunners[]`

`target` is always present for a runner that has one (today it is sent the same way; the page shows
it only "once there is more than one"). Added to each runner:

```ts
kind: string;               // the host kind it runs as, in the words of the host row
job: { repository: string | null; since: number } | null;   // beside the existing job result
```

### Deprecated, still sent

`repo`, `github.owner`, `github.accessOk`, `github.missing`, `targets[].primary`,
`targets[].repositories[].primary`. Nothing in the page of this release reads them. They are sent
for one release so that an open tab of 0.8.3 keeps rendering, then removed (increment F).

### Unchanged in A, and named on the page as one repository's

`cloud` and `heartbeat` are still those of the first repository. The page shows them in the
"Where new jobs go" tile with that repository's name and "the others are not covered yet" (FR-017).

## Increment B

- `cloud.availability.waiting`, `oldestWaitingSince`, `cloud.unserved`: of every served repository.
- `cloud.spend`: the estimate counts every served repository. Added: `cloud.spend.repositoriesCounted: number`.
- `landscape.totals.waiting` equals `cloud.availability.waiting` plus jobs no host offers.

## Increment C

`cloud` becomes a roll-up. Added:

```ts
cloud.repositories: { total: number; own: number; destination: number; unknown: number; unrecognised: number };
cloud.exceptions: Array<{ repository: string; state: string; destination: string | null; switchBackAt: number | null; overdue: boolean }>; // at most 10, then a count
```

`cloud.state`, `cloud.pending`, `cloud.switchBack` are sent only when every repository is in one
place and one state (a single repository, or one organization); otherwise null. A page of 0.8.3
then shows "not known", which is true of "the" switch.

`landscape.senders[].targets[].repositories[]` gains `switch: { state, destination, from: "organization" | "repository" | "none", readingAt }`.

## Increment D

```ts
cloud.spend: {
  period: string;
  totalMicros: number | null; budgetMicros: number | null;
  includesEstimate: boolean; incomplete: boolean; readAt: number | null;
  accounts: Array<{ account: string; valueMicros: number | null; budgetMicros: number | null; basis: "reported" | "entered" | "estimate" | "unknown" | "mixed" }>;
}
```

## Increment E

```ts
heartbeat: { on: number; failing: Array<{ repository: string; reason: string }>; lastSuccessAt: number | null } // a roll-up
```

The setting and state of each are in `GET /api/cloud` (operator-api.md).
