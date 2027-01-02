# Install Running Man with Docker Compose

This is the reference installation: the Running Man container behind
[Caddy](https://caddyserver.com/), on any Linux host, `amd64` or `arm64`. It
needs nothing else. The server never gets access to a container engine or a hypervisor.

## Prerequisites

- A host with Docker Engine and the Compose plugin.
- A DNS name for the dashboard that resolves to that host, from your browser and
  from the Mac. Ports 80 and 443 free.
- A certificate both of them trust: a publicly reachable name gets one from
  Caddy automatically; otherwise see [Private certificate authority](#private-certificate-authority).

## Install

```sh
git clone https://github.com/get2knowio/running-man.git
cd running-man
docker run --rm -it caddy:2 caddy hash-password   # prints the hash of your operator password
```

Create `deploy/.env` (keep it private, `chmod 600 deploy/.env`):

```sh
SITE_HOST=runners.example.com
# openssl rand -base64 32   (keep it: it encrypts the GitHub App private key)
APP_SECRET=...
# openssl rand -hex 32      (shared between the proxy and the app)
FORWARD_AUTH_SECRET=...
OPERATOR_USER=admin
# Single quotes matter: the hash contains "$".
OPERATOR_PASSWORD_HASH='$2a$14$...'
```

```sh
docker compose -f deploy/compose.yaml up -d --build
curl https://runners.example.com/health     # {"status":"ok",...}
```

Open `https://runners.example.com`, sign in, and:

1. **Settings → Create and install GitHub App**, install it on the private
   repository, and select that repository. The dashboard should show
   *connected, runner access OK*.
2. Set up the Mac: [Mac worker](../mac-worker.md).

To use a published image instead of building, set
`RUNNING_MAN_IMAGE=ghcr.io/get2knowio/running-man:<version>` in `deploy/.env` and
run `up -d` without `--build`.

## Upgrade or re-apply

```sh
git pull
docker compose -f deploy/compose.yaml up -d --build
```

The GitHub connection and every host's pairing live in the `running-man-data` volume
and survive this. Keep the same `APP_SECRET`, and back up the volume together
with it. `docker compose down -v` deletes them.

**Upgrading from the pool-based releases:** pools are removed and their data is
not migrated. Remove any leftover pool runner containers yourself. The old
GitHub App lacks the permissions this release needs: add the permissions to it
in GitHub, or (from 0.7.0, where an App is no longer re-created) use **Settings →
Add another GitHub App** and remove the old one once nothing is served through
it. Remove the Docker socket mount from your own Compose file.

### Upgrading to 0.7.0

Nothing to change in `.env` or the Compose file. **Copy the `running-man-data`
volume (or `DATA_DIR`) before you upgrade**: the database is migrated on start
(migration 9: the GitHub App moves to a table that can hold several), and
restoring that copy is the only way back to 0.6.x. A 0.6.x server started on
the migrated database does not refuse it: it finds no GitHub App and shows the
first-run screen. **Do not create an App there**; stop it and restore the copy,
or start 0.7.0 again. From 0.7.0 on, a server started on a database that a
newer release migrated refuses to start, with one line (`database_newer`) that
names both schema versions, and changes nothing. The whole list is in the
[operator guide](../operator-guide.md#10-upgrade).

### Upgrading to 0.5.1

Nothing to change on the server: no new environment variable, no database
migration. The change is on the host: runners are hardened by default, so
**`sudo` no longer works in a job** until `running-man-worker hardening off` is
run there. See the [operator guide](../operator-guide.md#10-upgrade).

### Upgrading to 0.5.0

Nothing to change in `.env` or the Compose file: the cloud switch added no
environment variable. The database is migrated on start and nothing is written
to GitHub. `APP_SECRET` now also encrypts two optional credentials (a read-only
GitHub token for billing figures, and a credential for a usage address), so
keep it as before: without it they cannot be read and must be entered again.

The App of an earlier release lacks "Variables: Read and write". Add it in
GitHub without re-creating the App; see
[cloud-runners.md](../cloud-runners.md#the-permission). The switch is a routing
aid, not a security boundary.

### Upgrading to 0.15.2

No stored-data change. Update the server first, then every worker.

- **Sandbox kind: log storage.** GitHub's storage for logs, artifacts and
  caches is on the default allow list as one pattern,
  `*.blob.core.windows.net`, because a list of exact names kept going stale
  and jobs lost their logs. The pattern covers every storage account of that
  cloud, not only GitHub's: a job can send data to any of them. The default
  list is 27 entries. A host that wants it strict runs
  `engine sbx enable --wildcards none`: no pattern, 140 exact storage names,
  171 entries; that list can go stale, and `engine blocked` then shows the
  name. The tool has not yet been seen to accept this pattern: after updating
  a host that has the kind on, run `running-man-worker check` and read the
  line "the tool takes the patterns of a job's allow list".
- **Sandbox kind: faster starts.** A job's allow list is made in a few
  commands instead of one per name, with a fallback to one per name that the
  log reports.
- **Dashboard.** A host's card no longer says "Starting" when every
  repository's or organization's maximum is already met; `status` lists every
  kind that is turned on.

See [engine runners](../engine-runners.md).

### Upgrading to 0.15.1

No stored-data change. Update the server first, then every worker. Only the
sandbox kind changes, after its first real jobs:

- The worker knows the rules of its own running sandbox for its own. On
  0.15.0 a job longer than about a minute could hold the kind by its own
  rules.
- The default allow list is wider: 46 entries. It adds
  `cdn.alpinelinux.org`, the sandbox image's own package source (`dhi.io`),
  and GitHub's results storage as twenty exact names, without which a job's
  log may not reach GitHub.
- `engine disable sbx` keeps a record of the saved template, and
  `engine sbx template --replace` rebuilds one the worker has no record of
  (a host that turned the kind off on 0.15.0 or before: run `enable`, then
  `engine sbx template --replace`).
- Each step of making a job's sandbox ready is logged with its time.

The kind is still experimental and not validated live. Real jobs were
reported by the operator to pass in a sandbox on this release, on one Mac
(2027-01-01 and 02); this project observed none of it, and most rows of the
kind's by-hand checklist are still pending. See
[engine runners](../engine-runners.md).

### Upgrading to 0.15.0

No stored-data change. Update the server first, then every worker.

- **Sandbox kind.** A runner's sandbox now has a name the tool accepts (0.14.2
  and before could not start one: the tool refuses an underscore). Every
  sandbox is measured before it is given a runner, and test sandboxes are no
  longer made by the clock: a full check runs when the kind is turned on, when
  the worker starts or is updated, when the tool's version or a setting
  changes, and on `running-man-worker check`. After a hold from a failed
  launch or measurement the worker makes one full check by itself, five
  minutes on, and no more. On a host that has the kind on, run
  `running-man-worker check` after the update. The kind is still experimental:
  when this release was made no job had run in a sandbox on a real machine
  (the first that passed were reported on 0.15.1). See
  [engine runners](../engine-runners.md).
- **Scale sets** (only with `SCALE_SETS=true`). A host that is draining, held
  or out of contact no longer counts toward what a scale set offers, so a job
  is not assigned to it; a cancelled job is no longer shown as taken back, and
  that mark lapses or can be marked seen; a job counts as running as soon as
  its runner is busy. Not yet seen on a real installation: that lowering the
  number under a running job ends none. Update a host under a scratch job
  before one under real work. See [scale sets](../scale-sets.md).
- **Dashboard.** Captions fit on a phone; a job waiting only behind its own
  scale set's busy slot is shown without a warning.

### Upgrading to 0.14.2

No stored-data change. This release corrects the sandbox kind after its second
run on a real machine, where it was still held: the worker now takes a test's
rule away in the form the tool accepts, removes a template without waiting for
a prompt, and never removes the tool's own cached image. Update the server,
then the worker of every host that has the kind on; on such a host run
`running-man-worker engine sbx template` and `running-man-worker check` again.
A host that never turned the kind on is served as by 0.14.1. The kind is still
experimental: when this release was made no job had run in a sandbox on a
real machine (the first that passed were reported on 0.15.1). See
[engine runners](../engine-runners.md).

### Upgrading to 0.14.1

No stored-data change. This release corrects the sandbox kind after its first
run on a real machine, where it was held: the worker now reads the tool's
answer when a rule is not allowed, measures from inside a sandbox without
programs the stock image lacks, and removes what a failed
`engine sbx template` made. Update the server, then the worker of every host
that has the kind on; on such a host run `running-man-worker engine sbx
template` and `running-man-worker check` again. A host that never turned the
kind on is served as by 0.14.0. The kind is still experimental: when this release
was made no job had run in a sandbox on a real machine (the first that passed
were reported on 0.15.1). See [engine runners](../engine-runners.md).

### Upgrading to 0.14.0

No stored-data change: 0.13.1 opens a database 0.14.0 has opened. Upgrade the
server first, then the workers.

- **The sandbox kind** (experimental, off until you turn it on on a host, and
  never run on a real machine by the project itself) has a new label:
  `linux-sandbox` for the kind and `<host label>-sandbox` for one host, in
  place of `linux-engine` and `<host label>-engine`. A workflow asks for it
  with `runs-on: linux-sandbox`. The old labels are ordinary labels again. A
  host whose own label ends in `-sandbox` holds the kind everywhere until the
  label is changed. On a host that has the kind on, update server and worker
  together: an older worker still prints the old line.
- **Its default allow list is wider.** Besides what GitHub Actions needs, every
  sandbox job can reach Docker Hub, GitHub's container registry and the common
  package registries, and the sandbox image's own package source — 21 names
  in all; `running-man-worker engine allow --list` prints them. A job can send data to those hosts. Log storage stays
  limited to exact names. See [engine runners](../engine-runners.md).
- **A worker that is updated** reads the sandbox tool's answers in the shapes
  it really gives, and removes at once what it made ready for a runner whose
  claim was refused. Nothing else changes for a host that never turned the
  kind on. The default runner image tag follows the release; its contents are
  those of 0.13.0.

### Upgrading to 0.13.1

No stored-data change: 0.13.0 opens a database 0.13.1 has opened. The
dashboard takes the project's colours, dark by default, with a light theme
behind the sun button in the header; the choice is kept in the browser.
Nothing else changes. No worker has to be updated. If no image was ever named
in **Settings → Runner image**, each host pulls
`ghcr.io/get2knowio/running-man-runner:0.13.1` at its next check; its contents
are those of 0.13.0.

### Upgrading to 0.13.0

**Copy the data directory first.** This release has one stored-data change
(12); 0.12.0 does not open a database 0.13.0 has opened, so going back means
stopping the server and restoring that copy. Then pull the new image and start
it. Upgrade the server first; workers can follow whenever, and nothing breaks
while one waits.

- **Scale sets are experimental and off.** Nothing of them runs unless
  `SCALE_SETS=true` is set. They were built against a stand-in for GitHub and
  nothing of them was validated live. See [Scale sets](../scale-sets.md).
- **Workers.** A worker of 0.12.0 keeps serving and can be updated with
  **Update** on its card. An updated worker's `check` tests the image your
  server uses, warns of runners with no CPU or memory limit and sums what the
  host's kinds reserve; its runners with a CPU limit get `PYTHON_CPU_COUNT`;
  and a switch that was never made is no longer shown as a roll-back. See
  [the operator's guide](../operator-guide.md#10-upgrade).
- **A Linux host keeps its old `systemd` unit** until
  `sudo running-man-worker service install` or the setup command is run on it
  again. The new unit stops starting a worker that cannot start (20 starts
  within 10 minutes) and names its `PATH`. Writing it restarts the service
  once: do it while the host holds no job. See the
  [Linux guide](../linux-worker.md#troubleshooting).
- **The runner image** (`ghcr.io/get2knowio/running-man-runner:0.13.0`) adds
  `zip`, `wget`, `rsync` and `file`, and lists its packages in
  `/usr/share/running-man/packages.tsv`. If no image was ever named in
  **Settings → Runner image**, each host pulls the new image at its next check
  and starts nothing new until that check passes; an image you named stays.
  See [the runner image](../runner-image.md).
- **macOS guests** are still off until you turn the kind on on a Mac, and have
  not been run on one.
- **Spend with one repository served.** While that repository's observation is
  behind, the total now reads "at least" and names the repository, as it
  already did with several. The figure is the same, and so is what a budget
  acts on. See [cloud runners](../cloud-runners.md).
- **Behind a sign-in proxy**, a page with a form makes one request the
  dashboard did not make before, `GET /api/session`, when a form is typed in
  and nothing has been answered for fifteen seconds. It is how a lapsed sign-in
  is said before you save. See [below](#behind-a-sign-in-proxy).
- **The browser-tab icon** is the project's mark; `/icon-192.png` and
  `/icon-512.png` are served beside it.

### Upgrading to 0.12.0

**Copy the data directory first.** This release has one stored-data change
(11); a database it has touched is not opened by an earlier server, so going
back means stopping the server and restoring that copy. Then pull the new image
and start it. Upgrade the server first; workers can follow whenever.

- **Updating a worker from the dashboard.** A host that is behind says so, and
  **Update** on its card drains it for the update, updates it and resumes it;
  nothing happens until someone presses it. A worker older than 0.12.0 has to be
  updated once on its machine first (`running-man-worker update --to 0.12.0`,
  with the host drained by you). See [Hosts](../hosts.md#update-a-hosts-worker-from-the-dashboard).
- **The runner image** adds `build-essential` and `xz-utils`. If no image was
  ever named in **Settings → Runner image**, each host pulls the new image at
  its next check and starts nothing new until that check passes; an image you
  named stays. See [the runner image](../runner-image.md).
- **macOS guests** can be offered by a worker of this release on a Mac. Off
  until you turn the kind on there.

### Upgrading to 0.11.1

Pull the new image and start it; there is no migration, and going back is
starting the earlier version on the same data. Then update each worker
(`running-man-worker update --to 0.11.1`): the change is in the worker. A
runner started with a CPU limit is now told how many CPUs it has through
`PYTEST_XDIST_AUTO_NUM_WORKERS`, so `pytest -n auto` starts that many workers
and not one per CPU of the container engine. It is on wherever a host has a CPU
limit; `running-man-worker resources --cpu-hints off` turns it off on a host.
Turn it on again before going back to an older worker, which does not know the
setting. See [Jobs that count CPUs](../mac-worker.md).

### Upgrading to 0.11.0

Pull the new image and start it; there is no migration, and going back is
starting the earlier version on the same data. Workers need no update.
**This upgrade changes the image runners are started from.** If no image was
ever named in **Settings → Runner image**, every host moves from GitHub's
runner image to Running Man's [runner image](../runner-image.md), which is
GitHub's plus `python3-venv` and `zstd`; an image you named stays. After the
server restarts each host is asked to check the new image and pulls it (about
466 MB for its architecture, much less where it already has GitHub's image of
the same runner version); it starts nothing new until that check has passed,
and running jobs finish on the image they started with. To keep GitHub's image
as it is, name it by version in Settings while drained:
`ghcr.io/actions/actions-runner:2.339.1`.

### Upgrading to 0.10.1

Pull the new image and start it; there is no migration, and going back is
starting the earlier version on the same data. Then update each worker
(`running-man-worker update --to 0.10.1`): the fix that matters to jobs is in
the worker. From 0.10.1 a runner's home directory is closed to group and others
before the runner starts (GitHub's runner image ships it open to everyone, and
some tools refuse a cache under such a directory). The dashboard now notices
when a sign-in proxy in front of it has signed you out: it stops asking, says
so, and reloads once. See [Behind a sign-in proxy](#behind-a-sign-in-proxy).

### Upgrading to 0.10.0

Pull the new image and start it. There is no migration; going back to 0.9.2 is
starting it again on the same data. Workers of 0.9.0 and later keep working
unchanged, and server and workers may be updated in either order. Update a
worker (`running-man-worker update --to 0.10.0`) only where you want what is
new in it: on an Apple Silicon Mac, a 0.10.0 worker can offer **engine
runners**, each job in its own `sbx` sandbox. That kind is off until you enable
it on the Mac and stays held until every check passes; it has not been
validated against a real `sbx` by the project. See
[engine runners](../engine-runners.md).

### Upgrading to 0.9.2

Pull the new image and start it. There is no migration; going back to 0.9.1 is
starting it again on the same data. Workers need no update. Reload the
dashboard: the home page now shows every host, runner, account and repository
served, and the list of waiting jobs no longer counts jobs that asked for cloud
runners as unserved. See the operator guide.

### Upgrading to 0.9.1

Pull the new image and start it. There is no migration; going back to 0.9.0 is
starting it again on the same data. Workers need no update. The month's spend
figure can rise, because every repository served is now counted; see the
operator guide for what happens to budgets.

### Upgrading to 0.9.0

A minor release with a migration (10). **Copy `DATA_DIR` first**: stop the
container, copy the directory, then pull the new image and start it. The
migration adds three tables for the [activity record](../activity.md) and
changes nothing else, but 0.8.x will not open the database afterwards — going
back is restoring the copy. Workers need not be updated and may be before or
after the server; a host on a worker older than 0.9.0 keeps working and reads
"not reported" for CPU and memory until its worker is updated. The record adds
about 1.2 MB to the database for ten hosts and does not grow with time. The
dashboard gains the Activity panel, and the runners table says which
repository a busy runner's job comes from.
To check where the image was built:
`gh attestation verify oci://ghcr.io/get2knowio/running-man:0.9.0 --repo get2knowio/running-man`.

### Upgrading to 0.8.3

Pull the new image and start it. Only the web app changed (the wording of a
host's row); there is no migration and going back to 0.8.2 is starting it again
on the same data.

### Upgrading to 0.8.2

A patch: pull the new image and start it. There is no migration, so no copy of
`DATA_DIR` is needed and going back to 0.8.1 is starting it again on the same
data; if the primary repository has been moved into a runner group by then,
read [what 0.8.1 does with that](../operator-guide.md#10-upgrade) first.
Workers need not be updated, and may be before or after the server.
Nothing is moved by the upgrade. If two repositories of one organization are
each served on their own, their rows now say why and, once the organization
permission "Self-hosted runners: Read and write" is granted, offer **Move to a
runner group**; see [the operator guide](../operator-guide.md#10-upgrade).
To check where the image was built:
`gh attestation verify oci://ghcr.io/get2knowio/running-man:0.8.2 --repo get2knowio/running-man`.

### Upgrading to 0.8.1

A patch: pull the new image and start it. There is no migration, so no copy of
`DATA_DIR` is needed and going back to 0.8.0 is starting it again on the same
data. Workers need not be updated, and may be before or after the server. If
the dashboard now shows a repository with "Reached through an App installed on
<account>, which cannot see it", see
[the operator guide](../operator-guide.md#10-upgrade) for the three steps that
move on to the repositories the App does reach. To check where the image was
built: `gh attestation verify oci://ghcr.io/get2knowio/running-man:0.8.1 --repo get2knowio/running-man`.

### Upgrading to 0.8.0: pairing by hand

From 0.8.0 the pairing dialog shows `running-man-worker pair` and the code apart,
and the worker refuses a pairing code typed as an argument
(`running-man-worker pair '<code>'`, the line a server before 0.8.0 shows): an
argument can be read by other users of the machine and stays in the shell's
history. If the server is still older than 0.8.0 and the worker is 0.8.0, run
`running-man-worker pair` and paste only the code when it asks. Hosts that are
already paired are not affected. The cases, one by one, are in the
[operator guide](../operator-guide.md#10-upgrade).

### Upgrading to 0.6.2

Only the web app's look changes: the dashboard shows hosts as one table of rows
that open, and long explanations sit behind a disclosure. No migration, nothing
new between server and workers; a 0.6.1 worker needs no upgrade. Pull the new
image and restart the server.

### Upgrading to 0.6.1

A patch to 0.6.0. Nothing to change in `.env` or the Compose file. **The
database is migrated on start: one column is added** (to the pairing codes, for
the extra labels typed in the pairing dialog). It has a default, so a 0.6.0
server can still open the database if you go back. Nothing is written to GitHub.
Server and workers may be upgraded in either order. What changes for the
operator is listed in the
[operator guide](../operator-guide.md#10-upgrade).

### Upgrading to 0.6.0

Nothing to change in `.env` or the Compose file: the pool of hosts added no
environment variable. The database is migrated on start (the paired Mac becomes
the pool's one host, with its name, label, capacity, runners and history) and
nothing is written to GitHub. A 0.5.0 or 0.5.1 worker keeps working, and what a
0.5.1 worker said each runner is given stays on its host's card; upgrade it when
convenient. A Linux host's first worker is 0.6.0, so its runners are hardened
from the start: run `running-man-worker hardening off` there if its jobs need
`sudo`. `WORKER_URL` is now the address **every** worker uses, so it must be
reachable from each machine you pair. More hosts:
[runner hosts](../hosts.md).

0.6.0 also brings the optional
[availability heartbeat](../availability-heartbeat.md). It is off until an
operator turns it on in Settings, adds no environment variable and no table (its
setting is kept in the change record), and asks nothing of the worker. Neither a
new App nor an existing one requests the permission it needs: the App's owner
adds "Actions: Read and write" in GitHub only if the heartbeat is turned on.

## Single machine: server and worker on the same Mac

No DNS name, public address or second machine is needed. Caddy issues a
certificate for `localhost` from its own authority. Install as above with
`SITE_HOST=localhost` in `deploy/.env`, and add the override, which also keeps
the ports off the network:

```sh
docker compose -f deploy/compose.yaml -f deploy/compose.single-machine.yaml up -d --build
docker compose -f deploy/compose.yaml cp proxy:/data/caddy/pki/authorities/local/root.crt ./running-man-ca.crt
sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain running-man-ca.crt
```

Open `https://localhost`, then pair with `--ca-cert ./running-man-ca.crt`. Keep
that file where it is; the worker reads it at every start. The server runs only
while the container engine does, so restarting the engine restarts both. This
profile has not yet been run on a real Mac.

## Remove

```sh
docker compose -f deploy/compose.yaml down -v   # deletes the data volume and Caddy's certificates
rm deploy/.env
```

Do the Mac and GitHub steps first: see the
[operator guide](../operator-guide.md#11-remove-everything).

## Using a different proxy

Any authenticating reverse proxy works (Authelia, Authentik, oauth2-proxy,
`forward_auth`, ...). It must:

1. Terminate TLS.
2. Authenticate the operator for everything **except** `/worker/v1/` and
   `/health`, and inject `FORWARD_AUTH_HEADER`, stripping any client-supplied
   copy.
3. Route `/worker/v1/` to the app without operator authentication and without
   adding the identity header.
4. Be the only network path to the app.

It must also allow responses to stream (`/api/events`) and hold requests for at
least 30 seconds (the Mac's long poll). If the proxy can add a secret header,
set `FORWARD_AUTH_SECRET` (and `FORWARD_AUTH_SECRET_HEADER`): the app then
ignores the identity header without it. Keep that header out of the proxy's
logs: `deploy/Caddyfile` does this with a log filter. If the secret has ever
appeared in a log, change it in `.env` and restart both containers.

The repository root has a plain `compose.yaml` and `.env.example` for this case:
it publishes the app on `127.0.0.1:3000` for a proxy on the same host.

All variables are listed in the [README](../../README.md#environment-variables).

## Behind a sign-in proxy

A proxy that signs the operator in itself (single sign-on, forward
authentication) lets that sign-in lapse while a dashboard is open, often after
an hour. What an open dashboard does then depends on what the proxy answers.

**Let `/api/*` answer 401 if the proxy can be set so.** A request made by a
page in the background cannot follow a redirect to a sign-in page on another
host: the browser reports it as a failed request, not as "signed out". Set the
proxy to answer what it does not accept under `/api/` with `401` instead of a
redirect. Where the proxy decides by the request instead of the path: every
request of the dashboard sends `Accept: application/json` and
`X-Requested-With: XMLHttpRequest`. Running Man does the same itself: without
a signed-in operator every `/api/*` route answers `401` with
`{"error":"Unauthorized","code":"signed_out",...}` and never a redirect; only
pages are redirected, to `/login`.

**What the dashboard does when the proxy cannot.** It asks in a way that shows
a redirect instead of following it. A redirect, a page where JSON was expected,
a `401`, or a `403` that is a page, each mean signed out. The dashboard then

- stops every request at once, in every part of the page;
- says "You have been signed out. Sign in again to continue.", with a button;
- loads the page again, once, so that the proxy can take the browser through
  sign-in and back to the same address.

Once means once: a page that comes back from that reload still signed out stays
stopped and shows the notice, and does not load itself again within ten
minutes. A tab that is not being looked at stops too, and loads itself again
only when it is looked at. A page with a dialog open, or with something typed
into a form and not saved, is never loaded again by itself: the notice says so
and the button is the operator's to press. After the one reload a signed-out
tab sends the proxy nothing.

**Pages that ask nothing by themselves.** Settings, Spend and a runner's page
read once and then wait for the operator. Their open stream says the server is
there, not that the sign-in still holds. So when a form on any page is typed in
and no request has been answered for fifteen seconds, the page makes one small
request (`GET /api/session`), and a lapsed sign-in is said before the form is
submitted, with what was typed still in it. Nothing is asked on a timer: a page
left alone asks nothing, and while typing goes on it is at most one request in
fifteen seconds.

**A server that is not reached is not "signed out".** No answer, or `502`,
`503` or `504` from a gateway, shows "Not reaching the server — retrying" with
the time of the last good read, and what the page shows is greyed until it is
kept up again. The whole tab then makes one request per pause, and the pause
doubles from a second to a minute (between 60 and 120 requests an hour at
most); it tries at once when the browser is back online or the tab is looked at
again, and a tab that is not looked at does not try.

**Session length.** Running Man's own session (the `rm_session` cookie) lasts
seven days and is made again from the identity header whenever it is missing,
so it is the proxy's sign-in that ends first. The proxy decides when a request
starts: an event stream that is already open can outlive the sign-in, and the
dashboard learns of it at its next request (within 15 seconds on the home page,
whose Activity panel asks that often). A longer sign-in at the proxy means
fewer reloads; nothing in Running Man depends on its length.

## Private certificate authority

Uncomment `tls internal` in `deploy/Caddyfile`, apply, then copy Caddy's root
certificate to the Mac:

```sh
docker compose -f deploy/compose.yaml cp proxy:/data/caddy/pki/authorities/local/root.crt ./running-man-ca.crt
```

Pair the Mac with the extra flag (the path is remembered):

```sh
running-man-worker pair --ca-cert ./running-man-ca.crt     # paste the code from the dashboard when it asks
```

The code is pasted at the prompt, never typed after the command: from 0.8.0 the
worker refuses it as an argument.

Your browser needs to trust the same certificate. The worker refuses plain
`http://` except to loopback for local development.
