# Contract: The `sbx-sandbox` Method

Every `sbx` command the worker may run, for `sbx` 0.57.0. Two kinds of basis, kept apart:

- **read** — Docker's documentation source and CLI reference at `docker/docs` `5103ce13` ([research.md](../research.md) R1);
- **reported** — the Mac proof of 2026-12-29, **as reported by the operator and not verified by us** ([evidence/proof-sbx-mac.md](../evidence/proof-sbx-mac.md), [research.md](../research.md) R11).

Rows marked ◇ depend on a proof row that has not been run.

All commands run as the worker's own account, by the **absolute path** of §2, with `--no-input` where accepted, structured output where offered, a time limit, and a child environment from which `SSH_AUTH_SOCK`, `GH_TOKEN`, `GITHUB_TOKEN` and every `DOCKER_*`/`SBX_*` variable have been removed. The worker never runs `sbx` as root, never with `--cloud`, and never a command not listed here.

## 1. What the operator does first (the worker does none of it)

1. Installs `sbx` for the account the worker runs as.
2. Signs in as that account (`sbx login`).
3. Sets the preset once: `sbx policy init deny-all`.
4. **Turns off SSH agent forwarding**: `sbx settings set ssh.agentForwardingEnabled false`, then `sbx daemon restart`. It is **on by default** (read, and reported as found on). It is a setting of the whole installation: there is no flag for one sandbox. While it is on, the offering is held (§3). The cost, said plainly in the guide: sandboxes of that account, the owner's own included, can no longer use the owner's SSH agent for Git or commit signing.
5. Keeps **no credential stored in the tool for all sandboxes** (`sbx secret ls` shows no global entry). The tool's proxy adds stored credentials to matching requests of any sandbox; a job must not be lent the owner's. While one exists, the offering is held (§3).
6. Runs `running-man-worker engine sbx enable` (records the path of §2 and the sizes), then `running-man-worker engine sbx template` (§4), then sets the engine maximum.

Optional: `sbx settings set telemetry.disabled true`.

## 2. Where `sbx` is

A login service's `PATH` does not include Homebrew's directory: under launchd, plain `sbx` was not found and `/opt/homebrew/bin/sbx` was (reported). So:

- `engine sbx enable`, run by the operator in their own shell, resolves `sbx` there (`command -v`) and **records that absolute path as the shell gave it** in `engine-sbx.json` as `sbxPath`. Not where its links lead today: a package manager's own path (`/opt/homebrew/bin/sbx`) stays put while the versioned file behind it moves with every upgrade.
- Every command uses `sbxPath`. The worker never runs a bare `sbx` and never searches `PATH` at launch.
- **Every check, and every launch, looks again at what `sbxPath` leads to**: a regular executable file, the worker's account's or root's (the link too), not writable by group or others, under no folder — as written or once links are followed — that is another account's or that anybody may write without the sticky bit; and `sbxPath version` answers. Anything else → `engine_tool_missing`.
- A fixed list of likely places is **not** tried: a path is measured once, by the operator's own shell, and recorded.

## 3. Check

