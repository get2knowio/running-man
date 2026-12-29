# Contract: Worker API — what the macOS offering adds

> **Revised on 2026-12-29 onto hosts and offerings.** The first text added messages for a second "target". None is needed: the wire already names the offering on every `start` and `check` (0.6.0) and carries each offering's own maximum. **This offering adds no message and no field of the envelope**; it adds one offering key, the shape of its facts, and its refusal codes.

## 1. What the host reports

In the poll's `offerings`, when — and only when — measurement on the host says it can (FR-015):

```json
{ "os": "macos", "arch": "arm64", "method": "tart-vm", "max": 1, "measuredAgoMs": 0,
  "evidence": { "tart": "<version>", "softnet": "<version>", "image": "running-man-macos", "imageOs": "darwin", "session": "ok", "guestsRunning": "0", "diskFreeGb": "<n>" } }
```

- `max` is `min(the owner's number, the ceiling)` ([research R5](../research.md)).
- `evidence` holds measured strings only; never a path of the owner's, a credential or a host name.
- A host that cannot launch now (no image, locked session) leaves the offering out; `check` on the Mac says why. (A reported-but-held offering is not on the wire today; deferred by issue #59.)
- A server that does not know the key shows it as "not supported by this release" and starts nothing — true of every release before the one that adds this offering.

## 2. Check

`check` names the offering. The worker makes a **probe guest** (`running-man-probe-<stamp>`), measures inside it, removes it in every outcome, and answers `check_result` with facts of the shape in §3. A probe never holds a slot and is never given a configuration.

## 3. Facts of a claim and of a check

`facts.host` as today, plus:

| Field | Content |
| --- | --- |
| `facts.macos.tool` | `{ version }` |
| `facts.macos.image` | `{ name, os, diskGb, memoryMb, cpus }` as `tart get` reports |
| `facts.macos.guest` | the measurements of [macos-verification.md](./macos-verification.md): `productName`, `productVersion`, `buildVersion`, `unameS`, `unameM`, `hwOptionalArm64`, `procTranslated`, `hvVmmPresent`, `hardwareIdHash`, `sharedMounts`, `runnerMagic`, `runnerVersion` |
| `facts.macos.vm` | `{ name, running }` |

Plus, at a check only, `facts.macos.network`: `{ softnet: version or null, hostWord: "arrived" | "not_arrived" | "not_measured", dns: "resolved" | "failed", github: "reached" | "not_reached" }`. `arrived` refuses with `host_reachable_from_guest`; a missing tool with `softnet_missing`; `failed` with `guest_dns_unavailable`; `not_measured` leaves the check incomplete.

`container_exited` for this offering always carries an unknown exit code: the outcome is never an exit status ([research R8](../research.md)).

The server judges them in `judge(offering, facts)`; a refusal answers the claim with `refused` and the codes, as for a container. The facts are kept with the runner's record.

## 4. Launch

`start` as today, with `offering: "macos/arm64/tart-vm"` and the ordinary two-minute `launchExpiresAt` ([research R9](../research.md)). The worker claims **after** the guest is ready and measured. Events are today's: `declined` (with `local_limit` for the ceiling and for memory), `start_failed`, `container_started` (the `containerId` is the guest's name — an opaque instance id), `container_exited`, `cleanup`.

## 5. Inventory

Guests appear in the reconcile inventory as `ContainerItem`s (name, runner id from the name, running or exited). Guests that are not Running Man's own ([ownership.md](./ownership.md)) are reported in the unrecognised list, as containers are, and never changed.

## 6. Old and new together

| Server | Worker | Result |
| --- | --- | --- |
| knows the offering | does not have the method | the offering is never reported, so never started |
| does not know it | reports it | shown as not supported; nothing started |
| knows it | has the method, declines (image gone since) | `declined` / `start_failed` before any claim; the offering backs off alone |
