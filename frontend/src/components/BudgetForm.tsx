import { useState, type FormEvent } from 'react'
import type { CloudView } from '../../../shared/cloud-view'
import { errorText } from '../api/client'
import type { CloudApi } from '../api/cloud'
import { formatRate, inputFromMicros, microsFromInput } from './money'

interface Props {
  view: CloudView
  api: CloudApi
  onSaved: (view: unknown) => void
}

/** The total budget, the thresholds that warn, what happens when a budget is reached, and what own-runner minutes are valued at. */
export default function BudgetForm({ view, api, onSaved }: Props) {
  const [total, setTotal] = useState(inputFromMicros(view.budget.totalMicros))
  const [thresholds, setThresholds] = useState(view.budget.thresholds.join(', '))
  const [action, setAction] = useState(view.budget.action)
  const [comparison, setComparison] = useState(view.budget.comparisonDestinationId)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  async function save(event: FormEvent) {
    event.preventDefault()
    setMessage(null)
    const totalMicros = total.trim() === '' ? null : microsFromInput(total)
    if (total.trim() !== '' && totalMicros === null) return setMessage({ ok: false, text: 'The total budget must be an amount in dollars.' })
    const list = thresholds.split(/[\s,]+/).filter(Boolean).map(Number)
    if (list.some((value) => !Number.isInteger(value))) return setMessage({ ok: false, text: 'Thresholds are whole percentages, such as 50, 80, 100.' })
    try {
      onSaved(await api.setBudget({ totalMicros, thresholds: list, action, comparisonDestinationId: comparison }))
      setMessage({ ok: true, text: 'Budget saved.' })
    } catch (e) {
      setMessage({ ok: false, text: errorText(e) })
    }
  }

  return (
    <form className="form-section" onSubmit={save} aria-label="Budgets">
      <h2 className="section-title">Budgets</h2>
      {message && <p className={`message message-flush ${message.ok ? 'message-info' : 'message-error'}`} role="alert">{message.text}</p>}
      <label className="field">
        <span>Total budget in dollars for a calendar month (optional)</span>
        <input className="input mono" value={total} inputMode="decimal" onChange={(e) => setTotal(e.target.value)} />
        <small>Across every destination. Each destination can also have its own, set with the destination.</small>
      </label>
      <label className="field">
        <span>Warn at these percentages</span>
        <input className="input mono" value={thresholds} onChange={(e) => setThresholds(e.target.value)} />
      </label>
      <fieldset className="field">
        <legend>When a budget is reached</legend>
        <label className="check">
          <input type="radio" name="budget-action" checked={action === 'warn'} onChange={() => setAction('warn')} /> warn only
        </label>
        <label className="check">
          <input type="radio" name="budget-action" checked={action === 'switch_back'} onChange={() => setAction('switch_back')} /> warn, and switch new jobs back to own runners
        </label>
        <small>
          Not a cap. Sources report with a delay, so the action acts as of the last reading; jobs already queued or running are not stopped; it acts once per budget and month, and only for the total or for the destination that is on.
        </small>
      </fieldset>
      <fieldset className="field">
        <legend>Value own-runner minutes at the rate of</legend>
        <label className="check">
          <input type="radio" name="comparison" checked={comparison === null} onChange={() => setComparison(null)} /> nothing: show minutes only
        </label>
        {view.destinations.map((destination) => (
          <label key={destination.id} className="check">
            <input type="radio" name="comparison" checked={comparison === destination.id} onChange={() => setComparison(destination.id)} /> {destination.name}
            {destination.rateMicrosPerMinute === null ? ' (no rate declared)' : ` (${formatRate(destination.rateMicrosPerMinute)}, declared by you)`}
          </label>
        ))}
        <small>The saving shown on the Spend page is an estimate: observed minutes times this declared rate.</small>
      </fieldset>
      <div><button type="submit" className="button button-primary">Save budgets</button></div>
    </form>
  )
}
