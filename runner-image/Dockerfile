# The runner image Running Man starts runners from by default: GitHub's own runner image, unchanged,
# plus the few packages listed below. docs/runner-image.md says what is in it and how to add to it.
#
# The base is named by version AND by the digest of its image index (linux/amd64 and linux/arm64):
# the version is for the reader and for the tag the release gives this image, the digest is what is
# built from. Both change together, in one reviewed commit: Dependabot proposes it each week
# (.github/dependabot.yml), and docs/releasing.md says what else that pull request needs.
FROM ghcr.io/actions/actions-runner:2.339.1@sha256:c42d2486c3e48af611257202bf1616cceaa916d5b56d5a1c84a5a138d206e84f

USER root

# A job cannot install these itself: runners are hardened by default, so `sudo apt-get install` does
# not work in a job. Each one is here for a failure that was seen, not to resemble a hosted image.
#   python3-venv  `python3 -m venv` fails without it ("ensurepip is not available"); the image's
#                 Python comes with the base (software-properties-common needs it).
#   zstd          the cache actions compress with it when it is there, and do not find a cache
#                 that another runner saved with it when it is not.
#   build-essential  a Python package with no prebuilt wheel for the job's Python is built from
#                 source at install time and stops with "No such file or directory: 'cc'".
#   xz-utils      `tar -xJf` fails without it. build-essential brings it today; it is named so that
#                 it stays if that changes.
# Four small tools were added before a failure was seen, by the owner's decision: each is what a step
# reaches for without saying so, and a hardened job cannot install it.
#   zip           the base has `unzip` and not `zip`: a step that packs an archive to upload fails.
#   wget          scripts that download with `wget` and not `curl` stop with "wget: not found".
#   rsync         deploy and copy steps call it, and several actions shell out to it.
#   file          `file` names what a built artefact is; build and packaging scripts call it.
#
# The versions are whatever the archive holds on the day of the build: security fixes are taken at
# every build, and two builds of one release can differ. So the build writes down what it installed:
# every package of the image with its version and architecture, one per line, in
# /usr/share/running-man/packages.tsv — in the image, and so published with it at its digest.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3-venv zstd build-essential xz-utils zip wget rsync file \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /usr/share/running-man \
    && dpkg-query -W -f='${Package}\t${Version}\t${Architecture}\n' > /usr/share/running-man/packages.tsv

# Exactly as the base leaves them: the user (uid 1001), the working directory /home/runner and its
# mode, the environment, and no entrypoint. The worker measures these; it does not assume them.
USER runner
