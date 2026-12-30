# Contract: Operator API — what the macOS offering adds

> **Revised on 2026-12-29 onto hosts and offerings.** The first text added routes and settings for a "macOS target". None is needed.

**No route is added and none changes.** The offering is addressed like any other:

- `PUT /api/hosts/:hostId/offerings/macos%2Farm64%2Ftart-vm/capacity` — Start, number, Drain, Resume; refusals `over_host_maximum`, `over_offering_maximum` (the host's reported ceiling) as built by 008 and issue #59.
- `PUT /api/hosts/:hostId/capacity` — Drain or Resume every offering of the host.
- Retry of a held offering, the snapshot, the runner list and the evidence export: unchanged shapes. An `OfferingView` for this key has `os: "macos"`, `method: "tart-vm"`, labels as in FR-010, `offeringMax` as reported.

What the dashboard adds, in words only: the hold sentences for this offering's refusal codes ([macos-verification.md](./macos-verification.md)), and on the offering's card the image's measured macOS version and the runner version once a guest has been measured.

Settings: none. There is no macOS label setting and no macOS maximum on the server.
