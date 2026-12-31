# release/

The release workflow (`.github/workflows/publish.yml`) puts `SHA256SUMS` here before it builds the
image: the checksums of the files published with that version — the four workers and `install.sh`.

The server reads it to state, in the setup command the dashboard shows, the checksum of the script
and of the checksum file itself, and to tell a host which checksum its worker must have. It serves
none of those files: a host fetches them from the GitHub release.

It also puts `RUNNER_IMAGE` here: one line, the runner image that release pushed, by tag and
digest (`ghcr.io/…-runner:<version>@sha256:…`). A released server starts runners from exactly that
image when the operator has named none. In a checkout there is no such file, and the default is
named by the version's tag alone ([the runner image](../docs/runner-image.md)).

In a checkout there is no `SHA256SUMS`, and the dashboard says that the one-line setup needs a
server built from a release.
