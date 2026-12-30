import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CloudView } from '../../../shared/cloud-view'
import { ApiError } from '../api/client'
import { cloudSummary, cloudView, destinationView, fakeCloudApi, NOW, permissions, snapshot, stateView } from '../test/fixtures'
import { WithState } from '../test/WithState'
import CloudCard from './CloudCard'

afterEach(cleanup)

const PROVIDER = destinationView({ id: 'dst_p', name: 'Provider A', kind: 'provider', labels: ['provider-a-arm64'], declaredArch: 'x64', usageSource: 'none' })

async function show(view: CloudView) {
  const fake = fakeCloudApi({ view })
  render(
    <WithState initial={snapshot({ cloud: cloudSummary({ state: view.state, access: view.access, warnings: view.warnings }) })}>
      <CloudCard api={fake.api} />
    </WithState>
  )
  await screen.findByRole('heading', { name: /^New jobs:/ })
  return fake
}

const limits = () => screen.getByRole('note', { name: 'Limits of the switch' })
const button = (name: string | RegExp) => screen.getByRole('button', { name })

const STATES: Array<[string, Partial<CloudView>, RegExp]> = [
  ['own runners', {}, /New jobs go to your own runners\. The variable RUNNING_MAN_RUNS_ON is not set\./],
  [
    'a destination',
    { state: stateView({ kind: 'destination', current: { kind: 'destination', destinationId: 'dst_p', name: 'Provider A', labels: ['provider-a-arm64'] }, sinceFrom: 'github' }), destinations: [{ ...PROVIDER, on: true }] },
    /New jobs go to Provider A\./,
  ],
  [
    'an unrecognised value',
    { state: stateView({ kind: 'unrecognised', current: { kind: 'unrecognised', usable: true, labels: ['x'], value: '["x"]' }, changedOutside: true }) },
    /holds labels Running Man does not recognise/,
  ],
  [
    'a value that is not a list',
    { state: stateView({ kind: 'unrecognised', current: { kind: 'unrecognised', usable: false, labels: null, value: 'ubuntu-latest' } }), warnings: [{ code: 'jobs_will_fail' }] },
    /Jobs that read it will fail to start/,
  ],
  [
    'unknown',
    { state: stateView({ kind: 'unknown', current: undefined, reason: 'github_unreachable', lastKnown: { kind: 'destination', destinationId: 'dst_p', name: 'Provider A', labels: ['provider-a-arm64'] }, stale: true }) },
    /is not known: GitHub could not be reached\. The last reading showed Provider A\./,
  ],
  ['no permission', { access: 'none', permissions: permissions({ actions_variables: 'not_requested' }), state: stateView({ kind: 'unknown', current: undefined, reason: 'permission', lastKnown: null, since: null, readingAt: null, stale: true }) }, /may not read Actions variables/],
]

