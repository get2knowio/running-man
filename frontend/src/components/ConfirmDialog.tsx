import Modal from './Modal'

interface ConfirmDialogProps {
  title: string
  body: string
  confirmLabel: string
  onConfirm: () => void
  onCancel: () => void
}

export default function ConfirmDialog({ title, body, confirmLabel, onConfirm, onCancel }: ConfirmDialogProps) {
  return (
    <Modal label={title} role="alertdialog">
      <p>{body}</p>
      <div className="modal-actions">
        <button type="button" className="button button-secondary" onClick={onCancel}>Cancel</button>
        <button type="button" className="button button-danger" onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </Modal>
  )
}
