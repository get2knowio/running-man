# Releasing

A release is a tag `vMAJOR.MINOR.PATCH` on `main`, a GitHub release, the image
`ghcr.io/get2knowio/running-man:<version>` for `linux/amd64` and `linux/arm64`,
the [runner image](./runner-image.md)
`ghcr.io/get2knowio/running-man-runner:<version>` for the same two platforms,
and the files attached to the release:

| Asset | For |
| --- | --- |
| `running-man-worker` | macOS on Apple Silicon (the name it has always had) |
| `running-man-worker-linux-x64` | Linux on x86-64 with AVX2 (any CPU since about 2013) |
| `running-man-worker-linux-x64-baseline` | Linux on x86-64 without AVX2: older machines, and virtual machines given a generic CPU type ([which one](./linux-worker.md#1-get-the-worker)) |
| `running-man-worker-linux-arm64` | Linux on ARM64 |
| `install.sh` | the setup script, byte for byte `scripts/install.sh` at the released commit (from 0.8.0) |
| `SHA256SUMS` | the five checksums — the four workers and `install.sh` — as `sha256sum` writes them |

All four workers are built from the same source by `bun run build:worker`. Only
the Apple Silicon one holds the macOS-guest method: `worker/build.test.ts`
bundles the worker for each of the four targets and fails if a Linux or Intel
build contains it, or the Apple Silicon build lacks it. Verify a
download with `sha256sum -c SHA256SUMS --ignore-missing` (`shasum -a 256 -c` on
macOS). From 0.8.0 each of the five files also has a build attestation:

```sh
gh attestation verify running-man-worker-linux-x64 --repo get2knowio/running-man
```

From 0.8.1 the image has one too, for the digest that was pushed, kept both in GitHub's log and
in the registry beside the image:

```sh
gh attestation verify oci://ghcr.io/get2knowio/running-man:0.8.1 --repo get2knowio/running-man
```

`gh` reads the digest the tag names now and looks for an attestation of that digest; it says which
workflow run of this repository built it. It needs `gh auth login` and, to read the image, a
`docker login ghcr.io` if the package is not public. It is the image index — both platforms — that
is attested, which is what a tag names; an image from 0.8.0 or earlier has none.

The image carries `release/SHA256SUMS`, that same file: the server states from it, in the setup
command the dashboard shows, the checksum of `install.sh` and of the checksum file, and tells a
host which checksum its worker must have. The image carries no script and no worker, and the
server serves neither.

## One click

1. Raise `version` in `package.json` **and the `VERSION=` line of `scripts/install.sh`** in a pull
   request and merge it. A test fails when the two differ.
2. In GitHub: **Actions → Release → Run workflow**, on `main`.

The workflow, in this order (from 0.8.0):

1. runs the tests and refuses a version that already has a tag;
2. creates the release as a **draft** for the commit, with generated notes. A draft is not
   public and has no tag yet;
3. builds the four workers, adds `install.sh`, writes `SHA256SUMS`, attests the five files;
4. uploads the six files to the draft, checks that the draft holds exactly those six, and reads
   them back: the draft's `SHA256SUMS` is the one that was built, and every file matches it;
5. builds the runner image for each platform, runs each as a hardened runner is run
   (`runner-image/test.sh`), and only then pushes it under `<version>` and
   `<version>-runner<the Actions runner's version>` and attests its digest;
6. builds and pushes the image, with that `SHA256SUMS` in it and, in `release/RUNNER_IMAGE`, the
   runner image just pushed, by digest; and (from 0.8.1) attests the image at the digest that was
   pushed;
7. **only then publishes** the release, which creates the tag.

Nothing is ever uploaded to a release that is already published, and the image is not pushed
before the draft is complete. The runner image is pushed before the server's image, which is what
names it: until then nothing does. Between 6 and 7 — one request — the image of the new version is out
and its release is not yet: a server started from it in that moment shows a setup line whose
download answers "there is no release". Publishing ends that.

It only runs on `main`.

### The runner image's package, once

The first release that pushes `ghcr.io/get2knowio/running-man-runner` creates that package, and a
new package of an organization is private unless the organization's settings say otherwise. A host
pulls it without signing in, so **make it public before any server is upgraded to that release**:
on GitHub, the organization's **Packages → running-man-runner → Package settings → Change
visibility → Public**. On the same page, under **Manage Actions access**, this repository must
have **Write** (it has, when the workflow created the package) so that later releases can push.
It is needed once. Until it is done, a host asked to check the image is held, and its card says
that the registry refused the pull (`denied`).

### Keeping the Actions runner current

GitHub stops dispatching jobs to a runner version some weeks after a newer one is out (63 days on
GitHub.com, by its documentation; [what an operator sees and how to check](./runner-image.md#the-actions-runner-inside-it)).
So the runner in the image has to follow GitHub's, and a release has to go out with it.

Each week Dependabot (`.github/dependabot.yml`) looks at the `FROM` line of
`runner-image/Dockerfile` and, when GitHub has published a newer runner image, opens a pull
request that changes the version and the digest together. That pull request is not complete as
Dependabot opens it, on purpose — a person finishes it:

1. `docs/runner-image.md` names the runner's version, and a test holds it to the Dockerfile's:
   change it there (and re-measure the image's sizes if the base changed much).
2. The checks build the image on the new base and run `runner-image/test.sh` and the worker's own
   `check` against it. They must pass before it is merged.
3. Merge, then release: nothing reaches a host until a release publishes the image and its server
   is upgraded. **Before each release**, look at the open Dependabot pull request, if there is one,
   and take it first.

By hand it is the same change: the `FROM` line, version and digest together; the digest is that of
the image index (`docker buildx imagetools inspect ghcr.io/actions/actions-runner:<x.y.z>`).

Whether Dependabot really opens that pull request in this repository has not been seen yet: the
configuration was added without a newer runner being out. If a week after a new
[`actions/runner` release](https://github.com/actions/runner/releases) there is none, make the
change by hand and look at the repository's **Insights → Dependency graph → Dependabot** log.

### If a run fails

Starting the workflow is the whole of releasing, and so is recovering: nothing below needs a
release to be made or changed by hand.

| Where it stopped | What exists | What to do |
| --- | --- | --- |
| The tests, or reading the version | nothing | Fix, merge, **Run workflow** again |
| After the draft was made: building, attesting, uploading, checking | a draft, without a tag, perhaps with some files | **Re-run failed jobs** if nothing in the repository has to change. If it has: fix, merge, **Run workflow** again — it finds the draft, **takes it over for the new commit**, and every file is uploaded again over the old one |
| Building, testing or pushing the runner image | a complete draft, and perhaps the runner image under this version's two tags, which nothing names yet | the same: built again it has another digest, and the server's image, built after it, names that one |
| Pushing the image | a complete draft | the same |
| Attesting the image (from 0.8.1) | a complete draft and the image, under the version's tags (and `latest`), without an attestation | **Re-run failed jobs**, soon: the image is built again from the same commit and files, pushed, and attested. If it fails the same way again the fault is in the workflow, not in GitHub's signing service: fix, merge, **Run workflow** again, as for any step after the draft |
| Publishing | a complete draft and the image | **Re-run failed jobs**: it is the one request that was missing |

Between the image being pushed and the release being published — two steps now, the attestation and
the publishing, where it was one — the image is out and the release is still a draft, whose files
nobody can download. A server that takes the image in that time shows a setup command, and tells
its hosts of a worker, that cannot be fetched yet; nothing already running is affected, and it
ends when the release is published. That is why a failure here is recovered at once and the run is
watched to its end.

What a second run does to the first one's leftovers: a draft is retargeted to the commit that is
being built; an upload replaces the file of the same name; the image's tags move to the new build;
attestations of the first attempt stay in GitHub's log and describe files that were never
published. The same holds for the image: built again, it has **another digest**, which gets an
attestation of its own. Attestations are only ever added — one that is there already makes nothing
fail — so the earlier digest keeps its attestation, which stays true of it (that run did build it),
while no tag names that digest any more; `gh attestation verify oci://…:<version>` follows the tag
and so checks the build that was kept. A whole second run builds the workers again, and their bytes are not guaranteed to be
the same as the first attempt's — which is why the files are read back from the draft and the
image is pushed after them, from the same checksum file, in the same run.

A version that has a **tag** is released and is never built again: raise the version. A draft
that should not be finished at all is deleted in the GitHub interface (Releases → the draft →
Delete), by someone who may; nothing else needs that. More than one draft of the same version
stops the workflow, which says so: delete the extra ones.

**Publish Docker Image** can also be started by hand with the tag of a draft: it builds the commit
the draft names and finishes it.

### Immutable releases — a repository setting for the owner to turn on

Because every file is on the release before it is published, the repository can have GitHub's
**immutable releases** turned on (Settings → General → Releases). With it on, the assets and the
tag of a published release cannot be changed or deleted by anyone, which is what the setup
command's checksums rely on. The workflows do not turn it on and cannot. **Turn it on after the
first release made this way (0.8.0) has been looked at**, not before: a release made by the old
order — published first, assets uploaded afterwards — would fail with the setting on.

Turn it on **before the second release**, once these have been looked at on 0.8.0: the release
has exactly the six files; `sha256sum -c SHA256SUMS` passes on a download of them;
`gh attestation verify` passes for one worker and for `install.sh`; the tag points at the released
commit; from 0.8.1, `gh attestation verify oci://ghcr.io/get2knowio/running-man:<version> --repo
get2knowio/running-man` passes for the image; and `docker run --rm ghcr.io/get2knowio/running-man:0.8.0 cat release/SHA256SUMS` prints
the release's file. With the setting on, a failed run is recovered exactly as above — a draft is
not immutable — but a published release with a mistake in it can only be followed by a new
version.

**LIVE VALIDATION PENDING.** Neither the draft-then-publish order, nor taking over a draft, nor
reading the files back from a draft, nor the attestation step has been run on GitHub yet: they
were written from GitHub's documentation, their shell steps were run here against stand-ins for
`gh` and `git`, and the files were checked with `actionlint`. The first release made this way is
their first real run; watch it. The same goes for the attestation of the image, added in 0.8.1:
its inputs are those of the action's own documentation for the pinned major version, and its first
real run is the release of 0.8.1.

## By hand

Publishing a release in the GitHub interface **no longer** starts anything: a release published
that way would have no assets. To release by hand, create a **draft** for the commit with the tag
name `v<version>`, then run **Actions → Publish Docker Image → Run workflow** with that tag. The
workflow refuses a release that is already published.

## How the pieces fit

- `.github/workflows/release.yml` — the one-click workflow.
- `.github/workflows/publish.yml` — builds one version for a draft release, puts the files on
  the draft and checks them there, pushes the image, and publishes last. It is called by `release.yml` with a `tag` input, or started by hand for a draft.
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

## A release that fixes a vulnerability in the worker: the version floor

A release can set a **version floor** for worker updates: the lowest worker version a host may be
moved to, or rolled back to by hand. It is one constant, `UPDATE_FLOOR` in `shared/release.ts`,
and `null` while no release has set one.

To set it, in the pull request of the release that carries the fix:

1. Set `UPDATE_FLOOR` to **that release's own version** (`"0.13.2"`, say). Never higher: a floor
   above the release that sets it would refuse the release itself, and a test fails on it
   (`worker/lifecycle/update.test.ts`, "this release sets none, and a floor is never above the release that sets it").
2. Leave it there in every later release. Raise it only for another such fix; never lower it.
3. Say in the release notes that the floor was set, and why.

What then refuses, each naming the floor: a worker of that release or later refuses `update --to`
and a dashboard instruction below it, and `update rollback` below it; the server of that release
states the floor to workers in `hello`, so a worker with this feature that is older than the fix
refuses `update --to` below it too; and a server does not ask a host to go below the floor that
host's worker reports. The floor is a constant and not a line of `SHA256SUMS` because a worker
from before this refuses a checksum file with a line it does not know.

What it does not do: a worker from before the floor existed (0.12.0 and older) knows none; and a
new version that fails to start is still put back to the version before by itself
([Linux guide](./linux-worker.md#update)).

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
