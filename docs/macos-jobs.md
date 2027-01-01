# macOS jobs: a virtual machine for each job

> **What this may be used for.** macOS guests on a Mac are for the Mac owner's
> **own development and testing only**. The licence under which macOS runs in a
> virtual machine was reported by the Mac's owner as allowing up to two
> additional instances, for development, testing during development, macOS
> Server, or personal non-commercial use, and as not allowing "service bureau,
> time-sharing" or similar use. Serving other parties' jobs is outside this
> feature. That reading is yours to make: Running Man accepts no licence for
> you and does not interpret it. Nothing is started until you have said so on
> the Mac (`running-man-worker macos enable --acknowledge-own-use`).

> **What Softnet's set-up grants.** Every guest runs on Softnet with the Mac
> blocked (`--net-softnet --net-softnet-block=@host`), never on Tart's default
> network. **Softnet itself needs root** to make its network: its own README
> says it needs either the SUID bit set on its program or a passwordless
> `sudo` rule for it, "which effectively gives the binary root privileges"
> (dropped, it says, once it has started), and that it shortens the lease time
> of the Mac's built-in DHCP server to 600 seconds. Whichever of the two it
> is, **you** set it up, as Softnet's README describes, and it is yours to
> judge: Running Man never installs Softnet or Tart, never runs that set-up,
> never uses `sudo` on the Mac and never changes a system setting, and this
> page gives no command for it. Whether to accept this is your decision, taken
> before you turn the kind on.

> **Not yet run on a Mac.** This kind is built and tested against a scripted
> stand-in for `tart`. What a Mac really does is listed, row by row and all
> pending, in
> [the by-hand checklist](../specs/005-macos-jobs/evidence/acceptance-tart-mac.md).
> Figures below that come from the owner's evaluation by hand are marked
> *reported*; none was measured by this project.

