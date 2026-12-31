import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import HostList from './HostList'
import { apiFetch } from '../api/client'
import { capacityView, hostView, offeringView, snapshot, workerView } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { OfferingView, Snapshot } from '../../../shared/snapshot'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => {
  vi.mocked(apiFetch).mockReset()
})
afterEach(cleanup)

/** Offering rows as the dashboard shows them: inside the card of their host. */
const show = (value: Snapshot) => render(<WithState initial={value}><HostList /></WithState>)
const card = (name: string) => screen.getByRole('heading', { name, level: 2 }).closest('section') as HTMLElement

describe('offerings on a host', () => {
  it('shows each kind of a host with two: its own capacity and state, its share of the one maximum, and the labels that name it there', () => {
    const docker = offeringView({ labels: ['self-hosted', 'linux', 'ARM64', 'docker-container', 'rm-studio'], capacity: capacityView({ enabled: true, target: 2, localMax: 3, occupied: 2, status: 'idle', actual: { starting: 0, idle: 1, busy: 1 } }) })
    const vm = offeringView({
      offering: 'macos/arm64/tart-vm', os: 'macos', method: 'tart-vm', labels: ['self-hosted', 'macOS', 'ARM64', 'tart-vm', 'rm-studio'], offeringMax: 2,
      capacity: capacityView({ enabled: false, everEnabled: true, target: 1, localMax: 2, occupied: 1, status: 'draining', actual: { starting: 0, idle: 0, busy: 1 } }),
    })
    show(snapshot({ hosts: [hostView({ name: 'studio', deploymentLabel: 'rm-studio', extraLabels: ['fleet'], maximum: { value: 3, setOn: 'host', known: true }, offerings: [docker, vm] })] }))
    const row = card('studio').querySelector('summary') as HTMLElement
    // The row: how many each kind holds, and each kind's own state beside its name.
    expect(row).toHaveTextContent('Docker 2 · VM 1 of 3')
    expect(row).toHaveTextContent('Docker: 1 busy, 1 idle; VM: 1 busy, 0 idle; of 3 in all')
    expect(within(row).getByText('Docker').parentElement).toHaveTextContent('Docker idle')
    expect(within(row).getByText('VM').parentElement).toHaveTextContent('VM draining')
    // Once, above the kinds: what they share and what the host's own label no longer says.
    const note = screen.getByRole('note', { name: 'Kinds of runner on studio' })
    expect(note).toHaveTextContent('studio runs 2 kinds of runner, which share its maximum of 3.')
    expect(note).toHaveTextContent('a job that names only [self-hosted, rm-studio] can be given to any kind')
    // Each kind's capacity card, then its labels, in the order the host reported them.
    const kinds = [...card('studio').querySelectorAll<HTMLElement>('.offering-row')].map((element) => within(element))
    const of = (index: number) => ({
      getByText: (text: string) => screen.getAllByText(text)[index]!,
      getByRole: (role: string, options: { name: string }) => kinds[index]!.getByRole(role, options),
    })
    const linux = of(0)
    expect(linux.getByText('This host only').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, linux, ARM64, docker-container, rm-studio]')
    expect(linux.getByText('Any host with fleet').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, linux, ARM64, docker-container, fleet]')
    expect(linux.getByText('This kind, any host').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, linux, ARM64]')
    expect(linux.getByText('Slots occupied').nextElementSibling).toHaveTextContent('2 of 3 · 3 of 3 on studio in all')
    expect(linux.getByText('Host maximum').nextElementSibling).toHaveTextContent('3, shared by every kind of runner on it.')
    expect(linux.getByRole('button', { name: 'Drain' })).toBeEnabled()
    const mac = of(1)
    expect(mac.getByText('This host only').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, macOS, ARM64, tart-vm, rm-studio]')
    expect(mac.getByText('Slots occupied').nextElementSibling).toHaveTextContent('1 of 2 · 3 of 3 on studio in all')
    expect(screen.getByText('Of this kind').nextElementSibling).toHaveTextContent('at most 2')
    expect(mac.getByRole('button', { name: 'Resume with 1' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Drain this host' })).toBeInTheDocument()
  })

  it('says why macOS guests are held on a Mac, with the command its owner runs, what was measured, and what the guests may be used for', () => {
    const docker = offeringView({ labels: ['self-hosted', 'linux', 'ARM64', 'docker-container', 'rm-studio'] })
    const guests = (hold: NonNullable<OfferingView['guest']>['hold'], lines: string[] = ['Tart 2.43.0', "TCP to the Mac at the guest's gateway address: not measured"]) =>
      offeringView({
        offering: 'macos/arm64/tart-vm', os: 'macos', method: 'tart-vm', labels: ['self-hosted', 'macOS', 'ARM64', 'tart-vm', 'rm-studio'], offeringMax: 0,
        capacity: capacityView({ enabled: false, target: 1, localMax: 0 }), guest: { hold, lines },
      })
    const held = { code: 'licence_not_acknowledged', sentence: 'It was not acknowledged on this Mac that guests are for the owner\u2019s own development and testing only.', fix: 'On the Mac: `running-man-worker macos enable --acknowledge-own-use`.', detail: null }
    const { unmount } = show(snapshot({ hosts: [hostView({ name: 'studio', deploymentLabel: 'rm-studio', offerings: [docker, guests(held)] })] }))
    const row = card('studio').querySelector<HTMLElement>('.offering-row[data-offering="macos/arm64/tart-vm"]')!
    expect(row).toHaveAttribute('data-kind', 'guest')
    expect(row).toHaveTextContent("For the Mac owner's own development and testing only; at most two guests on one Mac.")
    const why = within(row).getByRole('status', { name: 'Why macOS ARM64 in a virtual machine is held on studio' })
    expect(why).toHaveTextContent('Held: no job is given one.')
    expect(why).toHaveTextContent('It was not acknowledged on this Mac')
    // The command stands by itself, to be copied.
    expect(within(why).getByText('running-man-worker macos enable --acknowledge-own-use').tagName).toBe('CODE')
    expect(within(row).getByRole('list', { name: 'What studio measured of macOS ARM64 in a virtual machine' })).toHaveTextContent("TCP to the Mac at the guest's gateway address: not measured")
    // The Linux kind of the same Mac says none of it.
    const linux = card('studio').querySelector<HTMLElement>('.offering-row[data-offering="linux/arm64/docker-container"]')!
    expect(linux).not.toHaveAttribute('data-kind')
    expect(within(linux).queryByRole('status', { name: /is held/ })).toBeNull()
    expect(linux).not.toHaveTextContent('own development and testing')
    unmount()

    // A test that is due is not a fault: said plainly, as waiting, with nothing for anyone to do — never as "held".
    const pending = { code: 'test_pending', sentence: 'Nothing is wrong: the test that a guest cannot reach this Mac is due, and a test guest is never started beside a guest that holds a runner.', fix: 'Nothing to do. Guests without a job are retired, running jobs finish first.', detail: 'A guest of this Mac holds a runner now, so no test guest is started.' }
    const waitingView = show(snapshot({ hosts: [hostView({ name: 'studio', deploymentLabel: 'rm-studio', offerings: [docker, guests(pending)] })] }))
    const waitingRow = card('studio').querySelector<HTMLElement>('.offering-row[data-offering="macos/arm64/tart-vm"]')!
    const waiting = within(waitingRow).getByRole('status', { name: 'Why macOS ARM64 in a virtual machine waits on studio' })
    expect(waiting).toHaveTextContent('Waiting for a test: no new guest is started until it has been made.')
    expect(waiting).toHaveTextContent('Nothing is wrong')
    expect(waiting).toHaveTextContent('A guest of this Mac holds a runner now')
    expect(waiting).not.toHaveClass('message-warning')
    expect(waitingRow).not.toHaveTextContent('Held: no job is given one.')
    expect(waitingRow).not.toHaveTextContent('Observed:')
    expect(within(waitingRow).queryByRole('status', { name: /is held/ })).toBeNull()
    waitingView.unmount()

    // Nothing holds it: no warning, and the proof is said as measured.
    show(snapshot({ hosts: [hostView({ name: 'studio', deploymentLabel: 'rm-studio', offerings: [docker, guests(null, ["TCP to the Mac at the guest's gateway address: not reached (one connection over IPv4 from a test guest, another clone of the image; the control arrived before and after)"])] })] }))
    const free = card('studio').querySelector<HTMLElement>('.offering-row[data-offering="macos/arm64/tart-vm"]')!
    expect(within(free).queryByRole('status', { name: /is held/ })).toBeNull()
    expect(free).toHaveTextContent("TCP to the Mac at the guest's gateway address: not reached (one connection over IPv4")
    expect(free).toHaveTextContent('own development and testing only')
    // What a macOS runner carries, and what a workflow must name so that no other kind of runner takes its job.
    expect(free).toHaveTextContent('name macOS for a macOS job and linux for a Linux one')
    expect(within(free).getByText('This host only').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, macOS, ARM64, tart-vm, rm-studio]')
  })

  it('names the method too for a kind whose system and architecture another kind of the same host shares', () => {
    const docker = offeringView()
    const other = offeringView({ offering: 'linux/arm64/test-vm', method: 'test-vm', labels: ['self-hosted', 'linux', 'ARM64', 'test-vm', 'running-man-mac'] })
    show(snapshot({ hosts: [hostView({ offerings: [docker, other] })] }))
    const rows = screen.getAllByText('This kind, any host').map((term) => term.nextElementSibling!.textContent)
    expect(rows).toEqual(['runs-on: [self-hosted, linux, ARM64, docker-container]', 'runs-on: [self-hosted, linux, ARM64, test-vm]'])
  })

  it('changes nothing for a host with one kind: no note, the short label line, the one sentence beside the meter', () => {
    show(snapshot({ hosts: [hostView()] }))
    expect(screen.queryByRole('note', { name: /Kinds of runner/ })).not.toBeInTheDocument()
    expect(screen.getByText('This host only').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, running-man-mac]')
    expect(screen.getByText('Slots occupied').nextElementSibling!.textContent).toBe('0 of 1')
    expect(screen.getByText('Host maximum').nextElementSibling).toHaveTextContent(/^1\. Set on this host/)
  })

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
    show(snapshot({ hosts: [hostView({ os: null, worker: workerView({ version: '0.5.0', match: false, supported: true, relation: 'behind' }), offerings: [offeringView({ source: 'implied' })] })] }))
    expect(screen.getByText('Reported').nextElementSibling).toHaveTextContent('older than 0.6.0')
    expect(card('Build Mac')).toHaveTextContent('macOS (its worker is too old to say)')
    // That the versions differ, which is which, and the way to bring them together are said once, in the host's Worker section.
    const worker = screen.getByRole('group', { name: 'Worker of Build Mac' })
    expect(worker).toHaveTextContent('0.5.0behinda different version from this server, which is 0.6.0')
    expect(worker.querySelector('.chip')).toHaveClass('chip-warning')
    expect(screen.getByRole('button', { name: 'Update to 0.6.0' })).toBeInTheDocument()
    expect(screen.queryByText(/Upgrade them together/)).toBeNull()
  })
})