| Purpose | Command | Read from it |
| --- | --- | --- |
| present, version | `<sbxPath> version` | at least 0.57.0, else `engine_tool_too_old` |
| the daemon is running for this account | `daemon status` | not running → **held, `engine_daemon_down`**, with `sbx daemon start` for the operator to run. **The worker never starts it**: a daemon it started would inherit the worker's own environment, and the owner has not agreed to that |
| health, virtualisation | `diagnose --format json` | checks matched by `id`; `virtualization` not "supported" → `virtualisation_unavailable`. The `host-processes` warning (reported) is not a failure |
| signed in | `ls --json` answering (reported: `[]`) | failing for lack of a sign-in → `engine_sign_in_needed` |
| a network rule for all denies everything, and no other network rule allows but ours | `policy ls --format json` | Reported shape (0.57.0, not seen by us): `{"rules":[…]}`; a clean Mac has `filesystem:read` allow `**`, `filesystem:write` allow `**`, `network` deny `**`, all `scope` "global", `applies_to` "all", `status` "active"; no `type`, `kind` or `sandbox` field. Not that object → `engine_policy_not_set`. **Read of an entry**: its sort from `resource_type` (before the first ":"); allow or deny by value (the one value that is exactly `allow` or `deny` — the field's name was not reported); `resources`, `actions`, `scope`, `applies_to`, `status`. An entry of another sort, or not saying allow or deny → **held, `engine_egress_not_limited`** (`policy_unknown_type`). No network rule that is global, active, denies `["**"]` and names both `net:connect:tcp` and `net:connect:udp` → the same hold (`egress_policy`): the rule is known by what it is, not by its name. **A network rule that allows** and is not one sandbox's — not global, with `applies_to` (or `sandbox`) exactly `rm-<mark>-…`; that shape is unseen — → the same hold (`policy_extra_rule`), whatever its `status`. **Filesystem rules are recorded and not judged**: by default they allow every path, so what a sandbox holds of the host is decided by what is shared into it — no folder is passed, and the mounts are read from inside (§5, §8). Read at every check **and at every launch** |
| **agent forwarding is set off** | `settings get ssh.agentForwardingEnabled --json` and `settings get ssh.agentSocketPath --json` (reported shape, P-SBX-18: `default`, `key`, `requires_restart`, `source`, `type`, `value`) | `value` anything but false → **held, `host_agent_forwarded`**; the socket path's `value` anything but `""` → the same; any other shape, or no output → the same ("could not be read"). `SBX_SSH_AGENT_SOCK` set in the worker's own environment → the same. **The setting is necessary, not proof**: it takes effect at a daemon restart (`requires_restart`), so the proof is the probe inside a sandbox (§8, `host_agent`), at every check. Forwarding was never seen working, on or off (reported), so removing `SSH_AUTH_SOCK` from the child's environment is unproven as a defence; it stays |
| **no credential stored** | `secret ls --global --json` and `secret ls --json` (names and counts only; the tool never prints values) | the reported object (P-SBX-19): lists `secrets`, `custom_secrets`, `shadowed_services` and the number `env_only_count`. **Any** entry in any list, or a count above 0 → **held, `host_credential_injectable`** — also one stored for a single sandbox: the lists were only seen empty, so the two cannot be told apart yet. Any other shape, or no output → the same ("could not be read") |
| the template is there, is the image that was saved, and holds the recorded runner | `template ls --format json`; the worker's own record | Reported shape: a bare list of `{id, repository, tag, digest, flavor, created_at, size}`. Not that list → `template_missing` (`cannot_read_templates`). The recorded name is looked for as `repository` `<name>` or `docker.io/library/<name>` (a name with a "/": as written) and `tag` exactly its tag; not found exactly once → `template_missing` (`template_not_listed`). For the worker's own template: another `id` or `digest` than was listed at the save (`templateImage`) → `template_missing` (`template_other_image`); a recorded runner (`templateRunner`) that is not the runner recorded now → `template_missing` (`template_other_runner`), at a check and at a launch. Entries of `sandbox-kit-assembled` are counted and not judged |
| the probes | §8 | [launch-method.md](./launch-method.md) §5 |

## 4. The runner image: a prepared template, built by a worker command the operator runs

**Decided**: the runner is **inside a prepared template**, not downloaded per job. A download per job costs time on every job and needs two more hosts on every job's allow list (`objects.githubusercontent.com`, `release-assets.githubusercontent.com`); a template costs one build.

**As built, after P-SBX-22 was reported** (`running-man-worker engine sbx template`, T042): (1) a sandbox `rm-<mark>-template-<stamp>` made as §5 step 1 from the stock image, its mounts read as step 2; (2) `github.com` and `release-assets.githubusercontent.com` allowed for it; (3) the runner downloaded at the recorded version (default 2.339.1, reported to work) and **the SHA-256 the operator gave** — no release pins one — verified before unpacking, and its machine code read; (4) both rules taken away and seen to be gone; (5) `stop <sandbox>`, and the sandbox seen not running in `ls --json` (the tool saves a stopped sandbox only: reported); (6) `template save <sandbox> running-man-runner:<x.y.z>`, and the template seen in `template ls`; (7) the sandbox removed, whatever happened. `--remove` runs `template rm <name> --force` for that name and for nothing else (`--force`: reported 2027-01-01 from the tool's own help, "Skip confirmation prompts", and from an earlier run that needed it without a terminal; not yet run by the worker). The form of `template save` is assumed, and `stop` is as reported by hand (acceptance row S-24); a step that is not seen to succeed saves and records nothing. **After the two live runs (reported 2027-01-01)**, which both stopped at step 4: the tool's images are listed **before the sandbox is made**; a failure at any step ends with the sandbox removed and looked for again, and the images listed again. **The worker removes no image it did not save as its template.** A `sandbox-kit-assembled` image is the tool's own — reported to be its cache of the stock kit, which any sandbox made from the stock kit brings back — so one that is new is named and left, as is anything else that is new (with the command to remove it, where it is not the tool's). The command then says which of these is true: nothing is left; an image of the tool's own is new and was left; other things are new and none was removed; or the list could not be read. It never says that nothing was changed once a sandbox was made. Every step that fails on an answer of the tool's prints the `sbx` command, its exit status and its output: every step after the first removal is unseen. **After the third report** the list is read as it was reported (§3): after a save that exited 0 the template must be listed exactly once as `running-man-runner` or `docker.io/library/running-man-runner` with its tag. If it is not — how the tool lists a saved template was not reported — the command says that the save exited 0 and the list does not show it, what it looked for, and what is listed now that was not before (repository and tag only), records nothing, and prints the commands to remove what is new. An entry of `sandbox-kit-assembled`, with a tag of the tool's choosing, is never the worker's and plays no part in finding the template. **With the template the worker records the runner it holds** (version and SHA-256); `engine sbx enable` with another runner takes the template out of use and says so. **Before the save** the tool's templates are listed: a template already there under that name is not saved over (the command refuses), and the list is kept to say afterwards what is new. No `sandbox-kit-assembled` image is recorded (the settings file has no field for it any more; `templateKit`, left there by a release through 0.14.2, is not read, and is gone at the next write): `--remove` removes the template alone, and says how many such images the tool lists.

**Without a template** each sandbox downloads the runner in `ready`, before anything is registered, while it may reach only `github.com` and `release-assets.githubusercontent.com`; the rest of the list is applied afterwards. `objects.githubusercontent.com` is on no list of the build: if GitHub serves the archive from it the download fails closed, and the operator decides (`engine allow`).

`running-man-worker engine sbx template`, run by the operator, when they choose, never by itself:

1. makes a sandbox `rm-<mark>-template-<stamp>` as §5 step 1–2 makes any, from the stock `shell` image;
2. allows, for that sandbox only, `github.com`, `release-assets.githubusercontent.com`, `objects.githubusercontent.com`;
3. inside: downloads the Actions runner for the measured architecture at **the version and SHA-256 the worker release pins**, verifies the digest, unpacks it to `/home/agent/actions-runner`;
4. `template save` under the name `running-man/runner:<runner version>-<worker version>`;
5. removes the sandbox.

- **ICU**: the stock image has none and the runner aborts without it (reported). The launcher sets `DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1` (reported to work) rather than installing ICU, which would need a package mirror on the allow list at build time. Consequence, stated in the guide: programs of the runner's platform behave as in an invariant culture. An operator who needs ICU builds their own template from a Dockerfile and names it in `engine-sbx.json`.
- Who owns updates: the worker release pins the runner version; a new release says "run `engine sbx template` again"; `check` compares the template's runner version with GitHub's minimum and warns. The operator runs it.
- ◇ `template save` and a start from it with `--pull never` are **read, not reported** (P-SBX-22). **Fallback until that row passes**: the stock image and a download per job, as the proof did, with the two extra hosts allowed per job.

## 5. Launch

One fresh sandbox per runner, **never reused**: files persist between jobs in one sandbox (reported). In this order; any failure runs §7 for that sandbox. **Every sandbox is validated before it is given a runner** ([launch-method.md](./launch-method.md) §5.3): steps 2, 2a, 3 and 3a are that validation, and a sandbox that fails any of them is removed, is handed nothing, and holds the kind until a full check passes.

**Step 1 — no folder (the default, after P-SBX-20 was reported).** `sbx run -d` with no path mounts the current folder read-write (reported, first round), and is never run that way. `sbx create` with no path shares no folder at all — the only shared mount is `/etc/resolv.conf`, virtiofs, read-only — and the sandbox, started with `run -d --name`, was still up after two idle minutes (reported, second round). So:

```text
<sbxPath> create --no-input --no-progress --name rm-<mark>-<runner id>
          --cpus <n> --memory <g>g --skills=off --page-size 4k
          [--pull never --template running-man-runner:<x.y.z>] shell
<sbxPath> run -d --name rm-<mark>-<runner id>
```

both with the child's working directory the worker's own `engine-sbx/` (mode `0700`, the account's, holding nothing of a job's). No `-e`, no `--env-file`, no `--mount`, no `--volume`, no `--publish`, no `--kit`, no `--clone`, no path. Reported: about 1.85 s from the stock image, about 2 s from a saved template with `--pull never`. Not reported: where `--pull never --template` go on `create`, and a size that is not whole gigabytes (`<m>m`).

**Step 2 — what is really shared, read from inside.** Before anything is allowed or fetched: `/proc/mounts` of the new sandbox, by the fixed script. Every mount of a kind that reaches outside the machine (`virtiofs`, `9p`, `nfs*`, `cifs`, `smb*`, `vboxsf`, `fuse*`) other than `/etc/resolv.conf` — which must be read-only — fails the launch; so does a list that cannot be read to its end. The report is not taken on trust for any sandbox a job will run in.

**Step 2a — the rest of what this sandbox is, before anything is allowed or fetched.** By the same fixed scripts and the same code as a full check's probe (§8), asked of this sandbox, stopping at the first that is not as required: the machine (`uname -m` is `aarch64`; the page size is recorded); the engine inside (there, local, and its id not the host's); the mounts (step 2); no SSH agent (§8's search); a test value on standard input arrives whole; `alive` and `job` can be asked. Then the test by data of [launch-method.md](./launch-method.md) §5.2 without its second sandbox: `policy allow network --sandbox <this sandbox> localhost:<L1 port>`, C1, N1, N2, N3, C2, then the rule taken away with `--force`, asked about, and R1 — each request with `--max-time 2`. **The control's rule is gone, and seen to be gone, before step 3 allows anything else.** The wrapper allows `localhost:<port>` for a sandbox only while a test's listener on that port is open.

**The switch `folder: "empty"` (`engine sbx enable --empty-folder`)**, the variant built before P-SBX-20 was reported: `run -d --no-input --no-progress --name … --cpus … --memory … --page-size 4k --skills=off [--pull never --template …] shell <ws>` with the working directory `<ws>`, where `<ws>` is `<state>/engine-sbx/<runner id>/ws`: `<runner id>/` and `ws/` each made with an exclusive `mkdir`, mode `0700`, never adopted; checked immediately before use to be a directory and not a link, the account's, `0700`, empty, under parents nobody else can write. The worker writes nothing into it and reads nothing from it. The mount check then allows that one path as well.

**Step 3 — allow.** The names and patterns of §9, each `policy allow network --sandbox rm-<mark>-<runner id> <name>`. Without a template the runner is fetched first, while only `github.com` and `release-assets.githubusercontent.com` are allowed — both on a job's list — and the rest of the list is applied after the archive was verified and the runner program was read where it will run (`od` of its ELF header: `b7 00`; not found holds as `template_missing`, another architecture as `separation_not_measured`). **Step 3a**: with the whole list in place, E1 and E2 of §5.2 — `github.com` answers, a name on no list does not — or the sandbox is not used (`engine_egress_not_limited`). The worker **may** set rules scoped to a sandbox it made: they are not settings of the installation, they exist only for that sandbox, and the tool removes them with it (read; reported gone in P-SBX-17). It never sets a rule without `--sandbox`, never the preset, never a setting.

**Taking a rule away.** `policy rm network --sandbox <name> --resource <target> --force`, then `policy check network --sandbox <name> <target> --json`. The target follows `--resource`: as a bare word after the sandbox's name `sbx` 0.57.0 refuses it — exit 1, "the sandbox name is no longer positional" — and keeps the rule (reported from the second live run, 2027-01-01, which found the form by hand; worker 0.14.1 and before sent the bare word, so no rule was ever taken away on the real tool). Without `--force`, and without a terminal, the tool **keeps the rule** (reported, P-SBX-23); and `policy check` **exits 1 when its answer is "not allowed"**, printing `"allowed": false` (reported 2027-01-01, for the global scope; P-SBX-21's "exits 0 whatever the answer" was withdrawn by the operator — its script read the status after a pipe). So `--force` is always given, the exit status of the removal is not read, and a rule counts as removed only when `policy check` printed a JSON object whose `allowed` is `false`, **at exit status 0 or 1**. Anything else — another status, another shape, no output, the form refused, or exit 1 beside `"allowed": true` — is "not seen to be gone": a template is not saved, and a check holds the offering; either says the removal as it was run, its status and what it printed, then the question and its answer, for the owner to report (a tool that plainly answers "still allowed" is said as that; a removal the tool refuses always asks to be reported). Output that is too long is shortened in the middle, never at the front. When a check's every test of separation passed and only this clean-up failed, the hold carries the note `rules_left_after_test` and the host's own words say that the test passed and did not end cleanly; it holds under the same code, `separation_not_measured`. Worker 0.14.0 read the answer at exit 0 only and so confirmed no removal on the real tool. (A job's own sandbox has no rule taken away: everything it is given is on its list.) (Both forms with `--sandbox` are as reported on 2027-01-01, by hand or in what the worker printed; the removal has not yet been run by the worker: acceptance row S-23.)

**The template's name** is checked against the pattern of a template's name where the command is built (the wrapper) as well as where the configuration is read: a recorded value that is not one never becomes an argument.

Steps 1–3a are the method's `ready` (before the claim): a sandbox that cannot be made, or that fails its validation, costs no registration at GitHub — the job stays queued there. **If the claim is then refused, or cannot be made**, the run loop removes what `ready` made at once (§7: gone is two listings a pause apart) — it holds no runner configuration, none having been handed out — and its place is free in the same pass. A removal that cannot be seen is logged once, keeps its place, and is tried again at every turn of the loop until it is gone. (Before this, such a sandbox stayed until the worker's next start.) Making the sandbox was reported at about two seconds. What the validation adds was **not measured on a real machine** (acceptance row B-58): its test by data waits at most 8 s for values that must not arrive, and the search for an agent's socket may take up to 30 s by its own bound; no longer ticket is asked for, and whether the two-minute ticket leaves room with a download and twenty-five allow rules is part of that row.

