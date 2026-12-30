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
| a preset is set, and which | `policy ls --format json` | none, or unreadable → `engine_policy_not_set`; the rule `default-deny-all` present (reported name) → deny by default; anything else → **held, `engine_egress_not_limited`**: with a policy that allows by default the allow list restricts nothing. Read again at every launch |
| **agent forwarding is off** | `settings get ssh.agentForwardingEnabled` | anything but the word `false` → **held, `host_agent_forwarded`**; and `settings get ssh.agentSocketPath` must print an explicit empty value (`""`, `null`) — a fixed socket path would be forwarded whatever the client's environment says. **No output at all is not "unset"**: it is "could not be read", and holds |
| **no credential stored for all sandboxes** | `secret ls --global --json` (names only; the tool never prints values) | any entry, or an answer that is not a list (no output included) → **held, `host_credential_injectable`**. The flag is read from the CLI reference; ◇ that an empty answer means no injection is P-SBX-19 |
| the template is there | `template ls --format json` | the name of §4 absent → `template_missing` |
| the probes | §8 | [launch-method.md](./launch-method.md) §5 |

## 4. The runner image: a prepared template, built by a worker command the operator runs

**Decided**: the runner is **inside a prepared template**, not downloaded per job. A download per job costs time on every job and needs two more hosts on every job's allow list (`objects.githubusercontent.com`, `release-assets.githubusercontent.com`); a template costs one build.

**As built (the template command, T042, is not built)**: without a template each sandbox downloads the runner in `ready`, before anything is registered. It does so while the sandbox may reach **only `github.com` and `release-assets.githubusercontent.com`**, both of which are on a job's list anyway; the rest of the list is applied after the archive's SHA-256 was verified. `objects.githubusercontent.com` is on no list of the build: if GitHub serves the archive from it the launch fails closed, and the operator decides (`engine allow`). No rule is ever removed by the worker, because no command of the tool for that is known to this build.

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

One fresh sandbox per runner, **never reused**: files persist between jobs in one sandbox (reported). In this order; any failure runs §7 for that sandbox.

**Step 1 — the folder.** `sbx run -d` with no path mounts the current folder read-write (reported); a sandbox made by `sbx create` stops about 32 s after its last session and kills what runs in it (reported). So the sandbox is made by `run -d`, and given a folder that holds nothing:

- Path: `<the worker's state directory>/engine-sbx/<runner id>/ws`. `engine-sbx/` is created by `enable` with mode `0700`, owned by the worker's account.
- `<runner id>/` is created with an exclusive `mkdir`, mode `0700`: if it exists, the launch fails — it is never adopted. `ws/` is created inside it the same way.
- Immediately before step 2 the worker checks, and fails the launch otherwise: `ws` is a directory and not a symbolic link (`lstat`); it is owned by the worker's account; its mode is `0700`; it has no entries; every parent up to the state directory is owned by the account and not writable by group or others.
- The worker writes nothing into it, ever, and reads nothing from it, ever.

*Why nothing of the host's is in it*: it did not exist before this launch (exclusive creation); nobody but the worker's account can have put anything in it (the parents' modes); the worker puts nothing in it; it was seen empty at the moment of use; an empty directory has no hard link to anything; and the tool does not follow a symbolic link that leaves the workspace (read). What the job writes there lands on the host's disk and is the job's own: §7 deletes it without following links, without reading or running any of it.

*What it does give the job*: the folder's absolute path (it is mounted under the same path, so the job learns the account's name), and room on the host's disk without a bound of the worker's making. Both go away if P-SBX-20 shows a sandbox made with no folder can be kept detached; the contract then drops the folder.

**Step 2 — make.**

```text
<sbxPath> run -d --no-input --no-progress --name rm-<mark>-<runner id>
          --cpus <n> --memory <m>m --page-size 4k --skills=off --pull never
          --template running-man/runner:<…> shell <ws>
```

with the child's working directory also `<ws>`. No `-e`, no `--env-file`, no `--mount`, no `--volume`, no `--publish`, no `--kit`, no `--clone`, no second path. Reported for the stock image: about 1.85 s.

**Step 3 — allow.** The names of §9, each `policy allow network --sandbox rm-<mark>-<runner id> <name>`. The worker **may** set rules scoped to a sandbox it made: they are not settings of the installation, they exist only for that sandbox, and the tool removes them with it (read; reported gone in P-SBX-17). It never sets a rule without `--sandbox`, never the preset, never a setting.

