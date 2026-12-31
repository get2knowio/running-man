<!-- SPECKIT START -->
For additional context about technologies to be used, project structure,
shell commands, and other important information, read the plan of the
feature in work: `plan.md` in the directory that `.specify/feature.json`
names or, where that file is absent, in the highest-numbered directory
under `specs/` (today `specs/014-whole-landscape/plan.md`)
<!-- SPECKIT END -->

<!-- Everything below is hand-maintained. Do not move it inside the SPECKIT
     markers above: `speckit.agent-context.update` regenerates that block and
     will silently discard anything added there. -->

Design artifacts: one directory per feature under `specs/<number>-<name>/`
(`spec.md`, `research.md`, `plan.md`, `tasks.md`, `contracts/`, `quickstart.md`,
`evidence/`). A feature's `tasks.md` is the record of what is built: ticked tasks
and its "As built" sections; an unticked task carries the number of the issue
that tracks it. The highest number is the newest feature. No single spec is
"the current one": read the spec that owns the code you are changing.

Built, with the release that first carried it:
- 002 first ARM64 job, 003 capacity control, 004 sleep recovery — 0.4.0
- 006 cloud switch and spend — 0.5.0
- 008 pool of hosts, increment A — 0.6.0 (increment B, the built-in local host,
  was retired by the owner on 2026-12-31: see the head of its `spec.md`)
- 010 several repositories, increment A — 0.7.0
- 009 host setup: increment A (setup, local update, remove) — 0.8.0;
  increment B (update from the dashboard) — 0.12.0
- 012 activity graphs — 0.9.0
- 014 whole landscape: increment B (count everything) — 0.9.1; increment A
  (the home page) — 0.9.2
- 013 engine runners, increment B (the sandboxed kind on a Mac) — 0.10.0
- 005 macOS jobs — 0.12.0
- 011 scale sets, slices B1 and B2 (beside standing runners; several
  organizations on the same slots) — the release after 0.12.0. Experimental, off
  unless `SCALE_SETS=true`, built against a stand-in for GitHub and not validated
  live: `docs/scale-sets.md`

Designed and not built (each has an issue; the numbers are in the `tasks.md`):
009 increment C, 010 increment D, 013 increment C, 014 increments C to F.

Contracts that describe what runs today:
- Host lifecycle (setup, update, remove): `specs/009-host-setup/contracts/host-lifecycle.md`,
  and its machine-readable form `protocol/host-lifecycle/` (`bun scripts/lifecycle-vectors.ts --check`)
- Release assets and the setup script: `specs/009-host-setup/contracts/release-assets.md`
- Hosts, offerings, labels: `specs/008-runner-host-pool/contracts/`
- Launch methods (the kinds of runner a host can offer): `specs/013-engine-runners/contracts/launch-method.md`,
  `specs/005-macos-jobs/contracts/`
- Targets, runner groups, the allocation, the GitHub port: `specs/010-several-repositories/contracts/`
- The home page's snapshot: `specs/014-whole-landscape/contracts/`
- Scale sets (the session with GitHub's Actions service, the operator's routes):
  `specs/011-scale-sets/contracts/`
- The cloud switch: `specs/006-cloud-runners/contracts/`; env vars: `specs/002-first-arm64-job/contracts/env.md`

Hard rules:
- Running Man has no built-in dependency on Hola. It is a standalone Dockerized
  app; Hola is one optional deployment target, handled by configuration and docs.
- The server never talks to a container engine or a hypervisor. Only workers run containers or virtual machines.
- Long-lived GitHub credentials stay on the server. The JIT runner config is
  never stored, logged, or put on a command line.
- Architecture is established by measurement, never from labels or names.
- Deferred work becomes GitHub issues, never inline TODOs.
- `specs/001-runner-management-ui/` is historical reference only.

Spec prompt queue (used by `/speckit-next`):
- Notion database "Spec Prompts": https://app.notion.com/p/f3a39e966f39462795d2569434bc02d4
- Data source: `collection://516ed990-1104-4f13-885b-449efbb836a1`
- The database is shared across projects. Only rows whose Name starts with
  "Running Man" belong to this repo; take them by `Sequence`.
