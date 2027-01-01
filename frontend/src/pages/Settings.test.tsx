import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { apiFetch } from '../api/client'
import { capacityView, cloudView, hostView, installationsView, linuxHost, runnerView, snapshot, x64Offering } from '../test/fixtures'
import { WithState } from '../test/WithState'
import Settings from './Settings'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => { vi.mocked(apiFetch).mockReset() })
afterEach(cleanup)

async function show(repos: Array<{ id: number; fullName: string }>) {
  vi.mocked(apiFetch).mockImplementation(async (path) => (path === '/api/github/repos' ? repos : snapshot()))
  render(<WithState initial={snapshot()}><Settings /></WithState>)
  await screen.findByRole('option', { name: repos[0]!.fullName })
}

const save = () => fireEvent.click(screen.getByRole('button', { name: 'Use this repository' }))
const saved = (repoId: number) =>
  waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/github/repo', { method: 'PUT', body: JSON.stringify({ repoId }) }))

describe('Settings', () => {
  it('saves the repository it shows when the saved one is no longer accessible', async () => {
    await show([{ id: 2, fullName: 'octo/other' }])
    expect(screen.getByRole('combobox')).toHaveValue('2')
    expect(screen.queryByText('Saved.')).toBeNull()
    save()
    await saved(2)
    expect(await screen.findByText('Saved.')).toBeInTheDocument()
  })

  it('starts from the saved repository and saves another choice', async () => {
    await show([{ id: 2, fullName: 'octo/other' }, { id: 1, fullName: 'octo/private-repo' }])
    expect(screen.getByRole('combobox')).toHaveValue('1')
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '2' } })
    save()
    await saved(2)
  })

  it.each([
    ['a host is started', { hosts: [hostView({ capacity: capacityView({ enabled: true }) })] }, /Drain Build Mac first, then change this\. It is the same for every host\./],
    ['runners are still being removed', { runners: [runnerView()] }, /until every runner has been removed/i],
  ])('refuses changes while %s and says what to do', async (_name, overrides, text) => {
    vi.mocked(apiFetch).mockImplementation(async () => [{ id: 1, fullName: 'octo/private-repo' }])
    render(<WithState initial={snapshot(overrides)}><Settings /></WithState>)
    await screen.findByRole('option', { name: 'octo/private-repo' })
    expect(screen.getAllByText(text).length).toBeGreaterThan(0)
    for (const name of ['Use this repository', 'Save']) expect(screen.getByRole('button', { name })).toBeDisabled()
  })

  // 0.8.1: the repository the cloud switch is kept in belongs to one account and its App is installed on another, which cannot see it.
  describe('with the cloud switch kept in a repository its App cannot see, owned by another account than the App is on', () => {
    const stranded = {
      id: 'tgt_1', kind: 'repository' as const, account: 'pat', accountType: null, through: { account: 'acme', line: 'Reached through an App installed on acme, which cannot see it.' },
      appRef: 'app_1', primary: true, repositories: [{ id: 1, fullName: 'pat/tools', primary: true }], group: null, fallback: null, state: 'repo_unavailable' as const,
      label: 'App cannot see it', line: null, detail: null, attention: true, restorable: false, paused: false, min: 1, max: null, runners: { idle: 0, busy: 0, starting: 0 }, waiting: 0, rate: null, delayedUntil: null,
    }
    const served = {
      ...stranded, id: 'tgt_2', kind: 'organization' as const, account: 'acme', accountType: 'Organization' as const, through: null, primary: false,
      repositories: [{ id: 21, fullName: 'acme/api', primary: false }], state: 'serving' as const, label: 'Serving', attention: false,
    }
    const repos = [
      { id: 21, fullName: 'acme/api', installationId: 7, account: 'acme', served: true },
      { id: 22, fullName: 'acme/web', installationId: 7, account: 'acme' },
    ]

    it('says whose it is and through which account it is reached, never offers it, and after the change says what follows and what is to be set again', async () => {
      const before = snapshot({ repo: { id: 1, fullName: 'pat/tools' }, targets: [stranded, served] })
      const after = snapshot({ repo: { id: 21, fullName: 'acme/api' }, targets: [{ ...stranded, primary: false, repositories: [{ id: 1, fullName: 'pat/tools', primary: false }] }, { ...served, primary: true }] })
      vi.mocked(apiFetch).mockImplementation(async (path) => (path === '/api/github/repos' ? repos : after))
      render(<WithState initial={before}><Settings /></WithState>)
      await screen.findByRole('option', { name: 'acme/api' })
      const picker = screen.getByRole('heading', { name: 'Where the cloud switch is kept' }).closest('form')!
      expect(within(picker).getByRole('alert')).toHaveTextContent(
        'pat/tools, where the cloud switch is kept, belongs to pat and is reached through an App installed on acme, which cannot see it. Choose one of the repositories served below; then stop serving it on the dashboard.',
      )
      // Several are served: the choice is among those GitHub lists as served, so the one out of reach is not offered.
      expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['acme/api'])
      expect(within(picker).getByRole('button', { name: 'Use this repository' })).toBeEnabled()
      save()
      await saved(21)
      expect(await within(picker).findByText(/^Saved\./)).toHaveTextContent(
        'Saved. The cloud switch, the budgets and reported spend now act on acme/api; the budgets themselves are unchanged. The heartbeat is set for each repository: it is off for this one until you turn it on below. The switch variable in pat/tools is left as it is: Running Man no longer reads or changes it.',
      )
      // The switch is no longer kept in it: nothing more is said of it here.
      expect(within(picker).queryByText(/belongs to pat/)).toBeNull()
    })

    it('with nothing else served, offers what the App can reach and says that adding on the dashboard needs no drain', async () => {
      vi.mocked(apiFetch).mockImplementation(async (path) => (path === '/api/github/repos' ? repos.map(({ served: _served, ...repo }) => repo) : snapshot()))
      render(<WithState initial={snapshot({ repo: { id: 1, fullName: 'pat/tools' }, targets: [stranded] })}><Settings /></WithState>)
      await screen.findByRole('option', { name: 'acme/api' })
      const picker = screen.getByRole('heading', { name: 'Where the cloud switch is kept' }).closest('form')!
      expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['acme/api', 'acme/web'])
      expect(within(picker).getByRole('alert')).toHaveTextContent('Choose a repository of acme below, or add its repositories on the dashboard first, which needs no drain.')
    })
  })

  it('sets the runner image only: a label belongs to a host and is set on its card', async () => {
    await show([{ id: 1, fullName: 'octo/private-repo' }])
    // The runner settings have no label field. The one field that names a label is the heartbeat's own, in its own form.
    expect(within(screen.getByRole('heading', { name: 'Runner' }).closest('form')!).queryByLabelText(/label/i)).toBeNull()
    const heartbeat = screen.getByRole('form', { name: 'Availability heartbeat' })
    expect(screen.queryAllByLabelText(/label/i).filter((input) => !heartbeat.contains(input))).toEqual([])
    expect(screen.getByText(/Each host has its own label/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(/Runner image/), { target: { value: 'ghcr.io/octo/runner:2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/settings', { method: 'PUT', body: JSON.stringify({ runnerImage: 'ghcr.io/octo/runner:2' }) }))
  })

  it('says whether the runner image is the default of this release or one that was named', async () => {
    await show([{ id: 1, fullName: 'octo/private-repo' }])
    const form = screen.getByRole('heading', { name: 'Runner' }).closest('form')!
    // The fixture names an image of its own.
    expect(form).toHaveTextContent('You named this image, so it stays as it is. The default of this release is ghcr.io/get2knowio/running-man-runner:0.0.0: save that name to go back to it.')
    expect(form).not.toHaveTextContent('This is the default')
  })

  it('says of the default image that it changes with the server', async () => {
    vi.mocked(apiFetch).mockImplementation(async () => [{ id: 1, fullName: 'octo/private-repo' }])
    const image = 'ghcr.io/get2knowio/running-man-runner:0.0.0'
    render(<WithState initial={snapshot({ settings: { defaultDeploymentLabel: 'running-man-mac', runnerImage: image, defaultRunnerImage: image } })}><Settings /></WithState>)
    await screen.findByRole('option', { name: 'octo/private-repo' })
    const form = screen.getByRole('heading', { name: 'Runner' }).closest('form')!
    expect(screen.getByLabelText(/Runner image/)).toHaveValue(image)
    expect(form).toHaveTextContent('This is the default: the runner image of this release. It changes when the server is upgraded, and stays as it is once you name another.')
    expect(form).not.toHaveTextContent('You named this image')
  })

  it('refuses changes while any host is started, and names them all', async () => {
    vi.mocked(apiFetch).mockImplementation(async () => [{ id: 1, fullName: 'octo/private-repo' }])
    const started = { capacity: capacityView({ enabled: true }) }
    render(<WithState initial={snapshot({ hosts: [hostView(started), linuxHost({ offerings: [x64Offering(started)] }), hostView({ id: 'host_3', name: 'idle-one' })] })}><Settings /></WithState>)
    await screen.findByRole('option', { name: 'octo/private-repo' })
    expect(screen.getAllByText('Drain Build Mac, rack-01 first, then change this. It is the same for every host.').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('offers the availability heartbeat once a repository is connected, off, between the runner settings and the cloud destinations', async () => {
    await show([{ id: 1, fullName: 'octo/private-repo' }])
    const heartbeat = screen.getByRole('form', { name: 'Availability heartbeat' })
    expect(within(heartbeat).getByLabelText(/Dispatch the heartbeat workflow/)).not.toBeChecked()
    expect(within(heartbeat).getByRole('button', { name: 'Save heartbeat' })).toBeEnabled()
    expect(screen.getByRole('heading', { name: 'Runner' }).compareDocumentPosition(heartbeat) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByText(/The availability heartbeat is off unless you turn it on\./)).toBeInTheDocument()
  })

  it('does not offer the heartbeat before a repository is connected', async () => {
    vi.mocked(apiFetch).mockImplementation(async () => [{ id: 1, fullName: 'octo/private-repo' }])
    render(<WithState initial={snapshot({ repo: null })}><Settings /></WithState>)
    await screen.findByRole('option', { name: 'octo/private-repo' })
    expect(screen.queryByRole('form', { name: 'Availability heartbeat' })).toBeNull()
  })

  it('keeps one way to save the runner settings and one repository picker, whatever the new sections show', async () => {
    await show([{ id: 1, fullName: 'octo/private-repo' }])
    expect(screen.getAllByRole('combobox')).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Save' })).toHaveLength(1)
    // Re-creating the App is still offered, as the last resort.
    expect(screen.getByRole('link', { name: 'Add another GitHub App' })).toHaveAttribute('href', '/github-app/new?add=1')
    expect(screen.getByText('Installed on octo.')).toBeInTheDocument()
  })
})

// #302: the list of repositories is asked of GitHub and takes a moment; the field was an empty box until it came.
describe('Settings before the list of repositories has arrived', () => {
  it('names the stored repository in the field, which cannot be changed or saved yet, and then offers the list', async () => {
    let arrive!: (repos: Array<{ id: number; fullName: string }>) => void
    const list = new Promise<Array<{ id: number; fullName: string }>>((resolve) => { arrive = resolve })
    vi.mocked(apiFetch).mockImplementation(async (path) => (path === '/api/github/repos' ? list : snapshot()))
    render(<WithState initial={snapshot({ repo: { id: 1, fullName: 'octo/private-repo' } })}><Settings /></WithState>)
    const picker = screen.getByRole('combobox', { name: /Private repository/ })
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['octo/private-repo'])
    expect(picker).toHaveDisplayValue('octo/private-repo')
    expect(picker).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Use this repository' })).toBeDisabled()
    arrive([{ id: 2, fullName: 'octo/other' }, { id: 1, fullName: 'octo/private-repo' }])
    await screen.findByRole('option', { name: 'octo/other' })
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['octo/other', 'octo/private-repo'])
    expect(picker).toHaveDisplayValue('octo/private-repo')
    expect(picker).toBeEnabled()
  })
})

describe('Settings with the cloud sections', () => {
  const REPOS = [
    { id: 1, fullName: 'octo/private-repo', installationId: 7, account: 'octo' },
    { id: 20, fullName: 'alice/personal-private', installationId: 8, account: 'alice' },
  ]
  const answers = (overrides: Record<string, unknown> = {}) => (path: string) => {
    const table: Record<string, unknown> = { '/api/github/repos': REPOS, '/api/cloud': cloudView(), '/api/github/installations': installationsView(), ...overrides }
    return path in table ? table[path] : snapshot()
  }

  async function showAll(overrides: Record<string, unknown> = {}) {
    vi.mocked(apiFetch).mockImplementation(async (path) => answers(overrides)(path as string))
    render(<WithState initial={snapshot()}><Settings /></WithState>)
    await screen.findByRole('heading', { name: 'Cloud destinations' })
    await screen.findByRole('list', { name: 'Installations' })
  }

  it('shows installations, destinations, budgets and usage sources', async () => {
    await showAll()
    for (const name of ['GitHub App installations', 'Where the cloud switch is kept', 'Runner', 'Cloud destinations', 'The line in a workflow', 'Budgets', 'Usage sources']) {
      expect(screen.getByRole('heading', { name })).toBeInTheDocument()
    }
    expect(screen.getAllByRole('note', { name: 'Limits of the switch' })[0]).toHaveTextContent('not a security boundary')
    expect(screen.getAllByRole('button', { name: 'Save' })).toHaveLength(1)
  })

  // 014: the address of before still leads here, for a link somebody kept.
  it.each(['#switch-repository', '#primary-repository'])('opened from the dashboard\'s "Keep the switch elsewhere" (%s): the control is the heading that takes the focus', async (hash) => {
    vi.mocked(apiFetch).mockImplementation(async (path) => answers()(path as string))
    render(<WithState initial={snapshot()} at={`/settings${hash}`}><Settings /></WithState>)
    const heading = await screen.findByRole('heading', { name: 'Where the cloud switch is kept' })
    expect(heading).toHaveAttribute('id', 'switch-repository')
    await waitFor(() => expect(heading).toHaveFocus())
  })

  it('shows each repository under its account, and names the installation only when the choice is on another one', async () => {
    await showAll()
    const picker = screen.getByRole('combobox', { name: /Private repository/ })
    expect(within(picker).getByRole('group', { name: 'Account octo' })).toHaveTextContent('octo/private-repo')
    expect(within(picker).getByRole('group', { name: 'Account alice' })).toHaveTextContent('alice/personal-private')
    save()
    await saved(1)
    fireEvent.change(picker, { target: { value: '20' } })
    save()
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/github/repo', { method: 'PUT', body: JSON.stringify({ repoId: 20, installationId: 8 }) }))
  })

  it('when the switch of the repository being left is on, says what that means and changes only on a second, explicit choice', async () => {
    await showAll()
    const { ApiError } = await vi.importActual<typeof import('../api/client')>('../api/client')
    vi.mocked(apiFetch).mockImplementation(async (path, options) => {
      if (path === '/api/github/repo' && !String(options?.body).includes('leaveVariable')) throw new ApiError(409, 'cloud_switch_on', 'The switch is on.')
      return answers()(path as string)
    })
    fireEvent.change(screen.getByRole('combobox', { name: /Private repository/ }), { target: { value: '20' } })
    save()
    const warning = await screen.findByText(/The cloud switch of the repository you are leaving does not read "own runners"\./)
    expect(warning).toHaveClass('message-warning')
    expect(warning).toHaveTextContent('Running Man will no longer watch or change it')
    expect(screen.queryByText('Saved.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Change repository and leave the variable as it is' }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/github/repo', { method: 'PUT', body: JSON.stringify({ repoId: 20, installationId: 8, leaveVariable: true }) }))
    expect(await screen.findByText('Saved.')).toBeInTheDocument()
  })
})
