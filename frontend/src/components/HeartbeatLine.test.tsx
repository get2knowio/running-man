import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { HeartbeatReason, HeartbeatView } from '../../../shared/heartbeat'
import { cloudView, fakeCloudApi, heartbeatSetting, heartbeatView, NOW, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import AvailabilityCard from './AvailabilityCard'
import { eventText } from './cloudText'
import { formatTime } from './format'
import HeartbeatLine from './HeartbeatLine'

afterEach(cleanup)

const show = (heartbeat: Partial<HeartbeatView>) => {
  render(<MemoryRouter><HeartbeatLine heartbeat={heartbeatView(heartbeat)} /></MemoryRouter>)
  return screen.getByRole('note', { name: 'Availability heartbeat' })
}
const on = heartbeatSetting()

describe('the heartbeat line on the dashboard', () => {
  it('says off, and nothing more, when it is off', () => {
    const line = show({})
    expect(line).toHaveTextContent(/^Heartbeat: off\.$/)
    expect(line).not.toHaveClass('message-warning')
    cleanup()
    expect(show({ setting: heartbeatSetting({ enabled: false }) })).toHaveTextContent(/^Heartbeat: off\.$/)
  })

  it('says when it last dispatched and when the workflow last succeeded, and what it dispatches', () => {
    const line = show({ status: 'ok', setting: on, lastDispatchedAt: NOW - 120_000, lastSuccessAt: NOW - 100_000 })
    expect(line).toHaveTextContent(`Heartbeat: last dispatched ${formatTime(NOW - 120_000)}, last success ${formatTime(NOW - 100_000)}.`)
    expect(line).toHaveTextContent('runner-heartbeat.yml on main, every 10 minutes while some host has an idle runner.')
    expect(line).not.toHaveClass('message-warning')
  })

  it('after a restart it does not claim a dispatch it does not remember', () => {
    expect(show({ status: 'ok', setting: on, lastSuccessAt: NOW })).toHaveTextContent(`Heartbeat: not dispatched since this server started, last success ${formatTime(NOW)}.`)
  })

  it.each([
    ['all_busy', 'no host has an idle runner'],
    ['not_in_contact', 'every host is out of contact'],
    ['pool_off', 'every host is drained'],
    ['draining', 'every host is draining'],
    ['not_paired', 'no host is paired'],
    ['reconciling', 'every host is being reconciled'],
    ['held', 'launches are held on every host'],
    ['nothing_offered', 'no host offers anything this release can run'],
    ['run_in_progress', 'the last heartbeat run has not finished'],
    ['last_run_failed', 'the last heartbeat run did not succeed, and the next is not due yet'],
    ['request_budget', "this hour's requests to GitHub are used up"],
    ['rate_limited', 'GitHub is limiting requests'],
    ['credential_refused', "GitHub does not accept the App's credential: the installation may be suspended or removed"],
    ['access_refused', 'GitHub refused the request (403) although the permission is listed as granted'],
    ['workflow_unconfirmed', 'GitHub did not find the workflow just now; asking again'],
  ] as Array<[HeartbeatReason, string]>)('says why it is not dispatching: %s', (reason, text) => {
    const line = show({ status: 'not_dispatching', reason, setting: on, lastSuccessAt: NOW - 600_000 })
    expect(line).toHaveTextContent(`Heartbeat: not dispatching: ${text}. Last success ${formatTime(NOW - 600_000)}.`)
    expect(line).not.toHaveClass('message-warning')
  })

  it.each([
    ['all_busy', 'no started host has an idle runner'],
    ['held', 'no host is ready: the nearest has its launches held'],
    ['draining', 'no host is ready: the nearest is draining'],
    ['pool_off', 'no host is ready: the nearest is drained'],
    ['reconciling', 'no host is ready: the nearest is being reconciled'],
    ['not_in_contact', 'no host is ready: the nearest is out of contact'],
  ] as Array<[HeartbeatReason, string]>)('when the hosts differ, names the one nearest to taking it in one phrase, not each host: %s', (reason, text) => {
    const line = show({ status: 'not_dispatching', reason, everyHost: false, setting: on, lastSuccessAt: NOW - 600_000 })
    expect(line).toHaveTextContent(`Heartbeat: not dispatching: ${text}. Last success ${formatTime(NOW - 600_000)}.`)
  })

  it('with a label set, says which hosts it is about, and what it dispatches for', () => {
    const labelled = heartbeatSetting({ label: 'team-ci' })
    expect(show({ status: 'not_dispatching', reason: 'pool_off', setting: labelled })).toHaveTextContent('Heartbeat: not dispatching: every host is drained among those that carry the label team-ci.')
    cleanup()
    expect(show({ status: 'not_dispatching', reason: 'label_unmatched', setting: labelled })).toHaveTextContent("Heartbeat: not dispatching: no host's runners carry the label team-ci.")
    cleanup()
    expect(show({ status: 'ok', setting: labelled, lastDispatchedAt: NOW, lastSuccessAt: NOW })).toHaveTextContent('runner-heartbeat.yml on main, every 10 minutes while some host that carries team-ci has an idle runner.')
  })

  it('says when GitHub is asked again while it waits after an error', () => {
    expect(show({ status: 'not_dispatching', reason: 'github_unreachable', setting: on, nextAttemptAt: NOW + 480_000 })).toHaveTextContent(
      `Heartbeat: not dispatching: GitHub could not be reached. No successful run seen yet. GitHub is asked again ${formatTime(NOW + 480_000)}.`
    )
  })

  it.each([
    ['permission_missing', 'not_requested', 'Dispatching a workflow needs the GitHub App permission "Actions: Read and write" on the repository.'],
    ['permission_missing', 'approval_pending', 'the account where it is installed has not approved it yet'],
    ['workflow_missing', 'granted', 'GitHub answered 404 for runner-heartbeat.yml'],
    ['not_dispatchable', 'granted', 'GitHub answered 422: runner-heartbeat.yml has no workflow_dispatch trigger on main'],
  ] as const)('a stop is a warning that says why and what to do: %s (%s)', (reason, permission, text) => {
    const line = show({ status: 'stopped', reason, permission, setting: on })
    expect(line).toHaveClass('message', 'message-warning')
    expect(line).toHaveTextContent('Heartbeat stopped:')
    expect(line).toHaveTextContent(text)
    expect(within(line).getByRole('link', { name: 'Open Settings' })).toHaveAttribute('href', '/settings')
  })

  it('is on the availability card, below what it reports on, and changes none of what that card says', async () => {
    const fake = fakeCloudApi({ view: cloudView() })
    render(
      <WithState initial={snapshot({ heartbeat: heartbeatView({ status: 'not_dispatching', reason: 'all_busy', setting: on }) })}>
        <AvailabilityCard api={fake.api} />
      </WithState>
    )
    await screen.findByText(/Jobs are those of octo\/private-repo only/)
    expect(screen.getByRole('note', { name: 'Availability heartbeat' })).toHaveTextContent('Heartbeat: not dispatching: no host has an idle runner.')
    expect(screen.getByRole('status')).toHaveTextContent('1 runner is idle. No job is waiting for them.')
  })

  it('a snapshot from a server that does not send it shows nothing', () => {
    render(<MemoryRouter><HeartbeatLine heartbeat={undefined} /></MemoryRouter>)
    expect(screen.queryByRole('note', { name: 'Availability heartbeat' })).toBeNull()
  })
})

describe('the change record', () => {
  const event = (detail: Record<string, unknown>) => ({ id: 1, at: NOW, type: 'heartbeat_changed', cause: 'operator' as const, by: 'alice', detail })

  it('says when the heartbeat followed a renamed default branch, as nobody\'s change (#82)', () => {
    const followed = { id: 2, at: NOW, type: 'heartbeat_changed', cause: 'system' as const, by: null, detail: { enabled: true, workflow: 'runner-heartbeat.yml', ref: 'trunk', from: 'main', followed: 'default_branch', intervalMinutes: 10 } }
    expect(eventText(followed, String)).toBe('Availability heartbeat follows the default branch: trunk, was main')
  })

  it('says who turned the heartbeat on, for which workflow, and who turned it off', () => {
    expect(eventText(event({ enabled: true, workflow: 'runner-heartbeat.yml', ref: 'main', intervalMinutes: 10 }), String)).toBe('Availability heartbeat on: runner-heartbeat.yml on main, every 10 minutes, by alice')
    expect(eventText(event({ enabled: false, workflow: 'runner-heartbeat.yml', ref: 'main', intervalMinutes: 10 }), String)).toBe('Availability heartbeat turned off, by alice')
    expect(eventText(event({ enabled: true, workflow: 'runner-heartbeat.yml', ref: 'main', intervalMinutes: 10, label: null }), String)).toBe('Availability heartbeat on: runner-heartbeat.yml on main, every 10 minutes, by alice')
    expect(eventText(event({ enabled: true, workflow: 'runner-heartbeat.yml', ref: 'main', intervalMinutes: 10, label: 'team-ci' }), String)).toBe('Availability heartbeat on: runner-heartbeat.yml on main, every 10 minutes, for hosts that carry team-ci, by alice')
  })
})
