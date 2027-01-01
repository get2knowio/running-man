import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { LandscapeView, RunnerView, ScaleSetView, Snapshot, TargetView } from '../../../shared/snapshot'
import { targetText } from '../../../shared/targets'
import { apiFetch } from '../api/client'
import AttentionStrip from '../components/AttentionStrip'
import HostList from '../components/HostList'
import AvailabilityCard from '../components/AvailabilityCard'
import { formatTime } from '../components/format'
import { asOf, landscapeLede, servedToday } from '../components/landscapeText'
import TargetList from '../components/TargetList'
import RunnerList from '../components/RunnerList'
import { OUTCOMES } from '../components/runnerState'
import { NARROW } from '../components/useNarrow'
import RollupTiles from '../components/RollupTiles'
import { parseScope, SCOPE_KEY, scopeValue, targetsIn } from '../components/scope'
import { emptyActivity } from '../test/activity'
import { cloudSummary, cloudView, destinationSpend, fakeCloudApi, heartbeatView, hostView, stateView, workerView, landscapeFor, linuxHost, NOW, offeringView, runnerView, snapshot, spendView, x64Offering } from '../test/fixtures'
import { WithState } from '../test/WithState'
import Dashboard from './Dashboard'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => {
  vi.mocked(apiFetch).mockReset()
  vi.mocked(apiFetch).mockImplementation(async (path: string) => (path.startsWith('/api/activity') ? emptyActivity() : cloudView()))
  window.localStorage.clear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function target(overrides: Partial<TargetView> = {}): TargetView {
  const state = overrides.state ?? 'serving'
  const text = targetText(state, overrides.kind ?? 'repository')
  return {
    id: 'tgt_1', kind: 'repository', account: 'octo', accountType: 'Organization', through: null, appRef: 'app_1', primary: true,
    repositories: [{ id: 1, fullName: 'octo/private-repo', primary: true }],
    group: null, fallback: null, state, label: text.label, line: text.line, detail: null,
    attention: state !== 'serving' && state !== 'checking' && state !== 'paused', restorable: false, paused: false,
    min: 1, max: null, runners: { idle: 1, busy: 0, starting: 0 }, waiting: 0, rate: null, delayedUntil: null,
    ...overrides,
  }
}
const acme = (overrides: Partial<TargetView> = {}) =>
  target({
    id: 'tgt_2', kind: 'organization', account: 'acme', appRef: 'app_2', primary: false,
    repositories: [{ id: 21, fullName: 'acme/api', primary: false }, { id: 22, fullName: 'acme/web', primary: false }],
    group: { id: 5, name: 'running-man-ab12' }, runners: { idle: 1, busy: 1, starting: 0 }, waiting: 2, ...overrides,
  })
const alice = () => target({ id: 'tgt_3', account: 'alice', accountType: 'User', primary: false, repositories: [{ id: 31, fullName: 'alice/dotfiles', primary: false }], runners: { idle: 0, busy: 0, starting: 0 } })

const forOcto = { id: 'tgt_1', account: 'octo', kind: 'repository' as const, repository: 'octo/private-repo' }
const forAcme = { id: 'tgt_2', account: 'acme', kind: 'organization' as const, repository: null }
const runners = (): RunnerView[] => [
  runnerView({ target: forOcto }),
  runnerView({ id: 'rnr_2', name: 'rm-build-mac-busy01', state: 'busy', display: 'busy', stateChangedAt: NOW - 6 * 60_000, target: forAcme, jobFrom: { repository: 'acme/web', workflow: 'tests', url: 'https://github.com/acme/web/actions/runs/7/job/8' } }),
  runnerView({ id: 'rnr_3', name: 'rm-rack-01-idle01', hostId: 'host_2', hostName: 'rack-01', offering: 'linux/x64/docker-container', target: forAcme }),
]
/** One account and one repository, as before 014. */
const one = () => snapshot({ targets: [target()], runners: [runnerView({ target: forOcto })] })
/** Two accounts, three repositories, two hosts. */
const several = (overrides: Partial<Snapshot> = {}) => snapshot({ hosts: [hostView(), linuxHost()], targets: [target(), acme()], runners: runners(), ...overrides })

async function show(value: Snapshot, at?: string) {
  render(<WithState initial={value} at={at}><Dashboard /></WithState>)
  await screen.findByRole('heading', { name: 'Activity' })
  await waitFor(() => expect(vi.mocked(apiFetch)).toHaveBeenCalled())
}
const rail = () => within(screen.getByRole('list', { name: 'The pool in all' })).getAllByRole('listitem').map((item) => item.textContent)
const blocks = () => screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent).filter((name) => ['octo', 'acme', 'alice'].includes(name ?? ''))
const text = () => document.body.textContent ?? ''

describe('the header states the landscape', () => {
  it('names no repository: hosts, runners, repositories and accounts, and beside them runners busy and idle and jobs waiting', async () => {
    await show(several())
    expect(screen.getByText('2 hosts · 3 runners · 3 repositories of 2 accounts')).toBeInTheDocument()
    expect(rail()).toEqual(['3runners', '1busy', '2idle', '2jobs waiting'])
    // Nothing the header states names a repository or an account; only the Show selector, a filter, lists them.
    const head = screen.getByRole('heading', { name: 'Dashboard', level: 1 }).closest('header')!
    const stated = [...head.children].filter((child) => !child.matches('.scope')).map((child) => child.textContent).join(' ')
    expect(stated).toBe('Dashboard 2 hosts · 3 runners · 3 repositories of 2 accounts 3runners1busy2idle2jobs waiting')
  })

  it.each([
    [{ hosts: 0, runners: 0, wanted: 0, repositories: 0, accounts: 0 }, '0 hosts · 0 runners · no repository served'],
    [{ hosts: 1, runners: 2, wanted: 2, repositories: 1, accounts: 1 }, '1 host · 2 runners · 1 repository'],
    [{ hosts: 2, runners: 3, wanted: 4, repositories: 4, accounts: 1 }, '2 hosts · 3 of 4 runners wanted · 4 repositories'],
    [{ hosts: 4, runners: 12, wanted: 12, repositories: 10, accounts: 4 }, '4 hosts · 12 runners · 10 repositories of 4 accounts'],
  ])('%o reads "%s": one account is never "of 1 account"', (totals, line) => {
    expect(landscapeLede({ totals: { busy: 0, idle: 0, starting: 0, other: 0, waiting: 0, ...totals } })).toBe(line)
  })

  it('says nothing that calls a repository primary, with several served or one', async () => {
    await show(several())
    expect(text()).not.toMatch(/primary/i)
    cleanup()
    await show(one())
    expect(text()).not.toMatch(/primary/i)
  })
})

