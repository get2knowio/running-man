import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import HostList from './HostList'
import { apiFetch } from '../api/client'
import { capacityView, hostView, linuxHost, snapshot } from '../test/fixtures'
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
    expect(screen.getByRole('heading', { name: '2 hosts registered' })).toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['2 hosts registered', 'Build Mac', 'rack-01'])
    cleanup()
    show(snapshot({ hosts: [linuxHost()] }))
    expect(screen.getByRole('heading', { name: '1 host registered' })).toBeInTheDocument()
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
    expect(row('Build Mac')).toHaveTextContent('paired · macOS · arm64')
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

  it('names in the row what needs a look, and keeps the warning itself inside', () => {
    show(snapshot({
      hosts: [
        hostView({
          worker: { version: '0.3.0', match: false, supported: false },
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

