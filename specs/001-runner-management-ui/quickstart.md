# Quickstart Validation Guide

End-to-end validation scenarios that prove running-man works correctly. Each scenario can be run independently.

**Prerequisites**:
- Docker and Docker Compose installed on the test machine
- A GitHub organization or repository you own (for runner registration)
- A GitHub PAT with `manage_runners:org` or repo admin scope
- `curl` and a browser

---

## Scenario 1: Install and reach the UI (US6 / SC-005)

**Validates**: Home lab install in under 5 minutes; UI accessible after `docker compose up -d`

```bash
# 1. Clone and configure
git clone https://github.com/{owner}/running-man.git
cd running-man
cp .env.example .env
# Edit .env — set GITHUB_TOKEN and AUTH_SECRET

# 2. Start
docker compose up -d

# 3. Verify health (should return {"status":"ok",...} within 30 seconds)
curl -s http://localhost:3000/health

# 4. Open browser at http://localhost:3000
# Expected: Login page appears; entering AUTH_SECRET value redirects to dashboard
```

**Pass criteria**: Health endpoint returns `{"status":"ok"}`, login page renders, dashboard shows "No pools defined".

---

## Scenario 2: Create a pool and provision runners (US1 / SC-001, SC-003)

**Validates**: Pool creation, token minting, container launch, runners appear online in GitHub within 90 seconds

```bash
TOKEN="your-AUTH_SECRET"

# 1. Create pool definition
curl -s -X POST http://localhost:3000/api/pools \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Test Pool",
    "target_type": "org",
    "target": "your-org",
    "runner_url": "https://github.com/your-org",
    "runner_name_prefix": "rm-test",
    "runner_labels": "self-hosted,rm-test",
    "runner_group": "",
    "runner_image": "ghcr.io/actions/actions-runner:latest",
    "desired_count": 2,
    "runner_workdir": "/tmp/rm-runner-work",
    "disable_update": false,
    "docker_host": null,
    "docker_tls_ca_path": null,
    "docker_tls_cert_path": null,
    "docker_tls_key_path": null
  }' | jq .
# Expected: pool object with id

POOL_ID="<id from above>"

# 2. Provision containers
curl -s -X POST http://localhost:3000/api/pools/$POOL_ID/start \
  -H "Authorization: Bearer $TOKEN" | jq .
# Expected: {"started":2,"already_running":0,...}

# 3. Poll status until online (should be <90 seconds)
watch -n 5 "curl -s http://localhost:3000/api/pools/$POOL_ID/runners \
  -H 'Authorization: Bearer $TOKEN' | jq '.summary'"
```

**Pass criteria**: Both runners show `"github_status":"online"` and `"github_busy":false` within 90 seconds. Verify in GitHub: Settings → Actions → Runners shows 2 runners online with `rm-test` labels.

---

## Scenario 3: Dashboard live status (US2 / SC-002)

**Validates**: SSE stream pushes updates, dashboard reflects state within 15 seconds

```bash
TOKEN="your-AUTH_SECRET"
POOL_ID="<pool id>"

# 1. Open SSE stream in terminal (leave running)
curl -N http://localhost:3000/api/pools/$POOL_ID/status \
  -H "Authorization: Bearer $TOKEN" \
  -H "Accept: text/event-stream"
# Expected: event: status events arriving every ~5 seconds

# 2. In another terminal, stop one runner container directly
docker stop rm-$(echo $POOL_ID | cut -c1-8)-1

# 3. Within 15 seconds, the SSE stream should show that runner as:
#    "container_status":"stopped", "github_status":"offline"
```

**Pass criteria**: Status event reflects the container stop within 15 seconds.

---

## Scenario 4: Scale up and down (US3 / SC-003)

**Validates**: Scale-up provisions new runners without disrupting existing; scale-down stops only idle runners

