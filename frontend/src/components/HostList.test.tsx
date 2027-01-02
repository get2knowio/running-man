import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import HostList from './HostList'
import { apiFetch } from '../api/client'
import { capacityView, hostView, linuxHost, snapshot, workerView } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { Snapshot } from '../../../shared/snapshot'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => {
  vi.mocked(apiFetch).mockReset()
})
afterEach(cleanup)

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

describe('the list of hosts', () => {
  it('counts what has registered, in the order it was paired', () => {
    show(snapshot({ hosts: [hostView(), linuxHost()] }))
    expect(screen.getByRole('heading', { name: '0 runners on 2 hosts' })).toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['0 runners on 2 hosts', 'Build Mac', 'rack-01'])
    cleanup()
    show(snapshot({ hosts: [linuxHost()] }))
    expect(screen.getByRole('heading', { name: '0 runners on 1 host' })).toBeInTheDocument()
  })

  it('is refused at the ceiling, with a warning that says what to do', () => {
    show(snapshot({ hosts: [hostView()], pool: { hosts: 16, hostCeiling: 16, runners: { wanted: 0, idle: 0, busy: 0 } } }))
    expect(screen.getByRole('button', { name: 'Pair a runner host' })).toBeDisabled()
    const warning = screen.getByText(/at most 16 hosts/)
    expect(warning).toHaveClass('message-warning')
    expect(screen.getByRole('button', { name: 'Pair a runner host' })).toHaveAccessibleDescription(/Unpair or revoke one/)
  })
})

