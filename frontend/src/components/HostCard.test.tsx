import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import HostList from './HostList'
import { apiFetch } from '../api/client'
import { capacityView, hostView, linuxHost, offeringView, runnerView, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { Snapshot } from '../../../shared/snapshot'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => {
  vi.mocked(apiFetch).mockReset()
})
afterEach(cleanup)

/** The cards as the dashboard shows them: one per host of the snapshot. */
const show = (value: Snapshot) => render(<WithState initial={value}><HostList /></WithState>)
const card = (name: string) => screen.getByRole('heading', { name, level: 2 }).closest('section') as HTMLElement

describe('runner isolation', () => {
  it.each([
    [{ result: 'isolated', observed: 'other network: no answer (timed out)', at: 1 } as const, /runners cannot reach each other · measured/],
    [{ result: 'not_isolated', observed: 'other network: connection refused (the peer answered)', at: 1 } as const, /runners can reach each other · measured/],
    [{ result: 'unknown', observed: 'docker network create: failed', at: 1 } as const, /could not be checked · measured/],
  ])('shows what was measured and what was seen', (isolation, text) => {
    show(snapshot({ hosts: [hostView({ isolation })] }))
    expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.getByText(isolation.observed)).toBeInTheDocument()
  })

  it('says when nothing was measured', () => {
    show(snapshot({ hosts: [hostView({ isolation: null })] }))
    expect(screen.getByText('Runner isolation').nextElementSibling).toHaveTextContent('not measured')
  })
})

describe('HostCard', () => {
  it('shows the measured host, its label and whether it is in contact', () => {
    show(snapshot())
    expect(screen.getByRole('heading', { name: 'Build Mac', level: 2 })).toBeInTheDocument()
    expect(screen.getByText(/Apple M2 · Mac14,12 · arm64/)).toBeInTheDocument()
    expect(screen.getByText('in contact')).toBeInTheDocument()
    expect(card('Build Mac')).toHaveTextContent('label running-man-mac')
    expect(card('Build Mac')).toHaveTextContent(/Runner host · paired · macOS · arm64/)
    cleanup()
    show(snapshot({ hosts: [hostView({ inContact: false })] }))
    expect(screen.getByText('not in contact')).toBeInTheDocument()
    expect(screen.getByText('running-man-worker run').closest('p')).toHaveTextContent('Start running-man-worker run on the Mac.')
  })

  it('shows two hosts at once, each with what was measured on it, and nothing from a name', () => {
    // The names suggest the opposite of what was measured.
    show(snapshot({ hosts: [hostView({ name: 'linux-x64-box' }), linuxHost({ name: 'my-arm-mac' })] }))
    expect(screen.getByRole('heading', { name: '2 hosts registered' })).toBeInTheDocument()
    expect(card('linux-x64-box')).toHaveTextContent(/Runner host · paired · macOS · arm64/)
    expect(card('linux-x64-box')).toHaveTextContent('Capacity · Linux ARM64 in a container')
    expect(card('my-arm-mac')).toHaveTextContent(/Runner host · paired · Linux · x86_64/)
    expect(card('my-arm-mac')).toHaveTextContent('Capacity · Linux x64 in a container')
    expect(within(card('my-arm-mac')).getByText('Its own name').nextElementSibling).toHaveTextContent('rack-01')
    // Each card has its own actions.
    expect(screen.getAllByRole('button', { name: 'Unpair' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Revoke' })).toHaveLength(2)
  })

  it('says how a workflow reaches this host only, and this kind on any host', () => {
    show(snapshot({ hosts: [hostView(), linuxHost()] }))
    const mac = within(card('Build Mac'))
    expect(mac.getByText('Runner labels').nextElementSibling).toHaveTextContent('self-hosted, linux, ARM64, docker-container, running-man-mac')
    expect(mac.getByText('This host only').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, running-man-mac]')
    expect(mac.getByText('This kind, any host').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, linux, ARM64]')
    const linux = within(card('rack-01'))
    expect(linux.getByText('This host only').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, running-man-2]')
    expect(linux.getByText('This kind, any host').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, linux, X64]')
  })

  it('unpairs only after confirmation, and only that host', async () => {
    vi.mocked(apiFetch).mockResolvedValue(snapshot({ hosts: [linuxHost()] }))
    show(snapshot({ hosts: [hostView(), linuxHost()] }))
    fireEvent.click(within(card('Build Mac')).getByRole('button', { name: 'Unpair' }))
    expect(apiFetch).not.toHaveBeenCalled()
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.closest('.card')).toBeNull()
    expect(dialog).toHaveTextContent('Unpair Build Mac?')
    expect(dialog).toHaveTextContent('Other hosts are not affected.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Unpair' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: '1 host registered' })).toBeInTheDocument())
    expect(apiFetch).toHaveBeenCalledWith('/api/hosts/host_1', { method: 'DELETE' })
    expect(screen.queryByRole('heading', { name: 'Build Mac' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'rack-01', level: 2 })).toBeInTheDocument()
  })

  it.each([
    ['it is started', { hosts: [hostView({ capacity: capacityView({ enabled: true }) })] }],
    ['a runner is active', { runners: [runnerView()] }],
    ['a container is not confirmed removed', { runners: [runnerView({ state: 'failed', endedAt: 2 })] }],
  ])('asks to drain first while %s', (_name, overrides) => {
    show(snapshot(overrides))
    const button = screen.getByRole('button', { name: 'Unpair' })
    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription(/drain this host first/i)
  })

  it('another host’s runners do not hold this host’s unpairing back', () => {
    show(snapshot({ hosts: [hostView(), linuxHost()], runners: [runnerView({ hostId: 'host_2', hostName: 'rack-01' })] }))
    expect(within(card('Build Mac')).getByRole('button', { name: 'Unpair' })).toBeEnabled()
    expect(within(card('rack-01')).getByRole('button', { name: 'Unpair' })).toBeDisabled()
  })

  it('lets a silent host be unpaired with a container unconfirmed', () => {
    show(snapshot({ hosts: [hostView({ inContact: false })], runners: [runnerView({ state: 'failed', endedAt: 2 })] }))
    expect(screen.getByRole('button', { name: 'Unpair' })).toBeEnabled()
  })

  it('says how to give up the runners of a host that is lost', () => {
    show(snapshot({ hosts: [hostView({ inContact: false, capacity: capacityView({ enabled: false }) })], runners: [runnerView()] }))
    expect(screen.getByRole('button', { name: 'Unpair' })).toHaveAccessibleDescription(/stop each of its runners/i)
    cleanup()
    // While it is started, a drain still comes first.
    show(snapshot({ hosts: [hostView({ inContact: false, capacity: capacityView({ enabled: true }) })], runners: [runnerView()] }))
    expect(screen.getByRole('button', { name: 'Unpair' })).toHaveAccessibleDescription(/drain this host first/i)
  })

  it('shows where the architecture was measured, the engine and the maximum set on the host', () => {
    show(snapshot())
    expect(screen.getByText(/measured at pairing/)).toBeInTheDocument()
    expect(screen.getByText(/available · local, linux\/aarch64 · as of/)).toBeInTheDocument()
    expect(screen.getByText('Maximum').nextElementSibling).toHaveTextContent('1 · set on this host')
    cleanup()
    show(
      snapshot({
        hosts: [
          hostView({
            maximum: { value: 1, setOn: 'host', known: false },
            architecture: { value: 'arm64', source: 'runner_verification', verifiedAt: 5 },
            engine: { available: false, observed: 'amd64', reason: 'The engine is not ARM64.', reportedAt: 5 },
          }),
        ],
      }),
    )
    expect(screen.getByText(/verified by a runner/)).toBeInTheDocument()
    expect(screen.getByText(/unavailable · amd64 · The engine is not ARM64/)).toBeInTheDocument()
    expect(screen.getByText('Maximum').nextElementSibling).toHaveTextContent('1 (not reported) · set on this host')
  })

  it('renames and relabels through the host’s own route, and shows the server’s refusal', async () => {
    show(snapshot({ hosts: [hostView(), linuxHost()] }))
    fireEvent.click(within(card('rack-01')).getByRole('button', { name: 'Rename or relabel' }))
    const form = within(card('rack-01')).getByRole('form', { name: 'Rename rack-01' })
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'rack-02' } })
    fireEvent.change(within(form).getByLabelText(/^Label/), { target: { value: 'running-man-mac' } })
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Build Mac already has that label.'))
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Build Mac already has that label.')
    expect(apiFetch).toHaveBeenCalledWith('/api/hosts/host_2', { method: 'PUT', body: JSON.stringify({ name: 'rack-02', deploymentLabel: 'running-man-mac' }) })
    // Only what changed is sent.
    fireEvent.change(within(form).getByLabelText(/^Label/), { target: { value: 'running-man-2' } })
    vi.mocked(apiFetch).mockResolvedValueOnce(snapshot({ hosts: [hostView(), linuxHost({ name: 'rack-02' })] }))
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'rack-02', level: 2 })).toBeInTheDocument())
    expect(apiFetch).toHaveBeenLastCalledWith('/api/hosts/host_2', { method: 'PUT', body: JSON.stringify({ name: 'rack-02' }) })
  })
})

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

