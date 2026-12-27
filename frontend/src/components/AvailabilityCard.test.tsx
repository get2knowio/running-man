import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import type { Availability, CloudView } from '../../../shared/cloud-view'
import { cloudSummary, cloudView, fakeCloudApi, NOW, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import AvailabilityCard from './AvailabilityCard'

afterEach(cleanup)

async function show(availability: Partial<Availability>, view: Partial<CloudView> = {}) {
  const full = cloudView(view)
  const fake = fakeCloudApi({ view: full })
  render(
    <WithState initial={snapshot({ cloud: cloudSummary({ availability: { ...cloudSummary().availability, ...availability } }) })}>
      <AvailabilityCard api={fake.api} />
    </WithState>
  )
  await screen.findByText(/Jobs are those of octo\/private-repo only/)
  return fake
}

describe('the availability card', () => {
  it('says when the own runners can take a job', async () => {
    await show({})
    expect(screen.getByRole('heading', { name: 'Your own runners can take a job' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('1 runner is idle. No job is waiting for them.')
    expect(screen.getByText('Running Man never switches by itself because of this. It shows it, and you decide.')).toBeInTheDocument()
  })

  it.each([
    ['not_paired', 'nothing has registered'],
    ['not_in_contact', 'no host is in contact'],
    ['reconciling', 'the hosts are being reconciled'],
    ['pool_off', 'nothing is started'],
    ['draining', 'the hosts are draining'],
    ['held', 'launches are held'],
    ['all_busy', 'every runner is busy or still starting'],
    ['nothing_offered', 'no host offers anything this release can run'],
  ] as const)('says why not: %s', async (reason, text) => {
    await show({ ownCanTakeWork: false, reason, idle: 0, waiting: 2, oldestWaitingSince: NOW - 400_000 })
    expect(screen.getByRole('heading', { name: 'Your own runners cannot take a job now' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(`Not now: ${text}. 2 jobs are waiting for them, the oldest since`)
  })

  it('with several hosts, says of each whether it can take a job, and that GitHub chooses among them', async () => {
    await show({
      ownCanTakeWork: true,
      reason: null,
      idle: 1,
      hosts: [
        { hostId: 'host_1', name: 'Build Mac', canTakeWork: false, reason: 'draining', idle: 0 },
        { hostId: 'host_2', name: 'rack-01', canTakeWork: true, reason: null, idle: 1 },
      ],
    })
    const each = within(screen.getByRole('list', { name: 'Each host' })).getAllByRole('listitem').map((item) => item.textContent)
    expect(each).toEqual(['Build Mac: cannot take a job now — draining', 'rack-01: 1 idle'])
    expect(screen.getByText(/GitHub chooses among them/)).toHaveTextContent('Running Man does not choose, and does not predict.')
  })

  it('does not list the hosts when there is one', async () => {
    await show({})
    expect(screen.queryByRole('list', { name: 'Each host' })).toBeNull()
  })

  it('says of a job which hosts could run it, and when no host offers what it asks for', async () => {
    await show({}, {
      unservedJobs: [
        {
          jobId: 1, labels: ['self-hosted', 'linux', 'X64'], askedFor: 'own', askedForName: null, workflowName: 'build', since: NOW - 200_000, waitedMs: 200_000, url: null,
          eligible: [{ hostId: 'host_2', name: 'rack-01', reason: 'not_in_contact' }, { hostId: 'host_3', name: 'rack-02', reason: null }],
          noHostOffers: false,
        },
        { jobId: 2, labels: ['self-hosted', 'windows'], askedFor: 'other', askedForName: null, workflowName: 'win', since: NOW - 200_000, waitedMs: 200_000, url: null, eligible: [], noHostOffers: true },
      ],
    })
    const waiting = within(screen.getByRole('list', { name: 'Jobs waiting more than two minutes' })).getAllByRole('listitem')
    expect(waiting[0]).toHaveTextContent('Could run on: rack-01 (out of contact), rack-02. GitHub chooses among those that are idle.')
    expect(waiting[1]).toHaveTextContent('asked for something no host offers (self-hosted, windows)')
    const warning = within(waiting[1]!).getByText(/No host offers this\./)
    expect(warning).toHaveClass('message-warning')
    expect(warning).toHaveTextContent('the job waits in GitHub’s queue')
    expect(within(waiting[0]!).queryByText(/No host offers this/)).toBeNull()
  })

  it('lists the jobs nobody is picking up with what each asked for, how long it has waited and a link to GitHub', async () => {
    await show({}, {
      unservedJobs: [
        { jobId: 1, labels: ['provider-a-arm64'], askedFor: 'dst:dst_p', askedForName: 'Provider A', workflowName: 'deploy', since: NOW - 420_000, waitedMs: 420_000, url: 'https://github.com/octo/private-repo/actions/runs/9/job/1', eligible: [], noHostOffers: false },
        { jobId: 2, labels: ['macos-99'], askedFor: 'other', askedForName: null, workflowName: null, since: NOW - 180_000, waitedMs: 180_000, url: null, eligible: [], noHostOffers: false },
      ],
      notRouted: [{ jobId: 3, labels: ['provider-a-arm64'], askedFor: 'dst:dst_p', askedForName: 'Provider A', workflowName: 'legacy', since: NOW, waitedMs: 0, url: null, eligible: [], noHostOffers: false }],
      observation: { completeSince: NOW - 3_600_000, behindSince: NOW - 600_000, requestsThisHour: 120, requestsLimit: 600 },
    })
    const waiting = within(screen.getByRole('list', { name: 'Jobs waiting more than two minutes' })).getAllByRole('listitem')
    expect(waiting[0]).toHaveTextContent('deploy · asked for Provider A (provider-a-arm64) · waiting 7 minutes')
    expect(within(waiting[0]!).getByRole('link', { name: 'open in GitHub' })).toHaveAttribute('href', 'https://github.com/octo/private-repo/actions/runs/9/job/1')
    expect(waiting[1]).toHaveTextContent('A job · asked for labels nobody here serves (macos-99) · waiting 3 minutes')
    expect(screen.getByRole('list', { name: 'Jobs the switch did not route' })).toHaveTextContent('legacy')
    // Behind is not complete: the word shown is "incomplete", never "complete since".
    const note = screen.getByText(/120 of at most 600 requests to GitHub used this hour\./)
    expect(note).toHaveTextContent(/Incomplete: jobs have not all been looked at since /)
    expect(note.textContent).not.toMatch(/complete since/i)
  })

  it('shows nothing without a connected repository', () => {
    const { container } = render(<WithState initial={snapshot({ repo: null })}><AvailabilityCard api={fakeCloudApi().api} /></WithState>)
    expect(container).toBeEmptyDOMElement()
  })
})
