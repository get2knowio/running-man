# Contract: Operator API (changes to 0.5.0's)

All routes are under `/api`, behind the existing operator authentication, and answer with the snapshot unless stated. The singular routes of 0.5.0 are **replaced**: the dashboard ships with the server, and no other client is supported. `:hostId` must name a host that is not revoked (`404 host_not_found` otherwise); `:offering` is the URL-encoded offering key.

## Increment A

| Route | Replaces | Behaviour |
| --- | --- | --- |
| `GET /api/state`, `GET /api/events` | same | The snapshot of [data-model.md](../data-model.md) "Dashboard snapshot": `hosts[]`, `pool`, no singular `host`. Each host carries `extraLabels` and `sharedLabels[]` |
| `POST /api/pairing` | same | Body `{ name?, deploymentLabel? }`. Issues a single-use command for a **new** host whether or not others are paired. Defaults: with no `name`, the host takes the name its machine gives itself when the code is redeemed (made free with a suffix if another host has it), and the answer's `name` is `null`; a free label (`settings.deployment_label` for the first host, else `running-man-<n>`). `409 label_taken` (also when it is an extra label of a host), `409 name_taken`, `400 label_invalid` and `400 name_invalid` (with the reason, including a reserved label), `409 host_ceiling`. Answer `{ command, token, expiresAt, name \| null, deploymentLabel }` (`token` as in 0.5.0). From 0.6.1 the body may also carry `extraLabels` (a list, as on `PUT /api/hosts/:hostId`, refused with the same `400 extra_labels_invalid` and `409 extra_label_taken`); they are kept with the code, checked again when the host pairs (a refusal there is `409` to the worker and the code is not consumed), and the answer carries `extraLabels` (empty when none were asked for). Only the newest unused code is valid, as in 0.5.0: asking again makes the earlier one stop working |
| `PUT /api/hosts/:hostId` | `PUT /api/settings` (label part) | Body `{ name?, deploymentLabel?, extraLabels? }`. `extraLabels` is the **whole** list of the host's extra labels (`[]` for none), 0 to 8 strings. The label and the extra labels only while every offering of that host is drained (`409 host_not_drained`); a list equal to the one the host has is no change and is not refused. Labels that cannot be used are refused before the drained check: `400 label_invalid`, `409 label_taken` (also when the label is another host's extra label), `400 extra_labels_invalid` (form, reserved, a name of GitHub's own runners, a destination's label, twice, more than eight), `409 extra_label_taken` (a host's deployment label, with `host` when it is another's, or one promised to an open pairing). Both may change in one request, and the old deployment label may become an extra label in it. Records `extra_labels_changed` with the count only. Re-derives the cloud switch state (006 FR-020) |
| `PUT /api/heartbeat`, `POST /api/heartbeat/retry` | same (merged from the single-host line; first released in 0.6.0) | Body `{ enabled, workflow?, ref?, intervalMinutes?, label? }`. `label` is the label the heartbeat workflow's job asks for: a string in the form of a label, or `""`/`null` for none; left out, it stays as it was. `422 invalid_heartbeat` with `field: "label"` otherwise. With a label only hosts with an offering whose labels contain it count; with none, every host. The snapshot's `heartbeat` carries `setting.label`, `reason` (one for all hosts; `label_unmatched` when no host carries the label) and `everyHost` (every counted host has that reason, or it is only the nearest host's). Saving dispatches nothing and does not bring the next dispatch forward |
| `DELETE /api/hosts/:hostId` | `DELETE /api/host` | Unpair. Today's conditions, for that host's runners only. Other hosts are not consulted |
| `POST /api/hosts/:hostId/revoke` | `POST /api/host/revoke` | Body `{ confirmBusy }`. Today's behaviour for that host |
| `PUT /api/hosts/:hostId/offerings/:os/:arch/:method/capacity` | `PUT /api/capacity` | Body as today (`enabled`, `target`, `drain`). `409 offering_not_supported`, `409 offering_withdrawn`, `409 over_host_maximum` (with the figures), `409 over_offering_maximum` |
| `PUT /api/hosts/:hostId/capacity` | — | Body `{ drain: true \| false }` only: Drain or Resume every offering of the host |
| `POST /api/hosts/:hostId/offerings/:os/:arch/:method/retry` | `POST /api/capacity/retry` | Release a hold for one attempt |
| `GET /api/hosts/:hostId/evidence?since=` | `GET /api/capacity/evidence` | That host's redacted pool evidence |
| `GET /api/evidence/qualification` | same | Covers every host; each under a replacement name |
| `PUT /api/settings` | same | `{ runnerImage }` only. `409 hosts_not_drained` with `hosts: [{id, name}]` |
| `PUT /api/github/repo` | same | Additionally `409 hosts_not_drained` naming the hosts |
| `GET /api/runners/:id`, `…/stop`, `…/cleanup`, `…/evidence` | same | The record names its host and offering |
| `GET /api/cloud`, `/api/cloud/*` | same | Shapes change as in [labels.md](./labels.md) §4: `ownLabelSets`, `availability.hosts[]`, unserved `eligible[]` and class `no_host_offers`, savings `byHost[]`, warning `destination_also_served_by_host` |

An offering is named in a path by its three parts as three segments (`…/offerings/linux/arm64/docker-container/capacity`), never as one segment with encoded slashes: some reverse proxies reject or rewrite `%2F`.

Errors keep the existing shape `{ error, message, … }`. A request that names a host never changes another host.

## Increment B

| Route | Behaviour |
| --- | --- |
| `POST /api/local-host/enable` | Body `{ confirm: "jobs-run-next-to-credentials" }`. Sets `local_host.state = 'enabling'`. `409 cannot_enable` with `reasons[]` ([local-host.md](./local-host.md) §4); `409 already_enabled`; `400 confirmation_required` when the confirmation text is absent |
| `POST /api/local-host/cancel` | Returns `enabling` to `off` |
| `POST /api/local-host/disable` | Body `{ confirmBusy }`. Runs [local-host.md](./local-host.md) §8. `409 job_running` with the jobs when `confirmBusy` is false and a runner is busy |
| `POST /api/local-host/confirm-removed` | The operator states the deployment's local-host part is gone; clears the outstanding clean-up |
| `PUT /api/hosts/:hostId/maximum` | Built-in host only (`409 maximum_set_on_host` otherwise). Body `{ maximum }`, 0–8. `409 not_carried` with `{ cpus, memoryBytes, reserveBytes, perRunner, carried }` |
| `PUT /api/hosts/:hostId/limits` | Built-in host only, while drained. Body `{ cpusMilli, memoryMb, pids }` within the bounds of [data-model.md](../data-model.md); lowers the maximum when no longer carried |
| `POST /api/hosts/:hostId/measure` | Built-in host only. Queues `measure_boundary` |

Every route of increment A applies to the built-in host once it is enabled, except `DELETE /api/hosts/:hostId` and `…/revoke`, which answer `409 use_disable` for it.

## What no route does

No route takes or returns a credential, the enrolment secret or a one-job configuration. No route lets an operator state a host's operating system, architecture or offerings. No route starts or stops a service of the deployment.