**Step 4 — run** (after the claim):

```text
<sbxPath> exec -i --no-progress rm-<mark>-<runner id> /bin/bash -c '<the fixed launcher>'
```

with the one-job configuration and a newline written to the child's standard input, then closed (reported to arrive intact at 4096 characters, with no trace in any log searched).

**The fixed launcher** is a constant of the worker, the same bytes for every job, holding no secret:

```text
unset GH_TOKEN GITHUB_TOKEN SSH_AUTH_SOCK; export DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1; <close /home/agent>; <close /home/agent/actions-runner>; IFS= read -r ACTIONS_RUNNER_INPUT_JITCONFIG && export ACTIONS_RUNNER_INPUT_JITCONFIG && exec /home/agent/actions-runner/run.sh
```

`<close DIR>` is the same fixed text a runner container starts with (`worker/docker.ts`, `closeWritableScript`): if `ls -ld` shows the directory writable by group or others, `chmod go-w`; look again; one fixed line on standard error if it stayed so. It runs before the configuration is read. The modes in a real sandbox were never reported (acceptance row S-36), so this is done without knowing whether it is needed; where it could not be done the runner starts all the same and the worker logs a fixed note, never what the session printed.

- The configuration is never in `argv`, in the `sbx` child's environment, in `sbx run`, or in a file.
- `GH_TOKEN` in a sandbox is a placeholder of the tool's, not a token (reported). It is unset so that the runner and the job's tools do not present it; that is tidiness, not the control. The control is §3: nothing stored for the proxy to put in its place.

