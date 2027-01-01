# Data Model: Engine Runners

**No migration.** `PRAGMA user_version` stays 9. Everything below is a new *value* in an existing column, a new field in a derived view, or a file on a host.

## Known offerings (`shared/offerings.ts`)

| Key | `kind` | Labels 2–4 | Engine platform |
| --- | --- | --- | --- |
| `linux/arm64/docker-container` | `container` | `linux`, `ARM64`, `docker-container` | `linux/arm64` |
| `linux/x64/docker-container` | `container` | `linux`, `X64`, `docker-container` | `linux/amd64` |
| `linux/arm64/sbx-sandbox` | `engine` | `linux-sandbox`, `ARM64`, `sbx-sandbox` | — |
| `linux/x64/sbx-sandbox` | `engine` | `linux-sandbox`, `X64`, `sbx-sandbox` | — |
| `linux/x64/proxmox-vm` | `engine` | `linux-sandbox`, `X64`, `proxmox-vm` | — |

`KnownOffering` gains `kind: "container" | "engine"`; `platform` becomes `string | null`. `labelsOf(offering, deploymentLabel, extraLabels)`:

- `container`: unchanged — `self-hosted`, the three, the deployment label, the extra labels.
- `engine`: `self-hosted`, the three, then `<deploymentLabel>-sandbox` if that is at most 64 characters. Extra labels are **not** appended.

`RESERVED_LABELS` gains `linux-sandbox`, `sbx-sandbox`, `proxmox-vm`. `isValidDeploymentLabel` and the extra-label rules refuse a label that ends in `-sandbox` (any letter case). `linux/arm64/proxmox-vm` is deliberately not known.

## Existing tables, new values

| Table.column | New values | Notes |
| --- | --- | --- |
| `host_offerings.offering`, `.execution_method` | the three keys; `sbx-sandbox`, `proxmox-vm` | `runner_os` stays `linux` |
| `host_offerings.offering_max` | as today, 0–8 | default for an engine offering, on the machine: 0 |
| `host_offerings.measured` | the keys below, at most 2 KB, through `redactMeasured` | |
| `runners.offering` | the three keys | |
| `capacity.offering`, `capacity_events.offering` | the three keys | one capacity row per (host, offering), as for any offering |
| reason codes (`shared/reasons.ts`) | §"Hold codes" | text, no schema |
| runner events | `container_started.containerId` carries the machine's opaque id | at most 100 characters, scrubbed |

### `measured` keys of an engine offering

Stored as sent, in one JSON column: a key added here changes no stored data. All values are short text. None is a secret, an address of a hypervisor, an account, a pool or a template id.

| Key | Values | Meaning |
| --- | --- | --- |
| `kind` | `engine` | |
| `tool` | e.g. `sbx 0.57.0`, `pve 8.4` | the method's tool or node version, major.minor for a node |
| `uname` | `aarch64`, `x86_64` | inside a probe machine |
| `runner_elf` | the two header bytes | as today's probe |
| `page_size` | `4096`, `16384` | inside |
| `inner_engine` | `ok`, `missing`, `not_usable` | `docker info` and a `FROM scratch` build-and-run as the runner's user |
| `engine_is_hosts` | `no`, `yes`, `not_measured` | engine id inside against the host's |
| `host_mounts` | `none`, `found`, `not_measured` | |
| `own_kernel` | `measured`, `by_method` | `measured` only where a host kernel exists to differ from |
| `sep.host`, `sep.hypervisor`, `sep.lan`, `sep.peer` | `reached`, `not_reached`, `not_measured` — and, for `sep.peer` only, `not_applicable` | FR-017, FR-018. `not_applicable`: the host runs one instance of the kind at a time (its maximum is 1 or 0), so there is no neighbour; accepted by the server only beside such a maximum ([launch-method.md](./contracts/launch-method.md) §5.3) |
| `sep.control` | `reached`, `not_reached` | the internet; without it the four above are `not_measured` |
| `sep.observed` | free text, at most 300 characters | what was seen, in words |
| `sep.how` | `by_connecting`, `by_data` | `by_data` where the method answers connections itself ([launch-method.md](./contracts/launch-method.md) §5); a finding `by_connecting` on such a method is never accepted |
| `host_agent` | `not_reachable`, `reachable`, `not_measured` | whether an SSH agent socket of the owner's was found inside a probe |
| `egress_blocked` | up to three of `log_storage:<n>`, `actions_service:<n>`, `other:<n>` | kinds and counts from the last 20 jobs; never a name a job chose |
| `egress` | `limited`, `not_limited`, `not_measured` | `limited` only when the tool's policy denies by default **and** a name off the list was measured refused. Anything else holds the offering (`engine_egress_not_limited`) |
| `egress_names` | a count | never the names |
| `cpus`, `memory_mb` | numbers | what one machine is given |
| `clone` | `linked`, `full` | Proxmox |
| `survives_worker` | `yes`, `no`, `not_measured` | whether a job outlives a worker stop on this method here |
| `probed_at` | a time in milliseconds | when the last full check — the one with probes — was made. No age limit is applied to it by a worker that sends `validates` |
| `validates` | `each`, or absent | the worker measures every instance before it is given a runner (FR-017a) and makes its full check when something changes, not on a timer. Absent: a worker of 0.14.1 or before, which the server asks for a check every five minutes |
| `validated_ok`, `validated_failed` | counts | instances that passed and failed that validation since the worker process started |
| `validated_last`, `validated_last_at` | a hold code; a time in milliseconds | the last that failed, or absent |
| `recheck_at` | a time in milliseconds | when the one automatic full check of a hold was last made by this worker process, or absent |
| `hold` | a code of the list below, or absent | |
| `hold_detail` | the **name** of one fixed sentence (`shared/separation.ts` `HOLD_NOTES`), or absent | never free text: no path of the host and nothing a tool printed reaches the server; a name the server does not know is shown as nothing |

