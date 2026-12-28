# Contract: Release Assets, the Setup Script, and the Command the Dashboard Shows

**Spec**: FR-003, FR-012 to FR-018, FR-019, FR-023 · **Research**: R1, R2, R3 · Increment A

Nothing here has been run against a real release. The workflow steps are from this repository's existing workflows and from GitHub's documentation (read; not tried); the checks are rows of [acceptance report A](../evidence/acceptance-report-a.md).

## 1. What a release carries (from 0.8.0)

| Asset | For | Built by |
| --- | --- | --- |
| `running-man-worker` | macOS on Apple Silicon (the name it has always had) | `bun build --compile --target=bun-darwin-arm64` |
| `running-man-worker-linux-x64` | Linux on x86-64 with AVX2 | `--target=bun-linux-x64` |
| `running-man-worker-linux-x64-baseline` | Linux on x86-64 without AVX2 (since 0.6.1) | `--target=bun-linux-x64-baseline` |
| `running-man-worker-linux-arm64` | Linux on ARM64 | `--target=bun-linux-arm64` |
| `install.sh` | the setup script, byte for byte `scripts/install.sh` at the released commit | copied |
| `SHA256SUMS` | one line per asset above — **five** lines — in `sha256sum` format | `sha256sum` |
| build provenance | an attestation for each of the five assets | `actions/attest-build-provenance` |

The image `ghcr.io/get2knowio/running-man:<version>` additionally contains `release/SHA256SUMS`: that same checksum file, byte for byte. It contains **no copy of the script and no worker**. The server reads the file when a pairing or a host asks for what it states; no route returns it.

### The order of a release (owner, second round: draft, complete, publish)

1. `release.yml`: tests; refuses a version that already has a **tag**; creates the release as a **draft** for the commit (`gh release create --draft --target <sha>`), or — where a run that did not finish left a draft of that version — takes that draft over for the commit it runs on (`gh release edit --draft --target <sha>`). More than one draft of the version, or releases that cannot be listed, stop it.
2. `publish.yml`, job `worker`: builds the four workers, copies the script, writes `SHA256SUMS`, attests the five files, and keeps all six as a workflow artifact.
3. job `assets`: uploads the six files to the draft (replacing a file of the same name), checks that the draft lists exactly those six, downloads them from the draft and checks them against the built `SHA256SUMS`.
4. job `image`: fetches the artifact, puts `SHA256SUMS` into `release/`, builds and pushes the image. Only after 3, so that no image is out for a release whose files are not there.
5. job `release`: publishes the draft (`gh release edit --draft=false`). Nothing is uploaded to a published release, ever.

`publish.yml` is called by `release.yml` or started by hand for an existing **draft**; it no longer runs when someone publishes a release in the GitHub interface, and it refuses a release that is already published. Every job can be run again.

**Permissions**: read-only unless named. `draft` needs `contents: write` (a draft is visible only to a token that may write releases); `worker` needs `id-token: write`, `attestations: write`; `assets` and `release` need `contents: write`; `image` needs `packages: write`; the tests need nothing beyond reading. No secret beyond the workflow's own token.

**The repository setting** — immutable releases — is the owner's to turn on after the first release made this way has been looked at (`docs/releasing.md`). With it on, a published release's assets and tag cannot be changed by anyone.

`docs/releasing.md` gains all of this and the by-hand provenance check:

```sh
gh attestation verify running-man-worker-linux-x64 --repo get2knowio/running-man
```

### Invariants a test holds (`tests/release-assets.test.ts`, `tests/integration/release.test.ts`)

- `scripts/install.sh` contains exactly one line `VERSION="<package.json version>"`.
- The workflow names the same five files in the checksum step and the attestation step, and those five and `SHA256SUMS` in the upload; the upload comes before the publishing step and nothing uploads after it; `release.yml` creates a draft.
- The Dockerfile copies `release/` and copies neither `scripts/` nor `dist/`; no route answers with the manifest.
- The script passes `sh -n`, and `shellcheck -s sh` where `shellcheck` is installed (skipped with a message where it is not).

## 2. The script — `scripts/install.sh`

POSIX `sh`, declared by `#!/bin/sh` and run as `sh install.sh`. No `bash`-only construct; tested under `dash` and under `bash --posix`. Under 250 lines, written to be read. Its whole body is one function called on the last line, so a file cut off in transit does nothing.

**It does exactly this** (steps `S1` to `S5` of [host-lifecycle.md](./host-lifecycle.md), then hands over):

1. `S1 platform` — `uname -s`, `uname -m`; on Darwin `sysctl -n hw.optional.arm64` and `sysctl -n sysctl.proc_translated`; on Linux x86-64 the `flags` line of `/proc/cpuinfo` for `avx2`, `sse4_2` and `popcnt`; on Linux that `/run/systemd/system` exists. Chooses the asset name from what it measured:

   | Measured | Asset |
   | --- | --- |
   | `Linux`, `x86_64`, `avx2` | `running-man-worker-linux-x64` |
   | `Linux`, `x86_64`, no `avx2`, `sse4_2` and `popcnt` | `running-man-worker-linux-x64-baseline` |
   | `Linux`, `aarch64` or `arm64` | `running-man-worker-linux-arm64` |
   | `Darwin`, `arm64`, not translated | `running-man-worker` |
   | anything else | refused |