## 6. Observe, and what an exit code is worth

**The exit code of `sbx exec` says nothing about the outcome**: it was 0 when the runner was refused by GitHub and 0 when the job failed (reported). So:

- **Whether the runner has ended**: the `sbx exec` child returning, **confirmed** by `exec … /bin/sh -c 'pgrep -x Runner.Listener >/dev/null 2>&1; echo "alive=$?"'`. Ended means one of two things, each seen **twice in a row, a pause apart**: that command exited 0 **and** printed exactly `alive=1` (one such line is also what a runner replacing its own program prints for a moment); or `ls --json` was read, the sandbox is absent from it or in a state known to be stopped, **and** the question inside failed. One listing that leaves a live sandbox out — `[]` with exit 0, as a daemon that is coming back was not ruled out to print — ends nothing, and a runner that still answers `alive=0` is never ended by a listing. Everything else — the command failing (most tools fail with 1, which is also what a bare `pgrep` says for "none"), another number, no output, a list that cannot be read, a state named in a word this release does not know — is "cannot tell": asked again, and nothing is removed. The search is by exact name (`-x`) because under a shell that does not `exec` its last command (`dash`) the asking `sh -c` is itself a process whose command line holds the pattern, and a search of command lines (`-f`) finds it. After a worker restart there is no child to wait for: `wait` polls the same question.
- **Every question asked inside a sandbox is answered so**: by a line the script itself prints (`end=mounts rc=0`, `download=verified`, `job=1`). An exit status alone is never read as an answer.
- **How the runner or its job ended**: never from this method. As for containers, the server's record and GitHub say: whether the runner registered and came online, whether it took a job, and that job's conclusion. The method reports the exit code it saw as what it is; nothing in Running Man reads success from it.
- **A launch that never started**: `sbx` exit 125 (the sandbox could not be used) or 127 (no runner program) is `neverStarted`, reported as the exit status and fixed words only — **nothing the tool printed**, because it was given the configuration and may repeat any part of it. A runner that started and was refused by GitHub looks like a clean exit here; the server sees a runner that never came online and records the launch as failed, as it does today.
- **What exists**: `ls --json` — names and state.
- **A job is executing**: `exec … 'pgrep -x Runner.Worker >/dev/null 2>&1; echo "job=$?"'`; `job=0` → running, `job=1` → none, anything else → `unknown`.

