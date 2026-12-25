# Research: Control Mac Runner Capacity from the Dashboard

**Date**: 2026-12-25 · **Spec**: [spec.md](./spec.md)

Sources: a read-through of this repository at `83d8094` (branch `claude/running-man-specs-02-04`, which carries the implemented but not yet merged feature 002); anchors below are `file:line` at that commit. The 002 design documents in `specs/002-first-arm64-job/` were read in full and are referred to as "002 R6", "002 FR-029" and so on.

Two markers are used throughout:

- **Verify in implementation** — rests on documentation knowledge that could not be exercised from the planning environment; must be confirmed by a test against recorded output or by the live run.
- **LIVE VALIDATION PENDING** — can only be confirmed on a real Apple Silicon Mac with a real GitHub repository. Never described as done until [evidence/README.md](./evidence/README.md) says so.

## R0 — What this feature stands on, and what is not yet proven

- **Fact**: 002 is implemented and its automated suite passes (`specs/002-first-arm64-job/evidence/README.md`: 270 server/worker tests, 29 frontend tests). Both of its live validations are still **LIVE VALIDATION PENDING**; nobody has run the worker on a real Mac yet.
- **Consequence**: everything here reuses a launch path that is unverified live in exactly the places 002 flagged "verify in implementation":
  - the GitHub App permissions and the just-in-time registration call (002 R6; `src/github/client.ts:163`);
  - that the stock runner image honours `ACTIONS_RUNNER_INPUT_JITCONFIG` (002 R8; `worker/docker.ts:37`);
  - the shape of `docker context inspect` on Docker Desktop, OrbStack and Colima (002 R7; `worker/facts.ts:82`);
  - the runner binary path inside the default image (002 R7).
