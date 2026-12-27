import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import HostList from './HostList'
import { apiFetch } from '../api/client'
import { capacityView, hostView, offeringView, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { Snapshot } from '../../../shared/snapshot'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => {
  vi.mocked(apiFetch).mockReset()
})
afterEach(cleanup)

/** Offering rows as the dashboard shows them: inside the card of their host. */
const show = (value: Snapshot) => render(<WithState initial={value}><HostList /></WithState>)
const card = (name: string) => screen.getByRole('heading', { name, level: 2 }).closest('section') as HTMLElement

describe('offerings on a host', () => {
  it('shows an offering this release does not know as not supported, with nothing to start', () => {
    const tart = offeringView({ offering: 'macos/arm64/tart-vm', os: 'macos', method: 'tart-vm', labels: [], known: false, capacity: null })
    show(snapshot({ hosts: [hostView({ offerings: [offeringView(), tart] })] }))
    const row = screen.getByRole('region', { name: 'macOS ARM64 in a virtual machine on Build Mac' })
    expect(row).toHaveTextContent('not supported by this release')
    expect(row).toHaveTextContent('nothing is started for it')
    expect(within(row).queryByRole('button')).not.toBeInTheDocument()
    // One known offering: no host-wide drain beside the offering's own.
    expect(screen.queryByRole('button', { name: 'Drain this host' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Start' })).toHaveLength(1)
  })

  it('says since when an offering is no longer offered, keeps what was set, and offers no Start', () => {
    const withdrawn = offeringView({ withdrawnAt: 5, capacity: capacityView({ enabled: false, everEnabled: true, target: 2, localMax: 2 }) })
    show(snapshot({ hosts: [hostView({ offerings: [withdrawn] })] }))
    expect(screen.getByText(/No longer offered since/)).toHaveTextContent('What you set here is kept for when it is offered again.')
    expect(screen.getByRole('button', { name: 'Resume with 2' })).toBeDisabled()
  })

  it('says when a host reports nothing it can run, and when it has not said yet', () => {
    show(snapshot({ hosts: [hostView({ capacity: null })] }))
    expect(screen.getByRole('status')).toHaveTextContent('Build Mac reports nothing this release can run.')
    expect(screen.getByRole('status')).toHaveTextContent('nothing is run under emulation')
    cleanup()
    show(snapshot({ hosts: [hostView({ capacity: null, inContact: false })] }))
    expect(screen.getByRole('status')).toHaveTextContent('Build Mac has not said what it can run yet.')
  })

  it('a host with two offerings has a capacity for each, an offering maximum where reported, and Drain for the host', async () => {
    const second = offeringView({
      offering: 'linux/arm64/test-sandbox',
      method: 'test-sandbox',
      labels: ['self-hosted', 'linux', 'ARM64', 'test-sandbox', 'running-man-mac'],
      offeringMax: 1,
      capacity: capacityView({ enabled: true, everEnabled: true, localMax: 3 }),
    })
    const first = offeringView({ capacity: capacityView({ enabled: true, everEnabled: true, target: 2, localMax: 3 }) })
    show(snapshot({ hosts: [hostView({ maximum: { value: 3, setOn: 'host', known: true }, offerings: [first, second] })] }))
    expect(screen.getByRole('heading', { name: '2 wanted on Build Mac' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '1 wanted on Build Mac' })).toBeInTheDocument()
    expect(screen.getByText('Of this kind').nextElementSibling).toHaveTextContent('at most 1, as the host reports')
    // The second may be asked for one at most; the first for up to the host's three.
    const selects = screen.getAllByRole('combobox', { name: 'Runners to keep ready' })
    expect(within(selects[0]!).getAllByRole('option')).toHaveLength(3)
    expect(within(selects[1]!).getAllByRole('option')).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Drain' })).toHaveLength(2)
    vi.mocked(apiFetch).mockResolvedValue(snapshot())
    fireEvent.click(screen.getByRole('button', { name: 'Drain this host' }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/hosts/host_1/capacity', { method: 'PUT', body: JSON.stringify({ drain: true }) }))
  })

  it('an older worker’s one offering is shown as implied, not as reported', () => {
    show(snapshot({ hosts: [hostView({ os: null, worker: { version: '0.5.0', match: false, supported: true }, offerings: [offeringView({ source: 'implied' })] })] }))
    expect(screen.getByText('Reported').nextElementSibling).toHaveTextContent('older than 0.6.0')
    expect(card('Build Mac')).toHaveTextContent('macOS (its worker is too old to say)')
    expect(screen.getByText(/different versions\. Upgrade them together/)).toHaveClass('message-warning')
  })
})
