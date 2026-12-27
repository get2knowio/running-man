import { useState, type FormEvent } from 'react'
import { HEARTBEAT_INTERVAL_DEFAULT, HEARTBEAT_INTERVAL_MAX, HEARTBEAT_INTERVAL_MIN, HEARTBEAT_PERMISSION } from '../../../shared/heartbeat'
import type { Snapshot } from '../../../shared/snapshot'
import { apiFetch, errorText } from '../api/client'
import { formatTime } from './format'
import { heartbeatLine, heartbeatRemedy } from './heartbeatText'

/** What "Actions: Read and write" is, beyond the one thing Running Man does with it. Said wherever the permission is asked for. */
export function HeartbeatPermissionCaveat() {
  return (
    <ul>
      <li>
        The permission, as GitHub shows it: <strong>{HEARTBEAT_PERMISSION}</strong>. Without the heartbeat, Read-only is enough.
      </li>
      <li>It also allows re-running and cancelling workflow runs, dispatching any workflow that has a workflow_dispatch trigger, and disabling and enabling workflows, in every repository the App is installed on.</li>
      <li>Running Man does one of those things only: it dispatches the one workflow file named here, in the connected repository. It never re-runs, cancels, disables or dispatches anything else.</li>
      <li>
        Guard your other dispatchable workflows against a bot all the same, for example with <code>if: github.actor != 'your-app-name[bot]'</code> on their jobs, or with an environment that requires a reviewer.
      </li>
    </ul>
  )
}

/** The availability heartbeat: off unless an operator turns it on here. */
export default function HeartbeatSettings({ snapshot, onSaved }: { snapshot: Snapshot; onSaved: (snapshot: Snapshot) => void }) {
  const heartbeat = snapshot.heartbeat
  const setting = heartbeat?.setting ?? null
  const [enabled, setEnabled] = useState(setting?.enabled ?? false)
  const [workflow, setWorkflow] = useState(setting?.workflow ?? '')
  const [ref, setRef] = useState(setting && !setting.refIsDefault ? setting.ref : '')
  const [interval, setInterval] = useState(String(setting?.intervalMinutes ?? HEARTBEAT_INTERVAL_DEFAULT))
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  if (!heartbeat) return null
  const label = snapshot.settings.deploymentLabel
  const lacking = heartbeat.permission !== null && heartbeat.permission !== 'granted'

  async function send(run: () => Promise<Snapshot>, done: string) {
    setMessage(null)
    try {
      onSaved(await run())
      setMessage({ ok: true, text: done })
    } catch (e) {
      setMessage({ ok: false, text: errorText(e) })
    }
  }

  function save(event: FormEvent) {
    event.preventDefault()
    const minutes = Number(interval)
    void send(
      () => apiFetch<Snapshot>('/api/heartbeat', { method: 'PUT', body: JSON.stringify({ enabled, workflow: workflow.trim(), ref: ref.trim(), intervalMinutes: interval.trim() === '' ? HEARTBEAT_INTERVAL_DEFAULT : minutes }) }),
      enabled ? 'Saved. The workflow is dispatched when a runner is idle and the last successful run is older than the interval.' : 'Saved. The heartbeat is off.'
    )
  }

  return (
    <form className="form-section" onSubmit={save} aria-label="Availability heartbeat">
      <h2 className="section-title">Availability heartbeat</h2>
      <p>
        Optional, and off unless you turn it on. Some repositories send jobs to self-hosted runners only while a small "heartbeat" workflow has recently succeeded on them, and to a paid fallback otherwise. Running Man can dispatch that workflow for{' '}
        {snapshot.repo?.fullName ?? 'the connected repository'}: about once an interval, and only while the Mac is in contact, the pool is started and a runner is idle.
      </p>
      <p>
        Each heartbeat uses up one runner for a few seconds; the pool replaces it. With a capacity of 1, a job that arrives at that moment waits for the replacement.
      </p>
      <div className="message message-warning message-flush" role="note" aria-label="Permission for the heartbeat">
        {lacking
          ? heartbeat.permission === 'approval_pending'
            ? 'The GitHub App requests the permission this needs, and the account where it is installed has not approved it yet: see GitHub App installations above. Nothing is dispatched until it is granted.'
            : 'The GitHub App does not have the permission this needs. Its owner adds it in GitHub, then each account approves it: GitHub App installations above says where. The App does not need to be re-created. Nothing is dispatched until it is granted.'
          : heartbeat.permission === 'granted'
            ? 'The GitHub App has the permission this needs. Know what else it allows before you turn the heartbeat on:'
            : 'Turning this on uses a GitHub App permission that allows more than the heartbeat. Running Man has not yet learned whether the App has it.'}
        <HeartbeatPermissionCaveat />
      </div>
      {message && <p className={`message message-flush ${message.ok ? 'message-info' : 'message-error'}`} role="alert">{message.text}</p>}
      <label className="field">
        <span>
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Dispatch the heartbeat workflow
        </span>
      </label>
      <label className="field">
        <span>Workflow file</span>
        <input className="input mono" value={workflow} placeholder="runner-heartbeat.yml" onChange={(e) => setWorkflow(e.target.value)} />
        <small>The file's name under .github/workflows, ending .yml or .yaml, with no folder. This is the only workflow Running Man ever dispatches. Its job should run on <span className="mono">[self-hosted, {label}]</span> and do nothing but an echo.</small>
      </label>
      <label className="field">
        <span>Ref</span>
        <input className="input mono" value={ref} placeholder={setting?.refIsDefault ? `${setting.ref} (the default branch)` : 'the default branch'} onChange={(e) => setRef(e.target.value)} />
        <small>The branch the workflow is dispatched on, and whose runs are looked at. Leave it empty for the repository's default branch, read from GitHub when you save.</small>
      </label>
      <label className="field">
        <span>Interval, in minutes</span>
        <input className="input" type="number" min={HEARTBEAT_INTERVAL_MIN} max={HEARTBEAT_INTERVAL_MAX} step={1} value={interval} onChange={(e) => setInterval(e.target.value)} />
        <small>From {HEARTBEAT_INTERVAL_MIN} to {HEARTBEAT_INTERVAL_MAX}. A router that reads the heartbeat should accept a success at least twice this old, so that one late run does not send jobs to the fallback.</small>
      </label>
      <div><button type="submit" className="button button-primary">Save heartbeat</button></div>
      <p role="status" aria-label="Heartbeat now">
        {heartbeatLine(heartbeat)}
        {setting && ` Last changed by ${setting.changedBy ?? 'an operator'}, ${formatTime(setting.changedAt)}.`}
      </p>
      {heartbeat.status === 'stopped' && (
        <p className="message message-warning message-flush" role="alert">{heartbeatRemedy(heartbeat)}</p>
      )}
      {(heartbeat.status === 'stopped' || heartbeat.nextAttemptAt !== null) && (
        <div>
          <button type="button" className="button button-secondary" onClick={() => void send(() => apiFetch<Snapshot>('/api/heartbeat/retry', { method: 'POST', body: '{}' }), 'Trying again.')}>
            Try again
          </button>
        </div>
      )}
    </form>
  )
}
