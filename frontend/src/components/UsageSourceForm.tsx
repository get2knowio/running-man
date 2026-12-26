import { useState, type FormEvent } from 'react'
import type { CloudView, DestinationView } from '../../../shared/cloud-view'
import { ApiError, errorText } from '../api/client'
import type { CloudApi } from '../api/cloud'
import { formatTime } from './format'
import { microsFromInput } from './money'

interface Props {
  view: CloudView
  api: CloudApi
  onSaved: (view: unknown) => void
}

type Message = { ok: boolean; text: string } | null

/** A credential for a destination's usage address: write-only. It is tried once before it is kept. */
function CredentialForm({ destination, api, onSaved }: { destination: DestinationView; api: CloudApi; onSaved: (view: unknown) => void }) {
  const [credential, setCredential] = useState('')
  const [message, setMessage] = useState<Message>(null)

  async function run(request: () => Promise<unknown>, done: string) {
    setMessage(null)
    try {
      onSaved(await request())
      setCredential('')
      setMessage({ ok: true, text: done })
    } catch (e) {
      setMessage({ ok: false, text: errorText(e) })
    }
  }

  return (
    <form
      className="form-section"
      aria-label={`Credential for ${destination.name}`}
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        run(() => api.saveCredential(destination.id, credential), 'Credential stored. It was tried once and the address answered.')
      }}
    >
      <h3 className="section-title">{destination.name}: usage address</h3>
      {message && <p className={`message message-flush ${message.ok ? 'message-info' : 'message-error'}`} role="alert">{message.text}</p>}
      <p className="mono">{destination.usageUrl}</p>
      <p>
        {destination.credential.configured
          ? `A credential is stored${destination.credential.savedBy ? `, saved by ${destination.credential.savedBy}` : ''}${destination.credential.savedAt ? ` on ${formatTime(destination.credential.savedAt)}` : ''}. It is never shown again.`
          : 'No credential is stored: the address is asked without one.'}
      </p>
      <label className="field">
        <span>{destination.credential.configured ? 'Replace the credential' : 'Credential (optional)'}</span>
        <input className="input mono" type="password" autoComplete="off" value={credential} onChange={(e) => setCredential(e.target.value)} />
        <small>Sent as a bearer token to that address only. Encrypted on this server, never returned by it, never logged. Use one that can only read.</small>
      </label>
      <div>
        <button type="submit" className="button button-primary" disabled={credential.trim() === ''}>Try and store credential</button>{' '}
        {destination.credential.configured && (
          <button type="button" className="button button-secondary" onClick={() => run(() => api.removeCredential(destination.id), 'Credential removed.')}>Remove credential</button>
        )}
      </div>
    </form>
  )
}

/** Figures entered by hand for a destination, with the time they applied to. */
function ReadingForm({ destination, api, onSaved }: { destination: DestinationView; api: CloudApi; onSaved: (view: unknown) => void }) {
  const [minutes, setMinutes] = useState('')
  const [value, setValue] = useState('')
  const [billed, setBilled] = useState('')
  const [message, setMessage] = useState<Message>(null)

  async function save(event: FormEvent) {
    event.preventDefault()
    setMessage(null)
    const valueMicros = microsFromInput(value)
    const billedMicros = billed.trim() === '' ? null : microsFromInput(billed)
    if (!/^\d+$/.test(minutes.trim()) || valueMicros === null || (billed.trim() !== '' && billedMicros === null)) {
      return setMessage({ ok: false, text: 'Enter whole minutes and amounts in dollars.' })
    }
    try {
      onSaved(await api.enterReading(destination.id, { minutes: Number(minutes), valueMicros, billedMicros }))
      setMessage({ ok: true, text: 'Figures entered, as of now. They are shown as entered by hand.' })
    } catch (e) {
      setMessage({ ok: false, text: errorText(e) })
    }
  }

  return (
    <form className="form-section" onSubmit={save} aria-label={`Figures for ${destination.name}`}>
      <h3 className="section-title">{destination.name}: figures entered by hand</h3>
      {message && <p className={`message message-flush ${message.ok ? 'message-info' : 'message-error'}`} role="alert">{message.text}</p>}
      <p>The totals for this calendar month so far, as the provider shows them to you now.</p>
      <label className="field"><span>Minutes this month</span><input className="input mono" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} /></label>
      <label className="field"><span>Value in dollars this month</span><input className="input mono" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} /></label>
      <label className="field"><span>Of which billed, in dollars (optional)</span><input className="input mono" inputMode="decimal" value={billed} onChange={(e) => setBilled(e.target.value)} /></label>
      <div><button type="submit" className="button button-primary">Enter figures</button></div>
    </form>
  )
}

