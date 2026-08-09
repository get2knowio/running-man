# Environment Variable Contract

Copy `.env.example` to `.env` and set the values before starting the service.

## Required configuration

| Variable | Description |
|---|---|
| `APP_URL` | Browser-visible public URL, used for GitHub App manifest callbacks. |
| `APP_SECRET` | Stable random secret used to encrypt the generated GitHub App private key in SQLite. Generate with `openssl rand -base64 32`. |
| `FORWARD_AUTH_ENABLED` | Must be exactly `true`. A trusted proxy authenticates the operator and supplies their identity header. |

`APP_SECRET` must remain stable. Changing it makes previously stored GitHub App
credentials unreadable, requiring the operator to create and install a new App.

## GitHub App setup

No GitHub PAT, OAuth App client ID, or OAuth App client secret is configured.
After the proxy authenticates the operator, open **Settings** and select
**Create and install GitHub App**. Running Man uses GitHub's manifest flow to:

1. Create a GitHub App for this Running Man deployment.
2. Store its private key encrypted in the application database.
3. Install it on the selected account or organization.
4. Mint short-lived installation tokens for all runner API operations.

| Variable | Default | Description |
|---|---|---|
| `GITHUB_APP_PUBLIC` | `false` | Set `true` to permit installation on organizations beyond the App creator's personal account. |

The manifest requests only `metadata: read` and `actions: write`, which GitHub
uses for self-hosted runner registration, status, and removal.

## Forward auth

| Variable | Default | Description |
|---|---|---|
| `FORWARD_AUTH_HEADER` | `Remote-User` | HTTP header name injected by the trusted proxy. |

`FORWARD_AUTH_ENABLED` must be exactly `true`; any other value leaves forward
authentication disabled and the header is ignored. Do not expose Running Man
directly while it is enabled. Bind it locally and configure the proxy to strip
the identity header from client requests before injecting it after authentication.

Common headers:
- **Hola / Authelia**: `Remote-User`
- **Authentik**: `X-authentik-username`
- **oauth2-proxy**: `X-Auth-Request-User`

## Server

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP port the server listens on. |
| `BIND_ADDRESS` | `127.0.0.1` | Compose host interface for port publishing. |
| `DATA_DIR` | `/app/data` | Persistent directory containing `running-man.db`. |
| `DOCKER_SOCKET` | `/var/run/docker.sock` | Local Docker socket inside the container. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error`. |
