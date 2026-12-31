# Optional: deploy on Hola

Running Man does not depend on Hola. This recipe only maps its generic settings
to what Hola provides. If you do not use Hola, follow
[standalone.md](./standalone.md).

The Hola facts below come from this feature's design research (a reading of the
public `try-hola/hola` and `try-hola/apps` repositories, dated 2026-12-24). They
have not been exercised against a running Hola host; confirm them there.

**The catalog entry for Running Man lives in another repository
(`try-hola/apps`).** Changing this repository does not change it, and the entry
published there may still describe the earlier pool-based release.

## Icon

The tile's logo for the app grid is in this repository:
[`docs/brand/running-man-icon.svg`](../brand/running-man-icon.svg), and the same
as a 512 px PNG, [`running-man-icon-512.png`](../brand/running-man-icon-512.png).
The running server also answers it at `/icon-512.png`. The catalog entry is
where it is named; see [the brand note](../brand/README.md) for the colours.

## Packaging

- One service, this image. No `ports:`; the platform routes to the port named in
  `manifest.ingress.port` (`3000`).
- A bind mount under `${HOLA_APP_DATA}` for `/app/data`. No named volumes.
- **No sidecar, no host socket and no privileged grant.** The Docker-in-Docker
  sidecar of earlier packaging is not needed: jobs run on the machines you pair
  (Macs, or Linux machines with the Linux worker), never in this container.
- Pin the image by tag and digest. Hola requires a `linux/amd64` image.

## Operator sign-in

Use `auth.mode: "forward-auth"`, with a secret identity header and a bypass for
the worker channel:

```json
{
  "auth": {
    "mode": "forward-auth",
    "forwardAuth": {
      "identitySecretEnv": "IDENTITY_SECRET",
      "bypassPaths": ["/worker/v1/"]
    }
  }
}
```

What an open dashboard does when that sign-in lapses, and how to have `/api/*`
answer `401` instead of a redirect where the proxy can be set so, is in
[Behind a sign-in proxy](./standalone.md#behind-a-sign-in-proxy).

## Environment

| Running Man variable | Value on Hola |
| --- | --- |
| `APP_URL` | `https://${HOLA_APP_HOST}` |
| `APP_SECRET` | a stable generated secret |
| `FORWARD_AUTH_ENABLED` | `true` |
| `FORWARD_AUTH_HEADER` | `X-authentik-username` |
| `FORWARD_AUTH_SECRET_HEADER` | `X-Hola-Identity-Secret` |
| `FORWARD_AUTH_SECRET` | `${IDENTITY_SECRET}` |
| `DATA_DIR` | `/app/data` |

The cloud switch of 0.5.0 and the pool of hosts of 0.6.0 added no environment
variable. `APP_SECRET` also encrypts the optional usage credentials, so it must
stay stable. Every paired host reaches the server at the same address
(`WORKER_URL`, by default `APP_URL`).

`/health` is not in `bypassPaths` above; add it if something outside the
platform needs to reach it.

## Certificates

Whether a paired machine trusts the host depends on how that Hola host's domain and TLS
are set up. A certificate from a public CA needs nothing; for a self-signed one,
pair with `--ca-cert` (see [standalone.md](./standalone.md#private-certificate-authority)).
Pairing is the same as for any deployment: the one line of the dashboard, or
`running-man-worker pair`, which asks for the code. From 0.8.0 the worker refuses a
pairing code typed as an argument; if this deployment's server is older than 0.8.0 its
dialog still shows that form, and with a 0.8.0 worker you run `running-man-worker pair`
and paste only the code ([upgrade notes](../operator-guide.md#10-upgrade)).

This recipe is the optional profile X of the
[qualification](../qualification.md); it does not affect the result. Updating the
catalog entry is issue #15, tracked for the other repository.
