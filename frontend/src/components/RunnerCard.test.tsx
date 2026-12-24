import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import RunnerCard from './RunnerCard'
import { ApiError, apiFetch } from '../api/client'
import { AppStateProvider } from '../context/AppStateContext'
import { installFakeEventSource, instances } from '../test/fakeEventSource'
import { runnerView, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { RunnerState, Snapshot } from '../../../shared/snapshot'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => {
  vi.mocked(apiFetch).mockReset()
  installFakeEventSource()
})
afterEach(cleanup)

const show = (value: Snapshot) => render(<WithState initial={value}><RunnerCard /></WithState>)
const startButton = () => screen.getByRole('button', { name: 'Start one runner' })

describe('RunnerCard', () => {
  it('starts one runner with a single click', async () => {
    vi.mocked(apiFetch).mockResolvedValue(snapshot({ activeRunner: runnerView({ state: 'requested' }) }))
    show(snapshot())
    fireEvent.click(startButton())
    await waitFor(() => expect(startButton()).toBeDisabled())
    expect(apiFetch).toHaveBeenCalledWith('/api/runners', { method: 'POST' })
  })

  it('is disabled while a runner is active and says why', () => {
    show(snapshot({ activeRunner: runnerView() }))
    expect(startButton()).toBeDisabled()
    expect(startButton()).toHaveAccessibleDescription(/one runner at a time/i)
  })

  it.each([
    [{ repo: null }, /select a repository/i],
    [{ host: null }, /pair a mac/i],
    [{ host: { ...snapshot().host!, inContact: false } }, /not in contact/i],
  ])('explains what is missing', (overrides, text) => {
    show(snapshot(overrides))
    expect(startButton()).toBeDisabled()
    expect(startButton()).toHaveAccessibleDescription(text)
  })

  it.each<[RunnerState, string]>([
    ['requested', 'starting'],
    ['verifying', 'starting'],
    ['starting', 'starting'],
    ['waiting', 'waiting'],
    ['busy', 'busy'],
    ['finished', 'finished'],
    ['failed', 'failed'],
  ])('renders %s as %s', (state, label) => {
    const ended = state === 'finished' || state === 'failed'
    const runner = runnerView({ state, endedAt: ended ? 2 : null, stateReason: state === 'failed' ? 'image_not_arm64: nope' : null })
    show(snapshot(ended ? { recentRunners: [runner] } : { activeRunner: runner }))
    expect(screen.getByText(label, { selector: '.status' })).toBeInTheDocument()
    if (state === 'failed') expect(screen.getByText('image_not_arm64: nope')).toBeInTheDocument()
    expect(screen.getByText('Build Mac')).toBeInTheDocument()
    expect(screen.getByText(/ghcr.io\/actions\/actions-runner:latest · aaaaaaaaaaaa/)).toBeInTheDocument()
  })

  it('asks before abandoning a job', async () => {
    vi.mocked(apiFetch).mockResolvedValue(undefined)
    show(snapshot({ activeRunner: runnerView({ state: 'busy' }) }))
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(apiFetch).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Stop and abandon job' }))
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/api/runners/rnr_1/stop', { method: 'POST', body: '{"confirmBusy":true}' })
    )
  })

  it('asks when the server finds the runner busy', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(new ApiError(409, 'confirm_required', 'A job is in progress.'))
    show(snapshot({ activeRunner: runnerView() }))
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument()
  })

  it('offers a retry when cleanup did not finish', async () => {
    vi.mocked(apiFetch).mockResolvedValue(undefined)
    show(snapshot({ recentRunners: [runnerView({ state: 'finished', endedAt: 2, containerRemoved: true, registrationRetired: false })] }))
    expect(screen.getByRole('alert')).toHaveTextContent('runner registration in GitHub')
    expect(screen.getByText('failed', { selector: '.status' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry cleanup' }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/runners/rnr_1/cleanup', { method: 'POST' }))
  })

  it('says when the Mac never confirmed that the container is gone', () => {
    show(snapshot({ recentRunners: [runnerView({ state: 'failed', endedAt: 2, containerRemoved: null, registrationRetired: true })] }))
    expect(screen.getByText(/has not confirmed that the container is gone/i)).toBeInTheDocument()
  })

  it('updates from a snapshot event without a reload', async () => {
    vi.mocked(apiFetch).mockResolvedValue(snapshot())
    render(
      <MemoryRouter>
        <AppStateProvider>
          <RunnerCard />
        </AppStateProvider>
      </MemoryRouter>
    )
    const source = instances[0]!
    expect(source.url).toBe('/api/events')
    act(() => source.emit('snapshot', snapshot({ activeRunner: runnerView({ state: 'waiting' }) })))
    expect(screen.getByText('waiting', { selector: '.status' })).toBeInTheDocument()
    act(() => source.emit('snapshot', snapshot({ activeRunner: runnerView({ state: 'busy' }) })))
    expect(screen.getByText('busy', { selector: '.status' })).toBeInTheDocument()
  })
})
