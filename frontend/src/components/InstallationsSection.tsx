import { isOrganizationName, newAppPath } from '../../../shared/organization'
import { useState } from 'react'
import type { PermissionComparison, PermissionGroup } from '../../../shared/cloud'
import { errorText, isConnectionProblem } from '../api/client'
import { usePolling } from '../api/poll'
import { cloudApi, isInstallationsView, type CloudApi, type InstallationsView, type InstallationView } from '../api/cloud'
import ConfirmDialog from './ConfirmDialog'
import { formatTime } from './format'
import { HeartbeatPermissionCaveat } from './HeartbeatSettings'
import More from './More'

const GROUPS: Array<[PermissionGroup, string]> = [
  ['runners', 'Needed for runners'],
  ['organization', 'Needed to serve an organization from one runner group'],
  ['switch', 'Needed for the cloud switch'],
  ['heartbeat', 'Optional, for the availability heartbeat'],
  ['spend', 'Optional, for reading spend through the App'],
]

function permissionText(permission: PermissionComparison): string {
  switch (permission.status) {
    case 'granted':
      return 'granted'
    case 'approval_pending':
      return 'requested by the App; this account has not approved it yet'
    case 'not_requested':
      return permission.group === 'spend'
        ? 'not requested by the App (it is optional and off by default)'
        : permission.group === 'heartbeat'
          ? 'not requested by the App (it is optional: only the availability heartbeat, which is off by default, uses it)'
          : permission.group === 'organization'
            ? 'not requested by the App yet (until it is, each repository of the organization is served on its own)'
            : 'not requested by the App yet'
    case 'not_applicable':
      return 'does not apply: only an organization has it'
  }
}

