import { useState, type FormEvent } from 'react'
import type { DestinationView } from '../../../shared/cloud-view'
import { errorText } from '../api/client'
import type { CloudApi } from '../api/cloud'
import { inputFromMicros, microsFromInput } from './money'

interface Props {
  api: CloudApi
  /** The destination being changed; absent to define a new one. */
  existing?: DestinationView
  /** Whether a GitHub-hosted destination may still be defined (there can be one). */
  hostedAllowed: boolean
  onSaved: (view: unknown) => void
  onCancel: () => void
}

/** Defines or changes a destination. Everything here is what the operator declares; Running Man measures none of it. */
export default function DestinationForm({ api, existing, hostedAllowed, onSaved, onCancel }: Props) {
  const [name, setName] = useState(existing?.name ?? '')
  const [kind, setKind] = useState<DestinationView['kind']>(existing?.kind ?? (hostedAllowed ? 'github_hosted' : 'provider'))
  const [labels, setLabels] = useState(existing?.labels.join(', ') ?? '')
  const [arch, setArch] = useState<DestinationView['declaredArch']>(existing?.declaredArch ?? 'unstated')
  const [rate, setRate] = useState(inputFromMicros(existing?.rateMicrosPerMinute ?? null))
  const [budget, setBudget] = useState(inputFromMicros(existing?.budgetMicros ?? null))
  const [includedKind, setIncludedKind] = useState(existing?.included.kind ?? 'none')
  const [includedValue, setIncludedValue] = useState(
    existing?.included.kind === 'amount' ? inputFromMicros(existing.included.value) : existing?.included.kind === 'minutes' ? String(existing.included.value) : ''
  )
  const [source, setSource] = useState(existing?.usageSource ?? 'none')
  const [url, setUrl] = useState(existing?.usageUrl ?? '')
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)

  async function save(event: FormEvent) {
    event.preventDefault()
    setError(null)
    const amount = (text: string, what: string): number | null | undefined => {
      if (text.trim() === '') return null
      const micros = microsFromInput(text)
      if (micros === null) setError(`${what} must be an amount in dollars, such as 0.008, with at most six decimal places.`)
      return micros === null ? undefined : micros
    }
    const rateMicros = amount(rate, 'The rate')
    if (rateMicros === undefined) return
    const budgetMicros = amount(budget, 'The budget')
    if (budgetMicros === undefined) return
    let included: DestinationView['included'] = { kind: 'none', value: null }
    if (includedKind === 'minutes') {
      if (!/^\d+$/.test(includedValue.trim())) return setError('Included minutes must be a whole number.')
      included = { kind: 'minutes', value: Number(includedValue) }
    } else if (includedKind === 'amount') {
      const value = amount(includedValue, 'The included amount')
      if (value === undefined || value === null) return setError('The included amount must be an amount in dollars.')
      included = { kind: 'amount', value }
    }
    const body = {
      name,
      ...(existing ? {} : { kind }),
      labels: labels.split(/[\s,]+/).filter(Boolean),
      declaredArch: arch,
      rateMicrosPerMinute: rateMicros,
      budgetMicros,
      included,
      ...(kind === 'provider' ? { usageSource: source, usageUrl: source === 'http_json' ? url.trim() : null } : {}),
    }
    setSending(true)
    try {
      onSaved(existing ? await api.updateDestination(existing.id, body) : await api.createDestination(body))
    } catch (e) {
      setError(errorText(e))
      setSending(false)
    }
  }

  return (
    <form className="form-section" onSubmit={save} aria-label={existing ? `Change ${existing.name}` : 'Define a destination'}>
      <h3 className="section-title">{existing ? `Change ${existing.name}` : 'Define a destination'}</h3>
      {error && <p className="message message-error message-flush" role="alert">{error}</p>}
      <label className="field">
        <span>Name</span>
        <input className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
      </label>
      {!existing && (
        <label className="field">
          <span>Kind</span>
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value as DestinationView['kind'])}>
            {hostedAllowed && <option value="github_hosted">GitHub-hosted runners</option>}
            <option value="provider">Another provider's runners</option>
          </select>
          <small>GitHub-hosted spend is read from GitHub's billing for the account. For a provider you choose the source below.</small>
        </label>
      )}
      <label className="field">
        <span>Labels</span>
        <input className="input mono" value={labels} placeholder="ubuntu-24.04-arm" onChange={(e) => setLabels(e.target.value)} />
        <small>Exactly what a job should ask for in runs-on, separated by commas. Running Man writes them to the variable as you enter them and checks none of them.</small>
      </label>
      <label className="field">
        <span>Architecture, as you declare it</span>
        <select className="input" value={arch} onChange={(e) => setArch(e.target.value as DestinationView['declaredArch'])}>
          <option value="unstated">not stated</option>
          <option value="arm64">arm64</option>
          <option value="x64">x64</option>
        </select>
        <small>Declared by you, not measured, and never read from a label. Used only to warn before a change of architecture.</small>
      </label>
      <label className="field">
        <span>Rate in dollars a minute (optional)</span>
        <input className="input mono" value={rate} inputMode="decimal" placeholder="0.008" onChange={(e) => setRate(e.target.value)} />
        <small>Used for estimates only. Without it no money estimate is shown, only minutes.</small>
      </label>
      <label className="field">
        <span>Budget in dollars for a calendar month (optional)</span>
        <input className="input mono" value={budget} inputMode="decimal" onChange={(e) => setBudget(e.target.value)} />
      </label>
      <label className="field">
        <span>Included allowance</span>
        <select className="input" value={includedKind} onChange={(e) => setIncludedKind(e.target.value as typeof includedKind)}>
          <option value="none">none</option>
          <option value="minutes">minutes a month</option>
          <option value="amount">dollars a month</option>
        </select>
      </label>
      {includedKind !== 'none' && (
        <label className="field">
          <span>{includedKind === 'minutes' ? 'Included minutes' : 'Included dollars'}</span>
          <input className="input mono" value={includedValue} inputMode="decimal" onChange={(e) => setIncludedValue(e.target.value)} />
        </label>
      )}
      {kind === 'provider' && (
        <>
          <label className="field">
            <span>Where its usage figures come from</span>
            <select className="input" value={source} onChange={(e) => setSource(e.target.value as typeof source)}>
              <option value="none">nowhere: estimates only</option>
              <option value="manual">entered by hand</option>
              <option value="http_json">a web address that returns them</option>
            </select>
            <small>Running Man never runs a program supplied by a provider.</small>
          </label>
          {source === 'http_json' && (
            <label className="field">
              <span>Usage address</span>
              <input className="input mono" value={url} placeholder="https://" onChange={(e) => setUrl(e.target.value)} />
              <small>An https address under your control that answers in the format described in the cloud runners guide. Changing it removes a stored credential.</small>
            </label>
          )}
        </>
      )}
      <div className="form-footer">
        <button type="button" className="button button-secondary" onClick={onCancel}>Cancel</button>{' '}
        <button type="submit" className="button button-primary" disabled={sending}>{existing ? 'Save destination' : 'Define destination'}</button>
      </div>
    </form>
  )
}
