import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import RecoveryCard from './RecoveryCard'
import Interruption from './Interruption'
import { hostView, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { HostView, Snapshot } from '../../../shared/snapshot'

afterEach(cleanup)

const show = (value: Snapshot, host?: HostView) => render(<WithState initial={value}><RecoveryCard host={host} /></WithState>)

describe('RecoveryCard for a host', () => {
  it('is absent when there is nothing to say', () => {
    show(snapshot(), hostView())
    expect(screen.queryByRole('heading', { name: 'Recovery' })).not.toBeInTheDocument()
  })

  it('lists what is not ours on this host, with the manual command and no button', () => {
    show(snapshot(), hostView({
      recovery: {
        contactEpisodes: [],
        unrecognised: {
          containers: [{ runnerId: 'rnr_x', containerId: 'abc', command: 'docker rm -f abc' }],
          registrations: [{ name: 'rm-build-mac-zzzzzz', settingsUrl: 'https://github.com/o/r/settings/actions/runners' }],
        },
      },
    }))
    expect(screen.getByRole('heading', { name: 'Not ours — not touched' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'rm-build-mac-zzzzzz' })).toHaveAttribute('href', 'https://github.com/o/r/settings/actions/runners')
    expect(screen.getByRole('list', { name: 'Unrecognised on Build Mac' })).toHaveTextContent('docker rm -f abc')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('tells what happened while contact with this host was lost, and what is being settled', () => {
    show(snapshot(), hostView({
      reconcile: { state: 'in_progress', reason: 'Reconciling with Build Mac.', since: 1 },
      recovery: {
        contactEpisodes: [{
          lostAt: 0, restoredAt: 3_600_000, offlineMs: 3_600_000, cause: 'wake', causeSource: 'mac',
          reconciliation: { kept: 1, ended: 0, interrupted: 0, removed: 1, withdrawn: 0, cancelled: 0, left: 0 },
        }],
        unrecognised: { containers: [], registrations: [] },
      },
    }))
    expect(screen.getByRole('status')).toHaveTextContent('Reconciling with Build Mac.')
    expect(screen.getByText(/the host reported it was asleep; kept 1, removed 1 leftover/)).toBeInTheDocument()
  })
})

describe('RecoveryCard for the last revocation', () => {
  it('is absent when nothing was revoked', () => {
    show(snapshot())
    expect(screen.queryByRole('heading')).toBeNull()
  })

  it('says what the revocation of a host left, and that no other host was touched', () => {
    show(snapshot({
      lastRevocation: {
        at: 0, hostName: 'Old Mac', withdrawn: 1,
        outstanding: [{ runnerName: 'rm-a', githubStatus: 'busy with a job', settingsUrl: 'https://x.test' }],
        hostSteps: ['running-man-worker cleanup'],
      },
    }))
    expect(screen.getByRole('heading', { name: 'Revoked: Old Mac' })).toBeInTheDocument()
    expect(screen.getByText(/1 registration\(s\) withdrawn/)).toHaveTextContent('No other host was touched.')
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