```bash
TOKEN="your-AUTH_SECRET"
POOL_ID="<pool id>"

# Scale up from 2 to 4
curl -s -X POST http://localhost:3000/api/pools/$POOL_ID/scale \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"desired_count": 4}' | jq .
# Expected: {"previous_count":2,"new_count":4,...}

# Verify 4 runners online in GitHub within 90 seconds
curl -s http://localhost:3000/api/pools/$POOL_ID/runners \
  -H "Authorization: Bearer $TOKEN" | jq '.summary'

# Scale back down to 2
curl -s -X POST http://localhost:3000/api/pools/$POOL_ID/scale \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"desired_count": 2}' | jq .
```

**Pass criteria**: After scale-up, 4 runners online. After scale-down, 2 runners online, slots 3 and 4 containers stopped. No disruption to slots 1 and 2.

---

## Scenario 5: Deprovision (US4 / SC-004)

**Validates**: All containers removed, all GitHub registrations deleted

```bash
TOKEN="your-AUTH_SECRET"
POOL_ID="<pool id>"

curl -s -X POST http://localhost:3000/api/pools/$POOL_ID/deprovision \
  -H "Authorization: Bearer $TOKEN" | jq .
# Expected: {"deregistered":2,"containers_removed":2,...}

# Verify no containers remain
docker ps -a --filter "label=running-man.pool_id=$POOL_ID"
# Expected: empty output

# Verify GitHub shows no runners (check via API or GitHub UI)
curl -s https://api.github.com/orgs/your-org/actions/runners \
  -H "Authorization: Bearer $GITHUB_TOKEN" | jq '.runners | length'
# Expected: 0 (or only runners from other pools)
```

**Pass criteria**: Zero containers on Docker host, zero runner registrations in GitHub for this pool.

---

## Scenario 6: Remote Docker host connection test (US5)

**Validates**: Pool creation with remote Docker host; connectivity test before save

```bash
TOKEN="your-AUTH_SECRET"

# Test connection to a remote host (replace with your host)
curl -s -X POST http://localhost:3000/api/pools \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Remote Pool",
    "target_type": "repo",
    "target": "owner/repo",
    "runner_url": "https://github.com/owner/repo",
    "runner_name_prefix": "rm-remote",
    "runner_labels": "self-hosted",
    "runner_group": "",
    "runner_image": "ghcr.io/actions/actions-runner:latest",
    "desired_count": 1,
    "runner_workdir": "/tmp/rm-runner-work",
    "disable_update": false,
    "docker_host": "tcp://192.168.1.50:2375",
    "docker_tls_ca_path": null,
    "docker_tls_cert_path": null,
    "docker_tls_key_path": null
  }' | jq '.id'

REMOTE_POOL_ID="<id>"

# Test connectivity
curl -s -X POST http://localhost:3000/api/pools/$REMOTE_POOL_ID/test-connection \
  -H "Authorization: Bearer $TOKEN" | jq .
# Expected: {"reachable":true,"docker_version":"27.x.x"}
```

**Pass criteria**: `test-connection` returns `reachable: true` with a Docker version string.

---

## Scenario 7: Persistence across restart (US6 / SC-006)

**Validates**: Pool definitions survive running-man container restart

```bash
# With pools defined, restart the container
docker compose restart running-man

# Wait for health
sleep 10
curl -s http://localhost:3000/health | jq .

# Verify pools still present
TOKEN="your-AUTH_SECRET"
curl -s http://localhost:3000/api/pools \
  -H "Authorization: Bearer $TOKEN" | jq 'length'
# Expected: same count as before restart
```

**Pass criteria**: All pool definitions present after restart with 100% fidelity.

---

## Scenario 8: Auth rejection (FR-019)

**Validates**: Unauthenticated requests are rejected

```bash
# No auth header
curl -s -o /dev/null -w "%{http_code}" http://localhost:3000/api/pools
# Expected: 401

# Wrong token
curl -s -o /dev/null -w "%{http_code}" http://localhost:3000/api/pools \
  -H "Authorization: Bearer wrong-token"
# Expected: 401

# Health endpoint is unauthenticated
curl -s -o /dev/null -w "%{http_code}" http://localhost:3000/health
# Expected: 200
```

**Pass criteria**: All API routes return 401 without valid bearer token; `/health` returns 200 without auth.
