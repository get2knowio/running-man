import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { destinationView, fakeCloudApi } from '../test/fixtures'
import DestinationForm from './DestinationForm'

afterEach(cleanup)

const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

describe('the destination form', () => {
  it('starts a new destination with no architecture stated and nothing assumed from a name', () => {
    render(<DestinationForm api={fakeCloudApi().api} hostedAllowed onSaved={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByLabelText(/^Architecture, as you declare it/)).toHaveValue('unstated')
    type(/^Name/, 'arm64-runners')
    type(/^Labels/, 'ubuntu-24.04-arm')
    // Neither the name nor the label changes what is declared.
    expect(screen.getByLabelText(/^Architecture, as you declare it/)).toHaveValue('unstated')
    expect(screen.getByText(/Declared by you, not measured, and never read from a label\./)).toBeInTheDocument()
  })

  it('a GitHub-hosted destination has no usage source to choose: its figures come from GitHub', async () => {
    const fake = fakeCloudApi()
    const onSaved = vi.fn()
    render(<DestinationForm api={fake.api} hostedAllowed onSaved={onSaved} onCancel={vi.fn()} />)
    expect(screen.getByLabelText(/^Kind/)).toHaveValue('github_hosted')
    expect(screen.queryByLabelText(/^Where its usage figures come from/)).toBeNull()
    type(/^Name/, 'GitHub-hosted')
    type(/^Labels/, 'ubuntu-24.04-arm')
    fireEvent.click(screen.getByRole('button', { name: 'Define destination' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(fake.called('createDestination')).toEqual([[{ name: 'GitHub-hosted', kind: 'github_hosted', labels: ['ubuntu-24.04-arm'], declaredArch: 'unstated', rateMicrosPerMinute: null, budgetMicros: null, included: { kind: 'none', value: null } }]])
  })

  it('an included allowance in dollars is sent in micro-dollars; one in minutes must be whole', async () => {
    const fake = fakeCloudApi()
    render(<DestinationForm api={fake.api} hostedAllowed={false} onSaved={vi.fn()} onCancel={vi.fn()} />)
    type(/^Name/, 'P')
    type(/^Labels/, 'p')
    fireEvent.change(screen.getByLabelText('Included allowance'), { target: { value: 'minutes' } })
    type(/^Included minutes/, '12.5')
    fireEvent.click(screen.getByRole('button', { name: 'Define destination' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Included minutes must be a whole number.')
    fireEvent.change(screen.getByLabelText('Included allowance'), { target: { value: 'amount' } })
    type(/^Included dollars/, '15')
    fireEvent.click(screen.getByRole('button', { name: 'Define destination' }))
    await waitFor(() => expect(fake.called('createDestination')[0]![0]).toMatchObject({ kind: 'provider', included: { kind: 'amount', value: 15_000_000 }, usageSource: 'none', usageUrl: null }))
  })

  it('changing one keeps its kind, starts from what is stored, and can clear the rate', async () => {
    const fake = fakeCloudApi()
    const existing = destinationView({ id: 'dst_p', name: 'Provider A', kind: 'provider', labels: ['a', 'b'], declaredArch: 'x64', rateMicrosPerMinute: 2_500, budgetMicros: 1_000_000, included: { kind: 'minutes', value: 3000 }, usageSource: 'manual' })
    render(<DestinationForm api={fake.api} existing={existing} hostedAllowed onSaved={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByLabelText(/^Labels/)).toHaveValue('a, b')
    expect(screen.getByLabelText(/^Architecture, as you declare it/)).toHaveValue('x64')
    expect(screen.getByLabelText(/^Included minutes/)).toHaveValue('3000')
    type(/^Rate in dollars a minute/, '')
    fireEvent.click(screen.getByRole('button', { name: 'Save destination' }))
    await waitFor(() => expect(fake.called('updateDestination')).toEqual([['dst_p', { name: 'Provider A', labels: ['a', 'b'], declaredArch: 'x64', rateMicrosPerMinute: null, budgetMicros: 1_000_000, included: { kind: 'minutes', value: 3000 }, usageSource: 'manual', usageUrl: null }]]))
  })

  it('cancel sends nothing', () => {
    const fake = fakeCloudApi()
    const onCancel = vi.fn()
    render(<DestinationForm api={fake.api} hostedAllowed onSaved={vi.fn()} onCancel={onCancel} />)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalled()
    expect(fake.calls).toEqual([])
  })
})
