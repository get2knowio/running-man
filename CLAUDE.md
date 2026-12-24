<!-- SPECKIT START -->
For additional context about technologies to be used, project structure,
shell commands, and other important information, read the current plan
at specs/001-runner-management-ui/plan.md
<!-- SPECKIT END -->

<!-- Everything below is hand-maintained. Do not move it inside the SPECKIT
     markers above: `speckit.agent-context.update` regenerates that block and
     will silently discard anything added there. -->

Key design artifacts:
- Spec: `specs/001-runner-management-ui/spec.md`
- Research decisions: `specs/001-runner-management-ui/research.md`
- Data model: `specs/001-runner-management-ui/data-model.md`
- API contract: `specs/001-runner-management-ui/contracts/api.md`
- Env vars: `specs/001-runner-management-ui/contracts/env.md`
- Validation guide: `specs/001-runner-management-ui/quickstart.md`

Spec prompt queue (used by `/speckit-next`):
- Notion database "Spec Prompts": https://app.notion.com/p/f3a39e966f39462795d2569434bc02d4
- Data source: `collection://516ed990-1104-4f13-885b-449efbb836a1`
- The database is shared across projects. Only rows whose Name starts with
  "Running Man" belong to this repo; take them by `Sequence`.
