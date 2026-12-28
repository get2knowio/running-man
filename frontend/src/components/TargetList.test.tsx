import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Snapshot, TargetView } from '../../../shared/snapshot'
import { targetText } from '../../../shared/targets'
import type { apiFetch } from '../api/client'
import { runnerView, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import RunnerList from './RunnerList'
import TargetList from './TargetList'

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

describe('the accounts served', () => {
  it('is one compact row per account: kind, repositories, runners, minimum and maximum, state', () => {
    show([target(), acme({ max: 4, waiting: 3 })])
    expect(screen.getByRole('heading', { name: 'Serving 3 repositories of 2 accounts' })).toBeInTheDocument()
    const [first, second] = rows().map((row) => row.querySelector('summary')!.textContent)
    expect(first).toBe('octorepositoryprivate-repoprimary1 idle · 0 busy1 / noneServing')
    expect(second).toBe('acmeorganization groupapi, web2 idle · 1 busy1 / 4Serving3 waiting')
    // Nothing is open, and nothing is said at length, while all is well.
    expect(rows().every((row) => !(row as HTMLDetailsElement).open)).toBe(true)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('is absent until a repository is connected', () => {
    const { container } = show([], { repo: null })
    expect(container).toBeEmptyDOMElement()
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
    expect(within(row).getByRole('link', { name: 'Change the primary repository' })).toHaveAttribute('href', '/settings')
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
      expect(row.querySelector('summary')!.textContent).toBe('patrepositorytoolsprimaryApp on acme0 idle · 0 busy1 / noneApp cannot see itneeds a look')
      expect(row.querySelector('summary .target-through')).toHaveAttribute('title', LINE)
      expect(within(row).getByRole('heading', { name: 'pat' })).toBeInTheDocument()
      expect(row.open).toBe(true)
      expect(within(row).getByRole('alert')).toHaveTextContent(LINE)
      expect(row).not.toHaveTextContent('Give the App access to it')
      expect(row).toHaveTextContent('An App installed on acme cannot be given access to a repository of pat.')
      expect(row).toHaveTextContent('add its repositories with Choose repositories, make one of them the primary repository in Settings, then untick pat/tools under Choose repositories.')
      expect(within(row).getByRole('button', { name: 'Choose repositories' })).toBeInTheDocument()
      expect(within(row).getByRole('link', { name: 'Change the primary repository' })).toHaveAttribute('href', '/settings')
    })

    it('once another repository is the primary one, the way out is to untick it: it is listed although its App cannot see it', async () => {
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
      expect(within(row).queryByRole('link', { name: 'Change the primary repository' })).toBeNull()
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
      expect(screen.getByRole('heading', { name: 'Serving 2 repositories of 1 account' })).toBeInTheDocument()
    })

    it('while it is still the primary one it cannot be unticked, and the dialog says where that is changed', async () => {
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
      expect(old.closest('label')).toHaveTextContent('primary: changed in Settings')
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

  it('takes three clicks: open, tick, save; what is served already is ticked, and the primary one is not removed here', async () => {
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
    expect(screen.getByRole('heading', { name: 'Serving 3 repositories of 2 accounts' })).toBeInTheDocument()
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

  it('is a column of the runners table once more than one is served', () => {
    list([target(), acme()])
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toContain('Serves')
    expect(screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[2]!.textContent)).toEqual(['acme (group)', 'octo/private-repo'])
  })

  it('is left out while only the one repository is served, as before', () => {
    list([target()], [runnerView({ target: { id: 'tgt_1', account: 'octo', kind: 'repository', repository: 'octo/private-repo' } })])
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).not.toContain('Serves')
  })
})
