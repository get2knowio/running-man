# running-man

## Development

This repo ships a [dev container](https://containers.dev/) based on the
[`python-agentic`](https://github.com/get2knowio/devcontainer-templates/tree/main/src/python-agentic)
template from `get2knowio/devcontainer-templates`.

Open the folder in VS Code and choose **Dev Containers: Reopen in Container**, or use the
[Dev Container CLI](https://github.com/devcontainers/cli):

```sh
devcontainer up --workspace-folder .
```

### What's included

- Python + Node.js 22, Docker-in-Docker, AWS CLI, GitHub CLI, jq
- AI CLIs: **Claude Code** and **Spec Kit** (`specify`)
- Modern CLI tools (bat, ripgrep, fd, fzf, eza, zoxide, neovim, tmux, lazygit, …)
- Python tooling: uv, Poetry, ruff, mypy
- GitHub Actions tooling: act, actionlint

The `ai-clis` feature is pinned to `claudeCode,specifyCli` to keep container builds fast.
To add others (Gemini CLI, Codex, Copilot, OpenCode, CodeRabbit, Beads), append them to the
`install` list in `.devcontainer/devcontainer.json`.
