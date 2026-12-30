# Contract: Worker API — Delta

Base: `specs/009-host-setup/contracts/worker-api.md` and the 008 contract it extends. **No new route, no new field, no changed field.** What changes is which values some existing fields may carry.

| Where | Today | With 013 |
| --- | --- | --- |
| `OfferingReport.method` | `docker-container` | also `sbx-sandbox`, `proxmox-vm` |
| `OfferingReport.max` | 0–8 | the same; an engine offering's default on the machine is 0 |
| `OfferingReport.evidence` | measurements as text | the keys of [data-model.md](../data-model.md) "`measured` keys"; `hold` and `hold_detail` when the offering cannot launch |
| `StartRunner.offering` | a container offering | may be an engine offering; **the worker launches by the method of that key or declines** |
| `StartRunner.imageRef` | the runner image | sent as today and **ignored** by an engine method: what runs is the host's template. The worker reports the template's measured runner version in `evidence` |
| `ClaimRequest.verification` (`Facts`) | host, engine, image, runner binary as measured for a container | for an engine launch: the host facts as today; the engine and image parts carry what the method's last check measured **inside a probe instance**, marked with the offering. The server evaluates architecture as it does today (an emulated runner is refused) and does not evaluate an image id |
| `RunnerEventReport` `container_started.containerId`, `adopted.containerId` | a container id | the instance's opaque id (≤ 100 characters): a sandbox name, or `pve:<machine id>` |
| `container_exited.exitCode` | a code, or null | the same; null when the instance vanished |
| `start_failed.reason` | text | the method's step and what the tool or node said, through `scrubText` |
| `declined` | `local_limit` | unchanged; used also when the engine offering's own maximum is reached |
| `ContainerItem` in reconcile | `containerId`, `state`, `exitCode`, `hostLabel` | the same four, for instances; `hostLabel` is the host mark read from the instance's name |
| `NetworkItem` | a network per runner | none for an engine runner |
| `InventoryEntry.container` | `running`, `absent` | the same, for instances |
| Commands `stop`, `retire`, `cleanup`, `resync`, `check` | act on containers | act through the method of the runner's offering |

**Never sent, by any field**: a hypervisor's address, a token or its id, a pool name, a template id, an id range, a Docker account, the names on an allow list.

**Compatibility.**

- A server before 013 receives engine offerings, does not know them, stores and shows them, and never issues a launch for one (008's rule for an unknown offering).
- A worker before 013 reports none. A launch can never name an offering a host did not report.
- A 013 worker asked by any server to start a container offering does exactly what 0.8.3 does.

**One thing the seam must settle** ([launch-method.md](./launch-method.md) §1, and [proxmox-method.md](./proxmox-method.md) §6): a method that needs longer than a launch ticket's two minutes to ready its machine. 013's preference is that the machine is readied on `start` and the claim made only then, so that `launchExpiresAt` bounds "claim by", and that a method may report its usual readying time in `evidence` so the server can issue tickets that cover it. If that needs a field, it is an optional one on `OfferingReport`, and it belongs to the seam's contract, not here.
