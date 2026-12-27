import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import HostList from './HostList'
import { ApiError, apiFetch } from '../api/client'
import { AppStateContext } from '../context/appStateStore'
import { hostView, linuxHost, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { Snapshot } from '../../../shared/snapshot'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => {
  vi.mocked(apiFetch).mockReset()
})
afterEach(cleanup)

const OFFER = { command: "running-man-worker pair 'rmpair1.abc'", token: 'rmpair1.abc', expiresAt: 0, name: null, deploymentLabel: 'running-man-mac' }
const show = (value: Snapshot) => render(<WithState initial={value}><HostList /></WithState>)

describe('the empty pool', () => {
  it('says that nothing has registered yet, how a machine registers, and offers the pairing', () => {
    show(snapshot({ hosts: [] }))
    expect(screen.getByRole('heading', { name: 'Nothing has registered yet' })).toBeInTheDocument()
    expect(screen.getByText(/A machine registers when you pair it/)).toHaveTextContent('Nothing can register by itself.')
    expect(screen.getByText(/It does not run macOS jobs/)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Pair a runner host' })).toHaveLength(1)
    // No host card, and nothing that says there is exactly one host to pair.
    expect(screen.queryByRole('button', { name: 'Unpair' })).not.toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/your Mac|Pair one runner host/)
  })
})

describe('pairing', () => {
  it('asks for a name and a label with the server’s defaults, then shows the one-time command and its expiry', async () => {
    vi.mocked(apiFetch).mockResolvedValue(OFFER)
    show(snapshot({ hosts: [] }))
    fireEvent.click(screen.getByRole('button', { name: 'Pair a runner host' }))
    const dialog = await screen.findByRole('dialog', { name: 'Pair a runner host' })
    // A card clips what is inside it.
    expect(dialog.closest('.card')).toBeNull()
    expect(within(dialog).getByLabelText(/^Label/)).toHaveAttribute('placeholder', 'running-man-mac')
    expect(dialog).toHaveTextContent('No macOS jobs.')
    expect(apiFetch).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show the pairing command' }))
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent("running-man-worker pair 'rmpair1.abc'"))
    // Nothing typed: nothing is asked for, and the server chooses.
    expect(apiFetch).toHaveBeenCalledWith('/api/pairing', { method: 'POST', body: '{}' })
    expect(screen.getByRole('dialog')).toHaveTextContent(/expires at/i)
    expect(within(screen.getByRole('dialog')).getByText('Name').nextElementSibling).toHaveTextContent('the machine’s own name')
    expect(within(screen.getByRole('dialog')).getByText('Label').nextElementSibling).toHaveTextContent('running-man-mac')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('is offered while hosts are paired, and sends the name and label that were typed', async () => {
    vi.mocked(apiFetch).mockResolvedValue({ ...OFFER, name: 'rack-01', deploymentLabel: 'rack' })
    show(snapshot({ hosts: [hostView()] }))
    fireEvent.click(screen.getByRole('button', { name: 'Pair a runner host' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText(/^Label/)).toHaveAttribute('placeholder', 'the next free running-man-<n>')
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: ' rack-01 ' } })
    fireEvent.change(within(dialog).getByLabelText(/^Label/), { target: { value: 'rack' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show the pairing command' }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/pairing', { method: 'POST', body: JSON.stringify({ name: 'rack-01', deploymentLabel: 'rack' }) }))
    expect(await screen.findByText('rack')).toBeInTheDocument()
  })

  it('shows the server’s refusal of a name or label and keeps what was typed', async () => {
    vi.mocked(apiFetch).mockRejectedValue(new ApiError(409, 'label_taken', 'Build Mac already has the label running-man-mac.'))
    show(snapshot({ hosts: [hostView()] }))
    fireEvent.click(screen.getByRole('button', { name: 'Pair a runner host' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(/^Label/), { target: { value: 'running-man-mac' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show the pairing command' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Build Mac already has the label running-man-mac.')
    expect(within(dialog).getByLabelText(/^Label/)).toHaveValue('running-man-mac')
    expect(dialog).not.toHaveTextContent('running-man-worker pair')
  })

  it('closes itself when the new host appears, so that a redeemed command does not stay on screen', async () => {
    vi.mocked(apiFetch).mockResolvedValue(OFFER)
    let apply: (next: Snapshot) => void = () => {}
    function Live() {
      const [value, set] = useState<Snapshot>(snapshot({ hosts: [hostView()] }))
      apply = set
      return (
        <MemoryRouter>
          <AppStateContext.Provider value={{ snapshot: value, connectionError: null, apply: set }}><HostList /></AppStateContext.Provider>
        </MemoryRouter>
      )
    }
    render(<Live />)
    fireEvent.click(screen.getByRole('button', { name: 'Pair a runner host' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Show the pairing command' }))
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('running-man-worker pair'))
    // An update that adds no host leaves it open.
    act(() => apply(snapshot({ hosts: [hostView({ lastSeenAt: 2 })] })))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    act(() => apply(snapshot({ hosts: [hostView(), linuxHost()] })))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('heading', { name: '2 hosts registered' })).toBeInTheDocument()
  })

  it('is refused at the ceiling, with a warning that says what to do', () => {
    show(snapshot({ hosts: [hostView()], pool: { hosts: 16, hostCeiling: 16, runners: { wanted: 0, idle: 0, busy: 0 } } }))
    expect(screen.getByRole('button', { name: 'Pair a runner host' })).toBeDisabled()
    const warning = screen.getByText(/at most 16 hosts/)
    expect(warning).toHaveClass('message-warning')
    expect(screen.getByRole('button', { name: 'Pair a runner host' })).toHaveAccessibleDescription(/Unpair or revoke one/)
  })
})
