import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import HostCard from './HostCard'
import { apiFetch } from '../api/client'
import { runnerView, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { Snapshot } from '../../../shared/snapshot'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => vi.mocked(apiFetch).mockReset())
afterEach(cleanup)

const show = (value: Snapshot) => render(<WithState initial={value}><HostCard /></WithState>)

describe('HostCard', () => {
  it('shows the one-time command and its expiry', async () => {
    vi.mocked(apiFetch).mockResolvedValue({ command: "running-man-worker pair 'rmpair1.abc'", token: 'rmpair1.abc', expiresAt: 0 })
    show(snapshot({ host: null }))
    fireEvent.click(screen.getByRole('button', { name: 'Pair a Mac' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent("running-man-worker pair 'rmpair1.abc'")
    expect(dialog).toHaveTextContent(/expires at/i)
    // A card clips what is inside it.
    expect(dialog.closest('.card')).toBeNull()
    expect(apiFetch).toHaveBeenCalledWith('/api/pairing', { method: 'POST' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('shows the measured Mac and whether it is in contact', () => {
    show(snapshot())
    expect(screen.getByRole('heading', { name: 'Build Mac' })).toBeInTheDocument()
    expect(screen.getByText(/Apple M2 · Mac14,12 · arm64/)).toBeInTheDocument()
    expect(screen.getByText('in contact')).toBeInTheDocument()
    cleanup()
    show(snapshot({ host: { ...snapshot().host!, inContact: false } }))
    expect(screen.getByText('not in contact')).toBeInTheDocument()
  })

  it('unpairs only after confirmation', async () => {
    vi.mocked(apiFetch).mockResolvedValue(snapshot({ host: null }))
    show(snapshot())
    fireEvent.click(screen.getByRole('button', { name: 'Unpair' }))
    expect(apiFetch).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog').closest('.card')).toBeNull()
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Unpair' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'No Mac paired' })).toBeInTheDocument())
    expect(apiFetch).toHaveBeenCalledWith('/api/host', { method: 'DELETE' })
  })

  it('cannot unpair while a runner is active', () => {
    show(snapshot({ activeRunner: runnerView() }))
    expect(screen.getByRole('button', { name: 'Unpair' })).toBeDisabled()
  })
})
