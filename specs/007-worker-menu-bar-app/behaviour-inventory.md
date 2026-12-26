# Behaviour Inventory: the 0.4.0 worker

**Purpose**: spec FR-044 and SC-009. Every behaviour of the old worker (`worker/` at `2ac1422`, version 0.4.0), where it is specified, which of the old worker's tests covers it, and which test of the new engine must cover it. Nothing is removed from `worker/` until every row has a passing new test or is an approved documented change, and the live qualification has passed (FR-059).

**How it was built**: by reading every file under `worker/` and every test under `worker/*.test.ts`, `tests/` and the `shared/` modules the worker imports, on 2026-12-26 — not from the specifications and not from memory. Where the code does something no test covers, the "old test" column says **none** and the row is still carried over: an untested behaviour is still a behaviour.

**How to read it**

- **Specified in**: `002`, `003`, `004` are the feature directories; `cli` and `api` are their `contracts/worker-cli.md` and `contracts/worker-api.md`; `G n` is ordering guarantee *n* of the worker API.
- **Old test**: file and the test's own name (shortened). All under `worker/` unless a path is given.
- **New test**: the test of the new engine that must exist, as `crate/module: name`. The implementing task writes it and puts the marker `// inventory: B-nnn` on it; `scripts/check-inventory.ts` (task T020) fails while any id below has no marker in `app/` and is not marked as a documented change.
- **Δ**: `=` same behaviour · `Δ` documented change (listed again at the end, with the reason) · `+` kept and additionally fixed.

No new test exists yet. Every "New test" cell is a commitment, not a result.

## A. Command line (`worker/main.ts`)

| Id | Behaviour | Specified in | Old test | New test | Δ |
| --- | --- | --- | --- | --- | --- |
| B-001 | Exit codes: 0 ok, 1 error, 2 refused or invalid, 3 a check failed | 002 cli | `pair.test.ts`, `check.test.ts`, `cleanup.test.ts` (throughout) | `cli/exit: the four codes and nothing else` | = |
| B-002 | `--version` prints the version and exits 0; `--help` prints the usage and exits 0 | 002 cli | `pair.test.ts` "prints the version and usage" | `cli/args: version and usage` | Δ1 |
| B-003 | An unknown command, a missing argument, an unknown option, or `limit` with two values prints the usage on standard error and exits 2 | 002 cli | `pair.test.ts` "prints the version and usage"; `main.test.ts` "rejects an unknown store" | `cli/args: anything unrecognised is usage and 2` | = |
| B-004 | Human-readable lines on standard output, errors on standard error | 002 cli "Output rules" | `pair.test.ts`, `limit-command.test.ts` (out / err asserted separately) | `cli/io: results on stdout, problems on stderr` | = |
| B-005 | `SIGINT`, `SIGTERM` and `SIGHUP` all request an orderly stop of `run` | 002 cli, 004 cli | none for the handlers themselves (`tests/integration/shutdown.test.ts` aborts the signal the handlers would abort) | `cli/signals: each of the three signals stops the built engine` (spawns the binary) | = |
| B-006 | `status` when not paired prints "Not paired.", then the local state and the service state, and exits 0 | 002 cli, 003 cli | `limit-command.test.ts` "status shows the maximum and the runner containers present" | `cli/status: unpaired` | = |
| B-007 | `status` when paired prints: host id, server, state file, credential store, a credential problem if any, last contact (time, ok or failed, message) or "never", last reconciliation and cause or "never", outcomes waiting, local maximum, isolation measurement with its time, runner containers present (or "unknown" when the engine does not answer), service state | 002–004 cli | `loop.test.ts` "status shows the latest contact, not the first"; `main.test.ts` "status shows the last reconciliation and what is waiting to be sent"; `limit-command.test.ts` "status shows what was measured about isolation, and when" | `cli/status: every line of 0.4.0, in order` | = |
| B-008 | `status` reads the credential, which moves a token an earlier version left in the state file | 004 cli | `main.test.ts` "a token an earlier version left in the file is moved…" | `engine/credential: status migrates too` | = |
| B-009 | `limit` prints the local maximum and where it is stored; a warning from an unreadable file goes to standard error | 003 cli | `limit-command.test.ts` "prints 1 by default, and sets 1 to 8" | `cli/limit: show` | = |
| B-010 | `limit <n>` accepts exactly one digit 1–8, writes it, says so; anything else exits 2 and changes nothing; works unpaired | 003 cli | `limit-command.test.ts` "prints 1 by default, and sets 1 to 8" | `cli/limit: set and refuse` | = |
| B-011 | `limit` and `limit <n>` above 1 print, on standard error, a warning when the latest measurement is `not_isolated`, a note when `unknown` or absent (naming `check`), nothing when `isolated`; the limit is set either way | 003 cli (FR-036 revised) | `limit-command.test.ts` three isolation tests | `cli/limit: warns and never refuses` | = |
| B-012 | `unpair` deletes the Keychain item (unless the store is the file), the state file, last contact, last reconciliation and the journal; says to revoke in the dashboard; mentions `service uninstall` if the service is installed; exits 0 even when not paired | 002 cli, 004 cli | `main.test.ts` "…unpair takes it and the journal away"; `state.test.ts` "is removed by unpair" | `cli/unpair: removes exactly these` | = |
| B-013 | `unpair` leaves `limits.json`, `isolation.json` and `service.json` in place | (code only: `state.ts` `deleteState`) | none | `cli/unpair: leaves the machine's own settings` | = |
| B-014 | `service logs -n <lines>`: a value that is not a positive whole number falls back to 100 | 004 cli | none | `cli/args: lines defaults to 100` | = |

## B. Pairing, the credential and state files

