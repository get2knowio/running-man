import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { JobView } from '../../../shared/cloud-view'
import { NOW } from '../test/fixtures'
import UnservedJobs from './UnservedJobs'
import { askKey, groupJobs, HIDDEN_KEY, ROWS_SHOWN } from './waitingJobs'

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

/** What the jobs of a list asked for: each said once, above its jobs, in a line that is not an item. */
const asks = (name = 'Jobs waiting more than two minutes') => [...screen.getByRole('list', { name }).querySelectorAll('li.job-ask')].map((line) => line.textContent)

describe('the list of waiting jobs', () => {
  it('says so when there is none', () => {
    render(<UnservedJobs jobs={[]} title="Jobs waiting more than two minutes" empty="None." />)
    expect(screen.getByText('None.')).toBeInTheDocument()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('gives for each job what it asked for, its labels, how long it has waited, and a link that opens GitHub in a new tab', () => {
    render(
      <UnservedJobs
        title="Jobs waiting more than two minutes"
        empty="None."
        jobs={[
          { repository: 'octo/private-repo', jobId: 1, labels: ['self-hosted', 'linux', 'ARM64', 'running-man-mac'], askedFor: 'own', askedForName: null, workflowName: 'ci', since: NOW - 7_500_000, waitedMs: 7_500_000, url: 'https://github.com/octo/private-repo/actions/runs/1/job/1', eligible: [], noHostOffers: false, ask: 'own', state: 'queued' },
          { repository: 'octo/private-repo', jobId: 2, labels: ['gone'], askedFor: 'dst:dst_removed', askedForName: null, workflowName: 'old', since: NOW, waitedMs: 130_000, url: null, eligible: [], noHostOffers: false, ask: 'unknown', state: 'queued' },
        ]}
      />
    )
    const items = within(screen.getByRole('list', { name: 'Jobs waiting more than two minutes' })).getAllByRole('listitem')
    // What it asked for stands once above it, and is not an item of the list.
    expect(asks()).toEqual(['For your own runners (self-hosted, linux, ARM64, running-man-mac)'])
    expect(items[0]!.textContent).toBe('ci · waiting 2 hours 5 minutes · open in GitHub')
    const link = within(items[0]!).getByRole('link', { name: 'open in GitHub' })
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noreferrer')
    // A label of a destination that was removed is a label nobody knows: said so, in its own group.
    expect(items).toHaveLength(1)
    const unknown = within(screen.getByRole('list', { name: 'Jobs that asked for a label Running Man does not know' })).getByRole('listitem')
    expect(asks('Jobs that asked for a label Running Man does not know')).toEqual(['Label not known: gone'])
    expect(unknown.textContent).toBe('old · waiting 2 minutes')
    expect(within(unknown).queryByRole('link')).toBeNull()
  })

  it('names each job’s repository when several are served, and none when one is', () => {
    const job = (jobId: number, repository: string) => ({ repository, jobId, labels: ['self-hosted', 'linux', 'X64'], askedFor: 'other', askedForName: null, workflowName: 'x64 tests', since: NOW - 300_000, waitedMs: 300_000, url: null, eligible: [], noHostOffers: true, ask: 'no_host' as const, state: 'queued' as const })
    const { rerender } = render(<UnservedJobs title="Jobs waiting more than two minutes" empty="None." jobs={[job(1, 'octo/private-repo'), job(2, 'acme/api')]} showRepository />)
    const lines = () => within(screen.getByRole('list', { name: 'Jobs waiting more than two minutes' })).getAllByRole('listitem').map((item) => item.textContent)
    expect(lines()).toEqual(['octo/private-repo · x64 tests · waiting 5 minutes', 'acme/api · x64 tests · waiting 5 minutes'])
    // Two repositories asked for the same thing: it is said once, above both.
    expect(asks()).toEqual(['No host offers self-hosted, linux, X64'])
    rerender(<UnservedJobs title="Jobs waiting more than two minutes" empty="None." jobs={[job(1, 'octo/private-repo')]} />)
    expect(lines()).toEqual(['x64 tests · waiting 5 minutes'])
    expect(asks()).toEqual(['No host offers self-hosted, linux, X64'])
  })
})

/**
 * The design, stated:
 * - identical asks (one repository, one workflow, one set of labels) are one row with a count and the longest wait;
 * - jobs the own runners should be taking come first, the longest wait first, then those no host offers;
 *   a label nobody knows is a closed group of its own; a job waiting for a cloud runner is never a row;
 * - at most five rows show; "N more" opens the rest in place, in a labelled region of fixed height that
 *   the keyboard reaches and that scrolls by itself, so the card never grows past it;
 * - a row describes a job still queued at GitHub, so nothing is deleted. A finding that is not about a job
 *   the own runners should take can be hidden, in this browser, until it goes away; "N hidden · show" brings
 *   all back; one that went away and comes back shows again. A job the own runners should be taking cannot
 *   be hidden: it names the hosts that could run it and why each does not.
 */
describe('a long list of waiting jobs is bounded', () => {
  let next = 0
  const job = (overrides: Partial<JobView> = {}): JobView => ({
    repository: 'octo/private-repo', jobId: ++next, labels: ['self-hosted', 'windows'], askedFor: 'other', askedForName: null, workflowName: 'win', since: NOW - 300_000, waitedMs: 300_000, url: null, eligible: [], noHostOffers: true, ask: 'no_host', state: 'queued',
    ...overrides,
  })
  const own = (overrides: Partial<JobView> = {}) => job({ labels: ['self-hosted', 'linux', 'ARM64'], askedFor: 'own', workflowName: 'ci', eligible: [{ hostId: 'host_1', name: 'Build Mac', reason: 'all_busy' }], noHostOffers: false, ask: 'own', ...overrides })
  const TITLE = 'Jobs waiting more than two minutes'
  const rows = (name = TITLE) => within(screen.getByRole('list', { name })).getAllByRole('listitem')
  const show = (jobs: JobView[], showRepository = true) => render(<UnservedJobs title={TITLE} empty="None." jobs={jobs} showRepository={showRepository} dismissible />)
  /** Eight different findings that no host offers, in two repositories. */
  const many = () => Array.from({ length: 8 }, (_, index) => job({ repository: index % 2 ? 'acme/api' : 'octo/private-repo', workflowName: `wf ${index}`, waitedMs: 200_000 + index * 60_000 }))

  it('groups identical asks into one row with a count and the longest wait, whatever the order and letter case of the labels', () => {
    show([
      job({ waitedMs: 180_000, url: 'https://github.com/octo/private-repo/actions/runs/1/job/1' }),
      job({ waitedMs: 3_900_000, labels: ['Windows', 'self-hosted'], url: 'https://github.com/octo/private-repo/actions/runs/1/job/2' }),
      job({ waitedMs: 600_000 }),
      // Another workflow, another repository and another label set are each another ask.
      job({ workflowName: 'other' }),
      job({ repository: 'acme/api' }),
      job({ labels: ['self-hosted', 'windows', 'gpu'] }),
    ])
    expect(rows()).toHaveLength(4)
    expect(rows()[0]!.textContent).toBe('octo/private-repo · win · 3 jobs · the oldest waiting 1 hour 5 minutes · open in GitHub · hide')
    // Three rows asked for one thing and stand under it; the fourth asked for another.
    expect(asks()).toEqual(['No host offers Windows, self-hosted', 'No host offers self-hosted, windows, gpu'])
    expect([...screen.getByRole('list', { name: TITLE }).children].map((line) => (line.matches('.job-ask') ? 'ask' : 'job'))).toEqual(['ask', 'job', 'job', 'job', 'ask', 'job'])
    // The link is the longest-waiting job's.
    expect(within(rows()[0]!).getByRole('link', { name: 'open in GitHub' })).toHaveAttribute('href', 'https://github.com/octo/private-repo/actions/runs/1/job/2')
    expect(rows()[1]).not.toHaveTextContent('jobs ·')
  })

  it('names which of the workflow\'s jobs wait when they are few, each once, and leaves the count to say it when they are many or not known', () => {
    show([
      job({ jobName: 'lint', waitedMs: 600_000 }),
      job({ jobName: 'unit', waitedMs: 300_000 }),
      job({ jobName: 'lint', waitedMs: 200_000 }),
      // Four different names are not spelt out; a job whose name the server does not hold adds none.
      ...['a', 'b', 'c', 'd'].map((jobName) => job({ workflowName: 'matrix', jobName })),
      job({ workflowName: 'old' }),
      job({ workflowName: null, jobName: 'deploy' }),
    ], false)
    expect(rows().map((row) => row.textContent!.split(' · the oldest')[0]!.split(' · waiting')[0])).toEqual(['win · lint, unit · 3 jobs', 'matrix · 4 jobs', 'old', 'deploy'])
  })

  it('puts the jobs the own runners should be taking first, the longest wait first, then those no host offers', () => {
    show([job({ waitedMs: 9_000_000 }), own({ waitedMs: 200_000, workflowName: 'late' }), job({ workflowName: 'win 2', waitedMs: 400_000 }), own({ waitedMs: 800_000, workflowName: 'early' })], false)
    expect(rows().map((row) => row.textContent!.split(' · ')[0])).toEqual(['early', 'late', 'win', 'win 2'])
    // Why a job the own runners should take is still waiting is said on its row.
    expect(asks()).toEqual(['For your own runners (self-hosted, linux, ARM64) · could run on: Build Mac (every runner busy or still starting).', 'No host offers self-hosted, windows'])
    for (const row of rows()) expect(row).not.toHaveTextContent(/could run on|no host offers/i)
  })

  it('never lists a job that waits for a cloud runner', () => {
    show([job({ labels: ['forge-2vcpu-ubuntu-2404-arm'], askedForName: 'Forge', workflowName: 'validate', noHostOffers: false, ask: 'cloud' })])
    expect(screen.queryByRole('list')).toBeNull()
    expect(screen.getByText('None.')).toBeInTheDocument()
    expect(screen.queryByText(/no host offers/i)).toBeNull()
  })

  it(`shows at most ${ROWS_SHOWN} rows, with the rest behind "N more"`, () => {
    show(many())
    expect(ROWS_SHOWN).toBe(5)
    expect(rows()).toHaveLength(5)
    expect(rows()[0]).toHaveTextContent('wf 7')
    expect(screen.queryByRole('region')).toBeNull()
    expect(screen.getByRole('button', { name: '3 more' })).toHaveAttribute('aria-expanded', 'false')
    // Five or fewer: no control.
    cleanup()
    show(many().slice(0, 5))
    expect(rows()).toHaveLength(5)
    expect(screen.queryByRole('button', { name: /more/ })).toBeNull()
  })

  it('opens the rest in place, in a labelled region the keyboard reaches and that scrolls by itself', () => {
    show(many())
    fireEvent.click(screen.getByRole('button', { name: '3 more' }))
    const region = screen.getByRole('region', { name: 'Jobs waiting more than two minutes: all 8' })
    expect(region).toHaveAttribute('tabindex', '0')
    expect(region).toHaveClass('job-scroll')
    expect(within(region).getAllByRole('listitem')).toHaveLength(8)
    // The scroll is the browser's own: nothing listens to the wheel or to touch. Its fixed height is the style sheet's (tests/job-scroll.test.ts).
    for (const handler of ['onwheel', 'ontouchmove', 'onscroll']) expect((region as unknown as Record<string, unknown>)[handler]).toBeNull()
    const fewer = screen.getByRole('button', { name: 'Show fewer' })
    expect(fewer).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(fewer)
    expect(screen.queryByRole('region')).toBeNull()
    expect(rows()).toHaveLength(5)
  })

  it('opened, the region is no taller than the five rows were: the card does not grow', () => {
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 412 })
    try {
      show(many())
      fireEvent.click(screen.getByRole('button', { name: '3 more' }))
      expect(screen.getByRole('region')).toHaveStyle({ maxHeight: '412px' })
    } finally {
      if (height) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height)
    }
  })

  it('at 390 wide nothing in a row has a width of its own, and a long label breaks instead of widening the card', () => {
    window.innerWidth = 390
    show([job({ labels: ['self-hosted', 'a-very-long-label-that-no-host-carries-and-has-no-space-in-it-at-all'], workflowName: 'long' }), ...many()])
    expect(rows()).toHaveLength(5)
    for (const element of screen.getByRole('list', { name: TITLE }).querySelectorAll('*')) expect(element.getAttribute('style')).toBeNull()
    // That a long label breaks, and that the region has no width of its own, is the style sheet's (tests/job-scroll.test.ts).
    window.innerWidth = 1024
  })

  it('hides a finding that is not for the own runners to take, keeps it hidden over a reload, and brings it back on "show"', () => {
    const jobs = [job(), job({ workflowName: 'other' }), job({ labels: ['gpu-box'], ask: 'unknown', workflowName: 'train' })]
    const { unmount } = show(jobs)
    expect(rows()).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Hide win in octo/private-repo' }))
    expect(rows().map((row) => row.textContent)).toEqual([expect.stringContaining('other')])
    expect(screen.getByLabelText('Hidden findings')).toHaveTextContent('1 hidden · show')
    // Kept in this browser, by a hash of the repository and the ask: no job id, no name.
    expect(JSON.parse(window.localStorage.getItem(HIDDEN_KEY)!)).toEqual([askKey(jobs[0]!)])
    expect(askKey(jobs[0]!)).toMatch(/^[0-9a-f]{8}$/)
    // A label nobody knows can be hidden too.
    fireEvent.click(screen.getByRole('button', { name: 'Hide train in octo/private-repo' }))
    expect(screen.queryByRole('list', { name: 'Jobs that asked for a label Running Man does not know' })).toBeNull()
    expect(screen.getByLabelText('Hidden findings')).toHaveTextContent('2 hidden · show')
    unmount()
    // Reloaded, with another job of the same ask queued meanwhile: still hidden.
    show([...jobs, job({ waitedMs: 130_000 })])
    expect(rows()).toHaveLength(1)
    expect(screen.queryByText('None.')).toBeNull()
    fireEvent.click(within(screen.getByLabelText('Hidden findings')).getByRole('button', { name: 'show' }))
    expect(rows()).toHaveLength(2)
    expect(screen.getByRole('list', { name: 'Jobs that asked for a label Running Man does not know' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Hidden findings')).toBeNull()
    expect(window.localStorage.getItem(HIDDEN_KEY)).toBeNull()
  })

  it('shows a hidden finding again when it went away and came back', () => {
    const finding = job()
    const { rerender } = show([finding, job({ workflowName: 'other' })])
    fireEvent.click(screen.getByRole('button', { name: 'Hide win in octo/private-repo' }))
    expect(rows()).toHaveLength(1)
    // Its job ran or was cancelled: the finding is gone, and so is the memory of having hidden it.
    rerender(<UnservedJobs title={TITLE} empty="None." jobs={[]} showRepository dismissible />)
    expect(screen.queryByLabelText('Hidden findings')).toBeNull()
    expect(window.localStorage.getItem(HIDDEN_KEY)).toBeNull()
    rerender(<UnservedJobs title={TITLE} empty="None." jobs={[job()]} showRepository dismissible />)
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toHaveTextContent('octo/private-repo · win · waiting 5 minutes')
    expect(asks()).toEqual(['No host offers self-hosted, windows'])
  })

  it('says what was asked for once per ask, however many repositories asked for it, and the heading of a block cut by "N more" stays with its rows', () => {
    // Six repositories wait for one set of labels, one for another, and one job is for the own runners.
    show([
      ...['api', 'web', 'search', 'docs', 'ios', 'cli'].map((name, index) => job({ repository: `acme/${name}`, labels: ['self-hosted', 'linux', 'X64', 'gpu'], workflowName: 'x64 tests', waitedMs: 900_000 - index * 1_000 })),
      job({ repository: 'acme/gateway', labels: ['self-hosted', 'linux', 'X64'], workflowName: 'release', waitedMs: 950_000 }),
      own({ repository: 'labs/tools', workflowName: 'lint' }),
    ])
    // Own runners first, then each ask in the order of its longest wait; five job rows in all.
    expect(asks()).toEqual([
      'For your own runners (self-hosted, linux, ARM64) · could run on: Build Mac (every runner busy or still starting).',
      'No host offers self-hosted, linux, X64',
      'No host offers self-hosted, linux, X64, gpu',
    ])
    expect(rows().map((row) => row.textContent!.split(' · ')[0])).toEqual(['labs/tools', 'acme/gateway', 'acme/api', 'acme/web', 'acme/search'])
    expect(screen.getByText(/the job waits in GitHub’s queue/)).toBeInTheDocument()
    expect(screen.getAllByText(/No host offers/).filter((line) => line.matches('li'))).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: '3 more' }))
    expect(asks()).toHaveLength(3)
    expect(rows()).toHaveLength(8)
  })

  it('offers no way to hide a job the own runners should be taking, and none where hiding is not offered', () => {
    const { unmount } = show([own(), job()])
    expect(within(rows()[0]!).queryByRole('button')).toBeNull()
    expect(within(rows()[1]!).getByRole('button', { name: 'Hide win in octo/private-repo' })).toBeInTheDocument()
    unmount()
    render(<UnservedJobs title="Jobs the switch did not route" empty="None." jobs={[job({ state: 'in_progress', ask: 'cloud', askedForName: 'Forge', labels: ['forge-2vcpu'] })]} record />)
    expect(screen.queryByRole('button')).toBeNull()
    // A record says what became of the job, never that it waits.
    expect(rows('Jobs the switch did not route')[0]).toHaveTextContent('win · asked for Forge (forge-2vcpu) · started, queued 5 minutes ago')
    // Its heading is the line that opens it: it is not said twice.
    expect(screen.queryByText('Jobs the switch did not route')).toBeNull()
  })

  it('a hash of an ask does not depend on the order, the repetition or the letter case of its labels', () => {
    const base = { repository: 'octo/private-repo', workflowName: 'win' }
    expect(askKey({ ...base, labels: ['self-hosted', 'Windows', 'windows'] })).toBe(askKey({ ...base, labels: ['WINDOWS', 'Self-Hosted'] }))
    expect(askKey({ ...base, labels: ['self-hosted'] })).not.toBe(askKey({ ...base, labels: ['self-hosted', 'windows'] }))
    expect(askKey({ ...base, repository: 'acme/api', labels: ['self-hosted'] })).not.toBe(askKey({ ...base, labels: ['self-hosted'] }))
    expect(groupJobs([job(), job(), job({ workflowName: null })]).map((group) => group.jobs)).toEqual([2, 1])
  })
})