Steps 1–3 are the method's `ready` (before the claim): a sandbox that cannot be made costs no registration at GitHub. At about two seconds they fit any launch ticket; no longer ticket is asked for.

**Step 4 — run** (after the claim):

```text
<sbxPath> exec -i --no-progress rm-<mark>-<runner id> /bin/bash -c '<the fixed launcher>'
```

with the one-job configuration and a newline written to the child's standard input, then closed (reported to arrive intact at 4096 characters, with no trace in any log searched).

**The fixed launcher** is a constant of the worker, the same bytes for every job, holding no secret:

```text
unset GH_TOKEN GITHUB_TOKEN SSH_AUTH_SOCK; export DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1; IFS= read -r ACTIONS_RUNNER_INPUT_JITCONFIG && export ACTIONS_RUNNER_INPUT_JITCONFIG && exec /home/agent/actions-runner/run.sh
```

- The configuration is never in `argv`, in the `sbx` child's environment, in `sbx run`, or in a file.
- `GH_TOKEN` in a sandbox is a placeholder of the tool's, not a token (reported). It is unset so that the runner and the job's tools do not present it; that is tidiness, not the control. The control is §3: nothing stored for the proxy to put in its place.

## 6. Observe, and what an exit code is worth

**The exit code of `sbx exec` says nothing about the outcome**: it was 0 when the runner was refused by GitHub and 0 when the job failed (reported). So:

- **Whether the runner has ended**: the `sbx exec` child returning, **confirmed** by `exec … /bin/sh -c 'pgrep -x Runner.Listener >/dev/null 2>&1; echo "alive=$?"'`. Ended means: that command exited 0 **and** printed exactly `alive=1`; or `ls --json` was read and the sandbox is absent or in a state known to be stopped. Everything else — the command failing (most tools fail with 1, which is also what a bare `pgrep` says for "none"), another number, no output, a list that cannot be read, a state named in a word this release does not know — is "cannot tell": asked again, and nothing is removed. The search is by exact name (`-x`) because under a shell that does not `exec` its last command (`dash`) the asking `sh -c` is itself a process whose command line holds the pattern, and a search of command lines (`-f`) finds it. After a worker restart there is no child to wait for: `wait` polls the same question.
- **Every question asked inside a sandbox is answered so**: by a line the script itself prints (`end=mounts rc=0`, `download=verified`, `job=1`). An exit status alone is never read as an answer.
- **How the runner or its job ended**: never from this method. As for containers, the server's record and GitHub say: whether the runner registered and came online, whether it took a job, and that job's conclusion. The method reports the exit code it saw as what it is; nothing in Running Man reads success from it.
- **A launch that never started**: `sbx` exit 125 (the sandbox could not be used) or 127 (no runner program) is `neverStarted`, reported as the exit status and fixed words only — **nothing the tool printed**, because it was given the configuration and may repeat any part of it. A runner that started and was refused by GitHub looks like a clean exit here; the server sees a runner that never came online and records the launch as failed, as it does today.
- **What exists**: `ls --json` — names and state.
- **A job is executing**: `exec … 'pgrep -x Runner.Worker >/dev/null 2>&1; echo "job=$?"'`; `job=0` → running, `job=1` → none, anything else → `unknown`.

## 7. Remove

1. `rm --force rm-<mark>-<runner id>` — by the exact name of an instance that is ours ([launch-method.md](./launch-method.md) §3). Reported: about 0.3 s; the scoped rules go with it.
2. Then the folder: `<state>/engine-sbx/<runner id>` removed recursively, entry by entry, never following a symbolic link, never crossing onto another filesystem, and only if its real path is inside `engine-sbx/`. **Only once the sandbox was seen to be gone** (`ls --json` read, and the name absent): a sandbox that may be alive can change the folder under the delete, so after a removal that failed, or a list that cannot be read, the folder is left for a later sweep.

Never `rm --all`, `prune`, `reset`, `policy reset`: each acts on things the worker did not make.

## 8. Sweep, and the probes

**Sweep**: `ls --json`; for each name with this host's mark: ours and over → §7; ours and serving → kept, reported; the mark but no record, and older than ten minutes → removed and reported as a leftover; no mark → not ours. Then every directory under `engine-sbx/` with no sandbox of its name → removed as in §7.

