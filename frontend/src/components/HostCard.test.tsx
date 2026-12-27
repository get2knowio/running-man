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

describe('runner isolation', () => {
  it.each([
    [{ result: 'isolated', observed: 'other network: no answer (timed out)', at: 1 } as const, /runners cannot reach each other · measured/],
    [{ result: 'not_isolated', observed: 'other network: connection refused (the peer answered)', at: 1 } as const, /runners can reach each other · measured/],
    [{ result: 'unknown', observed: 'docker network create: failed', at: 1 } as const, /could not be checked · measured/],
  ])('shows what was measured and what was seen', (isolation, text) => {
    render(<WithState initial={snapshot({ host: { ...snapshot().host!, isolation } })}><HostCard /></WithState>)
    expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.getByText(isolation.observed)).toBeInTheDocument()
  })

  it('says when nothing was measured', () => {
    render(<WithState initial={snapshot({ host: { ...snapshot().host!, isolation: null } })}><HostCard /></WithState>)
    expect(screen.getByText('Runner isolation').nextElementSibling).toHaveTextContent('not measured')
  })
})

describe('what each runner is given', () => {
  const GIB = 1024 ** 3
  const row = () => screen.getByText('Per runner').nextElementSibling!

  it.each([
    [{ cpus: 4, memoryBytes: 8 * GIB, pidsLimit: 4096, hardened: true }, '4 CPUs, 8 GiB, no swap, 4096 processes; hardened: yes'],
    [{ cpus: null, memoryBytes: null, pidsLimit: 4096, hardened: true }, 'no CPU limit, no memory limit, 4096 processes; hardened: yes'],
    [{ cpus: 1, memoryBytes: 512 * 1024 ** 2, pidsLimit: 512, hardened: false }, '1 CPU, 512 MiB, no swap, 512 processes; hardened: no'],
  ])('shows what the Mac reported', (perRunner, text) => {
    show(snapshot({ host: { ...snapshot().host!, perRunner } }))
    expect(row()).toHaveTextContent(text)
  })

  it('says when an older worker did not report it', () => {
    show(snapshot({ host: { ...snapshot().host!, perRunner: null, workerVersion: '0.5.0' } }))
    expect(row()).toHaveTextContent('not reported by the worker (one before 0.5.1 never does)')
  })

  it('says that a worker which does report it cannot read its setting, and starts nothing', () => {
    show(snapshot({ host: { ...snapshot().host!, perRunner: null, workerVersion: '0.5.1' } }))
    expect(row()).toHaveTextContent('not reported: the worker cannot read its own setting, and starts no runner until it can. Run running-man-worker status on the Mac to see why.')
  })

  it('is read-only: it names the commands on the Mac and offers nothing to change', () => {
    show(snapshot({ host: { ...snapshot().host!, perRunner: { cpus: 4, memoryBytes: 8 * GIB, pidsLimit: 4096, hardened: true } } }))
    expect(row()).toHaveTextContent('Set on the Mac with running-man-worker resources and running-man-worker hardening; it cannot be changed here.')
    expect(row().querySelector('input, select, button, textarea')).toBeNull()
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Unpair', 'Revoke'])
  })
})

describe('HostCard', () => {
  it('shows the one-time command and its expiry', async () => {
    vi.mocked(apiFetch).mockResolvedValue({ command: "running-man-worker pair 'rmpair1.abc'", token: 'rmpair1.abc', expiresAt: 0 })
    show(snapshot({ host: null }))
    fireEvent.click(screen.getByRole('button', { name: 'Pair a runner host' }))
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
    await waitFor(() => expect(screen.getByRole('heading', { name: 'No runner host paired' })).toBeInTheDocument())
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

describe('HostCard revocation and checks', () => {
  it('revokes only once the word is typed, and offers it whatever state the Mac is in', async () => {
    vi.mocked(apiFetch).mockResolvedValue(snapshot({ host: null }))
    show(snapshot({ host: { ...snapshot().host!, inContact: false }, runners: [runnerView({ state: 'busy' })] }))
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }))
    const dialog = screen.getByRole('alertdialog')
    expect(dialog).toHaveTextContent('A job is running on rm-build-mac-abc123')
    const confirm = within(dialog).getByRole('button', { name: 'Revoke' })
    expect(confirm).toBeDisabled()
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'REVOKE' } })
    fireEvent.click(confirm)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'No runner host paired' })).toBeInTheDocument())
    expect(apiFetch).toHaveBeenCalledWith('/api/host/revoke', { method: 'POST', body: JSON.stringify({ confirm: true, confirmBusy: true }) })
  })

  it('warns about a version mismatch and shows the last check', () => {
    show(snapshot({
      versions: { server: '0.4.0', worker: '0.3.0', match: false, workerSupported: false },
      host: {
        ...snapshot().host!,
        lastCheck: { pass: false, imageRef: 'img:1', imageId: null, at: 1, reasons: ['The image is not ARM64.'], stale: true },
      },
    }))
    expect(screen.getByText(/too old to be given anything to start/)).toBeInTheDocument()
    expect(screen.getByText(/failed · img:1/)).toHaveTextContent('from before the Mac last came back')
    expect(screen.getByText('The image is not ARM64.')).toBeInTheDocument()
  })
})
