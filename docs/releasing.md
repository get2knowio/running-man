# Releasing

A release is a tag `vMAJOR.MINOR.PATCH` on `main`, a GitHub release, the image
`ghcr.io/get2knowio/running-man:<version>` for `linux/amd64` and `linux/arm64`,
and the files attached to the release:

| Asset | For |
| --- | --- |
| `running-man-worker` | macOS on Apple Silicon (the name it has always had) |
| `running-man-worker-linux-x64` | Linux on x86-64 with AVX2 (any CPU since about 2013) |
| `running-man-worker-linux-x64-baseline` | Linux on x86-64 without AVX2: older machines, and virtual machines given a generic CPU type ([which one](./linux-worker.md#1-get-the-worker)) |
| `running-man-worker-linux-arm64` | Linux on ARM64 |
| `install.sh` | the setup script, byte for byte `scripts/install.sh` at the released commit (from 0.8.0) |
| `SHA256SUMS` | the five checksums — the four workers and `install.sh` — as `sha256sum` writes them |

All four workers are built from the same source by `bun run build:worker`; verify a
download with `sha256sum -c SHA256SUMS --ignore-missing` (`shasum -a 256 -c` on
macOS). From 0.8.0 each of the five files also has a build attestation:

```sh
gh attestation verify running-man-worker-linux-x64 --repo get2knowio/running-man
```

The image carries `release/SHA256SUMS`, that same file: the server states from it, in the setup
command the dashboard shows, the checksum of `install.sh` and of the checksum file, and tells a
host which checksum its worker must have. The image carries no script and no worker, and the
server serves neither.

## One click

1. Raise `version` in `package.json` **and the `VERSION=` line of `scripts/install.sh`** in a pull
   request and merge it. A test fails when the two differ.
2. In GitHub: **Actions → Release → Run workflow**, on `main`.

The workflow, in this order (from 0.8.0):

1. runs the tests and refuses a version that already has a tag or a release;
2. creates the release as a **draft** for the commit, with generated notes. A draft is not
   public and has no tag yet;
3. builds the four workers, adds `install.sh`, writes `SHA256SUMS`, attests the five files;
4. builds and pushes the image, with `SHA256SUMS` in it;
5. uploads the six files to the draft, checks that the draft holds exactly those six, and
   **only then publishes** the release, which creates the tag.

Nothing is ever uploaded to a release that is already published.

It only runs on `main`. If a step after the draft was created fails, fix the cause and re-run the
failed jobs, or start **Publish Docker Image** by hand with the tag: it finishes a draft. A draft
that should not be finished is deleted in the GitHub interface; then the version can be released
again.

### Immutable releases — a repository setting for the owner to turn on

Because every file is on the release before it is published, the repository can have GitHub's
**immutable releases** turned on (Settings → General → Releases). With it on, the assets and the
tag of a published release cannot be changed or deleted by anyone, which is what the setup
command's checksums rely on. The workflows do not turn it on and cannot. **Turn it on after the
first release made this way (0.8.0) has been looked at**, not before: a release made by the old
order — published first, assets uploaded afterwards — would fail with the setting on.

Neither the draft-then-publish order nor the attestation step has been run on GitHub yet: they
were written from GitHub's documentation and checked with `actionlint` only.

## By hand

Publishing a release in the GitHub interface **no longer** starts anything: a release published
that way would have no assets. To release by hand, create a **draft** for the commit with the tag
name `v<version>`, then run **Actions → Publish Docker Image → Run workflow** with that tag. The
workflow refuses a release that is already published.

## How the pieces fit

- `.github/workflows/release.yml` — the one-click workflow.
- `.github/workflows/publish.yml` — builds one version for a draft release and publishes it
  last. It is called by `release.yml` with a `tag` input, or started by hand for a draft.
- `.github/workflows/test.yml` — the checks, also callable.

`latest` moves to every release whose tag has no pre-release suffix.

## A release that migrates the database

From 0.7.0 a server refuses to start on a database whose schema version is
newer than the one it knows (`DatabaseNewerError` in `src/db/schema.ts`): it
says so in one line and changes nothing. Releases before 0.7.0 have no such
check, and what was promised for them stands (a 0.6.0 server opens a database
that 0.6.1 migrated). For every release after 0.7.0 it means that a migration,
however small, ends going back in place: the upgrade notes of such a release
must tell the operator to copy `DATA_DIR` first, and must not promise that the
previous release can still open the database.

## Moving to release-please later

The layout is chosen so that release-please can take over step 1 and the tag
without changing how things are published:

- tags are `v`-prefixed semantic versions, and the version of record is
  `package.json` (release-please's `node` release type);
- a release-please workflow would call `publish.yml` with
  `tag: ${{ steps.release.outputs.tag_name }}` when
  `steps.release.outputs.release_created` is true, in place of `release.yml`.

release-please reads Conventional Commits (`feat:`, `fix:` …) to choose the next
version and write the changelog, so squash-merge titles would need to follow
that form.
