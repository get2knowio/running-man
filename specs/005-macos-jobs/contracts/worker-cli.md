# Contract: Worker CLI — what the macOS offering adds

> **Revised on 2026-12-29 onto hosts and offerings.**

## 1. Commands

| Command | Does |
| --- | --- |
| `running-man-worker check` | as today, and for this offering: tool and version, the image, the session, running guests (whose they are), the memory sum of [research R6](../research.md); with `--probe`, makes one probe guest, measures inside it and removes it |
| `running-man-worker check --macos-image <name>` | the same probe against another local image, for the update routine ([research R4](../research.md)); changes nothing |
| `running-man-worker limit --offering macos/arm64/tart-vm [<n>]` | shows or sets how many guests the owner allows, from 1 to the ceiling. Accepts any offering key the worker reports; without `--offering` it is the host's maximum, as today |
| `running-man-worker macos image [<name>]` | shows or sets which local image guests are cloned from (default `running-man-macos`); refuses a name that does not exist or is not a macOS image by `tart get` |

There is deliberately **no** command that installs Tart or Softnet, pulls an image, or accepts a licence. The documentation gives the owner the commands to run themselves.

Local settings live in the worker's own configuration file, which `remove` deletes.

## 2. The only argument lists the method may run

Asserted by tests over a recording command runner; anything else is a failure.

```text
tart --version
softnet --version                                      (or the absence of the program: measured, never installed)
tart list --format json
tart get <name> --format json
tart clone <image> running-man-<runner id>            (env: TART_NO_AUTO_PRUNE=1)
tart run running-man-<runner id> --no-graphics --no-audio --no-clipboard --net-softnet --net-softnet-block=@host
                                                       (in its own session: the command runner's `detached` start; PATH = the recorded Softnet directory, then the system's)
tart exec running-man-<runner id> /bin/bash -c '<fixed measurement script>'
tart exec running-man-<runner id> /bin/bash -c '<fixed probe script>' <address> <port>     (check only; shapes validated)
tart exec -i running-man-<runner id> /bin/bash -c '<fixed launcher>'      (stdin: the one-job configuration; returns when the runner is up)
tart exec running-man-<runner id> /usr/bin/pgrep -f bin/Runner.Worker     (is a job executing: 0 yes, 1 no, else unknown)
tart stop running-man-<runner id>
tart delete running-man-<runner id>
```

Never: `--dir`, `--net-host`, `--net-bridged`, `--net-softnet-allow`, `--net-softnet-expose`, `--vsock-socket`, `--disk`, `--root-disk-opts`, `--nested`, `--rosetta`, a `tart run` without both network flags, `pull`, `push`, `login`, `set`, `prune`, `sudo`, and no name that does not begin `running-man-` except the image in `clone` and `get`.

The network flags are those the evaluation reported as needed (A-12). `tart` is always the absolute path recorded by `running-man-worker macos enable`, never a name looked up. The launcher (bash and perl: fork, setsid) and the own-session start are as A-16 and A-17 reported.

## 3. Mapping to the launch method

| `LaunchMethod` | For this method |
| --- | --- |
| `offerings()` | §1 of [worker-api.md](./worker-api.md) |
| `measure({ purpose: "check" })` | host side (tool, Softnet, image, session, disk), plus a probe guest: the measurements inside, DNS and GitHub, and the word that must not arrive ([research R11](../research.md)) |
| `measure({ purpose: "launch" })` | host side only (the guest is measured in `ready`) |
| `sweep` | delete guests in the ledger whose runner is over; never a probe younger than five minutes |
| `place` | the ceiling and the memory rule |
| `ready` | clone, run in its own session, wait until the guest answers (at most 90 s), measure inside — all before any claim |
| `run` | the launcher with the configuration on standard input; it returns `started` or `failed`; the runner's exit is then the guest no longer running, reported with an unknown exit code |
| `list`, `remove`, `removeInstance`, `wait`, `job` | `tart list`; stop and delete; the guest no longer running; whether `Runner.Worker` exists in the guest (no answer: unknown) |
