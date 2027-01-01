# Contract: Operator API — Delta

Base: `specs/009-host-setup/contracts/operator-api.md`. **No new route. No new write.** Everything about an engine offering that can be changed is changed on the host.

## Read

`GET /api/snapshot` (and the per-host view): each offering of a host gains

| Field | Type | Meaning |
| --- | --- | --- |
| `kind` | `"container"` \| `"engine"` | from the known offering; `"container"` for every offering of today |
| `kindLabel` | string | "Runners in containers" · "Engine runners (own kernel and container engine)" |
| `methodLabel` | string | "container" · "sandbox (sbx)" · "virtual machine (Proxmox)" |
| `engine` | object \| absent | [data-model.md](../data-model.md) "Dashboard snapshot": own kernel, the four separation findings, what was observed, outgoing, the machine's size, whether a job survives a worker restart, when measured, and a hold with its sentence and fix |
| `runsOn` | string[][] | the `runs-on` lines of [launch-method.md](./launch-method.md) §4 for this host and offering, ready to copy |

A job waiting for a held engine offering is listed under "waiting" with `reason: "offering_held"` and the hold's sentence, not as "no host offers this".

The redacted pool export gains the same fields and nothing else.

## Write

| Route | Change |
| --- | --- |
| `PUT /api/hosts/:hostId` (`deploymentLabel`, `extraLabels`) | refuses a label ending in `-sandbox`, and the labels `linux-sandbox`, `sbx-sandbox`, `proxmox-vm`, with the existing error shape and a sentence saying why |
| pairing-code creation (a label for the new host) | the same refusal |
| capacity of an offering (target, Drain, Resume) | accepts an engine offering as any other; bounded by the maximum the host set |

There is no route to set an engine maximum, a machine's size, an allow list, a template or anything of a hypervisor. There is no route that returns anything of a hypervisor.
