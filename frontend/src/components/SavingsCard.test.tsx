import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { NOW, spendView } from '../test/fixtures'
import SavingsCard from './SavingsCard'

afterEach(cleanup)

const own = spendView().ownRunners

describe('what the own runners did', () => {
  it('breaks the count down by host, a revoked host included, and says how a job is attributed', () => {
    const byHost = [
      { hostId: 'host_1', name: 'Build Mac', revoked: false, jobs: 30, minutes: 250, savingMicros: 2_000_000 },
      { hostId: 'host_2', name: 'rack-01', revoked: true, jobs: 1, minutes: 1, savingMicros: null },
    ]
    render(<SavingsCard own={{ ...own, byHost }} repository="octo/private-repo" />)
    const lines = within(screen.getByRole('list', { name: 'By host' })).getAllByRole('listitem').map((item) => item.textContent)
    expect(lines).toEqual(['Build Mac: 30 jobs, 250 minutes · $2.00 at the declared rate', 'rack-01 (revoked): 1 job, 1 minute'])
    expect(screen.getByText(/counted for the host whose runner ran it/)).toHaveTextContent('by that runner’s record and never by its labels.')
  })

  it('shows no breakdown when no host ran a job', () => {
    render(<SavingsCard own={own} repository="octo/private-repo" />)
    expect(screen.queryByRole('list', { name: 'By host' })).toBeNull()
  })

  it('counts jobs and whole minutes, and says since when the count is complete', () => {
    render(<SavingsCard own={own} repository="octo/private-repo" />)
    expect(screen.getByRole('heading', { name: '40 jobs, 310 minutes' })).toBeInTheDocument()
    expect(screen.getByText(/each rounded up to a whole minute\. Complete since .*; incomplete before that: jobs before then were not all observed\./)).toBeInTheDocument()
  })

  it('never calls the count complete while jobs are not all being looked at: it says incomplete, and since when', () => {
    render(<SavingsCard own={{ ...own, behindSince: NOW - 600_000 }} repository="octo/private-repo" />)
    const text = screen.getByText(/each rounded up to a whole minute\./).textContent!
    expect(text).toMatch(/Incomplete: jobs have not all been looked at since .*, so some may be missing\. Jobs before .* were not observed either\./)
    expect(text).not.toContain('Complete since')
  })

  it('shows no money without a rate to compare with, and says how to get one', () => {
    render(<SavingsCard own={own} repository="octo/private-repo" />)
    expect(screen.getByRole('status')).toHaveTextContent('No money figure: choose a destination to compare with in Settings → Budgets.')
    expect(document.body.textContent).not.toContain('$')
  })

  it('values the minutes at the declared rate and calls the result an estimate', () => {
    render(<SavingsCard own={{ ...own, jobs: 1, minutes: 1, comparison: { id: 'd', name: 'GitHub-hosted', rateMicrosPerMinute: 8_000 }, savingMicros: 8_000 }} repository="octo/private-repo" />)
    expect(screen.getByRole('heading', { name: '1 job, 1 minute' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Estimate: at the rate you declared for GitHub-hosted ($0.008 a minute), these minutes would have cost $0.0080. This is an estimate, not a bill avoided')
  })

  it('says when nothing has been observed yet', () => {
    render(<SavingsCard own={{ ...own, jobs: 0, minutes: 0, completeSince: null, observedAt: null }} repository={null} />)
    expect(screen.getByText(/Jobs of the connected repository that ran on runners this server started.*Not observed yet\./)).toBeInTheDocument()
    expect(NOW).toBeGreaterThan(0)
  })

  it('counts every repository served in the headline, and lists each account and repository behind it', () => {
    const line = (jobs: number, minutes: number) => ({ jobs, minutes, savingMicros: null })
    const repo = (repoId: number, repository: string, primary: boolean, jobs: number, minutes: number, served = true) => ({ ...line(jobs, minutes), repoId, repository, account: repository.split('/')[0]!, primary, served, completeSince: NOW, behindSince: null })
    const all = {
      repositories: [repo(1, 'octo/private-repo', true, 40, 310), repo(21, 'acme/api', false, 5, 20), repo(22, 'acme/web', false, 1, 3, false)],
      accounts: [{ account: 'octo', ...line(40, 310) }, { account: 'acme', ...line(6, 23) }],
      total: line(46, 333),
      incomplete: true,
    }
    // As the server sends it since 014 increment B: the headline figures are the total over every repository.
    render(<SavingsCard own={{ ...own, jobs: 46, minutes: 333, all }} repository={null} />)
    expect(screen.getByRole('heading')).toHaveTextContent('46 jobs, 333 minutes')
    const lede = screen.getByText(/that ran on runners this server started/)
    expect(lede).toHaveTextContent('Jobs of every repository served (3 counted) that ran on runners this server started, each rounded up to a whole minute.')
    expect(lede).toHaveTextContent('Not complete yet for every repository: the figures are a lower bound.')
    // No second line with another total, and no repository is "the" one.
    expect(screen.queryByLabelText('Every repository served')).toBeNull()
    expect(document.body.textContent).not.toContain('primary')
    const block = screen.getByRole('list', { name: 'By account and repository' })
    expect(screen.getByText('By account and repository').closest('details')).not.toHaveAttribute('open')
    expect(block).toHaveTextContent('acme: 6 jobs, 23 minutes')
    expect(block).toHaveTextContent('acme/web (no longer served): 1 job, 3 minutes')
    expect(block).toHaveTextContent('octo/private-repo: 40 jobs, 310 minutes')
  })

  it('says of a repository in the list that it is behind, or has not been looked at yet', () => {
    const line = { jobs: 1, minutes: 2, savingMicros: null }
    const all = {
      repositories: [
        { ...line, repoId: 1, repository: 'octo/private-repo', account: 'octo', primary: true, served: true, completeSince: NOW, behindSince: NOW },
        { ...line, repoId: 21, repository: 'acme/api', account: 'acme', primary: false, served: true, completeSince: null, behindSince: null },
      ],
      accounts: [{ account: 'octo', ...line }, { account: 'acme', ...line }],
      total: { jobs: 2, minutes: 4, savingMicros: null },
      incomplete: true,
    }
    render(<SavingsCard own={{ ...own, jobs: 2, minutes: 4, all }} repository={null} />)
    const block = screen.getByRole('list', { name: 'By account and repository' })
    expect(block).toHaveTextContent('octo/private-repo: 1 job, 2 minutes · behind: some jobs may be missing')
    expect(block).toHaveTextContent('acme/api: 1 job, 2 minutes · not looked at yet')
  })

  it('says nothing of other repositories while there is only the one', () => {
    render(<SavingsCard own={own} repository="octo/private-repo" />)
    expect(screen.queryByLabelText('Every repository served')).toBeNull()
    expect(screen.queryByText('By account and repository')).toBeNull()
    expect(screen.getByText(/that ran on runners this server started/)).toHaveTextContent('Jobs of octo/private-repo that ran on runners this server started')
  })
})
