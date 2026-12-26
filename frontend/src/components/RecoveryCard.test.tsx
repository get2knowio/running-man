import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import RecoveryCard from './RecoveryCard'
import Interruption from './Interruption'
import { snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { Snapshot } from '../../../shared/snapshot'

afterEach(cleanup)

const show = (value: Snapshot) => render(<WithState initial={value}><RecoveryCard /></WithState>)

describe('RecoveryCard', () => {
  it('is absent when there is nothing to say', () => {
    show(snapshot())
    expect(screen.queryByRole('heading', { name: 'Recovery' })).not.toBeInTheDocument()
  })

  it('lists what is not ours, with the manual command and no button', () => {
    show(snapshot({
      unrecognised: {
        containers: [{ runnerId: 'rnr_x', containerId: 'abc', command: 'docker rm -f abc' }],
        registrations: [{ name: 'rm-build-mac-zzzzzz', settingsUrl: 'https://github.com/o/r/settings/actions/runners' }],
      },
    }))
    expect(screen.getByRole('heading', { name: 'Not ours — not touched' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'rm-build-mac-zzzzzz' })).toHaveAttribute('href', 'https://github.com/o/r/settings/actions/runners')
    expect(screen.getByText('docker rm -f abc')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('tells what happened while contact was lost, and what a revocation left', () => {
    show(snapshot({
      contactEpisodes: [{
        lostAt: 0, restoredAt: 3_600_000, offlineMs: 3_600_000, cause: 'wake', causeSource: 'mac',
        reconciliation: { kept: 1, ended: 0, interrupted: 0, removed: 1, withdrawn: 0, cancelled: 0, left: 0 },
      }],
      lastRevocation: {
        at: 0, hostName: 'Old Mac', withdrawn: 1,
        outstanding: [{ runnerName: 'rm-a', githubStatus: 'busy with a job', settingsUrl: 'https://x.test' }],
        macSteps: ['running-man-worker cleanup'],
      },
    }))
    expect(screen.getByText(/the Mac reported it was asleep; kept 1, removed 1 leftover/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Revoked: Old Mac' })).toBeInTheDocument()
    expect(screen.getByText(/busy with a job/)).toBeInTheDocument()
    expect(screen.getByText('running-man-worker cleanup')).toBeInTheDocument()
  })
})

describe('Interruption', () => {
  it('links the run when it is known, and the runs page when it is not', () => {
    render(<Interruption interruption={{ interrupted: true, cause: 'mac_sleep', at: 1, run: { known: true, runId: 11, jobId: 22, url: 'https://x.test/11', conclusion: null } }} />)
    expect(screen.getByText('job interrupted')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Run 11' })).toHaveAttribute('href', 'https://x.test/11')
    expect(screen.getByText(/Re-running is done in GitHub/)).toBeInTheDocument()
    cleanup()
    render(<Interruption interruption={{ interrupted: false, cause: null, at: null, run: { known: false, runsUrl: 'https://x.test/actions' } }} />)
    expect(screen.getByText('job may have been interrupted')).toBeInTheDocument()
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://x.test/actions')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})
