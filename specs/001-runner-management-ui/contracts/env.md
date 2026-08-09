# Environment Variable Contract

All configuration is via environment variables. Copy `.env.example` to `.env` and set values before running `docker compose up -d`.

## Authentication Modes

Running Man supports two authentication modes. Configure one:

| Mode | Required Variables | Use Case |
|------|-------------------|----------|
| **GitHub OAuth** | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `APP_URL` | Interactive login via GitHub; no static PAT needed |
| **Forward Auth** | `FORWARD_AUTH_ENABLED=true`, `GITHUB_TOKEN` | A trusted home-lab proxy handles auth and passes the user header |

If neither complete configuration is present, the application is in setup-required
mode: `/health` remains public, but APIs return `401 Unauthorized` and the login
endpoint explains how to configure authentication. Forward auth takes precedence
when it is fully configured.

## GitHub API Token

| Variable | Description |
|---|---|
| `GITHUB_TOKEN` | GitHub PAT with `manage_runners:org` and/or `repo` admin scope. **Required** with Forward Auth. **Optional** with GitHub OAuth (the user's OAuth token is used). |

## GitHub OAuth (optional)

| Variable | Description | Example |
|---|---|---|
| `GITHUB_CLIENT_ID` | GitHub OAuth App client ID | `Ov23liXXXXXXXXXX` |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth App client secret | `abc123...` |
| `APP_URL` | Public base URL (used to construct OAuth callback URL) | `https://runners.example.com` |

To create an OAuth App: GitHub → Settings → Developer settings → OAuth Apps → New OAuth App.  
Callback URL: `https://{your-domain}/auth/callback`  
Required scopes granted via OAuth: `read:org`, `read:user`, `manage_runners:org`, `repo`

## Forward Auth (optional)

| Variable | Default | Description |
|---|---|---|
| `FORWARD_AUTH_ENABLED` | `false` | Set to `true` to enable forward auth mode |
| `FORWARD_AUTH_HEADER` | `Remote-User` | HTTP header name the proxy sets with the authenticated username |

`FORWARD_AUTH_ENABLED` must be exactly `true`; any other value leaves forward
authentication disabled and the header is ignored. This is a network trust
boundary: do not expose running-man directly while forward auth is enabled.
Place it behind the trusted proxy, firewall direct access to the app, and configure
the proxy to strip the selected header from every client request before injecting
it only after successful authentication. The application cannot distinguish a
proxy-injected header from a client-supplied one.

Common header names by proxy:
- **Authelia**: `Remote-User`
- **Authentik**: `X-authentik-username`
- **oauth2-proxy**: `X-Auth-Request-User`
- **Traefik ForwardAuth**: `Remote-User` (via Authelia/Authentik middleware)

## Server

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP port the server listens on |
| `BIND_ADDRESS` | `127.0.0.1` (Compose) | Host interface used for Compose port publishing. Keep local-only when using forward auth. |
| `DATA_DIR` | `/app/data` | Directory where `running-man.db` is stored. Must be backed by a Docker volume for persistence. |
| `DOCKER_SOCKET` | `/var/run/docker.sock` | Path to local Docker socket inside the container |
| `LOG_LEVEL` | `info` | Log verbosity: `debug`, `info`, `warn`, `error` |

## Notes

- TLS certificate paths (for remote Docker hosts) are configured per-pool via the API/UI, not via environment variables.
- For remote Docker host pools, TLS file paths refer to locations **inside the running-man container**. Mount them via an additional `volumes:` entry in `compose.yaml`.
