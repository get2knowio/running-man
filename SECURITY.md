# Security

## Reporting a problem

Please do not put the details of a vulnerability in a public issue. Open an issue that says only that you have a security report and how to reach you, or contact the maintainer through their GitHub profile, and the details can then be shared privately. GitHub private vulnerability reporting is not enabled on this repository at the time of writing.

The maintainer, [@pofallon](https://github.com/pofallon), acknowledges every report within 7 days. Once a report is confirmed, we share a plan for the fix; we do not promise a fix date. We follow a 90-day coordinated-disclosure window.

## Supported versions

**Status: pre-1.0.** The latest release and `main` are supported. Older releases get no backports.

Security fixes ship in a new release on the latest supported line. We do not backport them unless a table here says so.

Running Man has tagged `0.1.x` releases and no `1.0`, which is why it is pre-1.0 rather than pre-release. The `0.2` line replaces the `0.1` design (server-launched runner pools through a Docker socket) with the one described below; `0.1.x` will not receive fixes once `0.2.0` is released.

## Security model

Running Man has two parts: a **server** (one container: dashboard, API, SQLite database) that holds the GitHub credential and decides, and a **worker** (one command-line program) on each runner host, which pairs with the server and runs disposable GitHub Actions runner containers, one job each, with that machine's own Docker. A host is an Apple Silicon Mac or a Linux machine (x86-64 or ARM64); from 0.6.0 there may be up to 16. This release is a pilot for **trusted workflows in one private repository**.

Most of this section was written when the one host was a Mac, and says "the Mac" for it. Everything it says holds for each host on its own; where a Linux host differs, "Several hosts" below says how.

### What Running Man trusts

- **The operator.** Anyone the deployment authenticates as an operator has full control. There is one role.
- **The reverse proxy in front of the server.** Running Man has no login of its own. It trusts an identity header (`FORWARD_AUTH_HEADER`) injected by an authenticating proxy, and refuses every operator route unless `FORWARD_AUTH_ENABLED=true`. The proxy must terminate TLS, strip client-supplied copies of that header, and be the only network path to the app. If the app is reachable directly, anyone can forge the header. Setting `FORWARD_AUTH_SECRET` narrows this: operator requests must then also carry a shared secret that only the proxy knows.
- **The server host and its data directory.** Whoever can read `DATA_DIR` and `APP_SECRET` can recover the GitHub App private key.
- **The paired Mac and its user account.** The worker runs as that user, drives that user's Docker, and stores its host token in that user's login Keychain.
- **GitHub**, and the **runner image** the operator selects. The image's contents run on the Mac.
- **The workflows in the connected repository and everyone who can push to it.** A job is arbitrary code.

### What it protects, and from whom

- **The long-lived GitHub credential, from the Mac, the job and the browser.** The GitHub App private key stays on the server, encrypted at rest. The Mac only ever receives a single-use, one-job runner configuration.
- **Runner launches, from anything that is not the paired Mac.** The worker channel (`/worker/v1/`) is authenticated by the app with a per-host bearer token issued at pairing. Pairing codes are single-use and expire after 10 minutes; a launch ticket is single-use, expires after 2 minutes, and can only be claimed by the paired host. Refused attempts are recorded.
- **Operator actions, from the worker channel.** Operator identity headers are never honoured on `/worker/v1/`, and the worker token grants nothing on operator routes.
- **The "native ARM64" claim, from misconfiguration.** Architecture is measured on the Mac (host, engine, image, runner binary) and re-evaluated by the server. A start that fails verification makes no GitHub registration call.
- **Concurrent runners' files and credentials, from each other, to the extent a container allows.** Each runner has its own container and shares no mounts; none holds another's one-job configuration. Each also has its own network, but whether that keeps them apart **on the network** depends on the Mac's container engine: see "Concurrent runners on the network" below.
- **The Mac owner's share, from the server.** The number of runners at once is limited by a setting on the Mac that no server or dashboard action can change, and the worker enforces it itself. From 0.5.1 the owner can also give each runner whole CPUs of its own (`--cpus` and a `--cpuset-cpus` range that no other runner slot shares), a memory limit with no swap, and a process limit; these too are set on the Mac only, and the worker refuses to start a runner the engine cannot give them to. Nothing is limited until the owner sets it, except processes (4096). Disk is not limited, and none of this protects against a tampered worker. From 0.6.0 this holds for every host, a Mac or a Linux machine: each has its own settings, kept on that machine, and the server only shows what each reports.
- **The Mac, from a repository that stops being private.** A public repository cannot be connected, and every launch checks again. About once a minute the server also checks that the repository is still private and still accessible to the GitHub App; if GitHub says it is not, runners without a job are withdrawn and none is started until a check passes. This leaves a window: a job can still be taken until the change is noticed, up to about a minute, and longer while GitHub does not answer, while it refuses to remove the runner, or while the server is not running. A job that has started is allowed to finish.
- **The server host, from runner workloads.** The server has no access to any container engine, on its own host or on the Mac.
- **The Mac's files and Docker, from the job container, to the extent a container allows.** The job container gets no bind mounts, no Docker socket, no `--privileged`, and neither the host token nor the server URL. From 0.5.1 it is also started with `--security-opt no-new-privileges`, `--cap-drop ALL` and `--pids-limit`, unless the Mac's owner turns the first two off for jobs that need `sudo` (`running-man-worker hardening off`). The worker passes no `--user`: the user is the image's own, read from the image and shown by `check`, with a warning when it is root. The default image runs as the non-root user `runner`. The same flags are used on a Linux host, with the platform the host measured.

### What it does not protect against

- **Untrusted workflows.** Isolation is a container on the Mac's Docker engine. Dropping capabilities and privilege escalation narrows what a job can do inside it; it does not make the container a sandbox, and a kernel or engine flaw is still a way out.
- **A runner image that runs as root, with hardening off.** The job is then root in the container with Docker's default capabilities. `check` and the worker's log say so; nothing refuses it. Do not connect a repository whose contributors you do not trust; public repositories are refused.
- **Concurrent runners on the network, on an engine that routes between its networks.** Some container engines let a container on one user-defined network reach a container on another. On such an engine a job can open connections to whatever another job running at the same time listens on. Running Man does not prevent this and does not limit the number of runners because of it. It **measures** it: with each check the worker starts two throwaway containers on two networks and tries to connect from one to the other. An answer of any kind, a refused connection included, means reachable; only silence means kept apart. The result is shown in the dashboard and by `running-man-worker check` and `status`, and a warning is shown wherever more than one runner is asked for while the result is "can reach each other" (a quieter note while it could not be measured). The decision is the operator's: run one runner at a time, or more than one only for workflows that are trusted not to interfere with each other. The measurement is of the engine as it was at the last check, with the worker's own probe; it is not a guarantee about every protocol or about a later change of engine settings.
- **A malicious or compromised Mac user, or a tampered worker.** The server re-evaluates the facts the worker reports, but it cannot verify that they were measured honestly. A local Docker socket that forwards to a remote engine also looks local.
- **The job reading its own runner credential.** While the runner runs, its one-job configuration is in the container's environment, visible to the job and to `docker inspect` on the Mac. It is useless after that job.
- **A direct network path to the server that bypasses the proxy**, unless `FORWARD_AUTH_SECRET` is set.
- **Denial of service.** The pairing endpoint is reachable without sign-in and has one global rate limit, so flooding it can block pairing.
- **Supply-chain compromise of the runner image or of dependencies.** Images are not pinned by digest by default.

### Several hosts

- **Registration is pairing only.** A host exists because a signed-in operator issued a one-time pairing code (single use, 10 minutes) and that code was redeemed on the machine. There is no open enrolment, no discovery and no shared enrolment secret; without a valid code or a host's own credential, nothing can create a host, add an offering to one, or act on a runner. Each such attempt is refused and recorded as a security event. A machine that is already paired is refused a second pairing, by a hash of its hardware identity.
- **One credential each.** Every host has its own bearer token, issued at its pairing; the server stores only its hash. Revoking or unpairing one host ends that host's token and no other.
- **What a host can do:** report what it measured (its facts, its offerings, its containers), claim a launch that was issued **to it**, and report on **its own** runners. Its reported offerings are checked against its own measured architecture, and an offering of another architecture is refused.
- **What a host cannot do to another:** it cannot claim another host's launch, report on another host's runner (`wrong_host`, recorded), read another host's token, name, label or state (the worker channel returns nothing about other hosts), change any capacity, or pair, unpair or revoke anything. During reconciliation the server tells a host to remove only what matches a record of that host's own runners.
- **What hosts do share:** the repository and the runner image, and therefore GitHub. A compromised host can still run whatever job GitHub hands its runners, and a job on any host is arbitrary code of the same repository. A host whose runners carry labels that another host's also carry may be given jobs meant for either: GitHub chooses among runners that carry every label a job names. Give a host its own label, and name it in the workflows that must run there. Labels are routing, not a security boundary.
- **A host's reports are still its own word.** The server re-evaluates what a worker says it measured; it cannot verify that the measurement was honest. That is unchanged, and now holds per host.
- **A Linux host keeps its token in a file**, `~/.config/running-man/worker.json` (mode `0600`, under `$XDG_CONFIG_HOME` when set): there is no Keychain. Anyone who can read that user's home, or who is root on the machine, can read it. Whoever may use Docker on a Linux machine effectively controls that machine; run the worker as a user of its own.
- **The redacted evidence exports** name hosts `host-1`, `host-2`, … and withhold host names and labels unless asked for (`includeLabels=1`). They keep each host's internal identifier and the runner names, and a runner name contains a short form of its host's name.

None of this has been observed with two real hosts: see the [acceptance report](specs/008-runner-host-pool/evidence/acceptance-report-a.md).

### Activity measurements (0.9.0)

- **What a host reports about itself**: a CPU share, memory used and total, on Linux the free space of the engine's file system, CPU and memory counts. No process, path, name, address or job. See [docs/activity.md](docs/activity.md).
- **The report is untrusted input.** It is bounded in size and count, every number is range-checked, samples are placed by the server's clock, and it is stored only against the host whose credential sent it. A report the server cannot read, or cannot store, never fails the poll: the failure is logged without the report, the worker is answered as usual and drops those samples.
- **A host can misreport itself.** The numbers are shown to operators and used for nothing else: no runner is placed and no decision taken by them.
- **Who can read it**: signed-in operators, who already see every runner. It shows when a machine was busy, not what ran.

None of this has been observed on a real fleet: see the [validation evidence](specs/012-activity-graphs/evidence/README.md).

### Several repositories and accounts (0.7.0)

- **Each account's App is its own credential.** Every GitHub App has its own private key, sealed as the first one is. Adding an App touches no other; removing one erases its key here. A token is issued for one installation and used only for requests about that installation's repositories.
- **An installation is acted on only after an operator accepted it as theirs** and chose repositories of it. Anyone can install a public App; that gives them nothing here.
- **Only private repositories are served.** A public repository cannot be chosen, and a served one that becomes public is stopped. There is no override in this release.
- **For an organization, the runner group is the boundary.** Runners register with the organization in a group Running Man creates: selected repositories only, public repositories not allowed. A job of any other repository of that organization must not reach them. Running Man reads the group back before each registration (a reading under ten seconds old is reused) and every minute; a change made in GitHub stops registration and withdraws idle runners until an operator puts the group back. Between two readings (at most a minute) a widened group can let another repository's job onto an idle runner: whoever can edit the organization's runner groups can run code on your hosts, as whoever can push to a served repository can. Deleting the group is such a change too: GitHub's documentation says the runners of a removed group return to the organization's default group, which more repositories may use, until Running Man withdraws them at its next reading.
- **A group is created, and repositories are moved into one, only on an operator's request (0.8.2).** An organization that was served repository by repository, because the permission was missing or its plan refused a group, is not moved when the permission appears: Running Man only reads GitHub's list of its installations (every ten minutes, and when Settings is opened) and offers the move on the row. The move creates the group restricted to exactly that organization's served private repositories, public ones not allowed, and reads it back before any registration, as for every group. The repository the cloud switch is kept in may be a member; it is checked as any member is, and a group that holds it is stopped by a change made in GitHub like any other. Idle repository-level runners are withdrawn and replaced by runners of the group; a busy runner finishes its job where it is registered. While both kinds exist, each can take only what it could before: a repository-level runner jobs of its repository, a runner of the group jobs of the group's repositories. That repository, if it becomes public or leaves the App's reach while in a group, is taken out of the group, as any member is, and is then a row of its own for which nothing is registered. Going back to 0.8.1 with that repository in a group weakens one thing: 0.8.1 stops registering into a group that was changed in GitHub but, while nothing else is served, leaves the idle runners already registered in it (see the upgrade notes of the operator guide).
- **The permission this needs:** organization "Self-hosted runners: Read and write". It lets the App register and remove any self-hosted runner of the organization and edit its runner groups. Running Man uses it for its own group and its own runners. Repository "Administration: Read and write" is still requested, because repository-level targets need it; narrowing it for organization-only Apps is recorded as later work.
- **Hosts are shared between accounts.** A host runs jobs of every served repository, one disposable container each. The isolation between two jobs is the container's, as before; do not serve repositories of parties that must not trust each other.

None of this has been observed against GitHub: see the [acceptance report](specs/010-several-repositories/evidence/acceptance-report-a.md). That a runner in a restricted group is offered only its repositories' jobs is the fact the model rests on, and it is unverified.

### Engine runners

An engine runner (the offering `linux/arm64/sbx-sandbox`, on an Apple Silicon Mac) gives a job a virtual machine of its own with a container engine inside, made by Docker's `sbx` program. It exists so that a job that needs `docker build` never needs the host's Docker socket or a privileged container: Running Man mounts neither, for any kind of runner. The guide is [docs/engine-runners.md](docs/engine-runners.md), which opens with the constraint on Docker's terms.

**This kind has not been validated live.** It was built against a scripted stand-in for `sbx`; what the real program does is taken from one operator's report (version 0.57.0, one Mac). The design answer to that is that nothing is assumed: every gate below is measured on the host at each check, and an offering whose gates were not all measured true is **held** — shown with its reason, and never given a job.

What this adds to what is trusted: **the `sbx` program and its daemon**, run as the worker's account, by an absolute path recorded when the kind was turned on and checked again at every check (owned by that account or by root, writable by nobody else). The server still talks to no engine and no `sbx`.

Seven things were found in the design and the report, and this is what stands against each:

| | Finding | What stands against it |
| --- | --- | --- |
| F1 | `sbx` forwards the account's SSH agent into sandboxes by default, with no switch per sandbox | Held (`host_agent_forwarded`) while `ssh.agentForwardingEnabled` is not read as `false` from the tool's own JSON, a socket path is set, or `SBX_SSH_AGENT_SOCK` is in the worker's environment. Held (`host_agent_reachable`) if a test sandbox finds an agent anyway. `SSH_AUTH_SOCK` is removed from every `sbx` command the worker runs. The worker never changes the setting: the operator does, and is told what it costs |
| F2 | The tool's proxy adds stored credentials to a sandbox's requests | Held (`host_credential_injectable`) while `sbx secret ls --global --json` or `sbx secret ls --json` lists anything under the four keys the tool was reported to print (`secrets`, `custom_secrets`, `shadowed_services`, `env_only_count`), or prints anything else: another key, another shape, or nothing. What the tool would do with a credential it lists in a way nobody reported is not known, which is why an unknown key holds. A credential for one sandbox only holds as well: the two cannot be told apart yet. `GH_TOKEN` and `GITHUB_TOKEN` are removed from every `sbx` command's environment, and unset again inside before the runner starts (the tool puts a placeholder `GH_TOKEN` of its own into a sandbox, as reported) |
| F3 | `run` without a path gives a sandbox the current folder, read-write | A sandbox is never made that way. It is made with `create` and no path — reported to share nothing but `/etc/resolv.conf`, read-only — and then started, both from the worker's own private directory; and what is shared is read from inside at every check and for every job's sandbox, so a folder that appears all the same stops the launch. By a switch, the earlier variant: a folder the worker made for that runner alone (created exclusively, mode 0700, empty, the account's own, not a link), deleted without following links once the sandbox is seen to be gone |
| F4 | The tool answers every TCP connection, so a probe by connecting proves nothing | Separation is measured by data: a value that must arrive (the control) and values that must not. Without the control — before the tests and again after them — or with a listener that could not have received a test, the finding is "not measured" and the offering is held (`separation_not_measured`). A job is started only on a test less than fifteen minutes old. The local network, where the worker has nothing listening, is always shown as not measured |
| F5 | The client can end with 0 when the runner was refused or the job failed | No result is read from it. The runner's record says "Launcher ended"; the job's result is GitHub's |
| F6 | A blocked connection to log storage loses the log while the job passes | Blocked connections are read per job and shown by kind and count, with the sentence that a log may be missing; `engine blocked` names them |
| F7 | Sandboxes are reused unless removed | One sandbox per runner, named with a mark of this host and the runner's id, removed when the runner ends; leftovers are found by name after a restart and removed once the server says so |

The one-job configuration reaches a sandbox on the standard input of one `sbx exec -i`. On the host it is in no argument, no environment variable and no file. **Inside the sandbox** the launcher reads it from standard input and exports it into the runner's environment as `ACTIONS_RUNNER_INPUT_JITCONFIG`: that is the runner's own interface, and it means the value is in the environment of the runner process in the sandbox. Whether the runner removes it from the environment of a job's steps has not been observed by this project. Where the tool fails at that command, the worker reports its exit status and fixed words only — nothing the tool printed is logged or sent, because the tool was given the configuration and may repeat any part of it. One-time values of the separation test reach the sandbox on standard input as well, so none is in a process list.

The worker runs `sbx` through an allow list (`worker/methods/sbx-env.ts`): a command is run only if it is, argument for argument, one the worker builds — the reads of the installation; one sandbox made in one fixed shape (created with no folder of the host's, without input, from the recorded template or none, then started; or, by a switch, with its own empty folder); one of the worker's fixed scripts run in a sandbox; a name allowed for one sandbox, asked about, or taken away again with `--force`; one sandbox removed; the worker's own template saved from its own stopped sandbox, or removed — and every sandbox named must carry exactly this host's mark. Everything else is refused before a process starts, an unknown flag included, and the refusal is logged without its values. A rule for the host's loopback exists only for a test sandbox, for the one port of the test's own listener, while that listener is open. The worker never changes a setting, a preset, a stored credential or the daemon (it does not start it), and never uses `sudo`. Not verified against a real `sbx`: that the tool accepts `--` before a command given to `exec`; the command is passed without it.

What a question asked inside a sandbox is worth: only a line the worker's own script prints there. A failing command, no output, or an answer that does not parse is "could not be read". At a check that holds the offering. For a running job it means "ask again": a runner counts as ended only when its program was seen not to be running twice in a row, or when its sandbox was missing from (or stopped in) two listings a pause apart **and** the question inside failed both times — one listing that leaves a live sandbox out, which a restarting daemon was not ruled out to print, ends nothing. A sandbox is reported removed, and a folder deleted, only after two listings a pause apart both leave it out. What this does not cover: a tool that leaves a live sandbox out of every listing and refuses every question about it is taken at its word.

A separation test counts "did not arrive" only for a value that was really sent — the command inside ran and printed its own line — and only while its listener could have received it, between a control that arrived before the tests and again after them. Each of the two test sandboxes has a control of its own. What no test here decides: whether a job has some route to the host that goes past the tool's proxy and is none of the routes tried (the host's loopback by the tool's name for it, the host's LAN address with and without the proxy, the neighbour's address).

Beside a hold, the server is sent a code and at most the name of one fixed sentence: no path of the host and nothing a tool printed.

The list of allowed names is relied on only while the tool's policy denies by default (read at every check and every launch) **and** a name on no list was seen not to answer from a test sandbox; otherwise the offering is held (`engine_egress_not_limited`). `release-assets.githubusercontent.com` — the host GitHub serves public release files from — is on a job's list by the owner's decision, by its exact name: `setup-*` actions need it, and it means a job can fetch any public release file. The runner's archive is fetched through it before the rest of a job's list is applied. The sandbox a template is made in has both of its download rules taken away, and seen to be gone, before it is saved.

A rule the worker takes away is never taken for gone because the removal was run: the tool was reported to keep a rule when asked without `--force` and without a terminal. Every removal carries `--force`, and afterwards the tool is asked whether the target is still allowed for that sandbox; only its explicit "not allowed" counts. Otherwise a job's sandbox is not used, and for the rule a check gives its test sandbox — one port of the host's loopback — the offering is held, and stays held while that test sandbox is still there.

What the tool's own settings say is necessary and is not proof. `ssh.agentForwardingEnabled` takes effect only at a restart of the daemon, so `false` does not show what the running daemon does; the measurement that counts is made inside a test sandbox, at a hand-run check and every five minutes while the kind is offered (a job is started only on one less than fifteen minutes old). It looks for the agent's variable, for a socket whose name looks like an agent's on every filesystem of the sandbox but `/proc` and `/sys` (a search from `/` that stays on one filesystem misses `/run`, `/tmp` and `/dev/shm`, where a forwarded socket would be), and, where the image has `ssh-add`, for any socket that answers as an agent; any of them holds the offering (`host_agent_reachable`), and so does a search that did not finish. Its limits: directories the sandbox's user cannot enter are not searched, and without `ssh-add` an agent's socket under a name that does not look like one is not recognised. On the one Mac this was tried on, forwarding was never seen working, on or off: so that removing `SSH_AUTH_SOCK` from the client's environment is a second line of defence is **unproven** — it is done because it is cheap. `SBX_SSH_AGENT_SOCK`, a name the tool contains and no document explains, is removed from every child's environment and holds the offering while it is set in the worker's own. Stored credentials hold the offering whether they are for all sandboxes or for one: the tool's list was only seen empty, so the two cannot be told apart yet.

With no folder given, a sandbox was reported to share nothing of the host's but `/etc/resolv.conf`, read-only. That is read from inside at every check and for every job's sandbox before its runner starts; anything else stops the launch or holds the offering. This reads the kind of each mount (shared folder, network filesystem, `fuse`, `fuseblk`); a disk of the host's attached as a block device is indistinguishable from the machine's own disks and is **not** seen.

The allow list restricts a job only while the tool's policy denies by default on the network **and holds no other rule** for the network: a rule of the owner's for all sandboxes applies to a job's sandbox as well. So any network rule in `sbx policy ls` that is neither `default-deny-all` nor recognisably a rule of one of this host's own sandboxes (nor says itself that it denies) holds the offering (`engine_egress_not_limited`), at every check and at every launch; so does an entry that is neither a network nor a filesystem one, or whose sort cannot be read. The policy also holds a **filesystem** entry (`local-policy`, as reported from a Mac with nothing of Running Man's on it: one allow to read and one to write). The worker does **not** interpret it: what those two allows are was not reported, and a guess would be worth nothing. It records the entry (name, sort, how many entries it lists) in what `check` prints, and holds nothing on it. The control for what of the host a sandbox can read or write is measured instead: the list of what is shared in, read inside a test sandbox at every check and inside every job's sandbox before its runner starts — only `/etc/resolv.conf`, read-only, may be there. How the tool lists a rule of one sandbox was not reported; an unrecognised shape holds. There is no pattern for log storage on any list: `productionresultssa*.blob.core.windows.net` would match a storage account anybody registered, so log storage is allowed by exact name only (by default the one name a run recorded), and `engine blocked` shows other such names as plain blocked hosts without calling them GitHub's. `engine allow` refuses names of local networks and names that lead, at the time of the command, to a private or loopback address; that is checked once and not again.

A template the worker saved is used only with the runner (version and SHA-256) it was saved with; another runner recorded later holds the offering (`template_missing`) until it is saved again.

A host that still carries a label now kept for engine runners (`linux-engine`, `sbx-sandbox`, `proxmox-vm`, anything ending in `-engine`) would have its ordinary container runners match a job that asks for an engine runner. While any active host does, every engine offering in the fleet is held (`label_collision`), naming the host and the label.

What is **not** claimed: that a job cannot reach the operator's local network (not measured); that a job survives a restart of the worker or a sleep of the Mac (not measured); that the virtual machine boundary holds against an attack on the hypervisor or on `sbx` itself; and that the allow list is complete — a name GitHub adds is blocked until the operator allows it.

### macOS guests

A macOS guest (the offering `macos/arm64/tart-vm`, on an Apple Silicon Mac) gives a job a macOS virtual machine of its own, cloned for that one job from an image the Mac's owner prepared and deleted afterwards, made by the `tart` program on Softnet's network. [docs/macos-jobs.md](docs/macos-jobs.md) is the guide.

**This kind has not been validated live.** It was built against a scripted stand-in for `tart`; what the real programs do is taken from one operator's report of an evaluation by hand (Tart 2.43.0, Softnet 0.26.0, one Mac). Every row of [the by-hand checklist](specs/005-macos-jobs/evidence/acceptance-tart-mac.md) is pending. Nothing below is a claim about a real Mac until those rows are filled in.

What this adds to what is trusted: **the `tart` and `softnet` programs, and the image**. The worker installs neither program, never runs Softnet's set-up, never uses `sudo` on the Mac and changes no system setting. Softnet's own set-up, which the owner runs, was reported to make its program root-owned and setuid: any process of the owner's account can then run that one program as root. That is the owner's decision, shown by `macos enable` before anything is recorded. The image is the owner's: the worker pins a fingerprint of its files and measures in a test guest what it must be, and does not vouch for what else is in it. The licences of the image's contents have not been read by this project.

What the code does, and nothing more:

- **Nothing is started before the owner's acknowledgement.** Until `macos enable --acknowledge-own-use` was given on the Mac, the worker runs no program for this kind at all: not `tart`, and no test guest.
- **Only fixed command shapes are run.** Every `tart` call goes through an allow list (`worker/methods/tart-allow.ts`): the argument list must be, argument for argument, one of the shapes the method builds — for the recorded image and for the worker's own guest names (`running-man-<runner id>`, `running-man-probe-<letters and digits>`) only. Anything else is not run. A job's guest is started with exactly `--no-graphics --no-audio --no-clipboard --net-softnet --net-softnet-block=@host`: no folder of the Mac, no extra disk, no bridged network, no Rosetta share. The list is attacked in `worker/methods/tart-allow.test.ts` (inserted, doubled, dropped and swapped arguments, `--flag=value` forms, other names).
- **That a guest cannot reach the Mac is proved by data, and fails closed.** One test starts a test guest three times: without the block (a random word must arrive at the worker), with it (another word must not), without it again (must arrive). "Not reached" is said only if both controls arrived, the script in the guest ran to its end and tried the address, and the worker's listener could have received a word throughout (it turned nothing away, and the worker's own word reached it before and after). Everything else is "not measured", which holds the kind. Words are single-use, travel on standard input, and are compared in constant time.
- **The control starts are without the block.** For those two starts a fresh clone of the owner's image, with no job, no registration and nothing of the Mac's handed to it, can reach the Mac as a virtual machine on Tart's network can. This happens only after the acknowledgement above, and only for a test guest. Whether the owner accepts it is **an open question awaiting the owner's answer**; without it the block cannot be proved by data.
- **The Mac's other addresses** (its address on the local network) are tested the same way and reported separately. Without a control of their own that arrived they read "not measured" — shown, and **not** a hold. A word arriving at one of them under the block is a hold.
- **A test has an age.** It is kept in the worker's memory only, made again every 30 minutes and whenever it proved nothing or the image was pinned anew, and no guest is started on one older than 60 minutes by a clock that does not follow the Mac's date. A new worker process has proved nothing until its first test.
- **The image is tied to its fingerprint, at the launch itself.** The fingerprint is measured when the kind is offered, when a place is given, and again immediately before the clone; a difference refuses the launch and holds the kind. A test counts only for the fingerprint it was made with.
- **Each question asked in a guest is answered in a word.** "Is a job running" is `job=running`, `job=none` or `job=unknown` printed by the worker's own text; a failed command, an empty answer or anything else is "cannot tell", never "none". A guest counts as ended only when `tart list` showed it not running twice, a pause apart; a failed, empty or unknown-shaped listing ends nothing and deletes nothing.
- **Nothing that is not the worker's is touched, and nothing that may be running a job is swept.** A guest is the worker's only if its exact name is in the worker's own ledger. A sweep stops only a test guest an interrupted check left; a runner's guest that runs is left alone. A guest's disk is deleted only after the guest was seen not running twice.
- **The one-job configuration** is written to the standard input of one `tart exec -i` in the guest and to nothing else: no command line (the guest's agent logs command text), no file on the Mac, no environment variable on the Mac, no log, no report. Inside the guest it is in the runner's own environment for the length of that one job, as on every runner.
- **What leaves the Mac about a hold** is a code, the key of a fixed sentence, and measured figures of a checked shape. What `tart` printed, and local paths, are written to the worker's own log on the Mac only. What a guest says of itself travels only as a short plain word or number.

What is **not** claimed: that a job in a guest cannot reach the operator's local network or another guest (not measured); that the virtual machine boundary holds against an attack on the hypervisor, on `tart` or on Softnet; that a guest or its job survives the Mac going to sleep (not measured, and no step here puts a Mac to sleep); that the guest survives a restart of the worker under launchd (tested with a stand-in; row C-16 of the checklist); and anything about a Mac whose firewall stops the control — the kind is then held, and no document here tells anyone to weaken the Mac's security.

Labels: a macOS runner carries `self-hosted`, `macOS`, `ARM64`, `tart-vm`, its host's label and extra labels. A workflow that names only `self-hosted`, `ARM64` or a host's label can therefore be given a macOS guest; name `macOS` or `linux` in every `runs-on`. A host anywhere that itself carries a label with a meaning (`macOS`, `tart-vm`, `ARM64`, …) holds the kind on every Mac (`label_collision`) until the label is taken out, at the start and again at the claim.

### Where secrets and credentials live

| Secret | Where | Protection |
| --- | --- | --- |
| GitHub App private key (one per App, from 0.7.0) | Server, SQLite under `DATA_DIR` | AES-256-GCM, key derived from `APP_SECRET` |
| `APP_SECRET`, `FORWARD_AUTH_SECRET` | Server environment | Supplied by the operator; never stored by the app |
| GitHub installation tokens | Server memory | Short-lived; never written to disk |
| Read-only GitHub token for billing figures (optional, supplied by the operator) | Server, SQLite under `DATA_DIR` | AES-256-GCM, key derived from `APP_SECRET`; write-only: never returned by the API, never logged, never in a change record or in evidence |
| Credential for a destination's usage address (optional) | Server, SQLite under `DATA_DIR` | The same; sent as a bearer token to that one `https` address only |
| Host token, one per host | A Mac: the login Keychain; or `~/.config/running-man/worker.json` (mode `0600`) if paired with `--token-store file`. A Linux host: always that file | Encrypted by macOS at rest, or a plain file; the server stores only its SHA-256 hash |
| Pairing codes | Server, hashed | Single use, 10 minutes |
| One-job runner configuration | One HTTPS response, then the runner container's environment | Never stored, logged, or placed on a command line by Running Man |
| Operator session cookie | Browser | `HttpOnly`, `SameSite=Lax`; created only from a proxy-authenticated request |

The redacted evidence exports (one runner, or the pool) omit tokens and masks the repository name and host identifier. It keeps the runner name, which contains a short form of the Mac's hostname.

The Keychain keeps the token out of files, backups of the home directory and command lines. It does not protect it from software running as the same user: that software can ask the Keychain for it, or drive the same Docker. Keychain storage has not yet been verified on a real Mac.

**If a host is lost or no longer trusted**, use **Revoke** on its card in the dashboard. Its token is refused from then on, that host stops and its idle runners are withdrawn; other hosts are not affected. A job already running on that Mac is beyond the server's reach until GitHub gives it up; containers stay on the Mac until removed there.

**What Running Man will change** is limited by one ownership rule: a GitHub runner, container or network must match a record on this server. A name or a label alone is never enough.

### The cloud switch

From 0.5.0 Running Man can set and remove one Actions repository variable that workflows read in `runs-on`.

- **It is a routing switch, not a security boundary.** A workflow can name any runner label directly, and anyone who can change the repository's variables in GitHub can change where new jobs go. Running Man shows such a change; it does not prevent or undo it.
- **The permission is broader than the use.** "Variables: Read and write" lets the App create, change and delete every Actions variable of the repositories it is installed on. Running Man reads, writes and removes only the one configured variable of the connected repository. Variables are not secrets, and the permission gives no access to secrets.
- **Optional, opt-in only:** the organization permission "Administration: Read-only", for reading an organization's billing usage through the App. It also lets the App read other organization settings. It is never in the App's default permissions.
- **A cloud destination runs your jobs on machines that are not yours.** What a job can reach there, and who can see it, is decided by GitHub or that provider, not by Running Man.
- **A usage address is fetched by the server.** Only a signed-in operator can enter one; it must be `https`, redirects are not followed, the answer is limited in size and time and parsed as data, and only the kind of a failure is ever shown. The server refuses an address that is itself or its own link — `localhost`, loopback, link-local (where a cloud host's metadata service lives), unspecified and multicast addresses — both as written and as the name resolves just before the request. Private addresses are allowed on purpose: what produces the document runs on a machine of the operator's. An operator can therefore still point it at another host the server can reach on its network, and a name that changes what it resolves to between the check and the request is not caught, so the operator is trusted with that, as with everything else in Settings.
- **An App installation is used only after an operator accepts it.** Someone else installing a public App gains nothing in this Running Man.
- The redacted cloud evidence export omits credentials, usage addresses and GitHub's error text, replaces operator identities, and withholds destination, account and repository names unless asked for.

### The availability heartbeat

From 0.6.0, and only when an operator turns it on, Running Man dispatches one workflow file of the connected repository while a runner on at least one of its hosts is idle ([docs/availability-heartbeat.md](docs/availability-heartbeat.md)).

- **The permission is much broader than the use.** Dispatching needs "Actions: Read and write". That permission also lets the App re-run, cancel and delete workflow runs, dispatch any workflow that has a `workflow_dispatch` trigger, and disable or enable workflows, in every repository it is installed on. GitHub offers nothing narrower. Running Man dispatches the one named workflow, and makes no other request that the permission adds; a test reads the list of requests the server can make and fails if another appears.
- **No App requests this permission unless its owner adds it.** Running Man creates its App with "Actions: Read-only", as before, and a test fails if the manifest asks for more. The permission is listed in Settings as optional; the App's owner raises it to Read and write in GitHub only if the heartbeat is turned on, and can lower it again at any time: only the heartbeat stops working.
- **Whoever holds the App's credential holds that permission.** The private key stays on the server, encrypted under `APP_SECRET`. Protect dispatchable workflows that deploy or release with a condition on the actor or, better, an environment with required reviewers.
- **The file name is not free text in a URL.** It must be a plain file name ending `.yml` or `.yaml` (letters, digits, `.`, `_`, `-`); it is checked when saved, when read back from storage, and again before each request. The ref is checked the same way.
- **The heartbeat workflow runs on your runner like any job.** Give it `permissions: {}` and one `echo`. Anyone who can change that file on the ref changes what runs every interval; that is true of every workflow in a trusted repository.
- Only a signed-in operator can change the setting, and each change is recorded with who made it.

### Setting up, updating and removing a host (from 0.8.0)

- **The server serves nothing that is run.** The setup command the dashboard shows fetches
  `install.sh` from this project's GitHub release and checks its SHA-256 against the value the
  server states, before running it. The server's image carries the release's `SHA256SUMS` and no
  script or worker.
- **The worker must match twice**: the release's `SHA256SUMS`, and the checksum of that file (at
  setup) or of the worker itself (at update) that the server's image was built with. Someone who
  can change the release alone, or the server's answers alone, cannot get a different worker run.
  Someone who controls both the release and the image can. From 0.8.0 each published file also has
  a build attestation (`gh attestation verify`), and releases are complete before they are
  published so that the repository's releases can be made immutable.
- **The server never tells a host where to download from.** `update` takes a version and a
  checksum; the address is the project's release, fixed in the worker. A host's administrator can
  point one command elsewhere (`RUNNING_MAN_RELEASE_BASE` in that command's own environment, HTTPS
  only); the worker says so when it does, stores the address nowhere, and takes it from no file. The
  server cannot.
- **Downloading and verifying run without privileges.** Administrator rights are asked for once,
  after the worker has said what for: the service user, the program directory, the service.
- **The pairing code is never an argument of any program and is never printed**; it reaches the
  worker on standard input, or is typed at a prompt that does not show it. **From 0.8.0 the
  worker refuses a code given as an argument** (`running-man-worker pair '<code>'`, the form of
  releases before 0.8.0, and any word after `pair` or `setup`): it exits with 2 before it reads, runs or sends
  anything, does not repeat the argument, and says to treat the code as exposed and ask the
  dashboard for a new command. An argument is in the process list, where every user of the
  machine can read it while the command runs, and in the shell's history. In the pasted one line
  the code is not an argument: it is in the environment of the script's own process, readable by
  that user and by root while it runs. **That line, with the code in it, is still kept in the
  history of the shell it was pasted into**, as any typed line is; by then the code has been used.
  The dialog's "Without the code in the command" form, and `running-man-worker pair`, keep the
  code out of the history as well. It works once and expires in ten minutes; asking for another
  makes it stop working. The host credential is never printed, logged, or on a command line; on Linux it is a
  file only the service user can read.
- **On Linux the worker's user is in the `docker` group, and that group is root.** Anyone who can
  use Docker on a machine can take control of the machine: start a container that mounts the
  host's disk, for one. This is what running containers on a host means; it is not specific to
  Running Man. A runner host should be used for runners only, and whoever can become the
  `running-man` user should be someone you would give root. Setup does not add the person who
  runs it to that group.
- The service runs with `NoNewPrivileges`, a read-only system (`ProtectSystem=strict`), no access
  to other users' homes, and a private `/tmp`. None of that confines what it can do through
  Docker.
- **None of this has been run on a real host under `systemd` or on a Mac yet** (acceptance report
  A of `specs/009-host-setup`): in a sandbox the script, the compiled worker, `sudo`, `useradd`,
  `runuser` and a real Docker engine were run end to end with a stand-in for `systemctl`.

### How to verify a release

Releases publish a container image to `ghcr.io/get2knowio/running-man` and attach the worker binaries (macOS ARM64, Linux x64, Linux ARM64) to the GitHub release, with a `SHA256SUMS` file from 0.6.0. **Nothing is signed.** From 0.8.0 the workers and `install.sh` each have a build attestation (`gh attestation verify <file> --repo get2knowio/running-man`), which says which workflow run of this repository built the file; the workflow step has not been run on GitHub yet. From 0.8.1 the image has one as well, for its digest (`gh attestation verify oci://ghcr.io/get2knowio/running-man:<version> --repo get2knowio/running-man`); that step has not been run on GitHub yet either. An attestation says where something was built, not that it is safe. The checksums are made by the same workflow that builds the binaries and are stored beside them: by themselves they detect a damaged download, not a compromised release. From 0.8.0 the server's image carries those checksums too, so a host set up or updated through the worker's own commands gets a worker only if the release and the image agree. What you can do today:

- Pull the image by digest rather than by tag, and record the digest you deployed.
- Build the worker from source at the release tag (`bun run build:worker`) instead of downloading it.
