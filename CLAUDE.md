<!-- SPECKIT START -->
For additional context about technologies to be used, project structure,
shell commands, and other important information, read the current plan
at specs/002-first-arm64-job/plan.md
<!-- SPECKIT END -->

<!-- Everything below is hand-maintained. Do not move it inside the SPECKIT
     markers above: `speckit.agent-context.update` regenerates that block and
     will silently discard anything added there. -->

Key design artifacts (current feature, `specs/002-first-arm64-job/`):
- Spec: `specs/002-first-arm64-job/spec.md`
- Research decisions: `specs/002-first-arm64-job/research.md`
- Data model: `specs/002-first-arm64-job/data-model.md`
- Operator API: `specs/002-first-arm64-job/contracts/operator-api.md`
- Worker API: `specs/002-first-arm64-job/contracts/worker-api.md`
- Worker CLI: `specs/002-first-arm64-job/contracts/worker-cli.md`
- Env vars: `specs/002-first-arm64-job/contracts/env.md`
- Validation guide: `specs/002-first-arm64-job/quickstart.md`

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
