# Contract: The Ownership Rule

The single definition of what Running Man may change (spec FR-012, FR-013). It is applied identically by reconciliation, drain, retirement, revocation and cleanup. Reasoning: [research.md](../research.md) R3.

**A record on this installation's server is always required. A name, a name prefix or a label alone is never sufficient.**

## 1. GitHub runner registrations

A registration listed for the connected repository is **owned** if and only if one of these holds:

| # | Condition | Notes |
| --- | --- | --- |
| G1 | Its GitHub runner id equals `runners.github_runner_id` of a row in this database whose `repo_id` is that repository | The normal case |
| G2 | Its name is **exactly equal** to `runners.name` of a row with `github_runner_id IS NULL` **and** `launch_claimed_at IS NOT NULL`, for that repository | Only for a launch whose GitHub answer never reached the server (002, `src/core/lifecycle.ts:39-41`). On a match the id is stored, and from then on G1 applies |

Everything else is **not owned**, including a registration whose name matches `^rm-[a-z0-9-]{1,60}$`, carries the deployment label, or was created by another Running Man installation. Running Man issues `DELETE` for an owned registration only, and for no other GitHub object.

A not-owned registration whose name matches the pattern above is an **unrecognised item**: listed on the dashboard as "looks like a Running Man runner, but this installation has no record of it — not touched", with a link to the repository's runner settings.

## 2. Containers and networks on the Mac

An item is **owned** if and only if **both** hold:

| # | Side | Condition |
| --- | --- | --- |
| M1 | Mac | It carries the label `running-man.runner=<id>` where `<id>` matches `^rnr_[A-Za-z0-9_-]{1,64}$` |
| M2 | Server | A `runners` row with that id exists **and** its `host_id` is the calling host, or a host whose `hardware_id_hash` equals the calling host's (an earlier pairing of the same physical machine) |

From this release the worker also sets `running-man.host=<hostId>` on what it creates. That label is information for the Mac's user and for the reconcile report; it is **not** part of the rule, because a label can be copied and M2 cannot.

How the worker acts on it:

- It finds items **only** through the label filter (`docker ps -a --filter label=running-man.runner…`, `docker network ls --filter label=running-man.runner`) and removes them by the container or network **id** returned. It never removes by a name it was given.
- It removes an item on the server's instruction only when the reconcile answer or a `stop` / `retire` / `cleanup` command names the runner id on that item's label. The server names an id only when M2 holds.
- An item with M1 but not M2 is an **unrecognised item**: reported, shown on the dashboard with the command to remove it by hand, and left alone.
- An item without M1 is never listed, reported or touched, whatever it is called.

**The Mac's user is a separate authority.** `running-man-worker cleanup` removes every item with M1 on that Mac after listing them and asking ([worker-cli.md](./worker-cli.md)). That is the owner acting on their own machine; it needs no server and no pairing.

## 3. In-flight launches

An **in-flight launch** is a `runners` row of the calling host in `requested`, `verifying` or `starting` for which the Mac has reported no container. It is owned by definition (it is a server record). At reconciliation it is cancelled unless the worker lists it as in progress in that same request.

## 4. Decision table for a reconciliation

Inputs per runner id: the server's record, the Mac's measured inventory, and GitHub's listing (which may be unavailable).

| Server record | Mac inventory | GitHub listing | Decision | Recorded as |
| --- | --- | --- | --- | --- |
| none | container or network with that id | — | **leave** | unrecognised container |
| ended (`finished` / `failed`) | container or network present | — | **remove** it | leftover removed |
| ended | — | registration still listed (G1/G2) | **withdraw** it (not if GitHub says it is running a job: show and retry) | leftover registration withdrawn |
| not ended; stop requested | container present | — | **remove** (002 stop) | stopped |
| not ended | container running | registration listed | **keep** | kept (adopted if the worker restarted) |
| not ended | container running | listing unavailable | **keep**; reconciliation `waiting_for_github` | — |
| not ended; no job running | container running | registration **not** listed | **remove**; end the runner — `finished` if its job concluded `success`, otherwise interrupted or lost | ended |
| not ended; job running (`busy`) | container running | registration **not** listed | **keep**: it may just be finishing. It ends when its container exits, or after 2 minutes in contact without the registration (002's `runner_lost`), when its job is marked interrupted and its container removed | kept |
| not ended; had a job | container exited or absent | any | **end**; mark job interrupted; withdraw the registration if listed | interrupted |
| not ended; idle | container exited or absent | any | **end** (`container_lost_while_offline`); withdraw the registration if listed | ended |
| `requested` / `verifying`; not listed as in progress | — | — | **cancel**, no GitHub call | launch cancelled |
| `starting`; no container; not listed as in progress | — | listed (G1/G2) or not | **cancel**; withdraw the registration if listed | launch cancelled |
| none | — | name matches the pattern | **leave** | unrecognised registration |
| none | — | any other registration | not listed, not touched | — |

When the Mac's inventory could not be measured (`inventoryOk: false`), no row that depends on "container exited or absent" is applied: absence of a measurement is not absence of a container.

## 5. Guarantees (each has a test)

1. No `DELETE` is ever sent for a registration that fails G1 and G2.
2. No `docker rm`, `docker network rm` or `docker stop` is ever run on an item that fails M1; none is run on the server's instruction for an item that fails M2.
3. Every removal, withdrawal and cancellation is recorded in `reconciliations.decisions` or the runner's events, with the runner id it belonged to.
4. Every `leave` appears on the dashboard under unrecognised items with a manual instruction.
