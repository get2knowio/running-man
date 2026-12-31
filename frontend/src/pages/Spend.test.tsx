import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { SpendView } from '../../../shared/cloud-view'
import { destinationSpend, fakeCloudApi, figure, NOW, snapshot, spendView } from '../test/fixtures'
import { WithState } from '../test/WithState'
import Spend from './Spend'

afterEach(cleanup)

async function show(view: Partial<SpendView> = {}) {
  const fake = fakeCloudApi({ spend: spendView(view) })
  render(<WithState initial={snapshot()}><Spend api={fake.api} /></WithState>)
  await screen.findByRole('heading', { name: /^November 2023:/ })
  return fake
}

const row = (name: string) => screen.getByRole('row', { name: new RegExp(`^${name}`) })

describe('the spend page', () => {
  it('says that figures lag and that the budget action cannot cap spend', async () => {
    await show()
    const note = screen.getByRole('note', { name: 'Figures lag' })
    expect(note).toHaveClass('message-warning')
    expect(note).toHaveTextContent('Figures lag. Sources report with a delay, so every figure is as of its reading time, shown beside it. The budget action acts as of the last reading and cannot cap spend.')
  })

  it('shows a reported figure with its source, account, reading time, what was billed, and its budget', async () => {
    await show()
    const hosted = row('GitHub-hosted')
    expect(hosted).toHaveTextContent('$3.10 · reported · 1,240 minutes')
    expect(hosted).toHaveTextContent("From GitHub's billing usage for the whole account octo · read")
    expect(hosted).toHaveTextContent('billed $0.00 · covered by an allowance or discount $3.10')
    expect(hosted).toHaveTextContent('$5.00 · $1.90 left')
    // The estimate stays beside it and is not added.
    expect(hosted).toHaveTextContent('Beside it, an estimate from the jobs observed in octo/private-repo only: $0.48 for 96 minutes. Not added to the figure.')
    expect(hosted).toHaveTextContent('Per workflow: not reported by this source.')
  })

  it('labels an estimate as an estimate, with the minutes, the declared rate, and that it covers the connected repository only', async () => {
    await show({
      destinations: [destinationSpend({ id: 'dst_p', name: 'Provider A', kind: 'provider', usageSource: 'none', account: null, budgetMicros: null, budgetLeftMicros: null, figure: figure({ basis: 'estimate', minutes: 96, valueMicros: 240_000, billedMicros: null, coveredMicros: null, source: 'observed', rateMicrosPerMinute: 2_500 }) })],
      total: { valueMicros: 240_000, billedMicros: null, minutes: 96, basis: 'estimate', includesEstimate: true, incomplete: false, estimatedParts: ['dst_p'], unknownParts: [] },
    })
    const provider = row('Provider A')
    expect(provider).toHaveTextContent('$0.24 · estimate · 96 minutes')
    expect(provider).toHaveTextContent('Estimate: 96 minutes observed in octo/private-repo only, each job rounded up to a whole minute, times $0.0025 a minute as you declared.')
    expect(provider).not.toHaveTextContent('reported')
    expect(screen.getByText(/Total across destinations: \$0\.24\. Part of it is an estimate\./)).toBeInTheDocument()
  })

  it('says since when an estimate is complete, and says incomplete while jobs are not all being looked at', async () => {
    const estimated = {
      destinations: [destinationSpend({ id: 'dst_p', name: 'Provider A', kind: 'provider', usageSource: 'none', account: null, budgetMicros: null, budgetLeftMicros: null, figure: figure({ basis: 'estimate', minutes: 96, valueMicros: 240_000, billedMicros: null, coveredMicros: null, source: 'observed', rateMicrosPerMinute: 2_500 }) })],
    }
    await show(estimated)
    expect(row('Provider A')).toHaveTextContent(/as you declared\. Complete since .*; incomplete before that: jobs before then were not all observed\./)
    cleanup()
    await show({ ...estimated, ownRunners: { ...spendView().ownRunners, behindSince: NOW - 600_000 } })
    expect(row('Provider A')).toHaveTextContent(/as you declared\. Incomplete: jobs have not all been looked at since /)
    expect(row('Provider A').textContent).not.toContain('Complete since')
  })

  it('shows unknown as unknown, never as zero, with what would make it known', async () => {
    await show({
      destinations: [
        destinationSpend({ id: 'dst_p', name: 'Provider A', kind: 'provider', usageSource: 'none', account: null, budgetMicros: 10_000_000, budgetLeftMicros: null, estimate: { jobs: 3, minutes: 12, rateMicrosPerMinute: null, valueMicros: null, observedAt: NOW }, figure: figure({ basis: 'unknown', minutes: null, valueMicros: null, billedMicros: null, coveredMicros: null, source: null }), toKnow: 'set_a_rate_or_a_source' }),
        destinationSpend({ figure: figure({ basis: 'unknown', minutes: null, valueMicros: null, billedMicros: null, coveredMicros: null, source: null }), estimate: { jobs: 0, minutes: 0, rateMicrosPerMinute: null, valueMicros: null, observedAt: null }, budgetLeftMicros: null, toKnow: 'choose_how_github_figures_are_read' }),
      ],
      total: { valueMicros: null, billedMicros: null, minutes: null, basis: 'unknown', includesEstimate: false, incomplete: true, estimatedParts: [], unknownParts: ['dst_p', 'dst_hosted'] },
    })
    expect(row('Provider A')).toHaveTextContent('unknown · 12 minutes observed in octo/private-repo, no rate declared')
    expect(row('Provider A')).toHaveTextContent('To know it: declare a rate for an estimate, or set a usage source, in Settings.')
    expect(row('Provider A')).toHaveTextContent('$10.00 · left: unknown')
    expect(row('GitHub-hosted')).toHaveTextContent("To know it: choose how GitHub's figures are read, in Settings → Usage sources.")
    expect(screen.getByRole('heading', { name: 'November 2023: unknown' })).toBeInTheDocument()
    expect(screen.getByText(/No part of the total is known\. It is incomplete/)).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Not in the total' })).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Provider A: its spend is unknown, so it is not in the total.',
      'GitHub-hosted: its spend is unknown, so it is not in the total.',
    ])
    expect(document.body.textContent).not.toContain('$0.00')
  })

  it('marks an old figure, names a failed reading, and never shows the failure as a figure', async () => {
    await show({ destinations: [destinationSpend({ figure: figure({ old: true }), failure: { failure: 'unreachable', at: NOW - 60_000 } })] })
    expect(row('GitHub-hosted')).toHaveTextContent('old: read more than six hours ago')
    const failure = within(row('GitHub-hosted')).getByText(/The latest reading failed at .*: the source could not be reached\. The figure above is the last good one\./)
    expect(failure).toHaveClass('message-warning')
  })

  it('says who entered a figure entered by hand, and as of when', async () => {
    await show({ destinations: [destinationSpend({ id: 'dst_m', name: 'By hand', kind: 'provider', usageSource: 'manual', account: null, figure: figure({ basis: 'entered', source: 'manual', enteredBy: 'bob', billedMicros: null, coveredMicros: null }) })] })
    expect(row('By hand')).toHaveTextContent('$3.10 · entered by hand · 1,240 minutes')
    expect(row('By hand')).toHaveTextContent('Entered by hand by bob · read')
    expect(row('By hand')).toHaveTextContent('as of')
  })

  it('breaks figures down only as far as the source reported them; what was observed here is marked as such', async () => {
    await show({
      destinations: [destinationSpend({
        byCategory: [{ name: 'Actions Linux', minutes: 1000, valueMicros: 2_500_000, billedMicros: 0, counted: true }, { name: 'Actions macOS', minutes: 30, valueMicros: 600_000, billedMicros: 600_000, counted: false }],
        byRepository: [{ name: 'octo/private-repo', minutes: 900, valueMicros: 2_250_000 }],
        observedByWorkflow: [{ name: 'ci', jobs: 12, minutes: 96, valueMicros: 480_000 }],
      })],
    })
    expect(screen.getByRole('list', { name: 'GitHub-hosted by category' })).toHaveTextContent('Actions macOS: 30 minutes, $0.60 (not counted)')
    expect(screen.getByRole('list', { name: 'GitHub-hosted by repository' })).toHaveTextContent('octo/private-repo: 900 minutes, $2.25')
    expect(screen.queryByRole('list', { name: 'GitHub-hosted by workflow' })).toBeNull()
    expect(screen.getByRole('list', { name: 'GitHub-hosted observed by workflow' })).toHaveTextContent('ci: 12 jobs, 96 minutes, $0.48 (estimate) · observed here')
  })

  it('shows each budget with what is used, on which basis, and what the action is; an overrun is said as "over by"', async () => {
    await show({
      destinations: [destinationSpend({ budgetMicros: 3_000_000, budgetLeftMicros: -100_000, allowance: { kind: 'minutes', left: 760 } as SpendView['destinations'][number]['allowance'] })],
      budgets: [
        { budget: 'total', name: null, budgetMicros: 10_000_000, figureMicros: 3_100_000, basis: 'reported', percent: 31, reached: false },
        { budget: 'dst_hosted', name: 'GitHub-hosted', budgetMicros: 3_000_000, figureMicros: 3_100_000, basis: 'reported', percent: 103, reached: true },
      ],
      action: 'switch_back',
      crossed: [
        { budget: 'dst_hosted', name: 'GitHub-hosted', mark: 't80', at: NOW - 7_200_000, figureMicros: 2_400_000, basis: 'reported' },
        { budget: 'dst_hosted', name: 'GitHub-hosted', mark: 'action', at: NOW - 3_600_000, figureMicros: 3_050_000, basis: 'reported' },
      ],
    })
    const budgets = within(screen.getByRole('list', { name: 'Budgets' })).getAllByRole('listitem')
    expect(budgets[0]).toHaveTextContent('Total: $3.10 of $10.00 (31%) · reported')
    expect(budgets[1]).toHaveTextContent('GitHub-hosted: $3.10 of $3.00 (103%) · reported · reached')
    expect(screen.getByText(/When a budget is reached: warn, and switch new jobs back to your own runners\. Warnings at 50%, 80%, 100%\./)).toBeInTheDocument()
    expect(row('GitHub-hosted')).toHaveTextContent('$3.00 · over by $0.10')
    expect(row('GitHub-hosted')).toHaveTextContent('Included: 760 minutes left')
    const crossed = within(screen.getByRole('list', { name: 'Thresholds crossed' })).getAllByRole('listitem')
    expect(crossed[0]).toHaveTextContent('GitHub-hosted · 80% used at $2.40 (reported)')
    expect(crossed[1]).toHaveTextContent('GitHub-hosted · budget action taken at $3.05 (reported)')
  })

  it('shows what the own runners did, and values it only as an estimate at a declared rate', async () => {
    await show()
    const card = screen.getByRole('heading', { name: '40 jobs, 310 minutes' }).closest('section')!
    expect(card).toHaveTextContent('Jobs of octo/private-repo that ran on runners this server started, each rounded up to a whole minute. Complete since')
    expect(card).toHaveTextContent('No money figure: choose a destination to compare with in Settings → Budgets.')
    cleanup()
    await show({ ownRunners: { ...spendView().ownRunners, comparison: { id: 'dst_hosted', name: 'GitHub-hosted', rateMicrosPerMinute: 8_000 }, savingMicros: 2_480_000 } })
    expect(screen.getByText(/Estimate: at the rate you declared for GitHub-hosted \(\$0\.008 a minute\), these minutes would have cost/)).toHaveTextContent('$2.48. This is an estimate, not a bill avoided')
    cleanup()
    await show({ ownRunners: { ...spendView().ownRunners, comparison: { id: 'dst_p', name: 'Provider A', rateMicrosPerMinute: null }, savingMicros: null } })
    expect(screen.getByText('No money figure: Provider A has no declared rate.')).toBeInTheDocument()
  })

  it('reads another period when one is chosen, and reads the sources at once when asked', async () => {
    const fake = await show()
    expect(fake.called('getSpend')[0]).toEqual([undefined])
    fake.state.spend = spendView({ period: '2023-10', current: false })
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: '2023-10' } })
    await screen.findByRole('heading', { name: /^October 2023:/ })
    expect(fake.called('getSpend').at(-1)).toEqual(['2023-10'])
    expect(screen.getByText('A past period, in UTC')).toBeInTheDocument()
    // A past period is not read again.
    expect(screen.queryByRole('button', { name: 'Read the sources now' })).toBeNull()
    fake.state.spend = spendView()
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: '2023-11' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Read the sources now' }))
    await waitFor(() => expect(fake.called('refresh')).toHaveLength(1))
  })

  it('says there is nothing to show without a destination, and shows a failure to load', async () => {
    await show({ destinations: [], total: { valueMicros: null, billedMicros: null, minutes: null, basis: 'unknown', includesEstimate: false, incomplete: false, estimatedParts: [], unknownParts: [] } })
    expect(screen.getByText('No destination is defined, so there is no cloud spend to show.')).toBeInTheDocument()
    cleanup()
    const fake = fakeCloudApi()
    fake.failures.set('getSpend', new Error('The server did not answer.'))
    render(<WithState initial={snapshot()}><Spend api={fake.api} /></WithState>)
    expect(await screen.findByRole('alert')).toHaveTextContent('The server did not answer.')
  })
})

