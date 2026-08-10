# Quickstart Validation Guide

## Prerequisites

- Docker and Docker Compose
- A trusted forward-auth proxy such as Hola
- A GitHub account that can create and install a GitHub App on the target account
  or organization

## Install and connect GitHub

```bash
git clone https://github.com/{owner}/running-man.git
cd running-man
cp .env.example .env
# Set APP_URL, APP_SECRET, and FORWARD_AUTH_ENABLED=true.
docker compose up -d

# Health remains public for Docker and load-balancer probes.
curl -s http://localhost:3000/health
```

Open `APP_URL` through the forward-auth proxy. In **Settings**, select **Create
and install GitHub App**. GitHub creates an App for this deployment, then returns
the browser so the App can be installed on the account or organization that owns
the runner pools.

For organization pools, set `GITHUB_APP_PUBLIC=true` before creating the App if
the App creator's personal account differs from the target organization.

## Provision and validate runners

Create a pool in the browser after GitHub App installation completes, then select
**Launch**. The dashboard should show the new runners online within 90 seconds.
Runner status updates arrive automatically through SSE.

## Verifying runner registration

The dashboard showing runners "online" confirms Running Man reached the
container and the GitHub API, but it does not by itself prove the runner
registration token was delivered correctly — check both ends directly.

**Token landed in the container.** Exec into a runner container and confirm
the token file exists and is non-empty:

```bash
docker exec <runner-container-name> sh -c 'wc -c < /run/secrets/github_runner_token'
```

A `0` here (file present but empty) is exactly the failure mode from #6: the
token was bind-mounted from a path that resolved on the wrong filesystem, so
Docker silently mounted an empty file instead of erroring.

**Runner registered with GitHub.** Open the target org or repo's
**Settings → Actions → Runners** page in GitHub and confirm the new runner
shows as **Idle**. Treat this as the source of truth over the running-man
dashboard — the dashboard reflects what Running Man's poller believes, which
is a different signal from what GitHub itself has recorded, and the two
could in principle disagree.

This check is manual-only for now: the #6 token-delivery bug was invisible
to both `tsc --noEmit` and mocked unit tests, since the failure was in how
the Docker daemon resolves a bind-mount path on the host filesystem — only
an end-to-end run against a real Docker host exercises that.

## Persistence

Restart Running Man after creating a pool:

```bash
docker compose restart running-man
```

The pool definitions and encrypted GitHub App credentials must remain available.
The application mints a fresh, short-lived installation token automatically after
restart; no PAT or OAuth reconnection is required.
