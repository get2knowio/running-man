import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ApiError } from '../api/client'
import { cloudView, destinationView, fakeCloudApi } from '../test/fixtures'
import SwitchDialog from './SwitchDialog'

afterEach(cleanup)

const TARGET = destinationView({ id: 'dst_p', name: 'Provider A', kind: 'provider', labels: ['one', 'two'], declaredArch: 'unstated' })

function show(target: 'own' | typeof TARGET = TARGET) {
  const fake = fakeCloudApi()
  const view = cloudView({ destinations: [TARGET] })
  const handlers = { onDone: vi.fn(), onCancel: vi.fn(), onStateChanged: vi.fn() }
  render(<SwitchDialog view={view} target={target} api={fake.api} {...handlers} />)
  return { fake, view, ...handlers }
}

describe('the switch dialog', () => {
  it('says what is written, that it affects jobs queued afterwards, and that it is routing only', () => {
    show()
    const dialog = screen.getByRole('alertdialog', { name: 'Send new jobs to Provider A' })
    expect(dialog).toHaveTextContent('sets the variable RUNNING_MAN_RUNS_ON to ["one","two"]. Jobs queued afterwards ask for those labels.')
    expect(dialog).toHaveTextContent('Architecture of Provider A: architecture not stated.')
    expect(dialog).toHaveTextContent('Jobs already queued or running are not moved. This is routing, not a security boundary.')
    expect(dialog).not.toHaveTextContent(/runs started afterwards/i)
  })

  it('defaults the switch-back to four hours and offers never', () => {
    show()
    expect(screen.getByRole('combobox')).toHaveValue('240')
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['after 1 hour', 'after 4 hours', 'after 8 hours', 'after 24 hours', 'after 7 days', 'never: stay until I switch back'])
  })

  it('sends the reading the operator was shown, and hands the answer on', async () => {
    const { fake, view, onDone } = show()
    fireEvent.click(screen.getByRole('button', { name: 'Send new jobs to Provider A' }))
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(fake.state.view))
    expect(fake.called('switchTo')).toEqual([[{ target: 'dst_p', shownReadingAt: view.state.readingAt, switchBack: { afterMinutes: 240 }, confirm: [] }]])
  })

  it('to own runners: no switch-back time is asked for or sent', async () => {
    const { fake, view } = show('own')
    expect(screen.queryByRole('combobox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Switch back' }))
    await waitFor(() => expect(fake.called('switchTo')).toEqual([[{ target: 'own', shownReadingAt: view.state.readingAt, confirm: [] }]]))
  })

  it('a needed confirmation keeps the change back until it is ticked', async () => {
    const { fake, onDone } = show()
    fake.failures.set('switchTo', new ApiError(409, 'confirmation_required', 'Confirm.', { details: [{ code: 'architecture_unstated' }] }))
    fireEvent.click(screen.getByRole('button', { name: 'Send new jobs to Provider A' }))
    const box = await screen.findByLabelText(/No architecture is declared for Provider A\. Running Man cannot say whether jobs will run on the architecture they expect\./)
    expect(box.closest('label')).toHaveClass('message-warning')
    expect(screen.getByRole('button', { name: 'Confirm and change' })).toBeDisabled()
    expect(onDone).not.toHaveBeenCalled()
    fireEvent.click(box)
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and change' }))
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(fake.called('switchTo')[1]![0]).toMatchObject({ confirm: ['architecture_unstated'] })
  })

  it('when the state changed meanwhile, hands on the state as it now is and does not report a change', async () => {
    const { fake, onDone, onStateChanged, onCancel } = show()
    const now = cloudView({ variableName: 'NOW' })
    fake.failures.set('switchTo', new ApiError(409, 'state_changed', 'Changed.', { view: now }))
    fireEvent.click(screen.getByRole('button', { name: 'Send new jobs to Provider A' }))
    expect(await screen.findByRole('alertdialog', { name: 'Nothing was changed' })).toBeInTheDocument()
    expect(onStateChanged).toHaveBeenCalledWith(now)
    expect(onDone).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onCancel).toHaveBeenCalled()
  })

  it('cancel sends nothing', () => {
    const { fake, onCancel } = show()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalled()
    expect(fake.calls).toEqual([])
  })
})
