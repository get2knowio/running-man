import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { RunnerView, Snapshot } from '../../../shared/snapshot'
import { ApiError, apiFetch, errorText } from '../api/client'
import { useAppState } from '../context/appStateStore'
import ConfirmDialog from './ConfirmDialog'
import { shortImageId } from './format'
import { cleanupLeft, CONTAINER_UNCONFIRMED, containerUnconfirmed, displayState } from './runnerState'
import StatusBadge from './StatusBadge'

/** Why Start is unavailable, or null. */
function blockedReason({ activeRunner, repo, github, host }: Snapshot): string | null {
  if (activeRunner) return 'A runner is already active. This release runs one runner at a time.'
  if (!github.connected || !repo) return 'Connect GitHub and select a repository first.'
  if (github.accessOk === false) return 'The GitHub connection is missing access.'
  if (!host) return 'Pair a Mac first.'
  if (!host.inContact) return 'The paired Mac is not in contact.'
  return null
}

export default function RunnerCard() {
  const { snapshot, apply } = useAppState()
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [confirming, setConfirming] = useState<string | null>(null)
  if (!snapshot) return null

  const runner: RunnerView | undefined = snapshot.activeRunner ?? snapshot.recentRunners[0]
  const blocked = blockedReason(snapshot)
  const left = runner ? cleanupLeft(runner) : []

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

  async function start() {
    setStarting(true)
    await act(() => apiFetch('/api/runners', { method: 'POST' }))
    setStarting(false)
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

  return (
    <section className="card card-featured" aria-labelledby="runner-title">
      <div className="card-head">
        <div>
          <p className="eyebrow">{snapshot.activeRunner ? 'Current runner' : runner ? 'Last runner' : 'Runner'}</p>
          <h2 id="runner-title" className="card-title">{runner ? runner.name : 'No runner yet'}</h2>
        </div>
        {runner && <StatusBadge state={displayState(runner)} />}
      </div>
      <div className="card-body">
        {error && <p className="message message-error message-flush" role="alert">{error}</p>}
        {runner?.contactLost && (
          <p className="message message-warning message-flush" role="alert">Contact with the Mac is lost; the state may be out of date.</p>
        )}
        {runner?.stateReason && <p className="message message-info message-flush">{runner.stateReason}</p>}
        {left.length > 0 && (
          <p className="message message-error message-flush" role="alert">Cleanup did not finish. Still there: {left.join(' and ')}.</p>
        )}
        {runner && containerUnconfirmed(runner) && <p className="message message-info message-flush">{CONTAINER_UNCONFIRMED}</p>}
        {runner && (
          <dl className="facts">
            <div><dt>Host</dt><dd>{runner.hostName}</dd></div>
            <div><dt>Offering</dt><dd>{runner.runnerOs} / {runner.runnerArch} / {runner.executionMethod}</dd></div>
            <div><dt>Image</dt><dd>{runner.imageRef}{runner.imageId && ` · ${shortImageId(runner.imageId)}`}</dd></div>
            <div><dt>Labels</dt><dd>{runner.labels.join(', ')}</dd></div>
            {runner.job && (
              <div>
                <dt>Job</dt>
                <dd>
                  {runner.job.url ? <a href={runner.job.url} target="_blank" rel="noreferrer">run {runner.job.runId}</a> : `run ${runner.job.runId}`}
                  {runner.job.conclusion && ` · ${runner.job.conclusion}`}
                </dd>
              </div>
            )}
          </dl>
        )}
        {blocked && <p id="start-blocked">{blocked}</p>}
      </div>
      <div className="card-actions">
        <button
          type="button"
          className="button button-primary"
          disabled={blocked !== null || starting}
          aria-describedby={blocked ? 'start-blocked' : undefined}
          onClick={start}
        >
          Start one runner
        </button>
        {snapshot.activeRunner && (
          <button
            type="button"
            className="button button-danger"
            onClick={() => snapshot.activeRunner!.state === 'busy' ? setConfirming(snapshot.activeRunner!.id) : stop(snapshot.activeRunner!.id, false)}
          >
            Stop
          </button>
        )}
        {runner && left.length > 0 && (
          <button type="button" className="button button-warning" onClick={() => act(() => apiFetch(`/api/runners/${runner.id}/cleanup`, { method: 'POST' }))}>
            Retry cleanup
          </button>
        )}
        {runner && <Link to={`/runners/${runner.id}`} className="button button-secondary">Record</Link>}
      </div>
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
