<!-- SPECKIT START -->
For additional context about technologies to be used, project structure,
shell commands, and other important information, read the current plan
at specs/009-host-setup/plan.md
<!-- SPECKIT END -->

<!-- Everything below is hand-maintained. Do not move it inside the SPECKIT
     markers above: `speckit.agent-context.update` regenerates that block and
     will silently discard anything added there. -->

Key design artifacts (current feature, `specs/009-host-setup/`; increment A — setup,
local update, remove — is built, see tasks.md "Increment A as built"):
- Spec: `specs/009-host-setup/spec.md`
- Research decisions: `specs/009-host-setup/research.md` (R14, R15: the owner's decisions)
- The host lifecycle contract: `specs/009-host-setup/contracts/host-lifecycle.md`, and its
  machine-readable form `protocol/host-lifecycle/` (`bun scripts/lifecycle-vectors.ts --check`)
- Release assets, the setup script and the dashboard's command: `specs/009-host-setup/contracts/release-assets.md`
- Worker CLI: `specs/009-host-setup/contracts/worker-cli.md`
- Operator API, Worker API: `specs/009-host-setup/contracts/`
- Validation guide: `specs/009-host-setup/quickstart.md`

Previous feature (`specs/008-runner-host-pool/`; increment A
is built, increment B is gated on owner decisions — see tasks.md T074):
- Spec: `specs/008-runner-host-pool/spec.md`
- Research decisions: `specs/008-runner-host-pool/research.md`
- Data model: `specs/008-runner-host-pool/data-model.md`
- Offerings, labels and matching: `specs/008-runner-host-pool/contracts/labels.md`
- Operator API: `specs/008-runner-host-pool/contracts/operator-api.md`
- Worker API: `specs/008-runner-host-pool/contracts/worker-api.md`
- Worker CLI and the platform layer: `specs/008-runner-host-pool/contracts/worker-cli.md`
- Validation guide: `specs/008-runner-host-pool/quickstart.md`
- The cloud switch (006) and env vars are unchanged in shape by 008: see
  `specs/006-cloud-runners/contracts/` and
  `specs/002-first-arm64-job/contracts/env.md`

Hard rules:
- Running Man has no built-in dependency on Hola. It is a standalone Dockerized
  app; Hola is one optional deployment target, handled by configuration and docs.
- The server never talks to a container engine. Only the Mac worker runs Docker.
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
