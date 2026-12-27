import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

interface ModalProps {
  label: string
  role?: 'dialog' | 'alertdialog'
  wide?: boolean
  /** Escape asks for this. Without it, a dialog is left only by one of its own buttons. */
  onClose?: () => void
  children: ReactNode
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'

/**
 * Rendered in the body: inside a card, its animation and clipping would confine the dialog to that card.
 * The keyboard stays in it while it is open: focus moves in when it opens, Tab goes round inside it,
 * and focus returns to where it was when it closes.
 */
export default function Modal({ label, role = 'dialog', wide = false, onClose, children }: ModalProps) {
  const dialog = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const node = dialog.current
    // A field that asked for focus itself keeps it.
    if (node && !node.contains(document.activeElement)) node.focus()
    return () => {
      if (before && document.contains(before)) before.focus()
    }
  }, [])

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && onClose) {
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key !== 'Tab' || !dialog.current) return
    const stops = [...dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE)]
    if (stops.length === 0) {
      event.preventDefault()
      return
    }
    const first = stops[0]!
    const last = stops[stops.length - 1]!
    const at = document.activeElement
    if (event.shiftKey && (at === first || at === dialog.current)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && at === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return createPortal(
    <div className="modal-backdrop">
      <div ref={dialog} className={`modal ${wide ? 'modal-wide' : ''}`} role={role} aria-modal="true" aria-label={label} tabIndex={-1} onKeyDown={onKeyDown}>
        <h3>{label}</h3>
        {children}
      </div>
    </div>,
    document.body
  )
}
