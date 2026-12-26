import { useState, type FormEvent } from 'react'
import { isolationNotice } from '../../../shared/isolation'
import type { CapacityEvent, Snapshot } from '../../../shared/snapshot'
import { apiFetch, errorText } from '../api/client'
import { useAppState } from '../context/appStateStore'
import { formatTime } from './format'
import StatusBadge from './StatusBadge'

/** Why Start is unavailable, or null. A Mac out of contact is not a reason: the wish is saved. */
function blockedReason({ repo, github }: Snapshot): string | null {
  if (!github.connected || !repo) return 'Connect GitHub and select a repository first.'
  return null
}

const ACCESS_LOST: Record<string, string> = {
  repo_not_private: 'The repository is no longer private',
  repo_unavailable: 'The repository can no longer be reached',
  runner_access_missing: 'The GitHub App may no longer manage runners',
}

const CHANGES: Record<CapacityEvent['type'], (detail: Record<string, unknown>) => string> = {
  started: ({ target }) => `Started with ${target}`,
  resumed: ({ target }) => `Resumed with ${target}`,
  drain_requested: () => 'Drain requested',
  drained: () => 'Drain confirmed',
  target_changed: ({ from, to }) => `Capacity changed from ${from} to ${to}`,
  limit_reported: ({ to }) => (to === null ? 'The Mac no longer reports a local maximum' : `The Mac reported a local maximum of ${to}`),
  limit_lowered_target: ({ from, to }) => `The Mac's limit lowered the capacity from ${from} to ${to}`,
  launch_backoff: ({ reason }) => `A runner failed to start: ${reason ?? 'no reason recorded'}`,
  launch_recovered: () => 'Runners are starting again',
  access_lost: ({ reason, withdrawing }) =>
    `${ACCESS_LOST[String(reason)] ?? 'The repository can no longer be served'}; ${withdrawing} idle or starting ${withdrawing === 1 ? 'runner' : 'runners'} being withdrawn`,
  access_restored: () => 'The repository can be served again',
  hold_set: ({ code }) => `Held: no more runners will be started (${String(code).replaceAll('_', ' ')})`,
  hold_cleared: ({ by }) =>
    by === 'operator' ? 'Retry asked for' : by === 'setting_changed' ? 'Hold lifted by a settings change' : 'Hold lifted: the condition changed',
}

const AGREEMENT = {
  confirmed: 'matches what is wanted',
  pending: 'not yet what is wanted',
  unconfirmed: 'unconfirmed',
}

/** What changed, and which operator changed it. The Mac's own limit is named in the sentence. */
const describeChange = ({ type, by, detail }: CapacityEvent) =>
  `${CHANGES[type](detail)}${by && type !== 'limit_lowered_target' ? `, by ${by}` : ''}`

