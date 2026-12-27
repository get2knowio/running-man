import { useState, type FormEvent } from 'react'
import { SWITCH_BACK_DEFAULT_MINUTES, type Confirmation } from '../../../shared/cloud'
import type { CloudView, DestinationView } from '../../../shared/cloud-view'
import { ApiError, errorText } from '../api/client'
import type { CloudApi, SwitchBackChoice } from '../api/cloud'
import { archText } from './cloudText'
import Modal from './Modal'
import { ARCH } from './money'

interface Props {
  view: CloudView
  target: 'own' | DestinationView
  api: CloudApi
  /** The request was made: the view after it. */
  onDone: (view: unknown) => void
  /** Refused because GitHub holds something else than was shown: the view as it now is. The dialog stays to say so. */
  onStateChanged?: (view: unknown) => void
  onCancel: () => void
}

const CHOICES: Array<[string, number | null]> = [
  ['after 1 hour', 60],
  ['after 4 hours', 240],
  ['after 8 hours', 480],
  ['after 24 hours', 1440],
  ['after 7 days', 10_080],
  ['never: stay until I switch back', null],
]

function confirmationText(needed: Confirmation, target: 'own' | DestinationView): string {
  switch (needed.code) {
    case 'architecture_changes':
      return `The architecture changes: from ${needed.from.arch} (${needed.from.basis === 'measured' ? (needed.from.archs ? 'measured on your hosts, which differ' : 'measured on your hosts') : 'declared by you, not measured'}) to ${ARCH[needed.to.arch]} (declared by you, not measured). A job built for one may fail on the other.`
    case 'architecture_unstated':
      return `No architecture is declared for ${target === 'own' ? 'the target' : target.name}. Running Man cannot say whether jobs will run on the architecture they expect.`
    case 'replaces_unrecognised':
      return `This replaces a value Running Man did not put there: ${needed.value}`
    case 'over_budget':
      return 'A budget was reached this period and new jobs were switched back. Turning this on again spends beyond it; it will not be switched back a second time this period.'
  }
}

/** Confirms a change of where new jobs go, with the switch-back time and whatever the server says must be confirmed. */
export default function SwitchDialog({ view, target, api, onDone, onStateChanged, onCancel }: Props) {
  const [minutes, setMinutes] = useState<number | null>(SWITCH_BACK_DEFAULT_MINUTES)
  const [needed, setNeeded] = useState<Confirmation[]>([])
  const [agreed, setAgreed] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [changed, setChanged] = useState(false)
  const toOwn = target === 'own'
  const name = toOwn ? 'own runners' : target.name

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    setSending(true)
    const switchBack: SwitchBackChoice = minutes === null ? null : { afterMinutes: minutes }
    try {
      onDone(
        await api.switchTo({
          target: toOwn ? 'own' : target.id,
          shownReadingAt: view.state.readingAt,
          ...(toOwn ? {} : { switchBack }),
          confirm: agreed,
        })
      )
      return
    } catch (e) {
      if (e instanceof ApiError && e.code === 'confirmation_required' && Array.isArray(e.body.details)) {
        setNeeded(e.body.details as Confirmation[])
      } else if (e instanceof ApiError && e.code === 'state_changed') {
        // What was shown is no longer what GitHub holds: show what it holds now, and change nothing.
        setChanged(true)
        if (e.body.view) onStateChanged?.(e.body.view)
        return
      } else setError(errorText(e))
    }
    setSending(false)
  }

  if (changed) {
    return (
      <Modal label="Nothing was changed" role="alertdialog">
        <p>GitHub now holds something other than what you were shown. The dashboard shows it as it is now; decide again from there.</p>
        <div className="modal-actions">
          <button type="button" className="button button-secondary" onClick={onCancel}>Close</button>
        </div>
      </Modal>
    )
  }

  const missing = needed.filter((item) => !agreed.includes(item.code))
  return (
    <Modal label={toOwn ? 'Switch back to own runners' : `Send new jobs to ${name}`} role="alertdialog">
      <form onSubmit={submit}>
        {error && <p className="message message-error message-flush" role="alert">{error}</p>}
        {toOwn ? (
          <p>
            Running Man removes the variable <code>{view.variableName}</code>. Jobs queued afterwards use the workflow's own fallback: your own runners.
          </p>
        ) : (
          <>
            <p>
              Running Man sets the variable <code>{view.variableName}</code> to <code>{JSON.stringify(target.labels)}</code>. Jobs queued afterwards ask for those labels.
            </p>
            <p>Architecture of {name}: {archText(target)}.</p>
          </>
        )}
        <p>Jobs already queued or running are not moved. This is routing, not a security boundary.</p>
        {!toOwn && (
          <label className="field">
            <span>Switch back to own runners</span>
            <select className="input" value={minutes ?? 'never'} onChange={(e) => setMinutes(e.target.value === 'never' ? null : Number(e.target.value))}>
              {CHOICES.map(([label, value]) => <option key={label} value={value ?? 'never'}>{label}</option>)}
            </select>
            <small>At that time Running Man removes the variable, if it can reach GitHub and may still change it.</small>
          </label>
        )}
        {needed.map((item) => (
          <label key={item.code} className="message message-warning message-flush check">
            <input
              type="checkbox"
              checked={agreed.includes(item.code)}
              onChange={(e) => setAgreed((list) => (e.target.checked ? [...list, item.code] : list.filter((code) => code !== item.code)))}
            />{' '}
            {confirmationText(item, target)}
          </label>
        ))}
        <div className="modal-actions">
          <button type="button" className="button button-secondary" onClick={onCancel}>Cancel</button>
          <button type="submit" className={`button ${toOwn ? 'button-primary' : 'button-warning'}`} disabled={sending || missing.length > 0}>
            {needed.length > 0 ? 'Confirm and change' : toOwn ? 'Switch back' : `Send new jobs to ${name}`}
          </button>
        </div>
      </form>
    </Modal>
  )
}
