# Contract: A Host's Slots, the Number a Scale Set Reports, and the Set "any"

Changes to `specs/008-runner-host-pool/contracts/` (how a host's limit is given to its kinds) and to `specs/011-scale-sets/contracts/scale-set-session.md` (the number sent with each poll). The rules are research.md R4 and R11; the functions are `hostRoom` and the extended `planScaleSets` of data-model.md.

## 1. Words

- **Limit** of a host: the most runners of every kind at once. Reported by the host, lowered by the operator, as today.
- **Maximum** of a kind on a host: the most of that kind at once: the operator's number for it, never above the host's own maximum for the kind.
- **Held** for a kind: its runners that hold a slot, and the slots the allocation of standing runners asks for it there.
- **Open**: the limit less everything held.
- **Usable** by a kind: what it may still start: the lesser of its maximum less what it holds, and what is open.
- **Runner type**: operating system, measured architecture, class (container, sandbox, macOS guest). **Request**: what a scale set is for: operating system, architecture, and container, sandbox or any. The container and the sandbox request are served by the one type of that name; the request "any" by both.
- **A free slot of a class** on a host: a kind of that class there has something usable. An open slot that a container kind and a sandbox kind could both use is a free container slot, and also a free sandbox slot.

## 2. Rules

1. A slot is held for a kind only by a runner in it or by a standing runner due in it. Nothing else reserves a slot.
2. The maximums of a host's kinds may add up to more than its limit. The limit is kept at every start and again at every claim, over launches under way.
3. For kinds that keep standing runners the limit is handed out as in 008: in the order their numbers were set, none taking what another was given. With every kind keeping standing runners and no maximum on the targets, the result is 008's, unchanged.
4. A kind that cannot be started on the host now (held, at a maximum of 0, drained, draining for an update, making room for a test, the host out of contact or not yet checked) has nothing usable, and its runners there are not counted in any number reported (011 FR-021 as amended).
5. The operator's wanted number of a kind is no longer lowered because the kinds together want more than the limit. It is still lowered to the host's own maximum for the kind and to the host's limit.

## 3. The number

For a scale set of request *R*:

```text
number = runners of the set on hosts where the kind of each could start another now
       + Σ over hosts of min(Σ usable by the kinds there that serve R, open there)
```

capped by the organization's maximum as in 011. Sent with each poll; when it changes, the held poll is ended and sent again (011).

For the container and the sandbox request the inner sum runs over the kinds of one class. For the request "any" it runs over the kinds of both, and the `min` with what is open makes **a slot that either class could fill count once**.

**The same open slot is in the number of every scale set whose request could use it**, whatever the request and the organization: on a host that offers both classes, in the numbers of all three sets of every organization. Nothing turns and nothing is handed over between requests. `SCALE_SET_OFFER=one_at_a_time` keeps its meaning among the scale sets of one request and is not extended across requests; with it set, the log says at start that slots shared between requests are told to all.

## 4. Starts

1. While a scale set is owed a runner (GitHub counts more jobs assigned to it than it has runners) and some host has a slot its request can use: start one. The set longest owed first; one for each organization in a round; §5.3 is the one exception to the order.
2. The host: the one whose open slot the fewest other runner types could use; then the most open slots; then a stable order.
3. An owed scale set comes before any standing runner of any kind on a host whose slot it can use, and before any number is raised.
4. A runner is started only by a kind whose type serves the set's request. No kind of the sandbox class is ever started for a container set, and no container kind for a sandbox set.

## 5. The set "any"

1. **When.** The class is chosen when the launch is issued, in the pass that starts it, from the hosts as they are in that pass. It is not chosen when GitHub assigns the job, and it is not changed once the launch is issued.
2. **Which.** A container kind, if any host has a free container slot: the host by §4.2 among those. Otherwise a sandbox kind, if a host has a free sandbox slot and §5.3 allows. Otherwise nothing: the set stays owed and is first, by §4.1, for the next slot of either class.
3. **A sandbox set first.** In one pass, a free sandbox slot goes to the owed sandbox sets that could use it, longest owed first, before any set "any" is given a sandbox there, whichever was owed longer.
4. **A failure.** A start that fails leaves the set owed. The next launch is chosen by 2 again; there is no rule that switches class. A failed validation has held the sandbox kind on that host (013), so 2 cannot choose it there again until the hold lifts. A launch that was not claimed passes its host over for ten minutes where another has room (today's rule).
5. **One class missing.** Where no kind of the sandbox class can be started on any host, the set is served by containers and its number counts container slots; and the reverse. On a host that offers one class, that class. With neither anywhere: the number is the set's counted runners, so no new job is assigned.
6. **What the runner is.** Registered to the set "any", with the set's name as its only label, as every scale set's runner. On the host it is launched exactly as a runner of that kind is for the kind's own set: for a sandbox, made, validated, and only then claimed.
7. **What is recorded.** For each job of the set: the class, the kind and the host that served it.

## 6. What the host's card says

Open slots; per kind what it holds and may still use; "no slot is shared between these kinds" with the number to raise when the maximums add up to the limit or less; the most memory the limit and maximums allow at once, with the mix, against the host's memory, and a warning above three quarters; "ready" where nothing stands.

## 7. What does not change

The worker and everything a host sends or is sent. How a limit and a host's own maximums are set on the host. Drain, Resume, holds, recovery. The allocation of standing runners between targets within one kind.
