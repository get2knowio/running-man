import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { RunnerRecord as Record_, RunnerView } from '../../../shared/snapshot'
import { apiFetch } from '../api/client'
import { AppStateContext } from '../context/appStateStore'
import { runnerView, snapshot } from '../test/fixtures'
import RunnerRecord from './RunnerRecord'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => { vi.mocked(apiFetch).mockReset() })
afterEach(cleanup)

/** The record of an older runner, while another one is active. */
function show(older: Partial<RunnerView>) {
  const runner = runnerView({ id: 'rnr_old', state: 'finished', endedAt: 2, containerRemoved: true, registrationRetired: true, ...older })
  const record: Record_ = { runner, githubRunnerId: 1, verification: null, events: [] }
  vi.mocked(apiFetch).mockImplementation(async () => record)
  render(
    <MemoryRouter initialEntries={['/runners/rnr_old']}>
      <AppStateContext.Provider value={{ snapshot: snapshot({ runners: [runnerView()], recentRunners: [runner] }), connectionError: null, apply: () => {} }}>
        <Routes><Route path="/runners/:id" element={<RunnerRecord />} /></Routes>
      </AppStateContext.Provider>
    </MemoryRouter>
  )
  return screen.findByText(runner.name)
}

describe('RunnerRecord', () => {
  it('retries the cleanup of a runner that is no longer the latest', async () => {
    await show({ containerRemoved: false })
    expect(screen.getByRole('alert')).toHaveTextContent('container on its host')
    fireEvent.click(screen.getByRole('button', { name: 'Retry cleanup' }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/runners/rnr_old/cleanup', { method: 'POST' }))
  })

  it('says when the container was never confirmed gone', async () => {
    await show({ state: 'failed', containerRemoved: null })
    expect(screen.getByText(/has not confirmed that the container is gone/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry cleanup' })).toBeInTheDocument()
  })

  it('keeps the runner outcome apart from the job result', async () => {
    await show({ display: 'finished', outcome: 'finished_after_job', processExitCode: 0 })
    const value = (term: string) => screen.getByText(term, { selector: 'dt' }).nextElementSibling
    expect(value('Runner outcome')).toHaveTextContent('finished after a job')
    expect(value('Job result')).toHaveTextContent('unknown')
    cleanup()
    await show({ outcome: 'failed', display: 'failed', job: { known: true, runId: 11, jobId: 22, url: 'https://github.test/j', conclusion: 'success' } })
    expect(value('Runner outcome')).toHaveTextContent('failed')
    expect(value('Job result')).toHaveTextContent('run 11 · success')
    expect(screen.getByRole('link', { name: 'run 11' })).toHaveAttribute('href', 'https://github.test/j')
  })

  it('says that a job was interrupted, why, and where to run it again', async () => {
    const run = { known: true, runId: 11, jobId: 22, url: 'https://github.test/runs/11', conclusion: null } as const
    await show({ state: 'failed', display: 'failed', interruption: { interrupted: true, cause: 'mac_sleep', at: 2, run } })
    expect(screen.getByText('job interrupted')).toBeInTheDocument()
    expect(screen.getByText(/because the host was asleep/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Run 11' })).toHaveAttribute('href', 'https://github.test/runs/11')
    // It only links: nothing here runs a job again.
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['Light theme', 'Sign out'])
    expect(apiFetch).toHaveBeenCalledTimes(1)
  })

  it('does not claim more than is known about a job that could not be matched', async () => {
    const run = { known: false, runsUrl: 'https://github.test/actions' } as const
    await show({ state: 'failed', display: 'failed', interruption: { interrupted: false, cause: null, at: null, run } })
    expect(screen.getByText('job may have been interrupted')).toBeInTheDocument()
    expect(screen.queryByText('job interrupted')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /see the repository’s runs/ })).toHaveAttribute('href', 'https://github.test/actions')
  })

  it('says nothing of an interruption when there was none', async () => {
    await show({ interruption: null })
    expect(screen.queryByText(/interrupted/)).not.toBeInTheDocument()
  })

  it('does not call what an engine runner\'s launcher ended with an exit code, or a result (013)', async () => {
    await show({ offering: 'linux/arm64/sbx-sandbox', executionMethod: 'sbx-sandbox', processExitCode: 0 })
    expect(screen.queryByText('Runner exit code')).toBeNull()
    expect(screen.getByText('Launcher ended').nextElementSibling).toHaveTextContent('with 0 · not a result: the job’s result is what GitHub says below')
    cleanup()
    await show({ processExitCode: 0 })
    expect(screen.getByText('Runner exit code').nextElementSibling).toHaveTextContent('0')
    expect(screen.queryByText('Launcher ended')).toBeNull()
  })

  it('offers no retry when everything is gone', async () => {
    await show({})
    expect(screen.queryByRole('button', { name: 'Retry cleanup' })).not.toBeInTheDocument()
  })
})
