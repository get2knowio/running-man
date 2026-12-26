import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import CapacityCard from './CapacityCard'
import { ApiError, apiFetch } from '../api/client'
import { capacityView, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { Snapshot } from '../../../shared/snapshot'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => {
  vi.mocked(apiFetch).mockReset()
})
afterEach(cleanup)

const show = (value: Snapshot) => render(<WithState initial={value}><CapacityCard /></WithState>)
const put = (body: string) => expect(apiFetch).toHaveBeenCalledWith('/api/capacity', { method: 'PUT', body })
const button = (name: string | RegExp) => screen.getByRole('button', { name })

describe('runner isolation', () => {
  const NOT_ISOLATED = { result: 'not_isolated', observed: 'other network: connection refused (the peer answered)', at: 1 } as const
  const withHost = (isolation: NonNullable<Snapshot['host']>['isolation'], target: number, localMax = 4) =>
    snapshot({ host: { ...snapshot().host!, isolation, maxRunners: localMax }, capacity: capacityView({ target, localMax }) })
  const notice = () => screen.queryByRole('note', { name: 'Runner isolation' })

  it('warns when more than one is wanted on a Mac whose runners can reach each other', () => {
    show(withHost(NOT_ISOLATED, 2))
    expect(notice()).toHaveClass('message-warning')
    expect(notice()).toHaveTextContent(
      "Runners on this Mac's container engine can reach each other over the network. Use more than one at a time only for workflows you trust.",
    )
    // Measured, not named after a product.
    expect(notice()!.textContent).not.toMatch(/orbstack/i)
  })

  it('says nothing for one runner, and warns as soon as more than one is chosen', () => {
    show(withHost(NOT_ISOLATED, 1))
    expect(notice()).toBeNull()
    fireEvent.change(screen.getByLabelText('Runners to keep ready'), { target: { value: '2' } })
    expect(notice()).toHaveClass('message-warning')
    fireEvent.change(screen.getByLabelText('Runners to keep ready'), { target: { value: '1' } })
    expect(notice()).toBeNull()
  })

  it('is a warning only: every value up to the local maximum can still be chosen and sent', async () => {
    vi.mocked(apiFetch).mockResolvedValue(withHost(NOT_ISOLATED, 3))
    show(withHost(NOT_ISOLATED, 1))
    expect(within(screen.getByLabelText('Runners to keep ready')).getAllByRole('option').map((o) => o.textContent)).toEqual(['1', '2', '3', '4'])
    fireEvent.change(screen.getByLabelText('Runners to keep ready'), { target: { value: '3' } })
    fireEvent.click(button('Set capacity'))
    put('{"target":3}')
    await waitFor(() => expect(screen.getByRole('heading', { name: /3 wanted/ })).toBeInTheDocument())
    expect(notice()).toHaveClass('message-warning')
  })

  it('says nothing where runners were measured to be kept apart', () => {
    show(withHost({ result: 'isolated', observed: '', at: 1 }, 4))
    expect(notice()).toBeNull()
  })

  it.each([
    ['could not be measured', { result: 'unknown', observed: 'docker network create: failed', at: 1 } as const, /could not be checked/],
    ['was never reported', null, /has not been measured/],
  ])('is a quieter note when it %s', (_name, isolation, text) => {
    show(withHost(isolation, 2))
    expect(notice()).toHaveClass('message-info')
    expect(notice()).not.toHaveClass('message-warning')
    expect(notice()).toHaveTextContent(text)
  })
})

