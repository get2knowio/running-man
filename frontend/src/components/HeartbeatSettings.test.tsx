import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { HeartbeatView } from '../../../shared/heartbeat'
import type { Snapshot } from '../../../shared/snapshot'
import { apiFetch } from '../api/client'
import { heartbeatSetting, heartbeatView, NOW, snapshot } from '../test/fixtures'
import HeartbeatSettings from './HeartbeatSettings'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => { vi.mocked(apiFetch).mockReset() })
afterEach(cleanup)

function show(heartbeat: Partial<HeartbeatView> = {}) {
  const saved: Snapshot[] = []
  render(<HeartbeatSettings snapshot={snapshot({ heartbeat: heartbeatView(heartbeat) })} onSaved={(next) => saved.push(next)} />)
  return saved
}

const form = () => screen.getByRole('form', { name: 'Availability heartbeat' })
const field = (name: RegExp | string) => within(form()).getByLabelText(name)
const sent = () => JSON.parse(String(vi.mocked(apiFetch).mock.calls.at(-1)![1]!.body))

describe('the availability heartbeat in Settings', () => {
  it('is off until someone turns it on, and says that it is optional', () => {
    show()
    expect(field(/Dispatch the heartbeat workflow/)).not.toBeChecked()
    expect(field(/^Workflow file/)).toHaveValue('')
    expect(field(/^Ref/)).toHaveValue('')
    expect(field(/^Interval, in minutes/)).toHaveValue(10)
    expect(form()).toHaveTextContent('Optional, and off unless you turn it on.')
    expect(screen.getByRole('status', { name: 'Heartbeat now' })).toHaveTextContent('Heartbeat: off.')
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it('says what the permission also allows, as a warning, whether or not the App has it', () => {
    show()
    const note = screen.getByRole('note', { name: 'Permission for the heartbeat' })
    expect(note).toHaveClass('message-warning')
    expect(note).toHaveTextContent('Repository permissions → Actions: Read and write')
    expect(note).toHaveTextContent('It also allows re-running and cancelling workflow runs, dispatching any workflow that has a workflow_dispatch trigger, and disabling and enabling workflows')
    expect(note).toHaveTextContent('it dispatches the one workflow file named here, in the connected repository. It never re-runs, cancels, disables or dispatches anything else.')
    expect(note).toHaveTextContent('Guard your other dispatchable workflows against a bot')
  })

  it.each([
    ['not_requested', 'The GitHub App does not have the permission this needs. Its owner adds it in GitHub'],
    ['approval_pending', 'the account where it is installed has not approved it yet'],
  ] as const)('when the permission is %s, says how it is added and that nothing is dispatched until then', (permission, text) => {
    show({ permission })
    const note = screen.getByRole('note', { name: 'Permission for the heartbeat' })
    expect(note).toHaveTextContent(text)
    expect(note).toHaveTextContent('Nothing is dispatched until it is granted.')
  })

  it('says that each heartbeat uses up a runner, and what that means with a capacity of 1', () => {
    show()
    expect(form()).toHaveTextContent('Each heartbeat uses up one runner for a few seconds; the pool replaces it. With a capacity of 1, a job that arrives at that moment waits for the replacement.')
    expect(form()).toHaveTextContent('[self-hosted, running-man-mac]')
  })

  it('saves what was typed, as the server expects it, and shows what came back', async () => {
    const next = snapshot({ heartbeat: heartbeatView({ status: 'ok', setting: heartbeatSetting({ intervalMinutes: 15 }) }) })
    vi.mocked(apiFetch).mockResolvedValue(next)
    const saved = show()
    fireEvent.click(field(/Dispatch the heartbeat workflow/))
    fireEvent.change(field(/^Workflow file/), { target: { value: ' runner-heartbeat.yml ' } })
    fireEvent.change(field(/^Interval, in minutes/), { target: { value: '15' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save heartbeat' }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1))
    expect(vi.mocked(apiFetch).mock.calls[0]![0]).toBe('/api/heartbeat')
    expect(vi.mocked(apiFetch).mock.calls[0]![1]).toMatchObject({ method: 'PUT' })
    // An empty ref is sent empty: the server reads the default branch.
    expect(sent()).toEqual({ enabled: true, workflow: 'runner-heartbeat.yml', ref: '', intervalMinutes: 15 })
    expect(await screen.findByRole('alert')).toHaveTextContent('Saved. The workflow is dispatched when a runner is idle and the last successful run is older than the interval.')
    expect(saved).toEqual([next])
  })

  it('starts from the saved setting; a ref that was read as the default branch is shown as that and sent empty again', async () => {
    vi.mocked(apiFetch).mockResolvedValue(snapshot())
    show({ status: 'ok', setting: heartbeatSetting({ ref: 'trunk', refIsDefault: true, intervalMinutes: 20 }) })
    expect(field(/Dispatch the heartbeat workflow/)).toBeChecked()
    expect(field(/^Workflow file/)).toHaveValue('runner-heartbeat.yml')
    expect(field(/^Ref/)).toHaveValue('')
    expect(field(/^Ref/)).toHaveAttribute('placeholder', 'trunk (the default branch)')
    expect(field(/^Interval, in minutes/)).toHaveValue(20)
    expect(screen.getByRole('status', { name: 'Heartbeat now' })).toHaveTextContent('Last changed by alice,')
    fireEvent.click(field(/Dispatch the heartbeat workflow/))
    fireEvent.click(screen.getByRole('button', { name: 'Save heartbeat' }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalled())
    expect(sent()).toEqual({ enabled: false, workflow: 'runner-heartbeat.yml', ref: '', intervalMinutes: 20 })
    expect(await screen.findByRole('alert')).toHaveTextContent('Saved. The heartbeat is off.')
  })

  it('a ref the operator typed is kept and sent', async () => {
    vi.mocked(apiFetch).mockResolvedValue(snapshot())
    show({ status: 'ok', setting: heartbeatSetting({ ref: 'release/1.x' }) })
    expect(field(/^Ref/)).toHaveValue('release/1.x')
    fireEvent.click(screen.getByRole('button', { name: 'Save heartbeat' }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalled())
    expect(sent().ref).toBe('release/1.x')
  })

  it("shows the server's refusal word for word and keeps what was typed", async () => {
    const { ApiError } = await vi.importActual<typeof import('../api/client')>('../api/client')
    vi.mocked(apiFetch).mockRejectedValue(new ApiError(422, 'invalid_heartbeat', 'The workflow must be a plain file name ending .yml or .yaml.'))
    const saved = show()
    fireEvent.change(field(/^Workflow file/), { target: { value: '../x.yml' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save heartbeat' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The workflow must be a plain file name ending .yml or .yaml.')
    expect(alert).toHaveClass('message-error')
    expect(field(/^Workflow file/)).toHaveValue('../x.yml')
    expect(saved).toEqual([])
  })

  it.each([
    ['permission_missing', 'not_requested', 'Heartbeat stopped: the GitHub App may not dispatch workflows.', 'Dispatching a workflow needs the GitHub App permission "Actions: Read and write" on the repository.'],
    ['workflow_missing', 'granted', 'Heartbeat stopped: GitHub does not find the workflow, or the App may not read its runs.', 'GitHub answered 404 for runner-heartbeat.yml'],
    ['not_dispatchable', 'granted', 'Heartbeat stopped: GitHub refused the dispatch (422).', 'GitHub answered 422: runner-heartbeat.yml has no workflow_dispatch trigger on main, or main does not exist.'],
  ] as const)('a stop (%s) is a warning that says what to do, with "Try again"', async (reason, permission, line, remedy) => {
    vi.mocked(apiFetch).mockResolvedValue(snapshot())
    show({ status: 'stopped', reason, permission, setting: heartbeatSetting() })
    expect(screen.getByRole('status', { name: 'Heartbeat now' })).toHaveTextContent(line)
    const warning = screen.getByRole('alert')
    expect(warning).toHaveClass('message-warning')
    expect(warning).toHaveTextContent(remedy)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/heartbeat/retry', { method: 'POST', body: '{}' }))
  })

  it('offers "Try again" while it waits after an error, and not when all is well', () => {
    show({ status: 'not_dispatching', reason: 'github_unreachable', nextAttemptAt: NOW + 240_000, setting: heartbeatSetting() })
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.getByRole('status', { name: 'Heartbeat now' })).toHaveTextContent('Heartbeat: not dispatching: GitHub could not be reached. No successful run seen yet. GitHub is asked again')
    cleanup()
    show({ status: 'ok', setting: heartbeatSetting(), lastDispatchedAt: NOW, lastSuccessAt: NOW })
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
