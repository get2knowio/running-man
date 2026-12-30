import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import Dashboard from './Dashboard'
import { apiFetch } from '../api/client'
import { capacityView, cloudView, hostView, linuxHost, runnerView, snapshot, x64Offering } from '../test/fixtures'
import { emptyActivity } from '../test/activity'
import { WithState } from '../test/WithState'
import type { Snapshot } from '../../../shared/snapshot'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => {
  vi.mocked(apiFetch).mockReset()
  // The one stand-in answers by address: the activity record is asked for by the panel at the top of the page.
  vi.mocked(apiFetch).mockImplementation(async (path: string) => (path.startsWith('/api/activity') ? emptyActivity() : cloudView()))
})
afterEach(cleanup)

async function show(value: Snapshot) {
  render(<WithState initial={value}><Dashboard /></WithState>)
  await screen.findByText(/Jobs are those of octo\/private-repo only/)
}
const rail = () => within(screen.getByRole('list', { name: 'The pool in all' })).getAllByRole('listitem').map((item) => item.textContent)

describe('the dashboard of a pool', () => {
  it('with nothing registered, says so once and offers the pairing; no host, capacity or count is made up', async () => {
    await show(snapshot({ hosts: [], pool: { hosts: 0, hostCeiling: 16, runners: { wanted: 0, idle: 0, busy: 0 } } }))
    expect(screen.getByRole('heading', { name: 'Nothing has registered yet' })).toBeInTheDocument()
    // 014: the header states the landscape; hosts and repositories are in its line, runners and waiting jobs in the rail.
    expect(screen.getByText('0 hosts · 0 runners · no repository served')).toBeInTheDocument()
    expect(rail()).toEqual(['0runners', '0busy', '0idle', '0jobs waiting'])
    expect(screen.queryByText(/^Capacity ·/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull()
    expect(screen.queryByRole('list', { name: /^Runners on/ })).toBeNull()
  })

  it('with two hosts, shows each with its own capacity, the totals of the pool, and whose runner is whose', async () => {
    const mac = hostView({ capacity: capacityView({ enabled: true, everEnabled: true, status: 'idle', sentence: 'Ready — 1 idle.', actual: { starting: 0, idle: 1, busy: 0 }, occupied: 1 }) })
    const rack = linuxHost({
      offerings: [x64Offering({ capacity: capacityView({ status: 'draining', everEnabled: true, sentence: 'Draining — waiting for 1 job.', target: 2, localMax: 2, waitingFor: ['the job running on rm-rack-01-zzz999'] }) })],
    })
    await show(
      snapshot({
        hosts: [mac, rack],
        pool: { hosts: 2, hostCeiling: 16, runners: { wanted: 1, idle: 1, busy: 1 } },
        runners: [
          runnerView(),
          runnerView({ id: 'rnr_2', name: 'rm-rack-01-zzz999', hostId: 'host_2', hostName: 'rack-01', offering: 'linux/x64/docker-container', state: 'busy', display: 'busy' }),
        ],
      })
    )
    expect(screen.getByRole('heading', { name: '2 runners on 2 hosts' })).toBeInTheDocument()
    expect(screen.getByText('2 hosts · 2 runners · no repository served')).toBeInTheDocument()
    expect(rail()).toEqual(['2runners', '1busy', '1idle', '0jobs waiting'])
    // One is drained while the other serves: each says its own state.
    const [first, second] = [screen.getByRole('heading', { name: 'Build Mac', level: 2 }).closest('section')!, screen.getByRole('heading', { name: 'rack-01', level: 2 }).closest('section')!]
    expect(within(first).getByRole('status')).toHaveTextContent('Ready — 1 idle.')
    expect(within(first).getByRole('button', { name: 'Drain' })).toBeEnabled()
    expect(within(second).getByRole('status')).toHaveTextContent('Draining — waiting for 1 job.')
    expect(within(second).getByRole('button', { name: 'Resume with 2' })).toBeEnabled()
    // Hosts come first, in the order they were paired; the runners name their host.
    const headings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)
    // The activity of the pool stands above them (0.9.0).
    expect(headings.slice(0, 4)).toEqual(['Activity', '2 runners on 2 hosts', 'Build Mac', 'rack-01'])
    // 014: each runner stands under its host instead of naming it in a table.
    const under = (host: string) => within(screen.getByRole('list', { name: `Runners on ${host}` })).getAllByRole('link').map((link) => link.textContent)
    expect([under('Build Mac'), under('rack-01')]).toEqual([['rm-build-mac-abc123'], ['rm-rack-01-zzz999']])
  })

  it('has no "Runner outcome" or "Job result" among the runners under a host, where a still-listed runner says how it ended, and keeps both among Recent runners', async () => {
    const job = { known: true, runId: 11, jobId: 22, url: 'https://github.com/octo/private-repo/actions/runs/11/job/22', conclusion: 'success' } as const
    const stuck = runnerView({ id: 'rnr_2', name: 'rm-stuck', state: 'finished', display: 'failed', outcome: 'finished_after_job', endedAt: 2, job, containerRemoved: false, registrationRetired: true })
    await show(snapshot({ runners: [runnerView(), stuck], recentRunners: [stuck] }))
    const live = screen.getByRole('list', { name: 'Runners on Build Mac' })
    const recent = within(screen.getByRole('heading', { name: 'Recent runners' }).closest('section')!)
    // The only table of runners on the page is the recent one, and it alone has the two columns.
    expect(screen.getAllByRole('columnheader', { name: /^(Runner outcome|Job result)$/ })).toHaveLength(2)
    expect(recent.getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Name', 'Host', 'For', 'State', 'Since', 'Runner outcome', 'Job result', 'Details', 'Actions'])
    expect(within(live).queryByText(/Runner outcome/)).toBeNull()
    // The idle runner says nothing new; the one whose cleanup did not finish says how it ended, then why it is still listed.
    const [idle, ended] = within(live).getAllByRole('listitem')
    expect(idle!.querySelector('.runner-line-detail')).toBeNull()
    expect(ended!.querySelector('.runner-line-detail')!.textContent).toBe('Ended: finished after a job. Job result: run 11 · success.Cleanup did not finish. Still there: container on its host.')
    expect(within(ended!).getByRole('button', { name: 'Retry cleanup of rm-stuck' })).toBeInTheDocument()
    // The same words as its row among the recent runners.
    expect(within(recent.getAllByRole('row')[1]!).getAllByRole('cell').map((cell) => cell.textContent).slice(5, 8)).toEqual(['finished after a job', 'run 11 · success', 'Cleanup did not finish. Still there: container on its host.'])
  })

  it('shows what the last revocation left, apart from the hosts that remain', async () => {
    await show(snapshot({ hosts: [linuxHost()], lastRevocation: { at: 0, hostName: 'Build Mac', withdrawn: 1, outstanding: [], hostSteps: ['running-man-worker cleanup'] } }))
    expect(screen.getByRole('heading', { name: 'Revoked: Build Mac' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '0 runners on 1 host' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Build Mac', level: 2 })).toBeNull()
  })
})
