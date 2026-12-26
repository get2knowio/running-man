import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import HostCard from './HostCard'
import { apiFetch } from '../api/client'
import { capacityView, runnerView, snapshot } from '../test/fixtures'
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

  it.each([
    ['the pool is started', { capacity: capacityView({ enabled: true }) }],
    ['a runner is active', { runners: [runnerView()] }],
    ['a container is not confirmed removed', { runners: [runnerView({ state: 'failed', endedAt: 2 })] }],
  ])('asks to drain first while %s', (_name, overrides) => {
    show(snapshot(overrides))
    const button = screen.getByRole('button', { name: 'Unpair' })
    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription(/drain the pool first/i)
  })

  it('lets a silent Mac be unpaired with a container unconfirmed', () => {
    show(snapshot({ host: { ...snapshot().host!, inContact: false }, runners: [runnerView({ state: 'failed', endedAt: 2 })] }))
    expect(screen.getByRole('button', { name: 'Unpair' })).toBeEnabled()
  })

  it('says how to give up the runners of a Mac that is lost', () => {
    const host = { ...snapshot().host!, inContact: false }
    show(snapshot({ host, capacity: capacityView({ enabled: false }), runners: [runnerView()] }))
    expect(screen.getByRole('button', { name: 'Unpair' })).toHaveAccessibleDescription(/stop each of its runners/i)
    cleanup()
    // While the pool is started, a drain still comes first.
    show(snapshot({ host, capacity: capacityView({ enabled: true }), runners: [runnerView()] }))
    expect(screen.getByRole('button', { name: 'Unpair' })).toHaveAccessibleDescription(/drain the pool first/i)
  })

  it('shows where the architecture was measured, the engine and the local maximum', () => {
    const host = snapshot().host!
    show(snapshot())
    expect(screen.getByText(/measured at pairing/)).toBeInTheDocument()
    expect(screen.getByText(/available · local, linux\/aarch64 · as of/)).toBeInTheDocument()
    cleanup()
    show(
      snapshot({
        host: {
          ...host,
          maxRunnersKnown: false,
          architecture: { value: 'arm64', source: 'runner_verification', verifiedAt: 5 },
          engine: { available: false, observed: 'amd64', reason: 'The engine is not ARM64.', reportedAt: 5 },
        },
      }),
    )
    expect(screen.getByText(/verified by a runner/)).toBeInTheDocument()
    expect(screen.getByText(/unavailable · amd64 · The engine is not ARM64/)).toBeInTheDocument()
    expect(screen.getByText('1 (not reported)')).toBeInTheDocument()
  })
})
