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
    for (const name of ['GitHub App installations', 'Primary repository', 'Runner', 'Cloud destinations', 'The line in a workflow', 'Budgets', 'Usage sources']) {
      expect(screen.getByRole('heading', { name })).toBeInTheDocument()
    }
    expect(screen.getAllByRole('note', { name: 'Limits of the switch' })[0]).toHaveTextContent('not a security boundary')
    expect(screen.getAllByRole('button', { name: 'Save' })).toHaveLength(1)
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