**Probes**: two sandboxes `rm-<mark>-probe-<stamp>-a|b`, made as §5 steps 1–2 with their own empty folders, measured as [launch-method.md](./launch-method.md) §5 says — **by data, never by connecting** — and removed. Inside each, additionally: `printenv SSH_AUTH_SOCK` empty and no socket file found (`find / -xdev -type s`, minus the tool's own, listed from P-SBX-18) → else held, `host_agent_reachable`; `/proc/mounts` (the image has no `mount`, reported) holds no shared folder but `ws` and `/etc/resolv.conf` → else held, `host_path_mounted`.

## 9. The allow list

What a job was reported to need, turned into the default list, per sandbox:

| Name | For | Basis |
| --- | --- | --- |
| `github.com` | checkout, the runner's own calls | reported; GitHub's list |
| `api.github.com` | the API, most actions | GitHub's list (not seen needed by the proof's job) |
| `codeload.github.com` | downloading actions | GitHub's list (the proof's job used none) |
| `*.actions.githubusercontent.com` | covers the reported `broker`, `run`, `token`, `results-receiver`, `pipelinesghubeus24`, `run-actions-2-azure-eastus`, and whichever region comes next | reported names; one-level wildcard form read in the rule syntax; ◇ P-SBX-21 that it matches |
| `release-assets.githubusercontent.com` | tool caches of `setup-*` actions | reported; GitHub's list |
| `productionresultssa0.blob.core.windows.net` … `productionresultssa19.blob.core.windows.net` (20 names) | job logs, summaries, artifacts, caches | reported: number 4 was seen; 0–19 were allowed |

25 names. Not on it: `objects.githubusercontent.com` (only the runner's download, which the template did once).

**Keeping it from going stale.** The numbered storage hosts and regional hosts are GitHub's to change.

- The list is a constant of the worker release, versioned with it; `engine allow <name>` adds to it on the machine; `engine allow --list` shows both parts.
- **After every job, before the sandbox is removed, the worker reads that sandbox's own blocked connections** (`policy log <name> --type network --json`, read from the CLI reference; ◇ its fields are fixed by P-SBX-21) and keeps, on the machine, the distinct names and counts of the last 20 jobs.
- A blocked name that fits `productionresultssa<digits>.blob.core.windows.net` or `*.actions.githubusercontent.com` is reported to the server as a **kind** and a count — never as free text a job could choose: `egress_blocked = log_storage:<n>` or `actions_service:<n>`. Anything else is counted as `other:<n>`.
- **What the user sees**: a job that passes **with no log at GitHub** (reported: blocked log storage loses the log, and the job still passes). On the dashboard, on the host's engine offering: "Outgoing: 1 connection to GitHub's log storage was blocked in the last job. Its log may be missing. On the host: `running-man-worker engine blocked`." That command lists the names and prints the `engine allow` line for each that fits GitHub's patterns.
- The owner may instead choose the wide form GitHub itself documents, `*.blob.core.windows.net` (decision D16): nothing goes stale, and a job can then send data to any storage account of that cloud, its own included.
- ◇ If P-SBX-21 shows `productionresultssa*.blob.core.windows.net` is accepted, the twenty names become that one.

The worker never adds `localhost` (except the one control rule of [launch-method.md](./launch-method.md) §5.2, for one port, on a probe sandbox), an address in a private range, or `*`.

The guide says, in these words: names are matched as the connection claims them; a job can reach an address that an allowed name shares; a name not on the list does not resolve; UDP and ICMP are off; Docker Hub, package registries and the owner's network are not reachable unless added.

## 10. What the worker never does with `sbx`

Sign in or out; change a setting, the preset or a rule that is not scoped to its own sandbox; store or read a credential (`secret set`, values); publish a port; mount anything but the empty folder; use `--cloud`; touch a sandbox, template or folder it did not make; restart the daemon (it may start it once if stopped).

## 11. Measured for the offering

`tool = sbx <version>`, `uname`, `runner_elf`, `page_size`, `inner_engine`, `engine_is_hosts`, `host_mounts`, `host_agent = not_reachable | reachable`, `own_kernel = by_method` on a Mac, the `sep.*` findings by data, `egress`, `egress_names = 25`, `egress_blocked` (kinds and counts), `cpus`, `memory_mb`, `survives_worker` (◇ `yes` only once a real job has been seen to outlive a real worker restart; until then `not_measured`).

## 12. Sizes, as reported, for the guide

About 0.8 GB of the host's memory per **idle** sandbox with a 4 GiB limit (230 MB with none, 1006 MB with one, 1792 MB with two); up to its limit under load. The image 978 MB once; a sandbox with the runner about 320 MB. Create about 1.85 s, remove about 0.3 s, the first create 15.5 s with the download.