- **Decision**: do not re-design any of those. If the live run of 002 changes one of them, the change lands in 002's code and this feature inherits it, because every runner here is launched by the same functions. The plan sequences this feature's own live validation (quickstart section B) **after** 002's sections B and C have passed.
- **Not assumed suitable** (the source prompt's instruction): each existing piece is judged in R12 before being kept.

## R1 — Desired state is declarative; a control loop closes the gap

- **Decision**: The operator never starts a runner. The operator edits one saved record — *started or drained* plus *a number* — and a server-side control step, run on every reconciler tick and immediately after any relevant event, compares it with what exists and creates or retires runners to close the gap. **Start**, **Resume**, **Drain** and "change capacity" are all the same request, `PUT /api/capacity` with `{ enabled?, target? }`.
- **Rationale**: This is what makes repeated clicks safe (FR-010) without idempotency keys: writing the same desired state twice is a no-op, and no click can create a runner, so no double click can create two. It also gives persistence for free (FR-009) and lets the wish be recorded while the Mac is offline (FR-011).
- **What exists today**: an imperative use-case. `startRunner` (`src/core/start.ts:17`) checks preconditions, calls GitHub for an access check and inserts one `requested` row; a second call is refused by `runnerActive()` (`src/core/start.ts:13`, `:28`, `:55`) and, underneath, by the partial unique index `runners_one_active` (`src/db/schema.ts:117`). `POST /api/runners` (`src/routes/api.ts:172`) exposes it.
- **Change**: `startRunner` is split. Its precondition and row-creation logic (`src/core/start.ts:63-77`) becomes `launchRunner(core, host, cause)`, called only by the control step. The operator-facing start route is removed. `stopRunner` and `retryCleanup` (`src/core/start.ts:83`, `:119`) stay.
- **The control step is a pure function** `planCapacity(input) → actions` in `shared/capacity.ts`, with all I/O done by its caller. Inputs: desired state, local maximum, host contact, engine availability, repository access, the host's runners, the launch back-off, and the time. Outputs: how many runners to launch, which runner ids to retire, whether to lower the saved target. It is table-tested exhaustively without a database, a clock or GitHub.
- **Alternatives considered**: Keep `POST /api/runners` and have the dashboard call it N times — rejected: races, and no replacement. A job queue with idempotency keys — more machinery than a singleton row needs. Reacting to GitHub `workflow_job` webhooks — that is demand-driven scaling, explicitly out of scope, and the App's webhook was just removed (`2f6ead0`).

## R2 — Where desired state lives

- **Decision**: A new table `capacity`, one row per host (primary key `host_id`), holding `enabled`, `target`, drain bookkeeping and the launch back-off; plus an append-only `capacity_events` table for FR-038. The row is created when a host is paired and by the migration for an already-paired host. See [data-model.md](./data-model.md).
- **Why per host and not in `settings`**: `settings` (`src/db/schema.ts:47-55`) is deployment-wide — repository, label, image. Capacity is a promise about one particular Mac and its owner's limit; if that Mac is unpaired and another is paired, the new Mac must start from "not started, one slot" (FR-006, FR-012), not inherit its predecessor's number. Keying by host also keeps 002's separation of "host" from "what it runs" (002 FR-033) and leaves room for a second host or offering later without a rewrite — while still enforcing exactly one row in practice through the existing one-paired-host index (`src/db/schema.ts:72`).
- **Naming**: the table is called `capacity`, not `pools`, so nobody mistakes it for the table that migration 2 drops (`src/db/schema.ts:46`).

## R3 — The Mac's local maximum

- **Decision**:
  1. **Set on the Mac**: a new worker command `running-man-worker limit [<n>]` writes `{ "maxRunners": n }` to `~/.config/running-man/limits.json` using the existing private-file writer (`worker/state.ts:32`). `n` is 1–8; absent file means 1. With no argument it prints the current value. `status` also prints it.
  2. **Reported**: every poll carries `maxRunners`. The running `run` loop re-reads the file before each poll, so a change takes effect within one poll cycle (≤ 25 s) without restarting the worker and without touching running containers.
  3. **Stored**: the server saves the reported value and when it was reported on the host row. A host that has never reported one (an older worker binary) is treated as 1.
  4. **Enforced twice**: the server refuses `target > maxRunners` with `422 above_local_maximum` (FR-008); and the worker independently refuses to begin a launch when its live runner containers plus launches in progress already equal its limit (FR-014). The worker's refusal happens **before `claim`**, so no registration is ever requested; it reports a new `declined` event and the server fails the runner without a GitHub call.
  5. **Lowered below the saved target**: when a poll reports `maxRunners < target`, the server sets `target = maxRunners`, writes a `limit_lowered_target` capacity event, and the control step retires the excess by the normal rules (R5). The server never raises `target` on its own.
- **Why a file re-read rather than a `run --max` flag**: a flag would force the Mac owner to stop the worker — which removes active containers (`worker/loop.ts:257-262`) and kills running jobs — just to change a number.
- **Why not a value typed in the dashboard**: that would let the server decide how much of someone's Mac it may use, which is the thing the limit exists to prevent (FR-012).
- **Why 1 is the minimum**: allowing 0 would create a second, Mac-side way to drain, with its own "confirmed empty" question. One drain path is enough for this MVP; a Mac owner who wants nothing running uses **Drain**, or stops the worker and accepts that this ends running jobs.
- **Old-worker safety**: today's loop holds one `active` launch and parks a second `start` in `next` until the first is cleaned up (`worker/loop.ts:45-47`, `:231-235`), by which time its 2-minute ticket would have expired. Treating an unreported limit as 1 means the server never sends such a worker a second concurrent start.
- **Trust note**: `maxRunners` is a statement by the paired worker about itself, authenticated as that host (`src/middleware/worker-auth.ts:16-17`). The server validates the range (integer 1–8; anything else is treated as 1 and logged). It is not a security boundary against a hostile Mac — the Mac can always run fewer than asked — it is the owner's ceiling on a cooperative server.

## R4 — Slots, filling and replacement

- **Occupied slots** (FR-017) = runners of the paired host that are non-terminal (`requested`, `verifying`, `starting`, `waiting`, `busy` — `ACTIVE_STATES`, `src/db/runners.ts:9`) **plus** ended runners whose `container_removed` is not `true`. The second group matters: 002 already distinguishes "ended, container confirmed gone" from "ended, unconfirmed" (`frontend/src/components/runnerState.ts:22-24`), and a container that may still be running is still using the Mac.
- **Fill rule**: when `enabled`, the host is in contact (`src/db/hosts.ts:53`), the last reported engine facts pass, repository access is OK, and the back-off allows, launch `min(target, maxRunners) − occupied` runners. Each launch is exactly 002's `requested` row with its own name, 2-minute launch ticket and, at claim, its own verification and JIT registration (`src/core/claim.ts:42`, `:70`). Nothing is cached between runners: 002 FR-021 ("checks for every start") holds for every replacement (FR-004, FR-018).
- **Replacement** is not a separate mechanism: an ended runner frees its slot once its container is confirmed removed, and the next control step fills it. The runner row records `start_cause` = `fill` or `replacement` for FR-038.
- **Access check without a GitHub call per launch**: `startRunner` calls `getRepo` and `checkRunnerAccess` on every start (`src/core/start.ts:30-52`). At one launch per finished job that is two extra calls each time. The control step instead reads the cached `AccessMonitor` (`src/core/access.ts:29-43`, refreshed when older than 60 s) and refreshes it itself when stale. The private-repository re-check moves to the same refresh, **and is made again at every claim** (one `getRepo`, just before the registration is requested): a cached answer alone would let a registration be issued for a repository made public, or for another one that took the old name, within its lifetime. An OK that could not be renewed for 5 minutes counts as unknown and starts nothing.
- **When the check says no: withdraw what is idle** (FR-042, user decision). Refusing new launches is not enough, because runners already waiting could each still take a job from a repository that has become public.
  - *When it is asked*: also while the pool is full. The control step runs every 5 s and lets the check be repeated at most once every 60 s as long as any runner is unfinished, with no dashboard needed. This holds while GitHub fails to answer, so the cost is at most one check a minute: one listing of the installation's repositories and two probes. A pool with a free slot asks as before: an answer is reused for 60 s, and a check that got no answer is repeated at the next tick. A drain withdraws idle runners anyway and does not wait for it.
  - *Which answers count*: `repo_not_private`; `repo_unavailable` (the App cannot see the repository: deleted, moved, deselected, or the App suspended or uninstalled); `runner_access_missing` (a needed App permission is gone). No answer, a timeout, a server error, a rate limit (GitHub sends that as 403 too, so it is told apart by its headers or message) and a repository list too long to read to the end are **not** answers and withdraw nothing. A claim that finds the repository public or out of reach records the same answer.
  - *A rename* is not a loss of trust: the repository is known by its id. Idle runners launched under the old name are replaced (`repository_renamed`), as a claim already refuses the old name, and the pool needs no action. Every GitHub call about a runner uses the repository's current name, since the old one may belong to another repository.
  - *How*: the ordinary retirement (R5) with reason `repository_untrusted`, so the registration goes first and both busy guards apply. `requested` and `verifying` runners end with no GitHub call; one whose claim is in progress is refused, or its registration is removed again before the configuration is handed out.
  - *When GitHub will not let us*: without permission to delete, the withdrawal cannot be confirmed. Nothing is then removed from the Mac, for not knowing permits nothing (R5). It is tried again every 15 s and the dashboard names the runners and suggests **Stop**. If the App cannot see the repository at all, GitHub answers 404, which reads as "already gone"; the Mac still checks for a running job before removing the container. **LIVE VALIDATION PENDING**: what GitHub answers in each of these cases.
  - *How it clears*: by itself, at the next check that passes (within about a minute). This is how the hold after a refused claim already clears. The desired state was never changed, and Drain is there for an operator who does not want that.
  - *What remains exposed*: from the change until the registration is gone, about a minute at most when GitHub answers (60 s between checks, a 5 s tick, and the calls themselves). A job taken in that time runs to its end. The window is longer while GitHub does not answer, or refuses the withdrawal, and unbounded while the server is not running.
  - *Alternatives considered*: checking on every tick would close the window to seconds at twelve times the calls. Stopping busy runners too was rejected by the user's decision. Turning the pool off, so that the operator must Resume, would differ from how a refused claim behaves.
- **Back-off** (FR-020): a *launch failure* is a runner that ends `failed` without ever having reached `waiting`. Consecutive failures set `next_launch_at = now + min(10 s × 2^(n−1), 5 min)`. A runner reaching `waiting`, or a `PUT /api/capacity` that actually changes the desired state, clears it; a repeated identical request does not, so rapid clicking cannot turn into rapid retries. The count and the next-attempt time are columns on `capacity`, so a server restart neither forgets the back-off nor triggers a burst. Retirements and operator stops are not failures.
- **Responsiveness**: the reconciler ticks every 5 s (`src/core/reconciler.ts:14`). To meet "replacement within 2 minutes" comfortably the control step also runs immediately after a worker report ends a runner (`src/core/lifecycle.ts:136`) and after `PUT /api/capacity`, through a new `reconciler.kick()`; the existing `ticking` guard (`src/core/reconciler.ts:121-122`) already prevents overlap.

## R5 — Retiring a runner without losing a job (FR-021, FR-022)

This is the part of the feature with a real race: between deciding that an idle runner should go and removing it, GitHub may hand it a job.

- **What 002 does on Stop**: marks `stop_requested_at`, re-checks `busy` with one `getRunner` call (`src/core/start.ts:87-99`), tells the worker to `docker rm -f` (`worker/loop.ts:176-179`), and deletes the registration only after the container has exited (`src/core/lifecycle.ts:56-60`). The check and the kill are seconds apart; a job assigned in between is abandoned. That is acceptable for an explicit operator Stop of one runner. It is not acceptable for Drain, which the spec says must honour accepted work.
- **Decision — registration first, then the container, with two independent guards**:
  1. The server marks the runner `retire_requested_at` (with a reason) and immediately asks GitHub to delete the registration. A new port method `retireIdleRunner(repo, id)` returns `retired` (deleted, or already gone) or `busy` (GitHub refused because the runner is executing a job). GitHub is the arbiter of whether a job was assigned, so asking it to remove the listener is the one atomic test available.
  2. On `busy`: the runner moves to `busy` (`src/db/runners.ts:199`), `retire_requested_at` is cleared, a `retire_yielded_to_job` event is written, and it finishes its job normally. It is not replaced if the pool is draining or over capacity.
  3. On `retired`: `registration_retired = true` and the server sends the worker a new **`retire`** command (distinct from `stop`). The worker checks whether a job is executing in that container — the runner starts a separate `Runner.Worker` process for a job, visible through `docker top <name>` — and only if none is found removes the container. If one is found it reports `retire_declined`, and the server treats the runner as `busy` as in step 2.
  4. When the container exits, `finalizeExit` (`src/core/lifecycle.ts:96-133`) gains a branch beside the existing `stopped` one: a runner with `retire_requested_at` that took no job ends as **`finished`** with reason `retired_before_job` (it had been idle) or `retired_before_start` (it had not come online), not `failed`, and is not counted as a launch failure.
- **Not-yet-registered runners** (`requested`, `verifying`) are cancelled locally with the existing no-GitHub-call path (`failUnlaunched`, `src/core/lifecycle.ts:17`), ending as `finished`/`retired_before_start`. A claim that arrives afterwards is refused by the existing state guard (`src/core/claim.ts:32`); a claim that is mid-flight at GitHub is caught by the existing post-mint check (`src/core/claim.ts:82`), which is extended to look at `retire_requested_at` as well as `stop_requested_at`.
- **Order of retirement** when there is an excess: `requested` → `verifying` → `starting` → `waiting`, newest first within each. `busy` is never selected. Excess busy runners simply are not replaced.
- **Verify in implementation / LIVE VALIDATION PENDING**:
  - That `DELETE /repos/{owner}/{repo}/actions/runners/{runner_id}` refuses a runner that is executing a job, and with which status and body. `deleteRunner` today swallows only 404 (`src/github/client.ts:189-199`); the new method maps the refusal to `busy`, and treats any *other* error as "unknown — do nothing yet, retry next tick", never as permission to remove the container.
  - Whether there is a window in which GitHub has assigned a job but still allows the delete. Guard 3 exists for exactly that window; if it fires (registration gone, job process present) the job is left to run and the outcome is recorded.
  - That `Runner.Worker` is the process name and that `docker top` shows it on Docker Desktop, OrbStack and Colima. A `docker top` that fails or cannot be parsed counts as "cannot tell", and the worker declines.
- **Alternatives considered**: `docker stop` with a long grace period and letting the runner drain itself — the Actions runner cancels its job on termination signals rather than finishing it. Removing the runner's deployment label through the API so no new job matches — an extra call, not atomic either, and it changes what the operator sees in GitHub. Never retiring idle runners and waiting for them to take one last job — a drain would then never complete on a quiet repository.

## R6 — Drain, "drained", and never claiming more than is known (FR-023 to FR-027)

- **Drain** = `enabled = false`, `drain_requested_at = now`, `drained_confirmed_at = NULL`. `target` is left alone, so it *is* "the last enabled target" that Resume restores (FR-026); nothing separate needs remembering. The control step then retires everything that is not busy (R5) and launches nothing.
- **Resume** = `enabled = true`, both drain timestamps cleared. Busy runners left over from the drain still occupy slots, so only the remainder is filled.
- **"Drained" is a confirmation, not an absence of news.** The server sets `drained_confirmed_at` only when all four hold:
  1. no runner of the host is non-terminal;
  2. every ended runner of the host has `registration_retired = true` and `container_removed = true`;
  3. a GitHub runner listing fetched **after** `drain_requested_at` contains none of the registration ids this host's runners were given;
  4. the worker's most recent container inventory was measured successfully, arrived **after** the last of those runners ended, and lists no runner container.
- **Worker inventory**: polls today carry at most one `active` runner as the loop believes it to be (`shared/protocol.ts:97-100`, `worker/loop.ts:201-204`). The poll gains `runners: [{ runnerId, container }]` and `inventoryOk`, taken from an actual `docker ps -a --filter label=running-man.runner` (`worker/docker.ts:57-65`) before each poll — a measurement, not the loop's memory. The server stores it with its arrival time on the host row.
- **Offline is never "stopped"** (FR-025, SC-008): `isInContact` is false after 60 s of silence (`src/db/hosts.ts:6`, `:53`). When it is false, condition 4 cannot be met, so the pool cannot become drained; the pool status is `offline`; and every non-terminal runner already carries `contact_lost` (`src/core/reconciler.ts:51-56`). 002's `host_lost` path, which ends a runner the Mac never reported on, leaves `container_removed` as `NULL` (`src/core/reconciler.ts:109-117`), which the dashboard already renders as "the Mac has not confirmed that the container is gone" (`frontend/src/components/runnerState.ts:26`) — and under R4 such a runner keeps its slot. So a silent Mac can produce `failed (host lost, container unconfirmed)`, never `stopped`.
- **GitHub unreachable**: condition 3 cannot be met; the pool stays `draining` with the stated reason "waiting for GitHub to confirm".
- **While drained, nothing can take a job** (FR-027): no non-terminal runner exists and none is created, so there is no listener; this is a property of conditions 1–3, not an extra mechanism. The live proof is quickstart B step 9 — **LIVE VALIDATION PENDING**.

## R7 — Commands to the worker must survive a restart

- **What exists**: `core.commands = { stopsDelivered: Map, cleanups: Set }`, explicitly "in memory: re-sent or retried after a restart" (`src/core/context.ts:42-43`, `:52`). `cleanups` is added to in four places (`src/core/start.ts:134`, `src/core/reconciler.ts:67`, `:81`, `:109`) and drained by `nextCommand` (`src/core/dispatch.ts:63-68`). A server restart between "cleanup wanted" and the Mac's next poll loses the request; with one runner and an operator watching, **Retry cleanup** covered it.
- **Why that is no longer enough**: desired state must persist (FR-009), and under R4 an unconfirmed container holds a slot. A lost cleanup request would now silently hold capacity down.
- **Decision**: there is no command queue. What the worker should do is **derived from columns on each poll**:
  - `start` — runner is `requested` and its ticket has not expired (unchanged, `src/core/dispatch.ts:24-41`);
  - `stop` — `stop_requested_at` set and no `container_exited` event (unchanged in meaning);
  - `retire` — `retire_requested_at` set, `registration_retired = true`, no `container_exited` event (new);
  - `cleanup` — new column `cleanup_requested_at` set and `container_removed` is not `true` (replaces the `cleanups` set);
  - plus the existing "container still running for a runner the server has ended" rule (`src/core/dispatch.ts:50-61`), now evaluated for every entry in the reported inventory.
- **What stays in memory**: only the "sent recently, do not repeat for 10 s" throttle (`STOP_RESEND_MS`, `src/core/dispatch.ts:10`), extended to `retire` and `cleanup`. Losing it on restart causes one harmless repeat; every one of these commands is idempotent on the worker (`worker/loop.ts:237-248`).
- **Also in memory today**: the reconciler's `offlineSince` and `correlatedAt` maps (`src/core/reconciler.ts:25-26`). Losing them restarts a 2-minute grace period or repeats a lookup. They stay in memory; this is stated here so it is a decision rather than an oversight.
- **One command per poll** is kept (`shared/protocol.ts:111-115`). The worker polls again immediately after handling a command (`worker/loop.ts:229-254`), so several runners are served in successive polls; the long-poll wake-up on any bus event (`src/routes/worker.ts:156-159`) keeps latency low.

## R8 — Several runners at once on the Mac

- **What exists**: `runLoop` tracks one `active` launch and one parked `next` (`worker/loop.ts:33-47`); `begin` chains the parked start when the active one finishes (`worker/loop.ts:158-174`); `stop` and `cleanup` compare against that one (`worker/loop.ts:237-248`).
- **Decision**: replace `active`/`next` with a map of launches keyed by runner id. `start` begins a launch if `live containers + launches in progress < maxRunners`, otherwise reports `declined` (R3). `stop`, `retire` and `cleanup` look the runner up in the map, falling back to the label-based removal that already exists for unknown runners (`worker/loop.ts:240-244`). Shutdown (Ctrl-C, revoked credential) stops and awaits every launch (`worker/loop.ts:211-218`, `:257-262`).
- **Kept as is**: the single-instance lock (`worker/state.ts:49-60`, `worker/main.ts:98`), orphan removal at start-up (`worker/loop.ts:182-194`), the launch sequence itself (`worker/loop.ts:100-156`), and the rule that values reaching a command line must match the server's own patterns (`worker/loop.ts:160-163`).
- **Concurrent verification**: each launch runs `collectFacts` (`worker/facts.ts:168`), including a throw-away probe container. Two at once is fine; the probe has no network and is removed (`worker/docker.ts:33-34`).
- **Isolation between concurrent job containers** (FR-036, FR-037):
  - *Files*: already isolated — no bind mounts, no volumes, the workspace is the container's own writable layer and goes with `--rm` (`worker/docker.ts:37-54`; 002 R8). Unchanged.
  - *Credentials*: already isolated — the only secret passed is that runner's own one-job configuration through the child environment (`worker/docker.ts:51-53`); no host token, no server URL, no socket. Unchanged, and asserted per container in tests.
  - *Network*: **new**. Today both containers would join the engine's default bridge, where containers can reach each other. Each runner gets its own user-defined bridge network, created before the container and removed after it: `docker network create --label running-man.runner=<id> rm-<id>`, `docker run --network rm-<id> …`, `docker network rm rm-<id>`. Separate user-defined bridges do not route to one another, while outbound access (needed to reach GitHub) is kept. Orphan removal also removes labelled networks.
  - The worker's allow-list of Docker commands (002 `contracts/worker-cli.md`) grows by exactly four: `network create`, `network rm`, `network ls`, `top`.
  - **LIVE VALIDATION PENDING**: that two such containers cannot reach each other on Docker Desktop, OrbStack and Colima (quickstart B step 6).
- **Not addressed**: CPU, memory or disk limits per runner (spec Out of Scope; filed as an issue by T045).

## R9 — What the Mac reports about itself between starts (FR-028)

- **Last contact**: already stored on every authenticated call (`src/middleware/worker-auth.ts:34`, `src/routes/worker.ts:150`) and shown (`frontend/src/components/HostCard.tsx:60`).
- **Verified architecture**: `hosts.hw_arch` is measured once at pairing (`worker/facts.ts:60`) and never refreshed. That is a measurement, but a stale one. The dashboard shows architecture as **verified** only from the most recent passing verification of an actual runner (the stored `verification` verdict, `src/core/claim.ts:42-47`), with its time; before any runner has passed it shows the pairing-time host measurement labelled as such. Never from labels or names (CLAUDE.md hard rule; 002 FR-020).
- **Container engine availability**: nothing reports it today outside a start. The poll gains `engine`, the same `Facts["engine"]` object the claim already carries (`shared/verification.ts:40`), measured by the existing `measureEngine` (`worker/facts.ts:82`) at most every 30 s. The server **re-evaluates** it with the existing engine checks (`shared/verification.ts:204-219`), exported together as `evaluateEngine` — the worker's opinion is not accepted, only its observations. The dashboard shows "available — local, linux/arm64" or "not available — <reason and observed value>", with the measurement time; when the Mac is offline it shows the last known value as last known.
- **Effect on filling**: a failing engine evaluation holds the fill (R4) with that reason, instead of creating runners that would each fail verification and walk up the back-off.

## R10 — Seeing N runners through GitHub without N calls per tick

- **What exists**: one `getRunner` call per tick for the one active runner (`src/core/reconciler.ts:74`); job correlation by scanning up to 30 in-progress and 10 completed runs and their jobs for one runner name (`src/github/client.ts:212-229`), throttled to once per 15 s per runner (`src/core/reconciler.ts:28-33`); conclusions followed up only for the single most recently ended runner (`src/core/reconciler.ts:128-131`).
- **Why that does not scale to a standing pool**: runners now exist continuously, not for a few minutes after a click, and there are up to eight. Per-runner status calls and per-runner run scans multiply.
- **Decision**:
  - `listRunners(repo)` — one paginated `GET /repos/{owner}/{repo}/actions/runners` per tick, matched to rows by registration id. It also supplies R6's confirmation.
  - `findJobsForRunners(repo, names, knownRunIds)` — one scan that matches any of the pool's runner names, used for both "which job did it take" and "what was the conclusion", for every busy runner and every runner ended in the last 5 minutes without a conclusion, except those whose container never started. One scan costs up to 42 calls in a busy repository, so a repository is scanned at most every 15 s whatever the number of runners, and a runner that ended longer ago asks for one less often (after half the time since it ended).
  - The tick stays at 5 s. Budget: about 720 listing calls per hour plus correlation, against an installation limit of 5,000 per hour, plus the repository check of R4 once a minute. When the pool is drained and confirmed there is nothing to poll, and the tick makes no GitHub call.
- **Job result stays separate from runner outcome** (FR-031): already two things in the data — `state`/`state_reason` versus `job_conclusion` (`src/core/lifecycle.ts:114-125`; 002 data-model "finished regardless of the job's own conclusion"). What is missing is presentation and the explicit `unknown`: the snapshot gains `job: { known: false }` rather than `null`, and the runner's process exit code becomes a column instead of living only in an event's detail.
- **Verify in implementation**: pagination of the runners listing beyond 100 entries (other self-hosted runners may exist in the repository); the correlation scan's cost on a busy repository.

## R11 — Dashboard

- **What exists**: one featured `RunnerCard` showing `activeRunner ?? recentRunners[0]` with the **Start one runner** button (`frontend/src/components/RunnerCard.tsx:28`, `:107`); a `HostCard` with contact and pairing-time facts (`frontend/src/components/HostCard.tsx:47-63`); a recent-runners table (`frontend/src/pages/Dashboard.tsx:36-55`); badge states `starting | waiting | busy | finished | failed` (`frontend/src/components/runnerState.ts:3`); a snapshot with a single `activeRunner` (`shared/snapshot.ts:57`, `src/core/snapshot.ts:72`).
- **Decision**:
  - Snapshot: `activeRunner` is replaced by `runners[]` (non-terminal, plus ended-but-unconfirmed) and a new `capacity` object; `host` gains `maxRunners`, `engine` and `architecture`. The frontend ships in the same container as the server, so there is no compatibility window to manage.
  - Plain-language state is computed once, in `shared/display.ts`, as two pure functions — `poolStatus(snapshot parts)` and `runnerDisplay(runner, pool)` — used by the server (snapshot) and tested there, so the words on screen cannot drift from the rules in the spec. The frontend only maps a status to a badge style and a sentence.
  - Components: `CapacityCard` (status, desired / actual / local maximum, Start · stepper · Drain · Resume, hold reason and next attempt, last change), `RunnerList` (replaces the featured card), `HostCard` extended (architecture, engine), `RunnerRecord` extended (start cause, retirement, process exit, job result). `RunnerCard` is retired.
  - "Idle" is the display word for the stored state `waiting`. The stored value is unchanged so that 002's records, evidence and tests keep their meaning.
- **Failure reasons that tell the operator what to do** (FR-030, SC-011): 002's reasons are `code: sentence` strings (`src/core/lifecycle.ts:118-133`, `src/core/reconciler.ts:68`, `:114-116`). A small table `shared/reasons.ts` maps each code to a "what to do" sentence, shown beside the stored reason. New codes: `local_limit` (declined by the Mac's limit), `engine_unavailable`.

