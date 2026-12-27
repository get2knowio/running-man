import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import HostList from './HostList'
import { apiFetch } from '../api/client'
import { hostView, linuxHost, snapshot } from '../test/fixtures'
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