2. `S2 engine` — `command -v docker`; `docker info` answers, or refuses this user for lack of permission — which is not a refusal here: the engine is checked as the service account at `S10`.
3. `S3 fetch` — the asset and `SHA256SUMS` from `${RUNNING_MAN_RELEASE_BASE:-https://github.com/get2knowio/running-man/releases/download}/v$VERSION/`, with `curl -fsSL` or `wget -q`, into a directory made by `mktemp -d` with mode `0700`.
4. `S4 verify` — with `RUNNING_MAN_SUMS` set, the SHA-256 of the downloaded `SHA256SUMS` must equal it; then the asset's line is taken from `SHA256SUMS` by exact file name and compared (`sha256sum`, or `shasum -a 256` on macOS). On any failure: delete the directory, print the refusal, exit 2.
5. `S5 runnable` — `chmod 0755`; `"$worker" --version` must print `$VERSION`.
6. **Hand over** — `exec "$worker" setup` with the pairing token on standard input when there is one, and the temporary directory named so that `setup` removes it at its end.

**What it never does**: write outside its temporary directory; ask for administrator rights; put the token in an argument; print the token; contact the Running Man server; choose anything from a name.

**Inputs**

| Variable | Meaning |
| --- | --- |
| `RUNNING_MAN_PAIR` | the pairing token. Read once, unset before anything is started, passed on standard input. Absent: `setup` asks at the terminal |
| `RUNNING_MAN_SUMS` | the SHA-256 of the release's `SHA256SUMS` as the server's image has it. Set by the dashboard's line. Absent: the worker is checked against the release only, and the script says so |
| `RUNNING_MAN_RELEASE_BASE` | another base address for the release (a fork, a mirror, a test). `https://` only, or `http://` on loopback |
| `RUNNING_MAN_CA_CERT` | a certificate authority file for a server with a private one; passed to `setup --ca-cert` |
| `RUNNING_MAN_SETUP_ARGS` | further options for `setup` (`--max`, `--cpus`, `--memory`, `--account`, `--local-settings-only`, `--allow-insecure-loopback`, `--json`) |

**Output**: the lines of steps 1 to 5 in the contract's form, then whatever `setup` prints. Exit code: `setup`'s, or 2 for a refusal of its own.

**Tests** (`scripts/install.test.ts`): the script is run with `sh` against a directory of stand-in programs first on its `PATH` (`uname`, `docker`, `curl`, `sha256sum`, `sysctl`, a stand-in worker) — each refusal of `S1`–`S5`, the asset chosen for each measured machine, that a checksum mismatch runs no downloaded byte and leaves no file, that the token appears in no argument of anything it starts (the stand-ins record their arguments), and that a script truncated at any line does nothing.

## 3. The command the dashboard shows

`POST /api/pairing` (see [operator-api.md](./operator-api.md)) returns it. Built by `src/core/setup-command.ts` from: the server's version; the release's checksum file in the image (the script's line, and the SHA-256 of the file itself); the kind chosen; the pairing token.

**Linux**

```sh
d=$(mktemp -d) && curl -fsSL -o "$d/install.sh" https://github.com/get2knowio/running-man/releases/download/v0.8.0/install.sh && echo "<sha256 of install.sh>  $d/install.sh" | sha256sum -c - >/dev/null && RUNNING_MAN_SUMS=<sha256 of SHA256SUMS> RUNNING_MAN_PAIR='rmpair1.…' sh "$d/install.sh"
```

**macOS** — the same with `shasum -a 256 -c -`.

**"Ask for the code on the machine instead"** — the same line without `RUNNING_MAN_PAIR=…`, and the token shown beside it to paste when asked.

Rules:

- The URL always names `v<the server's version>`; never `latest`.
- Both checksums come from `release/SHA256SUMS` in the image; where there is none (a server run from a checkout) the dialog shows no one-line command and says why, and offers the by-hand way.
- A `WORKER_URL` on loopback `http://` adds `RUNNING_MAN_SETUP_ARGS=--allow-insecure-loopback`, as the pairing command does today.
- The token is single-quoted; its alphabet (`rmpair1.` and base64url) contains nothing a shell interprets, and a test holds that.
- The kind chosen decides only which checksum program the line names.
- The by-hand form, `running-man-worker pair` with the code shown apart to paste at its prompt, is under "A worker that is already on the machine". No form the dialog shows has the code as an argument of a program; a 0.8.0 worker refuses one that does (worker-cli.md).
- The response is `Cache-Control: no-store`; the dialog removes the command when the code is redeemed, as today.

## 4. What the checks prove — the sentence the dialog and the guides carry

> The command checks the setup script, and the script checks the release's checksums, against values this server was built with; the worker is then checked against those checksums. A download that was altered, or a release changed after this server was built, is refused. It does not show that the release was built correctly in the first place; its build provenance can be checked by hand (`gh attestation verify`).