## R12 — Reuse audit: is what exists suitable?

The source prompt says not to assume an existing UI, database or scheduler is suitable. Each was checked against this feature's outcome.

| Component | Verdict | Why |
| --- | --- | --- |
| SQLite + versioned migrations (`src/db/schema.ts:19-20`, `:140-148`) | **Suitable, extend** | Append-only migrations; migration 3 is additive apart from one index. A singleton-ish row and an event log are well within it. No second database, no external scheduler. |
| `runners_one_active` unique index (`src/db/schema.ts:117`) | **Not suitable — drop** | It is the one-at-a-time rule made physical. Replaced by a non-unique index; the limit is now `capacity.target`, enforced by the control step and, independently, by the worker. |
| Runner state machine and guarded transitions (`src/db/runners.ts:199`, `:216`) | **Suitable, keep** | Per-row compare-and-set; nothing in it assumes a single row. The state list is unchanged. |
| `getActiveRunner` (`src/db/runners.ts:169`) and its callers | **Not suitable — replace** | Returns "the" active runner. Callers: `src/core/start.ts:28`, `:55`; `src/core/dispatch.ts:21`; `src/core/reconciler.ts:125`; `src/core/snapshot.ts:72`. Replaced by `listActiveRunners(db, hostId)`. |
| Launch ticket + claim + server-side re-verification (`src/core/claim.ts`) | **Suitable, keep** | Per-runner by construction. One guard extended (R5). **Live validation pending (R0).** |
| Lifecycle: `endRunner`, `retireRegistration`, `finalizeExit`, `applyWorkerReport` (`src/core/lifecycle.ts`) | **Suitable, extend** | Per-runner. Adds the retirement branch, the `declined` and `retire_declined` reports, persisted exit code. |
| Reconciler as scheduler (`src/core/reconciler.ts`) | **Partly suitable — restructure** | Right shape (always-on, resumes from the database, injected clock) but it reconciles one runner (`:125`), makes one GitHub call per runner (`:74`) and has no notion of desired state. Kept as the loop; gains the capacity step; per-runner logic takes its status from one listing. |
| In-memory worker commands (`src/core/context.ts:42-43`) | **Not suitable — replace** | R7. |
| Operator Start use-case and route (`src/core/start.ts:17`, `src/routes/api.ts:172`) | **Not suitable — replace** | R1. |
| Operator Stop and Retry cleanup (`src/core/start.ts:83`, `:119`) | **Suitable, keep** | Still useful per runner (FR-034); `retryCleanup` writes `cleanup_requested_at` instead of the set. |
| "Only while no runner is active" guards (`src/db/settings.ts:40`; `src/routes/api.ts:110`, `:164`) | **Partly suitable — tighten** | A started pool can be momentarily empty between a runner ending and its replacement, so "no active runner" alone would let the repository be changed mid-flight. The guard becomes "pool not enabled **and** no runner occupying a slot" (FR-035), with a `capacity_enabled` error that says to drain first. |
| Worker loop (`worker/loop.ts`) | **Partly suitable — restructure** | R8. |
| Worker Docker wrapper (`worker/docker.ts`) | **Suitable, extend** | R8. |
| Worker state file handling (`worker/state.ts:32`) | **Suitable, reuse** | For `limits.json`. |
| Poll transport, long poll, supersede logic (`src/routes/worker.ts:147-193`) | **Suitable, extend** | New request fields; unchanged mechanics. Additive, so the path stays `/worker/v1`. |
| SSE snapshot fan-out (`src/routes/api.ts:61-95`, `src/core/context.ts:20-36`) | **Suitable, keep** | One snapshot per change still fits a pool of at most eight. |
| Dashboard UI (`frontend/src/pages/Dashboard.tsx`, `RunnerCard.tsx`) | **Not suitable as is — rebuild the centre** | Built around one runner and one button. Shell, styles, `ConnectionCard`, `ConfirmDialog`, `StatusBadge`, `apiFetch` and the SSE store are kept. |
| Evidence export (`src/core/evidence.ts:12`) | **Suitable, extend** | Per-runner export unchanged; a pool-level export is added for the two-slot test (R13). |
| Environment variables (002 `contracts/env.md`) | **Suitable, unchanged** | No new server variable. The local maximum is deliberately not one. |

