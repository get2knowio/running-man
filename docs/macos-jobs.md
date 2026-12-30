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

`macos enable` pins the image as it then is. If the image changes afterwards,
the kind is held (`image_changed`) until you run `macos enable` again: an
image is never swapped under a workflow without its owner saying so.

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

The worker reads these settings when it starts, hence the restart. `macos
status --probe` makes a test guest, measures it, removes it, and says what
still holds the kind, each with the command that clears it. It exits 3 while
something holds it.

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
- **Disk.** 20 GB free for each guest allowed; less holds the kind. The worker
  sets `TART_NO_AUTO_PRUNE` on every call: nothing of yours is pruned.

## What holds the kind

No job is given a guest while any of these is true. The card and `macos
status` say which, with the command.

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

**Proved by data.** A refused connection proves little, so the worker does not
rely on one. It listens on the Mac's addresses, starts a test guest with the
block, and has the guest send a random word to each address: the word must
**not** arrive. Then it starts the same test guest once *without* the block (a
test guest only, never a job's) and the word **must** arrive — that control
shows the test can see an arrival at all. If the control does not arrive, the
finding is "not measured" and the kind stays held: not measured is not the
same as safe. The Mac's own firewall can stop the control; the kind then stays
held, and **this page does not tell you to weaken the Mac's security** to
change that. What a guest can reach on the rest of your network is not
measured by this probe.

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

On a Mac with both kinds, `[self-hosted, <host label>]` alone can be given to
a container **or** a guest, because every runner of the host carries the
host's label. Name the kind, as the card shows under "This host only".

## What happens to a job

1. A guest named `running-man-<runner id>` is cloned and started, and must
   **answer** before anything is asked of GitHub: a guest that does not come
   up is deleted and leaves no registration behind. *Reported:* about 30 s to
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
5. A guest that dies mid-job ends its runner at once; GitHub fails such a job
   by itself after about ten minutes (*reported*).

Guests that are not the worker's — yours, or one with a look-alike name — are
never stopped or deleted; they are reported as unrecognised and they count
toward the two.

## Sleep

What sleep does to a guest and its job was **not measured**: the owner did not
want the Mac put to sleep, and nothing here asks you to. Treat a Mac that
sleeps as you do for containers ([operator guide §7](./operator-guide.md)):
keep a Mac that serves jobs awake.

## Not covered

Xcode, signing identities and provisioning; caches kept between jobs; images
built or updated by Running Man; macOS guests on an Intel Mac; more than two
guests; whether two guests can reach each other (not measured); a refresh of
the "cannot reach the Mac" proof on a timer (it is made at each check and
whenever the image changes).