/** How GitHub's own figures are read, and the sources of each provider destination. Nothing stored here is ever shown again. */
export default function UsageSourceForm({ view, api, onSaved }: Props) {
  const usage = view.githubUsage
  const [via, setVia] = useState(usage.via)
  const [token, setToken] = useState('')
  const [excluded, setExcluded] = useState(usage.excludedSkus.join(', '))
  const [broad, setBroad] = useState<string | null>(null)
  const [message, setMessage] = useState<Message>(null)
  const personal = usage.accountType !== 'Organization'

  async function save(event: FormEvent, confirmBroadToken = false) {
    event.preventDefault()
    setMessage(null)
    try {
      onSaved(
        await api.setGithubUsage({
          via,
          ...(via === 'token' && token.trim() !== '' ? { token } : {}),
          excludedSkus: excluded.split(',').map((name) => name.trim()).filter(Boolean),
          ...(confirmBroadToken ? { confirmBroadToken: true } : {}),
        })
      )
      setToken('')
      setBroad(null)
      setMessage({ ok: true, text: via === 'none' ? 'GitHub is not asked for figures.' : 'Stored. GitHub answered one trial reading.' })
    } catch (e) {
      if (e instanceof ApiError && e.code === 'confirmation_required') setBroad(String(e.body.scopes ?? 'more than reading'))
      else setMessage({ ok: false, text: errorText(e) })
    }
  }

  return (
    <>
      <form className="form-section" onSubmit={save} aria-label="GitHub's figures">
        <h2 className="section-title">Usage sources</h2>
        {message && <p className={`message message-flush ${message.ok ? 'message-info' : 'message-error'}`} role="alert">{message.text}</p>}
        <p>
          GitHub's billing figures are for the whole account {usage.account ? <strong>{usage.account}</strong> : 'that owns the connected repository'}, not only the connected repository. They are used for the GitHub-hosted destination.
        </p>
        <fieldset className="field">
          <legend>Read GitHub's figures</legend>
          <label className="check">
            <input type="radio" name="github-usage" checked={via === 'none'} onChange={() => setVia('none')} /> not at all: estimates only
          </label>
          <label className="check">
            <input type="radio" name="github-usage" checked={via === 'installation'} disabled={personal} onChange={() => setVia('installation')} /> through the GitHub App
          </label>
          <small>
            {personal
              ? 'Not available: GitHub gives an App billing figures for an organization only, and this account is not known to be one. Supply a read-only token instead.'
              : 'Opt-in. Needs the optional organization permission "Administration: Read-only", which also lets the App read other organization settings. It is not in the App by default: the App\'s owner adds it and the organization approves it, as described under GitHub App installations. Running Man uses it only to read billing usage.'}
          </small>
          <label className="check">
            <input type="radio" name="github-usage" checked={via === 'token'} onChange={() => setVia('token')} /> with a read-only token you supply
          </label>
        </fieldset>
        {via === 'token' && (
          <label className="field">
            <span>{usage.tokenConfigured ? 'Replace the token' : 'Token'}</span>
            <input className="input mono" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
            <small>
              {usage.tokenConfigured
                ? `A token is stored${usage.tokenSavedBy ? `, saved by ${usage.tokenSavedBy}` : ''}${usage.tokenSavedAt ? ` on ${formatTime(usage.tokenSavedAt)}` : ''}; it is never shown again. `
                : ''}
              Encrypted on this server, never returned by it, never logged. Tried once before it is kept.
              {usage.tokenConfigured && ` GitHub reports it may: ${usage.tokenScopes === null ? 'not stated by GitHub' : usage.tokenScopes === '' ? 'nothing beyond what a fine-grained token was given' : usage.tokenScopes}.`}
            </small>
          </label>
        )}
        {broad !== null && (
          <div className="message message-warning message-flush" role="alert">
            GitHub reports that this token can do more than read ({broad}). A read-only token is enough, and safer to store.
            <div><button type="button" className="button button-warning" onClick={(event) => save(event, true)}>Store this token anyway</button></div>
          </div>
        )}
        <label className="field">
          <span>Categories not to count (optional)</span>
          <input className="input" value={excluded} onChange={(e) => setExcluded(e.target.value)} />
          <small>Names as GitHub reports them, separated by commas, for runner kinds this switch never uses. They stay listed, marked as not counted.</small>
        </label>
        <div><button type="submit" className="button button-primary">Save usage source</button></div>
      </form>
      {view.destinations.filter((destination) => destination.usageSource === 'http_json').map((destination) => (
        <CredentialForm key={destination.id} destination={destination} api={api} onSaved={onSaved} />
      ))}
      {view.destinations.filter((destination) => destination.usageSource === 'manual').map((destination) => (
        <ReadingForm key={destination.id} destination={destination} api={api} onSaved={onSaved} />
      ))}
    </>
  )
}
