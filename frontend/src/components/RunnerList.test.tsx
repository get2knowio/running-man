import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import RunnerList from './RunnerList'
import { ApiError, apiFetch } from '../api/client'
import { AppStateProvider } from '../context/AppStateContext'
import { useAppState } from '../context/appStateStore'
import { installFakeEventSource, instances } from '../test/fakeEventSource'
import { capacityView, hostView, linuxHost, runnerView, snapshot, x64Offering } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { RunnerDisplay, RunnerView, Snapshot } from '../../../shared/snapshot'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => {
  vi.mocked(apiFetch).mockReset()
  installFakeEventSource()
})
afterEach(cleanup)

const show = (runners: RunnerView[], overrides: Partial<Snapshot> = {}) =>
  render(
    <WithState initial={snapshot({ runners, ...overrides })}>
      <RunnerList title="Runners" runners={runners} empty="None." />
    </WithState>,
  )

const rows = () => screen.getAllByRole('row').slice(1)

describe('RunnerList', () => {
  it.each<RunnerDisplay>(['starting', 'idle', 'busy', 'draining', 'offline', 'failed', 'finished'])('renders %s distinctly', (display) => {
    show([runnerView({ display })])
    expect(screen.getByText(display, { selector: '.status' })).toBeInTheDocument()
  })

  it('shows busy in a colour of its own, not the one of idle', () => {
    show([runnerView({ display: 'idle' }), runnerView({ id: 'rnr_2', name: 'rm-two', state: 'busy', display: 'busy' })])
    const idle = screen.getByText('idle', { selector: '.status' })
    const busy = screen.getByText('busy', { selector: '.status' })
    expect(busy).toHaveClass('status-busy')
    expect(idle).toHaveClass('status-success')
    expect(idle).not.toHaveClass('status-busy')
    // No two states that can be seen side by side for a working runner share a colour.
    const starting = 'status-warning'
    expect(new Set([...busy.classList, ...idle.classList, starting]).size).toBe(4)
  })

  it('never shows an offline runner as stopped', () => {
    show([runnerView({ display: 'offline', contactLost: true })])
    expect(screen.getByText(/Contact with Build Mac is lost; this may be out of date\./)).toBeInTheDocument()
    expect(rows()[0]).not.toHaveTextContent(/stopped/i)
  })

  it('shows the reason, what to do, and outcome and job result apart', () => {
    show([
      runnerView({
        state: 'failed',
        display: 'failed',
        outcome: 'failed',
        endedAt: 2,
        stateReason: 'image_not_arm64: nope',
        whatToDo: 'Choose another image.',
        containerRemoved: true,
        registrationRetired: true,
      }),
    ])
    const cells = within(rows()[0]!).getAllByRole('cell')
    // One along since 0.9.0: the "For" column is always there.
    expect(cells[5]).toHaveTextContent('failed')
    expect(cells[6]).toHaveTextContent('unknown')
    expect(cells[7]).toHaveTextContent('image_not_arm64: nopeChoose another image.')
    expect(screen.queryByRole('button', { name: /stop/i })).not.toBeInTheDocument()
  })

  it('says a stopped runner is replaced while its host is started, and only then', () => {
    show([runnerView()], { hosts: [hostView({ capacity: capacityView({ enabled: true }) })] })
    expect(screen.getByText(/is replaced while its host is started/)).toHaveTextContent('Use Drain on the host to stop them all.')
    cleanup()
    // Another host is started; this runner's is not.
    show([runnerView()], { hosts: [hostView(), linuxHost({ offerings: [x64Offering({ capacity: capacityView({ enabled: true }) })] })] })
    expect(screen.queryByText(/is replaced while/)).toBeNull()
  })

  it('says which kind a runner is only where its host has several kinds', () => {
    const vm = x64Offering({ offering: 'macos/arm64/tart-vm', os: 'macos', arch: 'arm64', method: 'tart-vm' })
    const two = hostView({ id: 'host_2', name: 'studio', offerings: [hostView().offerings[0]!, vm] })
    show(
      [
        runnerView({ id: 'a', name: 'rm-a', hostId: 'host_1', hostName: 'Build Mac' }),
        runnerView({ id: 'b', name: 'rm-b', hostId: 'host_2', hostName: 'studio' }),
        runnerView({ id: 'c', name: 'rm-c', hostId: 'host_2', hostName: 'studio', offering: 'macos/arm64/tart-vm' }),
      ],
      { hosts: [hostView(), two] },
    )
    expect(rows().map((row) => row.querySelector('.runner-host')!.textContent)).toEqual(['Build Mac', 'studioDocker', 'studioVM'])
  })

  it('names the host of each runner', () => {
    show([runnerView(), runnerView({ id: 'rnr_2', name: 'rm-rack-01-zzz999', hostId: 'host_2', hostName: 'rack-01', offering: 'linux/x64/docker-container' })])
    expect(screen.getByRole('columnheader', { name: 'Host' })).toBeInTheDocument()
    expect(rows().map((row) => within(row).getAllByRole('cell')[1]!.textContent)).toEqual(['Build Mac', 'rack-01'])
    // The name is kept whole on one line by the style sheet; the title carries it where it is cut short.
    expect(rows().map((row) => within(row).getAllByRole('cell')[1]!.querySelector('span')!.title)).toEqual(['Build Mac', 'rack-01'])
  })

  it('asks before abandoning a job', async () => {
    vi.mocked(apiFetch).mockResolvedValue(undefined)
    show([runnerView({ state: 'busy', display: 'busy' })])
    fireEvent.click(screen.getByRole('button', { name: /^Stop rm-/ }))
    expect(apiFetch).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Stop and abandon job' }))
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/api/runners/rnr_1/stop', { method: 'POST', body: '{"confirmBusy":true}' }),
    )
  })

  it('asks when the server finds the runner busy', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(new ApiError(409, 'confirm_required', 'A job is in progress.'))
    show([runnerView()])
    fireEvent.click(screen.getByRole('button', { name: /^Stop rm-/ }))
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument()
  })

  it.each([
    [{ registrationRetired: false, containerRemoved: true }, /runner registration in GitHub/],
    [{ registrationRetired: true, containerRemoved: null }, /has not confirmed that the container is gone/],
  ])('offers a cleanup retry (%o)', async (extra, text) => {
    vi.mocked(apiFetch).mockResolvedValue(undefined)
    show([runnerView({ state: 'finished', display: 'failed', endedAt: 2, ...extra })])
    expect(screen.getByText(text)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Retry cleanup/ }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/runners/rnr_1/cleanup', { method: 'POST' }))
  })

  it('updates rows from a snapshot event without a reload', () => {
    vi.mocked(apiFetch).mockResolvedValue(snapshot())
    function Live() {
      const { snapshot: current } = useAppState()
      return <RunnerList title="Runners" runners={current?.runners ?? []} empty="None." />
    }
    render(
      <MemoryRouter>
        <AppStateProvider>
          <Live />
        </AppStateProvider>
      </MemoryRouter>,
    )
    const source = instances[0]!
    act(() => source.emit('snapshot', snapshot({ runners: [runnerView()] })))
    expect(screen.getByText('idle', { selector: '.status' })).toBeInTheDocument()
    act(() => source.emit('snapshot', snapshot({ runners: [runnerView({ display: 'busy' }), runnerView({ id: 'rnr_2', name: 'rm-two' })] })))
    expect(rows()).toHaveLength(2)
    expect(screen.getByText('busy', { selector: '.status' })).toBeInTheDocument()
  })

  it('says when what it shows was last confirmed, and badges a lost job', () => {
    show([
      runnerView({
        state: 'busy',
        display: 'offline',
        contactLost: true,
        lastConfirmedAt: 1,
        interruption: { interrupted: true, cause: 'engine_restart', at: 2, run: { known: false, runsUrl: 'https://x.test/actions' } },
      }),
    ])
    expect(screen.getByText(/last known offline, at/i)).toBeInTheDocument()
    expect(screen.getByText('job interrupted')).toBeInTheDocument()
  })
})