describe('CapacityCard', () => {
  it('starts with one request, however often it is clicked while that is in flight', async () => {
    let answer = (_: Snapshot) => {}
    vi.mocked(apiFetch).mockReturnValue(new Promise<Snapshot>((resolve) => (answer = resolve)))
    show(snapshot())
    fireEvent.click(button('Start'))
    fireEvent.click(button('Start'))
    expect(apiFetch).toHaveBeenCalledTimes(1)
    put('{"enabled":true}')
    answer(snapshot({ capacity: capacityView({ enabled: true, status: 'starting', sentence: 'Starting — 0 of 1 ready.' }) }))
    await waitFor(() => expect(button('Drain')).toBeEnabled())
    expect(screen.getByText('Starting — 0 of 1 ready.')).toBeInTheDocument()
  })

  it('shows what is wanted, what exists and why nothing is starting', () => {
    show(
      snapshot({
        capacity: capacityView({
          enabled: true,
          status: 'starting',
          sentence: 'Starting — 1 of 3 ready.',
          target: 3,
          localMax: 3,
          occupied: 2,
          actual: { starting: 1, idle: 1, busy: 0 },
          hold: { reason: 'Nothing will start until the Mac is back in contact.' },
        }),
      }),
    )
    expect(screen.getByRole('heading', { name: '3 wanted on Build Mac' })).toBeInTheDocument()
    expect(screen.getByText('1 starting · 1 idle · 0 busy')).toBeInTheDocument()
    expect(screen.getByText('2 of 3')).toBeInTheDocument()
    expect(screen.getByText('Nothing will start until the Mac is back in contact.')).toBeInTheDocument()
  })

  it('says what to do when the repository may no longer be served', () => {
    const reason = 'The repository is no longer private. Make the repository private again.'
    show(
      snapshot({
        capacity: capacityView({
          enabled: true,
          everEnabled: true,
          status: 'needs_action',
          sentence: `Needs action — ${reason}`,
          hold: { reason },
          recentChanges: [
            { id: 1, at: 1000, type: 'access_lost', by: null, detail: { reason: 'repo_not_private', withdrawing: 2, busy: 0 } },
            { id: 2, at: 2000, type: 'access_restored', by: null, detail: {} },
          ],
        }),
      }),
    )
    expect(screen.getByText('needs action')).toBeInTheDocument()
    expect(screen.getAllByText(/Make the repository private again/)).toHaveLength(1)
    const items = within(screen.getByRole('list', { name: 'Recent changes' })).getAllByRole('listitem').map((li) => li.textContent)
    expect(items[0]).toContain('The repository can be served again')
    expect(items[1]).toContain('no longer private; 2 idle or starting runners being withdrawn')
  })

  it('offers 1 up to the local maximum and sends the chosen target', async () => {
    vi.mocked(apiFetch).mockResolvedValue(snapshot())
    show(snapshot({ capacity: capacityView({ localMax: 3 }) }))
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['1', '2', '3'])
    expect(screen.getByText(/running-man-worker limit/)).toBeInTheDocument()
    expect(button('Set capacity')).toBeDisabled()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '3' } })
    fireEvent.click(button('Set capacity'))
    await waitFor(() => put('{"target":3}'))
  })

  it("shows the server's refusal", async () => {
    vi.mocked(apiFetch).mockRejectedValue(new ApiError(422, 'above_local_maximum', 'This Mac allows at most 1.'))
    show(snapshot({ capacity: capacityView({ localMax: 2 }) }))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '2' } })
    fireEvent.click(button('Set capacity'))
    expect(await screen.findByRole('alert')).toHaveTextContent('This Mac allows at most 1.')
  })

  it('drains a started pool', async () => {
    vi.mocked(apiFetch).mockResolvedValue(snapshot())
    show(snapshot({ capacity: capacityView({ enabled: true, everEnabled: true }) }))
    expect(screen.queryByRole('button', { name: /start|resume/i })).not.toBeInTheDocument()
    fireEvent.click(button('Drain'))
    await waitFor(() => put('{"enabled":false}'))
  })

  it('lists what a drain is waiting for, and offers to resume what it restores', () => {
    show(
      snapshot({
        capacity: capacityView({
          status: 'draining',
          everEnabled: true,
          target: 2,
          localMax: 2,
          waitingFor: ['the job running on rm-a'],
        }),
      }),
    )
    expect(within(screen.getByRole('list', { name: 'Still awaited' })).getByText('the job running on rm-a')).toBeInTheDocument()
    expect(button('Resume with 2')).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Drain' })).not.toBeInTheDocument()
  })

  it('lists the recent changes, newest first, with who or what caused them', () => {
    show(
      snapshot({
        capacity: capacityView({
          enabled: true,
          recentChanges: [
            { id: 1, at: 1000, type: 'started', by: 'alice', detail: { target: 2 } },
            { id: 2, at: 2000, type: 'limit_lowered_target', by: 'mac-limit', detail: { from: 2, to: 1, limit: 1 } },
            { id: 3, at: 3000, type: 'launch_backoff', by: null, detail: { failures: 1, nextAt: 4000, reason: 'start_failed: no space left' } },
          ],
        }),
      }),
    )
    const items = within(screen.getByRole('list', { name: 'Recent changes' })).getAllByRole('listitem').map((li) => li.textContent)
    expect(items).toHaveLength(3)
    expect(items[0]).toContain('A runner failed to start: start_failed: no space left')
    expect(items[1]).toContain("The Mac's limit lowered the capacity from 2 to 1")
    expect(items[1]).not.toContain('mac-limit')
    expect(items[2]).toContain('Started with 2, by alice')
  })

  it.each([
    [{ repo: null }, /select a repository/i],
    [{ github: { ...snapshot().github, connected: false } }, /connect github/i],
  ])('explains what is missing before Start', (overrides, text) => {
    show(snapshot(overrides))
    expect(button('Start')).toBeDisabled()
    expect(button('Start')).toHaveAccessibleDescription(text)
  })

  it('asks for a Mac when none is paired', () => {
    show(snapshot({ host: null, capacity: null }))
    expect(screen.getByText('Pair a runner host first.')).toBeInTheDocument()
  })
})

describe('CapacityCard holds', () => {
  it('shows the cause, the recovery action and Retry now, and desired beside confirmed', async () => {
    vi.mocked(apiFetch).mockResolvedValue(snapshot({ capacity: capacityView() }))
    render(
      <WithState initial={snapshot({
        capacity: capacityView({
          status: 'needs_action', enabled: true, agreement: 'unconfirmed',
          hold: { reason: 'The image is not ARM64.', kind: 'image', code: 'image_not_arm64', detail: 'linux/amd64', since: 1, action: 'Choose an ARM64 image.' },
        }),
      })}>
        <CapacityCard />
      </WithState>,
    )
    expect(screen.getByText('Choose an ARM64 image.')).toBeInTheDocument()
    expect(screen.getByText('Observed: linux/amd64')).toBeInTheDocument()
    expect(screen.getByText(/unconfirmed/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry now' }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/capacity/retry', { method: 'POST' }))
  })
})
