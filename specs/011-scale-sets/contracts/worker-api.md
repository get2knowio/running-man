# Contract: Worker API — no change

The worker interface of `specs/009-host-setup/contracts/worker-api.md` (0.8.x) is unchanged in every increment of this feature. The minimum worker version does not change. A 0.8.x worker that is never updated serves scale-set jobs.

## Why nothing changes

| Step | 0.8.x | For a scale-set job |
| --- | --- | --- |
| The server wants a runner on a host | `poll` is answered `{ command: "start", runner }` | The same. The runner row was created because GitHub counts a job as assigned to the scale set, instead of by the allocation. |
| `runner.labels` | The labels the registration will carry | `[<scale set name>]`. The worker has never used this field. |
| `runner.offering`, `runner.imageRef` | The host offering and its image | The same: the scale set's kind is an offering key. |
| The host measures and claims | `POST /worker/v1/runners/{id}/claim` with the measured facts | The same checks, then the guards of [scale-set-session.md](./scale-set-session.md) §3. |
| The one-job configuration | Minted at claim, returned once as `jitConfig` | Minted at claim from the scale set, returned once in the same field. |
| The container | `run.sh` with the configuration in `ACTIONS_RUNNER_INPUT_JITCONFIG`, in the environment only | The same: this is how GitHub's own example starts a scale-set runner ([research.md](../research.md) R8). |
| End of the job | `container_exited`, cleanup | The same. |
| A runner that is not needed | `stop`, `retire` | The same commands. |

A claim can be refused with one more reason inside the existing `launch_expired` answer ("the scale set no longer has a job for this runner"); the worker treats it as it treats every `410`.

## What never crosses this interface

The account, the repository, the scale set's id, any GitHub credential other than the one-job configuration at claim, and any statement about which job a runner will run.

## Required tests

- `tests/integration/worker-wire.test.ts`: the request and response bodies of `poll`, `claim` and `events` for a scale-set runner contain exactly the keys a registration runner's do (a snapshot of key sets, not of values).
- The stand-in worker of the existing suite, unmodified and announcing version 0.8.0, takes a scale-set job from start to cleanup.
- `shared/protocol.ts` is not modified by this feature; a test fails if `WorkerErrorCode` or `PollResponse` gains a member.

## What the live runs reported

L-18 was reported as passing on 2026-12-30 (not verified by us): a runner started in the stock image with a one-job configuration from a scale set took the job 10 seconds after it was assigned, ran it and was gone. Nothing in this file had to change. **A warm, unregistered sandbox** (research.md R23.6) would change the worker; it is not part of this feature.

## If the live check L-18 fails

A worker change would be needed. It is then stated in this file, versioned (a new minimum worker version, announced by the existing version header), and built as its own increment before B. None is expected.
