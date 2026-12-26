import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CloudView } from '../../../shared/cloud-view'
import { ApiError } from '../api/client'
import { cloudView, destinationView, fakeCloudApi, NOW, permissions, stateView } from '../test/fixtures'
import CloudSettings from './CloudSettings'

afterEach(cleanup)

const PROVIDER = destinationView({ id: 'dst_p', name: 'Provider A', kind: 'provider', labels: ['provider-a-arm64'], declaredArch: 'x64', rateMicrosPerMinute: 2_500, budgetMicros: 10_000_000, usageSource: 'http_json', usageUrl: 'https://usage.example.com/u' })
const MANUAL = destinationView({ id: 'dst_m', name: 'By hand', kind: 'provider', labels: ['by-hand'], usageSource: 'manual' })

async function show(view: Partial<CloudView> = {}) {
  const fake = fakeCloudApi({ view: cloudView(view) })
  render(<CloudSettings api={fake.api} />)
  await screen.findByRole('heading', { name: 'Cloud destinations' })
  return fake
}

const type = (label: string | RegExp, value: string, within_: HTMLElement = document.body) => fireEvent.change(within(within_).getByLabelText(label), { target: { value } })
const click = (name: string | RegExp, within_: HTMLElement = document.body) => fireEvent.click(within(within_).getByRole('button', { name }))

