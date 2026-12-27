# Contract: Release Assets, the Setup Script, and the Command the Dashboard Shows

**Spec**: FR-003, FR-012 to FR-018, FR-019, FR-023 · **Research**: R1, R2, R3 · Increment A

Nothing here has been run against a real release. The workflow steps are from this repository's existing workflows and from GitHub's documentation (read; not tried); the checks are rows of [acceptance report A](../evidence/acceptance-report-a.md).

## 1. What a release carries (from 0.7.0)

| Asset | For | Built by |
| --- | --- | --- |
| `running-man-worker` | macOS on Apple Silicon (the name it has always had) | `bun build --compile --target=bun-darwin-arm64` |
| `running-man-worker-linux-x64` | Linux on x86-64, **baseline instruction set** (changed in 0.7.0) | `--target=bun-linux-x64-baseline` |
| `running-man-worker-linux-arm64` | Linux on ARM64 | `--target=bun-linux-arm64` |
| `install.sh` | the setup script, byte for byte `scripts/install.sh` at the tag | copied |
| `SHA256SUMS` | one line per asset above — **four** lines — in `sha256sum` format | `sha256sum` |
| build provenance | an attestation for each of the four assets | `actions/attest-build-provenance` |

The image `ghcr.io/get2knowio/running-man:<version>` additionally contains a copy of `scripts/install.sh` at `/app/scripts/install.sh`. It is read once at start to compute its SHA-256 and is **never served**: no route returns it, and a test requests every route to show that.

### Changes to `.github/workflows/publish.yml`

- `worker` job: `permissions:` gains `id-token: write` and `attestations: write`.
- "Write the checksums": `cp ../scripts/install.sh install.sh` first; the `sha256sum` line names all four files.
- New step after it: `actions/attest-build-provenance` with `subject-path` naming the four files.
- "Upload release assets": adds `dist/install.sh`.
- `package.json` `build:worker:linux`: `bun-linux-x64` → `bun-linux-x64-baseline`.
- `Dockerfile`, final stage: `COPY scripts/install.sh ./scripts/install.sh`.

`docs/releasing.md` gains the fifth asset, the baseline note, and the by-hand provenance check:

```sh
gh attestation verify running-man-worker-linux-x64 --repo get2knowio/running-man
```

### Invariants a test holds (`tests/integration/release.test.ts`)

- `scripts/install.sh` contains exactly one line `VERSION="<package.json version>"`.
- The workflow file names four assets in the checksum step, in the upload step and in the attestation step, and they are the same four.
- The Dockerfile copies the script; no source file under `src/routes/` reads it for a response.
- The script passes `sh -n` and `shellcheck -s sh` where `shellcheck` is installed (skipped with a message where it is not).

## 2. The script — `scripts/install.sh`

POSIX `sh`. No `bash`-only construct. Under 250 lines, written to be read. Its whole body is one function called on the last line, so a file cut off in transit does nothing.

**It does exactly this** (steps `S1` to `S5` of [host-lifecycle.md](./host-lifecycle.md), then hands over):

1. `S1 platform` — `uname -s`, `uname -m`; on Darwin `sysctl -n hw.optional.arm64` and `sysctl -n sysctl.proc_translated`; on Linux x86-64 the `flags` line of `/proc/cpuinfo` for `sse4_2` and `popcnt`; on Linux that `/run/systemd/system` exists. Chooses the asset name from what it measured:

   | Measured | Asset |
   | --- | --- |
   | `Linux`, `x86_64` | `running-man-worker-linux-x64` |
   | `Linux`, `aarch64` or `arm64` | `running-man-worker-linux-arm64` |
   | `Darwin`, `arm64`, not translated | `running-man-worker` |
   | anything else | refused |

