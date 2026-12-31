# The runner image

A container runner is started from one image, the same for every host. From the
release that first publishes it, that image is by default **Running Man's
runner image**:

```
ghcr.io/get2knowio/running-man-runner:<the server's version>
```

It is GitHub's own runner image, `ghcr.io/actions/actions-runner`, at one
version named by digest, with a short list of packages added
([`runner-image/Dockerfile`](../runner-image/Dockerfile)). Until then the
default was GitHub's image as it is, by its moving tag `latest`.

Why an image of our own: runners are hardened by default, so a job cannot run
`sudo apt-get install` ([what each runner is given](./mac-worker.md#what-each-runner-is-given)).
What a job needs from the system has to be in the image already.

## What is in it

Everything GitHub's runner image has, unchanged: Ubuntu 24.04, the Actions
runner in `/home/runner`, the user `runner` (uid 1001), and the tools that
image installs. Seen by running it (the linux/amd64 build of 2.339.1): `git`,
`curl`, `jq`, `unzip`, `ssh`, `sudo`, `python3` (3.12), and the `docker`
client with `buildx`.

Added:

| Package | Why |
|---|---|
| `python3-venv` | `python3 -m venv` fails without it: "ensurepip is not available … apt install python3.12-venv". The image has Python, because a package of the base needs it, but not this part of it. |
| `zstd` | The cache actions compress with `zstd` when the runner has it. Without it, a cache saved by a runner that has it is not found. |
| `build-essential` | A C and C++ compiler, `make` and the C library's headers. A Python package that has no prebuilt wheel for the job's Python is built from source when it is installed, and without a compiler that stops with "No such file or directory: 'cc'". |
| `xz-utils` | `tar -xJf` fails without it. |
| `zip` | The base has `unzip` and not `zip`: a step that packs an archive fails with "zip: command not found". |
| `wget` | Scripts that download with `wget` and not `curl` stop with "wget: not found". |
| `rsync` | Copy and deploy steps call it, and several actions shell out to it. |
| `file` | Build and packaging scripts call it to tell what an artefact is. |

**The rule.** The first four are each there for a failure that was seen. The
last four (`zip`, `wget`, `rsync`, `file`) were added together before one was,
by the owner's decision: they are small, a step reaches for them without saying
so, and a hardened job cannot install them. Anything further comes in the first
way: when a job is seen to fail for want of it. Until then, build on top of the
image ([adding to it](#adding-to-it)).

Nothing else is added, and nothing is removed. The home directory, the user,
the working directory and the environment are the base image's. Each release
runs both builds, linux/amd64 and linux/arm64, the way a hardened runner is
run (no capabilities, no new privileges, no network) before it publishes them:
a virtual environment is made and has `pip`, `zstd` answers, a C program is
compiled and run, an xz archive is read, a zip archive is packed and read
back, `wget` starts, a directory is copied with `rsync`, `file` names the
runner program, the package list is what is installed, the runner program
is built for the machine it runs on, and `/home/runner/run.sh` is there
([`runner-image/test.sh`](../runner-image/test.sh)).

The first four packages add about 425 MB to the image on disk (1.81 GB becomes
2.24 GB) and about 110 MB to what is downloaded (451 MB becomes about 561 MB),
measured for linux/amd64. The compiler is most of it: about 368 MB on disk and
97 MB downloaded. `zip`, `wget`, `rsync` and `file` were added after that
measurement and the image has not been measured again with them: the sizes on
this page are without them.

### Which packages, at which versions

The base is named by digest, but the packages are installed from Ubuntu's
archive as it is on the day of the build, so that each build takes the
security fixes that are out. That makes a build **not reproducible**: the same
Dockerfile built on another day can hold other versions. Packages are not
pinned to a dated snapshot, by the owner's decision; instead each build writes
down what it installed. Every package of the image — the base's and the added
ones — is listed with its version and architecture, one per line, in a file in
the image itself:

```sh
docker run --rm --entrypoint cat ghcr.io/get2knowio/running-man-runner:<version> /usr/share/running-man/packages.tsv
```

The list is written by the same build step that installs the packages, each
platform has its own, and the release's test compares it with what
`dpkg-query` says in the running image before anything is pushed. It is
published with the image, at the digest the release attests; it is not a
separate file of the release. To compare two releases, read both and `diff`
them.

## What is not in it

It is **not** a copy of a GitHub-hosted runner's image, which holds many
toolchains and is tens of gigabytes. Looked for in this image and not found:
`pip` outside a virtual environment, Node.js. Node.js is left out on purpose,
by the owner's decision: a workflow brings its own with `actions/setup-node`,
at the version it wants. Language toolchains are meant to come from
the `setup-*` actions, which install into the tool cache as the `runner` user
and need no root. System packages that a job needs are added by building an
image on top of this one.

## Adding to it

Build an image of your own from this one, and name it in the dashboard. Keep
the last line: the runner must not run as root.

```dockerfile
FROM ghcr.io/get2knowio/running-man-runner:<version>
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends libpq-dev graphviz \
    && rm -rf /var/lib/apt/lists/*
USER runner
```

Then either build it on every host, under one name:

```sh
docker build -t my-runner:1 .                     # on each host, as a user who may use its engine
running-man-worker check --image my-runner:1      # the worker's own checks of it
```

or build it once for the architectures of your hosts and push it to a registry
every host can pull from:

```sh
docker buildx build --platform linux/amd64,linux/arm64 -t registry.example/team/runner:1 --push .
```

and, with every host drained, put that name in **Settings → Runner image** and
resume. A host pulls an image only when it does not have it, or has it for
another architecture, so an image that exists only on the hosts works. An
image you name is kept: no upgrade of the server replaces it. The image must
keep what the worker relies on: the Actions runner in `/home/runner` and a
`/bin/sh` ([what a replacement image must hold](./mac-worker.md#replacing-an-existing-self-hosted-runner-reuse-its-label)).

Your image is built from one version of ours and does not follow it. Build it
again when you upgrade.

## How a host comes to use it

No host stores the image's name. The server sends it with every check and
every start, and it is one setting for all hosts (**Settings → Runner image**).

- **Nothing was ever set there.** The server uses the default of its own
  release. Upgrading the **server** to a release that has the runner image is
  what moves every host to it; nothing is run on a host, and the workers need
  no update for it. A released server names the image by the digest that its
  release pushed, so every host runs the same bytes.
- **An image was set there.** It stays, whatever the release.
- **Going back to the default.** The settings page names the default of the
  release; save that name. It is then the default again and follows later
  releases.
- **GitHub's own image.** Name it by version, for example
  `ghcr.io/actions/actions-runner:2.339.1`. The name
  `ghcr.io/actions/actions-runner:latest` is refused: it is what an earlier
  release stored for "nothing was set", so it now means the default.

After the server restarts, each host reports, and is asked to check the image
before anything is started on it. A host that does not have the image pulls it
during that check: about 561 MB for one architecture, less where the host
already has GitHub's image of the same version, whose layers are shared.
Meanwhile runners that were already running go on, from the image they were
started with; no new runner is started on that host, and the others are not
held back. When the check has passed, the host starts runners again. If the
pull fails, the host is held and its card says what the engine answered.

Going back to an earlier server on the same data goes back to what that server
started before: the setting itself is not rewritten.

`running-man-worker check` with no `--image` on a paired host measures the image
its **server** starts runners from — the one set in the dashboard, or that
server's release default — and its first line says so. On a host that is not
paired, or whose server does not answer or is too old to say, it measures the
runner image of the **worker's** version and says that instead; give it the name
the settings page shows with `--image`.

## Where it was built

Each release pushes the image for linux/amd64 and linux/arm64 under two tags,
`<version>` and `<version>-runner<the Actions runner's version>`, and attests
the digest, as it does for the server's image:

```sh
gh attestation verify oci://ghcr.io/get2knowio/running-man-runner:<version> --repo get2knowio/running-man
```

There is no `latest` tag.

## The Actions runner inside it

The image holds the Actions runner of the version its Dockerfile names; the
second tag says which. It changes only with a release of Running Man that
names a newer one. The worker never pulls an image again that a host already
has under the same name, which was as true of `latest` before: a host that
pulled it kept that runner until someone pulled again.

**GitHub stops taking an old runner.** These runners do not update themselves
(the image is what is updated). GitHub's documentation says a runner that does
not update itself must be updated within 63 days of a newer version being made
available on GitHub.com (30 days on GitHub Enterprise Server), and gives two
dates for each version: after `runtime_deprecates_at` jobs are no longer
dispatched to runners of that version, and after `registration_deprecates_at`
such a runner can no longer register. What a job then looks like from here has
**not been observed** by this project: expect jobs that stay queued although
runners are shown as started, or runners that end at once.

Running Man does not yet warn about this. To see where the runner of your
image stands, ask GitHub with a token that administers the repository (or the
organization: `orgs/<org>/…`); `null` means no date is set:

```sh
gh api repos/<owner>/<repo>/actions/runners/deprecations/<the runner's version>
```

What keeps the image current: each week Dependabot proposes the next runner
for [`runner-image/Dockerfile`](../runner-image/Dockerfile), version and
digest together; a release of Running Man that includes it publishes the image
with the newer runner, and upgrading the server moves every host that uses the
default image to it. An image of your own is yours to rebuild. So: upgrade
within two months of a release that names a newer runner, and watch
[`actions/runner` releases](https://github.com/actions/runner/releases) if you
keep an image of your own.

## Engine runners

A runner of the kind `sbx-sandbox` is not started from this image: its
environment is the sandbox tool's. Nothing on this page applies to it.
