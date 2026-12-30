import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import JobResult from './JobResult'
import RunnerList from './RunnerList'
import { howItEnded, OUTCOMES } from './runnerState'
import { ApiError, apiFetch } from '../api/client'
import { AppStateProvider } from '../context/AppStateContext'
import { useAppState } from '../context/appStateStore'
import { installFakeEventSource, instances } from '../test/fakeEventSource'
import { capacityView, hostView, linuxHost, runnerView, snapshot, x64Offering } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { RunnerDisplay, RunnerOutcome, RunnerView, Snapshot } from '../../../shared/snapshot'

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

  it('shows how it ended, then the reason and what to do, under Details', () => {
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
    // Name, Host, For, State, Since, Details, Actions: the outcome and job columns are the recent list's alone.
    expect(cells).toHaveLength(7)
    expect([...cells[5]!.children].map((line) => line.textContent)).toEqual(['Ended: failed.', 'image_not_arm64: nope', 'Choose another image.'])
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

const LIVE_HEADERS = ['Name', 'Host', 'For', 'State', 'Since', 'Details', 'Actions']
const RECENT_HEADERS = ['Name', 'Host', 'For', 'State', 'Since', 'Runner outcome', 'Job result', 'Details', 'Actions']
const headers = () => screen.getAllByRole('columnheader').map((header) => header.textContent)
const RUN = 'https://github.com/octo/private-repo/actions/runs/11/job/22'
const ranJob = { known: true, runId: 11, jobId: 22, url: RUN, conclusion: 'success' } as const
const showRecent = (runners: RunnerView[]) =>
  render(
    <WithState initial={snapshot({ recentRunners: runners })}>
      <RunnerList title="Recent runners" runners={runners} recent />
    </WithState>,
  )
/** The text a component draws, alone on a page. */
const textOf = (node: React.ReactElement) => {
  const { container, unmount } = render(<MemoryRouter>{node}</MemoryRouter>)
  const text = container.textContent
  unmount()
  return text
}

/**
 * Every way a runner can have ended and still occupy a slot. The server lists a runner among the live ones while
 * it has not ended, or has ended (finished or failed) without its container confirmed removed: `containerRemoved`
 * false (known to be there) or null (its host never said). The registration may be left behind as well.
 */
const ENDED_BUT_LISTED: Array<[string, Partial<RunnerView>]> = [
  ['finished after a job, container still there', { state: 'finished', display: 'failed', outcome: 'finished_after_job', job: ranJob, containerRemoved: false, registrationRetired: true }],
  ['finished after a job that was never matched, container unconfirmed', { state: 'finished', display: 'finished', outcome: 'finished_after_job', containerRemoved: null, registrationRetired: true }],
  ['failed before a job, container unconfirmed', { state: 'failed', display: 'failed', outcome: 'failed', stateReason: 'exited_before_job: The runner exited (code 1) before taking a job.', whatToDo: 'Look at the worker\'s output on the host.', containerRemoved: null, registrationRetired: true }],
  ['failed during a job, container and registration still there', { state: 'failed', display: 'failed', outcome: 'failed', job: { ...ranJob, conclusion: null }, containerRemoved: false, registrationRetired: false }],
  ['retired before a job, container still there', { state: 'finished', display: 'failed', outcome: 'retired', stateReason: 'retired_drain', containerRemoved: false, registrationRetired: true }],
  ['stopped by the operator during a job, container unconfirmed', { state: 'failed', display: 'failed', outcome: 'stopped', stateReason: 'stopped_by_operator', job: { ...ranJob, url: null, conclusion: 'cancelled' }, containerRemoved: null, registrationRetired: null }],
]
const ended = (overrides: Partial<RunnerView>) => runnerView({ endedAt: 2, ...overrides })

describe('the Runners table, which lists the runners occupying a slot', () => {
  it.each<[RunnerDisplay, Partial<RunnerView>]>([
    ['starting', { state: 'starting' }],
    ['idle', {}],
    ['busy', { state: 'busy', job: ranJob }],
    ['draining', { retireRequestedAt: 1 }],
    ['offline', { contactLost: true }],
    ...ENDED_BUT_LISTED.map(([, runner]): [RunnerDisplay, Partial<RunnerView>] => [runner.display!, { endedAt: 2, ...runner }]),
  ])('has no "Runner outcome" or "Job result" column (%s %o)', (display, overrides) => {
    show([runnerView({ display, ...overrides })])
    expect(headers()).toEqual(LIVE_HEADERS)
    expect(within(rows()[0]!).getAllByRole('cell')).toHaveLength(LIVE_HEADERS.length)
    expect(screen.queryByRole('columnheader', { name: /runner outcome|job result/i })).toBeNull()
  })

  it('has no empty header, and as many cells in each row as headers', () => {
    show([runnerView(), ended(ENDED_BUT_LISTED[0]![1])])
    expect(headers().every((header) => header!.trim() !== '')).toBe(true)
    for (const row of rows()) expect(within(row).getAllByRole('cell')).toHaveLength(headers().length)
  })

  it.each<[RunnerDisplay, Partial<RunnerView>]>([
    ['starting', { state: 'starting' }],
    ['idle', {}],
    ['busy', { state: 'busy', job: ranJob }],
    ['draining', { retireRequestedAt: 1 }],
  ])('says nothing under Details for a %s runner: it has not ended', (display, overrides) => {
    show([runnerView({ display, ...overrides })])
    const details = within(rows()[0]!).getAllByRole('cell')[5]!
    expect(details).toBeEmptyDOMElement()
    expect(rows()[0]).not.toHaveTextContent(/Ended|Job result/)
    expect(howItEnded(runnerView({ display, ...overrides }))).toBeNull()
  })

  it.each(ENDED_BUT_LISTED)('says under Details how a runner ended that is still listed: %s', (_, overrides) => {
    const runner = ended(overrides)
    // What the recent list says of the same runner, in its two columns.
    showRecent([runner])
    const recent = within(rows()[0]!).getAllByRole('cell')
    const [outcome, job] = [recent[5]!.textContent!, recent[6]!.textContent!]
    cleanup()

    show([runner])
    const details = within(rows()[0]!).getAllByRole('cell')[5]!
    const first = details.firstElementChild!
    const said = howItEnded(runner)!
    // The same words, through the one helper and against the recent list's own cells.
    expect(said.outcome).toBe(OUTCOMES[runner.outcome as RunnerOutcome])
    expect(said.outcome).toBe(outcome)
    const jobSaid = said.job ? textOf(<JobResult job={said.job} />) : null
    if (jobSaid !== null) expect(jobSaid).toBe(job)
    expect(first.textContent).toBe(jobSaid === null ? `Ended: ${outcome}.` : `Ended: ${outcome}. Job result: ${job}.`)
    // A job is spoken of when one is known, or when the runner finished after one; never for a runner that took none.
    expect(said.job !== null).toBe(runner.job.known || runner.outcome === 'finished_after_job')
    // How it ended comes first; why it is still listed comes after, with everything Details already said.
    const lines = [...details.children].map((line) => line.textContent!)
    const why = lines.findIndex((line) => /Cleanup did not finish|has not confirmed that the container is gone/.test(line))
    expect(why).toBeGreaterThan(0)
    expect(why).toBe(lines.length - 1)
    if (runner.stateReason) expect(lines).toContain(runner.stateReason)
    if (runner.whatToDo) expect(lines).toContain(runner.whatToDo)
    expect(screen.getByRole('button', { name: `Retry cleanup of ${runner.name}` })).toBeInTheDocument()
  })

  it('in so many words: a runner that finished after a job whose container is still there', () => {
    show([ended(ENDED_BUT_LISTED[0]![1])])
    const details = within(rows()[0]!).getAllByRole('cell')[5]!
    expect([...details.children].map((line) => line.textContent)).toEqual([
      'Ended: finished after a job. Job result: run 11 · success.',
      'Cleanup did not finish. Still there: container on its host.',
    ])
    const link = within(details).getByRole('link', { name: 'run 11' })
    expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual([RUN, '_blank', 'noreferrer'])
  })

  it('in so many words: a runner that failed before a job, whose host never confirmed its container gone', () => {
    show([ended(ENDED_BUT_LISTED[2]![1])])
    const details = within(rows()[0]!).getAllByRole('cell')[5]!
    expect([...details.children].map((line) => line.textContent)).toEqual([
      'Ended: failed.',
      'exited_before_job: The runner exited (code 1) before taking a job.',
      "Look at the worker's output on the host.",
      'Its host has not confirmed that the container is gone.',
    ])
    expect(within(details).queryByRole('link')).toBeNull()
  })

  it('a run with no page is words, not a link; a lost job keeps its own line after how the runner ended', () => {
    show([ended({ ...ENDED_BUT_LISTED[5]![1], interruption: { interrupted: true, cause: 'operator_stop', at: 2, run: { known: false, runsUrl: 'https://github.com/octo/private-repo/actions' } } })])
    const details = within(rows()[0]!).getAllByRole('cell')[5]!
    const lines = [...details.children].map((line) => line.textContent!)
    expect(lines[0]).toBe('Ended: stopped by operator. Job result: run 11 · cancelled.')
    expect(within(details.firstElementChild as HTMLElement).queryByRole('link')).toBeNull()
    expect(lines[1]).toMatch(/^job interrupted/)
    expect(lines.at(-1)).toBe('Its host has not confirmed that the container is gone.')
  })
})

describe('the Recent runners table', () => {
  it('keeps "Runner outcome" and "Job result" as columns, and does not repeat them under Details', () => {
    showRecent([
      ended({ state: 'finished', display: 'finished', outcome: 'finished_after_job', job: ranJob, containerRemoved: true, registrationRetired: true }),
      ended({ id: 'rnr_2', name: 'rm-two', state: 'failed', display: 'failed', outcome: 'failed', stateReason: 'exited_before_job: nope', containerRemoved: true, registrationRetired: true }),
    ])
    expect(headers()).toEqual(RECENT_HEADERS)
    expect(rows().map((row) => within(row).getAllByRole('cell').slice(5, 8).map((cell) => cell.textContent))).toEqual([
      ['finished after a job', 'run 11 · success', ''],
      ['failed', 'unknown', 'exited_before_job: nope'],
    ])
    expect(screen.getByRole('link', { name: 'run 11' })).toHaveAttribute('href', RUN)
    expect(screen.queryByText(/^Ended:/)).toBeNull()
  })
})

describe('the runners table on a phone', () => {
  // No test here lays a page out: the style rules these classes carry are held in tests/runner-table.test.ts, and were measured in Chromium at 390.
  it('sits in the wrapper that scrolls inside its own card, and marks the Details cell that is kept wide enough to read', () => {
    show([runnerView(), ended(ENDED_BUT_LISTED[0]![1])])
    const table = screen.getByRole('table')
    expect(table).toHaveClass('runner-table')
    expect(table.parentElement).toHaveClass('runner-wrap')
    for (const row of rows()) expect(within(row).getAllByRole('cell')[5]).toHaveClass('runner-details')
  })
})