### Hold codes

`host_agent_forwarded` · `host_agent_reachable` · `host_credential_injectable` · `separation_not_measured` · `separation_failed` · `engine_tool_missing` · `engine_tool_too_old` · `engine_tool_not_usable` · `engine_sign_in_needed` · `engine_policy_not_set` · `engine_egress_not_limited` · `engine_daemon_down` · `virtualisation_unavailable` · `template_missing` · `hypervisor_unreachable` · `hypervisor_refused` · `hypervisor_certificate_changed` · `token_too_wide` · `no_free_id` · `inner_engine_missing` · `host_engine_reachable` · `host_path_mounted` · `secret_channel_unavailable` · `label_collision` · `launches_failing`.

Each has one sentence and one fix in `shared/reasons.ts`, the same on the machine and in the dashboard. `label_collision` is set by the server; every other by the worker.

## State of an engine offering (derived, in this order)

1. **not known** — the server does not know the key: shown, never launched (008).
2. **withdrawn** — the host's last report did not list it.
3. **held** — `measured.hold` is present, or the server set `label_collision`.
4. **drained** / **serving** — as any offering, by its capacity row.

A held offering has no launch issued, makes no registration, and its capacity row is untouched: lifting the hold resumes what was set.

## Derived values

**May a launch be issued for (host, offering)?** As today, and `kind = engine` ⇒ not held.

**Own label sets** (labels contract §4): for an engine offering, the set above. `eligible(labels)` is unchanged: containment. A job naming `[self-hosted, linux, ARM64]` is contained in no engine set; a job naming `[self-hosted, linux-sandbox]` in no container set.

**"No host offers this"**: a job whose labels are contained only in sets of held or drained engine offerings is listed as waiting with the hold's reason, not as unknown.

**What an engine maximum reserves** (worker, for `check`): `max × memory_mb` and `max × cpus`. With sbx: warn when `engineMemoryLimitBytes + max × memory_mb` exceeds 75 % of the machine's memory. With Proxmox: not computed.

## On the host

Beside the pairing, in the worker account's configuration directory (009's layout), mode `0600`:

| File | Holds | Leaves the host |
| --- | --- | --- |
| `engine-sbx.json` | `sbxPath` (absolute, as the operator's shell gave it to `engine sbx enable`; what it leads to is verified at every check), `cpus`, `memoryMb`, `pageSize`, `runner` (version and SHA-256, the operator's), `template` (the name `engine sbx template` saved, or none: the stock image and a download per sandbox), `folder` (`none` by default; `empty`), `templateRunner` (the runner a template of the worker's own was saved with), `templateImage` (the id and digest the tool listed for that template right after the save), `templateKit` (always empty since the second live run of 2027-01-01: the image it once named is the tool's own cache, and the worker removes none), `wildcards` (`actions` by default: the one pattern; `none`), `allow` (names), `probeLan` | only as the measurements above |
| `engine-proxmox.json` | `url`, `caFile` or `fingerprint`, `node`, `pool`, `template` (a machine id), `idFrom`, `idTo`, `tokenId`, `tokenSecret` | **never**, in any part |
| the journal (existing) | per engine runner: runner id, method, the machine's id, for Proxmox the guest process id; never a secret | as today's journal does, on reconcile |

`install.json` (009) records the method files as things `remove` deletes.

## Dashboard snapshot (additions)

Per host, per offering:

```text
kind: "container" | "engine"
method: string                       // already derivable from the key
engine?: {
  ownKernel: "measured" | "by_method"
  separation: { host, hypervisor, lan, peer: "reached" | "not_reached" | "not_measured" }   // peer also "not_applicable"
  observed: string
  egress: "limited" | "not_limited" | "not_measured"
  egressNames: number | null
  machine: { cpus: number | null, memoryMb: number | null }
  survivesWorker: boolean | null
  measuredAt: number                 // the last full check
  validation: { passed: number, failed: number, lastFailure: { code: string, at: number | null } | null } | null   // null: a worker of 0.14.1 or before
  hold: { code: string, sentence: string, fix: string, detail: string | null } | null
}
```

`hypervisor` is `not_measured` for sbx and is not shown there.

## Redacted evidence

The pool export gains, per engine offering, exactly the snapshot fields above. It never held and does not gain an address, a pool, a template or a token id. `scrubText` gains the pattern of a Proxmox token header value.
