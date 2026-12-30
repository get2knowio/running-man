import { useState } from 'react'
import type { HostView, Snapshot } from '../../../shared/snapshot'
import { apiFetch, errorText } from '../api/client'
import { useAppState } from '../context/appStateStore'
import { formatTime } from './format'
import { hostNoun } from './hostText'
import Modal from './Modal'
import More from './More'
import { typed } from './typed'
import { underWay, updateSentence, updateTone, workerChip } from './updateText'

/** A line to run on the machine, with a button that copies it. */
export function ByHand({ line, label }: { line: string; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="by-hand">
      <pre className="command" aria-label={label}>{line}</pre>
      <button type="button" className="button button-secondary" onClick={() => navigator.clipboard?.writeText(line).then(() => setCopied(true), () => {})}>
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  )
}

/**
 * A host's worker against this server, and its update from here: asked for by an operator, never begun otherwise.
 * The server names a version and a checksum; the worker fetches that version from the project's release itself.
 */
export default function WorkerUpdate({ host }: { host: HostView }) {
  const { snapshot, apply } = useAppState()
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  if (!snapshot) return null
  const { worker } = host
  const server = snapshot.versions.server
  const update = worker.update
  const going = underWay(update)
  const runners = snapshot.runners.filter((runner) => runner.hostId === host.id && runner.endedAt === null)
  const busy = runners.filter((runner) => runner.state === 'busy').length
  const run = snapshot.updateRun?.state === 'running' ? snapshot.updateRun : null
  const chip = workerChip(host)
  const noun = hostNoun(host)
  const back = worker.relation === 'ahead'
  const differs = worker.relation !== 'same'

  async function send(path: string, body?: unknown) {
    setError(null)
    setSending(true)
    try {
      const answer = await apiFetch<Snapshot | { snapshot: Snapshot }>(path, { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      if (answer) apply('snapshot' in answer ? answer.snapshot : answer)
      setAsking(false)
    } catch (e) {
      setError(errorText(e))
      setAsking(false)
    }
    setSending(false)
  }
  const ask = (hold: boolean) => send(`/api/hosts/${host.id}/update`, { confirm: true, ...(hold ? { hold: true } : {}), ...(back ? { downgrade: true } : {}) })

  const blocked = !host.inContact
    ? `This ${noun} is not in contact. It can be updated when its worker is running.`
    : run
      ? 'An update of all hosts is under way. This host is updated in its turn, or after it.'
      : null

  return (
    <div className="host-section worker-update" role="group" aria-label={`Worker of ${host.name}`}>
      <h3 className="subhead">Worker</h3>
      <p className="worker-line">
        <span className="mono">{worker.version}</span>
        {chip && <span className={`chip chip-${chip.tone}`}>{chip.text}</span>}
        <span className="note">
          {worker.relation === 'same' ? 'the same version as this server' : `a different version from this server, which is ${server}`}
          {worker.install && ` · installed ${worker.install.layout === 'managed' ? 'by the setup command' : 'by hand'}`}
        </span>
      </p>
      {!worker.supported && (
        <p className="message message-warning message-flush">This worker is too old to be given anything to start. Update it to the server’s version.</p>
      )}
      {error && <p className="message message-error message-flush" role="alert">{error}</p>}

      {update && (
        <div className={`message message-${updateTone(update)} message-flush update-progress`} role="status" aria-label={`Update of ${host.name}`}>
          <p>
            {updateSentence(update)}
          </p>
          {update.state === 'waiting' && update.waitingFor.length > 0 && (
            <ul>
              {update.waitingFor.map((waiting) => (
                <li key={waiting.runnerName}>
                  <span className="mono">{waiting.runnerName}</span> has a job
                  {waiting.jobUrl && <> · <a href={waiting.jobUrl} target="_blank" rel="noreferrer">open it on GitHub</a></>}
                </li>
              ))}
            </ul>
          )}
          {update.advice && <p className="update-advice">{typed(update.advice)}</p>}
          <p className="update-who">
            {update.fromVersion} → {update.targetVersion} · asked by {update.requestedBy}, {formatTime(update.requestedAt)}
            {update.runId && ' · part of an update of all hosts'}
          </p>
          {(update.canHold || update.canCancel || update.canDismiss) && (
            <div className="inline-actions">
              {update.canHold && update.runners > 0 && (
                <button type="button" className="button button-warning" disabled={sending} onClick={() => send(`/api/hosts/${host.id}/update/hold`)}>Drain, then update</button>
              )}
              {update.canCancel && (
                <button type="button" className="button button-secondary" disabled={sending} onClick={() => send(`/api/hosts/${host.id}/update/cancel`)}>Cancel the update</button>
              )}
              {update.canDismiss && (
                <button type="button" className="button button-secondary" disabled={sending} onClick={() => send(`/api/hosts/${host.id}/update/dismiss`)}>
                  {update.state === 'not_returned' ? 'Stop waiting for it' : 'Dismiss'}
                </button>
              )}
            </div>
          )}
          {update.state === 'not_returned' && (
            <More label="What “Stop waiting” does">
              While it is waited for, nothing is started on this {noun}. Stop waiting when you have looked at the machine: the update is
              recorded as failed and the {noun} is served again on whatever version its worker then reports.
            </More>
          )}
        </div>
      )}

      {!going && differs && worker.selfUpdate.able && (
        <div className="inline-actions">
          <button type="button" className="button button-primary" disabled={sending || blocked !== null} aria-describedby={blocked ? `update-blocked-${host.id}` : undefined} onClick={() => setAsking(true)}>
            {back ? `Take back to ${server}` : `Update to ${server}`}
          </button>
          {blocked && <span id={`update-blocked-${host.id}`} className="note">{blocked}</span>}
        </div>
      )}
      {!going && differs && !worker.selfUpdate.able && (
        <div className="update-cannot" role="note" aria-label={`Updating ${host.name}`}>
          <p>{typed(worker.selfUpdate.message)}</p>
          {worker.selfUpdate.byHand && (
            <>
              <p className="note">Run this on the {noun}:</p>
              <ByHand line={worker.selfUpdate.byHand} label={`Command to update ${host.name}`} />
            </>
          )}
        </div>
      )}
      <More label="How an update from here works">
        It begins only when someone here asks for it. This server tells the worker a version and a checksum, nothing else. The worker
        fetches that version from the project's GitHub release itself, checks it against the release's published checksums and this
        server's, tries it, and only then switches to it and restarts. It never does so while one of its runners would be lost, and it
        keeps the version it ran: a new version that does not start, or does not reach this server, is put back by the {noun} itself.
      </More>

      {asking && (
        <Modal label={back ? `Take ${host.name} back to ${server}?` : `Update ${host.name} to ${server}?`} role="alertdialog" onClose={() => setAsking(false)}>
          <p>
            Its worker goes from <span className="mono">{worker.version}</span> to <span className="mono">{server}</span>
            {back ? ', an older version. A worker refuses that unless it is asked for as such, which this does.' : '.'} The worker fetches it
            from the project's GitHub release and restarts.
          </p>
          {runners.length > 0 ? (
            <>
              <p>
                This {noun} has {runners.length} {runners.length === 1 ? 'runner' : 'runners'}{busy > 0 ? `, ${busy} with a job` : ', none with a job'}. No job is ended by an update.
              </p>
              <ul className="choice-list">
                <li><strong>Update when idle</strong>: it goes on serving and updates when it has no runner. With runners kept ready, that may not come soon.</li>
                <li><strong>Drain, then update</strong>: nothing new starts on it, idle runners are withdrawn, a job in progress finishes. Then it updates and serves again as before.</li>
              </ul>
              <div className="modal-actions">
                <button type="button" className="button button-secondary" onClick={() => setAsking(false)}>Cancel</button>
                <button type="button" className="button button-secondary" disabled={sending} onClick={() => ask(false)}>Update when idle</button>
                <button type="button" className="button button-primary" disabled={sending} onClick={() => ask(true)}>Drain, then update</button>
              </div>
            </>
          ) : (
            <>
              <p>It has no runner now, so it restarts within about a minute. Nothing is started on it until it is back.</p>
              <div className="modal-actions">
                <button type="button" className="button button-secondary" onClick={() => setAsking(false)}>Cancel</button>
                <button type="button" className="button button-primary" disabled={sending} onClick={() => ask(true)}>{back ? `Take back to ${server}` : `Update to ${server}`}</button>
              </div>
            </>
          )}
        </Modal>
      )}
    </div>
  )
}
