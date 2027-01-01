import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import HostList from './HostList'
import JobResult from './JobResult'
import RunnerList from './RunnerList'
import { howItEnded, OUTCOMES } from './runnerState'
import { hostView, runnerView, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { RunnerDisplay, RunnerOutcome, RunnerView } from '../../../shared/snapshot'

afterEach(cleanup)

/** The runners occupying a slot, as the home page lists them: under their host. */
const show = (runners: RunnerView[]) => render(<WithState initial={snapshot({ hosts: [hostView()], runners })}><HostList /></WithState>)
const showRecent = (runners: RunnerView[]) => render(<WithState initial={snapshot({ recentRunners: runners })}><RunnerList title="Recent runners" runners={runners} /></WithState>)
const line = (runner: RunnerView) => screen.getByRole('link', { name: runner.name }).closest('li')!
const detail = (runner: RunnerView) => line(runner).querySelector('.runner-line-detail')
const RUN = 'https://github.com/octo/private-repo/actions/runs/11/job/22'
const ranJob = { known: true, runId: 11, jobId: 22, url: RUN, conclusion: 'success' } as const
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

describe('the runners under a host, which are the runners occupying a slot', () => {
  it.each<[RunnerDisplay, Partial<RunnerView>]>([
    ['starting', { state: 'starting' }],
    ['idle', {}],
    ['busy', { state: 'busy', job: ranJob }],
    ['draining', { retireRequestedAt: 1 }],
    ['offline', { contactLost: true }],
    ...ENDED_BUT_LISTED.map(([, runner]): [RunnerDisplay, Partial<RunnerView>] => [runner.display!, { endedAt: 2, ...runner }]),
  ])('have no "Runner outcome" or "Job result" column: they are a list, not a table (%s %o)', (display, overrides) => {
    const runner = runnerView({ display, ...overrides })
    show([runner])
    expect(screen.getByRole('list', { name: 'Runners on Build Mac' })).toContainElement(line(runner))
    expect(screen.queryByRole('columnheader')).toBeNull()
    expect(screen.queryByText(/^(Runner outcome|Job result)$/)).toBeNull()
  })

  it.each<[RunnerDisplay, Partial<RunnerView>]>([
    ['starting', { state: 'starting' }],
    ['idle', {}],
    ['busy', { state: 'busy', job: ranJob }],
    ['draining', { retireRequestedAt: 1 }],
  ])('say nothing more for a %s runner: it has not ended', (display, overrides) => {
    const runner = runnerView({ display, ...overrides })
    show([runner])
    expect(detail(runner)).toBeNull()
    expect(line(runner)).not.toHaveTextContent(/Ended|Job result/)
    expect(howItEnded(runner)).toBeNull()
  })

  it.each(ENDED_BUT_LISTED)('say how a runner ended that is still listed: %s', (_, overrides) => {
    const runner = ended(overrides)
    // What the recent list says of the same runner, in its two columns.
    showRecent([runner])
    const recent = within(screen.getAllByRole('row')[1]!).getAllByRole('cell')
    const [outcome, job] = [recent[5]!.textContent!, recent[6]!.textContent!]
    cleanup()

    show([runner])
    const details = detail(runner)!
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
    // How it ended comes first; why it is still listed comes after, with everything else there is to say.
    const lines = [...details.children].map((entry) => entry.textContent!)
    const why = lines.findIndex((entry) => /Cleanup did not finish|has not confirmed that the container is gone/.test(entry))
    expect(why).toBeGreaterThan(0)
    expect(why).toBe(lines.length - 1)
    if (runner.stateReason) expect(lines).toContain(runner.stateReason)
    if (runner.whatToDo) expect(lines).toContain(runner.whatToDo)
    // What may be done about it is on the same line; a runner that has ended is not offered Stop.
    expect(within(line(runner)).getByRole('button', { name: `Retry cleanup of ${runner.name}` })).toBeInTheDocument()
    expect(within(line(runner)).queryByRole('button', { name: `Stop ${runner.name}` })).toBeNull()
  })

  it('in so many words: a runner that finished after a job whose container is still there', () => {
    const runner = ended(ENDED_BUT_LISTED[0]![1])
    show([runner])
    expect([...detail(runner)!.children].map((entry) => entry.textContent)).toEqual([
      'Ended: finished after a job. Job result: run 11 · success.',
      'Cleanup did not finish. Still there: container on its host.',
    ])
    const link = within(detail(runner) as HTMLElement).getByRole('link', { name: 'run 11' })
    expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual([RUN, '_blank', 'noreferrer'])
  })

  it('in so many words: a runner that failed before a job, whose host never confirmed its container gone', () => {
    const runner = ended(ENDED_BUT_LISTED[2]![1])
    show([runner])
    expect([...detail(runner)!.children].map((entry) => entry.textContent)).toEqual([
      'Ended: failed.',
      'exited_before_job: The runner exited (code 1) before taking a job.',
      "Look at the worker's output on the host.",
      'Its host has not confirmed that the container is gone.',
    ])
    expect(within(detail(runner) as HTMLElement).queryByRole('link')).toBeNull()
  })

  it('a run with no page is words, not a link; a lost job keeps its own line after how the runner ended', () => {
    const runner = ended({ ...ENDED_BUT_LISTED[5]![1], interruption: { interrupted: true, cause: 'operator_stop', at: 2, run: { known: false, runsUrl: 'https://github.com/octo/private-repo/actions' } } })
    show([runner])
    const lines = [...detail(runner)!.children].map((entry) => entry.textContent!)
    expect(lines[0]).toBe('Ended: stopped by operator. Job result: run 11 · cancelled.')
    expect(within(detail(runner)!.firstElementChild as HTMLElement).queryByRole('link')).toBeNull()
    expect(lines[1]).toMatch(/^job interrupted/)
    expect(lines.at(-1)).toBe('Its host has not confirmed that the container is gone.')
  })
})

describe('a busy runner under its host', () => {
  it('says its job’s own name beside the workflow', () => {
    const runner = runnerView({ id: 'rnr_9', name: 'rm-named', state: 'busy', display: 'busy', jobFrom: { repository: 'octo/private-repo', workflow: 'Build and test', job: 'unit (node 22)', url: RUN } })
    show([runner])
    expect(screen.getByRole('link', { name: 'Build and test · unit (node 22)', hidden: true })).toHaveAttribute('href', RUN)
  })

  // #302: a name too long for its two lines is cut, so the whole of it is the title of what is shown.
  it('carries the whole of its repository and job as a title, and an idle one what it is ready for', () => {
    const long = 'Build, lint and integration tests (linux arm64)'
    const busy = runnerView({ id: 'rnr_9', name: 'rm-named', state: 'busy', display: 'busy', jobFrom: { repository: 'octo/private-repo', workflow: long, job: 'unit (node 22)', url: RUN } })
    const idle = runnerView({ id: 'rnr_8', name: 'rm-idle' })
    show([busy, idle])
    const serves = line(busy).querySelector('.runner-serves')!
    expect(serves).toHaveAttribute('title', `octo/private-repo · ${long} · unit (node 22)`)
    expect(serves).toHaveTextContent(`octo/private-repo · ${long} · unit (node 22)`)
    expect(line(idle).querySelector('.runner-serves')).toHaveAttribute('title', 'ready for octo/private-repo')
  })
})