## R13 — What this feature supersedes in 002

Feature 002 is not edited; these are the points where this feature's behaviour replaces it, and how the upgrade handles each.

| 002 item | What it said | What replaces it | Migration / upgrade |
| --- | --- | --- | --- |
| FR-023; `POST /api/runners`; **Start one runner** button | One runner per click | `PUT /api/capacity`; **Start** enables the pool | Route and button removed in the same release as the new ones. |
| FR-029; SC-009; US1 scenarios 3 and 5 | No automatic replacement; a second start is declined | Replacement while enabled (FR-018); up to `target` concurrent | Pool is created **not enabled**, so nothing starts after upgrade until **Start** (FR-040). |
| data-model "at most one row in a non-terminal state"; index `runners_one_active` | Single-runner index | Non-unique index; limit is `capacity.target` | Migration 3: `DROP INDEX runners_one_active`. An in-flight 002 runner is untouched and finishes normally. |
| FR-039 "the dashboard MUST offer only … Start one runner …" | Closed list of dashboard actions | Adds capacity controls and a runner list | — |
| `contracts/worker-cli.md` "`run` … One runner at a time" | One launch in the loop | Up to the local maximum | Old worker binaries keep working at one slot (R3). |
| `contracts/worker-api.md` `poll` body `active?` | One active runner | `runners[]`, `maxRunners`, `engine`, `inventoryOk` | Server still accepts `active` from an old worker. |
| `contracts/operator-api.md` `409 runner_active` on start; snapshot `activeRunner` | — | `runners[]`, `capacity` | Frontend and server ship together. |
| Plan design note "Commands … in memory" (`src/core/context.ts:42`) | Stop/cleanup held in memory | Derived from columns (R7) | Nothing to migrate: the set is empty after any restart. |
| Out of Scope: "pools, desired counts, and automatic replacement"; "Capacity controls … (MVP 02)" | Deferred | In scope here | — |
| Edge case "server restarts … rather than … starting another" | No new runner after restart | Still true: a restart starts nothing *extra*; it resumes filling only up to the saved target | Covered by a reconciler test. |