describe('one way of counting: the header against the sections, over generated landscapes', () => {
  /** A small generator with a seed: the same landscapes every run. */
  const random = (seed: number) => () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
    return seed / 2_147_483_648
  }
  const number = (cell: string | null | undefined) => Number(/^\d+/.exec(cell ?? '')?.[0] ?? 0)

  it.each([1, 2, 3, 4, 5, 6, 7, 8])('seed %i: what the header counts is what the two lists show', async (seed) => {
    const next = random(seed)
    const pick = (n: number) => Math.floor(next() * n)
    const hosts = Array.from({ length: 1 + pick(3) }, (_, index) => hostView({ id: `host_${index + 1}`, name: `host-${index + 1}` }))
    const targets = Array.from({ length: 1 + pick(4) }, (_, index) => {
      const group = next() < 0.5
      const account = `acct${1 + pick(3)}`
      const names = Array.from({ length: group ? 1 + pick(3) : 1 }, (_, n) => ({ id: index * 10 + n + 1, fullName: `${account}/repo-${index}-${n}`, primary: false }))
      return target({ id: `tgt_${index + 1}`, kind: group ? 'organization' : 'repository', account, group: group ? { id: index, name: `group-${index}` } : null, repositories: names, waiting: pick(4), primary: false })
    })
    const live = Array.from({ length: pick(7) }, (_, index) => {
      const to = targets[pick(targets.length)]!
      const host = hosts[pick(hosts.length)]!
      const busy = next() < 0.4
      const repository = to.repositories[pick(to.repositories.length)]!.fullName
      return runnerView({
        id: `rnr_${index}`, name: `rm-${index}`, hostId: host.id, hostName: host.name, state: busy ? 'busy' : next() < 0.8 ? 'waiting' : 'starting', display: busy ? 'busy' : 'idle',
        target: { id: to.id, account: to.account, kind: to.kind, repository: to.kind === 'repository' ? repository : null },
        jobFrom: busy ? { repository, workflow: 'ci', url: null } : null,
      })
    })
    const count = (id: string, ...states: string[]) => live.filter((runner) => runner.target!.id === id && states.includes(runner.state)).length
    for (const each of targets) each.runners = { idle: count(each.id, 'waiting'), busy: count(each.id, 'busy'), starting: count(each.id, 'starting') }
    const made = snapshot({ hosts, targets, runners: live, repo: null })
    await show(made)

    const totals = made.landscape!.totals
    // The rail is the header's totals, and each is the sum of what the lists show.
    expect(rail().map(number)).toEqual([totals.runners, totals.busy, totals.idle, totals.waiting])
    const lines = screen.queryAllByRole('list', { name: /^Runners on / }).flatMap((list) => within(list).getAllByRole('listitem'))
    expect(lines).toHaveLength(totals.runners)
    expect(lines.filter((line) => within(line).queryByText('busy')).length).toBe(totals.busy)
    const rows = screen.getAllByRole('table', { name: /^Repositories of / }).flatMap((table) => within(table).getAllByRole('row').slice(1))
    expect(rows).toHaveLength(totals.repositories)
    expect(rows.reduce((sum, row) => sum + number(within(row).getAllByRole('cell')[0]!.textContent), 0)).toBe(totals.waiting)
    // A busy runner is shown once under its host and once under the repository of its job.
    expect(rows.reduce((sum, row) => sum + (within(row).getAllByRole('cell')[1]!.textContent === 'none' ? 0 : within(row).getAllByRole('cell')[1]!.textContent!.split(', ').length), 0)).toBe(totals.busy)
    // One block per account, however many places it has: no account is named twice.
    const named = screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent).filter((name) => /^acct\d$/.test(name ?? ''))
    expect(named).toHaveLength(totals.accounts)
    expect(new Set(named).size).toBe(totals.accounts)
    expect(screen.getAllByRole('table', { name: /^Repositories of / })).toHaveLength(totals.accounts)
    expect(screen.getAllByRole('heading', { level: 2 }).filter((heading) => /^host-\d$/.test(heading.textContent ?? ''))).toHaveLength(totals.hosts)
    expect(screen.getByText(landscapeLede(made.landscape!))).toBeInTheDocument()
  })
})

