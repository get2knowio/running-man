import { useState } from 'react'
import { endsWithoutStatus, isEngineKind } from '../../../shared/offerings'
import { useParams } from 'react-router-dom'
import type { RunnerRecord as Record_ } from '../../../shared/snapshot'
import { titleOfCheck } from '../../../shared/verification'
import { apiFetch, errorText, isConnectionProblem } from '../api/client'
import { usePolling } from '../api/poll'
import { formatTime } from '../components/format'
import Interruption from '../components/Interruption'
import JobResult from '../components/JobResult'
import RunnerFor from '../components/RunnerFor'
import { cleanupLeft, CONTAINER_UNCONFIRMED, containerUnconfirmed, OUTCOMES } from '../components/runnerState'
import StatusBadge from '../components/StatusBadge'
import Topbar from '../components/Topbar'
import { useAppState } from '../context/appStateStore'

const CHECK_BADGES = { pass: 'status-success', fail: 'status-danger', skipped: 'status-muted' } as const

export default function RunnerRecord() {
  const { id = '' } = useParams()
  const { snapshot } = useAppState()
  const [record, setRecord] = useState<Record_ | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [retries, setRetries] = useState(0)

  // Refetch whenever the stream reports a change to this runner.
  const live = [...(snapshot?.runners ?? []), ...(snapshot?.recentRunners ?? [])].find((runner) => runner.id === id)
  const version = live?.updatedAt

  usePolling(
    ({ signal }) =>
      apiFetch<Record_>(`/api/runners/${id}`).then(
        (value) => { if (!signal.aborted) setRecord(value) },
        (e) => {
          if (!signal.aborted && !isConnectionProblem(e)) setError(errorText(e))
          throw e
        }
      ),
    [id, version, retries]
  )

  const runner = record?.runner
  const left = runner ? cleanupLeft(runner) : []
  const unconfirmed = runner !== undefined && containerUnconfirmed(runner)

  async function retryCleanup() {
    setError(null)
    try {
      await apiFetch(`/api/runners/${id}/cleanup`, { method: 'POST' })
    } catch (e) {
      setError(errorText(e))
    }
    // An older runner is no longer in the stream, so ask again. A refused retry may still have done a part.
    setRetries((count) => count + 1)
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">Skip to the record</a>
      <Topbar />
      <main id="main" className="page">
        <p className="eyebrow">Runner record</p>
        {error && <p className="message message-error message-flush" role="alert">{error}</p>}
        {!record && !error && <p>Loading…</p>}
        {record && runner && (
          <div className="stack">
            <section className="card">
              <div className="card-head">
                <h1 className="card-title">{runner.name}</h1>
                <StatusBadge state={runner.display} />
              </div>
              <div className="card-body">
                {runner.stateReason && <p className="message message-info message-flush">{runner.stateReason}</p>}
                {runner.whatToDo && <p className="message message-info message-flush">{runner.whatToDo}</p>}
                <Interruption interruption={runner.interruption} />
                {runner.adopted && <p>The worker re-attached to this container after restarting.</p>}
                {runner.contactLost && (
                  <p className="message message-warning message-flush">Contact with {runner.hostName} is lost; this may be out of date.</p>
                )}
                {left.length > 0 && (
                  <p className="message message-error message-flush" role="alert">Cleanup did not finish. Still there: {left.join(' and ')}.</p>
                )}
                {unconfirmed && <p className="message message-info message-flush">{CONTAINER_UNCONFIRMED}</p>}
                <dl className="facts facts-mono">
                  <div><dt>Host</dt><dd>{runner.hostName}</dd></div>
                  <div><dt>{runner.jobFrom ? 'Job from' : 'Registered for'}</dt><dd><RunnerFor runner={runner} /></dd></div>
                  <div><dt>Offering</dt><dd>{runner.offering}</dd></div>
                  <div><dt>Labels</dt><dd>{runner.labels.join(', ')}</dd></div>
                  <div><dt>Operating system</dt><dd>{runner.runnerOs}</dd></div>
                  <div><dt>Architecture</dt><dd>{runner.runnerArch}</dd></div>
                  <div><dt>Execution method</dt><dd>{runner.executionMethod}</dd></div>
                  <div><dt>Image</dt><dd>{runner.imageRef}</dd></div>
                  <div><dt>Image id</dt><dd>{runner.imageId ?? 'not measured'}</dd></div>
                  <div><dt>GitHub runner id</dt><dd>{record.githubRunnerId ?? 'none'}</dd></div>
                  <div><dt>Last state change</dt><dd>{formatTime(runner.stateChangedAt)}</dd></div>
                  <div><dt>Started by</dt><dd>{runner.startCause === 'job' ? 'a job assigned to its scale set' : runner.startCause}</dd></div>
                  {runner.retireReason && <div><dt>Retiring because</dt><dd>{runner.retireReason.replaceAll('_', ' ')}</dd></div>}
                  <div><dt>Runner outcome</dt><dd>{runner.outcome ? OUTCOMES[runner.outcome] : 'not ended'}</dd></div>
                  {isEngineKind(runner.offering) ? (
                    // An engine runner's method reports what its own session ended with, which is not the runner's exit
                    // status and says nothing of the job (013 FR-049).
                    <div><dt>Launcher ended</dt><dd>{runner.processExitCode === null ? 'not reported' : `with ${runner.processExitCode}`} · not a result: the job’s result is what GitHub says below</dd></div>
                  ) : endsWithoutStatus(runner.offering) ? (
                    // A guest shuts itself down when its runner ends: there is no exit status of anything to read (005 FR-030).
                    <div><dt>Guest ended</dt><dd>with no exit status to read · the job’s result is what GitHub says below</dd></div>
                  ) : (
                    <div><dt>Runner exit code</dt><dd>{runner.processExitCode ?? 'unknown'}</dd></div>
                  )}
                  <div><dt>Job result</dt><dd><JobResult job={runner.job} /></dd></div>
                </dl>
              </div>
              <div className="card-actions">
                {(left.length > 0 || unconfirmed) && (
                  <button type="button" className="button button-warning" onClick={retryCleanup}>Retry cleanup</button>
                )}
                <a className="button button-secondary" href={`/api/runners/${runner.id}/evidence`} download>Download redacted evidence</a>
              </div>
            </section>

            <section className="card" aria-labelledby="checks-title">
              <div className="card-head"><h2 id="checks-title" className="card-title">Verification</h2></div>
              {record.verification ? (
                <div className="runner-wrap">
                  <table className="runner-table">
                    <thead><tr><th>Check</th><th>Result</th><th>Observed</th></tr></thead>
                    <tbody>
                      {record.verification.verdict.checks.map((check) => (
                        <tr key={check.check}>
                          <td>{titleOfCheck(check.check)}</td>
                          <td><span className={`status ${CHECK_BADGES[check.status]}`}>{check.code ?? check.status}</span></td>
                          <td className="mono">{check.observed}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="card-body"><p>No checks were reported for this runner.</p></div>
              )}
            </section>

            <section className="card" aria-labelledby="timeline-title">
              <div className="card-head"><h2 id="timeline-title" className="card-title">Timeline</h2></div>
              <div className="runner-wrap">
                <table className="runner-table">
                  <thead><tr><th>Time</th><th>Event</th><th>Detail</th></tr></thead>
                  <tbody>
                    {record.events.map((event) => (
                      <tr key={event.id}>
                        <td>{formatTime(event.at)}</td>
                        <td>{event.type.replaceAll('_', ' ')}</td>
                        <td className="mono">{Object.keys(event.detail).length ? JSON.stringify(event.detail) : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  )
}
