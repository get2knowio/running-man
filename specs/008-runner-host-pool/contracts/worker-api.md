# Contract: Worker API (changes to 004's)

Base: `specs/004-sleep-recovery-qualification/contracts/worker-api.md` and `shared/protocol.ts` at 0.5.0. Everything not listed is unchanged. Every addition is optional on the wire, so a 0.5.0 worker keeps working against this server (FR-017) and this worker is refused by an older server only through the existing version check.

The interface is the same for every worker — the Mac worker, the Linux worker, the built-in worker, and the rewritten engine of feature 007. The server cannot tell them apart except by `workerVersion` and by what they report.

## Authentication

Unchanged: `Authorization: Bearer <host credential>`; the credential identifies **one host**; every route below acts on that host only. A credential of a revoked host gets `401` with `revoked`. Nothing in this API lets a caller name another host.

## `POST /worker/v1/pair` (increment A)

Request, additions to `host`:

| Field | Meaning |
| --- | --- |
| `os` | `"darwin"` or `"linux"`, measured by the worker (`uname -s`). Absent from an older worker ⇒ `darwin` |

Response, additions:

| Field | Meaning |
| --- | --- |
| `name` | The host's name as the operator chose it |
| `deploymentLabel` | **This host's** label (0.5.0 sent the installation's one label in the same field) |

Refusals (each a typed reason, each a security event where marked ★):

| Reason | When |
| --- | --- |
| `pairing_invalid` ★ (404), `pairing_expired` ★ (410), `pairing_used` ★ (409) | as today, under the names 0.5.0 and its workers use (this table first called them `code_invalid`, `code_expired`, `code_used`; no such names exist in the code or in a released worker). Security events `pair_invalid`, `pair_expired`, `pair_reused` |
| `machine_already_paired` ★ (409) | a host not revoked has the same `hardwareIdHash`; the body is `{ error, message }` and the **message** names the host ("This machine is already paired as <name>.") — the host's id is not returned to an unauthenticated caller. Security event `pair_refused_duplicate_machine` |
| `label_taken`, `name_taken` | another host took the name or label after the code was issued; the code is **not** consumed |
| `host_ceiling` ★ | 16 hosts not revoked. Security event `pair_refused_ceiling` |

A host is paired whether or not others are; pairing changes nothing for them.

## `POST /worker/v1/poll` (increment A)

Request, additions:

| Field | Meaning |
| --- | --- |
| `offerings` | `OfferingReport[]` — the complete set the host offers now. Absent ⇒ an older worker ⇒ exactly `linux/arm64/docker-container` |
| `resources` | `ResourceReport` — optional for a paired host, required from the built-in worker |

```ts
interface OfferingReport {
  os: "linux" | "macos";            // runner operating system
  arch: "arm64" | "x64";            // runner architecture — equal to the machine's own
  method: string;                   // "docker-container"; later "tart-vm"
  max?: number;                     // this offering's own maximum, 0–8, where the host has one
  measuredAgoMs: number;
  evidence: Record<string, string>; // what was measured: uname, engine architecture, …; no secret
}
interface ResourceReport {
  cpus: number; memoryBytes: number; memoryAvailableBytes: number;
  engineCpuLimit?: number; engineMemoryLimitBytes?: number;
  measuredAgoMs: number;
}
```

Rules on the server:

- The set **replaces** the host's offerings: listed ones are upserted with `last_reported_at`; a stored one that is missing gets `withdrawn_at`; a withdrawn one that is listed again is restored. At most 8 offerings; more is a `400`.
- An offering whose `arch` differs from the host's own measured architecture is refused (`offering_not_native`) and recorded.
- `maxRunners` remains the host's total maximum as set on the machine. From the built-in worker it is ignored: that host's maximum is `hosts.dashboard_max`.
- `sessionId`, `inventoryOk`, `runners`, `engine` — unchanged.

Response: `PollResponse` unchanged in shape. Commands that concern an offering carry it:

