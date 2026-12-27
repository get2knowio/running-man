import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import Modal from './Modal'

afterEach(cleanup)

function Page({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open</button>
      <button type="button">Behind</button>
      {open && (
        <Modal label="Choose" onClose={onClose ? () => { onClose(); setOpen(false) } : undefined}>
          <button type="button">First</button>
          <button type="button" disabled>Not now</button>
          <button type="button" onClick={() => setOpen(false)}>Last</button>
        </Modal>
      )}
    </>
  )
}

describe('a dialog and the keyboard', () => {
  it('takes focus when it opens and gives it back to where it was when it closes', () => {
    render(<Page />)
    const opener = screen.getByRole('button', { name: 'Open' })
    opener.focus()
    fireEvent.click(opener)
    const dialog = screen.getByRole('dialog', { name: 'Choose' })
    expect(dialog.contains(document.activeElement)).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Last' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('keeps Tab inside: after the last control comes the first, and before the first the last; a disabled one is no stop', () => {
    render(<Page />)
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    const dialog = screen.getByRole('dialog')
    const first = screen.getByRole('button', { name: 'First' })
    const last = screen.getByRole('button', { name: 'Last' })
    last.focus()
    expect(fireEvent.keyDown(last, { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(first)
    expect(fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })).toBe(false)
    expect(document.activeElement).toBe(last)
    // From the dialog itself, where focus is when it opens, backwards is the last control too.
    dialog.focus()
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
    // In between, the browser's own order is left alone.
    first.focus()
    expect(fireEvent.keyDown(first, { key: 'Tab' })).toBe(true)
  })

  it('Escape closes a dialog that can be closed, and does nothing to one that must be answered', () => {
    const closed = vi.fn()
    render(<Page onClose={closed} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    fireEvent.keyDown(screen.getByRole('button', { name: 'First' }), { key: 'Escape' })
    expect(closed).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
    cleanup()

    render(<Page />)
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    fireEvent.keyDown(screen.getByRole('button', { name: 'First' }), { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})
