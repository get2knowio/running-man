# Contract: Several Offerings on One Host (issue #59), as built

008 kept capacity per (host, offering) from the start, and the `start` and `check` commands have named the offering since 0.6.0. What stopped a host from running two kinds was narrower, and is what this contract records. **No migration and no change to the wire.**

## 1. The shared maximum

| Case | Rule | Where |
| --- | --- | --- |
| The operator asks for a number | refused `409 over_host_maximum` when the wanted numbers of the host's enabled offerings would add up to more than the host's maximum; `409 over_offering_maximum` above the offering's own reported maximum | `src/core/capacity.ts` `setDesired` |
| The host's maximum falls | the offering whose desired state changed **latest** is lowered first, one at a time, and none below 1 | `shared/capacity.ts` `loweredTargets` |
| Even one each is too many | shares are given in the order the offerings were **first** set; the rest hold with "allows N in all, and its other offerings have the rest" | `shared/capacity.ts` `allocate` |
| The maximum rises | nothing is raised | — |
| An offering not started | takes no share | `allocate` |

Nothing is divided in advance and there is no weight per offering.

## 2. Checks, one per offering

`hosts.last_check` (JSON, unchanged column) holds the latest check as before, and — only once a host has had a check for a second offering — an `also` map of the others by offering key, each with the time it arrived. A host with one offering stores exactly what it stored before.

- `launchGate` asks for the check of the offering being started: current (arrived since the last reconciliation), passed, and for the image in the settings.
- The `check` command names one offering: the first launchable one without a current check, in the order reported; then one explicitly asked for again (operator's Retry, an offering restored after being withdrawn); else the one that failed longest ago; else the host's first. When a check arrives and another offering still lacks one, the next is asked for at once.
- A failed check holds its own offering only.

## 3. The engine

The container engine's verdict holds the offerings whose method is `docker-container` (`shared/offerings.ts` `usesEngine`) and no other. Reconciliation is still per host: a host whose inventory cannot be listed starts nothing of any kind (deferred, see §7).

## 4. Labels

No label is added. Labels 2–4 (operating system, architecture, method) are measured facts of the offering and differ between any two offerings: `confusable()` returns the pairs for which one's three labels would satisfy every request that names the other's, and `registerOfferingForTest` — and the table test over `KNOWN_OFFERINGS` — refuse such a pair.

"This host only": `[self-hosted, <host label>]` where the host has one offering this release can start; `[self-hosted, <os>, <ARCH>, <method>, <host label>]` where it has several (`hostOnlyLabels`), because the host's label and extra labels are carried by every runner of the host. The dashboard shows the second form on each offering's card, and says once why.

## 5. The worker: launch methods

`worker/method.ts` defines `LaunchMethod`; `worker/methods/index.ts` lists the methods of this release (`docker-container`); the loop (`worker/loop.ts`) reaches an engine only through them, and takes others by injection (`LoopDeps.methods`, `Io.methods`) — which is how the tests add `FakeMethod` (`worker/testing-method.ts`).

| Member | Asked when | Rule |
| --- | --- | --- |
| `method`, `runs(offering)` | every `start`, `check` | the method is chosen by the offering named; an offering no method runs is declined (`start_failed`, "this worker does not run that offering") **before any claim**, never served by another |
| `offerings()` | every engine measurement | measured; the worker reports nothing until every method has answered once, then the last answer of each |
| `measure({ purpose })` | `check`; and before every launch | `check` may do slow things; `launch` is what the claim is judged by |
| `sweep(cause)` | before anything is listed at each reconciliation | removes only what carries a runner id and is certainly over |
| `place(reservations)` | before the claim | a slot, or a refusal — declined `local_limit` |
| `ready(…)` (optional) | before the claim | for a runner that needs minutes (a virtual machine): made ready first, so no launch secret is held while it boots and nothing is registered for a machine that never comes up; refusal → declined, `remove` asked |
| `prepare`, `run({ jitConfig })` | after the claim | the launch secret is a value in memory, given once; the loop puts it in no argument list, file or log line, and redacts it from any reason |
| `list`, `leftovers`, `remove`, `removeInstance`, `wait`, `job` | inventory, retire, stop, cleanup, adoption | instances are named by an opaque id through `ContainerItem`; `job` answers running, none or unknown, and unknown declines a retire |

An offering whose runner cannot be ready within two minutes is given a longer launch ticket where it is made known (`KnownOffering.launchTtlMs`); every offering of this release keeps two minutes.

The machine's maximum is counted across methods by the loop; a method counts its own slots.

## 6. Old workers

A 0.8.x worker reports one offering and is sent only that. Asked to check or start another (which needs a newer worker to have reported it first), it ignores the check and declines the start without claiming; the ticket expires and the offering backs off on its own.

## 7. Deferred (GitHub issues)

- Inventory and reconciliation are per host: a method that cannot list makes the whole inventory unreliable, and an engine that is stopped keeps a host `waiting_for_engine` for every kind.
- A worker reports nothing until every method — the container engine included — has answered once; a machine with no container engine at all needs the container method to report its measured absence.
- The server's judgement of a check (`src/core/offerings.ts` `judge`) and the facts of a check are container-shaped; a new method adds its own there.
- The host card's "Last check" shows the latest check only, not one per offering.
- An offering "present but held, with a reason" is not on the wire: a method that cannot launch now leaves the offering out, or reports it and fails its check.
- No per-offering limit command: an offering's own maximum is what its method reports.
- The worker's journal holds outcomes only; a method finds its instances again from their names.
