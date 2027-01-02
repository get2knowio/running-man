# Set up the Mac worker

The worker is one program on the Mac. Run it in a terminal, or install it as a
login service. It only makes outbound HTTPS calls to your Running Man server;
nothing needs to reach the Mac.

A paired Mac is a runner host for **Linux ARM64 jobs in Docker**. It runs no
macOS job unless you turn that on ([macOS jobs on the same Mac](#macos-jobs-on-the-same-mac)),
and a workflow that asks for GitHub's own `macos-*` labels is never picked up:
a macOS job here asks for `[self-hosted, macOS, ARM64]`.

A Mac is one kind of host. You can pair several Macs, and Linux machines beside
them ([runner hosts](./hosts.md), [Linux worker](./linux-worker.md)): one worker
per machine, many machines. A Mac that is not Apple Silicon is refused. Each
host's maximum is set on that host, with `running-man-worker limit`.

## The short way: one command (from 0.8.0)

On the dashboard choose **Pair a runner host**, switch to **macOS**, and paste the line into
Terminal on the Mac. It fetches the setup script from this project's GitHub release, checks it
against the SHA-256 your server states (`shasum -a 256 -c -`), and runs it. The script downloads
the worker, verifies it against the release's `SHA256SUMS` and your server's, and starts
`running-man-worker setup`, which:

- puts the program in `~/Library/Application Support/running-man` and signs it ad hoc;
- pairs — the credential goes into your login Keychain;
- sets the limits it proposes from what Docker has, never more;
- installs the login service.

It needs **no password**. The pairing code is handed to the worker on standard input: it is never
an argument and never printed. Run it again and it repairs; it never pairs twice.

**After a restart the worker starts when you log in**, not before: it is a login service. A Mac
that must serve without anyone logged in is not supported yet; set the Mac to log in automatically
if you need that.

`running-man-worker update`, `update status`, `update rollback` and `running-man-worker remove`
work as on Linux ([Linux guide](./linux-worker.md#update)), without `sudo`; so does
`update --drain`, which asks your server to drain the Mac for the update and resume it. From
0.12.0 the update can also be begun in the dashboard
([Hosts](./hosts.md#update-a-hosts-worker-from-the-dashboard)); nothing about macOS's own
protections is changed or needs changing for it.

The numbered sections below are the same thing by hand.

**By hand, nothing limits a runner's CPUs or memory until you say so.** Without
`resources`, a job sees every CPU of the engine, and a tool that sizes itself
from the CPU count starts that many workers — ten on an engine with ten CPUs,
in every runner at once. Set it once on this Mac, after pairing:

```sh
running-man-worker resources --cpus 4 --memory 8g     # for each runner
running-man-worker resources                          # show what is set: "no CPU limit" means none
```

The one command above proposes and sets both for you. More:
[CPU, memory and processes](#cpu-memory-and-processes).

## Prerequisites

- An Apple Silicon Mac, awake and logged in while it should take work.
- A local Docker-compatible engine with the `docker` command on `PATH` (Docker
  Desktop, OrbStack or Colima), running Linux natively on ARM64.
- A Running Man server with a connected repository
  ([installation](./deploy/standalone.md)).

## 1. Get the worker

Download `running-man-worker` from a
[release](https://github.com/get2knowio/running-man/releases), or build it from a
checkout with [Bun](https://bun.sh/) (this works on any machine):

```sh
bun install --frozen-lockfile
bun run build:worker        # writes dist/running-man-worker
```

Put it on your `PATH`:

```sh
chmod +x running-man-worker
sudo mv running-man-worker /usr/local/bin/
```

The released binary is not signed or notarized, so macOS may refuse to open a
downloaded copy. A copy you build yourself from a checkout was not downloaded.

## 2. Check the Mac

```sh
running-man-worker check
```

Each line shows one check and what was measured. After them come the user the
image runs as, what each runner is given, and what this Mac offers
(`Offers: linux/arm64/docker-container`), which is what it reports to the
server — followed by every kind you turned on here, such as
`linux/arm64/sbx-sandbox` or `macos/arm64/tart-vm`, which is offered held
or not; `status` prints the same line — and the last line is the verdict. It pulls the default runner
image (Running Man's [runner image](./runner-image.md) of the worker's own
version) if it is absent, so the first run takes a while. Do this before your first
start: a start must be claimed within 2 minutes, including any pull.

The first line says which image was checked and whose it is. With no `--image`,
a paired Mac asks its server which image it starts runners from — the one named
in the dashboard, or that server's release default — and checks that one:

```
Image: the server's image: registry.example/team/runner:7
```

Before pairing, when the server does not answer, or with a server too old to
say, it checks the default built into the worker and says so
(`Image: this worker's built-in default: … (this host is not paired; the server
may start runners from another)`). `--image <ref>` always wins. `check --json`
names both as `checkedImage` (`ref`, and `source`: `option`, `server` or
`default`, with a `reason` for the last).

## 3. Pair

In the dashboard choose **Pair a runner host** — you may give the host a name
and a label there; left empty, it takes the Mac's own name and a free label —
then paste the command it shows:

```sh
running-man-worker pair        # asks for the code; it is not shown as you paste it
```

The code works once and expires after 10 minutes. Add `--ca-cert <file>` if your
server uses a private certificate authority. From a script, pipe the code in
instead: `running-man-worker pair --code-stdin < file-with-the-code`.

**The code is never typed after the command.** From 0.8.0
`running-man-worker pair '<code>'` — the form of releases before 0.8.0 — is refused before
anything is sent: an argument can be read by other users of the Mac while the
command runs, and is kept in the shell's history. The worker does not use the
code and does not repeat it; treat that code as exposed and ask the dashboard
for a new command, which makes the old one stop working. A server older than
0.8.0 still shows the old line in its dialog: with a 0.8.0 worker, run
`running-man-worker pair` and paste only the code (the part that begins
`rmpair1.`). The command prints the label this
host's runners carry. A Mac that is already paired with this server is refused,
naming the host it is paired as: unpair that one first.

The host token is kept in your login Keychain (service
`io.get2know.running-man.worker`); the rest of the pairing is in
`~/.config/running-man/worker.json`, readable only by you. If the Keychain cannot
be used, pairing stops without spending the code. To keep the token in that file
instead, pair with `--token-store file`. It is never chosen for you. A token left
in the file by an earlier version moves to the Keychain the next time the worker
runs.

## 4. Run

```sh
running-man-worker run
```

The dashboard shows this host as **in contact**, with what it offers. **Start**
on its card now keeps disposable runners ready on it, each for one job
([capacity](./capacity.md)). Other hosts are not affected by anything done here.

Before starting anything, the worker and the server compare what is really on the
Mac with the server's records ([recovery](./recovery.md)). Containers that are
still wanted are kept and watched again; leftovers are removed.

- **Stop:** press Ctrl-C. Every runner container is removed and reported first,
  including one that is running a job. To let jobs finish, **Drain** first.
- **Status:** `running-man-worker status` shows the pairing, where the token is
  kept, the last contact and reconciliation, outcomes still to be sent, the limit,
  the containers present and the service.
- **Limit:** `running-man-worker limit [<1-8>]` sets the most runners this Mac
  runs at once. It is 1 until you raise it, and only this command changes it.
- **Activity:** `running-man-worker activity` prints the CPU and memory this
  Mac would report and how each was measured; it sends nothing. The numbers are
  the whole Mac's, the container engine's Linux VM included
  ([activity.md](./activity.md)). Not yet compared with Activity Monitor on a
  real Mac.
- **Resources and hardening:** `running-man-worker resources` and
  `running-man-worker hardening` set what each runner is given and how it is
  confined ([below](#what-each-runner-is-given)).
- **Clean up:** `running-man-worker cleanup [--yes]` lists every container and
  network carrying Running Man's label and, after asking, removes them. It needs no
  server. Stop the worker first.
- **Unpair:** choose **Unpair** on this host's card (this revokes its credential),
  then `running-man-worker unpair` on the Mac (this deletes the local files and
  the Keychain item).

## What each runner is given

> **Not yet run on a real engine.** The flags below, and that GitHub's runner
> image works under them, were checked against Docker's documentation and the
> Actions runner's source (`run.sh`, `run-helper.sh.template`, the image's
> Dockerfile, and how the listener reads `ACTIONS_RUNNER_INPUT_JITCONFIG`), and
> the worker was tested against a simulated engine. Start one runner and one job
> on your Mac before relying on it.

Both are decided on the Mac, like the limit, and only there. The dashboard shows
them on the host card and cannot change them. A change applies to runners
started afterwards; one that is already running keeps what it was started with.
A running worker picks a change up by itself.

### Hardening (on by default)

From 0.5.1 every runner container is started with:

- `--security-opt no-new-privileges`: no program in the container can gain
  privileges it was not started with. Set-uid programs run, but as the user who
  ran them.
- `--cap-drop ALL`: the container has no Linux capabilities, not even root's
  usual ones.
- `--pids-limit 4096`: at most that many processes and threads.

**This changes what jobs can do.** The default image, Running Man's
[runner image](./runner-image.md), is GitHub's `ghcr.io/actions/actions-runner`
with a few packages added: it runs as the ordinary user `runner` and ships
`sudo` with no password. With hardening on, `sudo` does not work. So a step
fails if it

- runs `sudo` at all, for example `sudo apt-get install …`;
- installs system packages or writes outside the runner user's own directories
  in any other way that needs root;
- needs a capability: `ping` and other raw sockets, `mount`, changing a file's
  owner, changing the clock, loading kernel modules.

Steps that run as the `runner` user are not affected: checking out, compiling,
running tests, and installing tools into the home directory or the tool cache
(the `setup-*` actions do that).

If your jobs need `sudo`, the better fix is an image that already contains what
they install: [build one on top of the runner image](./runner-image.md#adding-to-it).
Otherwise turn hardening off for this Mac:

```sh
running-man-worker hardening          # show it
running-man-worker hardening off      # runners keep Docker's default capabilities, and sudo works
running-man-worker hardening on
```

Off removes the first two flags only. The process limit stays, and so do the
rest: no mounts, no Docker socket, never `--privileged`.

The worker does not pass `--user`. Which user a runner runs as is the image's
own setting, and the worker reads it from the image (`docker image inspect`,
`Config.User`), never from the image's name. `check` prints it, and `run` writes
it to its log:

```
INFO  Image user: runner (not root)
WARN  Image user: root (the image names no user); hardening takes root's capabilities away. An image with a non-root USER is safer.
```

A root image is a warning, not a refusal. With hardening off it would be root in
the container with Docker's default capabilities.

From 0.6.1 the dashboard shows it too: the host's card says **Runner image
user** under "Per runner", next to "hardened: yes/no", as the worker read it at
its latest check ("runner (not root)", or "root (the image names no user)" with
what hardening means for it). It is sent with the image check the worker makes
anyway, from the same `docker image inspect`: no extra container, no extra
command. A worker before 0.6.1 does not send it, and the card says "not
reported".

### The runner's home directory

GitHub's runner image leaves the runner's home, `/home/runner`, writable by
everyone (its Dockerfile runs `chmod 777 /home/runner`). The Actions work and
temp folders are below it, and so is `~/.cache`. Some tools refuse to keep a
cache below a directory that others may write to — jsii, used by the AWS CDK's
Python bindings, stops with "other users may be able to modify it … has a parent
directory /home/runner that is writable by group or others (mode 0777)" — so a
job that passes on a hosted runner failed here.

The worker starts every runner container with a small fixed script that, before
the runner program, takes that write permission away from group and others
(`chmod go-w`: `0777` becomes `0755`) and then starts `/home/runner/run.sh` in
its own place. Reading and entering the directory stay as they were. The image
does not say why it sets `777`; the likely reason is an orchestrator that runs
the container as a user id of its own choosing. Running Man runs the image as
the image's own user, who owns that directory, so it is not needed. It needs no
capability and no privilege, so it is the same with hardening on or off, with or
without limits, on a Mac and on Linux. A job step that wants the old mode can
still run `chmod 777 "$HOME"`.

An image whose user does not own its home cannot change it. Its runner is
started all the same, as before; the container writes one line on its standard
error, and when the runner has ended the worker's log says
`Note: in the container of <name>, /home/runner was writable by group or others
and could not be changed`. A home that is already closed is left alone.

This was run on a real engine (Docker 29 on Linux x64, GitHub's image with
runner 2.339.1) with a stand-in for the runner program: `777` before, `755`
after under `--cap-drop ALL --security-opt no-new-privileges`, and `sudo` still
working with hardening off. It has not been run with a real job.

### CPU, memory and processes

Nothing is limited until you say so — and until then a job sees every CPU of
the engine:

```sh
running-man-worker resources                          # show them
running-man-worker resources --cpus 4 --memory 8g     # for each runner
running-man-worker resources --pids 8192
running-man-worker resources --clear                  # no CPU or memory limit, 4096 processes
running-man-worker resources --cpu-hints off          # see "Jobs that count CPUs" below
```

- `--cpus <n>`: whole CPUs. Each runner is started with `--cpus <n>` and
  `--cpuset-cpus` naming CPUs that are its own. Every runner at once holds one
  **slot**: slot 0 has CPUs `0` to `n-1`, slot 1 the next `n`, and so on, so two
  runners never share a CPU. With 4 CPUs each and a limit of 2, they are `0-3`
  and `4-7`.
- `--memory <size>`: `8g`, `512m`, at least `6m`. Each runner is started with
  `--memory` and an equal `--memory-swap`, so it has no swap on top. A job that
  needs more is killed by the kernel inside its own container. The job is not
  told the limit: [jobs that size themselves from memory](./operator-guide.md#jobs-that-size-themselves-from-memory).
- `--pids <n>`: from 64 to 4194304. It cannot be turned off.

Each value can be set by itself; the others stay as they were.

**What the engine has is asked of the engine** (`docker info`: `NCPU` and
`MemTotal`), which on a Mac is the engine's virtual machine, not the Mac. A
setting is refused, with the numbers, when

- one runner would be given more CPUs or more memory than the engine has;
- the limit times the CPUs is more than the engine has: three runners of 4 CPUs
  need 12. `limit <n>` is refused for the same reason.

Memory that only adds up to more than the engine has is allowed with a note: a
memory limit is a ceiling, and each runner still stays within its own.

The same is asked again before every start, because the engine can be given less
later. A runner that cannot be given what was set is not started: the worker
declines it before it asks the server for the runner's registration, so GitHub
is not asked for one, and the dashboard shows why (`runner_limits: …`; a server
before 0.5.1 shows `local_limit` instead, and the reason is in the worker's
log). The server waits longer after each such attempt, and after ten in a row
it holds this host's offering until you press Retry now; other hosts go on. If the engine is not running when
you set a value, it is stored with a note and checked at the next start.

The slot is written on the container as the label `running-man.slot`. When a
slot is chosen the worker reads the labels of the runner containers the engine
lists, so a worker that restarts and finds its containers still running gives
the next runner CPUs that none of them holds. A slot is free again when its
container is gone.

A change of `--cpus` while runners are up applies to the next runner only; the
ones running keep the CPUs they were started with. From 0.6.1 the next runner
still gets CPUs of its own: with a CPU limit set, the worker asks the engine
which CPUs each runner container here is really pinned to
(`docker inspect`, `HostConfig.CpusetCpus`) and takes the lowest slot, counted
in the new size, whose CPUs nobody holds. After `--cpus 2` is raised to 4 with a
runner still on CPUs `2-3`, the next one is not given `0-3` but `8-11`. If the
only such CPUs are past what the engine has, that start is declined like any
other that does not fit, and goes through once the older runners have ended.
A container the engine does not answer for is taken to hold its slot's CPUs in
the present size.

The values are stored in `~/.config/running-man/resources.json`, readable only
by you. If that file cannot be read, or names anything other than these
values, no runner is started until it is set again or deleted: a limit that
cannot be read is not taken for no limit. `status` and `check` on the Mac say
so, each start is declined with that reason, and the host card says that the
worker cannot read its setting.

`status` and `check` print the current values, and with a CPU limit whether
[CPU hints](#jobs-that-count-cpus) are given:

```
Per runner: 4 CPUs, 8 GiB, no swap, 4096 processes; hardened: yes
CPU hints: on (4)
```

`check` also fails (exit code 3) when the engine cannot carry them.

**A host with no CPU limit or no memory limit says so.** With a limit of more
than one runner at once it is a warning — one job can take the CPUs or the
memory the others and the machine need, and CPU hints do nothing without a CPU
limit — with the command that sets what is missing:

```
WARN  Per-runner limits: Runners have no CPU limit and no memory limit: with up to 2 at once, one job can take the CPUs and the memory the others and the machine need. CPU hints do nothing without a CPU limit. Set it with `running-man-worker resources --cpus <n> --memory <size>`.
```

`status` and `resources` print the same sentence after `Warning:`, and the
host's card shows it. With one runner at a time it is a `NOTE` (`Note:`), and
the card says nothing more than the values. It never fails a check and is not
counted as a host that needs a look. `check --json` carries it as
`limitsWarning`: `code` (always `runner_limit_absent`), `level` (`warning` or
`note`), `missing` (`cpus`, `memory` or both) and `message`; `null` when both
limits are set.

**One sum of what every kind of runner reserves.** `resources` with nothing to
set ends with one table: per kind its maximum, CPUs and memory for each, and
the memory all of that kind can hold together, then the total against what the
machine has:

```
Kind               Maximum  CPUs each  Memory each  Memory together
container runners  2        2          8 GiB        16 GiB
engine runners     3        2          4 GiB        12 GiB
macOS guests       1        4          8 GiB        8 GiB
Total                       14 in all               36 GiB
Host: 12 CPUs, 48 GiB
```

- Container runners: their memory limit times the host's limit, and never more
  than the container engine has. With no memory limit they count as all of the
  engine's memory where the engine has less than the machine (its own virtual
  machine, as on a Mac); where the engine is the machine (Linux), nothing
  bounds them, the row says `no bound`, and they are left out of the total —
  which is said under the table.
- Engine runners and macOS guests appear once turned on, with their own
  maximum (`limit --offering`). A guest's size is the configured memory of the
  image guests are cloned from, read with `tart get <image> --format json`; it
  is not read while guests are off (maximum 0) or not acknowledged.
- When the total is more than three quarters of the machine's memory, `check`
  prints `WARN  Reserved together: …` naming each kind with its share, and
  `resources` and `status` print it after `Warning:`. It is a warning, never a
  refusal: each kind still checks its own share before it starts anything.
- `check` and `status` print the sum in one line (`Reserved together: 36 GiB of
  the host's 48 GiB`) only where there is more than one kind, or a warning.
- The worker sends the same rows with its engine report, and the host's card
  shows the line and the warning (from a worker that reports it, to a server
  that knows it; either one being older shows nothing). `check --json` has
  them as `reserved`.

### Jobs that count CPUs

A CPU limit changes what a job may **use**, not what the system says it **has**.

- Changed: the CPUs the job's processes may run on (their affinity) and its
  share of CPU time. `nproc` says the limit, and so does everything that counts
  from affinity: Go, Rust's standard library (and so rayon and `uv`), GCC's
  OpenMP, OpenBLAS, numba, joblib, Node's `os.availableParallelism()` (and so
  Jest), Python's `os.sched_getaffinity` and, from 3.13,
  `os.process_cpu_count()`.
- Not changed: `/proc/cpuinfo`, `getconf _NPROCESSORS_ONLN`, Python's
  `os.cpu_count()`, `psutil.cpu_count()`, Node's `os.cpus().length`. They count
  every CPU of the container engine. A tool that sizes itself from those starts
  more workers than the runner has CPUs — or memory — for.

Measured on a real engine with 4 CPUs and a runner started as above with
`--cpus 2 --cpuset-cpus 0-1`: `nproc` 2, `os.cpu_count()` 4,
`psutil.cpu_count()` 4; `pytest -n auto` with psutil installed started 4
workers, without psutil 2.

**CPU hints.** So, to a runner with a CPU limit, the worker gives the number of
CPUs in a short, fixed list of variables that tools read as their default
number of workers:

| Variable | Read by | What it does |
|----------|---------|--------------|
| `PYTEST_XDIST_AUTO_NUM_WORKERS` | pytest-xdist | `pytest -n auto` (and `-n logical`) starts that many workers, whether or not psutil is installed. `-n 4` is not affected |
| `PYTHON_CPU_COUNT` | Python 3.13 and later | `os.cpu_count()`, `os.process_cpu_count()` and `multiprocessing.cpu_count()` return that number, so `multiprocessing.Pool()`, `concurrent.futures` and everything else that sizes itself from them count the runner's CPUs. `-X cpu_count=<n>` on a job's own command line still wins |

In the same measurement, with the hint: `pytest -n auto` with psutil started 2.
(`PYTHON_CPU_COUNT` was added later and has not been measured on a runner: what
it does is read from CPython's documentation and source — `Doc/using/cmdline.rst`
and `Python/initconfig.c`, `config_init_cpu_count`, of 3.13.)

`PYTHON_CPU_COUNT` is the one variable here that is more than a default number
of workers: it changes what `os.cpu_count()` answers to **every** Python program
in the job, including one that prints it. It is on the list by the owner's
decision, because that answer is the one a CPU-limited runner should give. A
Python before 3.13 does not know the variable: it ignores it, `os.cpu_count()`
still counts every CPU of the engine there, and such a job sizes itself from
`len(os.sched_getaffinity(0))` or from `nproc`, as below.

- The value is the runner's CPU limit. A runner with no CPU limit is given
  nothing, and is started exactly as before.
- It is in the runner's environment, which every step of a job inherits. **A
  workflow's own `env:` wins**: a job that sets the variable itself, at any
  level, gets its own value. A job that runs in a `container:` of its own does
  not inherit it (and needs a container engine, which these runners do not
  have).
- On by default wherever a CPU limit is set. To turn it off, or on again, on
  this Mac:

  ```sh
  running-man-worker resources --cpu-hints off
  running-man-worker resources --cpu-hints on
  ```

  It applies to runners started from then on, and survives `--clear`.
  `resources`, `status` and `check` say `CPU hints: on (4)` or `off`, and so
  does the host's card (from a worker that reports it, to a server that knows
  it; either one being older shows nothing, and changes nothing else).
- While it is off, `resources.json` holds `"cpuHints": false`. A worker from
  before this release does not know that name and starts nothing until it is
  gone: turn hints on again before going back to one.

The list is short on purpose. A variable is on it only if all it means is "how
many workers when none was asked for", its tool reads it as a default, and the
tool would otherwise count the system's CPUs. Left out, and why:

- Already right, because their tools count from affinity (read in each
  tool's source): `GOMAXPROCS`, `RAYON_NUM_THREADS`, `OMP_NUM_THREADS`,
  `OPENBLAS_NUM_THREADS`, `NUMBA_NUM_THREADS`, `UV_CONCURRENT_BUILDS`,
  `UV_CONCURRENT_INSTALLS`, `LOKY_MAX_CPU_COUNT`, and Jest, which has no
  variable.
- Would change a job that asked for nothing: `MAKEFLAGS` and
  `CMAKE_BUILD_PARALLEL_LEVEL` make a serial `make` or `cmake --build`
  parallel; `VITEST_MAX_WORKERS` overrides what the project configured;
  `UV_THREADPOOL_SIZE` is not a CPU count at all.
- Already right, read in each tool's source since the list was first made:

  | Variable | Where its tool reads it | Without it |
  |----------|-------------------------|------------|
  | `CARGO_BUILD_JOBS` | cargo `src/cargo/core/compiler/build_config.rs`, `BuildConfig::new` (as `build.jobs`) | `default_parallelism()`, which is Rust's `std::thread::available_parallelism`: affinity, and the cgroup quota (`library/std/src/sys/thread/unix.rs`). It would also override a project's own `build.jobs` in `.cargo/config.toml`: cargo's reference says environment variables take precedence over configuration files |
  | `POLARS_MAX_THREADS` | polars `crates/polars-core/src/lib.rs`, the `POOL` thread pool (1.0.0) | `std::thread::available_parallelism()`: the same |
  | `TF_NUM_INTRAOP_THREADS`, `TF_NUM_INTEROP_THREADS` | TensorFlow `tensorflow/core/common_runtime/process_util.cc` (`NumIntraOpThreadsFromEnvironment`, `NumInterOpThreadsFromEnvironment`) and `local_device.cc` | `port::MaxParallelism()`, which is `NumSchedulableCPUs()`: `sched_getaffinity` (`tsl/platform/default/port.cc`) |

- Could not be verified, so not added: `MKL_NUM_THREADS`. Intel's MKL is not
  published as source, so what it counts without the variable cannot be read.
  Playwright counts the system's CPUs and has no such variable.

**For a tool that is not on the list**, say it in the workflow. `nproc` is the
runner's CPUs here and on a GitHub-hosted runner alike:

```yaml
- run: make -j"$(nproc)"
- run: npx playwright test --workers="$(nproc)"
- run: echo "PYTHON_CPU_COUNT=$(nproc)" >> "$GITHUB_ENV"   # Python 3.13+: os.cpu_count() for the steps after
```

Memory has the same gap and no hint: a tool that reads total memory from
`/proc/meminfo` sees the engine's, not the runner's `--memory`. The JVM reads
the container's limit; not every tool does. Give such a tool its limit in the
workflow (for Node, `NODE_OPTIONS=--max-old-space-size=<MiB>`).

## Jobs that need a container engine

The runners above are containers without access to a container engine, and stay that way: the
worker never mounts the Mac's Docker socket into a runner and never starts a privileged one. A Mac
can also offer **engine runners**, a second kind in which each job gets a virtual machine of its
own with an engine inside (Docker's `sbx`). It is off until you turn it on with
`running-man-worker engine sbx enable`, has a maximum of its own that starts at 0
(`running-man-worker limit --offering linux/arm64/sbx-sandbox <n>`), and is held while SSH agent
forwarding is on in `sbx`, among other checks. Docker's terms apply to it: accepted for now; not
for commercial or multi-tenant use until re-read. It has not been validated live. Read
[engine-runners.md](./engine-runners.md) before turning it on. Which kind a job that builds
container images needs, on a Mac and on a Linux host:
[the table in the operator guide](./operator-guide.md#jobs-that-need-a-container-engine).

## Replacing an existing self-hosted runner: reuse its label

If your workflows already target a self-hosted runner by a label of its own,
you do not have to change them. In the dashboard, on the host's card, choose
**Rename or relabel** (drain the host first) and give it that label, in one of
two ways:

- as the host's own **label**, when this one host replaces the old runner; or
- as an **extra label**, when several hosts should serve it — a Mac and a Linux
  server both taking the jobs of `[self-hosted, team-ci]`. Give each of them the
  same extra label. See
  [extra labels](./hosts.md#extra-labels-several-hosts-under-one-label),
  including what it means when the hosts differ in architecture.

Every runner Running Man starts on this Mac is registered with `self-hosted`,
`linux`, `ARM64`, `docker-container`, the host's own label and its extra
labels, so a job that asks for the old label, alone or together with any of the
others, is picked up.

- Take the old runner offline or remove its registration first. While both are
  registered with the same label, GitHub gives a job to either.
- Workflows that ask only for `self-hosted`, `linux` and `ARM64` are picked up
  whatever the deployment label is. Those three cannot be the deployment label.
- A host has one own label and up to eight extra labels. Workflows that ask for
  several custom labels at once are served when the host has all of them.
- If the old runner was started by hand with `--security-opt
  no-new-privileges`, `--cap-drop ALL`, a process limit, a CPU set and a memory
  limit, the two commands above give the same here: hardening is on by default,
  and `resources --cpus <n> --memory <size>` sets the rest.
- A locally built runner image that is not published anywhere works: the worker
  pulls an image only when it is absent, or present for another platform.
- The image must hold the Actions runner at `/home/runner`, as GitHub's own
  image does, and a `/bin/sh`. The worker starts `/bin/sh` as the entrypoint
  with a fixed script that ends in `exec /home/runner/run.sh`
  ([the runner's home directory](#the-runners-home-directory)), and
  passes the one-job configuration in the container's environment, so an
  entrypoint the image defines for itself is not run, and whatever it set up
  (an environment variable, for instance) has to come from the image or the
  workflow instead.
- The setup actions' caches are compressed with `zstd` when the runner has it.
  GitHub's own runner image does not have `zstd` (looked for in the image of
  2.339.1, and not there), so caches saved elsewhere may not be found, and with
  hardening on a job cannot install it. Running Man's
  [runner image](./runner-image.md), the default, includes it.

## Run as a login service

```sh
running-man-worker service install     # from a terminal where `docker` works
running-man-worker service status
running-man-worker service logs -n 50
running-man-worker service stop        # removes its runners first
running-man-worker service start
running-man-worker service uninstall   # also deletes its logs; keeps the pairing
```

This is a per-user LaunchAgent: no administrator rights. It starts at login, is
restarted after a crash, and records the directory `docker` was found in, so
install it again if that moves. If it cannot do anything (not paired, or the
credential is refused) it stops and `service status` says why. The log is
`~/Library/Logs/running-man/worker.log`. It does not keep the Mac awake.

### Keep a serving Mac awake

**What sleep does to a job is unmeasured.** No sleep test was run for macOS guests
or for engine runners, and by the owner's choice (2026-12-31) none will be. For
container runners, what Running Man does after a wake is described in
[recovery](./recovery.md) — a job that slept too long is shown as interrupted
and is never run again — and that too has not been observed on a real Mac. So
do not rely on a job coming through a sleep: **keep a Mac awake while it
serves.**

Running Man does not change the Mac's sleep or power settings and holds no
sleep assertion. Keeping it awake is yours to do, with the Mac's own means: its
energy settings, or `caffeinate -is` in a terminal for as long as it should
serve ([operator guide](./operator-guide.md#7-sleep-and-what-it-does-to-a-job)).
Neither needs administrator rights, and nothing here asks you to turn off or
weaken a protection of macOS.

### macOS asks whether the worker may use the local network

This applies when the server is **on your local network** (an address such as
`192.168.x.x` or a `.local` name), not when it is reached over the internet.

Reported by the operator: installed as a login service, the worker could not
reach a server on the LAN. Every request failed with `EHOSTUNREACH` ("no route
to host") in `running-man-worker service logs`, and the dashboard showed the Mac
as out of contact, while the very same `running-man-worker run` in a terminal
worked. The cause was macOS's **Local Network** privacy permission: macOS asks
once, per program, whether it may connect to devices on the local network, and
refuses the connections until the answer is Allow. A command typed in a terminal
is covered by the permission of the terminal program, which is why it worked
there; the login service is asked for itself.

What to expect, and what to do:

- After `service install`, macOS shows a prompt that a program would like to
  find and connect to devices on your local network. Choose **Allow**. The
  prompt appears on the Mac's own screen, so look there if you installed the
  service over SSH.
- **The program is named `a.out` in that prompt** and in System Settings, not
  `running-man-worker`. That is the worker: the released binary carries the
  placeholder identifier `a.out` in its ad-hoc signature, which is what macOS
  shows. (Measured on the binary itself; the build tool writes it and has no
  option to name it.)
- If the prompt was dismissed or answered with Don't Allow, turn it on under
  **System Settings → Privacy & Security → Local Network**, for the entry
  `a.out`, then `running-man-worker service stop` and `service start`.
- Replacing the binary with a new release can make macOS ask again.

This is the one permission the worker needs for this, for itself alone. Leave
macOS's protections as they are otherwise: nothing has to be turned off, and no
other program needs the permission on the worker's behalf.

## macOS jobs on the same Mac

An Apple Silicon Mac can also run macOS jobs, each in a virtual machine of its
own, beside its Linux containers. It is off until you turn it on, needs Tart
and Softnet installed by you, and is for your own development and testing
only: read [macos-jobs.md](./macos-jobs.md) first. In short:
`running-man-worker macos enable`, then `macos enable --acknowledge-own-use`,
`limit --offering macos/arm64/tart-vm 1`, restart the worker, and
`macos status --probe`. Not yet run on a real Mac.

## What it does with Docker

Only `context inspect`, `info`, `image inspect`, `pull --platform linux/arm64`,
`run`, `ps` and `rm -f`, plus six more:

- `network create` and `network rm`: one network per runner. Whether that keeps
  concurrent job containers from reaching each other depends on the engine,
  which is why it is measured (below);
- `network ls`: to find networks left over from an earlier run;
- `top`: to see whether a job is executing before removing an idle runner;
- `wait`: to watch a container again after the worker restarts;
- `inspect`: to read the address of the isolation probe's own container, and,
  with a CPU limit set, which CPUs each runner container is pinned to.

### The isolation probe

With every check (`running-man-worker check`, and the checks `run` makes after
it starts, wakes or reconnects) the worker measures whether two runners could
reach each other. It creates two networks named `rm-probe-…`, starts one idle
container from the verified runner image on the first (it ends by itself after a
minute), and tries a TCP connection to it for three seconds, once from the same
network and once from the other. A connection or a "connection refused" means
reachable; no answer means kept apart. Everything it made is removed again, by
id, also when the probe fails. Probe containers and networks carry the label
`running-man.probe`, never the runner label: they are not runners, hold no
slot and are never reported as one. Whatever a probe that was cut short leaves
behind is removed by the next probe (after five minutes) and by
`running-man-worker cleanup`. The probe mounts nothing, is not privileged and
is given no credential.

From 0.6.1 the probe's three containers are started as a hardened runner is:
`--security-opt no-new-privileges --cap-drop ALL`, and `--pids-limit 64`. That
holds whatever `hardening` is set to, which is about what jobs may do: these
containers run one shell that sleeps or opens one TCP connection, and need
neither a capability nor a privilege for it.

The short container that reads the runner program's header during verification
is given `--pids-limit 64 --security-opt no-new-privileges` and keeps its
capabilities. It reads a file as the image's user, and whether a host launches
at all depends on it: in an image that runs as root and keeps the runner program
in a directory only its owner may enter, root reads it by a capability, and with
`--cap-drop ALL` the check would fail for an image that verified before. It has
no network and no mount.

`check` prints the result as `INFO`, `WARN` or `NOTE`, never as `FAIL`, and its
exit code does not depend on it. `status` shows the latest result and when it
was measured. `limit <n>` with `n` above 1 prints a warning when the latest
result is "not isolated", and a note when there is none or it could not be
measured; the limit is set either way. See
[capacity.md](capacity.md#can-runners-reach-each-other).

A runner is started with exactly this, and nothing else. The second line is
there unless hardening is off, and the third and fourth only when set. The
second `-e` is there only with a CPU limit and
[CPU hints](#jobs-that-count-cpus) on; like the first it names a variable, and
the value (the number of CPUs) is in the environment of the `docker` command,
never on its command line:

```
docker run --rm --name <name> --platform linux/arm64
  --label running-man.runner=<id> --label running-man.host=<host> --label running-man.slot=<slot>
  --network rm-<id> --pids-limit 4096
  --security-opt no-new-privileges --cap-drop ALL
  --cpus 4 --cpuset-cpus 0-3
  --memory 8589934592 --memory-swap 8589934592
  --entrypoint /bin/sh
  -e ACTIONS_RUNNER_INPUT_JITCONFIG -e PYTEST_XDIST_AUTO_NUM_WORKERS -e PYTHON_CPU_COUNT <image id>
  -c '<fixed script>' /home/runner
```

The fixed script is the same bytes for every runner and holds nothing of the
server or the job; the home is its one argument:

```sh
case $(ls -ld "$0/." 2>/dev/null) in ?????w*|????????w*) chmod go-w "$0" 2>/dev/null; case $(ls -ld "$0/." 2>/dev/null) in ?????w*|????????w*) echo "running-man: home-writable: $0 is writable by group or others and could not be changed" >&2;; esac;; esac; exec "$0/run.sh"
```

It closes [the runner's home directory](#the-runners-home-directory) to group
and others if it is open, and then becomes the runner's own script (`exec`), so
that script is the container's first process, as when it was the entrypoint
itself. The image already had to have a `/bin/sh`: the check of the runner
program runs there.

No host paths or sockets are mounted and nothing is privileged. The runner's
one-job configuration is passed to the container in its
environment, so it is visible to the job and to anyone who can run
`docker inspect` on your Mac while it runs.

Jobs run in a container, hardened or not: use this only for a private repository
whose contributors you trust.


Outside Docker it runs `security -i` (the token goes in on standard input, never
as an argument), `launchctl` and `id -u` for the service, and `uname -s` to
confirm which operating system it is on.

From 0.6.0 the same program is also built for Linux. On a Mac it runs the same
commands and prints the same lines as 0.5.1, plus the `Offers:` line of `check`
and `status` and the label line of `pair`. Hardening and the per-runner limits
are the same on Linux ([Linux worker](./linux-worker.md#what-each-runner-is-given)).