describe('a host as one row', () => {
  const row = (name: string) => screen.getByRole('heading', { name, level: 2 }).closest('summary') as HTMLElement
  const details = (name: string) => row(name).parentElement as HTMLDetailsElement

  it('is closed among several hosts and opens on demand; a lone host starts open', () => {
    show(snapshot({ hosts: [hostView(), linuxHost()] }))
    expect(details('Build Mac').open).toBe(false)
    expect(details('rack-01').open).toBe(false)
    details('Build Mac').open = true
    fireEvent(details('Build Mac'), new Event('toggle'))
    expect(details('Build Mac').open).toBe(true)
    expect(details('rack-01').open).toBe(false)
    cleanup()
    show(snapshot({ hosts: [linuxHost()] }))
    expect(details('rack-01').open).toBe(true)
  })

  it('says in the row what the host is, its labels, what it holds of its maximum, its state, contact and worker', () => {
    show(snapshot({
      hosts: [hostView({
        extraLabels: ['team-ci'],
        maximum: { value: 4, setOn: 'host', known: true },
        capacity: capacityView({ enabled: true, everEnabled: true, status: 'busy', target: 3, actual: { starting: 1, idle: 1, busy: 1 } }),
      })],
    }))
    const text = within(row('Build Mac'))
    expect(row('Build Mac')).toHaveTextContent('Runs Linux ARM64 Docker · on macOS · paired')
    expect(row('Build Mac')).toHaveTextContent('label running-man-mac · extra labels + team-ci')
    expect(text.getByText('1 starting, 1 busy, 1 idle of 4')).toBeInTheDocument()
    expect(text.getByText('busy')).toHaveClass('status-busy')
    expect(text.getByText('in contact')).toBeInTheDocument()
    expect(row('Build Mac')).toHaveTextContent('worker 0.6.0')
    // One mark for each slot of the maximum, hidden from a screen reader: the words beside them say the same.
    const slots = row('Build Mac').querySelector('.slots')!
    expect(slots).toHaveAttribute('aria-hidden', 'true')
    expect([...slots.children].map((slot) => slot.className.replace('slot ', '').trim())).toEqual(['slot-busy', 'slot-idle', 'slot-starting', ''])
    // Nothing in the row can be pressed but the row: every action is inside.
    expect(text.queryByRole('button')).toBeNull()
  })

  // Issue #323: a slot that what is served asks no standing runner for is spare, not wanted — and the card says why in the server's own sentence.
  it('a host of two slots whose targets ask for one: the second slot is drawn spare, and the card says it is idle', () => {
    const sentence = "Idle — 1 ready. What is served asks for 1 of the 2 wanted here, by the maximum of each repository or organization: the other slot is left free for a scale set's job, and nothing more is started."
    const capacity = { enabled: true, everEnabled: true, status: 'idle' as const, target: 2, effective: 2, sentence, actual: { starting: 0, idle: 1, busy: 0 } }
    const marks = () => [...row('Build Mac').querySelector('.slots')!.children].map((slot) => slot.className.replace('slot ', '').trim())
    show(snapshot({ hosts: [hostView({ maximum: { value: 2, setOn: 'host', known: true }, capacity: capacityView({ ...capacity, asked: 1 }) })] }))
    expect(marks()).toEqual(['slot-idle', ''])
    expect(within(row('Build Mac')).getByText('idle')).toHaveClass('status-success')
    expect(screen.getByText(sentence)).toBeInTheDocument()
    cleanup()
    // Asked for both, and one is not there yet: the second is drawn as wanted, as before.
    show(snapshot({ hosts: [hostView({ maximum: { value: 2, setOn: 'host', known: true }, capacity: capacityView({ ...capacity, status: 'starting', sentence: 'Starting — 1 of 2 ready.' }) })] }))
    expect(marks()).toEqual(['slot-idle', 'slot-wanted'])
  })

  // 0.8.1: the meter of slots is one track of filled segments, and what it shows is in words beside it and on it.
  it.each([1, 2, 4, 8])('a drained host of %i slots shows one meter of that many spare segments, none of them an outlined box, with the words beside it', (maximum) => {
    show(snapshot({ hosts: [hostView({ maximum: { value: maximum, setOn: 'host', known: true }, capacity: capacityView({ enabled: false, status: 'stopped', actual: { starting: 0, idle: 0, busy: 0 } }) })] }))
    const meter = row('Build Mac').querySelector('.slots')!
    expect(meter.children).toHaveLength(maximum)
    expect([...meter.children].every((slot) => slot.className.trim() === 'slot' && slot.textContent === '')).toBe(true)
    expect(meter).toHaveAttribute('title', `0 busy, 0 idle of ${maximum}`)
    expect(meter).toHaveAttribute('aria-hidden', 'true')
    expect(within(row('Build Mac')).getByText(`0 busy, 0 idle of ${maximum}`)).toBeInTheDocument()
  })

  it('a host whose worker is too old to say what system it runs on has the short facts in its row, whole, and the explanation inside', () => {
    show(snapshot({ hosts: [hostView({ os: null, worker: workerView({ version: '0.5.0', match: false, supported: true, relation: 'behind' }) }), linuxHost()] }))
    expect(row('Build Mac').querySelector('.host-kind')!.textContent).toBe('Runs Linux ARM64 Docker · on macOS · paired')
    expect(row('Build Mac')).not.toHaveTextContent('too old to say')
    expect(details('Build Mac').querySelector('.host-body')).toHaveTextContent('Shown as macOS (its worker is too old to say): a worker older than 0.6.0 ran only on macOS and does not report the system it runs on.')
    expect(details('rack-01').querySelector('.host-body')).not.toHaveTextContent('too old to say')
    // That the row wraps on a phone rather than cutting this off is the stylesheet's: tests/host-row.test.ts.
  })

  // 0.8.3: the row says what the host's runners are before what the machine is. A Mac's runners are Linux containers.
  it('a row names the runners a host offers, then the machine, so a Mac does not read as offering macOS runners', () => {
    show(snapshot({ hosts: [hostView(), linuxHost()] }))
    expect(row('Build Mac').querySelector('.host-kind')!.textContent).toBe('Runs Linux ARM64 Docker · on macOS · paired')
    expect(row('Build Mac').querySelector('.host-kind')).toHaveAttribute('title', 'Linux ARM64 Docker · on macOS · paired')
    expect(row('rack-01').querySelector('.host-kind')!.textContent).toBe('Runs Linux x64 Docker · on Linux · paired')
  })

  it('a host that offers nothing this release can start says so, and an offering it no longer reports is not counted', () => {
    show(snapshot({ hosts: [hostView({ offerings: [] })] }))
    expect(row('Build Mac').querySelector('.host-kind')!.textContent).toBe('Runs no runners offered · on macOS · paired')
    cleanup()
    const [offering] = hostView().offerings
    show(snapshot({ hosts: [hostView({ offerings: [{ ...offering!, withdrawnAt: 5 }] })] }))
    expect(row('Build Mac').querySelector('.host-kind')!.textContent).toBe('Runs no runners offered · on macOS · paired')
  })

  it('names in the row what needs a look, and keeps the warning itself inside', () => {
    show(snapshot({
      hosts: [
        hostView({
          worker: workerView({ version: '0.3.0', match: false, supported: false, relation: 'behind' }),
          capacity: capacityView({ status: 'needs_action', hold: { kind: 'image', code: 'image_not_arm64', reason: 'The image is not ARM64.', action: 'Choose an ARM64 image.', detail: 'linux/amd64' } }),
        }),
        linuxHost(),
      ],
    }))
    expect(row('Build Mac').querySelector('.host-attention')).toHaveTextContent('held +1')
    expect(row('Build Mac').querySelector('.host-attention')).toHaveAttribute('title', 'held, worker too old')
    expect(row('rack-01').querySelector('.host-attention')).toBeEmptyDOMElement()
    const inside = within(details('Build Mac'))
    expect(inside.getByText(/too old to be given anything to start/)).toHaveClass('message-warning')
    expect(inside.getByRole('button', { name: 'Retry now' })).toBeInTheDocument()
  })
})

