# Worker CLI — changes for macOS jobs

Relative to `specs/002-first-arm64-job/contracts/worker-cli.md` as changed by 003 and 004. Everything here is **LIVE VALIDATION PENDING** as far as real `tart` behaviour is concerned; flags and outputs were read from Tart's source at the revision in [research.md](../research.md) R1 and are confirmed or corrected by the gate.

## 1. New and changed commands

| Command | Behaviour |
| --- | --- |
| `running-man-worker limit --macos <n>` | Sets the macOS maximum (1 or 2) in `limits.json`. Anything else: exit 2 with the allowed values. Takes effect at the next launch decision; lowering it never stops a running job. `running-man-worker limit <n>` (003) is unchanged and remains the total for both offerings |
| `running-man-worker limit` (no argument) | Prints both limits and where they are stored |
| `running-man-worker macos check` | Measures the host-side readiness ([macos-verification.md](./macos-verification.md) §1) and prints each check with its observed value, PASS/FAIL and the step to take. Creates nothing, starts nothing, contacts no server. Exit 0 if all pass, 1 otherwise. With `--guest`: additionally clones the base image to a scratch VM recorded in the ledger, boots it, runs the guest measurement, prints the guest checks and the times taken, and removes the VM — never registers anything. Intended for the gate and for troubleshooting; asks for confirmation unless `--yes` |
| `running-man-worker check` (002/004) | Unchanged for Linux; ends with one line saying whether macOS readiness passes and pointing to `macos check` |
| `running-man-worker status` | Adds: both limits; whether Tart and Softnet were found; the base image name, whether it is present, its fingerprint; ledger VMs with their state; unrecognised `running-man-*` VMs |
| `running-man-worker cleanup` (004) | Additionally lists ledger VMs and, on confirmation, stops and deletes them. Never the base image; never a VM the ledger does not list |
| `running-man-worker unpair` | Additionally refuses while ledger VMs exist, pointing to `cleanup` (as 004 does for containers) |

There is deliberately **no** command that installs Tart or Softnet, pulls an image or prepares the base image. `docs/macos-target.md` gives the Mac owner the commands to run themselves.

## 2. Commands the worker is allowed to run

In addition to 002–004's lists. Every argument list is built from constants plus the values shown in angle brackets, each validated first: `<vm>` is `running-man-` + a runner id matching `RUNNER_ID_PATTERN` (`shared/labels.ts:46`) and present in the ledger; `<base>` matches the local-name pattern of `settings.macos_image`.

Every `tart` invocation runs with `TART_NO_AUTO_PRUNE=1` added to the worker's environment and nothing else added.

| Purpose | Exact invocation |
| --- | --- |
| Tool present / version | `which tart` · `tart --version` · `which softnet` · `stat -f '%Sp %Su' <resolved softnet path>` |
| Host facts | `sw_vers -productVersion` · `sysctl -n hw.memsize` · `df -k <home>/.tart` |
| List | `tart list --format json` · `tart list --source local --format json` |
| Inspect | `tart get <base> --format json` · `tart get <vm> --format json` |
| Create | `tart clone <base> <vm>` — only after `<base>` was found in `tart list --source local` in the same launch |
| Run | `tart run <vm> --no-graphics --no-audio --no-clipboard --net-softnet` — spawned detached, standard input closed, output to the worker's log with the scrubber applied |
| Guest reachable | `tart exec <vm> /usr/bin/true` |
| Guest measurement | `tart exec <vm> /bin/sh -c <MEASURE_SCRIPT>` |
| Runner launch | `tart exec -i <vm> /bin/bash -c <LAUNCH_SCRIPT>` — see §3 |
| Job executing? | `tart exec <vm> /usr/bin/pgrep -f Runner.Worker` |
| Runner alive? | `tart exec <vm> /usr/bin/pgrep -f Runner.Listener` |
| Stop | `tart stop <vm> -t 10` |
| Delete | `tart delete <vm>` |

`MEASURE_SCRIPT` and `LAUNCH_SCRIPT` are compile-time constants in `worker/tart.ts`. Neither contains a value received from the server, a runner name, a label or a path outside the guest.

**Never run, in any circumstance** — a test asserts that none of these strings can appear in an argv produced by `worker/tart.ts`: `tart pull`, `tart push`, `tart login`, `tart create`, `tart set`, `tart import`, `tart export`, `tart rename`, `tart prune`, `tart suspend`, `tart clone` with a source containing `/`, `:` or `@`, `tart delete <base>`, `tart run <base>`, `tart run` with `--dir`, `--disk`, `--net-host`, `--net-bridged`, `--net-softnet-allow`, `--net-softnet-expose`, `--vsock-socket`, `--rosetta`, `--nested`, `--vnc` or `--recovery`; `sudo`; `ssh`; `softnet` directly; `kill` or `pkill` of a process the worker did not spawn.

(If the gate's G-11 selects the gateway block of research R9, `--net-softnet-block=<gateway>/32` joins the fixed `run` list, with the gateway measured by the worker; it is not allowed until then.)

## 3. The runner launch and the one-job configuration

```text
child  = spawn(["tart", "exec", "-i", <vm>, "/bin/bash", "-c", LAUNCH_SCRIPT], { stdin: pipe })
child.stdin.write(jitConfig + "\n"); child.stdin.end()
exit   = await child.exited            // the runner's own exit code
```

`LAUNCH_SCRIPT` (constant): read one line from standard input into `ACTIONS_RUNNER_INPUT_JITCONFIG`, export it, change to the runner's directory, `exec ./run.sh`.

Rules, each with a test against a recording `CommandRunner`:

- The configuration is written to exactly one place: the standard input of that one child.
- It is in no argv, no `env` option of any spawn, no log line, no event body, no ledger or journal entry, no file.
- It is delivered only after the claim for this runner returned `200`, and only to the VM name in this runner's ledger entry.
- The local variable is dropped immediately after the write (as today, `worker/loop.ts:146`).
- If the write fails, the guest is stopped and deleted and the failure is reported; the worker does not retry with any other delivery method.

## 4. Teardown

For a ledger VM, in order: `tart stop <vm> -t 10` (a non-zero exit because it is already stopped is not a failure) → `tart delete <vm>` → `tart list --source local --format json` must not contain `<vm>` → remove the ledger entry → report. If the VM is still listed, the ledger entry is kept, `containerRemoved: false` is reported, and the dashboard offers the retry (002's cleanup path). The detached `tart run` process ends when its VM stops; the worker sends it no signal unless `tart stop` failed twice, and then only to the process id it spawned.

Teardown runs after: the runner's exit (success, failure, cancellation — the runner exits in each case); a `stop` or `retire` command; a refused or failed claim; any abort or time bound of the start ([research.md](../research.md) R10); a `remove` decision of a reconciliation.

## 5. Output rules

Unchanged from 002–004: no secret is ever printed; the scrubber (004 `shared/scrub.ts`) is applied to everything read from `tart`'s output before it is logged or reported. `macos check` output is safe to paste into an issue: it contains versions, sizes, a fingerprint and VM names only.

## 6. Exit behaviour under the service (004)

Unchanged. The worker's exit does not stop detached guests; the next start reconciles them ([ownership.md](./ownership.md)).