describe('cloud destinations in Settings', () => {
  it('lists each destination with its labels, its declared architecture, rate, budget and source, and states the limits', async () => {
    await show({ destinations: [destinationView({ on: true }), PROVIDER] })
    const list = within(screen.getByRole('list', { name: 'Defined destinations' })).getAllByRole('listitem')
    expect(list[0]).toHaveTextContent("GitHub-hosted (on) · GitHub-hosted · ubuntu-24.04-arm · arm64, declared by you, not measured · $0.005 a minute, declared · no budget · GitHub's billing for the account")
    expect(list[1]).toHaveTextContent('Provider A · provider · provider-a-arm64 · x64, declared by you, not measured · $0.0025 a minute, declared · budget $10.00 · a usage address')
    expect(screen.getByRole('note', { name: 'Limits of the switch' })).toHaveTextContent('not a security boundary')
    // A destination that is on cannot be removed.
    expect(screen.getByRole('button', { name: 'Remove GitHub-hosted' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Remove Provider A' })).toBeEnabled()
  })

  it('renders nothing until the view has loaded, and nothing for an answer that is not the view', async () => {
    const fake = fakeCloudApi()
    fake.api.getCloud = async () => ({ operator: 'alice' }) as never
    const { container } = render(<CloudSettings api={fake.api} />)
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })

  it('defines a destination from what the operator declares, in micro-dollars', async () => {
    const fake = await show({ destinations: [] })
    click('Define a destination')
    const form = screen.getByRole('form', { name: 'Define a destination' })
    expect(form).toHaveTextContent('Declared by you, not measured, and never read from a label.')
    expect(form).toHaveTextContent('Running Man writes them to the variable as you enter them and checks none of them.')
    type('Name', 'Provider A', form)
    fireEvent.change(within(form).getByLabelText(/^Kind/), { target: { value: 'provider' } })
    type(/^Labels/, 'provider-a-arm64, second-label', form)
    fireEvent.change(within(form).getByLabelText(/^Architecture, as you declare it/), { target: { value: 'arm64' } })
    type(/^Rate in dollars a minute/, '0.0025', form)
    type(/^Budget in dollars/, '10', form)
    fireEvent.change(within(form).getByLabelText('Included allowance'), { target: { value: 'minutes' } })
    type('Included minutes', '3000', form)
    fireEvent.change(within(form).getByLabelText(/^Where its usage figures come from/), { target: { value: 'http_json' } })
    type(/^Usage address/, 'https://usage.example.com/u', form)
    click('Define destination', form)
    await waitFor(() => expect(fake.called('createDestination')).toEqual([[{
      name: 'Provider A',
      kind: 'provider',
      labels: ['provider-a-arm64', 'second-label'],
      declaredArch: 'arm64',
      rateMicrosPerMinute: 2_500,
      budgetMicros: 10_000_000,
      included: { kind: 'minutes', value: 3000 },
      usageSource: 'http_json',
      usageUrl: 'https://usage.example.com/u',
    }]]))
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Define a destination' })).toBeNull())
  })

  it('refuses an amount that is not one before asking the server, and shows what the server refuses', async () => {
    const fake = await show({ destinations: [] })
    click('Define a destination')
    const form = screen.getByRole('form', { name: 'Define a destination' })
    type(/^Rate in dollars a minute/, 'cheap', form)
    click('Define destination', form)
    expect(await within(form).findByRole('alert')).toHaveTextContent('The rate must be an amount in dollars')
    expect(fake.called('createDestination')).toEqual([])
    type(/^Rate in dollars a minute/, '', form)
    fake.failures.set('createDestination', new ApiError(422, 'invalid_destination', 'Those are the labels of your own runners. A destination must ask for something else.'))
    click('Define destination', form)
    expect(await within(form).findByRole('alert')).toHaveTextContent('Those are the labels of your own runners.')
  })

  it('only one GitHub-hosted destination can be defined; the kind of an existing one cannot be changed', async () => {
    await show({ destinations: [destinationView(), PROVIDER] })
    click('Define a destination')
    expect(within(screen.getByLabelText(/^Kind/)).getAllByRole('option').map((option) => option.textContent)).toEqual(["Another provider's runners"])
    click('Cancel')
    click('Edit Provider A')
    const form = screen.getByRole('form', { name: 'Change Provider A' })
    expect(within(form).queryByLabelText('Kind')).toBeNull()
    expect(within(form).getByLabelText(/^Labels/)).toHaveValue('provider-a-arm64')
    expect(within(form).getByLabelText(/^Rate in dollars a minute/)).toHaveValue('0.0025')
  })

  it('changes and removes a destination through the server', async () => {
    const fake = await show({ destinations: [PROVIDER] })
    click('Edit Provider A')
    const form = screen.getByRole('form', { name: 'Change Provider A' })
    type('Name', 'Renamed', form)
    click('Save destination', form)
    await waitFor(() => expect(fake.called('updateDestination')[0]).toMatchObject(['dst_p', { name: 'Renamed', labels: ['provider-a-arm64'], usageUrl: 'https://usage.example.com/u' }]))
    fake.failures.set('removeDestination', new ApiError(409, 'destination_in_use', 'GitHub currently holds this destination\'s labels.'))
    click('Remove Provider A')
    expect(await screen.findByRole('alert')).toHaveTextContent("GitHub currently holds this destination's labels.")
  })

  it('gives the line a workflow needs, and lets the name change only on own runners', async () => {
    const fake = await show()
    const form = screen.getByRole('form', { name: 'The line in a workflow' })
    expect(form).toHaveTextContent(`runs-on: \${{ fromJSON(vars.RUNNING_MAN_RUNS_ON || '["self-hosted","linux","ARM64","running-man-mac"]') }}`)
    expect(form).toHaveTextContent('Running Man does not read or edit workflows.')
    expect(form).toHaveTextContent('Never create an organization variable of the same name.')
    type(/^Variable name/, 'CI_RUNS_ON', form)
    click('Change name', form)
    await waitFor(() => expect(fake.called('setVariableName')).toEqual([['CI_RUNS_ON']]))
    cleanup()
    await show({ state: stateView({ kind: 'destination', current: { kind: 'destination', destinationId: 'dst_p', name: 'Provider A', labels: ['x'] } }) })
    expect(screen.getByLabelText(/^Variable name/)).toBeDisabled()
    expect(screen.getByText(/Switch back to your own runners first/)).toBeInTheDocument()
  })

  it('explains the missing permission here too', async () => {
    await show({ access: 'none', permissions: permissions({ actions_variables: 'approval_pending' }) })
    expect(screen.getByRole('note', { name: 'Permission for the cloud switch' })).toHaveTextContent('The App already requests it. The account where it is installed has not approved the request yet')
  })
})

describe('budgets in Settings', () => {
  it('saves the total, the thresholds, the action and the comparison, and says the action is not a cap', async () => {
    const fake = await show({ destinations: [destinationView(), PROVIDER] })
    const form = screen.getByRole('form', { name: 'Budgets' })
    expect(form).toHaveTextContent('Not a cap. Sources report with a delay, so the action acts as of the last reading; jobs already queued or running are not stopped')
    expect(form).toHaveTextContent('The saving shown on the Spend page is an estimate')
    expect(within(form).getByLabelText('warn only')).toBeChecked()
    type(/^Total budget in dollars/, '25.50', form)
    type(/^Warn at these percentages/, '25, 90', form)
    fireEvent.click(within(form).getByLabelText('warn, and switch new jobs back to own runners'))
    fireEvent.click(within(form).getByLabelText(/^GitHub-hosted \(\$0\.005 a minute, declared by you\)/))
    click('Save budgets', form)
    await waitFor(() => expect(fake.called('setBudget')).toEqual([[{ totalMicros: 25_500_000, thresholds: [25, 90], action: 'switch_back', comparisonDestinationId: 'dst_hosted' }]]))
    expect(await screen.findByText('Budget saved.')).toBeInTheDocument()
  })

  it('an empty total means no total budget; a total that is not an amount is not sent', async () => {
    const fake = await show({ budget: { totalMicros: 5_000_000, thresholds: [50, 80, 100], action: 'warn', comparisonDestinationId: null } })
    const form = screen.getByRole('form', { name: 'Budgets' })
    expect(within(form).getByLabelText(/^Total budget in dollars/)).toHaveValue('5')
    type(/^Total budget in dollars/, 'lots', form)
    click('Save budgets', form)
    expect(await within(form).findByRole('alert')).toHaveTextContent('The total budget must be an amount in dollars.')
    expect(fake.called('setBudget')).toEqual([])
    type(/^Total budget in dollars/, '', form)
    click('Save budgets', form)
    await waitFor(() => expect(fake.called('setBudget')[0]![0]).toMatchObject({ totalMicros: null }))
  })
})

describe('usage sources in Settings', () => {
  const form = () => screen.getByRole('form', { name: "GitHub's figures" })

  it('says whose figures they are, and explains the optional organization permission before it is chosen', async () => {
    await show()
    expect(form()).toHaveTextContent("GitHub's billing figures are for the whole account octo, not only the connected repository.")
    expect(form()).toHaveTextContent('Opt-in. Needs the optional organization permission "Administration: Read-only", which also lets the App read other organization settings. It is not in the App by default')
    expect(within(form()).getByLabelText('not at all: estimates only')).toBeChecked()
    expect(within(form()).getByLabelText('through the GitHub App')).toBeEnabled()
  })

  it('does not offer the App route for a personal account, and says what works instead', async () => {
    await show({ githubUsage: { ...cloudView().githubUsage, accountType: 'User' } })
    expect(within(form()).getByLabelText('through the GitHub App')).toBeDisabled()
    expect(form()).toHaveTextContent('GitHub gives an App billing figures for an organization only')
  })

  it('stores a token write-only: sent once, the field cleared, and only that one is stored shown afterwards', async () => {
    const fake = await show()
    fireEvent.click(within(form()).getByLabelText('with a read-only token you supply'))
    const field = within(form()).getByLabelText(/^Token/)
    expect(field).toHaveAttribute('type', 'password')
    expect(form()).toHaveTextContent('Encrypted on this server, never returned by it, never logged. Tried once before it is kept.')
    fireEvent.change(field, { target: { value: 'github_pat_secret' } })
    type(/^Categories not to count/, 'Actions macOS, Actions Windows', form())
    fake.state.view = cloudView({ githubUsage: { ...cloudView().githubUsage, via: 'token', tokenConfigured: true, tokenScopes: '', tokenSavedBy: 'alice', tokenSavedAt: NOW } })
    click('Save usage source', form())
    await waitFor(() => expect(fake.called('setGithubUsage')).toEqual([[{ via: 'token', token: 'github_pat_secret', excludedSkus: ['Actions macOS', 'Actions Windows'] }]]))
    const after = await screen.findByLabelText(/^Replace the token/)
    expect(after).toHaveValue('')
    expect(form()).toHaveTextContent('A token is stored, saved by alice')
    expect(form()).toHaveTextContent('it is never shown again')
    expect(document.body.textContent).not.toContain('github_pat_secret')
  })

  it('asks before keeping a token GitHub reports as able to do more than read', async () => {
    const fake = await show()
    fireEvent.click(within(form()).getByLabelText('with a read-only token you supply'))
    fireEvent.change(within(form()).getByLabelText(/^Token/), { target: { value: 'ghp_broad' } })
    fake.failures.set('setGithubUsage', new ApiError(409, 'confirmation_required', 'Broad.', { needed: ['broad_token'], scopes: 'repo, admin:org' }))
    click('Save usage source', form())
    const warning = await within(form()).findByRole('alert')
    expect(warning).toHaveClass('message-warning')
    expect(warning).toHaveTextContent('GitHub reports that this token can do more than read (repo, admin:org). A read-only token is enough')
    click('Store this token anyway', form())
    await waitFor(() => expect(fake.called('setGithubUsage')[1]![0]).toMatchObject({ via: 'token', token: 'ghp_broad', confirmBroadToken: true }))
  })

  it('shows a refusal and stores nothing', async () => {
    const fake = await show()
    fireEvent.click(within(form()).getByLabelText('through the GitHub App'))
    fake.failures.set('setGithubUsage', new ApiError(422, 'credential_rejected', 'GitHub did not give usable billing figures that way. Nothing was stored.'))
    click('Save usage source', form())
    expect(await within(form()).findByRole('alert')).toHaveTextContent('Nothing was stored.')
  })

  it('a usage address takes a credential that is tried, stored and never shown; it can be removed', async () => {
    const fake = await show({ destinations: [PROVIDER] })
    const section = screen.getByRole('form', { name: 'Credential for Provider A' })
    expect(section).toHaveTextContent('https://usage.example.com/u')
    expect(section).toHaveTextContent('No credential is stored: the address is asked without one.')
    const field = within(section).getByLabelText(/^Credential \(optional\)/)
    expect(field).toHaveAttribute('type', 'password')
    fireEvent.change(field, { target: { value: 'usage-secret' } })
    fake.state.view = cloudView({ destinations: [{ ...PROVIDER, credential: { configured: true, savedBy: 'alice', savedAt: NOW } }] })
    click('Try and store credential', section)
    await waitFor(() => expect(fake.called('saveCredential')).toEqual([['dst_p', 'usage-secret']]))
    const stored = await screen.findByRole('form', { name: 'Credential for Provider A' })
    await waitFor(() => expect(stored).toHaveTextContent('A credential is stored, saved by alice'))
    expect(within(stored).getByLabelText(/^Replace the credential/)).toHaveValue('')
    expect(document.body.textContent).not.toContain('usage-secret')
    click('Remove credential', stored)
    await waitFor(() => expect(fake.called('removeCredential')).toEqual([['dst_p']]))
  })

  it('figures entered by hand are sent in micro-dollars and said to be entered by hand', async () => {
    const fake = await show({ destinations: [MANUAL] })
    const section = screen.getByRole('form', { name: 'Figures for By hand' })
    type('Minutes this month', '1240', section)
    type('Value in dollars this month', '3.10', section)
    click('Enter figures', section)
    await waitFor(() => expect(fake.called('enterReading')).toEqual([['dst_m', { minutes: 1240, valueMicros: 3_100_000, billedMicros: null }]]))
    expect(await within(section).findByRole('alert')).toHaveTextContent('They are shown as entered by hand.')
    type('Value in dollars this month', 'much', section)
    click('Enter figures', section)
    expect(await within(section).findByRole('alert')).toHaveTextContent('Enter whole minutes and amounts in dollars.')
    expect(fake.called('enterReading')).toHaveLength(1)
  })
})
