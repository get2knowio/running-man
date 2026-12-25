import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { apiFetch } from '../api/client'
import { capacityView, runnerView, snapshot } from '../test/fixtures'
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
    ['the pool is started', { capacity: capacityView({ enabled: true }) }, /drain the pool first/i],
    ['runners are still being removed', { runners: [runnerView()] }, /until every runner has been removed/i],
  ])('refuses changes while %s and says what to do', async (_name, overrides, text) => {
    vi.mocked(apiFetch).mockImplementation(async () => [{ id: 1, fullName: 'octo/private-repo' }])
    render(<WithState initial={snapshot(overrides)}><Settings /></WithState>)
    await screen.findByRole('option', { name: 'octo/private-repo' })
    expect(screen.getAllByText(text).length).toBeGreaterThan(0)
    for (const name of ['Use this repository', 'Save']) expect(screen.getByRole('button', { name })).toBeDisabled()
  })
})
