import { useState, type FormEvent } from 'react'
import { isolationNotice } from '../../../shared/isolation'
import type { CapacityEvent, HostView, OfferingView, Snapshot } from '../../../shared/snapshot'
import { apiFetch, errorText } from '../api/client'
import { useAppState } from '../context/appStateStore'
import { formatTime } from './format'
import { cannotAskText, hostNoun, offeringTitle } from './hostText'
import More from './More'
import StatusBadge from './StatusBadge'

/** Why Start is unavailable, or null. A host out of contact is not a reason: the wish is saved. */
function blockedReason({ repo, github }: Snapshot): string | null {
  if (!github.connected || !repo) return 'Connect GitHub and add a repository to serve first.'
  return null
}

const ACCESS_LOST: Record<string, string> = {
  repo_not_private: 'The repository is no longer private',
  repo_unavailable: 'The repository can no longer be reached',
  runner_access_missing: 'The GitHub App may no longer manage runners',
}

const CHANGES: Record<CapacityEvent['type'], (detail: Record<string, unknown>, noun: string) => string> = {
  started: ({ target }) => `Started with ${target}`,
  resumed: ({ target }) => `Resumed with ${target}`,
  drain_requested: () => 'Drain requested',
  drained: () => 'Drain confirmed',
  target_changed: ({ from, to }) => `Capacity changed from ${from} to ${to}`,
  limit_reported: ({ to }, noun) => (to === null ? `The ${noun} no longer reports a maximum` : `The ${noun} reported a maximum of ${to}`),
  limit_lowered_target: ({ from, to }, noun) => `The ${noun}'s limit lowered the capacity from ${from} to ${to}`,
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

/** What changed, and which operator changed it. The host's own limit is named in the sentence. */
const describeChange = ({ type, by, detail }: CapacityEvent, noun: string) =>
  `${CHANGES[type](detail, noun)}${by && type !== 'limit_lowered_target' ? `, by ${by}` : ''}`

/** Who set a limit or a system change: not an operator. */
const SYSTEM = new Set(['mac-limit', 'host-limit', 'offering-limit'])

/**
 * What is wanted of one offering of one host, what the host confirms, and Start, Drain and the
 * capacity for it. Every host has its own; nothing here acts on another host.
 */
export default function CapacityCard({ host, offering }: { host: HostView; offering: OfferingView }) {
  const { snapshot, apply } = useAppState()
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [choice, setChoice] = useState<number | null>(null)
  const capacity = offering.capacity
  if (!snapshot || !capacity) return null
  const base = `/api/hosts/${host.id}/offerings/${offering.offering.split('/').map(encodeURIComponent).join('/')}`
  const noun = hostNoun(host)
  const id = `${host.id}-${offering.offering.replaceAll('/', '-')}`
  const withdrawn = offering.withdrawnAt !== null

  async function retry() {
    setError(null)
    setSending(true)
    try {
      const current = await apiFetch<Snapshot>(`${base}/retry`, { method: 'POST' })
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
      const current = await apiFetch<Snapshot>(`${base}/capacity`, { method: 'PUT', body: JSON.stringify(body) })
      if (current) apply(current)
      setChoice(null)
    } catch (e) {
      setError(errorText(e))
    }
    setSending(false)
  }

  const blocked = blockedReason(snapshot)
  const { actual } = capacity
  // The most this offering may be asked for: the host's maximum, and its own where the host reports one.
  /** Every kind of runner this release can start on the host: they share its one maximum. */
  const shared = host.offerings.filter((other) => other.known && other.capacity !== null)
  const most = Math.max(1, Math.min(capacity.localMax, offering.offeringMax ?? capacity.localMax))
  const target = choice ?? Math.min(capacity.target, most)

  // Said about what is wanted and about what is being chosen. A warning only: the operator decides.
  const isolation = isolationNotice(host.isolation, Math.max(capacity.target, target), noun)

  function save(event: FormEvent) {
    event.preventDefault()
    send({ target })
  }

  return (
    <section className="offering" aria-labelledby={`capacity-${id}`}>
      <div className="card-head">
        <div>
          <p className="eyebrow">Capacity · {offeringTitle(offering)}</p>
          <h3 id={`capacity-${id}`} className="card-title">{capacity.target} wanted on {host.name}</h3>
        </div>
        <StatusBadge state={capacity.status} />
      </div>
      <div className="card-body">
        {error && <p className="message message-error message-flush" role="alert">{error}</p>}
        <p role="status">{capacity.sentence}</p>
        {withdrawn && (
          <p className="message message-warning message-flush">
            No longer offered since {formatTime(offering.withdrawnAt!)}: {host.name} stopped reporting it. Nothing is started for it.
            What you set here is kept for when it is offered again.
          </p>
        )}
        {capacity.hold && !capacity.hold.kind && !capacity.hold.update && !capacity.sentence.includes(capacity.hold.reason) && (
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
        <div className="capacity-controls">
          <form onSubmit={save}>
            <label className="field">
              <span>Runners to keep ready</span>
              <select className="input" value={target} onChange={(e) => setChoice(Number(e.target.value))}>
                {Array.from({ length: most }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <button type="submit" className="button button-secondary" disabled={sending || target === capacity.target}>Set capacity</button>
          </form>
          {capacity.enabled ? (
            <button type="button" className="button button-warning" disabled={sending} onClick={() => send({ enabled: false })}>
              Drain
            </button>
          ) : (
            <button
              type="button"
              className="button button-primary"
              disabled={blocked !== null || sending || withdrawn}
              aria-describedby={blocked ? `start-blocked-${id}` : undefined}
              onClick={() => send({ enabled: true })}
            >
              {capacity.everEnabled ? `Resume with ${capacity.target}` : 'Start'}
            </button>
          )}
        </div>
        {isolation && (
          <p
            className={`message ${isolation.level === 'warning' ? 'message-warning' : 'message-info'} message-flush`}
            role="note"
            aria-label="Runner isolation"
          >
            {isolation.text}
          </p>
        )}
        {!capacity.enabled && blocked && <p id={`start-blocked-${id}`}>{blocked}</p>}
        <dl className="facts">
          <div>
            <dt>Wanted</dt>
            <dd>{capacity.desired.enabled ? `${capacity.desired.target} kept ready` : 'none'} · set {formatTime(capacity.desired.changedAt)}</dd>
          </div>
          <div>
            <dt>Confirmed by the {noun}</dt>
            <dd>
              {capacity.confirmed.containers === null ? 'not known' : `${capacity.confirmed.containers} running`}
              {capacity.confirmed.at !== null && ` · as of ${formatTime(capacity.confirmed.at)}`}
              {' · '}{AGREEMENT[capacity.agreement]}
            </dd>
          </div>
          <div><dt>Actual</dt><dd>{actual.starting} starting · {actual.idle} idle · {actual.busy} busy</dd></div>
          <div>
            <dt>Slots occupied</dt>
            <dd>
              {capacity.occupied} of {capacity.localMax}
              {/* The host's one maximum is shared by every kind of runner on it (issue #59). */}
              {shared.length > 1 && ` · ${shared.reduce((sum, other) => sum + other.capacity!.occupied, 0)} of ${host.maximum.value} on ${host.name} in all`}
            </dd>
          </div>
          <div>
            <dt>Host maximum</dt>
            <dd>
              {host.maximum.value}{shared.length > 1 && ', shared by every kind of runner on it'}{host.maximum.known ? '' : ' (not reported)'}. Set on this host: run{' '}
              <code>running-man-worker limit &lt;n&gt;</code> on the {noun}.
            </dd>
          </div>
          {offering.offeringMax !== null && (
            <div><dt>Of this kind</dt><dd>at most {offering.offeringMax}, as the host reports</dd></div>
          )}
          {/* A host with several kinds: this kind's own check and counts; the host's block gives the whole. */}
          {offering.own && (
            <>
              <div>
                <dt>Last check</dt>
                <dd>
                  {offering.own.check === null
                    ? 'none yet'
                    : `${offering.own.check.pass ? 'passed' : 'failed'} · ${offering.own.check.imageRef} · ${formatTime(offering.own.check.at)}`}
                  {offering.own.check?.stale && ` · from before the ${noun} last came back`}
                  {offering.own.check?.reasons.map((reason) => <div key={reason}>{reason}</div>)}
                </dd>
              </div>
              <div>
                <dt>Counts</dt>
                <dd>
                  records {offering.own.counts.records.active} · GitHub {offering.own.counts.github ? offering.own.counts.github.owned : 'not known'} · the {noun}{' '}
                  {offering.own.counts.host ? offering.own.counts.host.containers : 'not known'}{' '}
                  <span className={`status ${offering.own.counts.agree === null ? 'status-muted' : offering.own.counts.agree ? 'status-success' : 'status-danger'}`}>
                    {offering.own.counts.agree === null ? 'cannot compare' : offering.own.counts.agree ? 'agree' : 'disagree'}
                  </span>
                  {offering.own.cannotAsk && <div>{cannotAskText(host)}</div>}
                </dd>
              </div>
            </>
          )}
        </dl>
        {capacity.recentChanges.length > 0 && (
          <More label="Recent changes">
            <ul aria-label="Recent changes">
              {capacity.recentChanges.toReversed().map((change) => (
                <li key={change.id}>{formatTime(change.at)}: {describeChange(SYSTEM.has(change.by ?? '') ? { ...change, by: null } : change, noun)}</li>
              ))}
            </ul>
          </More>
        )}
      </div>
    </section>
  )
}