describe('what needs a look', () => {
  it('nothing: one quiet line', () => {
    render(<AttentionStrip entries={[]} />)
    expect(screen.getByRole('status')).toHaveTextContent('Nothing needs a look.')
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('one thing, and several: counted, in the order given, each leading to its line on the page', () => {
    const entries: LandscapeView['attention'] = [
      { kind: 'host', ref: 'host_2', name: 'rack-01', line: 'not in contact for 4 min, 3 runners not confirmed' },
      { kind: 'account', ref: 'tgt_2', name: 'acme', line: 'App suspended' },
      { kind: 'job', ref: 'tgt_1', name: 'octo/private-repo', line: '1 job waiting, the oldest 5 min; no host offers self-hosted, linux, X64' },
      { kind: 'budget', ref: 'cloud', name: 'Spend', line: 'at 80% of its budget' },
    ]
    render(<AttentionStrip entries={entries.slice(0, 1)} />)
    expect(screen.getByRole('status', { name: 'What needs a look' })).toHaveTextContent('1 thing needs a look')
    cleanup()
    render(<AttentionStrip entries={entries} />)
    const strip = screen.getByRole('status', { name: 'What needs a look' })
    expect(strip).toHaveTextContent('4 things need a look')
    expect(within(strip).getAllByRole('listitem').map((item) => item.textContent)).toEqual(entries.map((entry) => `${entry.name}: ${entry.line}`))
    expect(within(strip).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['#host-host_2-row', '#target-tgt_2', '#target-tgt_1', '#cloud-tiles'])
  })

  it('on the page: the strip is above the Activity panel, and its links meet a host and an account that are there', async () => {
    const made = several({ targets: [target(), acme({ state: 'suspended' })] })
    made.landscape = landscapeFor(made, { attention: [{ kind: 'host', ref: 'host_2', name: 'rack-01', line: 'not in contact for 4 min' }, { kind: 'account', ref: 'tgt_2', name: 'acme', line: 'App suspended' }] })
    await show(made)
    const strip = screen.getByRole('status', { name: 'What needs a look' })
    expect(strip.compareDocumentPosition(screen.getByRole('heading', { name: 'Activity' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    for (const link of within(strip).getAllByRole('link')) expect(document.getElementById(link.getAttribute('href')!.slice(1))).not.toBeNull()
    // The account's own row says what is wrong, opened.
    const row = document.getElementById('target-tgt_2')!
    expect(row.querySelector('summary')).toHaveTextContent(targetText('suspended', 'organization').label)
    expect((row.querySelector('details') as HTMLDetailsElement).open).toBe(true)
  })
})

describe('scale sets on the page (011)', () => {
  const set = (jobs: Partial<ScaleSetView['jobs']> = {}): ScaleSetView => ({
    id: 'ss_1', targetId: 'tgt_2', account: 'acme', kind: 'linux/arm64/docker-container', runsOn: 'running-man-linux-arm64', mode: 'beside',
    state: 'listening', sentence: 'Listening.', noHostBecause: null, action: null, holdCode: null, experimental: true,
    session: { since: NOW - 3_600_000, lostAt: null, lastMessageAt: NOW - 60_000, failures: 0, lastError: null },
    totals: { assigned: 1, running: 0, at: NOW - 60_000 },
    jobs: { waiting: 1, running: 0, runningUnconfirmed: 0, oldestWaitingAt: NOW - 700_000, takenBack: 2, waitingBecause: 'no_free_slot', noRunner: { count: 0, since: null, lastOffer: 0, line: null }, ...jobs },
    capacity: { reported: 0, offered: 0 }, offer: { state: 'owed', sharedWith: 1, line: 'job assigned, waiting for a slot', givingWay: false }, sharing: { rule: 'all', note: null }, place: { waiting: 0, since: null, line: null, takenBack: 0, takenBackLine: null, canAcknowledge: false }, removal: null, accountLimit: { id: 7002, max: null, live: 0 },
    runners: { starting: 0, idle: 0, busy: 0 }, canRecreate: false, canClear: false,
  })

  it('switched off: the page has no such section, and nothing else moves', async () => {
    await show(several())
    expect(screen.queryByRole('region', { name: /Scale sets/ })).toBeNull()
  })

  it('switched on: the section stands beneath the hosts and accounts and above cost', async () => {
    await show(several({ scaleSets: [set()] }))
    const section = screen.getByRole('region', { name: /Scale sets/ })
    const follows = (first: Element, second: Element) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(document.getElementById('target-tgt_2')!, section)).toBe(true)
    expect(follows(section, document.getElementById('cloud-tiles')!)).toBe(true)
    expect(follows(screen.getByRole('heading', { name: 'Activity' }), section)).toBe(true)
  })

  it('the accounts section shows a scale set as one more way in for its organization: its name, how it stands to the free slots, its runners', async () => {
    await show(several({ scaleSets: [set()] }))
    const line = [...document.querySelectorAll('.src-group')].find((entry) => entry.textContent?.startsWith('Scale set'))!
    expect(line.textContent).toBe('Scale set running-man-linux-arm64, for jobs that name it: job assigned, waiting for a slot')
    expect(within(line as HTMLElement).getByRole('link').getAttribute('href')).toBe('#scale-set-ss_1')
    // Beneath its own organization, not another account.
    expect(document.getElementById('target-tgt_2')!.closest('.src-block')!.contains(line) || document.getElementById('target-tgt_2')!.contains(line)).toBe(true)
  })

  it('that line says why no runner can be started when its host is drained for an update, in the words the host\'s row uses', async () => {
    const drained: ScaleSetView = { ...set({ waiting: 0 }), state: 'no_host', noHostBecause: 'updating', offer: { state: null, sharedWith: 0, line: null, givingWay: false } }
    await show(several({ scaleSets: [drained] }))
    const line = [...document.querySelectorAll('.src-group')].find((entry) => entry.textContent?.startsWith('Scale set'))!
    expect(line.textContent).toBe('Scale set running-man-linux-arm64, for jobs that name it: no host: draining for an update')
  })

  it('that line names its runners when it has some, and more than one job that waits', async () => {
    const busy = { ...set({ waiting: 2 }), runners: { starting: 1, idle: 0, busy: 2 } }
    await show(several({ scaleSets: [busy] }))
    const line = [...document.querySelectorAll('.src-group')].find((entry) => entry.textContent?.startsWith('Scale set'))!
    expect(line.textContent).toBe('Scale set running-man-linux-arm64, for jobs that name it: job assigned, waiting for a slot · 2 busy · 1 starting · 2 jobs given to it without a runner')
  })

  it('a job stuck with no runner is in the strip at the top, and its link meets the scale set, opened, saying it', async () => {
    const line = '1 job is on the third assignment with no runner. GitHub will not offer such a job again: it stays assigned here and shows as queued at GitHub. Free a slot of this kind, or cancel the run.'
    const made = several({ scaleSets: [set({ noRunner: { count: 1, since: NOW - 120_000, lastOffer: 1, line } })] })
    made.landscape = landscapeFor(made, { attention: [{ kind: 'scale_set', ref: 'ss_1', name: 'acme · running-man-linux-arm64', line: '1 job on the third assignment with no runner: GitHub will not offer it again; free a slot or cancel the run' }] })
    await show(made)
    const strip = screen.getByRole('status', { name: 'What needs a look' })
    expect(strip).toHaveTextContent('1 thing needs a look')
    const link = within(strip).getByRole('link')
    expect(link.getAttribute('href')).toBe('#scale-set-ss_1')
    const row = document.getElementById('scale-set-ss_1') as HTMLDetailsElement
    expect(row).not.toBeNull()
    expect(row.open).toBe(true)
    expect(row).toHaveTextContent(line)
  })
})

describe('runners, by host', () => {
  it('each runner stands under its host and says whom it serves: the repository of its job, or what it is ready for', async () => {
    await show(several())
    const under = (host: string) => within(screen.getByRole('list', { name: `Runners on ${host}` })).getAllByRole('listitem').map((item) => item.textContent)
    expect(under('Build Mac')).toEqual(['idleready for octo/private-reporm-build-mac-abc123Stop', 'busyacme/web · tests · 6 minrm-build-mac-busy01Stop'])
    expect(under('rack-01')).toEqual(['idleready for acmegrouprm-rack-01-idle01Stop'])
    expect(screen.getByRole('link', { name: 'tests' })).toHaveAttribute('href', 'https://github.com/acme/web/actions/runs/7/job/8')
    expect(screen.getByRole('link', { name: 'rm-build-mac-busy01' })).toHaveAttribute('href', '/runners/rnr_2')
    expect(screen.getByText(/Every host can take jobs from every repository listed on this page/)).toBeInTheDocument()
  })

  it('a busy runner of a group whose job is not found yet says so, and names the group', () => {
    const busy = runnerView({ state: 'busy', display: 'busy', target: forAcme, jobFrom: null })
    render(<WithState initial={several({ runners: [busy] })}><HostList /></WithState>)
    expect(within(screen.getByRole('list', { name: 'Runners on Build Mac' })).getByRole('listitem')).toHaveTextContent('job not known yet (acmegroup)')
  })

  it('a host that offers several kinds names the kind above its runners; a host of one kind does not', () => {
    const both = hostView({ offerings: [offeringView(), x64Offering()] })
    const mine = [runnerView({ target: forOcto }), runnerView({ id: 'rnr_9', name: 'rm-x64', offering: 'linux/x64/docker-container', target: forOcto })]
    render(<WithState initial={snapshot({ hosts: [both], targets: [target()], runners: mine })}><HostList /></WithState>)
    expect(screen.getAllByRole('list', { name: /^Runners on Build Mac: / })).toHaveLength(2)
    expect(screen.queryByRole('list', { name: 'Runners on Build Mac' })).toBeNull()
    cleanup()
    render(<WithState initial={one()}><HostList /></WithState>)
    expect(screen.getByRole('list', { name: 'Runners on Build Mac' })).toBeInTheDocument()
  })

  it('stopping an idle runner asks the server at once; a busy one only after it is confirmed', async () => {
    vi.mocked(apiFetch).mockImplementation(async () => several())
    render(<WithState initial={several()}><HostList /></WithState>)
    fireEvent.click(screen.getByRole('button', { name: 'Stop rm-build-mac-abc123' }))
    await waitFor(() => expect(vi.mocked(apiFetch).mock.calls[0]).toEqual(['/api/runners/rnr_1/stop', { method: 'POST', body: JSON.stringify({ confirmBusy: false }) }]))
    vi.mocked(apiFetch).mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Stop rm-build-mac-busy01' }))
    expect(vi.mocked(apiFetch)).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('alertdialog', { name: 'Stop a busy runner?' })).getByRole('button', { name: 'Stop and abandon job' }))
    await waitFor(() => expect(vi.mocked(apiFetch).mock.calls[0]).toEqual(['/api/runners/rnr_2/stop', { method: 'POST', body: JSON.stringify({ confirmBusy: true }) }]))
  })

  it('pointing at a runner, or reaching it with the keyboard, marks its account in the other list, and the other way round; the mark is said, not only coloured', async () => {
    await show(several())
    const line = screen.getByRole('link', { name: 'rm-build-mac-busy01' }).closest('li')!
    const block = document.getElementById('target-tgt_2')!
    expect(block.className).not.toContain('is-marked')
    fireEvent.mouseEnter(line)
    expect(block.className).toContain('is-marked')
    expect(document.getElementById('target-tgt_1')!.className).not.toContain('is-marked')
    fireEvent.mouseLeave(line)
    expect(block.className).not.toContain('is-marked')
    fireEvent.focus(screen.getByRole('link', { name: 'rm-build-mac-busy01' }))
    expect(block.className).toContain('is-marked')
    fireEvent.blur(screen.getByRole('link', { name: 'rm-build-mac-busy01' }))
    // From the account to its runners, on both hosts.
    fireEvent.mouseEnter(block)
    const marked = [...document.querySelectorAll('.runner-line.is-marked')]
    expect(marked.map((item) => within(item as HTMLElement).getByRole('link', { name: /^rm-/ }).textContent)).toEqual(['rm-build-mac-busy01', 'rm-rack-01-idle01'])
    for (const item of marked) expect(item).toHaveTextContent('(marked)')
  })
})

describe('accounts and repositories', () => {
  it('several accounts: each block says how it reaches the pool, and tables are tables', async () => {
    await show(several({ targets: [target(), acme(), alice()] }))
    expect(screen.getByRole('heading', { name: '4 repositories of 3 accounts send jobs here' })).toBeInTheDocument()
    expect(blocks()).toEqual(['octo', 'acme', 'alice'])
    const table = screen.getByRole('table', { name: 'Repositories of acme' })
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Repository', 'Waiting', 'Running', 'Served today', 'Runners now'])
    expect(within(table).getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['api', 'web'])
    expect(within(table).getAllByRole('row')[2]).toHaveTextContent('web' + 'none' + '6 min on Build Mac')
    // Headings go in order: the page, its sections, the hosts and the accounts.
    const levels = screen.getAllByRole('heading').map((heading) => Number(heading.tagName[1]))
    expect(levels[0]).toBe(1)
    expect(levels.every((level, index) => index === 0 || level - levels[index - 1]! <= 1)).toBe(true)
  })

  it('a served repository that is not being looked at has no waiting figure and says why', async () => {
    const made = several()
    const view = landscapeFor(made)
    Object.assign(view.senders[1]!.targets[0]!.repositories[0]!, { waiting: null, notLookedAt: 'installation_suspended' })
    made.landscape = view
    await show(made)
    const row = within(screen.getByRole('table', { name: 'Repositories of acme' })).getAllByRole('row')[1]!
    expect(within(row).getAllByRole('cell')[0]).toHaveTextContent('not looked at')
    expect(row).toHaveTextContent('Its jobs are not being looked at: the installation of the App on its account is suspended. What is waiting there is not known.')
  })

  it('suspended or not answering: the row shows what was last seen waiting with its age, never as current and never dropped; the Availability card says the same, in the same words', async () => {
    expect(asOf('3 waiting', NOW - 2 * 3_600_000, NOW)).toBe('3 waiting, as of 2 h ago')
    const made = several({ cloud: cloudSummary() })
    const view = landscapeFor(made)
    const since = NOW - 3 * 3_600_000
    Object.assign(view.senders[1]!.targets[0]!.repositories[0]!, { waiting: null, notLookedAt: 'installation_suspended', notLookedAtSince: since, lastSeen: { waiting: 3, at: NOW - 2 * 3_600_000 } })
    Object.assign(view.senders[1]!.targets[0]!.repositories[1]!, { waiting: null, notLookedAt: 'installation_suspended', notLookedAtSince: since, lastSeen: { waiting: 0, at: NOW - 2 * 3_600_000 } })
    made.landscape = { ...view, at: NOW }
    const fake = fakeCloudApi({ view: cloudView({ notLookedAt: [{ repository: 'acme/api', reason: 'installation_suspended', since }, { repository: 'acme/web', reason: 'installation_suspended', since }] }) })
    render(<WithState initial={made} at={new Date(NOW).toISOString()}><AvailabilityCard api={fake.api} /><TargetList /></WithState>)
    const card = await screen.findByLabelText('Not being looked at')
    const [, first, second] = within(screen.getByRole('table', { name: 'Repositories of acme' })).getAllByRole('row')
    // The row: the count that was, with when, and never as a bare number.
    expect(within(first!).getAllByRole('cell')[0]!.textContent).toBe('3 waiting, as of 2 h ago')
    // Nothing was waiting there: nothing to carry, and it reads as any repository not looked at.
    expect(within(second!).getAllByRole('cell')[0]!.textContent).toBe('not looked at')
    // Why, and since when: once for the account's repositories, on no row.
    expect(screen.getAllByText('None of acme’s 2 repositories is being looked at since 3 h ago: the installation of the App on its account is suspended. What is waiting in them now is not known.')).toHaveLength(1)
    for (const row of [first, second]) expect(row).not.toHaveTextContent('Its jobs are not being looked at')
    // The card: the same count and the same age, by the same words.
    expect(card).toHaveTextContent('Last seen: acme/api 3 waiting, as of 2 h ago.')
    expect(card).toHaveTextContent(`acme/api (since ${formatTime(since)}: the installation of the App on its account is suspended)`)
    expect(card).not.toHaveTextContent('acme/web 0 waiting')
    // The account's own line counts nothing of it as waiting now.
    expect(screen.queryByText('3 waiting')).toBeNull()
  })

  it('the same reason for several repositories of an account is said once for all of them, and a repository not looked at is not also called behind', async () => {
    const made = several()
    const view = landscapeFor(made)
    for (const repo of view.senders[1]!.targets[0]!.repositories) Object.assign(repo, { waiting: null, notLookedAt: 'installation_suspended', behind: true })
    made.landscape = view
    await show(made)
    const [, first, second] = within(screen.getByRole('table', { name: 'Repositories of acme' })).getAllByRole('row')
    expect(screen.getAllByText('None of acme’s 2 repositories is being looked at: the installation of the App on its account is suspended. What is waiting in them now is not known.')).toHaveLength(1)
    for (const row of [first, second]) {
      // Waiting, running, today, runners: four cells, and no fifth with a sentence.
      expect(within(row!).getAllByRole('cell')).toHaveLength(4)
      expect(within(row!).getAllByRole('cell')[0]!.textContent).toBe('not looked at')
      expect(row).not.toHaveTextContent('have not all been looked at lately')
    }
  })

  it('a job that waits for labels no host offers is said on its repository', async () => {
    const made = several()
    const view = landscapeFor(made)
    Object.assign(view.senders[1]!.targets[0]!.repositories[0]!, { waiting: 1, oldestWaitingSince: NOW - 7 * 60_000, noHostOffers: [['self-hosted', 'linux', 'X64']] })
    made.landscape = view
    await show(made)
    const row = within(screen.getByRole('table', { name: 'Repositories of acme' })).getAllByRole('row')[1]!
    expect(row).toHaveTextContent('1 · oldest 7 min')
    expect(row).toHaveTextContent('A job waits for labels no host offers: self-hosted, linux, X64.')
  })

  it('an account that is connected and has nothing served is named, not listed as a sender', async () => {
    const made = several()
    made.landscape = landscapeFor(made, { nothingServed: [{ account: 'alice', app: 'running-man-alice' }] })
    await show(made)
    expect(screen.getByText('Connected, with nothing served: alice.')).toBeInTheDocument()
    expect(blocks()).toEqual(['octo', 'acme'])
  })

  it('no account yet: hosts are shown, and the section offers to add repositories', async () => {
    await show(snapshot({ repo: null, targets: [] }))
    expect(screen.getByText('1 host · 0 runners · no repository served')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'No repository sends jobs here yet' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add repositories' })).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: /^Repositories of/ })).toBeNull()
    expect(screen.queryByLabelText('Show')).toBeNull()
    // Nothing is served, so there is no cost or switch to state yet.
    expect(screen.queryByRole('heading', { name: 'Cost and cloud' })).toBeNull()
  })

  it('nothing connected at all: says so in both lists, and leads to pairing and to setting up GitHub', async () => {
    const github = { appCreated: false, connected: false, owner: null, accessOk: null, missing: [], installations: { count: 0, approvalPending: false } }
    await show(snapshot({ hosts: [], repo: null, targets: [], github }))
    expect(screen.getByRole('heading', { name: 'Nothing has registered yet' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'No repository sends jobs here yet' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Set up GitHub' })).toHaveAttribute('href', '/settings')
    expect(rail()).toEqual(['0runners', '0busy', '0idle', '0jobs waiting'])
    expect(screen.getByText('Nothing needs a look.')).toBeInTheDocument()
  })
})

describe('jobs waiting, as the merged classification counts them', () => {
  it('says "at least" before the header\'s count when the server says it is a lower bound, and not otherwise', async () => {
    const made = several()
    await show(made)
    expect(rail()[3]).toBe('2jobs waiting')
    cleanup()
    const view = landscapeFor(made)
    view.totals.waitingAtLeast = true
    await show({ ...made, landscape: view })
    expect(rail()[3]).toBe('at least 2jobs waiting')
  })

  it('counts what the server counted and nothing of its own: jobs for cloud runners are said in the card alone, once', async () => {
    const made = several({ cloud: cloudSummary({ waitingForCloud: { jobs: 4, oldestSince: NOW - 60_000, by: [{ name: 'GitHub', destinationId: null, jobs: 4 }] } }) })
    await show(made)
    // The header and the rows are the landscape's figures; the four cloud jobs are in neither.
    expect(rail()[3]).toBe('2jobs waiting')
    const waiting = screen.getAllByRole('table', { name: /^Repositories of / }).flatMap((table) => within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0]!.textContent))
    expect(waiting.map((cell) => Number.parseInt(cell ?? '', 10) || 0).reduce((sum, n) => sum + n, 0)).toBe(made.landscape!.totals.waiting)
    expect(text().match(/cloud runners/g)?.length ?? 0).toBeLessThanOrEqual(1)
  })
})

describe('one block per account', () => {
  const labs = (id: string, repo: string, overrides: Partial<TargetView> = {}) =>
    target({ id, account: 'labs', primary: false, fallback: 'permission_missing', repositories: [{ id: Number(id.slice(4)) + 40, fullName: `labs/${repo}`, primary: false }], runners: { idle: 0, busy: 0, starting: 0 }, ...overrides })

  it('an organization served repository by repository is one block with its repositories in one table, and each slot beneath it', async () => {
    await show(several({ targets: [target(), labs('tgt_5', 'firmware'), labs('tgt_6', 'tools', { waiting: 1 })] }))
    expect(screen.getByRole('heading', { name: '3 repositories of 2 accounts send jobs here' })).toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent).filter((name) => name === 'labs')).toHaveLength(1)
    const block = screen.getByRole('heading', { name: 'labs', level: 3 }).closest('details')!
    expect(block.querySelector('summary')).toHaveTextContent('labsorganization · each repository on its own · App running-man-test')
    const table = within(block).getByRole('table', { name: 'Repositories of labs' })
    expect(within(table).getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['firmware', 'tools'])
    // Each place keeps its own row, with what may be done to it, and the links from the strip still meet it.
    expect([...block.querySelectorAll('details.host-card > summary')].map((summary) => summary.getAttribute('aria-label'))).toEqual(['labs, firmware, Serving', 'labs, tools, Serving'])
    expect(document.getElementById('target-tgt_6')).not.toBeNull()
    expect(within(document.getElementById('target-tgt_6')!).getByRole('button', { name: 'Pause', hidden: true })).toBeInTheDocument()
  })

  it('where the ways in differ within an account, each repository names its own', async () => {
    const group = acme({ account: 'labs', id: 'tgt_7', repositories: [{ id: 51, fullName: 'labs/api', primary: false }] })
    await show(several({ targets: [target(), group, labs('tgt_5', 'firmware')] }))
    const table = screen.getByRole('table', { name: 'Repositories of labs' })
    expect(within(table).getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['api runner group running-man-ab12', 'firmware on its own'])
    expect(screen.getByRole('heading', { name: 'labs', level: 3 }).closest('summary')).toHaveTextContent('organization · in 2 ways')
  })
})

describe('served today is the day of the clock the page is read on', () => {
  it('sums the quarters of an hour from local midnight on, and nothing before it', () => {
    const midnight = new Date(NOW)
    midnight.setHours(0, 0, 0, 0)
    const at = midnight.getTime()
    const quarter = 15 * 60_000
    const lately = [{ at: at - quarter, jobs: 4, minutes: 40 }, { at, jobs: 1, minutes: 3 }, { at: at + 5 * quarter, jobs: 2, minutes: 9 }]
    expect(servedToday(lately, at + 6 * quarter)).toEqual({ jobs: 3, minutes: 12 })
    // A minute before midnight it is still yesterday: the same quarters are another day's.
    expect(servedToday(lately, at - 60_000)).toEqual({ jobs: 7, minutes: 52 })
    expect(servedToday([], at)).toEqual({ jobs: 0, minutes: 0 })
  })

  it('is what the repository row shows', async () => {
    const made = several()
    const view = landscapeFor(made)
    const midnight = new Date(NOW)
    midnight.setHours(0, 0, 0, 0)
    view.senders[0]!.targets[0]!.repositories[0]!.servedLately = [{ at: midnight.getTime() - 15 * 60_000, jobs: 9, minutes: 90 }, { at: midnight.getTime(), jobs: 2, minutes: 7 }]
    made.landscape = view
    await show(made)
    expect(within(screen.getByRole('table', { name: 'Repositories of octo' })).getAllByRole('cell')[2]).toHaveTextContent('2 jobs · 7 min')
  })
})

describe('a host says its worker\'s version on its row only when that costs something', () => {
  const marks = () => [...document.querySelectorAll('.host-attention')].map((mark) => mark.getAttribute('title'))
  const listed = (worker: { version: string; match: boolean; supported: boolean }, server: string) =>
    render(<WithState initial={snapshot({ hosts: [hostView({ worker: workerView({ ...worker, relation: worker.match ? 'same' : 'behind' }) })], versions: { server } })}><HostList /></WithState>)

  it('another patch of the same release says nothing on the row; the opened row still states both versions', () => {
    listed({ version: '0.9.0', match: false, supported: true }, '0.9.1')
    expect(marks()).toEqual([''])
    expect(document.body).toHaveTextContent('0.9.0 · server 0.9.1')
  })

  it('a worker older than the first that measures its machine says what is lost', () => {
    listed({ version: '0.6.0', match: false, supported: true }, '0.9.1')
    expect(marks()).toEqual(['no measurements: worker 0.6.0, needs 0.9.0'])
  })

  it('a worker too old to be given runners is still marked as that', () => {
    listed({ version: '0.3.0', match: false, supported: false }, '0.9.1')
    expect(marks()).toEqual(['worker too old'])
  })
})

describe('on a phone the lists are folded to one line each', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === NARROW, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
  })

  it('a host is its row until its runners are asked for; a host out of contact shows them', async () => {
    const away = linuxHost({ inContact: false })
    await show(several({ hosts: [hostView(), away] }))
    const fold = (host: string) => screen.getByRole('list', { name: `Runners on ${host}`, hidden: true }).closest('details.runner-fold') as HTMLDetailsElement
    expect(fold('Build Mac').open).toBe(false)
    expect(fold('Build Mac').querySelector('summary')).toHaveTextContent('2 runners')
    expect(fold('rack-01').open).toBe(true)
  })

  it('an account is one line with its counts; folded, it still shows the repositories with jobs waiting or a finding, and only those', async () => {
    await show(several())
    const [octo, acmeRow] = [document.getElementById('target-tgt_1')!, document.getElementById('target-tgt_2')!]
    expect(octo.querySelector('summary')).toHaveTextContent('octo1 repositoryServing')
    expect((octo.querySelector('details') as HTMLDetailsElement).open).toBe(false)
    expect(within(octo).queryByRole('table')).toBeNull()
    // acme has two jobs waiting and one running: said on its line; the repository with the waiting jobs is shown, the other counted.
    expect(acmeRow.querySelector('summary')).toHaveTextContent('acme2 repositories · 2 waiting · 1 runningServing')
    expect((acmeRow.querySelector('details') as HTMLDetailsElement).open).toBe(false)
    expect(within(within(acmeRow).getByRole('table', { name: 'Repositories of acme' })).getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['api'])
    expect(acmeRow).toHaveTextContent('1 other repository with nothing waiting: open acme to see it.')
    // Opened, it lists them all.
    const details = acmeRow.querySelector('details') as HTMLDetailsElement
    details.open = true
    fireEvent(details, new Event('toggle'))
    await waitFor(() => expect(within(within(acmeRow).getByRole('table', { name: 'Repositories of acme' })).getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['api', 'web']))
    // The header still counts everything.
    expect(rail()).toEqual(['3runners', '1busy', '2idle', '2jobs waiting'])
  })

  it('an opened account shows its repositories; its settings open on their own control', async () => {
    await show(several())
    const acmeRow = document.getElementById('target-tgt_2')!
    const details = acmeRow.querySelector('details') as HTMLDetailsElement
    details.open = true
    fireEvent(details, new Event('toggle'))
    await waitFor(() => expect(within(within(acmeRow).getByRole('table', { name: 'Repositories of acme' })).getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['api', 'web']))
    // Pause, minimum and maximum are there, behind "Settings", which is closed.
    const settings = within(acmeRow).getByText('Settings').closest('details') as HTMLDetailsElement
    expect(settings.open).toBe(false)
    expect(settings).toContainElement(within(acmeRow).getByRole('form', { name: 'Minimum and maximum for acme', hidden: true }))
    expect(settings).toContainElement(within(acmeRow).getByRole('button', { name: 'Pause', hidden: true }))
    // The repositories come first, and are not inside it.
    expect(settings).not.toContainElement(within(acmeRow).getByRole('table', { name: 'Repositories of acme' }))
    expect(within(acmeRow).getByRole('table').compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('an account that needs a look opens with its settings open: what is wrong and what to do are in them', async () => {
    await show(several({ targets: [target(), acme({ state: 'suspended' })] }))
    const acmeRow = document.getElementById('target-tgt_2')!
    expect((acmeRow.querySelector('details') as HTMLDetailsElement).open).toBe(true)
    expect((within(acmeRow).getByText('Settings').closest('details') as HTMLDetailsElement).open).toBe(true)
    expect(within(acmeRow).getByRole('alert')).toBeInTheDocument()
  })

  it('recent runners are a short block each — name, state, whom it serves, since when — with the rest behind its own disclosure, in the reading order', () => {
    const ended = runnerView({ id: 'rnr_8', name: 'rm-old', display: 'finished', endedAt: NOW, stateChangedAt: NOW - 60_000, outcome: 'finished_after_job', containerRemoved: true, registrationRetired: true, target: forAcme, jobFrom: { repository: 'acme/web', workflow: 'tests', url: null }, stateReason: 'It ended by itself.' })
    render(<WithState initial={several()}><RunnerList title="Recent runners" runners={[ended, runnerView({ id: 'rnr_9', name: 'rm-live', target: forOcto })]} /></WithState>)
    expect(screen.queryByRole('table')).toBeNull()
    const [block, live] = within(screen.getByRole('list', { name: 'Recent runners' })).getAllByRole('listitem')
    const fold = block!.querySelector('details') as HTMLDetailsElement
    expect(fold.open).toBe(false)
    expect(fold.querySelector('summary')!.textContent).toBe(`rm-oldfinishedacme/webtests since ${formatTime(NOW - 60_000)}`)
    expect(within(fold.querySelector('summary')!).getByRole('link', { name: 'rm-old' })).toHaveAttribute('href', '/runners/rnr_8')
    // The rest is in the page, after the summary, as terms and what each is.
    const rest = [...fold.querySelectorAll('dl > div')].map((line) => [line.querySelector('dt')!.textContent, line.querySelector('dd')!.textContent])
    expect(rest).toEqual([['Host', 'Build Mac'], ['Outcome', OUTCOMES.finished_after_job], ['Job result', 'unknown'], ['Details', 'It ended by itself.']])
    // A runner that can be stopped is not left folded: its button is in reach.
    expect((live!.querySelector('details') as HTMLDetailsElement).open).toBe(true)
    expect(within(live!).getByRole('button', { name: 'Stop rm-live' })).toBeInTheDocument()
  })

  it('the cloud cards stay closed on a phone for a warning alone, and their line counts the warnings', () => {
    render(<WithState initial={several({ cloud: cloudSummary({ warnings: [{ code: 'over_budget', name: null, threshold: 100 }] as never }) })}><RollupTiles api={fakeCloudApi().api} /></WithState>)
    const cards = screen.getByText(/^Cloud switch and availability/).closest('details') as HTMLDetailsElement
    expect(cards.open).toBe(false)
    expect(cards.querySelector('summary')).toHaveTextContent('Cloud switch and availability of octo/private-repo · 1 warning')
  })

  it('recent runners are one line until asked for', async () => {
    await show(several({ recentRunners: [runnerView({ id: 'rnr_8', name: 'rm-old', endedAt: NOW, target: forOcto })] }))
    const fold = screen.getByText('Recent runners · 1').closest('details') as HTMLDetailsElement
    expect(fold.open).toBe(false)
    expect(within(fold).getByRole('link', { name: 'rm-old', hidden: true })).toBeInTheDocument()
  })

  it('at full width nothing is folded', async () => {
    vi.unstubAllGlobals()
    await show(several())
    expect(document.querySelector('details.runner-fold')).toBeNull()
    expect(screen.getAllByRole('table', { name: /^Repositories of / })).toHaveLength(2)
  })
})

describe('recent runners', () => {
  it('is a table whose cells carry their column\'s name, which a narrow page shows as a list', () => {
    render(<WithState initial={several()}><RunnerList title="Recent runners" runners={[runnerView({ target: forOcto })]} /></WithState>)
    expect(screen.getAllByRole('columnheader')).toHaveLength(9)
    const cells = within(screen.getAllByRole('row')[1]!).getAllByRole('cell')
    expect(cells.map((cell) => cell.getAttribute('data-label'))).toEqual(['Name', 'Host', 'For', 'State', 'Since', 'Outcome', 'Job', 'Details', 'Actions'])
  })
})

describe('one account, one repository', () => {
  it('does not read as a roll-up: no selector, no "of 1", no accounts counted, nothing about other repositories', async () => {
    await show(one())
    expect(screen.getByText('1 host · 1 runner · 1 repository')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '1 repository sends jobs here' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Show')).toBeNull()
    expect(text()).not.toMatch(/\bof 1 (account|repositor)|1 account|accounts|not covered yet|across \d+ repositories/)
    // The one repository is named in full on its row, since no account heading is needed to tell it apart.
    expect(within(screen.getByRole('table', { name: 'Repositories of octo' })).getByRole('rowheader')).toHaveTextContent('octo/private-repo')
    expect(blocks()).toEqual(['octo'])
  })
})

describe('Show: everything, an account, or a repository', () => {
  it('filters both lists, says how many runners it leaves out, is in the address, and is remembered in this browser', async () => {
    await show(several())
    const select = screen.getByLabelText('Show') as HTMLSelectElement
    expect([...select.options].map((option) => option.value)).toEqual(['', 'account:octo', 'repository:octo/private-repo', 'account:acme', 'repository:acme/api', 'repository:acme/web'])
    fireEvent.change(select, { target: { value: 'account:acme' } })
    expect(blocks()).toEqual(['acme'])
    expect(within(screen.getByRole('list', { name: 'Runners on Build Mac' })).getAllByRole('listitem')).toHaveLength(1)
    expect(screen.getByText('1 other runner not shown')).toBeInTheDocument()
    expect(window.localStorage.getItem(SCOPE_KEY)).toBe('account:acme')
    // The header still counts everything: a filter is not a different landscape.
    expect(rail()).toEqual(['3runners', '1busy', '2idle', '2jobs waiting'])
    fireEvent.change(select, { target: { value: '' } })
    expect(blocks()).toEqual(['octo', 'acme'])
    expect(screen.queryByText(/not shown/)).toBeNull()
  })

  it('opened at an address with a scope, shows that scope', async () => {
    await show(several(), '/?scope=repository:acme/web')
    expect((screen.getByLabelText('Show') as HTMLSelectElement).value).toBe('repository:acme/web')
    expect(blocks()).toEqual(['acme'])
  })

  it('opened with nothing in the address, shows what was chosen last here', async () => {
    window.localStorage.setItem(SCOPE_KEY, 'account:octo')
    await show(several())
    expect(blocks()).toEqual(['octo'])
  })

  it('a scope that is no longer served falls back to everything, and says so', async () => {
    await show(several(), '/?scope=repository:gone/away')
    expect(blocks()).toEqual(['octo', 'acme'])
    expect((screen.getByLabelText('Show') as HTMLSelectElement).value).toBe('')
    expect(screen.getByText(/Everything is shown:/)).toHaveTextContent('Everything is shown: gone/away is not served here any more.')
  })

  it('a remembered scope does nothing with one repository served', async () => {
    window.localStorage.setItem(SCOPE_KEY, 'account:acme')
    await show(one())
    expect(blocks()).toEqual(['octo'])
    expect(screen.queryByText(/Everything is shown/)).toBeNull()
  })

  it('reads and writes the address form', () => {
    for (const value of ['', 'account:acme', 'repository:acme/web']) expect(scopeValue(parseScope(value))).toBe(value)
    expect(parseScope('account:')).toEqual({ kind: 'all' })
    expect(parseScope('nonsense')).toEqual({ kind: 'all' })
    const view = several().landscape!
    expect([...targetsIn(parseScope('account:ACME'), view).only!]).toEqual(['tgt_2'])
    expect(targetsIn(parseScope('repository:acme/none'), view)).toEqual({ only: null, known: false })
  })
})

describe('cost and cloud', () => {
  const tiles = (value: Snapshot, spend = spendView()) => {
    const fake = fakeCloudApi({ spend })
    render(<WithState initial={value}><RollupTiles api={fake.api} /></WithState>)
    return fake
  }
  const tile = (name: string) => screen.getByRole('heading', { name, level: 3 }).closest('.tile') as HTMLElement

  it('rolls up spend against budget, minutes still on cloud runners and minutes on own runners, each leading to Spend', async () => {
    const spend = spendView({ destinations: [destinationSpend()], ownRunners: { ...spendView().ownRunners, jobs: 40, minutes: 310, savingMicros: 2_480_000 } })
    tiles(several({ cloud: cloudSummary({ spend: { ...cloudSummary().spend, totalMicros: 3_100_000, budgetMicros: 20_000_000 } }) }), spend)
    expect(tile('Spend this month')).toHaveTextContent('$3.10 of $20.00 budget')
    await waitFor(() => expect(tile('Run on your own runners this month')).toHaveTextContent('310 minutes · about $2.48 saved'))
    expect(tile('Run on your own runners this month')).toHaveTextContent('40 jobs, across 3 repositories')
    const minutes = spend.destinations.reduce((sum, destination) => sum + (destination.figure.minutes ?? 0), 0)
    expect(tile('Still on cloud runners this month')).toHaveTextContent(`${minutes.toLocaleString('en-US')} minutes`)
    for (const name of ['Spend this month', 'Still on cloud runners this month', 'Run on your own runners this month']) {
      expect(within(tile(name)).getByRole('link')).toHaveAttribute('href', '/spend')
    }
  })

  it('a total that cannot be complete reads "at least" and is marked', () => {
    tiles(several({ cloud: cloudSummary({ spend: { ...cloudSummary().spend, totalMicros: 3_100_000, incomplete: true } }) }))
    expect(tile('Spend this month')).toHaveTextContent('at least $3.10')
    expect(within(tile('Spend this month')).getByText('incomplete')).toBeInTheDocument()
    expect(tile('Spend this month')).toHaveTextContent('No budget set.')
  })

  it('where new jobs go names the one repository the switch is kept in, and says the others are not covered yet', () => {
    tiles(several())
    expect(tile('Where new jobs go')).toHaveTextContent('Own runners')
    expect(tile('Where new jobs go')).toHaveTextContent('The cloud switch is kept in octo/private-repo. The other 2 repositories are not covered yet: their jobs go where their workflows say.')
    // Today's cards are in place beneath, closed while nothing there wants a decision.
    const cards = screen.getByText(/^Cloud switch and availability/).closest('details') as HTMLDetailsElement
    expect(cards.open).toBe(false)
    expect(cards.querySelector('summary')).toHaveTextContent('Cloud switch and availability of octo/private-repo')
  })

  it('with one repository it says where new jobs go and nothing about others', () => {
    tiles(one())
    expect(tile('Where new jobs go')).toHaveTextContent('Own runners')
    expect(tile('Where new jobs go')).not.toHaveTextContent(/kept in|not covered/)
    expect(screen.getByText(/^Cloud switch and availability/).closest('details')!.querySelector('summary')!.textContent).toBe('Cloud switch and availability')
  })

  it('at full width too the cards open by themselves only for what cannot wait: a warning alone is counted on their line', () => {
    tiles(several({ cloud: cloudSummary({ warnings: [{ code: 'over_budget', name: null, threshold: 100 }] as never }) }))
    const cards = () => screen.getByText(/^Cloud switch and availability/).closest('details') as HTMLDetailsElement
    expect(cards().open).toBe(false)
    expect(cards().querySelector('summary')).toHaveTextContent('Cloud switch and availability of octo/private-repo · 1 warning')
    // New jobs going somewhere else than the own runners cannot wait.
    cleanup()
    tiles(several({ cloud: cloudSummary({ state: stateView({ kind: 'destination' }) }) }))
    expect(cards().open).toBe(true)
    // Nor can a heartbeat that has stopped.
    cleanup()
    tiles(several({ heartbeat: heartbeatView({ status: 'stopped' }) }))
    expect(cards().open).toBe(true)
  })
})
