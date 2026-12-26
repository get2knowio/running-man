import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ApiError } from '../api/client'
import { cloudView, destinationView, fakeCloudApi } from '../test/fixtures'
import BudgetForm from './BudgetForm'

afterEach(cleanup)

describe('the budget form', () => {
  it('starts from what is stored', () => {
    render(<BudgetForm view={cloudView({ budget: { totalMicros: 12_500_000, thresholds: [40, 90], action: 'switch_back', comparisonDestinationId: 'dst_hosted' } })} api={fakeCloudApi().api} onSaved={vi.fn()} />)
    expect(screen.getByLabelText(/^Total budget in dollars/)).toHaveValue('12.5')
    expect(screen.getByLabelText(/^Warn at these percentages/)).toHaveValue('40, 90')
    expect(screen.getByLabelText('warn, and switch new jobs back to own runners')).toBeChecked()
    expect(screen.getByLabelText(/^GitHub-hosted/)).toBeChecked()
  })

  it('says in every case that the action is not a cap, and why', () => {
    render(<BudgetForm view={cloudView()} api={fakeCloudApi().api} onSaved={vi.fn()} />)
    expect(screen.getByText(/Not a cap\. Sources report with a delay, so the action acts as of the last reading; jobs already queued or running are not stopped; it acts once per budget and month, and only for the total or for the destination that is on\./)).toBeInTheDocument()
  })

  it('a destination without a declared rate can be chosen for comparison, and is said to have none', () => {
    render(<BudgetForm view={cloudView({ destinations: [destinationView({ rateMicrosPerMinute: null })] })} api={fakeCloudApi().api} onSaved={vi.fn()} />)
    expect(screen.getByLabelText('GitHub-hosted (no rate declared)')).toBeInTheDocument()
  })

  it('thresholds that are not whole percentages are not sent; a refusal by the server is shown', async () => {
    const fake = fakeCloudApi()
    render(<BudgetForm view={cloudView()} api={fake.api} onSaved={vi.fn()} />)
    fireEvent.change(screen.getByLabelText(/^Warn at these percentages/), { target: { value: '50, most' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save budgets' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Thresholds are whole percentages, such as 50, 80, 100.')
    expect(fake.calls).toEqual([])
    fireEvent.change(screen.getByLabelText(/^Warn at these percentages/), { target: { value: '0' } })
    fake.failures.set('setBudget', new ApiError(422, 'invalid_budget', 'Thresholds are 1 to 5 different whole percentages from 1 to 100.'))
    fireEvent.click(screen.getByRole('button', { name: 'Save budgets' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Thresholds are 1 to 5 different whole percentages from 1 to 100.'))
  })
})
