import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { RunnerView, Snapshot } from '../../../shared/snapshot'
import { ApiError, apiFetch, errorText } from '../api/client'
import { useAppState } from '../context/appStateStore'
import ConfirmDialog from './ConfirmDialog'
import { formatTime } from './format'
import Interruption from './Interruption'
import JobResult from './JobResult'
import RunnerFor from './RunnerFor'
import { cleanupLeft, CONTAINER_UNCONFIRMED, containerUnconfirmed, OUTCOMES } from './runnerState'
import StatusBadge from './StatusBadge'
import { offeringShort } from './hostText'
import { useNarrow } from './useNarrow'

/**
 * A table of runners with how each ended: the Recent runners of the home page. The runners that occupy a slot are
 * listed under their hosts (`RunnerLines`), where one that has ended but is still listed says how it ended.
 */
export default function RunnerList({ title, runners, empty }: { title: string; runners: RunnerView[]; empty?: string }) {
  const { snapshot, apply } = useAppState()
  const narrow = useNarrow()
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const headingId = `list-${title.replaceAll(' ', '-').toLowerCase()}`

  async function act(request: () => Promise<unknown>) {
    setError(null)
    try {
      await request()
      const current = await apiFetch<Snapshot>('/api/state')
      if (current) apply(current)
    } catch (e) {
      setError(errorText(e))
    }
  }

  async function stop(id: string, confirmBusy: boolean) {
    setConfirming(null)
    await act(async () => {
      try {
        await apiFetch(`/api/runners/${id}/stop`, { method: 'POST', body: JSON.stringify({ confirmBusy }) })
      } catch (e) {
        if (e instanceof ApiError && e.code === 'confirm_required') setConfirming(id)
        else throw e
      }
    })
  }

  // A runner that has not ended, on a host that is asked to keep runners ready, is replaced when stopped.
  const started = new Set(
    (snapshot?.hosts ?? []).filter((host) => host.offerings.some((offering) => offering.capacity?.enabled)).map((host) => host.id),
  )
  /** Which kind a runner is, said only where its host has several this release can start (issue #59): elsewhere the host says it all. */
  const kindOf = (runner: RunnerView): string | null => {
    const known = (snapshot?.hosts.find((host) => host.id === runner.hostId)?.offerings ?? []).filter((offering) => offering.known)
    const own = known.find((offering) => offering.offering === runner.offering)
    return known.length > 1 && own ? offeringShort(own, known) : null
  }
  /** What is said of a runner beyond its columns; `null` when there is nothing. */
  const details = (runner: RunnerView) => {
    const left = cleanupLeft(runner)
    const unconfirmed = containerUnconfirmed(runner)
    if (!runner.contactLost && !runner.interruption && !runner.stateReason && !runner.whatToDo && left.length === 0 && !unconfirmed) return null
    return (
      <>
        {runner.contactLost && <div>Contact with {runner.hostName} is lost; this may be out of date.</div>}
        {runner.lastConfirmedAt !== null && runner.endedAt === null && runner.contactLost && (
          <div>Last known {runner.display}, at {formatTime(runner.lastConfirmedAt)}.</div>
        )}
        <Interruption interruption={runner.interruption} />
        {runner.stateReason && <div>{runner.stateReason}</div>}
        {runner.whatToDo && <div>{runner.whatToDo}</div>}
        {left.length > 0 && <div>Cleanup did not finish. Still there: {left.join(' and ')}.</div>}
        {unconfirmed && <div>{CONTAINER_UNCONFIRMED}</div>}
      </>
    )
  }
  const actions = (runner: RunnerView) => {
    const left = cleanupLeft(runner)
    const unconfirmed = containerUnconfirmed(runner)
    if (runner.endedAt !== null && left.length === 0 && !unconfirmed) return null
    return (
      <>
        {runner.endedAt === null && (
          <button
            type="button"
            className="button button-danger"
            aria-label={`Stop ${runner.name}`}
            onClick={() => (runner.state === 'busy' ? setConfirming(runner.id) : stop(runner.id, false))}
          >
            Stop
          </button>
        )}
        {(left.length > 0 || unconfirmed) && (
          <button
            type="button"
            className="button button-warning"
            aria-label={`Retry cleanup of ${runner.name}`}
            onClick={() => act(() => apiFetch(`/api/runners/${runner.id}/cleanup`, { method: 'POST' }))}
          >
            Retry cleanup
          </button>
        )}
      </>
    )
  }
  const replaced = runners.some((runner) => runner.endedAt === null && started.has(runner.hostId))

  return (
    <section className="card" aria-labelledby={headingId}>
      <div className="card-head"><h2 id={headingId} className="card-title">{title}</h2></div>
      {error && <p className="message message-error message-flush" role="alert">{error}</p>}
      {runners.length === 0 ? (
        <div className="card-body"><p>{empty}</p></div>
      ) : narrow ? (
        // On a phone each runner is a short block: its name, state, whom it serves and since when. The rest opens.
        <ul className="runner-blocks" aria-label={title}>
          {runners.map((runner) => {
            const said = details(runner)
            const offered = actions(runner)
            return (
              <li key={runner.id}>
                {/* What needs a hand is not left folded. */}
                <details open={offered !== null || undefined}>
                  <summary aria-label={`${runner.name}, ${runner.display}`}>
                    <Link className="mono" to={`/runners/${runner.id}`}>{runner.name}</Link>
                    <StatusBadge state={runner.display} />
                    <span className="runner-block-for"><RunnerFor runner={runner} /> <span className="runner-block-since">since {formatTime(runner.stateChangedAt)}</span></span>
                  </summary>
                  <dl className="runner-block-rest">
                    <div><dt>Host</dt><dd>{runner.hostName}{kindOf(runner) && ` · ${kindOf(runner)}`}</dd></div>
                    {runner.outcome && <div><dt>Outcome</dt><dd>{OUTCOMES[runner.outcome]}</dd></div>}
                    <div><dt>Job result</dt><dd><JobResult job={runner.job} /></dd></div>
                    {said && <div><dt>Details</dt><dd>{said}</dd></div>}
                  </dl>
                  {offered && <div className="row-actions">{offered}</div>}
                </details>
              </li>
            )
          })}
        </ul>
      ) : (
        <div className="runner-wrap">
          <table className="runner-table">
            <thead>
              <tr><th>Name</th><th>Host</th><th>For</th><th>State</th><th>Since</th><th>Runner outcome</th><th>Job result</th><th>Details</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {runners.map((runner) => {
                return (
                  <tr key={runner.id}>
                    <td className="mono" data-label="Name"><Link to={`/runners/${runner.id}`}>{runner.name}</Link></td>
                    <td className="runner-host" data-label="Host"><span title={runner.hostName}>{runner.hostName}</span>{kindOf(runner) && <span className="runner-kind">{kindOf(runner)}</span>}</td>
                    <td className="runner-for" data-label="For"><RunnerFor runner={runner} /></td>
                    <td data-label="State"><StatusBadge state={runner.display} /></td>
                    <td data-label="Since">{formatTime(runner.stateChangedAt)}</td>
                    <td data-label="Outcome">{runner.outcome ? OUTCOMES[runner.outcome] : '—'}</td>
                    <td data-label="Job"><JobResult job={runner.job} /></td>
                    <td data-label="Details">{details(runner)}</td>
                    <td data-label="Actions">{actions(runner)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {replaced && (
        <div className="card-body"><p>A runner you stop is replaced while its host is started. Use Drain on the host to stop them all.</p></div>
      )}
      {confirming && (
        <ConfirmDialog
          title="Stop a busy runner?"
          body="A job is in progress. Stopping abandons it."
          confirmLabel="Stop and abandon job"
          onCancel={() => setConfirming(null)}
          onConfirm={() => stop(confirming, true)}
        />
      )}
    </section>
  )
}
