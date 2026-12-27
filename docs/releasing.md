# Releasing

A release is a tag `vMAJOR.MINOR.PATCH` on `main`, a GitHub release, the image
`ghcr.io/get2knowio/running-man:<version>` for `linux/amd64` and `linux/arm64`,
and the worker binaries attached to the release:

| Asset | For |
| --- | --- |
| `running-man-worker` | macOS on Apple Silicon (the name it has always had) |
| `running-man-worker-linux-x64` | Linux on x86-64 with AVX2 (any CPU since about 2013) |
| `running-man-worker-linux-x64-baseline` | Linux on x86-64 without AVX2: older machines, and virtual machines given a generic CPU type ([which one](./linux-worker.md#1-get-the-worker)) |
| `running-man-worker-linux-arm64` | Linux on ARM64 |
| `SHA256SUMS` | the four checksums, as `sha256sum` writes them |

All four are built from the same source by `bun run build:worker`; verify a
download with `sha256sum -c SHA256SUMS --ignore-missing` (`shasum -a 256 -c` on
macOS).

## One click

1. Raise `version` in `package.json` in a pull request and merge it.
2. In GitHub: **Actions → Release → Run workflow**, on `main`.

The workflow runs the tests, refuses a version that already has a tag or a
release, creates the tag and the release with generated notes, then builds and
publishes the image and the worker binaries. Edit the release notes afterwards if
you want to say more.

It only runs on `main`. If a step after "Create the release" fails, fix the
cause and re-run the failed jobs; the release already exists and the publishing
steps can be repeated.

## By hand

Publishing a release in the GitHub interface still works: it starts
**Publish Docker Image** for that tag.

## How the pieces fit

- `.github/workflows/release.yml` — the one-click workflow.
- `.github/workflows/publish.yml` — builds one tag. It runs on a published
  release and can be called by another workflow with a `tag` input. A release
  created by a workflow with GitHub's built-in token does not start other
  workflows, which is why `release.yml` calls it directly.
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