2. `S2 engine` — `command -v docker`; `docker info` answers.
3. `S3 fetch` — the asset and `SHA256SUMS` from `${RUNNING_MAN_RELEASE_BASE:-https://github.com/get2knowio/running-man/releases/download}/v$VERSION/`, with `curl -fsSL` or `wget -q`, into a directory made by `mktemp -d` with mode `0700`.
4. `S4 verify` — the asset's line is taken from `SHA256SUMS` by exact file name; `sha256sum -c` (`shasum -a 256 -c` on macOS). On any failure: delete the directory, print the refusal, exit 2.
5. `S5 runnable` — `chmod 0755`; `"$worker" --version` must print `$VERSION`.
6. **Hand over** — `exec "$worker" setup` with the pairing token on standard input when there is one, and the temporary directory named so that `setup` removes it at its end.

**What it never does**: write outside its temporary directory; ask for administrator rights; put the token in an argument; print the token; contact the Running Man server; choose anything from a name.

**Inputs**

| Variable | Meaning |
| --- | --- |
| `RUNNING_MAN_PAIR` | the pairing token. Read once, unset before anything is started, passed on standard input. Absent: `setup` asks at the terminal |
| `RUNNING_MAN_RELEASE_BASE` | another base address for the release (a fork, a mirror, a test). `https://` only, or `http://` on loopback |
| `RUNNING_MAN_CA_CERT` | a certificate authority file for a server with a private one; passed to `setup --ca-cert` |
| `RUNNING_MAN_SETUP_ARGS` | further options for `setup` (`--max`, `--cpus`, `--memory`, `--account`, `--local-settings-only`, `--allow-insecure-loopback`, `--json`) |

**Output**: the lines of steps 1 to 5 in the contract's form, then whatever `setup` prints. Exit code: `setup`'s, or 2 for a refusal of its own.

**Tests** (`scripts/install.test.ts`): the script is run with `sh` against a directory of stand-in programs first on its `PATH` (`uname`, `docker`, `curl`, `sha256sum`, `sysctl`, a stand-in worker) — each refusal of `S1`–`S5`, the asset chosen for each measured machine, that a checksum mismatch runs no downloaded byte and leaves no file, that the token appears in no argument of anything it starts (the stand-ins record their arguments), and that a script truncated at any line does nothing.

## 3. The command the dashboard shows

`POST /api/pairing` (see [operator-api.md](./operator-api.md)) returns it. Built by `src/core/setup-command.ts` from: the server's version; the SHA-256 of the script copy in the image; the kind chosen; the pairing token.

**Linux**

```sh
d=$(mktemp -d) && curl -fsSL -o "$d/install.sh" https://github.com/get2knowio/running-man/releases/download/v0.7.0/install.sh && echo "<sha256>  $d/install.sh" | sha256sum -c - >/dev/null && RUNNING_MAN_PAIR='rmpair1.…' sh "$d/install.sh"
```

**macOS** — the same with `shasum -a 256 -c -`.

**"Ask for the code on the machine instead"** — the same line without `RUNNING_MAN_PAIR=…`, and the token shown beside it to paste when asked.

Rules:

- The URL always names `v<the server's version>`; never `latest`.
- The checksum is the server's own computation over its copy; where the image has no copy (a server run from a checkout without it) the dialog shows no one-line command and says why, and offers the by-hand way.
- A `WORKER_URL` on loopback `http://` adds `RUNNING_MAN_SETUP_ARGS=--allow-insecure-loopback`, as the pairing command does today.
- The token is single-quoted; its alphabet (`rmpair1.` and base64url) contains nothing a shell interprets, and a test holds that.
- The kind chosen decides only which checksum program the line names.
- The by-hand `running-man-worker pair --code-stdin` form is shown under "Without the script".
- The response is `Cache-Control: no-store`; the dialog removes the command when the code is redeemed, as today.

## 4. What the checks prove — the sentence the dialog and the guides carry

> The command checks the setup script against a checksum that this server states, and the script checks the worker against the checksums published with the release. That shows the downloads are intact and are the files the release lists. It does not show that the release itself was not altered; the release's build provenance can be checked by hand (`gh attestation verify`).