**Unchanged and relied on**: 002 FR-001 to FR-022, FR-024 to FR-028, FR-030 to FR-038 — in particular verification before registration for every runner, single-use launch configurations, the trust boundary between operator and worker channels, and cleanup.

**Documents that still say "one runner"** and are updated by tasks: `README.md:11`, `docs/mac-worker.md:64-65` and `:83-86`, `docs/negative-test.md` (step 3), `frontend/src/pages/Dashboard.tsx:22`.

## R14 — Testing and validation

- **Injected dependencies only** (`GitHubPort`, `CommandRunner`, `Clock`); no `mock.module` (002 R12).
- **Pure logic first**: `planCapacity`, `poolStatus`, `runnerDisplay`, `evaluateEngine` are table-tested. Property worth stating as a test: for any sequence of inputs, launches never make occupied slots exceed `min(target, maxRunners)`.
- **Fake GitHub** (`src/github/fake.ts`) gains `listRunners`, `retireIdleRunner` with a scriptable "assign a job just before the delete" hook, and `findJobsForRunners`.
- **Integration** (`tests/integration/capacity.test.ts`, alongside the existing `e2e.test.ts`, whose cases (a) and (c) at `:92` and `:124` assert the superseded behaviour and are rewritten): in-process server, fake GitHub, injected clock, worker loop on a fake `CommandRunner` — the two-slot script end to end: three jobs with a peak of two; third on a fresh name; drain during a long job; the race in R5; resume; worker stopped mid-drain never yields `drained`; server restart mid-drain; ten repeated requests.
- **Live validation** needs a real Mac whose owner sets `limit 2`, a real repository and two workflows (a short one and a long one). It is written in [quickstart.md](./quickstart.md) section B and ships as **LIVE VALIDATION PENDING** in [evidence/README.md](./evidence/README.md). It depends on 002's live validation passing first (R0).
- **Pool evidence**: `GET /api/capacity/evidence?since=<ms>` returns the redacted capacity events, the runners created since then with their timestamps and job results, and a computed `peakConcurrent`, built with the same scrubber as the per-runner export (`src/core/evidence.ts:22-34`).