## 7. Remove

1. `rm --force rm-<mark>-<runner id>` — by the exact name of an instance that is ours ([launch-method.md](./launch-method.md) §3). Reported: about 0.3 s; the scoped rules go with it. **Gone is the name missing from two listings, a pause apart.** A name missing from one listing is looked for again; whenever it is listed it is removed by its name and the count begins again; nothing is reported removed, and no folder is deleted, before that.
2. Then the folder, where the host is set to give one (`folder: "empty"`; by default there is none): `<state>/engine-sbx/<runner id>` removed recursively, entry by entry, never following a symbolic link, never crossing onto another filesystem, and only if its real path is inside `engine-sbx/`. **Only once the sandbox was seen to be gone** (`ls --json` read, and the name absent): a sandbox that may be alive can change the folder under the delete, so after a removal that failed, or a list that cannot be read, the folder is left for a later sweep.

Never `rm --all`, `prune`, `reset`, `policy reset`: each acts on things the worker did not make.

## 8. Sweep, and the probes

**Sweep**: `ls --json`; for each name with this host's mark: ours and over → §7; ours and serving → kept, reported; the mark but no record, and older than ten minutes → removed and reported as a leftover; no mark → not ours. Then every directory under `engine-sbx/` whose sandbox is missing from **two** listings, a pause apart → removed as in §7. A test's or a template's sandbox younger than five (thirty) minutes is left alone: it may be one a command run by hand is making now, in another process — that is the guard between `running-man-worker check` by hand and the service's sweep.

