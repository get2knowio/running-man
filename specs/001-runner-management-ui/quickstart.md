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

## Persistence

Restart Running Man after creating a pool:

```bash
docker compose restart running-man
```

The pool definitions and encrypted GitHub App credentials must remain available.
The application mints a fresh, short-lived installation token automatically after
restart; no PAT or OAuth reconnection is required.
