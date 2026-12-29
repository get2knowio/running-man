# Implementation Plan: macOS Jobs — One More Offering of a Host

**Branch**: `005-macos-jobs` | **Revised**: 2026-12-29 | **Spec**: [spec.md](./spec.md) | **Issue**: #58

> **Revised on 2026-12-29 onto hosts and offerings.** The first plan changed the capacity model, the schema and the worker's loop. Those changes exist now (008, issue #59). What is left is small and is listed here. No migration and no release is numbered: each is "the next free" when this is built.

## Summary

Add the offering `macos/arm64/tart-vm`: one row in the known offerings, one launch method in the worker, one judgement on the server, the owner's commands, documents and two workflows. Before any of that: the evaluation on the owner's Mac (increment A), which needs no product code and can be run today.

## Technical context

- **Server**: Bun, TypeScript, Hono, `bun:sqlite`. **Worker**: Bun, TypeScript, compiled; runs in the owner's login session on the Mac. **Dashboard**: React.
- **New dependency on the Mac**: Tart, and possibly Softnet — installed by the owner, never by Running Man.
- **Tests**: dependency injection only — the recording command runner, the fake clock, the fake GitHub, the stand-in launch method. No module mocks, no sleeps, no Mac.

## What changes, and where

| Piece | File | Size |
| --- | --- | --- |
| The offering's row, reserved labels `macOS`, `tart-vm`, its launch ticket | `shared/offerings.ts` | a dozen lines |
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
| **A** | The evaluation on the owner's Mac ([quickstart.md](./quickstart.md) section A) | recorded GO, by a named person |
| **B** | The offering and its judgement on the server, with a stand-in method: every refusal, labels, tickets | tests green; no worker reports it yet |
| **C** | The launch method, against a recording command runner | tests green; exact argument lists |
| **D** | The owner's commands, documents, workflows | docs test green |
| **E** | Live acceptance on the Mac ([quickstart.md](./quickstart.md) section C) | evidence saved |

B and C may be built in parallel after A. Nothing of B–E is started before A reads GO; if A reads NO-GO the feature stops and the next candidate method is evaluated the same way.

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
| Services on the Mac and its network | a job connects to them | **open until A-12**; Softnet if it holds; otherwise the owner decides with the facts ([research R11](./research.md)) |
| Another job | a job reaches another guest or a container | per-guest filtering if Softnet; containers are on their own networks inside the engine's machine; inspected live |
| The image | a job changes what later jobs start from | the image is never run; a guest is a clone; destroyed after |
| The owner's own guests and images | removed by a cleanup | the ownership rule (ledger and server record); `TART_NO_AUTO_PRUNE`; a look-alike test and C-08 |
| The pairing credential, the server's address | reach a guest | never an input of any `tart` call |
| A guest pretending to be what it is not | a translated or Intel runner registers | measured in the guest; refused before any registration |
| The image's known password and open SSH | another process or guest logs in | reachable from the Mac itself; from elsewhere per A-12; accepted for a trusted repository and stated |
| Privilege on the Mac | the worker gains root | the worker never runs `sudo`; Softnet's one-time setup is the owner's, documented with what it grants |
| Licences | used beyond their terms | the ceiling is a constant from A-04; the Tart reading is recorded by a named person (A-03) |

**Residual, stated**: a guest is not a boundary against a hostile job in a repository the owner does not trust; this feature is for trusted repositories, as every offering is today.

## Risks

1. A-12 ends in outcome 3 (a job can reach the Mac's services and cannot be stopped). The feature may stop there.
2. The agent's standard input is not clean (A-10). Fallback named; costs a second design round.
3. Starts are slow enough that jobs wait minutes. Then capacity 1 kept warm is the product, and the documentation says so with the measured number.
4. The image's runner ages out between updates. Shown as a failed start with GitHub's words; the update routine is the fix.
5. The licence of Tart changes again. A-02 and A-03 are re-read at every update of the tool; the documentation says so.