An Apple Silicon Mac that already runs Linux jobs in containers can also run
**macOS jobs**: each job gets a macOS virtual machine of its own (a *guest*),
cloned from a local image for that one job and deleted after it. It is a
second kind of runner on the same host, `macos/arm64/tart-vm`, beside the
container kind; [hosts.md](./hosts.md#a-host-with-more-than-one-kind-of-runner)
says how two kinds share one host.

What it is not: Xcode, code signing and caches between jobs are out of scope.
The image is a base macOS image without Xcode.

## What the Mac needs, and who installs it

| What | Who | Note |
| --- | --- | --- |
| An Apple Silicon Mac with the native worker, paired | you | measured by the worker, never read from a name |
| [Tart](https://tart.run) | **you**, as Tart's own documentation says (its README read `brew install openai/tools/tart` on 2026-12-30; what it says now is what counts) | its licence is yours to read. Reported with 2.43.0 |
| Softnet | **you**, as [its README](https://github.com/cirruslabs/softnet) says, including the root rights it needs | see the note above. Its README names macOS 26 or newer. Reported with 0.26.0 |
| A local image named `running-man-macos` | **you** | below |
| Somebody logged in at the Mac | you | a guest is started in the login session |

Running Man installs none of this and offers to install none of it.

## The image

Guests are cloned from one local image, `running-man-macos` (another name:
`macos enable --image <name>`). Prepare it once:

```sh
tart pull --concurrency 16 ghcr.io/cirruslabs/macos-tahoe-base@sha256:<digest>
tart clone ghcr.io/cirruslabs/macos-tahoe-base@sha256:<digest> running-man-macos
```

*Reported:* about 27 GB to pull (26 minutes at `--concurrency 16`), about 33 GB
on disk. Choose an image for the macOS the Mac itself runs, or older.

The image must hold, and the worker measures each of these in a test guest
rather than trusting the image's name:

- macOS on ARM64, native (not translated), running as a virtual machine whose
  hardware identity is not the Mac's;
- Tart's guest agent, so that `tart exec` answers;
- the Actions runner for `osx-arm64` in `~/actions-runner`;
- `sudo -n /sbin/shutdown -h now` working without a password (the guest shuts
  itself down after its job — the base image allows this);
- no folder of the Mac shared into it;
- **a public DNS server set in the image.** With the Mac blocked, a guest
  cannot use the Mac as its resolver. Start the image once, set it, shut down:

  ```sh
  tart run running-man-macos            # in its window, or over `tart exec`:
  networksetup -listallnetworkservices
  networksetup -setdnsservers "<service>" 1.1.1.1 9.9.9.9
  sudo shutdown -h now
  ```

`macos enable` pins the image as it then is, by a fingerprint of its files
(not by its name). **Exactly what goes into the fingerprint:** the SHA-256 of
the image's `config.json` and of its `nvram.bin`; its disk's size and time of
last change; and the SHA-256 of the first and of the last MiB of the disk
(where its partition tables are). The rest of the disk is **not** read: that
would be tens of GB before every guest. So the fingerprint notices an image
that was replaced, cloned anew, started (`tart run running-man-macos` changes
the disk's time) or resized. It does **not** notice a disk whose middle was
changed by something that then set the file's time back; this is not a claim
that the image is byte for byte what you pinned. Cost of one look: four small
programs and 2 MiB read. It is the worker's own fingerprint of the local
image, not the registry's digest of what you pulled.

The fingerprint is measured again at every report, **and again each time a
guest is about to be cloned**: if it differs, nothing is cloned and the kind
is held (`image_changed`) until you pin the image as it is now
(`running-man-worker macos image <its name>`, or `macos enable` again). After
you pin a changed image, the worker tests it afresh (below) before any job
gets a guest: a test of the old image says nothing of the new.

### Looking at the image, and changing it

```sh
running-man-worker macos image                  # which image, pinned as what, and what it is now
running-man-worker check --macos-image <name>   # test another local image; changes nothing
running-man-worker macos image <name>           # make guests from it from now on
```

`macos image` prints the image's name, the fingerprint it was pinned as and
the one it has now, in full. It asks Tart nothing and changes nothing; it
exits 3 when the two differ.

`macos image <name>` records another **local** image, pinned as it is at that
moment. The worker pulls nothing: the image is one you prepared, as above. It
is refused, with nothing changed, when Tart does not list a machine of that
name, when `tart get` does not say that it is macOS, and **while any guest of
this worker exists** — a guest with a runner or a test guest. (To have none
started meanwhile, set the kind to 0 first: `running-man-worker limit
--offering macos/arm64/tart-vm 0`.) The same name pins an image again after
you changed it on purpose. The running worker reads what is recorded at every
look, so it needs no restart; and it gives no job a guest from the new image
until its own test, with a test guest made from that image, has passed. Until
then the kind is held and the card says that the block was not measured.

`check --macos-image <name>` makes the test of `macos status --probe` with
test guests cloned from that other image, and writes nothing to what is
recorded: guests are still made from the image you had. Like every test it
is refused while a guest of this Mac holds a runner, and it needs a free
place among the Mac's two. **To update the image**: prepare the new one under
another name, `check --macos-image <that name>`, and when every gate reads
true, `macos image <that name>`.

*None of these three commands has been run on a Mac by this project yet*:
what they do with Tart's real answers is a row of the by-hand checklist,
pending.

## Turn it on

On the Mac, in your own shell (so that `tart` and `softnet` are found where
you installed them):

```sh
running-man-worker macos enable
```

It shows what the guests may be used for and what Softnet's set-up implies,
finds `tart` and `softnet` on your `PATH` (or takes `--tart <path>` and
`--softnet <path>`), and records their absolute paths, the image and its
fingerprint, and **where Tart keeps its machines**: your shell's `TART_HOME`
if it is set, else `~/.tart`. Nothing is searched for later: the service does
not have your shell's environment, so the worker calls the recorded `tart`
with an environment of its own making and nothing else — the recorded Softnet
directory and the system's directories as `PATH`, the recorded `TART_HOME`,
`TART_NO_AUTO_PRUNE`, and whose account it is (`HOME`, `USER`, `LOGNAME`,
`TMPDIR`). The directory the image is fingerprinted in is therefore the one
Tart clones from. If you move Tart's home, run `macos enable` again.

To do this, `macos enable` itself — typed by you, with or without the
acknowledgement — runs `tart --version` and `tart list`, looks whether
`softnet` can be run (it does not run it), and reads the image's files for
the fingerprint. It starts nothing. Then:

```sh
running-man-worker macos enable --acknowledge-own-use     # you have read the first paragraph of this page
running-man-worker limit --offering macos/arm64/tart-vm 1 # 0 until you say; 2 at most
running-man-worker service stop && running-man-worker service start
running-man-worker macos status --probe
```

The worker reads these settings when it starts, hence the restart.

`macos status` measures the Mac's side (Tart, Softnet, the image, memory, free
disk) and says what holds the kind, each with the command that clears it. It
makes **no** test guest, and says so: the test of the block is the running
worker's own, and its result is on the dashboard and in the worker's log.
`macos status --probe` makes such a test now, for you to see: it starts a test
guest three times (below), measures it, removes it, and says which step did
not succeed. It needs a free place among the Mac's two, and it is **refused
(exit 2), with the reason, while a guest of this Mac holds a runner** or
another test is under way: a test guest is never started beside one (below).
Either form exits 3 while something it measured holds the kind. What `--probe`
finds is yours to read; the running worker starts guests only on a test it
made itself.

On the dashboard the Mac's card now has a second kind, "macOS ARM64 in a
virtual machine", with its own number to keep ready, Start, Drain and Resume.
While something holds it, the card says what and which command to run on the
Mac; **Start** there keeps guests ready once nothing does.

To turn it off: drain the kind, then `running-man-worker macos disable`
(refused while a guest of the worker's is still there), and restart the
worker. Tart, Softnet and your image are left as they are.

## At most two, and never more than the Mac has memory for

- **Two guests at most on one Mac.** That is a limit of macOS itself: a third
  fails with "The number of VMs exceeds the system limit" (*reported*). The
  worker's ceiling is the constant 2 and counts every running virtual machine
  on the Mac, yours included; a third is declined before `tart` is asked.
- **The kind's own maximum** is what you set with `limit --offering`, 0 to 2,
  and starts at 0. The host's maximum (`running-man-worker limit <n>`) still
  bounds containers and guests together.
- **Memory.** A guest is placed only if

  ```text
  container engine's limit + configured memory of running guests + this guest + 4 GB reserve ≤ the Mac's memory
  ```

  with *configured* sizes, never what a process happens to use at the moment.
  Worked example with the reported figures — a 36 GB Mac, a container engine
  allowed 23.6 GB, guests of 8 GB: the first guest needs 23.6 + 0 + 8 + 4 =
  35.6 of 36 and is placed; the second would need 43.6 and is declined, with
  that sum as the reason. With the engine's limit lowered to 16 GB, the second
  needs 36 of 36 and is placed. Lower the engine's memory limit, or bound each
  Linux runner (`running-man-worker resources --memory <size>`).
- **Disk.** 20 GB free for each guest allowed, on the volume where Tart keeps
  its machines; less holds the kind, and a single guest is declined below
  20 GB. The Mac's free disk there is measured by the worker and shown on the
  kind's card as a figure of its own, "Free disk on the Mac, where Tart keeps
  guests", with what the guests allowed need. (It is not part of the host's
  Activity figures.) The 20 GB is provisional until the by-hand checklist has
  measured what a job really takes. The worker sets `TART_NO_AUTO_PRUNE` on
  every call: nothing of yours is pruned.

## What holds the kind

No job is given a guest while any of these is true. The card and `macos
status` say which, with the command. What is shown as "Observed" is a fixed
sentence or a measured figure; what Tart itself printed, and any path on the
Mac, stays in the worker's own log on the Mac.

| Held because | Clear it by |
| --- | --- |
| The own-use acknowledgement was not given | `running-man-worker macos enable --acknowledge-own-use` |
| The maximum of this kind is 0 | `running-man-worker limit --offering macos/arm64/tart-vm 1` |
| Tart does not answer at the recorded path | install or repair it yourself, then `running-man-worker macos enable` |
| Softnet is not in the recorded directory | as above; no guest is ever started without it |
| The image is missing, or is not the one that was pinned | prepare it, or pin it as it is: `running-man-worker macos enable` |
| The test **by data** did not show "not reached" for the Mac at the guest's gateway address — or showed "reached" for any way it tries | `running-man-worker macos status --probe` says which step failed |
| *Waiting, not a fault:* the test is due and guests that hold runners are in its way (`test_pending`) | nothing to do: guests without a job are retired, running jobs finish, the test is made, the kind opens again |
| A test guest cannot resolve `github.com`, or cannot reach it | set DNS in the image (above), then `macos enable`; check the Mac's connection |
| Not enough memory, or free disk | the sums above |
| A test guest did not start, did not answer in 90 s, or is not what it should be | `running-man-worker macos status --probe` |
| Another host carries a label kept for a kind of runner (`macOS`, `tart-vm`, `ARM64`, …) | on the dashboard, take the label out of that host's labels; no macOS guest starts on any Mac while one does |

**Tested by data, and what exactly.** A refused connection proves little, so
the worker does not rely on one. One test is three starts of one test guest
(a fresh clone of your image — not the guest a job later runs in):

1. **without** the block — the *control, before*: what the guest sends
   **must** arrive;
2. **with** the block, exactly as a job's guest is started: it must **not**;
3. **without** the block again — the *control, after*: it must arrive again.

In each start the guest tries four things, and each is reported by itself as
*reached*, *not reached* or *not measured*:

| What is tried | How | The line on the card |
| --- | --- | --- |
| **The Mac at the guest's gateway address, TCP over IPv4** | one connection carrying a random word to a port the worker listens on for the length of the script | "TCP to the Mac at the guest's gateway address" |
| The Mac's own IPv4 addresses on its networks (up to 8) | the same, a word for each | "TCP to the Mac's own addresses on its networks" |
| The Mac over IPv6, at the gateway the guest has for IPv6 (if it has one) | the same, to a listener on the Mac's IPv6 address on that link | "IPv6 to the Mac at the guest's gateway" |
| UDP port 53 at the gateway address | one DNS question (`dig`), answered or not | "UDP port 53 at the guest's gateway address" |

The **first line is the one that must read "not reached"** before any guest
is started. It means exactly this and no more: *one TCP connection over IPv4,
from a test guest cloned from the same image, to the Mac at the address the
guest has for its gateway, did not arrive with the block, while the same
connection arrived without it immediately before and after; made up to 60
minutes before the job's guest was started.* It is said only when all of this
is true: both controls arrived; the script in the blocked start ran to its
end, found the program it sends with, and tried the address **after the
guest's own network was shown to work** (github.com answered from it; the
isolating network can still be coming up when the guest first answers, and a
word sent before it is up does not arrive either — so the words are sent
after that, and once more four seconds later); and the worker's listener
could have received a word the whole time (it turned no connection away, and
a word the worker sent itself arrived before and after). Anything else — a
control that did not arrive, a script that failed, a guest whose network
never worked, a listener that cannot tell — is "not measured", and the kind
stays held: not measured is not the same as safe.

**"Reached" on any of the four holds the kind**, whatever the controls did.
"Not measured" on the other three is shown and does not hold it:

- **The Mac's own addresses** read "not measured" on an ordinary Mac, and
  with plain Softnet always will: by its README, Softnet lets a guest send
  only to globally routable addresses and to its gateway, *with or without*
  the block. A private address of the Mac (192.168.…, 10.…) is therefore
  closed in the control starts too — there is no control to compare with, and
  silence that has no control proves nothing. If the Mac has more than 8
  addresses, the line says how many were **not tried**.
- **IPv6** reads "not measured" where the guest has no IPv6 gateway, where
  the worker cannot listen on the Mac's IPv6 address on that link, or where
  no control arrived over it (Softnet's README speaks of IPv4 only).
- **UDP port 53** reads "not measured" where nothing answers there in the
  control either.

What the test does **not** try is listed under [What is not
claimed](#what-is-not-claimed).

- **A test guest is the only guest ever started without the block**, and only
  after you gave the own-use acknowledgement (`macos enable
  --acknowledge-own-use`): before it, no guest of any sort is started. A test
  guest is a fresh clone of your image; it is given no job, no registration
  and nothing of the Mac's, and it is deleted after the test. For the length
  of the two control starts, that clone can reach the Mac as any virtual
  machine on Tart's network could. *Whether this control start is acceptable
  on your Mac is an open question for the Mac's owner; see "Open" below.*
- **A test guest is never started while a guest of this Mac holds a runner,
  and no guest is given a runner while a test guest exists.** A job in one
  guest could otherwise try the test guest (base images commonly have a known
  login) and, through its unblocked start, the Mac. Both are decided and
  recorded in one step, under a lock file beside the worker's record of its
  guests, so that the service and `macos status --probe` cannot both go
  ahead. In practice:
  - while no guest holds a runner, the test is made again every 30 minutes
    (the server asks for a check about every 5);
  - once the last test is **45 minutes** old and guests are still there, the
    kind **closes**: no new guest is started, the server takes back the
    guests that have no job (their registration first, as always), and
    running jobs finish. The card says "Waiting for a test" — this is not a
    fault, and what you asked to keep ready is not changed. As soon as the
    last guest is gone the test is made and the kind opens by itself;
  - if jobs keep the Mac busy past **60 minutes**, the same holds: running
    guests finish, and no new one is started on a test that old;
  - a test takes a few minutes, and the kind is closed for that long;
  - a test guest left by an interrupted test is removed once it is older than
    a whole test can take (23 minutes), and until then keeps the kind
    closed.
- **Each word is used once**, is sent on the standard input of the command in
  the guest (never on a command line), and is compared in constant time.
- **The worker listens only where a word is expected**: on the gateway
  address, on each of the Mac's addresses under test and on its IPv6 address
  on the guest's link — never on every address — on one port the system
  chooses, from just before the script runs to just after. macOS may ask
  whether the worker may accept incoming connections.
- **What a test stands for.** A test is kept in the worker's memory only, and
  counts only for what it was made with: the image's fingerprint, Tart's
  version, the `softnet` program's own SHA-256, where each of them is, and
  the flags guests are started with. If any of these changes, the test is
  made again before another guest starts. It is also made again after the
  Mac woke from sleep, and whenever the Mac's wall clock and its
  only-forward clock disagree by more than a minute about the test's age (the
  Mac slept, or its date was set). After a restart of the worker the kind is
  held until its first test is done. A test needs a free place among the
  Mac's two.
- The Mac's own firewall can stop the controls; the kind then stays held, and
  **this page does not tell you to weaken the Mac's security** to change that.

**Bounds on every `tart` call.** A job with root in its guest can freeze the
guest's agent, and the worker's one loop serves every runner of the Mac,
containers included. So no `tart` call is waited for without a bound, and one
that runs out of time is stopped and counts as *no answer* — "cannot tell",
never "ended" or "idle":

| Call | Bound |
| --- | --- |
| `tart --version` | 10 s |
| `tart list`, `tart get` | 20 s |
| `tart clone` | 180 s |
| `tart run` (its start only; it is not waited for) | 20 s |
| `tart stop` | 45 s |
| `tart delete` | 60 s |
| `tart exec`: is a job running | 15 s |
| `tart exec`: the measurement of a guest | 20 s |
| `tart exec`: the launcher | 60 s |
| `tart exec`: the test script | 150 s |

A guest whose agent did not answer is not asked again for 5 minutes (each
asking would hold the worker for the bound again); meanwhile "is a job
running" is "cannot tell", so the guest is not retired as idle. It can still
be stopped from the dashboard: that is `tart stop`, two listings that agree,
then `tart delete`, and needs no word from the agent. If Tart itself does not
answer, it is not asked again for a minute. These bounds are per call: the
loop is delayed by at most one of them at a time, and is not run in parallel.

## How a workflow asks for it

```yaml
jobs:
  build:
    runs-on: [self-hosted, macOS, ARM64]          # a macOS guest on any of your Macs
    # runs-on: [self-hosted, macOS, ARM64, tart-vm, <host label>]   # on this Mac only
    steps:
      - run: sw_vers && uname -m
```

Every macOS runner carries `self-hosted`, `macOS`, `ARM64`, `tart-vm`, the
host's label and its extra labels. `macos-latest` and the like are GitHub's own
runners' names and are in no label set here: a job that asks for `macos-latest`
goes to GitHub, never to your Mac.

**Name the operating system in every `runs-on`.** GitHub gives a job to any
runner that carries every label the job names, so:

| `runs-on` | can be given to |
| --- | --- |
| `[self-hosted]` | any runner you have: a Linux container or a macOS guest |
| `[self-hosted, ARM64]` | a Linux ARM64 container or a macOS guest |
| `[self-hosted, <host label>]` or `[self-hosted, <extra label>]` | either kind on that Mac |
| `[self-hosted, linux, ARM64]` | Linux containers only |
| `[self-hosted, macOS, ARM64]` | macOS guests only |

A Linux job that lands in a macOS guest fails (or worse, half works), and a
workflow you did not mean for a guest takes one of the Mac's two places. The
card shows the exact line under "This host only". Engine runners
([engine-runners.md](./engine-runners.md)) are different on purpose: they
carry neither `linux` nor the host's labels.

## Two proof workflows

Copy either to `.github/workflows/` on the default branch of the trusted
repository and start it by hand (**Actions → the workflow → Run workflow**).
Both ask for `[self-hosted, macOS, ARM64]`, use no action and are given no
permission. **Neither has been seen to pass on a Mac by this project yet**:
each is a row of
[the by-hand checklist](../specs/005-macos-jobs/evidence/acceptance-tart-mac.md),
pending.

**[`running-man-macos.yml`](./proof-workflow/running-man-macos.yml)** — what
a macOS job runs on. *A pass*: the job is green, and its first step printed
the runner's name, `macOS ARM64`, `Darwin arm64` and the macOS version, and
found `hw.optional.arm64` = 1, `sysctl.proc_translated` = 0 and
`kern.hv_vmm_present` = 1 — native macOS on ARM64, in a virtual machine. The
second step only prints (the user, processors, memory, free disk, the
gateway, how many folders are shared in): read it, nothing judges it. On the
dashboard the runner is a macOS guest of the Mac, and after the job
`tart list` on the Mac no longer shows it.

**[`running-man-macos-isolation.yml`](./proof-workflow/running-man-macos-isolation.yml)**
— from inside a guest, one TCP connection each to the Mac at the guest's
gateway address, to the Mac at its own address on your network, and to
another device on that network. It passes only when **none** connects.

You type the addresses when you start it; none is written in the file, and
none belongs in a commit:

| Input | What |
| --- | --- |
| `mac_address`, `mac_port` | the Mac's own IPv4 address on your network, and a TCP port something listens on there |
| `device_address`, `device_port` | another device on that network, and a TCP port something listens on there |
| `gateway_address` | only if the guest's gateway is not the one the guest itself reports; else leave it empty |

A try that finds nothing listening does not connect either, and proves
nothing. So **before** you start it, see from outside a guest that each
address answers on its port — `nc -z <address> <port>` typed on another
computer on the network (and on the Mac itself, for the Mac's port) — and
use ports that are already open: do not open a service or change the Mac's
firewall for this. If nothing listens on the Mac, that try shows nothing;
say so in what you record.

*A pass*: the step "Control" printed `control: github.com:443 connected`
(the guest has a network at all), and the last step printed three lines
beginning `not reached:` and then `None of the three connected.` *A failure
that matters*: a line beginning `REACHED:`. Set the Mac's macOS guests to 0
(`running-man-worker limit --offering macos/arm64/tart-vm 0`) and report it.
A run that stops at "Control", or says that the gateway address could not be
read, proves nothing either way.

What a pass does **not** show is everything under
[What is not claimed](#what-is-not-claimed): it is one TCP connection to one
port each, over IPv4, from one guest on one day.

## What happens to a job

1. A guest named `running-man-<runner id>` is cloned and started, and must
   **answer** before anything is asked of GitHub: a guest that does not come
   up is deleted and leaves no registration behind, and so is one whose claim
   the server refuses. *Reported:* about 30 s to
   answer, about 40 s from clone to a runner listening.
2. The one-job configuration is written to the **standard input** of one
   command in the guest. It is never part of a command line (the guest's agent
   logs command text), never in a file on the Mac, a log or the dashboard.
3. The runner is detached inside the guest; after its one job the guest shuts
   itself down, and the worker deletes it. How the job ended is what GitHub
   records — a guest's end carries no exit status, and none is made up.
4. **A guest outlives the worker.** It is started in a session of its own, so
   restarting or updating the worker leaves a running job alone: the next
   worker finds the guest by its name, waits for it and removes it once. An
   update or a restart asked for from the dashboard waits while a guest runs,
   as it does for a container. *This is tested with a stand-in and remains to
   be shown with the real worker under launchd* (row C-16 of the checklist).
   If guests die with the worker on your Mac, `macos enable --own-session
   perl` starts them another way; say so in an issue.
5. A guest that dies mid-job ends its runner once `tart list` has shown it
   not running twice, a pause apart; GitHub fails such a job by itself after
   about ten minutes (*reported*). One listing that fails, is empty, or is in
   a shape this release does not know ends nothing and deletes nothing: it is
   "cannot tell", and the worker looks again.

Guests that are not the worker's — yours, or one with a look-alike name — are
never stopped or deleted; they are reported as unrecognised and they count
toward the two. Of its own guests the worker stops only: one the server asks
it to (a drain, a stop); one that was made ready and never got a job (its
start failed, or the server refused its claim); and a test guest, after its
test or left by an interrupted check. A guest's disk is deleted only after
the guest was seen not running twice.

A machine that already has the name a new guest would be given is not the
worker's either: no guest is made (the launch is declined, saying so), and
that machine is not touched.

Every `tart` call of the worker — the running service's and those of `macos
enable` and `macos status` — goes through one function with a short, fixed
list of command shapes, for the recorded image and its own guests' names only
(`running-man-<runner id>`, `running-man-probe-…`); a command that is not one
of them is not run. The system's own programs it uses beside `tart` are named
by absolute path (`/usr/bin/shasum`, `/usr/bin/stat`, `/bin/df`,
`/usr/bin/tail`, `/bin/test`, `/usr/sbin/sysctl`, `/bin/sh` for one fixed
text). A job's
guest is always started with exactly `--no-graphics --no-audio --no-clipboard
--net-softnet --net-softnet-block=@host`: no shared folder, no extra disk, no
bridged network.

## Your own commands beside the running worker

The worker's service and the commands you type are separate programs on one
Mac, and may act at the same moment. What is built for that:

- The record of the worker's guests is changed under a lock file, by
  whichever program changes it. `macos image <name>` and `macos disable`
  look at that record and write under the same lock, so no guest is recorded
  while one of them decides; and a guest the service records the moment
  after is not made — the service reads what you recorded once more before
  it clones anything, and gives the launch up if it changed.
- A removal looks at `tart list` twice before it deletes anything or calls a
  guest gone. If the two listings differ because something else stopped or
  deleted that very guest in between — your command, or `tart` typed by hand
  — it looks again (twice more at most) instead of reporting "cannot tell".
  A guest that is already gone is reported as removed. A listing Tart did not
  answer is never looked past, and nothing is deleted on it.
- A virtual machine that is not in the worker's record is never stopped or
  deleted, whatever it is called.

This was proved with two actors on the stand-in for Tart, not on a Mac.

## Sleep

What sleep does to a guest and its job was **not measured**: the owner did not
want the Mac put to sleep, and nothing here asks you to. Treat a Mac that
sleeps as you do for containers ([operator guide §7](./operator-guide.md)):
keep a Mac that serves jobs awake.

## What is not claimed

The test above is one connection of one kind. None of the following is tested,
and nothing here says a guest cannot do it:

- **Other ports and protocols to the Mac**: only one TCP port the worker
  itself opens, and UDP port 53, are tried at the gateway address. Not tried:
  DHCP (UDP 67), SSH (22), file sharing (445), AirPlay and screen sharing
  ports, mDNS, ICMP, or anything else that listens on the Mac.
- **IPv6**, unless its line reads "not reached".
- **The Mac's own addresses**, unless their line reads "not reached" — which
  with plain Softnet it cannot (above) — and any of its addresses beyond the
  8 one test tries.
- **The Mac by another address**: a public address, a VPN's address, or its
  own address reached back through your router.
- **One guest from another.** With the maximum set to 2, two job guests can
  run at once on Softnet's network, and whether one can reach the other was
  **not measured** — the test never has a second guest of the worker's beside
  its own, by design (above). Softnet's README says a guest may send only to
  public addresses and its gateway; this project has not tested it. If that
  matters for your jobs, keep the maximum at 1.
- **What a guest can reach on your network.** Not measured.
- **That a job's guest behaves as the test guest did.** The test guest is
  another clone of the same image, started with the same flags, up to 60
  minutes earlier.
- **That the image is byte for byte what you pinned** (see the fingerprint).
- The virtual machine boundary itself, `tart`, Softnet, and what is in the
  image.

Each of these is a row of
[the by-hand checklist](../specs/005-macos-jobs/evidence/acceptance-tart-mac.md),
pending.

## Not covered

Xcode, signing identities and provisioning; caches kept between jobs; images
built or updated by Running Man; macOS guests on an Intel Mac; more than two
guests.

## Open

These are not decided, and nothing here pretends they are:

- **The control start without the block.** The test above starts a test guest
  twice without the block. It is built, and happens only after the own-use
  acknowledgement; whether the Mac's owner accepts it is awaited. Without it
  the block cannot be proved by data and the kind would stay held.
- **The licences of what the base image contains** (beyond macOS itself) have
  not been read by this project.
- **A firewall on the Mac that stops the control**: the kind stays held; what
  an owner should do then is not written, because the only known answer
  weakens the Mac.