describe('HostCard revocation and checks', () => {
  it('revokes only once the word is typed, offers it whatever state the host is in, and names the host', async () => {
    vi.mocked(apiFetch).mockResolvedValue(snapshot({ hosts: [linuxHost()] }))
    show(snapshot({ hosts: [hostView({ inContact: false }), linuxHost()], runners: [runnerView({ state: 'busy' }), runnerView({ id: 'rnr_2', name: 'rm-rack-01-zzz', hostId: 'host_2', state: 'busy' })] }))
    fireEvent.click(within(card('Build Mac')).getByRole('button', { name: 'Revoke' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Revoke Build Mac?' })
    // Only this host's busy runner is named.
    expect(dialog).toHaveTextContent('A job is running on rm-build-mac-abc123.')
    expect(dialog).not.toHaveTextContent('rm-rack-01-zzz')
    expect(dialog).toHaveTextContent('Other hosts keep serving.')
    const confirm = within(dialog).getByRole('button', { name: 'Revoke' })
    expect(confirm).toBeDisabled()
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'REVOKE' } })
    fireEvent.click(confirm)
    await waitFor(() => expect(screen.getByRole('heading', { name: '1 host registered' })).toBeInTheDocument())
    expect(apiFetch).toHaveBeenCalledWith('/api/hosts/host_1/revoke', { method: 'POST', body: JSON.stringify({ confirm: true, confirmBusy: true }) })
  })

  it('warns about a worker too old to be started, per host, and shows the last check', () => {
    show(snapshot({
      hosts: [
        hostView({
          worker: { version: '0.3.0', match: false, supported: false },
          lastCheck: { pass: false, imageRef: 'img:1', imageId: null, at: 1, reasons: ['The image is not ARM64.'], stale: true },
        }),
        linuxHost(),
      ],
    }))
    const warning = within(card('Build Mac')).getByText(/too old to be given anything to start/)
    expect(warning).toHaveClass('message-warning')
    expect(within(card('rack-01')).queryByText(/too old/)).not.toBeInTheDocument()
    expect(screen.getByText(/failed · img:1/)).toHaveTextContent('from before the Mac last came back')
    expect(screen.getByText('The image is not ARM64.')).toBeInTheDocument()
  })
})