export default function CapacityCard() {
  const { snapshot, apply } = useAppState()
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [choice, setChoice] = useState<number | null>(null)
  if (!snapshot) return null
  const { capacity, host } = snapshot

  async function retry() {
    setError(null)
    setSending(true)
    try {
      const current = await apiFetch<Snapshot>('/api/capacity/retry', { method: 'POST' })
      if (current) apply(current)
    } catch (e) {
      setError(errorText(e))
    }
    setSending(false)
  }

  async function send(body: { enabled?: boolean; target?: number }) {
    setError(null)
    setSending(true)
    try {
      const current = await apiFetch<Snapshot>('/api/capacity', { method: 'PUT', body: JSON.stringify(body) })
      if (current) apply(current)
      setChoice(null)
    } catch (e) {
      setError(errorText(e))
    }
    setSending(false)
  }

  if (!capacity || !host) {
    return (
      <section className="card card-featured" aria-labelledby="capacity-title">
        <div className="card-head">
          <div>
            <p className="eyebrow">Capacity</p>
            <h2 id="capacity-title" className="card-title">No runners</h2>
          </div>
        </div>
        <div className="card-body"><p>Pair a runner host first.</p></div>
      </section>
    )
  }

  const blocked = blockedReason(snapshot)
  const { actual } = capacity
  const target = choice ?? Math.min(capacity.target, capacity.localMax)

  // Said about what is wanted and about what is being chosen. A warning only: the operator decides.
  const isolation = isolationNotice(host.isolation, Math.max(capacity.target, target))

  function save(event: FormEvent) {
    event.preventDefault()
    send({ target })
  }

  return (
    <section className="card card-featured" aria-labelledby="capacity-title">
      <div className="card-head">
        <div>
          <p className="eyebrow">Capacity</p>
          <h2 id="capacity-title" className="card-title">{capacity.target} wanted on {host.displayName}</h2>
        </div>
        <StatusBadge state={capacity.status} />
      </div>
      <div className="card-body">
        {error && <p className="message message-error message-flush" role="alert">{error}</p>}
        <p role="status">{capacity.sentence}</p>
        {capacity.hold && !capacity.hold.kind && !capacity.sentence.includes(capacity.hold.reason) && (
          <p className="message message-warning message-flush">{capacity.hold.reason}</p>
        )}
        {capacity.hold?.kind && (
          <div className="message message-warning message-flush">
            {!capacity.sentence.includes(capacity.hold.reason) && <p>{capacity.hold.reason}</p>}
            {capacity.hold.action && !capacity.hold.reason.includes(capacity.hold.action) && <p>{capacity.hold.action}</p>}
            {capacity.hold.detail && <p className="mono">Observed: {capacity.hold.detail}</p>}
            {capacity.hold.since !== undefined && <p>Since {formatTime(capacity.hold.since)}.</p>}
            {capacity.hold.link && (
              <p><a href={capacity.hold.link} target="_blank" rel="noreferrer">Where to grant it in GitHub</a></p>
            )}
            <button type="button" className="button button-warning" disabled={sending} onClick={retry}>Retry now</button>
          </div>
        )}
        {capacity.waitingFor.length > 0 && (
          <ul aria-label="Still awaited">
            {capacity.waitingFor.map((item) => <li key={item}>{item}</li>)}
          </ul>
        )}
        <dl className="facts">
          <div>
            <dt>Wanted</dt>
            <dd>{capacity.desired.enabled ? `${capacity.desired.target} kept ready` : 'none'} · set {formatTime(capacity.desired.changedAt)}</dd>
          </div>
          <div>
            <dt>Confirmed by the Mac</dt>
            <dd>
              {capacity.confirmed.containers === null ? 'not known' : `${capacity.confirmed.containers} running`}
              {capacity.confirmed.at !== null && ` · as of ${formatTime(capacity.confirmed.at)}`}
              {' · '}{AGREEMENT[capacity.agreement]}
            </dd>
          </div>
          <div><dt>Actual</dt><dd>{actual.starting} starting · {actual.idle} idle · {actual.busy} busy</dd></div>
          <div><dt>Slots occupied</dt><dd>{capacity.occupied} of {capacity.localMax}</dd></div>
          <div>
            <dt>Local maximum</dt>
            <dd>
              {capacity.localMax}{host.maxRunnersKnown ? '' : ' (not reported)'}. Set on the Mac with{' '}
              <code>running-man-worker limit &lt;n&gt;</code>.
            </dd>
          </div>
        </dl>
        <form onSubmit={save}>
          <label className="field">
            <span>Runners to keep ready</span>
            <select className="input" value={target} onChange={(e) => setChoice(Number(e.target.value))}>
              {Array.from({ length: capacity.localMax }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <button type="submit" className="button button-secondary" disabled={sending || target === capacity.target}>Set capacity</button>
        </form>
        {isolation && (
          <p
            className={`message ${isolation.level === 'warning' ? 'message-warning' : 'message-info'} message-flush`}
            role="note"
            aria-label="Runner isolation"
          >
            {isolation.text}
          </p>
        )}
        {!capacity.enabled && blocked && <p id="start-blocked">{blocked}</p>}
        {capacity.recentChanges.length > 0 && (
          <>
            <p id="recent-changes">Recent changes</p>
            <ul aria-labelledby="recent-changes">
              {capacity.recentChanges.toReversed().map((change) => (
                <li key={change.id}>{formatTime(change.at)}: {describeChange(change)}</li>
              ))}
            </ul>
          </>
        )}
      </div>
      <div className="card-actions">
        {capacity.enabled ? (
          <button type="button" className="button button-warning" disabled={sending} onClick={() => send({ enabled: false })}>
            Drain
          </button>
        ) : (
          <button
            type="button"
            className="button button-primary"
            disabled={blocked !== null || sending}
            aria-describedby={blocked ? 'start-blocked' : undefined}
            onClick={() => send({ enabled: true })}
          >
            {capacity.everEnabled ? `Resume with ${capacity.target}` : 'Start'}
          </button>
        )}
      </div>
    </section>
  )
}
