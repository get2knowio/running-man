# release/

The release workflow (`.github/workflows/publish.yml`) puts `SHA256SUMS` here before it builds the
image: the checksums of the files published with that version — the four workers and `install.sh`.

The server reads it to state, in the setup command the dashboard shows, the checksum of the script
and of the checksum file itself, and to tell a host which checksum its worker must have. It serves
none of those files: a host fetches them from the GitHub release.

In a checkout there is no `SHA256SUMS`, and the dashboard says that the one-line setup needs a
server built from a release.