describe('the cloud card', () => {
  it.each(STATES)('in the state %s: says where new jobs go, and that the switch is routing, not a security boundary', async (_name, overrides, sentence) => {
    await show(cloudView({ destinations: [destinationView(), PROVIDER], ...overrides }))
    expect(screen.getByRole('status')).toHaveTextContent(sentence)
    expect(limits()).toHaveTextContent('not a security boundary')
    expect(limits()).toHaveTextContent('A change affects only jobs queued afterwards.')
    expect(limits()).toHaveTextContent('Pull requests from forks do not receive the variable')
    expect(limits()).toHaveTextContent('Running Man cannot move, cancel or re-run a job.')
    expect(limits()).toHaveTextContent('An organization variable named RUNNING_MAN_RUNS_ON would take over')
    expect(document.body.textContent).not.toMatch(/runs started afterwards/i)
  })

  it('says with no repository connected that there is nothing to switch', () => {
    render(<WithState initial={snapshot({ repo: null })}><CloudCard api={fakeCloudApi().api} /></WithState>)
    expect(screen.getByRole('heading', { name: 'No repository connected' })).toBeInTheDocument()
  })

  it("shows a destination's architecture as declared, never as a fact", async () => {
    await show(cloudView({ destinations: [destinationView(), PROVIDER, destinationView({ id: 'dst_u', name: 'Unstated', declaredArch: 'unstated', labels: ['u'] })] }))
    const list = screen.getByRole('list', { name: 'Destinations' })
    expect(within(list).getByText(/arm64, declared by you, not measured/)).toBeInTheDocument()
    expect(within(list).getByText(/x64, declared by you, not measured/)).toBeInTheDocument()
    expect(within(list).getByText(/architecture not stated/)).toBeInTheDocument()
  })

  it('shows when it was read, since when, and who changed it', async () => {
    await show(cloudView({
      state: stateView({ kind: 'destination', current: { kind: 'destination', destinationId: 'dst_p', name: 'Provider A', labels: ['provider-a-arm64'] }, sinceFrom: 'github', changedBy: { cause: 'operator', by: 'bob', at: NOW - 3_600_000 } }),
      destinations: [{ ...PROVIDER, on: true }],
      switchBackDetail: { at: NOW + 3_600_000, setBy: 'bob', setAt: NOW - 3_600_000, overdueSince: null },
    }))
    expect(screen.getByText(/GitHub's time of the change/)).toBeInTheDocument()
    expect(screen.getByText(/^by bob · /)).toBeInTheDocument()
    expect(screen.getByText(/set by bob/)).toBeInTheDocument()
    expect(screen.getByText('as read from GitHub')).toBeInTheDocument()
    expect(screen.getByText(/Architecture of Provider A: x64, declared by you, not measured\./)).toBeInTheDocument()
  })

  it('says so when the value was set outside Running Man, and when a request is not yet confirmed', async () => {
    await show(cloudView({
      state: stateView({ kind: 'unrecognised', current: { kind: 'unrecognised', usable: true, labels: ['x'], value: '["x"]' }, changedOutside: true }),
      pendingDetail: { target: 'dst_p', name: 'Provider A', at: NOW, by: 'alice', cause: 'operator' },
      destinations: [PROVIDER],
    }))
    expect(screen.getByText(/This was set outside Running Man/)).toBeInTheDocument()
    expect(screen.getByText(/GitHub has not confirmed it yet\. The state above is still the last reading\./)).toHaveClass('message-warning')
    expect(screen.getByText('Held: ["x"]')).toBeInTheDocument()
  })

  it('shows each warning in the warning style', async () => {
    await show(cloudView({
      warnings: [
        { code: 'on_without_switch_back', since: NOW - 90_000_000 },
        { code: 'switch_back_overdue', since: NOW - 60_000, canAct: false },
        { code: 'not_picking_up', destinationId: 'dst_p', name: 'Provider A', waitedMs: 360_000, jobs: 2 },
        { code: 'cloud_would_help', reason: 'own_cannot_take_work', waitedMs: null },
        { code: 'over_budget', budget: 'dst_p', name: 'Provider A', figureMicros: 12_000_000, budgetMicros: 10_000_000, basis: 'estimate', acted: true, canAct: true },
        { code: 'threshold', budget: 'total', name: null, threshold: 80, figureMicros: 8_000_000, budgetMicros: 10_000_000, basis: 'reported' },
        { code: 'observation_behind', since: NOW - 600_000 },
        { code: 'permission_lost', readingAt: NOW - 600_000, lastKnown: 'dst:dst_p' },
      ],
    }))
    for (const text of [
      /with no switch-back time set/,
      /Running Man may not change the variable\. Remove it in GitHub/,
      /Provider A is on, and 2 jobs have waited 6 minutes for it\. Nothing was switched\./,
      /Your own runners cannot take a job right now\..*Nothing was switched\./,
      /\$12\.00 of \$10\.00: the budget of Provider A is reached \(estimate\)\. New jobs were switched back to your own runners\. Figures lag: this is not a cap\./,
      /80% of the total budget is used: \$8\.00 of \$10\.00 \(reported\)/,
      /Jobs have not been looked at fully since/,
      /cannot act until the permission returns/,
    ]) {
      expect(screen.getByText(text)).toHaveClass('message-warning')
    }
  })

  it('a repository out of reach: the headline is "Not known" and what was read before is shown as an earlier reading, not as where new jobs go', async () => {
    await show(cloudView({ destinations: [PROVIDER], state: stateView({ kind: 'unknown', current: undefined, reason: 'repository_gone', lastKnown: { kind: 'own', explicit: false, labels: null }, stale: true }) }))
    expect(screen.getByRole('heading', { name: 'New jobs: Not known' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/is not known: the repository can no longer be reached\. An earlier reading, at .+, showed your own runners; it says nothing about now\./)
    expect(screen.getByText(/earlier reading: your own runners/)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/New jobs: Own runners|last reading/)
  })

  it('explains the permission before sending anyone to GitHub, and offers no change without it', async () => {
    await show(cloudView({ access: 'none', permissions: permissions({ actions_variables: 'not_requested' }), destinations: [PROVIDER], state: stateView({ kind: 'unknown', current: undefined, reason: 'permission', lastKnown: null, stale: true }) }))
    const note = screen.getByRole('note', { name: 'Permission for the cloud switch' })
    expect(note).toHaveClass('message-warning')
    expect(note).toHaveTextContent('Repository permissions → Variables: Read and write')
    expect(note).toHaveTextContent('creating, changing and deleting every Actions variable of the repositories the App is installed on, not only Running Man\'s')
    expect(note).toHaveTextContent('reads, writes and removes only the one variable RUNNING_MAN_RUNS_ON')
    expect(note).toHaveTextContent('Variables are not secrets, and this permission gives no access to secrets.')
    expect(note).toHaveTextContent('Everything else works as before.')
    expect(note).toHaveTextContent('The App does not need to be re-created.')
    expect(button('Send new jobs to Provider A')).toBeDisabled()
    expect(button('Switch back to own runners')).toBeDisabled()
  })

  it('with read access only, shows the state and offers no change', async () => {
    await show(cloudView({ access: 'read', destinations: [PROVIDER] }))
    expect(screen.getByRole('note', { name: 'Permission for the cloud switch' })).toHaveTextContent('the state is shown, and changes are not offered')
    expect(button('Send new jobs to Provider A')).toBeDisabled()
  })

  it('shows no permission note when the App may change the variable', async () => {
    await show(cloudView())
    expect(screen.queryByRole('note', { name: 'Permission for the cloud switch' })).toBeNull()
  })

  it('choosing a destination asks for a switch-back time, says what will be written, and sends what the operator was shown', async () => {
    const view = cloudView({ destinations: [destinationView()] })
    const fake = await show(view)
    fireEvent.click(button('Send new jobs to GitHub-hosted'))
    const dialog = screen.getByRole('alertdialog', { name: 'Send new jobs to GitHub-hosted' })
    expect(dialog).toHaveTextContent('sets the variable RUNNING_MAN_RUNS_ON to ["ubuntu-24.04-arm"]. Jobs queued afterwards ask for those labels.')
    expect(dialog).toHaveTextContent('Jobs already queued or running are not moved. This is routing, not a security boundary.')
    expect(dialog).toHaveTextContent('arm64, declared by you, not measured')
    expect(within(dialog).getByRole('combobox')).toHaveValue('240')
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: '60' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send new jobs to GitHub-hosted' }))
    await waitFor(() => expect(fake.called('switchTo')).toEqual([[{ target: 'dst_hosted', shownReadingAt: view.state.readingAt, switchBack: { afterMinutes: 60 }, confirm: [] }]]))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('"never" sends no switch-back time, and switching back sends none at all', async () => {
    const on = cloudView({ state: stateView({ kind: 'destination', current: { kind: 'destination', destinationId: 'dst_hosted', name: 'GitHub-hosted', labels: ['ubuntu-24.04-arm'] } }), destinations: [destinationView({ on: true }), PROVIDER] })
    const fake = await show(on)
    fireEvent.click(button('Send new jobs to Provider A'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'never' } })
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Send new jobs to Provider A' }))
    await waitFor(() => expect(fake.called('switchTo')[0]).toEqual([{ target: 'dst_p', shownReadingAt: on.state.readingAt, switchBack: null, confirm: [] }]))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

    fireEvent.click(button('Switch back to own runners'))
    const dialog = screen.getByRole('alertdialog', { name: 'Switch back to own runners' })
    expect(dialog).toHaveTextContent("removes the variable RUNNING_MAN_RUNS_ON. Jobs queued afterwards use the workflow's own fallback: your own runners.")
    expect(within(dialog).queryByRole('combobox')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Switch back' }))
    await waitFor(() => expect(fake.called('switchTo')[1]).toEqual([{ target: 'own', shownReadingAt: on.state.readingAt, confirm: [] }]))
  })

  it('asks for each confirmation the server names, in words, and sends the change only once each is ticked', async () => {
    const fake = await show(cloudView({ destinations: [PROVIDER] }))
    fake.failures.set('switchTo', new ApiError(409, 'confirmation_required', 'Confirm first.', {
      needed: ['architecture_changes', 'over_budget'],
      details: [
        { code: 'architecture_changes', from: { arch: 'arm64', basis: 'measured' }, to: { arch: 'x64', basis: 'declared' } },
        { code: 'over_budget', budgets: ['dst_p'] },
      ],
    }))
    fireEvent.click(button('Send new jobs to Provider A'))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Send new jobs to Provider A' }))
    const architecture = await screen.findByLabelText(/The architecture changes: from arm64 \(measured on your hosts\) to x64 \(declared by you, not measured\)/)
    const budget = screen.getByLabelText(/A budget was reached this period/)
    const confirm = screen.getByRole('button', { name: 'Confirm and change' })
    expect(confirm).toBeDisabled()
    fireEvent.click(architecture)
    expect(confirm).toBeDisabled()
    fireEvent.click(budget)
    fireEvent.click(confirm)
    await waitFor(() => expect(fake.called('switchTo')).toHaveLength(2))
    expect(fake.called('switchTo')[1]![0]).toMatchObject({ target: 'dst_p', confirm: ['architecture_changes', 'over_budget'] })
  })

  it('shows the value it would replace, and an unstated architecture', async () => {
    const fake = await show(cloudView({ destinations: [PROVIDER] }))
    fake.failures.set('switchTo', new ApiError(409, 'confirmation_required', 'Confirm first.', {
      details: [{ code: 'replaces_unrecognised', value: '["left-by-someone"]' }, { code: 'architecture_unstated' }],
    }))
    fireEvent.click(button('Send new jobs to Provider A'))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Send new jobs to Provider A' }))
    expect(await screen.findByLabelText(/This replaces a value Running Man did not put there: \["left-by-someone"\]/)).toBeInTheDocument()
    expect(screen.getByLabelText(/No architecture is declared for Provider A/)).toBeInTheDocument()
  })

  it('when GitHub holds something else than was shown, changes nothing, says so and shows the state as it now is', async () => {
    const fake = await show(cloudView({ destinations: [PROVIDER] }))
    const now = cloudView({ destinations: [PROVIDER], state: stateView({ kind: 'unrecognised', current: { kind: 'unrecognised', usable: true, labels: ['z'], value: '["z"]' }, changedOutside: true }) })
    fake.failures.set('switchTo', new ApiError(409, 'state_changed', 'Changed.', { view: now }))
    fireEvent.click(button('Send new jobs to Provider A'))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Send new jobs to Provider A' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Nothing was changed' })
    expect(dialog).toHaveTextContent('GitHub now holds something other than what you were shown')
    expect(screen.getByRole('heading', { name: 'New jobs: Unrecognised' })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('shows a refusal by GitHub inside the dialog and keeps the state as it was', async () => {
    const fake = await show(cloudView({ destinations: [PROVIDER] }))
    fake.failures.set('switchTo', new ApiError(502, 'github_unavailable', 'GitHub did not accept the change.'))
    fireEvent.click(button('Send new jobs to Provider A'))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Send new jobs to Provider A' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('GitHub did not accept the change.')
    expect(screen.getByRole('heading', { name: 'New jobs: Own runners' })).toBeInTheDocument()
  })

  it('checks now, and sets or clears the switch-back time, through the server', async () => {
    const on = cloudView({
      state: stateView({ kind: 'destination', current: { kind: 'destination', destinationId: 'dst_p', name: 'Provider A', labels: ['provider-a-arm64'] } }),
      destinations: [{ ...PROVIDER, on: true }],
    })
    const fake = await show(on)
    fireEvent.click(button('Check now'))
    await waitFor(() => expect(fake.called('refresh')).toHaveLength(1))
    fireEvent.click(button('Switch back in 4 hours'))
    await waitFor(() => expect(fake.called('setSwitchBack')).toEqual([[{ afterMinutes: 240 }]]))
  })

  it('says "at least" and what is missing for a total short by a repository that is not being looked at; a complete total has neither', async () => {
    await show(cloudView({
      spend: { period: '2023-11', totalMicros: 20_000, budgetMicros: 60_000, includesEstimate: true, incomplete: true, readAt: null, repositoriesCounted: 3, missing: [{ kind: 'not_looked_at', repository: 'acme/api', reason: 'installation_suspended' }], unknownDestinations: [] },
    }))
    expect(screen.getByText('Spend this period').nextElementSibling).toHaveTextContent(/^at least \$0\.02 of \$0\.06 · includes an estimate incomplete\. Figures lag\./)
    expect(screen.getByRole('list', { name: 'Not in the total' })).toHaveTextContent('acme/api is not being looked at: the installation of the App on its account is suspended. Whatever runs in it now is not counted.')
    cleanup()
    await show(cloudView({ spend: { period: '2023-11', totalMicros: 20_000, budgetMicros: 60_000, includesEstimate: true, incomplete: false, readAt: null, repositoriesCounted: 3, missing: [], unknownDestinations: [] } }))
    expect(screen.getByText('Spend this period').nextElementSibling).toHaveTextContent(/^\$0\.02 of \$0\.06 · includes an estimate\. Figures lag\./)
    expect(screen.queryByRole('list', { name: 'Not in the total' })).toBeNull()
  })

  it('names the repository in its heading only when one is connected', async () => {
    await show(cloudView({ repository: null }))
    expect(screen.getByText('Cloud switch')).toBeInTheDocument()
    cleanup()
    await show(cloudView())
    expect(screen.getByText('Cloud switch · octo/private-repo')).toBeInTheDocument()
  })

  it('gives the spend so far with its lag, and the record of changes in words', async () => {
    await show(cloudView({
      spend: { period: '2023-11', totalMicros: 4_250_000, budgetMicros: 10_000_000, includesEstimate: true, incomplete: true, readAt: NOW - 600_000, repositoriesCounted: 1, missing: [], unknownDestinations: ['Provider A'] },
      destinations: [PROVIDER],
      events: [
        { id: 3, at: NOW, type: 'auto_switch_back', cause: 'timer', by: null, detail: { outcome: 'done' } },
        { id: 2, at: NOW - 1000, type: 'external_change', cause: 'outside', by: null, detail: { from: 'own', to: 'dst:dst_p' } },
        { id: 1, at: NOW - 2000, type: 'switch_confirmed', cause: 'operator', by: 'alice', detail: { to: 'dst:dst_p' } },
      ],
    }))
    // Incomplete is never a bare figure: "at least", the mark, and what is not in it.
    const spent = screen.getByText('Spend this period').nextElementSibling!
    expect(spent).toHaveTextContent(/^at least \$4\.25 of \$10\.00 · includes an estimate incomplete · read .*Figures lag\./)
    expect(within(spent as HTMLElement).getByText('incomplete')).toHaveClass('status-warning')
    expect(within(screen.getByRole('list', { name: 'Not in the total' })).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Provider A: its spend is unknown, so it is not in the total.'])
    expect(screen.getByRole('link', { name: 'Spend' })).toHaveAttribute('href', '/spend')
    const record = screen.getByRole('list', { name: 'Recent changes' })
    const items = within(record).getAllByRole('listitem').map((item) => item.textContent)
    expect(items[0]).toContain('Switched back to own runners at the switch-back time')
    expect(items[1]).toContain('Changed outside Running Man: from own runners to Provider A')
    expect(items[2]).toContain('GitHub confirmed: new jobs go to Provider A, by alice')
  })
})
