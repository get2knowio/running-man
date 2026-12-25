# Contract: Server Environment Variables

Nothing here is specific to any hosting platform.

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `APP_URL` | Yes | — | Browser-visible `https://` URL of the dashboard (GitHub App callbacks). |
| `APP_SECRET` | Yes | — | Stable random secret that encrypts the GitHub App private key at rest. |
| `WORKER_URL` | No | `APP_URL` | URL the Mac uses to reach the server; embedded in pairing tokens. Must be `https://` (loopback `http://` allowed for development). |
| `FORWARD_AUTH_ENABLED` | Yes | `false` | Must be `true` to trust the proxy-injected operator identity. When not `true`, every operator route is refused. |
| `FORWARD_AUTH_HEADER` | No | `Remote-User` | Header carrying the operator identity. |
| `FORWARD_AUTH_SECRET` | No | unset | When set, operator requests must also carry this value in `FORWARD_AUTH_SECRET_HEADER`; otherwise the identity header is ignored. |
| `FORWARD_AUTH_SECRET_HEADER` | No | `X-Forward-Auth-Secret` | Header carrying the shared secret. |
| `GITHUB_APP_PUBLIC` | No | `false` | Existing behaviour. |
| `PORT` | No | `3000` | Listen port. |
| `DATA_DIR` | No | `/app/data` | Directory holding the SQLite database. |
| `LOG_LEVEL` | No | `info` | `debug` · `info` · `warn` · `error`. |

Removed: `DOCKER_SOCKET` (the server has no container-engine access).

Proxy requirements for any deployment:
1. Terminate TLS.
2. Authenticate the operator for everything **except** `/worker/v1/` and `/health`, and inject `FORWARD_AUTH_HEADER` (stripping any client-supplied copy).
3. Route `/worker/v1/` to the app without operator authentication and without adding the identity header.
4. Be the only network path to the app.