describe('the spend page with several repositories served', () => {
  const counted = [
    { repository: 'octo/private-repo', account: 'octo', served: true, completeSince: NOW - 86_400_000, behindSince: null },
    { repository: 'acme/api', account: 'acme', served: true, completeSince: NOW - 3_600_000, behindSince: null },
    { repository: 'acme/web', account: 'acme', served: true, completeSince: NOW - 3_600_000, behindSince: null },
  ]
  const estimate = { jobs: 2, minutes: 15, rateMicrosPerMinute: 5_000, valueMicros: 75_000, observedAt: NOW }
  const hosted = (overrides = {}) =>
    destinationSpend({
      figure: figure({ basis: 'estimate', minutes: 15, valueMicros: 75_000, source: 'observed', rateMicrosPerMinute: 5_000, billedMicros: null, coveredMicros: null }),
      estimate,
      account: null,
      observedByRepository: [
        { repository: 'octo/private-repo', account: 'octo', jobs: 1, minutes: 5, valueMicros: 25_000 },
        { repository: 'acme/web', account: 'acme', jobs: 1, minutes: 10, valueMicros: 50_000 },
      ],
      ...overrides,
    })
  const total = { valueMicros: 75_000, billedMicros: null, minutes: 15, basis: 'estimate' as const, includesEstimate: true, incomplete: false, estimatedParts: ['dst_hosted'], unknownParts: [] }

  it('says the estimate is of every repository served, and lists each repository’s part beneath it', async () => {
    await show({ repository: null, counted, destinations: [hosted()], total })
    const line = row('GitHub-hosted')
    expect(line).toHaveTextContent('Estimate: 15 minutes observed in every repository served (3 counted), each job rounded up to a whole minute, times $0.005 a minute as you declared.')
    expect(line).not.toHaveTextContent('only')
    const parts = within(screen.getByRole('list', { name: 'GitHub-hosted observed by repository' })).getAllByRole('listitem').map((item) => item.textContent)
    expect(parts).toEqual(['octo/private-repo: 1 job, 5 minutes, $0.03 (estimate) · observed here', 'acme/web: 1 job, 10 minutes, $0.05 (estimate) · observed here'])
    // Complete: nothing is marked.
    expect(screen.getByRole('heading', { name: /^November 2023:/ })).toHaveTextContent('November 2023: $0.08')
    expect(screen.queryByRole('list', { name: 'Not in the total' })).toBeNull()
    expect(document.body.textContent).not.toContain('incomplete: the real total')
  })

  it('says from when each repository is counted, and since when every repository has been', async () => {
    await show({ repository: null, counted: [...counted, { repository: 'acme/old', account: 'acme', served: false, completeSince: NOW - 7_200_000, behindSince: null }], countingWidenedAt: NOW - 1_800_000, destinations: [hosted()], total })
    // The one no longer served is not counted among those served: it is said apart.
    const more = screen.getByText('What is counted: jobs of 3 repositories served and 1 no longer served').closest('details')!
    expect(more).not.toHaveAttribute('open')
    expect(more).toHaveTextContent('count the jobs Running Man observed in every repository served, each from when it first looked at that repository and no earlier.')
    expect(more).toHaveTextContent(/Every repository has been counted since .*: before that, the estimate and the thresholds recorded were of one repository, so the figure rose then without more being spent\./)
    const lines = within(screen.getByRole('list', { name: 'Repositories counted' })).getAllByRole('listitem').map((item) => item.textContent)
    expect(lines).toHaveLength(4)
    expect(lines[0]).toMatch(/^octo\/private-repo: counted since /)
    expect(lines[3]).toMatch(/^acme\/old \(no longer served\): counted since /)
    expect(more).toHaveTextContent('GitHub’s own billing figures, where they are read, are still read for one account: the one that owns the first repository connected.')
  })

  it('marks the total incomplete and names each thing that is not in it: a repository behind, one not looked at yet', async () => {
    await show({
      repository: null,
      counted,
      destinations: [hosted()],
      total: { ...total, incomplete: true },
      missing: [
        { kind: 'observation_behind', repository: 'acme/api', since: NOW - 600_000 },
        { kind: 'not_observed_yet', repository: 'acme/web' },
      ],
    })
    const heading = screen.getByRole('heading', { name: /^November 2023:/ })
    expect(heading).toHaveTextContent('November 2023: at least $0.08 incomplete')
    expect(within(heading).getByText('incomplete')).toHaveClass('status-warning')
    expect(screen.getByText(/^Total across destinations/)).toHaveTextContent('Total across destinations: $0.08. Part of it is an estimate. It is incomplete: the real total is higher or cannot be told. What is not in it:')
    const gaps = within(screen.getByRole('list', { name: 'Not in the total' })).getAllByRole('listitem').map((item) => item.textContent)
    expect(gaps[0]).toMatch(/^Jobs of acme\/api have not all been looked at since .*: its part of an estimate may be short\.$/)
    expect(gaps[1]).toBe('acme/web has not been looked at yet: none of its jobs is counted so far.')
    // Not the sentence about an unknown destination: every destination here is known.
    expect(document.body.textContent).not.toContain('a destination whose spend is unknown')
  })

  it('one repository served and behind reads the same: "at least", the mark, and the repository named', async () => {
    await show({
      counted: counted.slice(0, 1).map((repo) => ({ ...repo, behindSince: NOW - 600_000 })),
      destinations: [hosted({ observedByRepository: undefined })],
      total: { ...total, incomplete: true },
      missing: [{ kind: 'observation_behind', repository: 'octo/private-repo', since: NOW - 600_000 }],
    })
    const heading = screen.getByRole('heading', { name: /^November 2023:/ })
    expect(heading).toHaveTextContent('November 2023: at least $0.08 incomplete')
    expect(within(heading).getByText('incomplete')).toHaveClass('status-warning')
    const gaps = within(screen.getByRole('list', { name: 'Not in the total' })).getAllByRole('listitem').map((item) => item.textContent)
    expect(gaps).toHaveLength(1)
    expect(gaps[0]).toMatch(/^Jobs of octo\/private-repo have not all been looked at since .*: its part of an estimate may be short\.$/)
  })

  it('marks a total short by a destination whose spend is unknown the same way: "at least", the mark, and the destination named', async () => {
    const unknown = destinationSpend({ id: 'dst_p', name: 'Provider A', kind: 'provider', usageSource: 'none', account: null, estimate: { jobs: 0, minutes: 0, rateMicrosPerMinute: null, valueMicros: null, observedAt: null }, figure: figure({ basis: 'unknown', minutes: null, valueMicros: null, billedMicros: null, coveredMicros: null, source: null }), toKnow: 'set_a_rate_or_a_source' })
    await show({ repository: null, counted, destinations: [hosted(), unknown], total: { ...total, incomplete: true, unknownParts: ['dst_p'] }, missing: [] })
    const heading = screen.getByRole('heading', { name: /^November 2023:/ })
    expect(heading).toHaveTextContent('November 2023: at least $0.08 incomplete')
    expect(within(heading).getByText('incomplete')).toHaveClass('status-warning')
    expect(within(screen.getByRole('list', { name: 'Not in the total' })).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Provider A: its spend is unknown, so it is not in the total.'])
  })

  it('names a repository that is not being looked at among what is not in the total', async () => {
    await show({ repository: null, counted, destinations: [hosted()], total: { ...total, incomplete: true }, missing: [{ kind: 'not_looked_at', repository: 'octo/private-repo', reason: 'app_not_installed' }] })
    expect(screen.getByRole('heading', { name: /^November 2023:/ })).toHaveTextContent('November 2023: at least $0.08 incomplete')
    expect(screen.getByRole('list', { name: 'Not in the total' })).toHaveTextContent('octo/private-repo is not being looked at: its GitHub App is not installed. Whatever runs in it now is not counted.')
  })

  it('says of a budget whose switch-back waits how much of the figure was only counted, and at what figure it switches back', async () => {
    const budget = { budget: 'total', name: null, budgetMicros: 60_000, figureMicros: 75_000, basis: 'estimate' as const, percent: 125, reached: true }
    await show({ repository: null, counted, destinations: [hosted()], total, action: 'switch_back', budgets: [{ ...budget, held: { since: NOW - 1_800_000, excessMicros: 50_000, untilMicros: 110_000, settled: true } }] })
    const line = within(screen.getByRole('list', { name: 'Budgets' })).getByRole('listitem')
    expect(line).toHaveTextContent(/Total: \$0\.08 of \$0\.06 \(125%\) · estimate · reached/)
    expect(line).toHaveTextContent(/Its switch-back waits: \$0\.05 of this figure had been spent in the other repositories before every repository was counted \(since .*\)\. It switches back when the figure reaches \$0\.11, or at once if you change this budget\./)
    cleanup()
    // Released, acted or never held: the budget reads as any other that is reached.
    await show({ repository: null, counted, destinations: [hosted()], total, action: 'switch_back', budgets: [budget] })
    expect(within(screen.getByRole('list', { name: 'Budgets' })).getByRole('listitem')).not.toHaveTextContent('waits')
  })

  it('counts among "repositories served" only those that are: one no longer served is said apart', async () => {
    await show({ repository: null, counted: [...counted, { repository: 'acme/old', account: 'acme', served: false, completeSince: NOW - 7_200_000, behindSince: null }], destinations: [hosted()], total })
    expect(row('GitHub-hosted')).toHaveTextContent('Estimate: 15 minutes observed in every repository served (3 counted) and 1 no longer served, each job rounded up')
  })

  it('says of a figure GitHub reported for one account what was observed in another account and is not in it', async () => {
    await show({
      repository: null,
      counted,
      destinations: [hosted({ figure: figure({ minutes: 5, valueMicros: 25_000, billedMicros: null, coveredMicros: null }), account: 'octo' })],
      total: { ...total, valueMicros: 25_000, minutes: 5, basis: 'reported', includesEstimate: false, incomplete: true, estimatedParts: [] },
      missing: [{ kind: 'account_not_read', destinationId: 'dst_hosted', name: 'GitHub-hosted', readFor: 'octo', accounts: ['acme'], repositories: ['acme/web'], jobs: 1, minutes: 10, valueMicros: 50_000 }],
    })
    expect(screen.getByRole('heading', { name: /^November 2023:/ })).toHaveTextContent('at least $0.03')
    expect(within(screen.getByRole('list', { name: 'Not in the total' })).getByRole('listitem')).toHaveTextContent('GitHub-hosted: GitHub’s figures are read for the account octo only. 10 minutes observed in acme/web are not in the figure (about $0.05 at the rate you declared).')
    const line = row('GitHub-hosted')
    expect(line).toHaveTextContent('$0.03 · reported')
    expect(line).toHaveTextContent('Incomplete: GitHub’s figures are read for the account octo only. 10 minutes observed in acme/web (1 job) are not in this figure: about $0.05 at the rate you declared.')
    expect(line).toHaveTextContent('Beside it, an estimate from the jobs observed in every repository served (3 counted): $0.08 for 15 minutes. Not added to the figure.')
  })

  it('with one repository says nothing of any of it: the page reads as it did', async () => {
    await show({ destinations: [destinationSpend({ figure: figure({ basis: 'estimate', minutes: 96, valueMicros: 480_000, source: 'observed', rateMicrosPerMinute: 5_000 }) })] })
    expect(row('GitHub-hosted')).toHaveTextContent('Estimate: 96 minutes observed in octo/private-repo only, each job rounded up to a whole minute')
    expect(screen.queryByText(/What is counted/)).toBeNull()
    expect(screen.queryByRole('list', { name: 'Not in the total' })).toBeNull()
    expect(screen.queryByRole('list', { name: 'GitHub-hosted observed by repository' })).toBeNull()
    expect(screen.getByRole('heading', { name: /^November 2023:/ })).toHaveTextContent('November 2023: $3.10')
  })
})
