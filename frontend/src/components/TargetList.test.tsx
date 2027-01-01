import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Snapshot, TargetView } from '../../../shared/snapshot'
import { targetText } from '../../../shared/targets'
import type { apiFetch } from '../api/client'
import { landscapeFor, NOW, runnerView, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import RunnerList from './RunnerList'
import ServeDialog from './ServeDialog'
import TargetList, { FOLD_ABOVE, NO_MINIMUM_IN_GROUP, unwatchedTogether, unwatchedText } from './TargetList'

afterEach(cleanup)

function target(overrides: Partial<TargetView> = {}): TargetView {
  const state = overrides.state ?? 'serving'
  const text = targetText(state, overrides.kind ?? 'repository')
  return {
    id: 'tgt_1', kind: 'repository', account: 'octo', accountType: 'User', through: null, appRef: 'app_1', primary: true,
    repositories: [{ id: 1, fullName: 'octo/private-repo', primary: true }],
    group: null, fallback: null, state, label: text.label, line: text.line, detail: null,
    attention: state !== 'serving' && state !== 'checking' && state !== 'paused', restorable: false, paused: false,
    min: 1, max: null, runners: { idle: 1, busy: 0, starting: 0 }, waiting: 0, rate: null, delayedUntil: null,
    ...overrides,
  }
}

const acme = (overrides: Partial<TargetView> = {}) =>
  target({
    id: 'tgt_2', kind: 'organization', account: 'acme', accountType: 'Organization', appRef: 'app_2', primary: false,
    repositories: [{ id: 21, fullName: 'acme/api', primary: false }, { id: 22, fullName: 'acme/web', primary: false }],
    group: { id: 5, name: 'running-man-ab12' }, runners: { idle: 2, busy: 1, starting: 0 }, ...overrides,
  })

/** A stand-in for the server: remembers each request and answers with what the test gives. */
function server(answers: Record<string, unknown> = {}) {
  const calls: Array<{ path: string; method: string; body: unknown }> = []
  const request = ((path: string, init?: RequestInit) => {
    calls.push({ path, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const answer = answers[`${init?.method ?? 'GET'} ${path}`]
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
  }) as typeof apiFetch
  return { calls, request }
}

const show = (targets: TargetView[], overrides: Partial<Snapshot> = {}, request = server().request) =>
  render(
    <WithState initial={snapshot({ targets, ...overrides })}>
      <TargetList request={request} />
    </WithState>,
  )

const rows = () => [...document.querySelectorAll<HTMLElement>('details.host-card')]
/** The repositories table of one account: each row's cells. */
const lines = (account: string) =>
  screen.getAllByRole('table', { name: `Repositories of ${account}` }).flatMap((table) => within(table).getAllByRole('row').slice(1).map((row) => [...row.children].map((cell) => cell.textContent)))

describe('the accounts served', () => {
  it('is one compact row per account: kind, repositories, runners, minimum and maximum, state', () => {
    show([target(), acme({ max: 4, waiting: 3 })])
    expect(screen.getByRole('heading', { name: '3 repositories of 2 accounts send jobs here' })).toBeInTheDocument()
    const [first, second] = rows().map((row) => row.querySelector('summary')!.textContent)
    // 014: the row says whose it is and how it reaches the pool; its repositories, with what waits and which runners serve them, are a table beneath it.
    expect(first).toBe('octopersonal account · registered with the repository · App running-man-testServing')
    expect(second).toBe('acmeorganization · runner group running-man-ab12 · App running-man-testServing')
    expect(lines('octo')).toEqual([['private-repo', 'none', 'none', 'none yet', '1 idle']])
    expect(lines('acme')).toEqual([['api', '3', 'none', 'none yet', 'the group’s'], ['web', 'none', 'none', 'none yet', 'the group’s']])
    expect(screen.getByText(/The group’s runners, shared by its 2 repositories:/)).toHaveTextContent('The group’s runners, shared by its 2 repositories: 1 busy · 2 idle')
    // Minimum and maximum are in the opened row.
    const limits = (row: HTMLElement) => within(row).getAllByRole('textbox', { hidden: true }).map((input) => (input as HTMLInputElement).value)
    expect(rows().map(limits)).toEqual([['1', ''], ['1', '4']])
    // Nothing is open, and nothing is said at length, while all is well.
    expect(rows().every((row) => !(row as HTMLDetailsElement).open)).toBe(true)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  // 014: the first repository is added here like any other, so the section is there before one is connected.
  it('before any repository is served, says so and offers to add one; no table is made up', () => {
    show([], { repo: null })
    expect(screen.getByRole('heading', { name: 'No repository sends jobs here yet' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add repositories' })).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
    expect(rows()).toHaveLength(0)
  })

  it('before GitHub is connected, leads to where it is set up instead', () => {
    show([], { repo: null, github: { appCreated: false, connected: false, owner: null, accessOk: null, missing: [], installations: { count: 0, approvalPending: false } } })
    expect(screen.getByRole('link', { name: 'Set up GitHub' })).toHaveAttribute('href', '/settings')
    expect(screen.queryByRole('button', { name: 'Add repositories' })).toBeNull()
  })

  it.each([
    ['group_changed', 'organization', 'Put the group back'],
    ['group_missing', 'organization', 'Put the group back'],
  ] as const)('a runner group changed in GitHub (%s) opens its row with one line and the way back', async (state, kind, action) => {
    const fake = server({ 'POST /api/targets/tgt_2/group/restore': snapshot({ targets: [acme()] }) })
    show([target(), acme({ state, kind, restorable: true, detail: 'A repository was added to the group in GitHub: acme/tools.' })], {}, fake.request)
    const row = rows()[1] as HTMLDetailsElement
    expect(row.open).toBe(true)
    expect(within(row).getByRole('alert')).toHaveTextContent(targetText(state, kind).line!)
    expect(within(row).getByText('A repository was added to the group in GitHub: acme/tools.')).toBeInTheDocument()
    expect(row.querySelector('summary')).toHaveTextContent('needs a look')
    fireEvent.click(within(row).getByRole('button', { name: action }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(fake.calls).toEqual([{ path: '/api/targets/tgt_2/group/restore', method: 'POST', body: undefined }])
  })

  it('a repository its App cannot see says so plainly, apart from GitHub being unreachable, and offers to choose repositories', async () => {
    const fake = server({ 'GET /api/github/repos': [] })
    show([target({ state: 'repo_unavailable' })], {}, fake.request)
    const row = rows()[0]!
    expect(row.querySelector('summary')).toHaveTextContent('App cannot see it')
    expect(within(row).getByRole('alert')).toHaveTextContent('Its GitHub App cannot see this repository. Give the App access to it, or choose repositories it can reach.')
    expect(within(row).queryByText(/unreachable|waiting for GitHub/i)).toBeNull()
    expect(within(row).getByRole('link', { name: 'Keep the switch elsewhere' })).toHaveAttribute('href', '/settings#switch-repository')
    fireEvent.click(within(row).getByRole('button', { name: 'Choose repositories' }))
    expect(await screen.findByRole('dialog', { name: 'Repositories to serve' })).toBeInTheDocument()
  })

  // 0.8.1: the account shown is the repository's owner. The account its App is installed on is said apart, when it is another.
  describe('a repository whose owner is not the account its App is installed on', () => {
    const LINE = 'Reached through an App installed on acme, which cannot see it.'
    const stranded = (overrides: Partial<TargetView> = {}) =>
      target({
        account: 'pat', accountType: null, through: { account: 'acme', line: LINE }, state: 'repo_unavailable',
        repositories: [{ id: 1, fullName: 'pat/tools', primary: true }], runners: { idle: 0, busy: 0, starting: 0 }, ...overrides,
      })

    it('is listed under its owner, says on the row which account the App is on, and does not suggest giving that App access', () => {
      show([stranded()], { repo: { id: 1, fullName: 'pat/tools' } })
      const row = rows()[0] as HTMLDetailsElement
      expect(row.querySelector('summary')!.textContent).toBe('patregistered with the repositoryApp on acmeApp cannot see itneeds a look')
      expect(lines('pat')).toEqual([['pat/tools', 'none', 'none', 'none yet', 'none']])
      expect(row.querySelector('summary .target-through')).toHaveAttribute('title', LINE)
      expect(within(row).getByRole('heading', { name: 'pat' })).toBeInTheDocument()
      expect(row.open).toBe(true)
      expect(within(row).getByRole('alert')).toHaveTextContent(LINE)
      expect(row).not.toHaveTextContent('Give the App access to it')
      expect(row).toHaveTextContent('An App installed on acme cannot be given access to a repository of pat.')
      expect(row).toHaveTextContent('add its repositories with Choose repositories, keep the cloud switch in one of them (Settings), then untick pat/tools under Choose repositories.')
      expect(within(row).getByRole('button', { name: 'Choose repositories' })).toBeInTheDocument()
      expect(within(row).getByRole('link', { name: 'Keep the switch elsewhere' })).toHaveAttribute('href', '/settings#switch-repository')
    })

    it('once the cloud switch is kept in another repository, the way out is to untick it: it is listed although its App cannot see it', async () => {
      const after = snapshot({ targets: [acme({ primary: true })] })
      const fake = server({
        'GET /api/github/repos': [
          { id: 21, fullName: 'acme/api', installationId: 7, account: 'acme', served: true, primary: true },
          { id: 22, fullName: 'acme/web', installationId: 7, account: 'acme' },
        ],
        'PUT /api/served-repositories': { added: [], removed: [1], snapshot: after },
      })
      // GitHub lists what the App reaches; the repository out of its reach is known from what is served.
      show([stranded({ primary: false, repositories: [{ id: 1, fullName: 'pat/tools', primary: false }] }), acme({ primary: true, repositories: [{ id: 21, fullName: 'acme/api', primary: true }] })], {}, fake.request)
      const row = rows()[0]!
      expect(row).toHaveTextContent('To stop serving it, untick pat/tools under Choose repositories.')
      expect(within(row).queryByRole('link', { name: 'Keep the switch elsewhere' })).toBeNull()
      fireEvent.click(within(row).getByRole('button', { name: 'Choose repositories' }))
      const dialog = await screen.findByRole('dialog', { name: 'Repositories to serve' })
      const old = (await within(dialog).findByRole('checkbox', { name: /pat\/tools/ })) as HTMLInputElement
      // Under its owner, not under the account the App is on.
      expect(within(dialog).getAllByRole('group').map((group) => [group.querySelector('legend')!.textContent, within(group).getAllByRole('checkbox').length])).toEqual([['acme', 2], ['pat', 1]])
      expect(old.checked).toBe(true)
      expect(old).not.toBeDisabled()
      expect(old.closest('label')).toHaveTextContent('reached through an App installed on acme, which cannot see it: untick to stop serving it')
      fireEvent.click(old)
      fireEvent.click(within(dialog).getByRole('button', { name: 'Save: stop 1' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(fake.calls.at(-1)).toEqual({ path: '/api/served-repositories', method: 'PUT', body: { add: [], remove: [1] } })
      expect(screen.getByRole('heading', { name: '2 repositories send jobs here' })).toBeInTheDocument()
    })

    it('while the cloud switch is still kept in it, it cannot be unticked, and the dialog says where that is changed', async () => {
      const fake = server({
        'GET /api/github/repos': [
          { id: 21, fullName: 'acme/api', installationId: 7, account: 'acme' },
        ],
      })
      show([stranded()], { repo: { id: 1, fullName: 'pat/tools' } }, fake.request)
      fireEvent.click(screen.getByRole('button', { name: 'Add repositories' }))
      const dialog = await screen.findByRole('dialog')
      const old = await within(dialog).findByRole('checkbox', { name: /pat\/tools/ })
      expect(old).toBeDisabled()
      expect(old.closest('label')).toHaveTextContent('the cloud switch is kept here: stop serving it last, or keep the switch elsewhere in Settings')
      expect(old.closest('label')).toHaveTextContent('reached through an App installed on acme, which cannot see it')
    })

    it('a repository of the same account that its App no longer lists is worded as that', async () => {
      const fake = server({ 'GET /api/github/repos': [{ id: 2, fullName: 'octo/other', installationId: 7, account: 'octo', served: true, primary: true }] })
      show([target({ id: 'tgt_9', primary: true, repositories: [{ id: 2, fullName: 'octo/other', primary: true }] }), target({ state: 'repo_unavailable', primary: false, repositories: [{ id: 1, fullName: 'octo/private-repo', primary: false }] })], {}, fake.request)
      fireEvent.click(screen.getByRole('button', { name: 'Add repositories' }))
      const old = await within(await screen.findByRole('dialog')).findByRole('checkbox', { name: /octo\/private-repo/ })
      expect(old.closest('label')).toHaveTextContent('not among what GitHub lists for its App now: untick to stop serving it')
    })
  })

  it('GitHub not answering for one account is worded as that, and the other rows stay as they are', () => {
    show([target(), acme({ state: 'unreachable' })])
    expect(rows()[1]!.querySelector('summary')).toHaveTextContent(targetText('unreachable', 'organization').label)
    expect((rows()[0] as HTMLDetailsElement).open).toBe(false)
    expect(rows()[0]!.querySelector('summary')).toHaveTextContent('Serving')
  })

  it('pauses and resumes an account, and saves its minimum and maximum', async () => {
    const fake = server({ 'PUT /api/targets/tgt_2': snapshot({ targets: [target(), acme({ paused: true, state: 'paused' })] }) })
    show([target(), acme()], {}, fake.request)
    const row = rows()[1]!
    fireEvent.click(within(row).getByRole('button', { name: 'Pause' }))
    expect(await within(rows()[1]!).findByRole('button', { name: 'Resume' })).toBeInTheDocument()
    const form = within(rows()[1]!).getByRole('form', { name: 'Minimum and maximum for acme' })
    fireEvent.change(within(form).getByLabelText('Minimum'), { target: { value: '2' } })
    fireEvent.change(within(form).getByLabelText('Maximum'), { target: { value: '' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(fake.calls).toHaveLength(2))
    expect(fake.calls.map((call) => call.body)).toEqual([{ paused: true }, { min: 2, max: null }])
  })

  it('says what the server said when it refuses', async () => {
    const fake = server({ 'PUT /api/targets/tgt_1': new Error('min cannot be more than max.') })
    show([target()], {}, fake.request)
    fireEvent.click(within(rows()[0]!).getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('min cannot be more than max.')
  })

  it('an organization served repository by repository says why, behind the row', () => {
    show([target(), target({ id: 'tgt_3', account: 'acme', primary: false, fallback: 'group_refused', repositories: [{ id: 21, fullName: 'acme/api', primary: false }] })])
    expect(within(rows()[1]!).getByText('acme does not offer restricted runner groups, so this repository is served on its own.')).toBeInTheDocument()
  })

  it('names a repository that was stopped because it became public', () => {
    show([target()], { notServed: [{ repoId: 23, fullName: 'acme/site', reason: 'became_public', at: 1_700_000_000_000 }] })
    expect(screen.getByRole('alert')).toHaveTextContent('acme/site became public, and public repositories are never served.')
  })
})

describe('adding a repository', () => {
  const repos = [
    { id: 1, fullName: 'octo/private-repo', installationId: 7, account: 'octo', served: true, primary: true },
    { id: 21, fullName: 'acme/api', installationId: 20, account: 'acme', served: true },
    { id: 22, fullName: 'acme/web', installationId: 20, account: 'acme' },
    { id: 31, fullName: 'alice/dotfiles', installationId: 30, account: 'alice' },
  ]

  it('takes three clicks: open, tick, save; what is served already is ticked, and the one the cloud switch is kept in is not removed here', async () => {
    const after = snapshot({ targets: [target(), acme()] })
    const fake = server({ 'GET /api/github/repos': repos, 'PUT /api/served-repositories': { added: [], snapshot: after } })
    show([target(), acme({ repositories: [{ id: 21, fullName: 'acme/api', primary: false }] })], {}, fake.request)
    fireEvent.click(screen.getByRole('button', { name: 'Add repositories' }))
    const dialog = await screen.findByRole('dialog', { name: 'Repositories to serve' })
    const box = (name: string) => within(dialog).getByRole('checkbox', { name: new RegExp(name) }) as HTMLInputElement
    await waitFor(() => expect(box('acme/api').checked).toBe(true))
    expect(box('octo/private-repo')).toBeDisabled()
    expect(within(dialog).getAllByRole('group').map((group) => within(group).getAllByRole('checkbox').length)).toEqual([1, 2, 1])
    expect(within(dialog).getByRole('button', { name: 'Nothing to change' })).toBeDisabled()
    expect(dialog).toHaveTextContent('a public repository is never served')
    fireEvent.click(box('acme/web'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save: serve 1 more' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(fake.calls.at(-1)).toEqual({ path: '/api/served-repositories', method: 'PUT', body: { add: [{ installationId: 20, repoId: 22 }], remove: [] } })
    expect(screen.getByRole('heading', { name: '3 repositories of 2 accounts send jobs here' })).toBeInTheDocument()
  })

  it('unticking says what stopping means before it is saved, and a refusal keeps the dialog open with the reason', async () => {
    const fake = server({ 'GET /api/github/repos': repos, 'PUT /api/served-repositories': new Error('acme/site is public. Public repositories are never served.') })
    show([target(), acme()], {}, fake.request)
    fireEvent.click(screen.getByRole('button', { name: 'Add repositories' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /acme\/api/ }))
    expect(dialog).toHaveTextContent('Stops serving acme/api: idle runners are withdrawn, a running job finishes first.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save: stop 1' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Public repositories are never served.')
    expect(fake.calls.at(-1)!.body).toEqual({ add: [], remove: [21] })
  })

  it('says so when GitHub cannot list the repositories', async () => {
    const fake = server({ 'GET /api/github/repos': new Error('GitHub could not be reached.') })
    show([target()], {}, fake.request)
    fireEvent.click(screen.getByRole('button', { name: 'Add repositories' }))
    expect(await within(await screen.findByRole('dialog')).findByRole('alert')).toHaveTextContent('GitHub could not be reached.')
  })
})

describe('which account a runner serves', () => {
  const list = (targets: TargetView[], runners = [runnerView({ target: { id: 'tgt_2', account: 'acme', kind: 'organization', repository: null } }), runnerView({ id: 'rnr_2', name: 'rm-two', target: { id: 'tgt_1', account: 'octo', kind: 'repository', repository: 'octo/private-repo' } })]) =>
    render(
      <WithState initial={snapshot({ targets, runners })}>
        <RunnerList title="Runners" runners={runners} />
      </WithState>,
    )

  it('is a column of the runners table, with one repository served or several (0.9.0: it used to appear only with several)', () => {
    list([target(), acme()])
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toContain('For')
    expect(screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[2]!.textContent)).toEqual(['acme (group)', 'octo/private-repo'])
    cleanup()
    list([target()], [runnerView({ target: { id: 'tgt_1', account: 'octo', kind: 'repository', repository: 'octo/private-repo' } })])
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toContain('For')
    expect(within(screen.getAllByRole('row')[1]!).getAllByRole('cell')[2]).toHaveTextContent('octo/private-repo')
  })
})

// 0.8.2: the primary repository's row always leads to where it is changed, and an organization's repositories
// that are served on their own say why, what to do, and offer the move into one runner group.
describe('the primary repository and the runner group of its organization', () => {
  const octo = (overrides: Partial<TargetView> = {}) => target({ accountType: 'Organization', ...overrides })
  const second = (overrides: Partial<TargetView> = {}) =>
    target({ id: 'tgt_2', accountType: 'Organization', primary: false, repositories: [{ id: 3, fullName: 'octo/second', primary: false }], fallback: 'permission_missing', ...overrides })
  const both = ['octo/private-repo', 'octo/second']

  it('says on the row of the repository the cloud switch is kept in, whatever its state, where that is changed; no other row does', () => {
    show([target(), acme()])
    const [primary, other] = rows()
    expect(within(primary!).getByRole('link', { name: 'Keep the switch elsewhere' })).toHaveAttribute('href', '/settings#switch-repository')
    expect(primary).toHaveTextContent('The cloud switch is kept in octo/private-repo, and the heartbeat and GitHub’s billing figures are its too; the other repositories are not covered yet.')
    expect(primary).not.toHaveTextContent(/primary/i)
    expect(within(other!).queryByRole('link', { name: 'Keep the switch elsewhere' })).toBeNull()
    expect(other).not.toHaveTextContent('The cloud switch is kept in')
  })

  it('a group that holds the repository the cloud switch is kept in names it, and says its runners are the group\'s', () => {
    show([acme({ account: 'octo', primary: true, repositories: [{ id: 1, fullName: 'octo/private-repo', primary: true }, { id: 3, fullName: 'octo/second', primary: false }] })])
    const row = rows()[0]!
    expect(row.querySelector('summary')).toHaveTextContent('octoorganization · runner group running-man-ab12')
    expect(lines('octo').map((line) => [line[0], line[4]])).toEqual([['private-repo', 'the group’s'], ['second', 'the group’s']])
    expect(within(row).getByRole('link', { name: 'Keep the switch elsewhere' })).toHaveAttribute('href', '/settings#switch-repository')
    expect(row).toHaveTextContent('The cloud switch is kept in octo/private-repo')
    expect(screen.getByText(/The group’s runners, shared by its 2 repositories:/)).toBeInTheDocument()
  })

  it('choosing a further repository of the organization says, before saving, that the one served on its own joins the group with it', async () => {
    const fake = server({
      'GET /api/github/repos': [
        { id: 1, fullName: 'octo/private-repo', installationId: 7, account: 'octo', served: true, primary: true },
        { id: 3, fullName: 'octo/second', installationId: 7, account: 'octo' },
        { id: 21, fullName: 'acme/api', installationId: 20, account: 'acme' },
      ],
    })
    render(
      <WithState initial={snapshot({ targets: [octo()] })}>
        <ServeDialog onClose={() => {}} request={fake.request} />
      </WithState>,
    )
    const dialog = await screen.findByRole('dialog', { name: 'Repositories to serve' })
    // Nothing ticked yet, and a repository of another account says nothing about octo.
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /acme\/api/ }))
    expect(dialog).not.toHaveTextContent('runner group')
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /octo\/second/ }))
    expect(dialog).toHaveTextContent('octo: octo/private-repo is served on its own now. If GitHub lets the App create a runner group there, it joins the organization’s runner group together with what you add: idle runners registered for that repository alone')
    expect(dialog).toHaveTextContent('idle runners registered for that repository alone are exchanged for runners of the group, and a running job finishes first.')
    expect(dialog).toHaveTextContent('If GitHub does not, each repository is served on its own and its row says why.')
  })

  it('while the permission is missing: says that it is served on its own, why, what to do and where, and offers nothing to press yet', () => {
    const move = { state: 'permission_missing' as const, repositories: both, group: null }
    show([octo({ groupMove: move }), second({ groupMove: move })])
    for (const row of rows()) {
      const said = within(row).getByRole('group', { name: 'Runner group for octo' })
      expect(said).toHaveTextContent('Served on its own, not from a runner group.')
      expect(said).toHaveTextContent('The GitHub App lacks the organization permission “Self-hosted runners: Read and write” on octo')
      expect(said).toHaveTextContent('an owner of octo grants it in GitHub')
      expect(within(said).getByRole('link', { name: 'Settings → GitHub App installations' })).toHaveAttribute('href', '/settings')
      expect(said).toHaveTextContent('once the permission is there, this row offers “Move to a runner group”')
      expect(within(row).queryByRole('button', { name: /runner group/ })).toBeNull()
    }
  })

  it('once the permission is granted: the missing-permission notice is gone, and the move is offered with what it does, done only on a second press', async () => {
    const move = { state: 'ready' as const, repositories: both, group: null }
    const after = snapshot({ targets: [acme({ account: 'octo', primary: true })] })
    const fake = server({ 'POST /api/targets/tgt_2/group/move': { moved: [], snapshot: after } })
    show([octo({ groupMove: move }), second({ groupMove: move })], {}, fake.request)
    // Two repositories of one organization are one account.
    expect(screen.getByRole('heading', { name: '2 repositories send jobs here' })).toBeInTheDocument()
    // One block for the account, with both repositories in its table and each place beneath it.
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['octo'])
    expect(lines('octo').map((line) => line[0])).toEqual(['private-repo', 'second'])
    expect(rows().map((row) => row.querySelector('summary')!.getAttribute('aria-label'))).toEqual(['octo, private-repo, Serving', 'octo, second, Serving'])
    // Both rows say it, the primary repository's too, though the reason was written on the other.
    for (const each of rows()) {
      expect(each).not.toHaveTextContent('lacks the organization permission')
      expect(each).toHaveTextContent('octo has granted the permission “Self-hosted runners: Read and write”. octo/private-repo and octo/second can be served from one runner group of octo')
    }
    const row = rows()[1]!
    fireEvent.click(within(row).getByRole('button', { name: 'Move to a runner group' }))
    expect(fake.calls).toHaveLength(0)
    const asked = within(row).getByRole('alertdialog', { name: 'Move to a runner group' })
    expect(asked).toHaveTextContent('This creates one runner group in octo, restricted to exactly octo/private-repo and octo/second and closed to public repositories.')
    expect(asked).toHaveTextContent('the idle runners of these repositories are withdrawn and runners of the group take their place')
    expect(asked).toHaveTextContent('A job in progress is not touched: it finishes on the runner that has it.')
    expect(asked).toHaveTextContent('The group takes the largest minimum and the smallest maximum these rows have.')
    expect(asked).toHaveTextContent('If GitHub refuses, everything stays as it is.')
    fireEvent.click(within(asked).getByRole('button', { name: 'Move now' }))
    await waitFor(() => expect(fake.calls).toEqual([{ path: '/api/targets/tgt_2/group/move', method: 'POST', body: undefined }]))
    // What the server answered is shown: one row, the group.
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]!.querySelector('summary')).toHaveTextContent('organization · runner group running-man-ab12')
  })

  it('Cancel moves nothing', () => {
    const move = { state: 'ready' as const, repositories: both, group: null }
    const fake = server()
    show([octo({ groupMove: move }), second({ groupMove: move })], {}, fake.request)
    const row = rows()[0]!
    fireEvent.click(within(row).getByRole('button', { name: 'Move to a runner group' }))
    fireEvent.click(within(row).getByRole('button', { name: 'Cancel' }))
    expect(within(row).queryByRole('alertdialog')).toBeNull()
    expect(fake.calls).toHaveLength(0)
  })

  it('where GitHub refused a group: says so and offers to try again; a refusal is shown on the row', async () => {
    const { ApiError } = await import('../api/client')
    const move = { state: 'group_refused' as const, repositories: both, group: null }
    const fake = server({ 'POST /api/targets/tgt_2/group/move': new ApiError(409, 'group_refused', 'GitHub refused to create a runner group in octo. Nothing was changed: its repositories are served on their own as before.') })
    show([octo({ groupMove: move }), second({ fallback: 'group_refused', groupMove: move })], {}, fake.request)
    const row = rows()[1]!
    expect(row).toHaveTextContent('GitHub refused to create a runner group in octo when it was asked')
    fireEvent.click(within(row).getByRole('button', { name: 'Try a runner group again' }))
    fireEvent.click(within(row).getByRole('button', { name: 'Move now' }))
    expect(await within(row).findByRole('alert')).toHaveTextContent('GitHub refused to create a runner group in octo. Nothing was changed')
    expect(rows()).toHaveLength(2)
  })

  it('a primary repository beside its organization\'s group is offered the group that exists', () => {
    show([octo({ groupMove: { state: 'ready', repositories: ['octo/private-repo'], group: 'running-man-ab12' } }), acme({ account: 'octo' })])
    const row = rows()[0]!
    expect(row).toHaveTextContent('Other repositories of octo are served from its runner group running-man-ab12. octo/private-repo can join it.')
    fireEvent.click(within(row).getByRole('button', { name: 'Move to a runner group' }))
    expect(within(row).getByRole('alertdialog')).toHaveTextContent('This adds octo/private-repo to the runner group running-man-ab12 of octo')
    expect(within(row).getByRole('alertdialog')).toHaveTextContent('The group keeps its own minimum and maximum.')
  })

  it('a row whose repository moved into the group says so until it goes, and still names the repository', () => {
    show([
      octo({ state: 'removing', label: 'Removing', primary: false, repositories: [], was: { repository: 'octo/private-repo', movedToGroup: true }, line: 'Its repository is served from the organization\'s runner group now.' }),
      acme({ account: 'octo' }),
    ])
    const row = rows()[0]!
    // It stands inside its account's block, which names octo once.
    expect(row.querySelector('summary')).toHaveTextContent('private-repoon its own · was octo/private-repo')
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['octo'])
    expect(row).toHaveTextContent('Its repository is served from the organization\'s runner group now.')
    expect(within(row).queryByRole('link', { name: 'Keep the switch elsewhere' })).toBeNull()
    // Nothing about a row on its way out can be changed, so nothing is offered on it.
    expect(within(row).queryByRole('button', { name: /Pause|Resume|Save/ })).toBeNull()
    expect(within(rows()[1]!).getByRole('button', { name: 'Pause' })).toBeInTheDocument()
  })

  it('a personal account, and an organization of which one repository is served, are offered nothing', () => {
    show([target(), octo({ id: 'tgt_9', groupMove: null })])
    for (const row of rows()) expect(within(row).queryByRole('group', { name: /Runner group for/ })).toBeNull()
  })
})

describe('many repositories: the quiet ones of an account are one line', () => {
  const names = (count: number) => Array.from({ length: count }, (_, index) => ({ id: 100 + index, fullName: `acme/repo-${String(index + 1).padStart(2, '0')}`, primary: false }))
  /** An organization of `count` repositories beside octo's one; `stir` changes what the landscape says of acme's. */
  function many(count: number, stir: (repositories: NonNullable<Snapshot['landscape']>['senders'][number]['targets'][number]['repositories']) => void = () => {}) {
    const made = snapshot({ targets: [target(), acme({ repositories: names(count), waiting: 0 })] })
    const landscape = landscapeFor(made, { at: NOW })
    stir(landscape.senders.flatMap((sender) => sender.targets).find((entry) => entry.id === 'tgt_2')!.repositories)
    return render(<WithState initial={{ ...made, landscape }}><TargetList request={server().request} /></WithState>)
  }
  const shownOf = (account: string) => lines(account).map((cells) => cells[0])

  it(`above ${FOLD_ABOVE} repositories in view an account's quiet repositories fold into one line, opened by one control`, () => {
    expect(FOLD_ABOVE).toBe(20)
    many(22, (repositories) => { repositories[0]!.waiting = 2 })
    expect(screen.getByRole('heading', { name: '23 repositories of 2 accounts send jobs here' })).toBeInTheDocument()
    expect(shownOf('acme')).toEqual(['repo-01'])
    const control = screen.getByRole('button', { name: '21 quiet repositories of acme' })
    expect(control).toHaveTextContent('21 quiet repositories')
    expect(control).toHaveAttribute('aria-expanded', 'false')
    // The group's line still counts them all, and an account with one quiet repository keeps its line.
    expect(screen.getByText(/The group’s runners, shared by its 22 repositories:/)).toBeInTheDocument()
    expect(shownOf('octo')).toEqual(['private-repo'])
    expect(screen.getAllByRole('button', { name: /quiet repositories/ })).toHaveLength(1)
    fireEvent.click(control)
    expect(control).toHaveAttribute('aria-expanded', 'true')
    expect(shownOf('acme')).toHaveLength(22)
    fireEvent.click(control)
    expect(shownOf('acme')).toEqual(['repo-01'])
  })

  it('never folds a repository with anything waiting, running, served today, behind, or not looked at', () => {
    many(22, (repositories) => {
      repositories[1]!.waiting = 1
      repositories[3]!.running = [{ runnerId: 'rnr_9', runnerName: 'rm-x', hostId: 'host_1', hostName: 'Build Mac', since: NOW - 60_000, url: null }]
      repositories[5]!.servedLately = [{ at: NOW, jobs: 1, minutes: 3 }]
      repositories[7]!.notLookedAt = 'installation_suspended'
      repositories[7]!.waiting = null
      repositories[9]!.noHostOffers = [['self-hosted', 'windows']]
      repositories[11]!.behind = true
    })
    expect(shownOf('acme')).toEqual(['repo-02', 'repo-04', 'repo-06', 'repo-08', 'repo-10', 'repo-12'])
    expect(screen.getByRole('button', { name: '16 quiet repositories of acme' })).toBeInTheDocument()
  })

  it('an account whose repositories are all not looked at says why once, keeps the ones last seen with jobs waiting in view, and folds the rest', () => {
    const since = NOW - 2 * 3_600_000
    many(22, (repositories) => {
      for (const repo of repositories) Object.assign(repo, { waiting: null, notLookedAt: 'installation_suspended', notLookedAtSince: since })
      repositories[2]!.lastSeen = { waiting: 1, at: since }
      repositories[4]!.lastSeen = { waiting: 0, at: since }
    })
    const said = 'None of acme’s 22 repositories is being looked at since 2 h ago: the installation of the App on its account is suspended. What is waiting in them now is not known.'
    expect(unwatchedText('acme', 22, { reason: 'installation_suspended', repositories: 22, since }, NOW)).toBe(said)
    expect(screen.getAllByText(said)).toHaveLength(1)
    // One row is left, with what was last seen and no sentence of its own.
    expect(lines('acme')).toEqual([['repo-03', '1 waiting, as of 2 h ago', 'none', 'none yet', 'the group’s']])
    expect(screen.queryByText(/for the same reason|Its jobs are not being looked at/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '21 quiet repositories of acme' }))
    expect(shownOf('acme')).toHaveLength(22)
    // Opened, each says it in its cell and nowhere else.
    expect(lines('acme')[0]).toEqual(['repo-01', 'not looked at', 'none', 'none yet', 'the group’s'])
    expect(screen.queryByText(/for the same reason|Its jobs are not being looked at/)).toBeNull()
  })

  it('some of an account not looked at: how many is said once, with the moment that holds for all of them; one alone says it on its row', () => {
    many(22, (repositories) => {
      Object.assign(repositories[0]!, { waiting: null, notLookedAt: 'installation_suspended', notLookedAtSince: NOW - 3 * 3_600_000 })
      Object.assign(repositories[1]!, { waiting: null, notLookedAt: 'installation_suspended', notLookedAtSince: NOW - 2 * 3_600_000, running: [{ runnerId: 'rnr_9', runnerName: 'rm-x', hostId: 'host_1', hostName: 'Build Mac', since: NOW - 60_000, url: null }] })
      Object.assign(repositories[2]!, { waiting: null, notLookedAt: 'installation_unreachable' })
    })
    expect(screen.getByText('2 of acme’s 22 repositories are not being looked at since 2 h ago: the installation of the App on its account is suspended. What is waiting in them now is not known.')).toBeInTheDocument()
    // The one with a job running stays in view; the one alone in its reason keeps its own sentence.
    expect(shownOf('acme')).toEqual(['repo-02', 'repo-03'])
    expect(lines('acme')[1]!.at(-1)).toMatch(/^Its jobs are not being looked at: .*What is waiting there is not known\.$/)
    expect(unwatchedTogether([])).toEqual([])
  })

  it(`with ${FOLD_ABOVE} or fewer nothing changes: every repository has its line and there is no control`, () => {
    many(19)
    expect(screen.getByRole('heading', { name: '20 repositories of 2 accounts send jobs here' })).toBeInTheDocument()
    expect(shownOf('acme')).toHaveLength(19)
    expect(screen.queryByRole('button', { name: /quiet repositories/ })).toBeNull()
  })

  it('a scope that leaves twenty or fewer in view folds nothing', () => {
    const made = snapshot({ targets: [target(), acme({ repositories: names(20), waiting: 0 })] })
    render(<WithState initial={made}><TargetList request={server().request} only={new Set(['tgt_2'])} /></WithState>)
    expect(shownOf('acme')).toHaveLength(20)
    expect(screen.queryByRole('button', { name: /quiet repositories/ })).toBeNull()
  })
})

describe('a minimum for one repository of a runner group', () => {
  it('is said not to be possible where the group’s minimum is set, and nowhere for a repository served on its own', () => {
    show([target(), acme()])
    const note = (account: string) => within(screen.getByRole('form', { name: `Minimum and maximum for ${account}`, hidden: true })).getByText(/Runners kept ready/).textContent
    expect(note('acme')).toBe(`Runners kept ready, and the most it may hold, on each host. ${NO_MINIMUM_IN_GROUP}`)
    expect(NO_MINIMUM_IN_GROUP).toBe('A minimum for one repository of a runner group is not possible: GitHub gives a runner of the group to a job of any of its repositories.')
    expect(note('octo')).toBe('Runners kept ready, and the most it may hold, on each host.')
  })
})