**Probes** (the full check; when it is made: [launch-method.md](./launch-method.md) §5.3 — never by the clock): two sandboxes `rm-<mark>-probe-<stamp>-a|b` where the host's maximum for the kind is above 1, else **one** (`-a`; there is no neighbour to test, and `sep.peer = not_applicable`), made as §5 step 1 (no folder; with the switch, their own empty folders), measured as [launch-method.md](./launch-method.md) §5 says — **by data, never by connecting** — and removed. Inside each, additionally: `printenv SSH_AUTH_SOCK` empty, and no socket whose name looks like an agent's or that answers `ssh-add -l` (where the image has it) among `timeout 30 find / \( -path /proc -o -path /sys \) -prune -o -type s -print` — every filesystem, because `/run`, `/tmp` and `/dev/shm`, where a forwarded socket would be, are filesystems of their own and `-xdev` from `/` never looks there → else held, `host_agent_reachable`; a search that did not end with 0 or 1, or that found as many sockets as are read (200), is "not measured" and holds. The two questions a job is watched by (`alive`, `job`) are asked once in probe A and must each answer "not running" in the script's own line: an image without `pgrep` holds here (`cannot_ask_runner`) instead of leaving a runner that can never be seen to end; **the listener inside probe B** is the first of `python3`, `socat`, `nc` that the image holds and that starts, and B's address the first answer of `python3`, `ip -4 -o addr show scope global`, `/etc/hosts` (the line of the sandbox's own name), `hostname -i` — the stock image was reported (2027-01-01) to hold `python3` and `socat` and neither `nc` nor `hostname`. The script prints `listener=<program|none>`, `addr=<address>`, `addr_from=<source|none>` and its closing line; the check has a line of its own saying which were used. No listener, no address, an answer that cannot be read, or a listener that did not hear its own sandbox → the neighbour is "not measured", held (`separation_not_measured`) with a note naming which (`no_inner_listener`, `inner_address_unread`, `inner_listener_unread`, `inner_listener_deaf`); `/proc/mounts` (the image has no `mount`, reported) holds no shared folder but `ws` and `/etc/resolv.conf` → else held, `host_path_mounted`.

## 9. The allow list

The default list has two parts, per sandbox: GitHub's own (below), and — by the owner's decision of 2027-01-01, D11 — what a typical image build fetches (§9.1). What a job was reported to need of GitHub, turned into the first part:

| Name | For | Basis |
| --- | --- | --- |
| `github.com` | checkout, the runner's own calls | reported; GitHub's list |
| `api.github.com` | the API, most actions | GitHub's list (not seen needed by the proof's job) |
| `codeload.github.com` | downloading actions | GitHub's list (the proof's job used none) |
| `*.actions.githubusercontent.com` | covers the reported `broker`, `run`, `token`, `results-receiver`, `pipelinesghubeus24`, `run-actions-2-azure-eastus`, and whichever region comes next | reported names; one-level wildcard form read in the rule syntax; ◇ P-SBX-21 that it matches |
| `productionresultssa4.blob.core.windows.net` | job logs, summaries, artifacts, caches — for the one account seen used | reported (first round). **Not the pattern**, though it was reported accepted (P-SBX-21): see below |
| `release-assets.githubusercontent.com` | public release files: `setup-*` actions, and the runner's own archive | the owner's decision, 2026-12-30 |