| Command | Addition |
| --- | --- |
| `check` | `offering` — which offering to measure for the image. Absent ⇒ `linux/arm64/docker-container` |
| `start` | `runner.offering`; and `runner.limits?: { cpusMilli, memoryMb, pids }` — when present the runner **must** be started with all three; a worker that cannot apply them must report `start_failed` with `limits_unsupported` |
| `measure_boundary` (increment B, built-in only) | run the boundary probes of [local-host.md](./local-host.md) §5 and post them |
| `clean_up` (increment B, built-in only) | remove every container, network, probe leftover and image this worker made, delete the stored credential, then answer on `/worker/v1/cleaned` |

## `POST /worker/v1/checks` (increment A)

Request gains `offering`. The body's measured facts are unchanged in shape; `host.unameM`, `engine.architecture`, `image.architecture` and `runnerBinary.elfMachine` are evaluated by the server with `evaluateNative(arch, facts)`:

| Level | `arm64` passes when | `x64` passes when |
| --- | --- | --- |
| machine | `uname -m` is `arm64` or `aarch64` (on macOS additionally `hw.optional.arm64 = 1`) | `uname -m` is `x86_64` |
| worker process | not translated; process architecture `arm64` | process architecture `x64` |
| engine | `osType = linux`, architecture `aarch64`/`arm64` | `osType = linux`, architecture `x86_64`/`amd64` |
| image | `linux` / `arm64` | `linux` / `amd64` |
| runner program | ELF machine `b7 00` | ELF machine `3e 00` |

Any level that disagrees is a refusal with a reason code and a sentence naming what was measured. Existing ARM64 codes keep their names; the new ones are `engine_not_native`, `image_missing_native`, `image_not_native`, `runner_binary_not_native`, `host_arch_unsupported`, each carrying `expected` and `observed`. From 0.6.1, `engine_not_permitted`: an engine check whose command said the engine refused this user ("permission denied while trying to connect to the docker API"). It is worked out from the same facts on each side, never sent: a server or worker that does not know it says `check_incomplete` for them.

## `POST /worker/v1/reconcile`, `/reconcile/:id/result`, `/runners/:id/events`, `/runners/:id/claim`

Unchanged in shape. They already act on the calling host (`wrong_host` when a runner belongs to another). `claim` treats the launch as unpaired only when **that** host is revoked. The claim's `verification` facts are evaluated for the runner's offering.

## `POST /worker/v1/local/offer` (increment B)

The only route that does not take a host credential. Mounted only when `LOCAL_HOST_ENROLL_SECRET` is configured on the server.

Request: `Authorization: Bearer <enrolment secret>`; body `{ workerVersion, host: HostDescription, offerings, resources, engineAccess, self: { holdsServerSecrets: boolean, mountsServerData: boolean } }`.

| Answer | When |
| --- | --- |
| `200 { state: "offered" }` | secret correct; not enabled. The offer is stored for the dashboard |
| `200 { state: "cannot_enable", reasons }` | a precondition of [local-host.md](./local-host.md) §4 fails |
| `200 { state: "paired", hostId, token, name, deploymentLabel }` | secret correct; an operator has enabled; no built-in host exists. **Exactly once**: the host is created in the same transaction that returns `local_host.state` to `off` |
| `200 { state: "already_paired" }` | a built-in host that is not revoked exists. No credential |
| `401` | wrong secret. Counted; after 5 in 10 minutes the route answers `429` for 10 minutes; each is a `local_enroll_refused` security event |

The token appears in this one response body and is never logged. After `paired`, the worker uses the ordinary routes with its credential.

## `POST /worker/v1/boundary` and `POST /worker/v1/cleaned` (increment B)

- `boundary`: `{ findings: Record<Finding, "reached" | "not_reached" | "not_measured">, observed: Record<Finding, string>, engineAccess, measuredAgoMs }`. Stored on the host; evaluated by the server ([local-host.md](./local-host.md) §5).
- `cleaned`: `{ containers, networks, images, credentialDeleted: true }` — counts of what was removed. The server sets `cleanup_confirmed_at` and revokes the host.

## What never crosses this interface

The GitHub App's key, the application secret, any installation token, another host's credential, the enrolment secret in any response. The one-job configuration crosses once, in the `/runners/:id/claim` response, as today.
