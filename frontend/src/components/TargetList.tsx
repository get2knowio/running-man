import { Fragment, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import type { Snapshot, TargetView } from '../../../shared/snapshot'
import { apiFetch, errorText } from '../api/client'
import { useAppState } from '../context/appStateStore'
import { formatTime } from './format'
import More from './More'
import ServeDialog from './ServeDialog'

const TONE: Partial<Record<TargetView['state'], string>> = {
  serving: 'status-success',
  checking: 'status-muted',
  paused: 'status-muted',
  removing: 'status-muted',
}

const NOT_SERVED = {
  became_public: 'became public, and public repositories are never served',
  out_of_reach: 'is no longer within reach of its GitHub App',
} as const

const PERMISSION = 'Self-hosted runners: Read and write'

const list = (names: string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)

/**
 * A repository of an organization that is served on its own (0.8.2): why, what to do about it, and, when it can
 * be asked for, moving it with the organization's other such repositories into one runner group. The move is
 * only ever the operator's: it is offered with what it does, and done on a second press.
 */
function GroupMove({ target, granted, sending, onMove }: { target: TargetView; /** The permission was missing when a repository here was added, and is there now. */ granted: boolean; sending: boolean; onMove: () => void }) {
  const [asking, setAsking] = useState(false)
  const move = target.groupMove!
  const { account } = target
  const repositories = list(move.repositories)
  const several = move.repositories.length > 1
  return (
    <div className="stack" role="group" aria-label={`Runner group for ${account}`}>
      {move.state === 'permission_missing' && (
        <p>
          <strong>Served on its own, not from a runner group.</strong> The GitHub App lacks the organization permission “{PERMISSION}” on {account}, which one runner group for the organization needs.
          What to do: an owner of {account} grants it in GitHub. <Link to="/settings">Settings → GitHub App installations</Link> lists what is granted and links to where it is approved.
          Running Man asks GitHub again every ten minutes, and whenever Settings is opened; once the permission is there, this row offers “Move to a runner group”.
        </p>
      )}
      {move.state === 'group_refused' && (
        <p>
          <strong>Served on its own, not from a runner group.</strong> GitHub refused to create a runner group in {account} when it was asked: the organization's plan may not offer runner groups restricted to chosen repositories.
          If that has changed, it can be asked again.
        </p>
      )}
      {move.state === 'ready' && (
        <p>
          <strong>Served on its own; it can be served from a runner group.</strong>{' '}
          {move.group !== null
            ? `Other repositories of ${account} are served from its runner group ${move.group}. ${repositories} can join it.`
            : `${granted ? `${account} has granted the permission “${PERMISSION}”. ` : ''}${repositories} can be served from one runner group of ${account}, with one set of runners for ${several ? 'all of them' : 'it'} on each host.`}
        </p>
      )}
      {move.state !== 'permission_missing' && !asking && (
        <div className="row-actions">
          <button type="button" className="button button-primary" disabled={sending} onClick={() => setAsking(true)}>
            {move.state === 'group_refused' ? 'Try a runner group again' : 'Move to a runner group'}
          </button>
        </div>
      )}
      {asking && (
        <div className="message message-warning message-flush" role="alertdialog" aria-label="Move to a runner group">
          <p>
            {move.group !== null
              ? `This adds ${repositories} to the runner group ${move.group} of ${account}, which stays restricted to exactly the repositories served and closed to public ones.`
              : `This creates one runner group in ${account}, restricted to exactly ${repositories} and closed to public repositories.`}{' '}
            Each host then keeps runners for the group instead of for each repository: the idle runners of {several ? 'these repositories' : 'this repository'} are withdrawn and runners of the group take their place.
            A job in progress is not touched: it finishes on the runner that has it. {move.group !== null
              ? 'The group keeps its own minimum and maximum.'
              : 'The group takes the largest minimum and the smallest maximum these rows have.'}{' '}
            Workflows do not change. If GitHub refuses, everything stays as it is.
          </p>
          <div className="row-actions">
            <button type="button" className="button button-warning" disabled={sending} onClick={() => { setAsking(false); onMove() }}>Move now</button>
            <button type="button" className="button button-secondary" onClick={() => setAsking(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}

/** One account's runners: a row that says what is served there and whether it needs a look; opened, what may be done. */
function TargetRow({ target, granted, onChoose, request }: { target: TargetView; granted: boolean; onChoose: () => void; request: typeof apiFetch }) {
  const { apply } = useAppState()
  const [min, setMin] = useState(String(target.min))
  const [max, setMax] = useState(target.max === null ? '' : String(target.max))
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const organization = target.kind === 'organization'

  async function send(path: string, init: RequestInit) {
    setError(null)
    setSending(true)
    try {
      const answer = await request<Snapshot | { snapshot: Snapshot }>(path, init)
      const current = answer && 'snapshot' in answer ? answer.snapshot : answer
      if (current) apply(current)
    } catch (e) {
      setError(errorText(e))
    }
    setSending(false)
  }

  const put = (body: Record<string, unknown>) => send(`/api/targets/${target.id}`, { method: 'PUT', body: JSON.stringify(body) })

  function save(event: FormEvent) {
    event.preventDefault()
    void put({ min: Number(min), max: max.trim() === '' ? null : Number(max) })
  }

  const names = target.repositories.map((repository) => repository.fullName.split('/')[1])
  // Its owner is not the account its App is installed on, and that App cannot see it: giving the App access is not possible.
  const stranded = target.through !== null && target.through !== undefined && target.state === 'repo_unavailable'
  const repository = target.repositories[0]?.fullName ?? 'it'
  const leaving = target.state === 'removing'
  return (
    <details className="host-card" open={target.attention || undefined}>
      <summary className="target-row" aria-label={`${target.account}, ${target.label}`}>
        <span className="host-caret" aria-hidden="true" />
        <h3 className="host-name">{target.account}</h3>
        <span className="target-cell">{organization ? 'organization group' : 'repository'}</span>
        <span className="target-repos mono" title={names.join(', ') || target.was?.repository}>
          {target.repositories.length === 0 && target.was?.repository.split('/')[1]}
          {/* The tag stands beside the repository it is about, not after the last one of a group. */}
          {target.repositories.map((entry, index) => (
            <Fragment key={entry.id}>
              {index > 0 && ', '}
              {entry.fullName.split('/')[1]}
              {entry.primary && <span className="tag">primary</span>}
            </Fragment>
          ))}
          {target.primary && !target.repositories.some((entry) => entry.primary) && <span className="tag">primary</span>}
          {target.through && <span className="tag tag-plain target-through" title={target.through.line}>App on {target.through.account}</span>}
        </span>
        <span className="target-cell">
          {target.runners.idle} idle · {target.runners.busy} busy{target.runners.starting > 0 ? ` · ${target.runners.starting} starting` : ''}
        </span>
        <span className="target-cell">{target.min} / {target.max ?? 'none'}</span>
        <span><span className={`status ${TONE[target.state] ?? 'status-danger'}`}>{target.label}</span></span>
        <span className={`host-attention ${target.attention ? 'host-attention-danger' : ''}`}>
          {target.attention ? 'needs a look' : target.waiting > 0 ? `${target.waiting} waiting` : ''}
        </span>
      </summary>
      <div className="host-body">
        {error && <p className="message message-error message-flush" role="alert">{error}</p>}
        {stranded ? (
          <>
            <p className="message message-warning message-flush" role="alert">{target.through!.line}</p>
            <p>
              An App installed on {target.through!.account} cannot be given access to a repository of {target.account}.{' '}
              {target.primary
                ? `To go on with ${target.through!.account}: add its repositories with Choose repositories, make one of them the primary repository in Settings, then untick ${repository} under Choose repositories.`
                : `To stop serving it, untick ${repository} under Choose repositories.`}
            </p>
          </>
        ) : (
          <>
            {target.through && <p>{target.through.line}</p>}
            {target.line && <p className={target.attention ? 'message message-warning message-flush' : undefined} role={target.attention ? 'alert' : undefined}>{target.line}</p>}
          </>
        )}
        {target.detail && <p>{target.detail}</p>}
        {target.groupMove
          ? <GroupMove target={target} granted={granted} sending={sending} onMove={() => send(`/api/targets/${target.id}/group/move`, { method: 'POST' })} />
          : target.fallback && target.repositories.length > 0 && (
            <p>
              {target.fallback === 'group_refused'
                ? `${target.account} does not offer restricted runner groups, so this repository is served on its own.`
                : `The App lacks the organization permission "Self-hosted runners: Read and write" on ${target.account}, so this repository is served on its own.`}
            </p>
          )}
        <div className="row-actions">
          {target.restorable && <button type="button" className="button button-warning" disabled={sending} onClick={() => send(`/api/targets/${target.id}/group/restore`, { method: 'POST' })}>Put the group back</button>}
          {(target.state === 'repo_unavailable' || target.state === 'repo_not_private') && (
            <button type="button" className="button button-primary" onClick={onChoose}>Choose repositories</button>
          )}
          {/* A row on its way out is changed by nothing: the server refuses it, so nothing is offered. */}
          {!leaving && <button type="button" className="button button-secondary" disabled={sending} onClick={() => put({ paused: !target.paused })}>{target.paused ? 'Resume' : 'Pause'}</button>}
          {/* Which repository is the primary one is chosen in Settings: said on its row always, since that is where it is looked for. */}
          {target.primary && <Link to="/settings#primary-repository" className="button button-secondary">Change the primary repository</Link>}
        </div>
        {target.primary && (
          <p className="note">
            <span className="mono">{target.repositories.find((entry) => entry.primary)?.fullName}</span> is the primary repository: the cloud switch, the budgets, reported spend and the heartbeat act on it.
            {organization ? ' Its runners are the group’s, like those of the other repositories here.' : ''} Choosing another one moves no runner.
          </p>
        )}
        {!leaving && <form className="target-limits" onSubmit={save} aria-label={`Minimum and maximum for ${target.account}`}>
          <label className="field field-inline"><span>Minimum</span><input className="input input-number" inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} /></label>
          <label className="field field-inline"><span>Maximum</span><input className="input input-number" inputMode="numeric" placeholder="none" value={max} onChange={(e) => setMax(e.target.value)} /></label>
          <button type="submit" className="button button-secondary" disabled={sending}>Save</button>
          <span className="note">Runners kept ready, and the most it may hold, on each host.</span>
        </form>}
        <More label="More">
          <p>
            {organization
              ? `Runners register with the organization, in the runner group ${target.group?.name ?? '(not created yet)'}, which only these repositories may use. Running Man reads the group back before every registration.`
              : 'Runners register with this one repository and can take only its jobs.'}
          </p>
          <ul>{target.repositories.map((repository) => <li key={repository.id} className="mono">{repository.fullName}{repository.primary ? ' (primary)' : ''}</li>)}</ul>
          {target.rate && target.rate.remaining !== null && (
            <p>GitHub requests left this hour for this installation: {target.rate.remaining}{target.rate.limit !== null ? ` of ${target.rate.limit}` : ''}.</p>
          )}
          {target.delayedUntil !== null && <p>Registrations were refused; the next is tried {formatTime(target.delayedUntil)}.</p>}
          <p>Capacity is one pool: a slot nobody needs goes to whichever account has jobs waiting, and comes back by itself. A busy runner is never moved.</p>
        </More>
      </div>
    </details>
  )
}

/** Every account that is served, one row each, and the way to serve another repository. */
export default function TargetList({ request = apiFetch }: { request?: typeof apiFetch }) {
  const { snapshot } = useAppState()
  const [choosing, setChoosing] = useState(false)
  if (!snapshot || !snapshot.github.connected || !snapshot.repo) return null
  const targets = snapshot.targets ?? []
  const notServed = snapshot.notServed ?? []
  const repositories = targets.reduce((sum, target) => sum + target.repositories.length, 0)
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  // Two repositories of one organization that are each served on their own are one account, not two; a row on its way out counts for none.
  const accounts = new Set(targets.filter((target) => target.repositories.length > 0).map((target) => target.account.toLowerCase())).size
  const granted = (target: TargetView) => targets.some((other) => same(other.account, target.account) && other.fallback === 'permission_missing')

  return (
    <section className="stack" aria-labelledby="targets-title">
      <div className="section-head">
        <h2 id="targets-title" className="section-heading">
          {`Serving ${repositories} ${repositories === 1 ? 'repository' : 'repositories'} of ${accounts} ${accounts === 1 ? 'account' : 'accounts'}`}
        </h2>
        <button type="button" className="button button-secondary" onClick={() => setChoosing(true)}>Add repositories</button>
      </div>
      {notServed.map((entry) => (
        <p key={entry.repoId} className="message message-warning message-flush" role="alert">
          <span className="mono">{entry.fullName}</span> {NOT_SERVED[entry.reason]}. It was stopped {formatTime(entry.at)}.
        </p>
      ))}
      {targets.length > 0 && (
        <div className="host-table target-table">
          <div className="target-cols" aria-hidden="true">
            <span />
            <span>Account</span>
            <span>Kind</span>
            <span>Repositories</span>
            <span>Runners</span>
            <span>Min / max</span>
            <span>State</span>
            <span>Attention</span>
          </div>
          {targets.map((target) => <TargetRow key={`${target.id}:${target.min}:${target.max}`} target={target} granted={granted(target)} request={request} onChoose={() => setChoosing(true)} />)}
        </div>
      )}
      {choosing && <ServeDialog request={request} onClose={() => setChoosing(false)} />}
    </section>
  )
}
