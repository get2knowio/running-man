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
| `SCALE_SETS` | No | off | `true` switches scale sets on (spec 011, experimental, not validated live). Any other value, or none: no route of the feature answers, no session is opened, and nothing is asked of the Actions service. See `docs/scale-sets.md`. |
| `SCALE_SET_NAME_PREFIX` | No | none | Put in front of every scale set's name, for two installations that serve one organization. Up to 16 of `A-Za-z0-9._-`. Changing it does not rename a scale set that exists. |
| `SCALE_SET_IDLE_WITHDRAW_SECONDS` | No | `120` | How long a scale set's runner may stand registered with no job before it is withdrawn. `0`: never. |
| `SCALE_SET_CLAIM_AFTER_TAKE_BACK` | No | `refuse` | `refuse`: a host that claims a launch after GitHub took the job's assignment back gets no runner. `register`: it is registered and waits. Stands in for a behaviour not measured live (L-08). |
| `SCALE_SET_RENEW_POLL` | No | `true` | `false`: a held poll is left to run out when the capacity to report changes, instead of being ended and sent again. Stands in for a behaviour not measured live (L-06). |
| `SCALE_SET_ASSIGNED_NOTICE_SECONDS` | No | `60` | A job assigned to a scale set for longer than this with no runner started is a finding: written to the scale set's record, logged, and shown on its line and at the top of the home page; said louder on a job's third assignment. `0`: never. Whole seconds, up to 3600. |
| `SCALE_SET_GAP_NOTICE_SECONDS` | No | `60` | A time longer than this with no session is written to the scale set's record. Stands in for a behaviour not measured live (L-16). |

Removed: `DOCKER_SOCKET` (the server has no container-engine access).

Proxy requirements for any deployment:
1. Terminate TLS.
2. Authenticate the operator for everything **except** `/worker/v1/` and `/health`, and inject `FORWARD_AUTH_HEADER` (stripping any client-supplied copy).
3. Route `/worker/v1/` to the app without operator authentication and without adding the identity header.
4. Be the only network path to the app.
