import { useState } from 'react'
import type { Snapshot, UpdatePlan, UpdateRunView } from '../../../shared/snapshot'
import { apiFetch, errorText } from '../api/client'
import { useAppState } from '../context/appStateStore'
import { formatTime } from './format'
import Modal from './Modal'
import More from './More'
import { typed } from './typed'
import { ByHand } from './WorkerUpdate'

const hostsText = (count: number) => `${count} ${count === 1 ? 'host' : 'hosts'}`
const names = (list: Array<{ name: string }>) => list.map((entry) => entry.name).join(', ')

/** The button that asks for every host that is behind to be updated, and the dialog that says what that would do first. */
export function UpdateAllButton() {
  const { snapshot, apply } = useAppState()
  const [plan, setPlan] = useState<UpdatePlan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  if (!snapshot) return null
  const behind = snapshot.hosts.filter((host) => host.worker.relation === 'behind' && host.kind === 'paired')
  if (behind.length === 0 || snapshot.updateRun?.state === 'running') return null

  async function open() {
    setError(null)
    setSending(true)
    try {
      setPlan(await apiFetch<UpdatePlan>('/api/updates/plan'))
    } catch (e) {
      setError(errorText(e))
    }
    setSending(false)
  }

  async function start() {
    setSending(true)
    try {
      const answer = await apiFetch<{ snapshot: Snapshot }>('/api/updates', { method: 'POST', body: JSON.stringify({ confirm: true }) })
      apply(answer.snapshot)
      setPlan(null)
    } catch (e) {
      setError(errorText(e))
      setPlan(null)
    }
    setSending(false)
  }

  return (
    <>
      <button type="button" className="button button-secondary" disabled={sending} onClick={open}>
        Update all that are behind ({behind.length})
      </button>
      {error && <p className="message message-error message-flush section-wide" role="alert">{error}</p>}
      {plan && (
        <Modal label={plan.order.length > 0 ? `Update ${hostsText(plan.order.length)} to ${plan.targetVersion}?` : 'Nothing can be updated from here'} role="alertdialog" wide onClose={() => setPlan(null)}>
          {plan.order.length > 0 && (
            <>
              <p>
                One at a time, in this order: {names(plan.order)}. Each is drained for its update and resumed afterwards: nothing new starts on it,
                its idle runners are withdrawn and a job in progress finishes first, however long it takes. The next begins only when the one before
                is back on {plan.targetVersion} and has a runner again, so two hosts are never drained at once. If one fails, the rest are left as they
                are. Your own Drain, Resume and targets are not touched.
              </p>
              <ol className="plan-list">
                {plan.order.map((entry) => (
                  <li key={entry.hostId}>
                    <strong>{entry.name}</strong> <span className="mono">{entry.fromVersion}</span> → <span className="mono">{plan.targetVersion}</span>
                    <span className="note"> · {entry.busy > 0 ? `${entry.busy} with a job: waits for ${entry.busy === 1 ? 'it' : 'them'}` : 'no job now'}</span>
                  </li>
                ))}
              </ol>
            </>
          )}
          {plan.skipped.length > 0 && (
            <>
              <p>{plan.order.length > 0 ? 'Not included:' : 'None of the hosts that differ from this server can be updated from here:'}</p>
              <ul className="plan-list plan-skipped">
                {plan.skipped.map((entry) => (
                  <li key={entry.hostId}>
                    <strong>{entry.name}</strong> <span className="note">· {typed(entry.message)}</span>
                    {entry.byHand && <ByHand line={entry.byHand} label={`Command to update ${entry.name}`} />}
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="modal-actions">
            <button type="button" className="button button-secondary" onClick={() => setPlan(null)}>{plan.order.length > 0 ? 'Cancel' : 'Close'}</button>
            {plan.order.length > 0 && <button type="button" className="button button-primary" disabled={sending} onClick={start}>Update {hostsText(plan.order.length)}</button>}
          </div>
        </Modal>
      )}
    </>
  )
}

/** The update of all hosts that is under way, or how the last one ended (shown for a day). */
export function UpdateRunBanner({ run }: { run: UpdateRunView }) {
  const { apply } = useAppState()
  const [error, setError] = useState<string | null>(null)
  const total = run.done.length + run.pending.length + (run.current ? 1 : 0)
  async function cancel() {
    try {
      apply(await apiFetch<Snapshot>(`/api/updates/${run.id}/cancel`, { method: 'POST' }))
    } catch (e) {
      setError(errorText(e))
    }
  }
  async function goOn(hostId: string) {
    try {
      const answer = await apiFetch<Snapshot | { snapshot: Snapshot }>(`/api/hosts/${hostId}/update/go-on`, { method: 'POST' })
      if (answer) apply('snapshot' in answer ? answer.snapshot : answer)
    } catch (e) {
      setError(errorText(e))
    }
  }
  const tone = run.state === 'running' ? 'info' : run.state === 'done' ? 'success' : run.state === 'stopped' ? 'error' : 'warning'
  return (
    <div className={`message message-${tone} message-flush update-run`} role="status" aria-label="Update of all hosts">
      <p>
        {run.state === 'running' && <>Updating hosts to {run.targetVersion}, one at a time: {run.done.length} of {total} done{run.current && <>, now <strong>{run.current.name}</strong>{run.current.waitsFor && <> — waiting for {run.current.waitsFor}</>}</>}{run.pending.length > 0 && <>, then {names(run.pending)}</>}.</>}
        {run.state === 'done' && <>{hostsText(run.done.length)} updated to {run.targetVersion}{run.done.length > 0 && `: ${names(run.done)}`}.</>}
        {run.state === 'stopped' && <>The update of all hosts stopped at <strong>{run.stoppedBy?.name ?? 'a host'}</strong>. {run.stoppedBy?.message} {run.done.length > 0 ? `Updated before it: ${names(run.done)}.` : 'None was updated before it.'} The hosts after it were left as they are; you can start it again.</>}
        {run.state === 'cancelled' && <>The update of all hosts was cancelled. {run.done.length > 0 ? `Updated before that: ${names(run.done)}.` : 'None had been updated.'}</>}
      </p>
      <p className="update-who">Asked by {run.requestedBy}, {formatTime(run.requestedAt)}</p>
      {error && <p role="alert">{error}</p>}
      {run.skipped.length > 0 && (
        <More label={`${hostsText(run.skipped.length)} not updated`}>
          <ul>
            {run.skipped.map((entry) => <li key={entry.hostId}><strong>{entry.name}</strong>: {entry.message}</li>)}
          </ul>
        </More>
      )}
      {run.state === 'running' && (
        <div className="inline-actions">
          {run.current?.canGoOn && (
            <button type="button" className="button button-secondary" onClick={() => goOn(run.current!.hostId)}>Go on without waiting for {run.current.name}</button>
          )}
          <button type="button" className="button button-secondary" onClick={cancel}>Cancel the update of all hosts</button>
        </div>
      )}
    </div>
  )
}
