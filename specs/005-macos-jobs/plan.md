# Implementation Plan: macOS Jobs — One More Offering of a Host

**Branch**: `005-macos-jobs` | **Revised**: 2026-12-29 | **Spec**: [spec.md](./spec.md) | **Issue**: #58

> **Revised on 2026-12-29 onto hosts and offerings.** The first plan changed the capacity model, the schema and the worker's loop. Those changes exist now (008, issue #59). What is left is small and is listed here. No migration and no release is numbered: each is "the next free" when this is built.

> **Revised again on 2026-12-29 for the evaluation's report** ([evidence/tart-evaluation.md](./evidence/tart-evaluation.md), every value reported by the operator and not verified by us). A-15 is the owner's and open. A-16 (a real job, runner detached in the guest) and A-17 (a worker restart) were run and reported; the launcher and the guest's start are definite for them ([research R8, R9](./research.md)).

## Summary

Add the offering `macos/arm64/tart-vm`: one row in the known offerings, one launch method in the worker, one judgement on the server, the owner's commands, documents and two workflows. Before any of that: the evaluation on the owner's Mac (increment A), which needs no product code and can be run today.

## Technical context

- **Server**: Bun, TypeScript, Hono, `bun:sqlite`. **Worker**: Bun, TypeScript, compiled; runs in the owner's login session on the Mac. **Dashboard**: React.
- **New dependency on the Mac**: Tart, and possibly Softnet — installed by the owner, never by Running Man.
- **Tests**: dependency injection only — the recording command runner, the fake clock, the fake GitHub, the stand-in launch method. No module mocks, no sleeps, no Mac.

## What changes, and where

| Piece | File | Size |
| --- | --- | --- |
| The offering's row, reserved labels `macOS`, `tart-vm` (the ordinary launch ticket) | `shared/offerings.ts` | a dozen lines |
| The probe listener (a word that must not arrive), shareable between methods | `worker/probe-listener.ts` | one small module |
| Guest facts and their judgement (pure) | `shared/macos.ts`, `src/core/offerings.ts` (`judge`) | one module and a branch |
| Hold sentences for its refusal codes | `shared/display.ts` or beside the existing ones | words |
| The launch method | `worker/methods/tart-vm.ts`, one line in `worker/methods/index.ts` | one file |
| The owner's commands | `worker/main.ts` | `limit --offering`, `macos image`, `check --probe` |
| The guests' ledger | the worker's own state directory | one small file |
| Documents | `docs/macos-jobs.md`, `docs/hosts.md`, `docs/mac-worker.md` | — |
| Workflows | `docs/proof-workflow/running-man-macos.yml`, `…-macos-isolation.yml` | — |

**What does not change**: the database's shape; the operator API; the worker protocol's messages; the capacity engine; allocation; the dashboard's components (an offering is already drawn generically; the method's name `tart-vm` already has its words in `frontend/src/components/hostText.ts`).

