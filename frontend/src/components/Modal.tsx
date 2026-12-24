import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'

interface ModalProps {
  label: string
  role?: 'dialog' | 'alertdialog'
  wide?: boolean
  children: ReactNode
}

/** Rendered in the body: inside a card, its animation and clipping would confine the dialog to that card. */
export default function Modal({ label, role = 'dialog', wide = false, children }: ModalProps) {
  return createPortal(
    <div className="modal-backdrop">
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role={role} aria-modal="true" aria-label={label}>
        <h3>{label}</h3>
        {children}
      </div>
    </div>,
    document.body
  )
}