**As built, after the second review and the owner's decision on `release-assets`: four names, one pattern, one exact storage name (6 entries of GitHub's own; the nineteen of §9.1 follow them).** The pattern `*.actions.githubusercontent.com` is under a domain that is GitHub's alone; its `*` stands for one label and never for a dot (reported: `a.b.actions…` is refused). **There is no pattern for log storage**, although the tool was reported to accept `productionresultssa*.blob.core.windows.net`: storage account names are first come, first served, so that pattern would also match an account anybody registered, and a job could send data there. Log storage is on the list by the one account the first round recorded as *seen* (`productionresultssa4.blob.core.windows.net`); the other nineteen names of that round were allowed without being seen and are not on it. The cost is known: a job whose log goes to another account passes without a log until the owner allows that exact name. `--wildcards none` writes the six reported Actions names out instead of the pattern (11 entries of GitHub's own).

**`release-assets.githubusercontent.com` is on it — the owner's decision** (asked "should it be allowed by default", answered yes, 2026-12-30): the exact name, never a pattern. It is the host public release files are served from: `setup-*` actions work, and a job can fetch any public release file. **Not on it**: `objects.githubusercontent.com`. The sandbox a template is made in is given `github.com` and `release-assets.githubusercontent.com` for the download only; both are taken away and seen to be gone before the save (§4).

### 9.1 What a build fetches (D11, the owner's decision of 2027-01-01)

The owner chose "Also Docker Hub and package registries" over "GitHub essentials only". Built as **nineteen whole host names in eight groups**, in one constant of the worker (`BUILD_GROUPS`, `worker/engine-config.ts`), after GitHub's six on every job's list — 25 entries by default, 30 with `--wildcards none`:

| Group | Names | Basis ([evidence/allow-list-hosts.md](../evidence/allow-list-hosts.md)) |
| --- | --- | --- |
| Docker Hub, pulls | `registry-1.docker.io`, `auth.docker.io`, `production.cloudfront.docker.com` | observed 2027-01-01, from outside a sandbox: the registry, its token service, and where every layer request of three pulls was sent on to |
| GitHub's container registry, pulls | `ghcr.io`, `pkg-containers.githubusercontent.com` | observed; also on GitHub's own list ([research.md](../research.md) R1) |
| npm | `registry.npmjs.org` | observed: metadata and archive from the one name |
| PyPI | `pypi.org`, `files.pythonhosted.org` | observed |
| Debian and Ubuntu (apt) | `deb.debian.org`, `security.debian.org`, `archive.ubuntu.com`, `security.ubuntu.com`, `ports.ubuntu.com` | **NOT VERIFIED**: the names those images are configured with; not reachable from where the list was written |
| Alpine (apk) | `dl-cdn.alpinelinux.org` | **NOT VERIFIED**: the same |
| Go | `proxy.golang.org`, `sum.golang.org` | observed |
| Rust | `crates.io`, `static.crates.io`, `index.crates.io` | observed |

The layer host Docker published before, `production.cloudflare.docker.com`, was on the list as first built and **was removed by the owner on 2027-01-01** ("Sure, remove that"): no pull that was tried was sent to it.

Rules of the list:

