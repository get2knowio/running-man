import { useState } from 'react'
import type { PairingOffer } from '../../../shared/snapshot'
import { formatTime } from './format'
import Modal from './Modal'

export default function PairDialog({ offer, onClose }: { offer: PairingOffer; onClose: () => void }) {
  const [copied, setCopied] = useState(false)

  function copy() {
    navigator.clipboard?.writeText(offer.command).then(() => setCopied(true), () => {})
  }

  return (
    <Modal label="Pair a runner host" wide>
      <p>Runs Linux ARM64 jobs in Docker, not macOS jobs. Needs an Apple Silicon Mac for now.</p>
      <p>
        Run this once in a terminal on that Mac. It works one time and expires at{' '}
        <strong>{formatTime(offer.expiresAt)}</strong>. It will not be shown again.
      </p>
      <pre className="command">{offer.command}</pre>
      <div className="modal-actions">
        <button type="button" className="button button-secondary" onClick={copy}>{copied ? 'Copied' : 'Copy command'}</button>
        <button type="button" className="button button-primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  )
}
