import { useState, type FormEvent } from 'react'
import type { Snapshot } from '../../../shared/snapshot'
import { ApiError, apiFetch, errorText } from '../api/client'
import { useAppState } from '../context/appStateStore'
import Modal from './Modal'

const WORD = 'REVOKE'

export default function RevokeDialog({ busy, onClose }: { busy: string[]; onClose: () => void }) {
  const { apply } = useAppState()
  const [typed, setTyped] = useState('')
  /** The server may know of a job this page does not. */
  const [alsoBusy, setAlsoBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const running = busy.length > 0 || alsoBusy

  async function revoke(event: FormEvent) {
    event.preventDefault()
    setError(null)
    setSending(true)
    try {
      apply(await apiFetch<Snapshot>('/api/host/revoke', { method: 'POST', body: JSON.stringify({ confirm: true, confirmBusy: running }) }))
      onClose()
      return
    } catch (e) {
      if (e instanceof ApiError && e.code === 'confirm_busy_required') setAlsoBusy(true)
      setError(errorText(e))
    }
    setSending(false)
  }

  return (
    <Modal label="Revoke this Mac?" role="alertdialog">
      <p>
        Its credential stops working at once, the pool is stopped and its idle runners are withdrawn from GitHub. Its
        containers stay until someone removes them on the Mac. This cannot be undone.
      </p>
      {running && (
        <p className="message message-warning message-flush">
          A job is running{busy.length > 0 ? ` on ${busy.join(', ')}` : ''}. Revoking interrupts it.
        </p>
      )}
      {error && <p className="message message-error message-flush" role="alert">{error}</p>}
      <form onSubmit={revoke}>
        <label className="field">
          <span>Type {WORD} to confirm</span>
          <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </label>
        <div className="modal-actions">
          <button type="button" className="button button-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="button button-danger" disabled={typed !== WORD || sending}>Revoke</button>
        </div>
      </form>
    </Modal>
  )
}
