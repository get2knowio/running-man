# Contract: Worker CLI (`running-man-worker`)

One self-contained executable for macOS on Apple Silicon (`darwin-arm64`). Runs in the foreground. Requires a local Docker-compatible CLI (`docker`) on `PATH`. State file: `~/.config/running-man/worker.json`, mode `0600`: `{ url, hostId, token, caCertPath? }`.

| Command | Behaviour | Exit code |
| --- | --- | --- |
| `pair '<token>' [--ca-cert <file>] [--allow-insecure-loopback]` | Decode the pairing token, measure host facts, redeem the code, write the state file. Refuses a non-`https://` URL unless it is loopback **and** the flag is given. Refuses if already paired (use `unpair` first). | 0 paired · 2 refused/invalid · 1 error |
| `check [--image <ref>] [--json]` | Run every native-ARM64 check and print one line per check with observed value and pass/fail. Does not contact the server or GitHub. | 0 all pass · 3 any refusal |
| `run` | Poll the server; on `start` run the checks, claim, start the container, report events, clean up. One runner at a time. Ctrl-C stops polling; if a runner container is active it is removed and reported first. Refuses while another `run` is active on this Mac (lock file `~/.config/running-man/run.lock`). | 0 on clean stop · 2 refused · 1 error |
| `status` | Print pairing state, server URL, last contact result. | 0 |
| `unpair` | Delete the local state file (the operator revokes server-side from the dashboard). | 0 |
| `--version` | Print version. | 0 |

Output rules:
- Human-readable lines on stdout; errors on stderr. `--json` on `check` prints the verification object from [worker-api.md](./worker-api.md).
- The JIT config and the host token are never printed, logged, written to disk (other than the token in the state file), or placed on a command line.

Docker commands the worker is allowed to run (nothing else): `docker context inspect`, `docker info`, `docker image inspect`, `docker pull --platform linux/arm64`, `docker run`, `docker ps`, `docker rm -f`. It never passes a `--platform` other than `linux/arm64`, never mounts a host path or socket, and never uses `--privileged`.
