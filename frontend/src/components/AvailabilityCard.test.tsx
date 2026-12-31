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
          repository: 'octo/private-repo', jobId: 1, labels: ['self-hosted', 'linux', 'X64'], askedFor: 'own', askedForName: null, workflowName: 'build', since: NOW - 200_000, waitedMs: 200_000, url: null,
          eligible: [{ hostId: 'host_2', name: 'rack-01', reason: 'not_in_contact' }, { hostId: 'host_3', name: 'rack-02', reason: null }],
          noHostOffers: false, ask: 'own', state: 'queued',
        },
        { repository: 'octo/private-repo', jobId: 2, labels: ['self-hosted', 'windows'], askedFor: 'other', askedForName: null, workflowName: 'win', since: NOW - 200_000, waitedMs: 200_000, url: null, eligible: [], noHostOffers: true, ask: 'no_host', state: 'queued' },
      ],
    })
    const waiting = within(screen.getByRole('list', { name: 'Jobs waiting more than two minutes' })).getAllByRole('listitem')
    // What each asked for, and which hosts could take it, stands once above the jobs that asked for it (issue: one explanation per kind asked for).
    const asks = [...screen.getByRole('list', { name: 'Jobs waiting more than two minutes' }).querySelectorAll('li.job-ask')].map((line) => line.textContent)
    expect(asks).toEqual(['For your own runners (self-hosted, linux, X64) · could run on: rack-01 (out of contact), rack-02. GitHub chooses among those that are idle.', 'No host offers self-hosted, windows'])
    expect(waiting.map((row) => row.textContent)).toEqual(['build · waiting 3 minutes', 'win · waiting 3 minutes · hide'])
    // The row says it, once and plainly; no warning box under every row.
    expect(within(waiting[1]!).queryByText(/No host offers this\./)).toBeNull()
    expect(waiting[1]!.querySelector('.message-warning')).toBeNull()
    // What it means is said once for the list, on demand, and not under every row.
    expect(screen.getByText('No host offers this: what it means').closest('details')).toHaveTextContent('No host’s runners carry every one of these labels, so the job waits in GitHub’s queue. Running Man cannot serve it and cannot move it.')
    expect(screen.getAllByText(/the job waits in GitHub’s queue/)).toHaveLength(1)
    expect(within(waiting[0]!).queryByText(/No host offers this/)).toBeNull()
  })

  it('lists the jobs nobody is picking up with what each asked for, how long it has waited and a link to GitHub', async () => {
    await show({}, {
      unservedJobs: [
        { repository: 'octo/private-repo', jobId: 1, labels: ['self-hosted', 'windows'], askedFor: 'other', askedForName: null, workflowName: 'deploy', since: NOW - 420_000, waitedMs: 420_000, url: 'https://github.com/octo/private-repo/actions/runs/9/job/1', eligible: [], noHostOffers: true, ask: 'no_host', state: 'queued' },
        { repository: 'octo/private-repo', jobId: 2, labels: ['gpu-box'], askedFor: 'other', askedForName: null, workflowName: null, since: NOW - 180_000, waitedMs: 180_000, url: null, eligible: [], noHostOffers: true, ask: 'unknown', state: 'queued' },
      ],
      waitingForCloud: { jobs: 4, oldestSince: NOW - 420_000, by: [{ name: 'Provider A', destinationId: 'dst_p', jobs: 3 }, { name: 'GitHub', destinationId: null, jobs: 1 }] },
      notRouted: [{ repository: 'octo/private-repo', jobId: 3, labels: ['provider-a-arm64'], askedFor: 'dst:dst_p', askedForName: 'Provider A', workflowName: 'legacy', since: NOW - 3_600_000, waitedMs: 3_600_000, url: null, eligible: [], noHostOffers: false, ask: 'cloud', state: 'completed' }],
      observation: { completeSince: NOW - 3_600_000, behindSince: NOW - 600_000, requestsThisHour: 120, requestsLimit: 600, repositories: [{ repository: 'octo/private-repo', completeSince: NOW - 3_600_000, behindSince: NOW - 600_000 }], installations: [{ account: 'octo', requestsThisHour: 120, requestsLimit: 600 }] },
    })
    const waiting = within(screen.getByRole('list', { name: 'Jobs waiting more than two minutes' })).getAllByRole('listitem')
    expect(waiting).toHaveLength(1)
    expect(waiting[0]).toHaveTextContent('deploy · waiting 7 minutes')
    expect(screen.getByRole('list', { name: 'Jobs waiting more than two minutes' }).querySelector('li.job-ask')).toHaveTextContent('No host offers self-hosted, windows')
    expect(within(waiting[0]!).getByRole('link', { name: 'open in GitHub' })).toHaveAttribute('href', 'https://github.com/octo/private-repo/actions/runs/9/job/1')
    // A label nobody knows is said to be that, in a group of its own, and never as something no host offers.
    const unknown = screen.getByRole('list', { name: 'Jobs that asked for a label Running Man does not know' })
    expect(within(unknown).getByRole('listitem')).toHaveTextContent('A job · waiting 3 minutes')
    expect(unknown.querySelector('li.job-ask')).toHaveTextContent('Label not known: gpu-box')
    expect(unknown.closest('details')).not.toHaveAttribute('open')
    expect(unknown.closest('details')!.querySelector('summary')).toHaveTextContent('1 job asked for a label Running Man does not know')
    // Jobs that named a cloud runner were never meant for these hosts: one quiet count with a way to where routing is set, no row.
    const cloud = screen.getByLabelText('Waiting for cloud runners')
    expect(cloud).toHaveTextContent('4 jobs are waiting for cloud runners (Provider A 3, GitHub 1), not for yours. How jobs are routed')
    expect(cloud).toHaveClass('note')
    expect(within(cloud).getByRole('link', { name: 'How jobs are routed' })).toHaveAttribute('href', '/settings')
    expect(waiting[0]).not.toHaveTextContent('Provider A')
    // What the switch did not route is a record, closed until asked for: a job in it may have finished, and is not said to wait.
    const record = screen.getByRole('list', { name: 'Jobs the switch did not route' })
    expect(record).toHaveTextContent('legacy · asked for Provider A (provider-a-arm64) · finished, queued 1 hour ago')
    expect(record).not.toHaveTextContent('waiting')
    expect(record.closest('details')).not.toHaveAttribute('open')
    expect(record.closest('details')!.querySelector('summary')).toHaveTextContent('1 job the switch did not route')
    // Behind is not complete: the word shown is "incomplete", never "complete since".
    const note = screen.getByText(/120 of at most 600 requests to GitHub used this hour\./)
    expect(note).toHaveTextContent(/Incomplete: jobs have not all been looked at since /)
    expect(note.textContent).not.toMatch(/complete since/i)
  })

  it('shows nothing without a connected repository', () => {
    const { container } = render(<WithState initial={snapshot({ repo: null })}><AvailabilityCard api={fakeCloudApi().api} /></WithState>)
    expect(container).toBeEmptyDOMElement()
  })

  describe('with several repositories served', () => {
    const job = (jobId: number, repository: string) => ({ repository, jobId, labels: ['self-hosted', 'linux', 'X64'], askedFor: 'other', askedForName: null, workflowName: 'x64 tests', since: NOW - 300_000, waitedMs: 300_000, url: null, eligible: [], noHostOffers: true, ask: 'no_host' as const, state: 'queued' as const })
    const several = (overrides: Partial<CloudView['observation']> = {}): Partial<CloudView> => ({
      unservedJobs: [job(1, 'octo/private-repo'), job(2, 'acme/api'), job(3, 'acme/web')],
      waitingByRepository: [{ repository: 'octo/private-repo', waiting: 1 }, { repository: 'acme/api', waiting: 1 }, { repository: 'acme/web', waiting: 1 }, { repository: 'acme/tools', waiting: 0 }],
      observation: {
        completeSince: NOW - 3_600_000,
        behindSince: null,
        requestsThisHour: 120,
        requestsLimit: 600,
        repositories: ['octo/private-repo', 'acme/api', 'acme/web', 'acme/tools'].map((repository) => ({ repository, completeSince: NOW - 3_600_000, behindSince: null })),
        installations: [{ account: 'octo', requestsThisHour: 120, requestsLimit: 600 }, { account: 'acme', requestsThisHour: 95, requestsLimit: 600 }],
        ...overrides,
      },
    })
    async function showSeveral(view: Partial<CloudView>, shown = /Jobs are those of every repository served/) {
      const fake = fakeCloudApi({ view: cloudView(view) })
      render(
        <WithState initial={snapshot({ cloud: cloudSummary({ unserved: 3 }) })}>
          <AvailabilityCard api={fake.api} />
        </WithState>
      )
      await screen.findByText(shown)
    }

    it('lists the waiting jobs of every repository, each named, and counts them as the repositories table does', async () => {
      await showSeveral(several())
      const waiting = within(screen.getByRole('list', { name: 'Jobs waiting more than two minutes' })).getAllByRole('listitem').map((item) => item.textContent)
      expect(waiting).toHaveLength(3)
      expect(waiting[1]).toMatch(/^acme\/api · x64 tests/)
      expect(screen.getByLabelText('Waiting by repository')).toHaveTextContent('3 jobs ask for self-hosted runners and have no runner yet: 1 in octo/private-repo, 1 in acme/api, 1 in acme/web. The same count as the rows of the repositories table.')
      const note = screen.getByText(/Jobs are those of every repository served/)
      expect(note).toHaveTextContent('Jobs are those of every repository served (4), each named.')
      expect(note).toHaveTextContent('Requests to GitHub used this hour, of at most 600 for each account’s App installation: octo 120, acme 95.')
      expect(note).toHaveTextContent('The more repositories one installation serves, the less often each is looked at.')
      expect(note).not.toHaveTextContent('only')
    })

    it('says one thing about waiting jobs: never "none waiting" beside a count of jobs that have no runner', async () => {
      // Three jobs have no runner, and none of them names labels these runners carry.
      await showSeveral(several())
      expect(screen.getByRole('status')).toHaveTextContent('1 runner is idle. 3 jobs ask for self-hosted runners and have no runner yet; none of them names labels your runners carry.')
      expect(screen.getByRole('status')).not.toHaveTextContent('No job is waiting')
    })

    it('says how many of the waiting jobs name labels the runners carry', async () => {
      const fake = fakeCloudApi({ view: cloudView(several()) })
      render(
        <WithState initial={snapshot({ cloud: cloudSummary({ unserved: 3, availability: { ...cloudSummary().availability, waiting: 1, oldestWaitingSince: NOW - 400_000 } }) })}>
          <AvailabilityCard api={fake.api} />
        </WithState>
      )
      await screen.findByText(/Jobs are those of every repository served/)
      expect(screen.getByRole('status')).toHaveTextContent(/3 jobs ask for self-hosted runners and have no runner yet; 1 of them names labels your runners carry, the oldest since .*\./)
    })

    it('says "no job is waiting" only when none is', async () => {
      await showSeveral({ ...several(), unservedJobs: [], waitingByRepository: [{ repository: 'octo/private-repo', waiting: 0 }, { repository: 'acme/api', waiting: 0 }] })
      expect(screen.getByRole('status')).toHaveTextContent('1 runner is idle. No job is waiting for them.')
      expect(screen.queryByLabelText('Waiting by repository')).toBeNull()
    })

    it('names the repositories that are not being looked at, with why, and that their waiting jobs are not listed', async () => {
      await showSeveral({ ...several(), notLookedAt: [{ repository: 'octo/private-repo', reason: 'app_not_installed' }] })
      expect(screen.getByLabelText('Not being looked at')).toHaveTextContent('Not being looked at: octo/private-repo (its GitHub App is not installed). Jobs waiting there are not listed here: what was last seen of them says nothing about now.')
    })

    it('while only one of several is being looked at, a job still names its repository, and the note says whose jobs these are', async () => {
      const all = several()
      await showSeveral({ ...all, unservedJobs: all.unservedJobs!.slice(0, 1), waitingByRepository: all.waitingByRepository!.slice(0, 1), observation: { ...all.observation!, repositories: all.observation!.repositories.slice(0, 1) }, notLookedAt: [{ repository: 'acme/api', reason: 'installation_suspended' }, { repository: 'acme/web', reason: 'installation_suspended' }] }, /the one repository being looked at/)
      expect(within(screen.getByRole('list', { name: 'Jobs waiting more than two minutes' })).getByRole('listitem')).toHaveTextContent(/^octo\/private-repo · /)
      expect(screen.getByText(/Jobs are those of octo\/private-repo only: the one repository being looked at\./)).toBeInTheDocument()
    })

    it('with no repository being looked at, says so and gives no "complete since"', async () => {
      const all = several()
      await showSeveral({ ...all, repository: null, unservedJobs: [], waitingByRepository: [], observation: { ...all.observation!, repositories: [] }, notLookedAt: [{ repository: 'octo/private-repo', reason: 'app_not_installed' }] }, /No repository is being looked at/)
      expect(screen.getByText('No repository is being looked at, so no job is listed.')).toBeInTheDocument()
      expect(screen.queryByText(/Complete since/)).toBeNull()
    })

    it('with no first repository connected, shows the waiting jobs of the others', async () => {
      const others = several()
      const fake = fakeCloudApi({ view: cloudView({ ...others, repository: null, unservedJobs: others.unservedJobs!.slice(1), waitingByRepository: others.waitingByRepository!.slice(1), observation: { ...others.observation!, repositories: others.observation!.repositories.slice(1) } }) })
      render(
        <WithState initial={snapshot({ repo: null, targets: [{ id: 'tgt_acme' } as never], cloud: cloudSummary({ unserved: 2 }) })}>
          <AvailabilityCard api={fake.api} />
        </WithState>
      )
      await screen.findByText(/Jobs are those of every repository served/)
      expect(within(screen.getByRole('list', { name: 'Jobs waiting more than two minutes' })).getAllByRole('listitem')).toHaveLength(2)
      expect(screen.getByLabelText('Waiting by repository')).toHaveTextContent('2 jobs ask for self-hosted runners and have no runner yet: 1 in acme/api, 1 in acme/web.')
    })

    it('names the repositories whose jobs have not all been looked at, and never calls the list complete meanwhile', async () => {
      await showSeveral(several({
        repositories: [
          { repository: 'octo/private-repo', completeSince: NOW - 3_600_000, behindSince: null },
          { repository: 'acme/api', completeSince: NOW - 3_600_000, behindSince: NOW - 600_000 },
          { repository: 'acme/web', completeSince: null, behindSince: null },
        ],
      }))
      const note = screen.getByText(/Jobs are those of every repository served/)
      expect(note).toHaveTextContent(/Incomplete: jobs have not all been looked at in acme\/api since .*; acme\/web has not been looked at yet\. Some jobs may be missing\./)
      expect(note).not.toHaveTextContent('complete since')
    })
  })
})
