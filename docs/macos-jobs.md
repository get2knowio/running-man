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
> network. Softnet's own one-time set-up, which you run with your password, was
> reported to make its program root-owned and setuid (any process of your
> account can then run that one program as root), and running it to set the
> Mac's DHCP lease time to 600 seconds. Running Man never installs Softnet or
> Tart, never runs that set-up, never uses `sudo` on the Mac and never changes
> a system setting. Whether to accept this is your decision, taken before you
> turn the kind on.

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
| [Tart](https://tart.run) | **you** (`brew install openai/tools/tart`) | its licence is yours to read. Reported with 2.43.0 |
| Softnet | **you**; Tart's formula installs it, its set-up is yours to run | see the note above. Reported with 0.26.0 |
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
(not by its name). The fingerprint is measured again at every report, **and
again each time a guest is about to be cloned**: if it differs, nothing is
cloned and the kind is held (`image_changed`) until you run `macos enable`
again. An image is never swapped under a workflow without its owner saying
so. After you pin a changed image, the worker tests it afresh (below) before
any job gets a guest: what was proved of the old image says nothing of the new.

## Turn it on

On the Mac, in your own shell (so that `tart` and `softnet` are found where
you installed them):

```sh
running-man-worker macos enable
```

It shows what the guests may be used for and what Softnet's set-up implies,
finds `tart` and `softnet` on your `PATH` (or takes `--tart <path>` and
`--softnet <path>`), and records their absolute paths, the image and its
fingerprint. Nothing is searched for later: the service does not have your
shell's `PATH`, so the worker calls the recorded `tart` and puts the recorded
Softnet directory on the path of that call. Then:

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
not succeed. It needs a free place among the Mac's two. Either form exits 3
while something it measured holds the kind. What `--probe` finds is yours to
read; the running worker starts guests only on a test it made itself.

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
| It is not proved **by data** that a guest cannot reach the Mac | `running-man-worker macos status --probe` says which step failed |
| A test guest cannot resolve `github.com`, or cannot reach it | set DNS in the image (above), then `macos enable`; check the Mac's connection |
| Not enough memory, or free disk | the sums above |
| A test guest did not start, did not answer in 90 s, or is not what it should be | `running-man-worker macos status --probe` |
| Another host carries a label kept for a kind of runner (`macOS`, `tart-vm`, `ARM64`, …) | on the dashboard, take the label out of that host's labels; no macOS guest starts on any Mac while one does |

**Proved by data.** A refused connection proves little, so the worker does not
rely on one. One test is three starts of one test guest, and the worker
listens on the Mac for all three:

1. **without** the block — the *control, before*: the guest sends a random
   word to the worker, and it **must** arrive;
2. **with** the block, exactly as a job's guest is started: the guest sends
   another word, and it must **not** arrive;
3. **without** the block again — the *control, after*: it must arrive again.

"Not reached" is said only when all of this is true: both controls arrived;
the script in the blocked start ran to its end, found the program it sends
with, and said it tried the address;
the worker's listener could have received a word the whole time (it turned no
connection away, and a word the worker sent itself arrived before and after).
Anything else — a control that did not arrive, a script that failed, a
listener that cannot tell — is "not measured", and the kind stays held: not
measured is not the same as safe. A word that arrives in step 2 holds the kind
as "reached", whatever the controls did.

- **A test guest is the only guest ever started without the block**, and only
  after you gave the own-use acknowledgement (`macos enable
  --acknowledge-own-use`): before it, no guest of any sort is started. A test
  guest is a fresh clone of your image; it is given no job, no registration
  and nothing of the Mac's, and it is deleted after the test. For the length
  of the two control starts, that clone can reach the Mac as any virtual
  machine on Tart's network could. *Whether this control start is acceptable
  on your Mac is an open question for the Mac's owner; see "Open" below.*
- **Each word is used once**, is sent on the standard input of the command in
  the guest (never on a command line), and is compared in constant time.
- **The Mac's other addresses** (its address on your network, for instance)
  are tried the same way and shown as a line of their own. They read "not
  reached" only if their own controls arrived; otherwise "not measured", which
  for these addresses is shown and does **not** hold the kind. A word that
  arrives at one of them under the block does hold it.
- **How old a test may be.** The test is kept in the worker's memory only. It
  is made when the worker first checks the kind after starting, again every
  30 minutes (the server asks for a check about every 5), again within minutes
  while it proved nothing, and again whenever the image is pinned anew. No
  guest is started on a test older than 60 minutes, counted on a clock that
  does not follow changes to the Mac's date. A test needs a free place among
  the Mac's two: while two guests run, none can be made, and once the last one
  is 60 minutes old the kind is held until a place is free. After a restart of
  the worker the kind is held until its first test is done.
- The Mac's own firewall can stop the controls; the kind then stays held, and
  **this page does not tell you to weaken the Mac's security** to change that.
- What a guest can reach on the rest of your network is **not measured** by
  this test, and neither is whether two guests can reach each other.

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

The worker runs `tart` with a short, fixed list of command shapes, for the
recorded image and its own guests' names only (`running-man-<runner id>`,
`running-man-probe-…`); a command that is not one of them is not run. A job's
guest is always started with exactly `--no-graphics --no-audio --no-clipboard
--net-softnet --net-softnet-block=@host`: no shared folder, no extra disk, no
bridged network.

## Sleep

What sleep does to a guest and its job was **not measured**: the owner did not
want the Mac put to sleep, and nothing here asks you to. Treat a Mac that
sleeps as you do for containers ([operator guide §7](./operator-guide.md)):
keep a Mac that serves jobs awake.

## Not covered

Xcode, signing identities and provisioning; caches kept between jobs; images
built or updated by Running Man; macOS guests on an Intel Mac; more than two
guests; whether two guests can reach each other (not measured); what a guest
can reach on your network (not measured).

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