| Id | Behaviour | Specified in | Old test | New test | Δ |
| --- | --- | --- | --- | --- | --- |
| B-020 | `pair` refuses (2) when already paired, before anything else | 002 cli | none (code: `main.ts` `pair`) | `cli/pair: refuses when paired` | = |
| B-021 | The pairing token is `rmpair1.` + base64url of `{url, code}`; anything else is "Not a valid Running Man pairing token" (2) | 002 api | `shared/protocol.test.ts` | `protocol/pairing: vectors` (shared vectors) | = |
| B-022 | The server address must be `https://`; `http://` only for `localhost`, `127.0.0.1`, `[::1]` and only with `--allow-insecure-loopback`; an address with user or password is refused | 002 cli | `pair.test.ts` "refuses a plaintext server URL"; `client.test.ts` "accepts loopback http only with the flag" | `protocol/url: vectors`; `engine/client: refuses plaintext` | = |
| B-023 | `--ca-cert <file>`: the path is resolved to absolute, the file read at pairing and again at every `run`, and used as the only extra trust root | 002 cli | `client.test.ts` "authenticates, refuses redirects and passes a private CA"; `pair.test.ts` "pairs with a measured description…" | `engine/client: private CA`; `cli/pair: stores the absolute path` | = |
| B-024 | With the Keychain store, a throw-away item is written and removed **before** the single-use code is spent; if that fails nothing is paired, exit 2, and the message names `--token-store file` | 004 cli | `main.test.ts` "a Keychain that will not keep it stops pairing before the code is spent" | `cli/pair: probes the store first` | = |
| B-025 | `pair` sends a measured description: display name (`hostname`), SHA-256 of the hardware UUID (`ioreg`, never the UUID itself), model, chip, OS version, hardware architecture (measured), worker version | 002 api | `facts.test.ts` "hashes the hardware UUID and never returns it"; `pair.test.ts` "pairs with a measured description…" | `engine/facts: describe_host`; fixture `pair.request` | = |
| B-026 | On success: the token goes to the Keychain (service `io.get2know.running-man.worker`, account = host id) or, with `--token-store file`, into `worker.json`; `worker.json` holds `url`, `hostId`, `caCertPath?`, `tokenStore` (and `token` only for the file store); three lines are printed | 004 cli | `main.test.ts` "is the Keychain by default…", "is the private file only when asked for" | `cli/pair: where the credential goes` | = |
| B-027 | Pairing failure: exit 2 when the server answers below 500 (refused code), exit 1 otherwise (unreachable) | 002 cli | `pair.test.ts` "exits 2 when the server refuses the code", "exits 1 when the server cannot be reached" | `cli/pair: 2 for refused, 1 for unreachable` | = |
| B-028 | A non-JSON-object answer (a proxy's sign-in page) is an error naming the proxy exemption, never a pairing | 002 api | `pair.test.ts` "does not claim to be paired when a proxy answers…"; `client.test.ts` "does not take a sign-in page for an answer" | `engine/client: a sign-in page is not an answer` | = |
| B-029 | `--token-store` accepts only `keychain` or `file`; default `keychain`; the Keychain is never fallen back from silently | 004 cli | `main.test.ts` "rejects an unknown store" | `cli/pair: store values` | = |
| B-030 | Keychain write: `/usr/bin/security -i` with `add-generic-password -U -s … -a … -w <secret>` on **standard input**; then read back with `find-generic-password … -w` and compared; a mismatch is an error that never quotes the secret | 004 cli, 004 R12 | `keychain.test.ts` "stores through standard input…", "fails clearly, without quoting the secret…" | `platform/macos/keychain: stdin, read back, no secret in the error` | = |
| B-031 | Keychain account and secret must match `^[A-Za-z0-9_-]+$` or nothing is run | 004 R12 | `keychain.test.ts` "refuses, before running anything…" | `platform/macos/keychain: refuses odd shapes` | = |
| B-032 | Keychain read: `find-generic-password -s … -a … -w`; one trailing newline removed; empty or failure → not readable | 004 cli | `keychain.test.ts` (read paths) | `platform/macos/keychain: read` | = |
| B-033 | `security`, `launchctl`, `id` are run by full path (`/usr/bin/security`, `/bin/launchctl`, `/usr/bin/id`), never through `PATH` | 004 cli | `keychain.test.ts`, `service.test.ts` (argv asserted) | `platform/macos: full paths only` | = |
| B-034 | Loading the credential: store `file` → the token from `worker.json` (error if missing); a token found in `worker.json` under the Keychain store is written to the Keychain first and removed from the file only after that succeeded (otherwise the file is left and nothing starts); otherwise read from the Keychain, with an error that mentions unlock / SSH / `unpair` | 004 FR-045 | `main.test.ts` "a token an earlier version left in the file is moved, and only once it is safely there" | `engine/credential: the three paths` | = |
| B-035 | State directory `~/.config/running-man`, mode 0700; every state file written 0600 through a temporary file renamed into place; an existing file's mode is tightened | 002 cli, 004 data-model | `state.test.ts` "is stored in … mode 0600", "tightens the mode of an existing file"; `limits.test.ts` "is kept in a private file" | `engine/state: private and atomic` | = |
| B-036 | A corrupt state file is an error naming the file, never "not paired" | 002 | `state.test.ts` "reports a corrupt file instead of treating it as unpaired" | `engine/state: corrupt is not absent` | = |
| B-037 | Local maximum: absent → 1; unreadable or not a whole number 1–8 → 1 with a warning (printed once per distinct warning by `run`); written only as 1–8 | 003 cli | `limits.test.ts` (three tests) | `engine/limits: read and write` | = |
| B-038 | Only one `run` per user on a machine: an exclusive SQLite transaction on `~/.config/running-man/run.lock`, released when the process ends however it ends; the second exits 2 with a message and touches nothing | 002 cli | `loop.test.ts` "a second run on the same Mac is refused and leaves the first one's container alone" | `engine/lock: second refused`; cross-language `e2e/lock: old and new exclude each other` | = |
| B-039 | Last contact, last reconciliation and last isolation are saved for `status`; failing to write them never ends `run` | 004 cli | `loop.test.ts` "goes on when the last contact cannot be recorded" | `engine/status_files: a write failure is ignored` | = |
| B-040 | A stored isolation measurement that does not parse is treated as none | 003 | none (code: `state.ts` `loadLastIsolation`) | `engine/state: malformed isolation is none` | = |

## C. Checks and measurement (`worker/facts.ts`, `check`)

| Id | Behaviour | Specified in | Old test | New test | Δ |
| --- | --- | --- | --- | --- | --- |
| B-050 | Host facts by measurement: `sysctl -n hw.optional.arm64`, `uname -m`, `sysctl -n sysctl.proc_translated`, the process's own architecture, `sysctl -n machdep.cpu.brand_string`; an "unknown oid" answer is a value (null), not an error | 002 R7 | `facts.test.ts` "passes a native Apple Silicon Mac…" | `engine/facts: host` + vectors `facts.host` | = |
| B-051 | Engine facts: `docker context inspect` (name, endpoint), `DOCKER_HOST` from the environment, `docker info` (OS type, architecture, server version); an unreadable answer is recorded under `engine_location` / `engine_architecture` with at most 300 characters of what was seen | 002 R7 | `facts.test.ts` (engine cases) | `engine/facts: engine` | = |
| B-052 | Image facts: `docker image inspect`; when absent or not `arm64`, `docker pull --platform linux/arm64` then inspect again; a failed pull is recorded as `pullError`; at most 5 repo digests | 002 R7 | `facts.test.ts` "pulls linux/arm64 when the image is absent" | `engine/facts: image` | = |
| B-053 | Runner program facts: a `--network none` container from the **image id** runs a fixed script printing path, `uname -m` and two bytes of the ELF header | 002 R7 | `facts.test.ts` "passes a native Apple Silicon Mac and probes the image by id" | `engine/facts: runner binary` | = |
| B-054 | Nothing is pulled or run on an engine that already failed the host or engine checks | 002 | `facts.test.ts` "never pulls or runs anything on an engine that already failed" | `engine/facts: no pull on a failed engine` | = |
| B-055 | The runner program is probed only when the image is present, Linux, arm64 and has an id | 002 | `facts.test.ts` | `engine/facts: probe only a verified image` | = |
| B-056 | The verdict is computed from the facts by the same rule as the server's (`evaluate`), giving a status, an observed value and a refusal code per check | 002 `shared/verification.ts` | `shared/verification.test.ts` | `protocol/verification: vectors` (shared) | = |
| B-057 | `check` prints one line per check (`PASS` / `FAIL` / `SKIP`, title, observed, `[code]`), then "Ready: …" or "Refused: <first reason>"; exit 0 or 3 | 002 cli | `check.test.ts` first two tests | `cli/check: lines and exit` | = |
| B-058 | `check --json` prints the facts object (with `isolation` when measured), indented | 002 cli, 003 cli | `check.test.ts` "--json prints the measured facts" | `cli/check: json` + fixture `facts.json` | = |
| B-059 | `check --image <ref>`: a reference that is not valid (for example one that looks like an option) is refused with 2 | 002 cli | `check.test.ts` "refuses an image reference that looks like a flag" | `cli/check: bad reference`; vectors `labels.image_ref` | = |
| B-060 | `check` contacts no server | 002 cli | `check.test.ts` "contacts no server" | `cli/check: no request is made` | = |
| B-061 | After passing checks `check` measures isolation and prints `INFO` / `WARN` / `NOTE` with the observation, and a `Warning:` / `Note:` sentence for the last two; never `FAIL`; the exit code does not depend on it; the result is saved with its time | 003 cli | `check.test.ts` four isolation tests | `cli/check: isolation is information` | = |
| B-062 | Isolation is not measured when a check failed, and what was stored stays | 003 cli | `check.test.ts` "isolation is not measured with an image that failed its checks…" | `cli/check: no probe after a failure` | = |
| B-063 | The id behind an image reference can be read without pulling or running (`docker image inspect` only); null when it cannot | 004 | `facts.test.ts` "inspects only, and says nothing when it cannot" | `engine/facts: image id only inspects` | = |

## D. The isolation probe (`worker/isolation.ts`)

| Id | Behaviour | Specified in | Old test | New test | Δ |
| --- | --- | --- | --- | --- | --- |
| B-070 | Two networks `rm-probe-<tag>-a/-b` labelled `running-man.probe=<time>`; an idle peer on the first (`sleep 60`, `-d --rm`); its IPv4 address read with `docker inspect`; one 3-second connection attempt to port 9 from each network | 003 cli | `isolation.test.ts` first four tests | `engine/isolation: the probe's commands` | = |
| B-071 | Judgement: reached across → `not_isolated`; blocked across and reached within → `isolated`; otherwise `unknown`; a refusal counts as reached | 003 `shared/isolation.ts` | `shared/isolation.test.ts`; `isolation.test.ts` | `protocol/isolation: vectors` (shared) | = |
| B-072 | The probe runs only the verified image id, marked as a probe and never as a runner, with no mount, no privilege, no environment variable | 003 cli | `isolation.test.ts` "runs only the verified image, marked as a probe…" | `engine/isolation: nothing but the verified image` | = |
| B-073 | An address that is not an IPv4 address never reaches a command line; the result is `unknown` | 003 cli | `isolation.test.ts` "an address that is not one never reaches a command line" | `engine/isolation: address shape` | = |
| B-074 | Whatever the probe made is removed by id, container before networks, also when a step fails or throws | 003 cli | `isolation.test.ts` "unknown when an attempt cannot run…", "the removal is attempted by id…" | `engine/isolation: always cleans up` | = |
| B-075 | Before measuring, probe leftovers at least 5 minutes old, or whose mark carries no time, are removed; a probe under way elsewhere is left alone | 003 | `isolation.test.ts` last two tests | `engine/isolation: sweep` | = |
| B-076 | Probe leftovers are swept only before a measurement | (code only) | — | `engine/run: sweeps probe leftovers at start` | Δ4 |
| B-077 | A stored measurement stays valid when the container engine changes | (code only; issue #37) | — | `engine/isolation: a new engine invalidates the measurement` | Δ3 |

## E. `run`: launching a runner (`worker/loop.ts`)

| Id | Behaviour | Specified in | Old test | New test | Δ |
| --- | --- | --- | --- | --- | --- |
| B-080 | `run` refuses (2) when not paired; under the service that is exit 0 with the reason saved (B-171) | 002 cli, 004 cli | `main.test.ts` "run as a service stays stopped…" | `cli/run: not paired` | = |
| B-081 | A `start` whose id, name or image reference does not have the server's shapes is ignored with a log line | 002 | none (code: `begin`) | `engine/launch: ignores odd values`; vectors `labels.*` | = |
| B-082 | A `start` for a runner already being launched is ignored | 002 G1 | none | `engine/launch: a repeated start is ignored` | = |
| B-083 | Launch order: measure all facts → (limit check) → claim with the facts and the session id → network create → `docker run` → report `container_started` → wait → report `container_exited` → clean up → report `cleanup` | 002 api, cli | `loop.test.ts` "runs exactly the allowed container by image id, then cleans up" | `engine/launch: the whole sequence`; e2e `launch_to_completion` | = |
| B-084 | The claim is made even when the local verdict fails, so that the server records the refusal; each local refusal is logged | 002 | `loop.test.ts` "claims after a failed local check so the server records the refusal" | `engine/launch: claims after a local refusal` | = |
| B-085 | A refused claim is logged and nothing is started | 002 api | `loop.test.ts` (same test) | `engine/launch: refused claim` | = |
| B-086 | If the claim's image id differs from the one verified, or the local verdict failed, `start_failed` is reported and cleanup confirms nothing is left | 002 | `loop.test.ts` "confirms that nothing is left when the claim does not match…" | `engine/launch: mismatch` | = |
| B-087 | The container: `docker run --rm --name <name> --platform linux/arm64 --label running-man.runner=<id> --label running-man.host=<hostId> --network rm-<id> -e ACTIONS_RUNNER_INPUT_JITCONFIG <image id> /home/runner/run.sh`; the launch configuration only in the child's environment | 002 cli, 003 cli, 004 cli | `loop.test.ts` "runs exactly the allowed container…"; `docker.test.ts` | `engine/docker: run_runner argv and env` | = |
| B-088 | One network per runner (`rm-<id>`, labelled); a failure to create it is `start_failed` with at most 400 characters of the reason, then cleanup | 003 cli | `loop.test.ts` "keeps each on its own network…" | `engine/launch: network` | = |
| B-089 | `container_started` is reported with the container id once the container is listed; a container too short-lived to be seen is reported started with its name | 002 api | `loop.test.ts` first test | `engine/launch: started is reported` | = |
| B-090 | `docker run` exiting 125, 126 or 127 with no container seen is `start_failed`; the reason has the launch configuration replaced by `[redacted]` and is at most 400 characters | 002 | `loop.test.ts` "reports a container that could not be started" | `engine/launch: docker's own failure` | = |
| B-091 | Any other end is `container_exited` with the exit code, then cleanup | 002 api | `loop.test.ts` first test | `engine/launch: exit is reported` | = |
| B-092 | A stop that arrives before the container exists: the container is removed as soon as it is seen; before `docker run`, the launch ends with `container_exited 0` and cleanup | 002 | `loop.test.ts` "handles stop" | `engine/launch: stop before the container` | = |
| B-093 | A new `start` is accepted while the previous launch is still reporting how it ended | 003 | `loop.test.ts` "runs a start that arrives while the previous launch is still winding down" | `engine/launch: overlap` | = |
| B-094 | Every log line about a runner starts with its name | 003 cli | `loop.test.ts` (log assertions) | `engine/log: runner lines are prefixed` | = |
| B-095 | Several runners at once: each its own network, own registration, nothing shared | 003 | `loop.test.ts` "keeps each on its own network, with its own registration and nothing shared" | `engine/launch: two at once`; e2e `two_runners` | = |

## F. `run`: the local maximum

| Id | Behaviour | Specified in | Old test | New test | Δ |
| --- | --- | --- | --- | --- | --- |
| B-100 | The local maximum is read again before every poll and every start, and sent in every poll and reconcile | 003 cli, api | `loop.test.ts` "a lowered limit removes nothing by itself and stops further starts" | `engine/limit: re-read every time` | = |
| B-101 | On `start`, when the runners occupying slots already number the limit, the start is declined (`declined: local_limit`) **without** a claim | 003 api G7 | `loop.test.ts` "declines a start beyond the limit without claiming it" | `engine/limit: declined before claim`; e2e `decline_at_limit` | = |
| B-102 | The count is taken again after the checks, just before the claim (a first pull takes minutes) | 003 api | `loop.test.ts` "a limit lowered while a start is being checked still holds" | `engine/limit: counted twice` | = |
| B-103 | When the engine cannot list the containers already there, the start is declined: an uncounted machine is not below its limit | 003 api | `loop.test.ts` "starts nothing while the containers already there cannot be counted" | `engine/limit: uncounted is declined` | = |
| B-104 | What occupies a slot: every listed container with the runner mark, plus every launch that may still make one | 003 | `loop.test.ts` limit tests | `engine/limit: what counts` | = |
| B-105 | Lowering the limit removes nothing by itself | 003 cli | `loop.test.ts` "a lowered limit removes nothing by itself…" | `engine/limit: lowering removes nothing` | = |

## G. `run`: stop, retire, cleanup, shutdown

| Id | Behaviour | Specified in | Old test | New test | Δ |
| --- | --- | --- | --- | --- | --- |
| B-110 | `stop` for a runner this process launched: its containers are removed (found by label, removed by id); the launch then reports the exit and the cleanup | 002 api | `loop.test.ts` "handles stop" | `engine/stop: a launch of ours`; e2e `stop` | = |
| B-111 | `stop` for a runner no launch is looking after: containers removed, `container_exited 137` and `cleanup` reported | 002 api | `loop.test.ts` "does not hear a stop after a run that ended by itself" (and recovery tests) | `engine/stop: nobody's launch` | = |
| B-112 | `retire`: a launch not yet at `docker run` is abandoned; a container with no job process is removed; with a job process, or when that cannot be told, `retire_declined` (`job_running` / `cannot_tell`) and nothing is removed | 003 api G5 | `loop.test.ts` "retires an idle runner, but never one with a job process" | `engine/retire: the three answers`; e2e `retire` | = |
| B-113 | Whether a job is executing is read from `docker top`: a header with PID and CMD/COMMAND and at least one row, a row naming `Runner.Worker` means running; anything unreadable is "cannot tell" | 003 cli | `check.test.ts` "tells a job process from an idle listener, and admits when it cannot" | `protocol/docker: job_process vectors` (shared) | = |
| B-114 | `retire` for a runner whose container is still being created does nothing; the server asks again | 003 api | `loop.test.ts` retire test | `engine/retire: still being created` | = |
| B-115 | `cleanup`: containers and networks of that runner removed and the result reported; for a launch still winding down it waits for that and then cleans up once; for a container that is up it does nothing (that is for `stop`) | 002 api | `loop.test.ts` "reports a cleanup that did not succeed, then handles the retry"; `loop-recovery.test.ts` "a cleanup asked for while the launch is still saying how it ended is not forgotten" | `engine/cleanup: asked by the server` | = |
| B-116 | Removal: list by label, `docker rm -f` each id, list again; containers still present → not removed, with how many; a failed listing → not removed, with at most 200 characters; networks are then removed best-effort | 004 cli | `loop.test.ts` cleanup tests; `docker.test.ts` "finds by label, and removes and waits by id only" | `engine/remove: by label, by id, confirmed` | = |
| B-117 | Commands with a runner id that does not have the server's shape are ignored | 004 | none | `engine/commands: odd ids are ignored` | = |
| B-118 | On Ctrl-C / `SIGTERM`: polling stops, every active runner's container is removed, each is reported, then "Stopped." and exit 0 | 002 cli, 004 FR-044 | `loop.test.ts` "Ctrl-C removes the active container and reports it first"; `loop-recovery.test.ts` "Ctrl-C, which also ends the wait, still removes a kept runner and reports it" | `engine/shutdown: removes and reports first` | = |
| B-119 | A stop while idle in a held poll ends `run` at once: the request under way is abandoned, not waited for | 004 | `tests/integration/shutdown.test.ts` | `engine/shutdown: a held poll is abandoned`; e2e `stop_while_idle` | = |
| B-120 | A stop while a container-engine command is under way waits for that command | (code only; issue #36) | — | `engine/shutdown: an in-flight command does not delay the stop` | Δ2 |
| B-121 | When the server refuses the credential (401) every active runner is stopped and `run` ends with "The server no longer accepts this Mac's credential…" (exit 1; under the service exit 0 with the reason saved) | 004 FR-029, cli | `loop.test.ts` "stops with an explanation once the Mac is unpaired"; `tests/integration/recovery.test.ts` "a revoked worker removes its containers and stops" | `engine/revoked: stops everything and says why` | = |

## H. `run`: contact, back-off, sleep

| Id | Behaviour | Specified in | Old test | New test | Δ |
| --- | --- | --- | --- | --- | --- |
| B-130 | Every poll carries: worker version, session id (128 random bits, new for every process), local maximum, whether the listing worked, the runners (`running` for a listed container, `absent` for a launch without one; at most 32), and engine facts when re-measured | 003 api, 004 api | `loop.test.ts` "sends what the engine lists, not what it remembers, and says when it cannot list" | `engine/poll: the request`; fixture `poll.request.*` | = |
| B-131 | The engine is measured at most every 30 seconds; a measurement whose poll failed is sent again | 003 cli | `loop.test.ts` "measures the engine at most once every 30 seconds" | `engine/poll: engine every 30 s` | = |
| B-132 | An unreachable server is retried forever: 1 s doubling to 30 s, ±20 %, back to the start on the first success; "Cannot reach the server" is logged once per outage and "Back in contact." on return | 004 FR-005 | `backoff.test.ts`; `loop-recovery.test.ts` "retries an unreachable server with a growing wait, never in a tight loop"; `shared/recovery.test.ts` | `protocol/recovery: reconnect_delay vectors` (shared); `engine/contact: retries forever` | = |
| B-133 | Answers that do not come from the server (a proxy) are backed off from like failures | 002 | `loop.test.ts` "backs off when the answers do not come from the server" | `engine/contact: a proxy's answers` | = |
| B-134 | A request waits at most 45 seconds; redirects are never followed; `Authorization: Bearer`, `Content-Type: application/json` and `X-Running-Man-Worker: <version>` are sent; 204 is success with no body; an error answer carries its status and body | 002 api | `client.test.ts` (five tests) | `engine/client: headers, timeout, redirect, 204, errors` | = |
| B-135 | After `none`: undelivered outcomes are sent, the image is looked at (B-162), and the loop waits at most 250 ms before polling again | 002 | none (timing); `loop.test.ts` "keeps reporting how a run ended while the server is unreachable" | `engine/poll: after none` | = |
| B-136 | Sleep is noticed by comparing the wall clock with a clock that stops during sleep, every 5 seconds: a difference above 30 seconds is a sleep of that length; a timer that fired more than 30 seconds late says the same | 004 R2 | `wake.test.ts` (four tests); `testing.test.ts` "lets the wall clock run alone during sleep" | `platform/wake: clock detector` | = |
| B-137 | On noticing a sleep: logged with its length, a reconciliation with cause `wake` is owed, the back-off is reset, and whatever is being waited for is cut short | 004 FR-006 | `loop-recovery.test.ts` "a sleep cuts short a reconciliation nobody will answer, and begins another" | `engine/wake: interrupts and owes a reconciliation` | = |
| B-138 | An outage of at least 60 seconds is followed by a reconciliation with cause `contact_restored` and its length, even if the server does not ask | 004 api | `tests/integration/recovery.test.ts` (f), (b) | `engine/contact: reconcile after a long outage` | = |
| B-139 | The container engine going from answering to not, or back, owes a reconciliation with cause `engine_stopped` / `engine_restored` | 004 api | `tests/integration/recovery.test.ts` (l) | `engine/contact: engine transitions` | = |
| B-140 | `run` does not exit when the container engine is unavailable at start; it reports that and waits; an absence is never reported as a removal | 004 cli | `loop-recovery.test.ts` "keeps running while Docker is unavailable…" | `engine/run: waits for the engine` | = |

## I. Reconciliation and adoption

| Id | Behaviour | Specified in | Old test | New test | Δ |
| --- | --- | --- | --- | --- | --- |
| B-150 | A reconciliation is owed at every start of `run` (cause `start`), and on `resync` (cause `server_requested`); nothing is removed before the server has answered | 004 api G10 | `loop-recovery.test.ts` "removes nothing until the server has answered, and a leftover only when told to" | `engine/reconcile: first thing, and nothing removed before` | = |
| B-151 | The request: fresh host and engine facts, every container and network carrying the runner mark (at most 64 each; more → inventory not ok), launches in progress (listed **before** the containers), the journal that fits (B-183), cause and gap | 004 api | `loop-recovery.test.ts` "a launch whose container appears while the Mac is being listed is not lost sight of", "tells a reconciliation about an outcome it is still trying to deliver" | `engine/reconcile: the request`; fixture `reconcile.request.*` | = |
| B-152 | After a sleep, launches that hold a ticket and have no container are abandoned | 004 | `tests/integration/recovery.test.ts` (c) | `engine/reconcile: tickets do not survive a sleep` | = |
| B-153 | Decisions: `remove` → that runner's containers and networks, by label and id, result reported; `leave` → nothing, with a log line naming `cleanup`; `keep` with a running container and no launch → adopted (B-156) | 004 api, ownership | `loop.test.ts` "leaves a marked container it has no record of, and says so", "leaves networks it has no record of"; `loop-recovery.test.ts` first test | `engine/reconcile: keep, remove, leave`; e2e `reconcile` | = |
| B-154 | Launches the answer cancels are never claimed | 004 api | `tests/integration/upgrade.test.ts` "a start not yet delivered is cancelled…" | `engine/reconcile: cancelled launches` | = |
| B-155 | The result reports what was removed and the inventory as it is afterwards; a `409` answer ("a newer reconciliation replaced this one") is not an error; a `404` to the reconcile request means the server is too old and is said once | 004 api | `loop-recovery.test.ts` "a runner that ends while the server is answering has ended, and was not lost" | `engine/reconcile: the result` | = |
| B-156 | Adoption: `adopted` is reported, `docker wait <id>` gives the exit code, then `container_exited` and cleanup as for a launch of its own | 004 FR-020 | `tests/integration/recovery.test.ts` (o); `loop-recovery.test.ts` "knows how a kept container ended even if that was before the server heard that it was kept" | `engine/adopt: watches a kept container`; e2e `adoption` | = |
| B-157 | A wait the engine cut short is not an exit: the container is listed again and waited for again (every 5 units) until the engine says which it is | 004 | `loop-recovery.test.ts` "goes on watching a kept container after a wait the engine cut short" | `engine/adopt: a cut wait is not an exit` | = |
| B-158 | A kept container that is gone when looked at is reported `container_exited` with exit code `null` | 004 api | `tests/integration/recovery.test.ts` (h) | `engine/adopt: gone means unknown exit` | = |
| B-159 | Repeated `resync` answers that settle nothing are waited between, with the reconnect back-off | 004 | `loop-recovery.test.ts` "waits between reconciliations that settle nothing" | `engine/reconcile: no hot loop` | = |
| B-160 | A failed reconciliation is owed again and retried with the back-off; one cut short by a sleep is replaced by the `wake` one | 004 | `loop-recovery.test.ts` "a sleep cuts short a reconciliation nobody will answer…" | `engine/reconcile: retried` | = |
| B-161 | A container that ended a moment ago is given a short time (5 units) to have its exit journalled before the inventory is sent, so that it does not read as lost | 004 | `loop-recovery.test.ts` "a runner that ends while the server is answering…" | `engine/reconcile: exits are known before absences` | = |

## J. Preflight checks and the image

| Id | Behaviour | Specified in | Old test | New test | Δ |
| --- | --- | --- | --- | --- | --- |
| B-162 | Every 60 seconds at most, the id behind the last checked image reference is read; a different id sends a check with trigger `image_changed` | 004 api | `tests/integration/recovery.test.ts` (v) | `engine/preflight: image watch` | = |
| B-163 | `check` command: all facts are measured beside the loop (a first pull takes minutes) and posted to `/checks` with trigger `requested`; isolation is measured with it when the checks pass and sent along | 004 api | `loop.test.ts` "measures isolation with the checks, not with each launch", "reports that runners can reach each other, warns, and still runs as many as were asked for" | `engine/preflight: measures and posts`; fixture `checks.request.*` | = |
| B-164 | A check measured across a sleep or a reconciliation is made again rather than sent | 004 | `loop-recovery.test.ts` "a check begun before a reconciliation is made again…" | `engine/preflight: not across an era` | = |
| B-165 | A check asked for while one is being delivered is made afterwards, not dropped; one asked for while measuring is absorbed | 004 | `loop-recovery.test.ts` "a check asked for while the last one is being delivered is made, not dropped" | `engine/preflight: asked again` | = |
| B-166 | The isolation sentence is logged only when the result changes | 003 | `loop.test.ts` "reports that runners can reach each other…" | `engine/preflight: says isolation once` | = |
| B-167 | An invalid image reference in a `check` command is ignored | 004 | none | `engine/preflight: bad reference ignored` | = |

## K. The journal of undelivered outcomes (`worker/journal.ts`)

| Id | Behaviour | Specified in | Old test | New test | Δ |
| --- | --- | --- | --- | --- | --- |
| B-180 | Every outcome is written to `journal.json` before the first attempt to send it, and removed only on a 2xx or a 4xx other than 401 | 004 FR-007, G11 | `journal.test.ts` "survives a restart and forgets only what was delivered"; `loop.test.ts` "keeps reporting how a run ended while the server is unreachable" | `engine/journal: kept until taken` | = |
| B-181 | Free text in an outcome (`start_failed.reason`, `cleanup.detail`) is scrubbed before it is written | 004 FR-034 | `journal.test.ts` "scrubs free text before it is written" | `engine/journal: scrubbed`; vectors `scrub` | = |
| B-182 | At most 200 entries; beyond that the oldest `container_started` is dropped first (else the oldest), with a warning | 004 api | `journal.test.ts` "is bounded, dropping container_started first and saying so" | `engine/journal: bounded` | = |
| B-183 | A reconcile request carries at most 24 KiB of journal; anything older is sent first through the events endpoint | 004 api | `loop-recovery.test.ts` "a journal too large for one request does not keep the Mac from reconciling" | `engine/journal: what fits` | = |
| B-184 | An unreadable journal starts empty and says so | 004 | `journal.test.ts` "starts empty, and says so, when the file is unreadable" | `engine/journal: unreadable` | = |
| B-185 | Outcomes about one runner are delivered in order; four attempts with a growing wait, then left for the next contact | 004 | `loop.test.ts` "keeps reporting how a run ended…"; `tests/integration/recovery.test.ts` (p) | `engine/journal: in order, then kept` | = |
| B-186 | From noticing a sleep until the reconciliation is answered, outcomes travel only inside the reconciliation | 004 api | `loop-recovery.test.ts` "an outcome learnt after a sleep travels with the account of the sleep, never ahead of it" | `engine/journal: with the account of the sleep` | = |
| B-187 | One hanging request for one runner does not keep the others' outcomes or the poll waiting | 004 | none direct (code: `flush(passOver)`) | `engine/journal: a hanging request is passed over` | = |

## L. The login service (`worker/service.ts`)

| Id | Behaviour | Specified in | Old test | New test | Δ |
| --- | --- | --- | --- | --- | --- |
| B-190 | The agent: label `io.get2know.running-man.worker`; `ProgramArguments` = this program's absolute path and `run`; `RunAtLoad`; `KeepAlive` only after an unsuccessful exit; `ThrottleInterval` 30; `ExitTimeOut` 60; `AbandonProcessGroup`; `ProcessType` Background; standard output to `/dev/null`, standard error to `crash.log`; `PATH` = docker's directory + the system directories; `RUNNING_MAN_SERVICE=1`; no secret | 004 cli, R11 | `service.test.ts` "describes an agent that restarts only after a failure and holds no secret" | `platform/macos/service: the plist, byte for byte` (golden file) | Δ5 |
| B-191 | `service install` refuses (2) when not paired or when `docker` is not in an absolute directory of `PATH`; installing again replaces the agent; needs no administrator rights | 004 cli | `main.test.ts` "refuse to install when unpaired, or when docker cannot be found"; `service.test.ts` "finds a program only in absolute directories of the PATH" | `cli/service: install refusals` | = |
| B-192 | Install: `launchctl bootout` (waiting until gone), write the plist (0644), `launchctl bootstrap gui/<uid> <plist>`; the domain from `/usr/bin/id -u` | 004 cli | `service.test.ts` "installs, stops, starts and removes itself with exactly these launchctl calls" | `platform/macos/service: exactly these calls` | = |
| B-193 | `service stop`: `launchctl kill SIGTERM`, then wait (up to 70 s, every 500 ms) until it is no longer running; "still stopping" after that | 004 cli | `service.test.ts` "waits for the earlier worker to end…", "gives up on a worker that does not end, and keeps what is installed" | `platform/macos/service: waits for the end` | = |
| B-194 | `service start`: `launchctl kickstart`, falling back to `bootstrap`; clears the saved stop reason; `start` / `stop` exit 2 when not installed | 004 cli | `service.test.ts` (same test); `main.test.ts` "install, report and remove the agent" | `platform/macos/service: start`; `cli/service: not installed is 2` | = |
| B-195 | `service uninstall`: unload, delete the plist, the log folder and the stop reason; keeps the pairing and the Keychain item | 004 cli | `main.test.ts` "install, report and remove the agent" | `cli/service: uninstall keeps the pairing` | = |
| B-196 | `service status`: "not installed", or installed with `running` / `loaded` / `not loaded` (from `launchctl print`), the saved stop reason and time, the log path | 004 cli | `main.test.ts` (same test) | `cli/service: status lines` | = |
| B-197 | `launchctl` refusing is an error with its message, exit 1 | 004 | `service.test.ts` "says when launchctl refuses" | `platform/macos/service: refusals surface` | = |
| B-198 | Under the service, log lines go to `~/Library/Logs/running-man/worker.log` (directory 0700, file 0600), each with an ISO time, scrubbed, rotated at 5 MB with one previous file kept | 004 cli | `service.test.ts` "keeps one earlier log file and writes no secret" | `engine/log: file sink` | = |
| B-199 | `service logs [-n N]` prints the last N lines (default 100) | 004 cli | `main.test.ts` | `cli/service: logs` | = |
| B-171 | Under the service, "not paired" and "credential refused" end `run` with exit 0 after saving the reason in `service.json`, so the service is not restarted in a loop; the reason is cleared at the next start | 004 cli | `main.test.ts` "run as a service stays stopped, and says why, when starting again would not help" | `cli/run: hopeless under the service` | = |

## M. `cleanup` (`worker/cleanup.ts`)

| Id | Behaviour | Specified in | Old test | New test | Δ |
| --- | --- | --- | --- | --- | --- |
| B-200 | Lists every container and network carrying the runner mark and every probe leftover; removes after a typed `yes`, or at once with `--yes`; by id; containers before networks | 004 cli, 003 cli | `cleanup.test.ts` "removes what carries the mark, by id, and leaves the look-alikes", "removes what an isolation probe that was cut short left behind" | `engine/cleanup_cmd: lists and removes` | = |
| B-201 | Nothing is removed unless confirmed (exit 2) | 004 cli | `cleanup.test.ts` "removes nothing unless confirmed" | `engine/cleanup_cmd: declined` | = |
| B-202 | Works unpaired, revoked and offline; refuses (2) while `run` is active; exit 1 when something is still present or the engine did not answer | 004 FR-031 | `cleanup.test.ts` "works unpaired, refuses while the worker runs, and exits 1 when incomplete", "says when something could not be removed", "claims nothing when the engine does not answer" | `cli/cleanup: exits` | = |
| B-203 | Never touches anything without the mark, whatever its name | 004 FR-013 | `cleanup.test.ts` first test; `testing.test.ts` "keeps an unmarked container out of a label listing…" | `engine/cleanup_cmd: look-alikes are left` | = |
| B-204 | Ctrl-C at the confirmation question leaves with exit 2 and nothing removed | 004 | none | `cli/cleanup: interrupt at the question` | = |

## N. Commands the worker may run

| Id | Behaviour | Specified in | Old test | New test | Δ |
| --- | --- | --- | --- | --- | --- |
| B-210 | Only the Docker commands of 002 cli, 003 cli and 004 cli, with exactly those arguments; never a platform other than `linux/arm64`; never a mount, a socket, or `--privileged`; removal and waiting only by id | 002–004 cli | `facts.test.ts` "uses only the allowed docker commands"; `docker.test.ts`; `isolation.test.ts` | `engine/docker: the allowlist` (every argv the engine can produce is matched against the list) | = |
| B-211 | Not Docker: `sysctl`, `uname`, `ioreg`, `hostname`, `sw_vers` (through `PATH`), and `security`, `launchctl`, `id` (by full path); nothing that changes sleep or power | 002 R7, 004 cli | argv assertions across the suites | `engine/commands: nothing else is ever run` | = |
| B-212 | Container listings are read as tab-separated id, runner label, state, host label, status; anything not `exited` / `dead` counts as running; the exit code is read from `Exited (n)` | 004 | `docker.test.ts` "reads ids, state, exit code and the host mark" | `protocol/docker: list vectors` (shared) | = |
| B-213 | A program that cannot be started gives exit code 127 and its error as standard error; only the last 64 KiB of a command's output is kept | 002 | none | `engine/exec: missing program; bounded output` | = |

## O. Secrets

| Id | Behaviour | Specified in | Old test | New test | Δ |
| --- | --- | --- | --- | --- | --- |
| B-220 | The launch configuration exists in one HTTP response and one child process's environment: never in an argv, a log line, a file, a journal entry or an event body | 002 hard rule | `loop.test.ts` first test (argv and log scanned) | `engine/secrets: jit config in no argv, log, file or message` | = |
| B-221 | The machine's credential is never in an argv (it reaches `security` on standard input), never logged, and in a file only under `--token-store file` | 004 FR-034 | `keychain.test.ts`; `service.test.ts` "…writes no secret" | `engine/secrets: host token in no argv, log or message` | = |
| B-222 | Every log line passes the same scrubber the server uses | 004 cli | `shared/scrub.test.ts`; `service.test.ts` | `protocol/scrub: vectors` (shared); `engine/log: every sink scrubs` | = |
| B-223 | The raw hardware UUID never leaves the machine | 002 | `facts.test.ts` "hashes the hardware UUID and never returns it" | `engine/facts: uuid is only ever hashed` | = |

## P. Server-side suites that use the old worker as their driver

These are tests of the **server**. They run the old worker's loop in-process against a fake Mac (`worker/testing.ts`, `tests/integration/recovery-harness.ts`). They keep running unchanged for as long as `worker/` exists. Before the old worker is removed they must be re-pointed at the new engine or replaced by the end-to-end suite (deferred work, issue "Remove the old worker").

| Id | Suite | What of the worker it relies on | New coverage |
| --- | --- | --- | --- |
| B-230 | `tests/integration/e2e.test.ts` (a–g) | launch to completion, amd64 refusal, repeated Start, stop, partial cleanup and retry, every start re-checks | e2e `launch_to_completion`, `refusal`, `stop`, `cleanup_retry` |
| B-231 | `tests/integration/capacity.test.ts` | two slots, reduction sparing a busy runner, retirement, drain and resume, a stopped worker never yields drained, server replaced mid-drain | e2e `two_runners`, `retire`, `drain_resume` |
| B-232 | `tests/integration/recovery.test.ts` (a–v, revocation) | sleep, long outage, launch in flight, drain while offline, busy runner surviving, engine stop, server restart, adoption, late outcomes, holds, re-checks, revocation | Rust: sections H–K above with a fake clock; e2e: `reconcile`, `adoption`, `server_restart`, `revoked` (those that need no fake time) |
| B-233 | `tests/integration/security.test.ts` | replayed claim, revoked token on every endpoint | fixtures `claim.409`, `*.401`; e2e `revoked` |
| B-234 | `tests/integration/upgrade.test.ts` | a 002-shaped worker (no `maxRunners`) and a 003-shaped one against the current server | unchanged: these are about old **protocol** versions, not about the worker's language; they stay with the fixtures (`poll.request.002`, `poll.request.003`) |
| B-235 | `tests/integration/shutdown.test.ts` | the worker's `main` over real loopback HTTP gives up a held poll at once | e2e `stop_while_idle` against the built new engine, with a real signal |

## Documented changes

Every other row is "same". These are the only intended differences in the worker's own behaviour; the command line's additions are in [contracts/worker-cli.md](./contracts/worker-cli.md) §3 and the protocol's in [contracts/worker-api.md](./contracts/worker-api.md).

| # | Rows | 0.4.0 | New engine | Why |
| --- | --- | --- | --- | --- |
| Δ1 | B-002 | `--version` prints the version only | First line is the version, unchanged. Further lines: build commit, toolchain, target | FR-038, FR-041; makes issue #39's "show what built it" moot for the worker |
| Δ2 | B-120 | A stop can wait for a container-engine command under way | Such a command is ended when the stop arrives, unless it belongs to an active runner; `run` ends within 5 s when no runner is active | FR-048, issue #36 |
| Δ3 | B-077 | The stored isolation measurement survives a change of container engine | The measurement records which engine it was made with (context name, endpoint, server version); a different engine makes it "not measured for this engine" and it is made again with the next checks | FR-032, FR-048, issue #37 |
| Δ4 | B-076 | Probe leftovers are swept only before a measurement | Also once at the start of `run` | FR-048, issue #38 |
| Δ5 | B-190 | `ProgramArguments[0]` is wherever the downloaded binary was put | The engine inside the installed app, or the stand-alone engine's own path; everything else in the plist is identical | Packaging (FR-063). The label is deliberately the same, so that launchd itself refuses a second worker |

## Not behaviours of the worker

Listed so that nobody looks for them here: everything the server decides (ownership, the launch gate, holds, withdrawal, interrupted jobs) is the server's and is unchanged; `worker/testing.ts` and `worker/harness.ts` are test support.
