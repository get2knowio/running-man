import { useEffect, useState, type FormEvent } from 'react'
import type { PairingOffer } from '../../../shared/snapshot'
import { apiFetch, errorText } from '../api/client'
import { useAppState } from '../context/appStateStore'
import { formatTime } from './format'
import Modal from './Modal'
import More from './More'

/**
 * Pairing one more host: its name, its label and any extra labels first, then the command to run on it once.
 * Available whether or not a host is already paired; the dialog closes itself when the new host appears.
 */
export default function PairDialog({ onClose }: { onClose: () => void }) {
  const { snapshot } = useAppState()
  const [name, setName] = useState('')
  const [label, setLabel] = useState('')
  const [extra, setExtra] = useState('')
  const [offer, setOffer] = useState<PairingOffer | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [copied, setCopied] = useState(false)
  // How many hosts there were when the command was issued: one more means it was redeemed.
  const [before, setBefore] = useState<number | null>(null)
  const count = snapshot?.hosts.length ?? 0
  // A redeemed command must not stay on screen.
  const redeemed = offer !== null && before !== null && count > before
  useEffect(() => {
    if (redeemed) onClose()
  }, [redeemed, onClose])
  if (redeemed) return null
  const first = count === 0

  async function ask(event: FormEvent) {
    event.preventDefault()
    setError(null)
    setSending(true)
    try {
      // Extra labels as on a host's card: separated by spaces or commas, in the order given.
      const extraLabels = extra.split(/[\s,]+/).filter(Boolean)
      const body = { ...(name.trim() ? { name: name.trim() } : {}), ...(label.trim() ? { deploymentLabel: label.trim() } : {}), ...(extraLabels.length ? { extraLabels } : {}) }
      setBefore(count)
      setOffer(await apiFetch<PairingOffer>('/api/pairing', { method: 'POST', body: JSON.stringify(body) }))
    } catch (e) {
      setError(errorText(e))
    }
    setSending(false)
  }

  function copy() {
    navigator.clipboard?.writeText(offer!.command).then(() => setCopied(true), () => {})
  }

  if (!offer) {
    return (
      <Modal label="Pair a runner host" wide>
        <p>Linux runners in a container, ARM64 or x64, on a machine of that same architecture. No macOS jobs.</p>
        {error && <p className="message message-error message-flush" role="alert">{error}</p>}
        <form onSubmit={ask}>
          <div className="field-grid">
            <label className="field">
              <span>Name</span>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="the machine’s own name" maxLength={64} />
              <small>Leave empty to use the name the machine gives itself.</small>
            </label>
            <label className="field">
              <span>Label</span>
              <input
                className="input"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={first ? snapshot?.settings.defaultDeploymentLabel : 'the next free running-man-<n>'}
                maxLength={64}
              />
              <small>
                A workflow names it to run on this host. Leave empty
                for {first ? <code>{snapshot?.settings.defaultDeploymentLabel}</code> : 'the next free one'}.
              </small>
            </label>
            <label className="field field-wide">
              <span>Extra labels</span>
              <input className="input" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="none" />
              <small>Optional. Up to 8, separated by spaces. Several hosts may share one.</small>
            </label>
          </div>
          <More label="About the machine, names and labels">
            <p>
              The host reports what it can run, measured on the machine: Linux runners in a container, ARM64 or x64, on a machine
              of that same architecture. A Mac needs Apple Silicon.
            </p>
            <p>The name is what this host is called here. Nothing is decided from a name.</p>
            <p>Every runner on this host carries the label, and no other host’s does.</p>
            <p>
              Unlike the label, several hosts may have the same extra label: a job that
              asks for it runs on whichever of them has an idle runner. Set here, the host carries them from its first runner on;
              later they can be changed on its card only while it is drained.
            </p>
          </More>
          <div className="modal-actions">
            <button type="button" className="button button-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="button button-primary" disabled={sending}>Show the pairing command</button>
          </div>
        </form>
      </Modal>
    )
  }

  return (
    <Modal label="Pair a runner host" wide>
      <p>
        Run this once in a terminal on that machine. It works one time and expires at{' '}
        <strong>{formatTime(offer.expiresAt)}</strong>. It will not be shown again.
      </p>
      <pre className="command">{offer.command}</pre>
      <dl className="facts facts-mono">
        <div><dt>Name</dt><dd>{offer.name ?? 'the machine’s own name'}</dd></div>
        <div><dt>Label</dt><dd>{offer.deploymentLabel}</dd></div>
        <div><dt>Extra labels</dt><dd>{offer.extraLabels.length > 0 ? offer.extraLabels.join(', ') : 'none'}</dd></div>
      </dl>
      <p>Asking for another command makes this one stop working.</p>
      <div className="modal-actions">
        <button type="button" className="button button-secondary" onClick={copy}>{copied ? 'Copied' : 'Copy command'}</button>
        <button type="button" className="button button-primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  )
}