- **Whole names only.** No pattern is among them and none may be added: the wrapper lets through a whole name or the one pattern of GitHub's Actions service, and a test holds that each of the nineteen is a name `engine allow` itself would take. Log storage is untouched: exact names only (D16).
- **One place.** The constant is the only place a registry is named in the worker. `engine allow --list` prints it by group; the guide's block is held to it by a test; a test file writes the names out a second time so that a change is seen.
- **When they are allowed.** After the runner is in the sandbox and was verified: while a runner is downloaded, the sandbox still has the two names of the download and nothing else. A template's sandbox is never given them.
- **Not removable per host.** The design has a way to add (`engine allow`) and none to take a name of the release off. None was built for this.
- **By host name only.** A rule is `policy allow network --sandbox <name> <host>`: the worker passes no port and no scheme, and the wrapper refuses a target with a port (but the probe's `localhost:<port>`). What the tool does with a bare name on port 80 was never reported: whether `apt`, which fetches over plain HTTP by default, works as the list stands is **NOT VERIFIED** (acceptance row B-33b). If a bare name covers every port, a job may talk to these hosts unencrypted.
- **None of it was tried in a sandbox** (acceptance row B-33a).

**What the list costs**, said in the guide in these terms: every job of the kind can reach every one of these hosts; a job can therefore send data to them — npm, PyPI, crates.io and the container registries take an upload from whoever holds a token, which the job would have to hold; the list cannot be narrowed on one host; a private registry is added by its name with `engine allow`, with every name it sends downloads on to.

**Keeping it from going stale.** The numbered storage hosts and regional hosts are GitHub's to change.

- The list is a constant of the worker release, versioned with it; `engine allow <name>` adds to it on the machine; `engine allow --list` shows both parts.
- **After every job, before the sandbox is removed, the worker reads that sandbox's own blocked connections** (`policy log <name> --json`: an object whose `blocked` lists entries with `host` — with its port — `rule`, `reason`, `count`; reported, P-SBX-21. Any other shape, or no output, is "could not be read", never "nothing was blocked") and keeps, on the machine, the distinct names and counts of the last 20 jobs.
- A blocked name **shaped like** `productionresultssa<digits>.blob.core.windows.net`, or under `actions.githubusercontent.com`, is reported to the server as a **kind** and a count — never as free text a job could choose: `egress_blocked = log_storage:<n>` or `actions_service:<n>`. Anything else is counted as `other:<n>`.
- **What the user sees**: a job that passes **with no log at GitHub** (reported: blocked log storage loses the log, and the job still passes). On the dashboard, on the host's engine offering: "Outgoing: 1 connection to what looks like GitHub's log storage was blocked in the last jobs. A job's log may be missing. On the host: `running-man-worker engine blocked`." That command lists the exact names. It calls a name GitHub's, and prints the `engine allow` line for it, only when it is under `actions.githubusercontent.com`; a storage name is shown as a plain blocked host, with the sentence that anybody can register an account under such a name.
- No command of the worker allows a pattern for storage (`engine allow` takes whole names; the wrapper refuses every pattern but the one above). `engine allow` also refuses names of local networks (one label; `.local`, `.lan`, `.home`, `.arpa`, `.corp`, `.internal`, …) and a name that leads, when the command is run, to a loopback or private address — looked up once, not again.

The worker never adds `localhost` (except the one control rule of [launch-method.md](./launch-method.md) §5.2, for one port, on a sandbox under test: a probe, or a job's own sandbox before it is given its runner — taken away and seen to be gone before anything else is allowed), an address in a private range, or `*`.

The guide says, in these words: names are matched as the connection claims them; a job can reach an address that an allowed name shares; a name not on the list does not resolve; UDP and ICMP are off; every registry and package source that is not one of the nineteen names of §9.1, and the owner's network, are not reachable unless added.

## 10. What the worker never does with `sbx`

Sign in or out; change a setting, the preset or a rule that is not scoped to its own sandbox; store or read a credential (`secret set`, values); publish a port; mount anything (by a switch: one empty folder of its own making); use `--cloud`; touch a sandbox, template or folder it did not make; start, stop or restart the daemon; take a rule away without `--force`, or take one for gone without asking afterwards.

## 11. Measured for the offering

`tool = sbx <version>`, `uname`, `runner_elf`, `page_size`, `inner_engine`, `engine_is_hosts`, `host_mounts`, `host_agent = not_reachable | reachable`, `own_kernel = by_method` on a Mac, the `sep.*` findings by data, `egress`, `egress_names` (6 by default: four names, one pattern and one exact storage name, plus the owner's own), `egress_blocked` (kinds and counts), `cpus`, `memory_mb`, `survives_worker` (◇ `yes` only once a real job has been seen to outlive a real worker restart; until then `not_measured`).

## 12. Sizes, as reported, for the guide

About 0.8 GB of the host's memory per **idle** sandbox with a 4 GiB limit (230 MB with none, 1006 MB with one, 1792 MB with two); up to its limit under load. The image 978 MB once; a sandbox with the runner about 320 MB. Create about 1.85 s, remove about 0.3 s, the first create 15.5 s with the download.