**A migration**: none is expected. If building shows one is needed (the only candidate: a place for guest facts, if the runner record's existing facts column cannot hold them), it stops there and is raised before it is added.

## Increments

| | What | Gate |
| --- | --- | --- |
| **A** | The evaluation on the owner's Mac ([quickstart.md](./quickstart.md) section A) — carried out and reported, A-16 and A-17 included; the second half of A-03 open | recorded GO (A-15), by the owner |
| **B** | The `tart-vm` method on the seam: the launcher and the guest's start as A-16 and A-17 reported, then the offering's row and judgement on the server, then the method against a recording command runner | tests green; exact argument lists |
| **C** | The owner's commands, documents, workflows | docs test green |
| **D** | Live acceptance on the Mac ([quickstart.md](./quickstart.md) section C) | evidence saved |

Nothing of B–D is merged before A-15 reads GO; if it reads NO-GO the feature stops and the next candidate method is evaluated the same way.

## Hard-rule check

| Rule | How this design keeps it | Proved by |
| --- | --- | --- |
| No dependency on a deployment platform | nothing here names one | docs test |
| The server never talks to an engine or a hypervisor | every `tart` call is in `worker/methods/tart-vm.ts` | a test that no file under `src/` or `shared/` spawns a process or names `tart` as a command |
| Long-lived GitHub credentials stay on the server | the guest receives one value: the one-job configuration | recording-runner test: every input of every call |
| The one-job configuration is never stored, logged or on a command line | standard input of one process, once; redacted from every reason | the leak test of issue #59's suite extended to this method; the evidence scan |
| Facts by measurement, never from names | the offering is reported from `tart` and from inside a guest; the image's name is never read for meaning | table tests with misleading names |
| Deferred work becomes issues | [research R14](./research.md) | no TODO in the diff |
| Never substitute | the method is chosen by the offering; a decline starts nothing else | issue #59's "declines, never another method" test, with this key |

## Security review

| Asset | Threat | Position |
| --- | --- | --- |
| The one-job configuration | seen in a process list, a file, a log | never an argument or a file; A-10 checks Tart's and the agent's logs; if they log it, the channel changes before anything ships |
| The Mac's files, keychain, clipboard | a job reads them | no share, no clipboard, own disk and keychain; measured (`sharedMounts`), and inspected live (C-07) |
| Services on the Mac and its network | a job connects to them | reported reachable on the default network, and by the gateway address with Softnet alone; not reachable with `--net-softnet --net-softnet-block=@host`, which is therefore required. Proved again by data at every check: a word from a probe guest must not arrive at the worker's listener; if it does, the offering is held ([research R11](./research.md)) |
| Another job | a job reaches another guest or a container | reported not reached in any network mode; containers are on their own networks inside the engine's machine; inspected live |
| The runner's outcome | a wrong result is recorded from an exit status | never read from one: reported as unknown, and GitHub's word is taken ([research R8](./research.md)) |
| The image | a job changes what later jobs start from | the image is never run; a guest is a clone; destroyed after |
| The owner's own guests and images | removed by a cleanup | the ownership rule (ledger and server record); `TART_NO_AUTO_PRUNE`; a look-alike test and C-08 |
| The pairing credential, the server's address | reach a guest | never an input of any `tart` call |
| A guest pretending to be what it is not | a translated or Intel runner registers | measured in the guest; refused before any registration |
| The image's known password and open SSH | another process or guest logs in | reachable from the Mac itself; from elsewhere per A-12; accepted for a trusted repository and stated |
| Privilege on the Mac | the worker gains root | the worker never runs `sudo`; Softnet's one-time setup is the owner's, documented with what it grants |
| Licences | used beyond their terms | the ceiling is the constant 2 (A-04); the purposes the owner reported are a standing constraint (FR-027); the licences of the base image's contents are still the owner's open answer (A-03) |

### Security note: what the owner accepts by installing Softnet

Reported by the evaluation (A-02, A-12), and stated in the documentation before the owner is asked to do anything:

- Tart's Homebrew formula also installs Softnet (0.26.0 with Tart 2.43.0).
- Softnet's set-up, run by the owner with their password, made its program **root-owned and setuid**: from then on any process of that account can run that one program with root's rights. That is what lets a guest's network be filtered without the worker ever having such rights, and it is also a standing privileged program on the Mac that the owner must keep updated.
- Running it set the Mac's **DHCP lease time to 600 seconds** (from a day), a change to a system setting that outlives the guests.
- **Running Man never installs Softnet, never runs its set-up and never uses `sudo`.** It measures whether Softnet is there and whether its block works; without it the offering is held with that reason. An owner who does not accept the above does not get macOS runners, and loses nothing else.
- `/opt/homebrew/bin` (or wherever Softnet is) must be on the `PATH` of `tart run`: the worker records that directory when the owner enables the offering and searches for nothing at run time.
- The guest's agent logs the text of every command run in the guest, and not standard input: the one-job configuration goes by standard input only.
- Inside the guest the launcher's supervisor uses the image's own passwordless `sudo` to shut the guest down. That is a right of the guest's user inside a guest that is destroyed, not a right on the Mac.

**Residual, stated**: a guest is not a boundary against a hostile job in a repository the owner does not trust; this feature is for trusted repositories, as every offering is today.

## Risks

1. The own-session start by the real worker's runtime does not hold under launchd (shown so far with the evaluation's own means). Fallbacks are named in [research R9](./research.md); C-16 decides.
2. A worker that crashes loses nothing by itself, but a guest whose `tart run` dies takes its job with it: GitHub fails the job after about ten minutes. Stated in the documentation.
3. Memory: on a 36 GB Mac with the engine's machine at 23.6 GiB only one guest fits beside it ([research R6](./research.md)). The second guest of the ceiling needs the owner to give something up.
4. Sleep was not measured (A-11).
4. The image's runner ages out between updates. Shown as a failed start with GitHub's words; the update routine is the fix.
5. The licence of Tart changes again. A-02 and A-03 are re-read at every update of the tool; the documentation says so.
