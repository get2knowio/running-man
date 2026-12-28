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

  it('adds every repository served: a total on one line, and each account and repository behind it', () => {
    const line = (jobs: number, minutes: number) => ({ jobs, minutes, savingMicros: null })
    const repo = (repoId: number, repository: string, primary: boolean, jobs: number, minutes: number, served = true) => ({ ...line(jobs, minutes), repoId, repository, account: repository.split('/')[0]!, primary, served, completeSince: NOW, behindSince: null })
    const all = {
      repositories: [repo(1, 'octo/private-repo', true, 40, 310), repo(21, 'acme/api', false, 5, 20), repo(22, 'acme/web', false, 1, 3, false)],
      accounts: [{ account: 'octo', ...line(40, 310) }, { account: 'acme', ...line(6, 23) }],
      total: line(46, 333),
      incomplete: true,
    }
    render(<SavingsCard own={{ ...own, all }} repository="octo/private-repo" />)
    const block = screen.getByLabelText('Every repository served')
    expect(block.querySelector('p')).toHaveTextContent('Every repository served: 46 jobs, 333 minutes · not complete yet for every repository')
    expect(within(block).getByText('By account and repository').closest('details')).not.toHaveAttribute('open')
    expect(block).toHaveTextContent('acme: 6 jobs, 23 minutes')
    expect(block).toHaveTextContent('acme/web (no longer served): 1 job, 3 minutes')
    expect(block).toHaveTextContent('octo/private-repo (primary): 40 jobs, 310 minutes')
    // The heading stays the primary repository's own figure.
    expect(screen.getByRole('heading')).toHaveTextContent('40 jobs, 310 minutes')
  })

  it('says nothing of other repositories while there is only the one', () => {
    render(<SavingsCard own={own} repository="octo/private-repo" />)
    expect(screen.queryByLabelText('Every repository served')).toBeNull()
  })
})
