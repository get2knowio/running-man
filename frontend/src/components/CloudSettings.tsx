import { useState, type FormEvent } from 'react'
import type { CloudView, DestinationView } from '../../../shared/cloud-view'
import { errorText } from '../api/client'
import { cloudApi, type CloudApi } from '../api/cloud'
import { useCloud } from '../context/useCloud'
import BudgetForm from './BudgetForm'
import CloudLimits from './CloudLimits'
import { archText } from './cloudText'
import DestinationForm from './DestinationForm'
import { formatMoney, formatRate } from './money'
import More from './More'
import PermissionExplainer from './PermissionExplainer'
import UsageSourceForm from './UsageSourceForm'

const SOURCE: Record<DestinationView['usageSource'], string> = {
  github_billing: "GitHub's billing for the account",
  none: 'no source: estimates only',
  manual: 'figures entered by hand',
  http_json: 'a usage address',
}

function VariableName({ view, api, onSaved }: { view: CloudView; api: CloudApi; onSaved: (view: unknown) => void }) {
  const [name, setName] = useState(view.variableName)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const own = view.state.kind === 'own' || view.state.readingAt === null

  async function save(event: FormEvent) {
    event.preventDefault()
    setMessage(null)
    try {
      onSaved(await api.setVariableName(name))
      setMessage({ ok: true, text: 'Name changed. Change the name in every workflow line too.' })
    } catch (e) {
      setMessage({ ok: false, text: errorText(e) })
    }
  }

  return (
    <form className="form-section" onSubmit={save} aria-label="The line in a workflow">
      <h2 className="section-title">The line in a workflow</h2>
      {message && <p className={`message message-flush ${message.ok ? 'message-info' : 'message-error'}`} role="alert">{message.text}</p>}
      <p>A workflow follows the switch when its job has this line. Running Man does not read or edit workflows.</p>
      <pre className="command">{view.workflowLine}</pre>
      <More label="About the list after ||">
        The list after <code>||</code> is that workflow’s own choice of where to run while the switch is off. It is shown here
        naming one host by its label; a workflow may instead name a kind of runner on any host, as each host’s card shows.
      </More>
      <label className="field">
        <span>Variable name</span>
        <input className="input mono" value={name} disabled={!own} onChange={(e) => setName(e.target.value)} />
        <small>
          {own
            ? 'Can be changed only while new jobs go to your own runners. Never create an organization variable of the same name.'
            : 'Switch back to your own runners first: under another name Running Man would no longer see what it left behind.'}
        </small>
      </label>
      <div><button type="submit" className="button button-secondary" disabled={!own || name === view.variableName}>Change name</button></div>
    </form>
  )
}

/** Settings for the cloud switch: destinations, budgets and usage sources. */
export default function CloudSettings({ api = cloudApi, stamp = '' }: { api?: CloudApi; stamp?: string }) {
  const { view, show } = useCloud(api, stamp)
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!view) return null
  const hostedAllowed = !view.destinations.some((destination) => destination.kind === 'github_hosted')

  async function remove(destination: DestinationView) {
    setError(null)
    try {
      show(await api.removeDestination(destination.id))
    } catch (e) {
      setError(errorText(e))
    }
  }

  return (
    <>
      <section className="form-section" aria-label="Cloud destinations">
        <h2 className="section-title">Cloud destinations</h2>
        <More label="What a destination is">
          A destination is a set of runner labels you declare: GitHub-hosted runners, or another provider's. The dashboard switch sends new jobs of {view.repository ?? 'the connected repository'} to one of them, or to your own runners.
        </More>
        <PermissionExplainer access={view.access} variableName={view.variableName} permissions={view.permissions} />
        <CloudLimits variableName={view.variableName} />
        {error && <p className="message message-error message-flush" role="alert">{error}</p>}
        {view.destinations.length === 0 && <p>No destination is defined.</p>}
        <ul aria-label="Defined destinations" className="plain-list">
          {view.destinations.map((destination) => (
            <li key={destination.id}>
              <strong>{destination.name}</strong>{destination.on ? ' (on)' : ''} · {destination.kind === 'github_hosted' ? 'GitHub-hosted' : 'provider'} ·{' '}
              <span className="mono">{destination.labels.join(', ')}</span> · {archText(destination)} ·{' '}
              {destination.rateMicrosPerMinute === null ? 'no rate declared' : `${formatRate(destination.rateMicrosPerMinute)}, declared`} ·{' '}
              {destination.budgetMicros === null ? 'no budget' : `budget ${formatMoney(destination.budgetMicros)}`} · {SOURCE[destination.usageSource]}{' '}
              <span className="inline-actions">
              <button type="button" className="button button-secondary table-action" onClick={() => setEditing(destination.id)}>Edit {destination.name}</button>{' '}
              <button
                type="button"
                className="button button-secondary table-action"
                disabled={destination.on}
                title={destination.on ? 'Switch back to your own runners first.' : undefined}
                onClick={() => remove(destination)}
              >
                Remove {destination.name}
              </button>
              </span>
            </li>
          ))}
        </ul>
        {editing === null && <div><button type="button" className="button button-secondary" onClick={() => setEditing('new')}>Define a destination</button></div>}
      </section>
      {editing !== null && (
        <DestinationForm
          key={editing}
          api={api}
          existing={editing === 'new' ? undefined : view.destinations.find((destination) => destination.id === editing)}
          hostedAllowed={hostedAllowed}
          onCancel={() => setEditing(null)}
          onSaved={(next) => {
            show(next)
            setEditing(null)
          }}
        />
      )}
      <VariableName key={view.variableName} view={view} api={api} onSaved={show} />
      <BudgetForm view={view} api={api} onSaved={show} />
      <UsageSourceForm view={view} api={api} onSaved={show} />
    </>
  )
}