function Installation({ installation, onAccept }: { installation: InstallationView; onAccept: () => void }) {
  const pending = installation.permissions.some((permission) => permission.status === 'approval_pending')
  const granted = installation.permissions.filter((permission) => permission.status === 'granted').length
  return (
    <li>
      <strong>{installation.account}</strong> · {installation.accountType === 'Organization' ? 'organization' : installation.accountType === 'User' ? 'personal account' : 'kind of account not known'} ·{' '}
      {installation.repositorySelection === 'all' ? 'all repositories' : 'selected repositories'} ·{' '}
      <strong>{installation.inUse ? 'in use: the cloud switch is kept in a repository of it' : installation.serving ? 'serving repositories' : installation.suspended ? 'suspended, not in use' : installation.accepted ? 'accepted, not in use' : 'not in use'}</strong>
      {!installation.accepted && !installation.inUse && (
        <>
          {' '}
          <button type="button" className="button button-secondary table-action" onClick={onAccept}>This is mine: accept {installation.account}</button>
          <div className="note">Running Man asks GitHub nothing about this installation's repositories until you accept it as yours.</div>
        </>
      )}
      <More label={`Permissions: ${granted} of ${installation.permissions.length} granted`} open={pending}>
        {GROUPS.map(([group, title]) => {
          const list = installation.permissions.filter((permission) => permission.group === group)
          return (
            <div key={group}>
              {title}:
              <ul>
                {list.map((permission) => (
                  <li key={permission.key}>{permission.label}: {permissionText(permission)}</li>
                ))}
              </ul>
            </div>
          )
        })}
      </More>
      {pending && (
        <p className="message message-warning message-flush">
          {installation.account} must approve the permissions the App now requests. Until then this installation keeps its present permissions.{' '}
          {installation.settingsUrl && <a href={installation.settingsUrl} target="_blank" rel="noreferrer">Review the request on the installation's page in GitHub</a>}
        </p>
      )}
    </li>
  )
}

/** What GitHub's redirect back to Settings means, in words. Nothing is acted on because of it. */
const RETURNED: Record<string, string> = {
  github_app_installed: 'The App was installed on another account. It is listed below and is not used until you accept it as yours.',
  github_app_updated: 'GitHub reports a change to an installation. The permissions below are as GitHub reports them now.',
}

export default function InstallationsSection({
  api = cloudApi,
  connected,
  appCreated,
  owner,
  heartbeatOn = false,
  search = window.location.search,
}: {
  api?: CloudApi
  connected: boolean
  appCreated: boolean
  owner: string | null
  /** The availability heartbeat is turned on: only then is its optional permission worth a notice when the App lacks it. */
  heartbeatOn?: boolean
  /** The query string GitHub's redirect came back with. */
  search?: string
}) {
  const returned = Object.keys(RETURNED).find((key) => new URLSearchParams(search).get(key) === '1')
  const [view, setView] = useState<InstallationsView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [removed, setRemoved] = useState<string | null>(null)
  /** The App the operator asked to remove, until they confirm: its key cannot be had again. */
  const [removing, setRemoving] = useState<{ ref: string; slug: string } | null>(null)

  usePolling(
    ({ signal }) =>
      api.getInstallations().then(
        (loaded) => { if (!signal.aborted && isInstallationsView(loaded)) setView(loaded) },
        (e) => {
          if (!signal.aborted && !isConnectionProblem(e)) setError(errorText(e))
          throw e
        }
      ),
    [api],
    { enabled: appCreated }
  )

  async function accept(id: number) {
    setError(null)
    try {
      const next = await api.acceptInstallation(id)
      if (isInstallationsView(next)) setView(next)
    } catch (e) {
      setError(errorText(e))
    }
  }

  /** Forgets an App here: its key is erased. The server refuses while anything is served through it. */
  async function remove(ref: string, slug: string) {
    setError(null)
    try {
      await api.removeApp(ref)
      setRemoved(`${slug} is removed here and its key erased. It still exists in GitHub until its owner deletes it there.`)
      const next = await api.getInstallations()
      if (isInstallationsView(next)) setView(next)
    } catch (e) {
      setError(errorText(e))
    }
  }

  if (!connected) {
    return (
      <section className="form-section" aria-label="GitHub App">
        <h2 className="section-title">GitHub App</h2>
        <p>Not installed.</p>
        {appCreated
          ? <a href="/github-app/new" className="button button-primary">Install GitHub App</a>
          : <NewAppLink label="Create and install GitHub App" className="button button-primary" />}
      </section>
    )
  }

  const app = view?.app
  const inUse = view?.installations.find((installation) => installation.inUse)?.permissions ?? []
  const missing = inUse.filter((permission) => permission.status === 'not_requested' && permission.group !== 'spend' && permission.group !== 'heartbeat')
  // No App requests "Actions: Read and write" unless its owner added it: reading is enough for everything but the heartbeat.
  // While the heartbeat is off that is as it should be, and the list says so; it is a notice only once the heartbeat is on.
  const heartbeat = heartbeatOn ? inUse.find((permission) => permission.group === 'heartbeat' && permission.status === 'not_requested') : undefined

  return (
    <section className="form-section" aria-label="GitHub App">
      <h2 className="section-title">GitHub App installations</h2>
      <p>{`Installed on ${owner ?? 'your account'}.`}</p>
      {returned && <p className="message message-info message-flush" role="status">{RETURNED[returned]}</p>}
      {error && <p className="message message-error message-flush" role="alert">{error}</p>}
      {view && (
        <>
          <p>
            The App {app?.slug ? <strong>{app.slug}</strong> : ''} is owned by {app?.owner ? <strong>{app.owner}</strong> : 'an account GitHub did not name'}
            {app?.ownerType ? ` (${app.ownerType === 'Organization' ? 'an organization' : 'a personal account'})` : ''}.
            {view.readAt !== null && ` As GitHub listed it ${formatTime(view.readAt)}${view.fresh ? '' : '; GitHub could not be asked again just now'}.`}
          </p>
          <ul aria-label="Installations" className="plain-list">
            {view.installations.map((installation) => (
              <Installation key={installation.id} installation={installation} onAccept={() => accept(installation.id)} />
            ))}
          </ul>
          {view.gone.length > 0 && (
            <p className="message message-warning message-flush">
              No longer installed, and never used: {view.gone.map((entry) => entry.account).join(', ')}.
            </p>
          )}
          <p className="note">An installation is acted on only once you accepted it as yours and chose repositories of it to serve.</p>

          {(missing.length > 0 || heartbeat) && (
            <div className="message message-warning message-flush" role="note" aria-label="Adding a permission">
              {missing.length > 0 && <>The App does not request: {missing.map((permission) => permission.label).join('; ')}. It can be added without re-creating the App:</>}
              {heartbeat && (
                <div>
                  {missing.length > 0 ? 'Also, optional' : 'Optional'}: the App does not request {heartbeat.label}, which only the availability heartbeat needs. Everything else works without it. The heartbeat is turned on, and nothing is dispatched until the permission is added; turn the heartbeat off instead if you would rather the App did not hold it.
                  <HeartbeatPermissionCaveat />
                  {missing.length === 0 && 'It can be added without re-creating the App:'}
                </div>
              )}
              <More label="How it is added">
              <ul>
                <li>
                  Only the App's owner ({app?.owner ?? 'the owning account'}) can change its permissions, in GitHub, under the App's settings → Permissions &amp; events.{' '}
                  {app?.links.permissions && (
                    <>
                      <a href={app.links.permissions.url} target="_blank" rel="noreferrer">Open the App's permissions</a> (Running Man built this address from the owner and the App's name; GitHub did not confirm it).
                    </>
                  )}
                </li>
                <li>Each account where the App is installed must then approve the request, on its installation page (linked above once the request exists).</li>
                <li>Until then each installation keeps its present permissions, and everything that works today keeps working.</li>
                <li>Running Man shows the permission as granted once GitHub reports it.</li>
              </ul>
              </More>
            </div>
          )}

          <h3 className="section-title">Another account</h3>
          <div><a href={app?.links.install ?? '/github-app/install'} className="button button-secondary">Install on another account</a></div>
          <More label="Who may install this App">
          <p>
            {app?.createdPublic === true
              ? 'This App was created as installable by any account. Others can install it too; such installations give them nothing in this Running Man, which uses only an installation you accepted.'
              : app?.createdPublic === false
                ? `This App was created as installable only by ${app.owner ?? 'the account that owns it'}.`
                : `Running Man does not know whether this App may be installed outside ${app?.owner ?? 'the account that owns it'}: it was created by an earlier release. The App's settings in GitHub say so under Advanced ("Make public" is offered when it is restricted).`}
          </p>
          {app?.createdPublic !== true && (
            <div role="note" aria-label="Installing an App restricted to its owner">
              If GitHub does not offer the other account, the App is restricted to its owner. There are three ways forward:
              <ul>
                <li>Make the App installable by any account, in the App's settings in GitHub. This cannot be undone once another account has installed it.</li>
                <li>Move the App to the organization (transfer of ownership, in the App's settings in GitHub).</li>
                <li>Add another GitHub App, owned by the organization. The App you have is kept.</li>
              </ul>
              Only the App's owner can do the first two, in GitHub. Running Man cannot do them.
              {app?.links.settings && (
                <>
                  {' '}<a href={app.links.settings.url} target="_blank" rel="noreferrer">Open the App's settings</a> (address built by Running Man; not confirmed by GitHub).
                </>
              )}
            </div>
          )}
          </More>
        </>
      )}
      {view?.apps && view.apps.length > 0 && (
        <>
          <h3 className="section-title">GitHub Apps</h3>
          {removed && <p className="message message-info message-flush" role="status">{removed}</p>}
          <ul aria-label="GitHub Apps" className="plain-list">
            {view.apps.map((stored) => (
              <li key={stored.ref} className="app-row">
                <span>
                  <strong>{stored.slug}</strong> · owned by {stored.owner ?? 'an account GitHub did not name'} · {stored.installations} {stored.installations === 1 ? 'installation' : 'installations'} ·{' '}
                  {stored.primary ? 'serves the repository the cloud switch is kept in' : stored.targets > 0 ? `serves ${stored.targets} ${stored.targets === 1 ? 'account' : 'accounts'}` : 'serves nothing'}
                </span>
                <span className="row-actions">
                  <a href={stored.links.install} className="button button-secondary table-action">Install on an account</a>
                  {!stored.primary && stored.targets === 0 && (
                    <button type="button" className="button button-danger table-action" aria-label={`Remove ${stored.slug}`} onClick={() => setRemoving({ ref: stored.ref, slug: stored.slug })}>Remove</button>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {removing && (
            <ConfirmDialog
              title={`Remove ${removing.slug}?`}
              body="Its key is erased here and cannot be had again: to use this account later you add a new GitHub App. The App itself stays in GitHub until its owner deletes it there."
              confirmLabel="Remove and erase its key"
              onCancel={() => setRemoving(null)}
              onConfirm={() => {
                const { ref, slug } = removing
                setRemoving(null)
                void remove(ref, slug)
              }}
            />
          )}
        </>
      )}
      <details className="more more-section">
        <summary><h3 className="section-title">Another GitHub App</h3></summary>
        <div className="more-form">
          <p>For an account the App you have cannot be installed on. Adding an App changes nothing about another: each keeps its key, its installations and its runners.</p>
          <NewAppLink add label="Add another GitHub App" className="button button-secondary" />
        </div>
      </details>
    </section>
  )
}

/**
 * The link that starts the App's creation, with the organization that is to own it, if any. The name is
 * checked here by the rule the server applies, so that a name it would refuse is never sent.
 */
function NewAppLink({ add = false, label, className }: { add?: boolean; label: string; className: string }) {
  const [owner, setOwner] = useState('')
  const name = owner.trim()
  const invalid = name !== '' && !isOrganizationName(name)
  return (
    <>
      <label className="field">
        <span>Owned by organization</span>
        <input
          className="input"
          value={owner}
          onChange={(e) => setOwner(e.target.value)}
          placeholder="your own account"
          maxLength={39}
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={invalid}
        />
        <small>Optional. Leave empty to create it under your own account.</small>
      </label>
      <More label="Why an organization">
        Owned by an organization, the App can stay private and still be installed on that organization: a private App
        can be installed only on the account that owns it. You must be allowed to create Apps in that organization.
      </More>
      {invalid && (
        <p className="message message-error message-flush" role="alert">
          That is not the name of a GitHub organization: letters, digits and hyphens, at most 39, starting with a letter or digit.
        </p>
      )}
      <a
        href={invalid ? undefined : newAppPath({ add, owner: name })}
        className={className}
        aria-disabled={invalid || undefined}
        role={invalid ? 'link' : undefined}
      >
        {label}
      </a>
    </>
  )
}
