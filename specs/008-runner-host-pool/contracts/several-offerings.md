# Contract: Several Offerings on One Host (issue #59), as built

008 kept capacity per (host, offering) from the start, and the `start` and `check` commands have named the offering since 0.6.0. What stopped a host from running two kinds was narrower, and is what this contract records. **No migration. One additive field on the wire, `unable` (§3a); nothing else on it changed.**

## 1. The shared maximum

| Case | Rule | Where |
| --- | --- | --- |
| The operator asks for a number | refused `409 over_host_maximum` when the wanted numbers of the host's enabled offerings would add up to more than the host's maximum; `409 over_offering_maximum` above the offering's own reported maximum | `src/core/capacity.ts` `setDesired` |
| The host's maximum falls | the offering whose desired state changed **latest** is lowered first, one at a time, and none below 1 | `shared/capacity.ts` `loweredTargets` |
| Even one each is too many | shares are given in the order the offerings were **first** set; the rest hold with "allows N in all, and its other offerings have the rest" | `shared/capacity.ts` `allocate` |
| The maximum rises | nothing is raised | — |
| One kind is raised while another is still draining | **accepted** where the wanted numbers fit, and nothing is ever asked of the host beyond its maximum: slots held by runners that are no longer wanted (a draining kind's, until each finishes) are given to nobody else. The raised kind's card says "N of the M asked for start as runners of the host's other kinds finish…"; it is not a failure and nothing is backed off. Not a 409: the setting is a valid desired state, refusing it would make the operator come back and try again, and nothing is ended to make room | `allocate` (`occupied`), `heldBack`; `startCommand` also declines while the host holds its maximum of every kind |
| An offering not started | takes no share | `allocate` |

Nothing is divided in advance and there is no weight per offering.

## 2. Checks, one per offering

`hosts.last_check` (JSON, unchanged column) holds the latest check as before, and — only once a host has had a check for a second offering — an `also` map of the others by offering key, each with the time it arrived. A host with one offering stores exactly what it stored before.

- `launchGate` asks for the check of the offering being started: current (arrived since the last reconciliation), passed, and for the image in the settings.
- The `check` command names one offering: the first launchable one without a current check, in the order reported; then one explicitly asked for again (operator's Retry, an offering restored after being withdrawn); else the one that failed longest ago; else the host's first. When a check arrives and another offering still lacks one, the next is asked for at once.
- A failed check holds its own offering only.

## 3. The engine

The container engine's verdict holds the offerings whose method is `docker-container` (`shared/offerings.ts` `usesEngine`) and no other.

## 3a. A launch method that cannot answer

Listing, reconciliation and what a host offers are settled **per launch method**. One additive field carries it, on the poll, the reconcile request and the reconcile result:

```json
{ "inventoryOk": false, "unable": ["docker-container"], "runners": [ … the other methods' runners, whole … ] }
```

`unable` names the methods that could not list what they have, or have never yet said what they offer. The worker sends it only when another method **could** answer; a worker whose every method is silent — every worker with one method — sends what it always sent, and the host waits as it always did (`waiting_for_engine`). `inventoryOk` keeps its meaning (whole, for every method), so a server that does not know `unable` concludes nothing from such a list.

| Case | What the server does | What is shown |
| --- | --- | --- |
| One method cannot list (an engine stopped) | The reconciliation **completes** for the methods that answered. Runners of the silent method are neither kept-and-confirmed nor ended: no `container_gone`, no cleanup confirmed, no drain confirmed for its offerings (`listCovers`) | Its offerings are held: "The host cannot reach what runs this kind of runner now …" (`method_unable`); container offerings also show the engine's own reason. Its runners stay in the state last known (idle, busy), and GitHub's view of them is still read. The host's other kinds start, replace and drain as usual |
| The silent method answers again | The worker reconciles once more on its own initiative (cause `engine_restored`); what the method lists is matched to the records as at any reconciliation: kept, ended or removed | The hold ends; no runner is started twice and nothing is registered again for a runner that is still there |
| A method has never answered since the worker started (a machine with no container engine) | Its stored offerings are left as they were — not withdrawn; the answering methods' offerings are recorded and served | A host that never had the engine shows only its other kind, and serves it |
| Every method is silent | as before 0.9: nothing is concluded, nothing starts | "waiting for the host to be able to list its containers" |

On the worker:

- The machine's maximum counts a silent method's runners as it last listed them, and a launch is declined only when the method it would use cannot list. What each method was last seen to hold is kept in `held.json` beside the journal (runner ids by method name, nothing else), so a worker that restarts while a method is silent still counts them.
- A change in which methods can list is reconciled once it has been seen at three looks running, or with any reconciliation made meanwhile. A method that comes and goes between looks causes none; each poll still says truthfully which methods are silent.
- Cleanup of a runner this process started or adopted asks its own method only. For a runner it does not know, the methods that can list are asked; a silent one neither fails another's removal nor lets a removal be claimed that nobody made (`removed: false`, to be asked again).
- Asked to start again for an update, the worker counts a silent method's runners as last seen and waits while there are any; where that is not known at all it says so and waits — "cannot tell" is never "none". It ends by the method answering, or by the operator's `service stop` / `service start`, which ends the runners knowingly.
- A check of a kind that is merely unable is recorded as one `check_failed` host event when it begins, not one per check.
- Where the list answers for no method, the server withdraws no offering of a host that has several.

## 4. Labels

No label is added. Labels 2–4 (operating system, architecture, method) are measured facts of the offering and differ between any two offerings: `confusable()` returns the pairs for which one's three labels would satisfy every request that names the other's, and `registerOfferingForTest` — and the table test over `KNOWN_OFFERINGS` — refuse such a pair.

"This host only": `[self-hosted, <host label>]` where the host has one offering this release can start; `[self-hosted, <os>, <ARCH>, <method>, <host label>]` where it has several (`hostOnlyLabels`, whose rule `kindOnHostLabels` the dashboard uses too), because the host's label and extra labels are carried by every runner of the host. The dashboard shows the second form on each offering's card, and says once why.

## 5. The worker: launch methods

`worker/method.ts` defines `LaunchMethod`; `worker/methods/index.ts` lists the methods of this release (`docker-container`); the loop (`worker/loop.ts`) reaches an engine only through them, and takes others by injection (`LoopDeps.methods`, `Io.methods`) — which is how the tests add `FakeMethod` (`worker/testing-method.ts`).

| Member | Asked when | Rule |
| --- | --- | --- |
| `method`, `runs(offering)` | every `start`, `check` | the method is chosen by the offering named; an offering no method runs is declined (`start_failed`, "this worker does not run that offering") **before any claim**, never served by another |
| `offerings()` | every engine measurement | measured; the worker reports the last answer of each method that has answered, and names the others in `unable` (§3a) |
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

- The host's counts panel compares whole lists only: while a method cannot answer it says the host's list is not whole, for the host, not per kind.
- A runner of a method that cannot answer keeps its last state until GitHub or the method says otherwise; it has no mark of its own in the runner list beyond its offering's hold.
- The server's judgement of a check (`src/core/offerings.ts` `judge`) and the facts of a check are container-shaped; a new method adds its own there.
- The host card's "Last check" shows the latest check only, not one per offering.
- An offering "present but held, with a reason" is not on the wire: a method that cannot launch now leaves the offering out, or reports it and fails its check.
- No per-offering limit command: an offering's own maximum is what its method reports.
- The worker's journal holds outcomes only; a method finds its instances again from their names.
