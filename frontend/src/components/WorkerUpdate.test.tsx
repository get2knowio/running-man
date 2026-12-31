import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import HostList from './HostList'
import AvailabilityCard from './AvailabilityCard'
import { UpdateRunBanner } from './UpdateAll'
import { ownReason } from './cloudText'
import { capacityView, offeringView, hostView, linuxHost, NOW, runnerView, snapshot, updateView, workerView } from '../test/fixtures'
import AttentionStrip from './AttentionStrip'
import { WithState } from '../test/WithState'
import type { Snapshot, UpdatePlan } from '../../../shared/snapshot'

/** The browser's own `fetch`, answered here: what was asked is recorded, and each address has its answer. */
let asked: Array<{ method: string; path: string; body: unknown }> = []
let answers: Record<string, { status?: number; body: unknown }> = {}
beforeEach(() => {
  asked = []
  answers = {}
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    asked.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined })
    const answer = answers[`${method} ${path}`] ?? { status: 404, body: { error: 'not_found' } }
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const show = (value: Snapshot) => render(<WithState initial={value}><HostList /></WithState>)
const card = (name: string) => screen.getByRole('heading', { name, level: 2 }).closest('section') as HTMLElement
const row = (name: string) => card(name).querySelector('summary') as HTMLElement
const worker = (name: string) => within(card(name)).getByRole('group', { name: `Worker of ${name}` })
const behind = (overrides = {}) => workerView({ version: '0.5.0', match: false, relation: 'behind', ...overrides })
const BY_HAND = 'sudo -u svc-ci running-man-worker update --to 0.6.0'

describe('a host whose worker is the server’s version', () => {
  it('says nothing about updating: no chip, no button, no section', () => {
    show(snapshot({ hosts: [hostView()] }))
    expect(row('Build Mac').querySelector('.chip')).toBeNull()
    expect(within(card('Build Mac')).queryByRole('group', { name: /Worker of/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Update/ })).toBeNull()
  })
})

describe('how loudly a difference of version is said (one statement, not a chip and a warning box)', () => {
  const opened = (host: ReturnType<typeof linuxHost>, server: string) => show({ ...snapshot({ hosts: [host] }), versions: { ...snapshot().versions, server } })

  it.each([
    ['a patch behind', '0.12.0', '0.12.1'],
    ['a minor release behind', '0.11.2', '0.12.1'],
  ])('%s: the chip, one plain line and the Update control; no warning box anywhere in the host', (_name, version, server) => {
    opened(linuxHost({ worker: workerView({ version, match: false, relation: 'behind' }) }), server)
    expect(row('rack-01').querySelector('.host-worker')).toHaveTextContent(`worker ${version} behind`)
    expect(worker('rack-01').querySelector('.worker-line')).toHaveTextContent(`${version}behinda different version from this server, which is ${server}`)
    expect(within(worker('rack-01')).getByRole('button', { name: `Update to ${server}`, hidden: true })).toBeInTheDocument()
    expect(card('rack-01').querySelector('.message-warning')).toBeNull()
    expect(within(card('rack-01')).queryByRole('alert')).toBeNull()
  })

  it('a worker this server does not support keeps its warning', () => {
    opened(linuxHost({ worker: workerView({ version: '0.3.0', match: false, supported: false, relation: 'behind' }) }), '0.12.1')
    expect(row('rack-01').querySelector('.host-worker')).toHaveTextContent('worker 0.3.0 too old')
    const warning = worker('rack-01').querySelector('.message-warning')
    expect(warning).toHaveTextContent('This worker is too old to be given anything to start. Update it to the server’s version.')
  })
})

describe('a host that is behind', () => {
  it('has a chip in its row, and an Update button that asks before it does anything', async () => {
    const after = snapshot({ hosts: [linuxHost({ worker: behind({ update: updateView() }) })] })
    answers['POST /api/hosts/host_2/update'] = { status: 202, body: { updateId: 'upd_1', targetVersion: '0.6.0', state: 'requested', snapshot: after } }
    show(snapshot({ hosts: [linuxHost({ worker: behind() })] }))
    expect(row('rack-01').querySelector('.host-worker')).toHaveTextContent('worker 0.5.0 behind')
    expect(worker('rack-01')).toHaveTextContent('0.5.0behinda different version from this server, which is 0.6.0 · installed by the setup command')

    fireEvent.click(within(worker('rack-01')).getByRole('button', { name: 'Update to 0.6.0' }))
    expect(asked).toEqual([])
    const dialog = screen.getByRole('alertdialog', { name: 'Update rack-01 to 0.6.0?' })
    expect(dialog).toHaveTextContent('The worker fetches it from the project\'s GitHub release and restarts.')
    // No runner on it: one way to do it.
    expect(within(dialog).queryByRole('button', { name: 'Update when idle' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(asked).toEqual([])

    fireEvent.click(within(worker('rack-01')).getByRole('button', { name: 'Update to 0.6.0' }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Update to 0.6.0' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    // What is sent names no version, no checksum and no address: the server decides all three.
    expect(asked).toEqual([{ method: 'POST', path: '/api/hosts/host_2/update', body: { confirm: true, hold: true } }])
    expect(within(worker('rack-01')).getByRole('status', { name: 'Update of rack-01' })).toHaveTextContent('Asked. The worker is told of it at its next contact.')
    expect(row('rack-01').querySelector('.host-attention')).toHaveTextContent('update asked')
    // In the row the attention column says it; opened, the chip beside the version does.
    expect(row('rack-01').querySelector('.chip')).toBeNull()
    expect(worker('rack-01').querySelector('.chip')).toHaveTextContent('updating')
  })

  it('with runners up, the confirmation names the host, says it will be drained and resumed and that no job is ended; waiting for idle is the other way', async () => {
    const runners = [runnerView({ id: 'r1', hostId: 'host_2', state: 'busy' }), runnerView({ id: 'r2', name: 'rm-2', hostId: 'host_2', state: 'waiting' })]
    answers['POST /api/hosts/host_2/update'] = { status: 202, body: { snapshot: snapshot({ hosts: [linuxHost({ worker: behind() })], runners }) } }
    show(snapshot({ hosts: [linuxHost({ worker: behind() })], runners }))
    fireEvent.click(within(worker('rack-01')).getByRole('button', { name: 'Update to 0.6.0' }))
    const dialog = screen.getByRole('alertdialog')
    expect(dialog).toHaveTextContent('rack-01 has 2 runners, 1 with a job. It will be drained for the update and resumed afterwards: once the new version is fetched and verified, nothing new starts on rack-01, its idle runners are withdrawn, and the job in progress finishes first, however long it takes. No job is ended. Then it switches, and it is served again exactly as you have it now. You can cancel until it switches.')
    expect(dialog).toHaveTextContent('Your own Drain, Resume and target are not touched.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update when idle' }))
    await waitFor(() => expect(asked).toHaveLength(1))
    expect(asked[0]!.body).toEqual({ confirm: true })
    fireEvent.click(within(worker('rack-01')).getByRole('button', { name: 'Update to 0.6.0' }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Drain, update and resume' }))
    await waitFor(() => expect(asked).toHaveLength(2))
    expect(asked[1]!.body).toEqual({ confirm: true, hold: true })
  })

  it('that is not in contact cannot be asked, and says why', () => {
    show(snapshot({ hosts: [linuxHost({ worker: behind(), inContact: false })] }))
    expect(within(worker('rack-01')).getByRole('button', { name: 'Update to 0.6.0' })).toBeDisabled()
    expect(worker('rack-01')).toHaveTextContent('This host is not in contact. It can be updated when its worker is running.')
  })

  it('a refusal by the server is shown as it was said', async () => {
    answers['POST /api/hosts/host_2/update'] = { status: 409, body: { error: 'update_in_progress', message: 'An update of this host is already under way.' } }
    show(snapshot({ hosts: [linuxHost({ worker: behind() })] }))
    fireEvent.click(within(worker('rack-01')).getByRole('button', { name: 'Update to 0.6.0' }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Update to 0.6.0' }))
    expect(await within(worker('rack-01')).findByRole('alert')).toHaveTextContent('An update of this host is already under way.')
  })
})

describe('a worker that cannot be updated from here', () => {
  it('too old: says so, with the one line to run on the machine, and no button', () => {
    const line = 'curl -fsSLO https://github.com/get2knowio/running-man/releases/download/v0.6.0/install.sh && sh install.sh'
    show(snapshot({ hosts: [linuxHost({ worker: behind({ install: null, selfUpdate: { able: false, reason: 'worker_too_old', message: 'This worker is too old to be updated from here: a worker before 0.8.0 has no update command. Run the setup command once on the machine; it keeps the pairing.', byHand: line } }) })] }))
    const note = within(worker('rack-01')).getByRole('note', { name: 'Updating rack-01' })
    expect(note).toHaveTextContent('This worker is too old to be updated from here')
    expect(within(note).getByLabelText('Command to update rack-01')).toHaveTextContent(line)
    expect(within(note).getByRole('button', { name: 'Copy' })).toBeInTheDocument()
    expect(within(worker('rack-01')).queryByRole('button', { name: /Update to/ })).toBeNull()
    expect(row('rack-01').querySelector('.chip')).toHaveTextContent('behind')
  })

  it('a built-in host has a sentence and no command', () => {
    show(snapshot({ hosts: [linuxHost({ kind: 'built_in', worker: behind({ selfUpdate: { able: false, reason: 'built_in', message: "This host is part of the server's own deployment and moves with it.", byHand: null } }) })] }))
    expect(within(worker('rack-01')).getByRole('note')).toHaveTextContent('moves with it')
    expect(worker('rack-01').querySelector('pre')).toBeNull()
    // It is not counted among those "update all" is offered for.
    expect(screen.queryByRole('button', { name: /Update all/ })).toBeNull()
  })
})

describe('an update under way', () => {
  const shown = (update: Parameters<typeof updateView>[0], rest: Partial<Snapshot> = {}) =>
    show(snapshot({ hosts: [linuxHost({ worker: behind({ update: updateView(update) }) })], ...rest }))
  const status = () => within(worker('rack-01')).getByRole('status', { name: 'Update of rack-01' })

  it.each([
    [{ state: 'preparing', phase: 'fetching' } as const, 'fetching', "Fetching 0.6.0: the worker downloads it from the project's GitHub release. This server sends it no program."],
    [{ state: 'preparing', phase: 'verifying' } as const, 'verifying', "Verifying 0.6.0: the worker checks what it fetched against the release's published checksums and against the checksum this server was built with."],
    [{ state: 'waiting', runners: 0 } as const, 'ready to update', '0.6.0 is fetched and verified. The worker installs it at its next contact.'],
    [{ state: 'applying', phase: 'installing', canCancel: false } as const, 'installing', 'Installing 0.6.0.'],
    [{ state: 'applying', phase: 'restarting', canCancel: false } as const, 'restarting', 'Restarting on 0.6.0.'],
  ])('says each step in the row and in full: %o', (update, word, sentence) => {
    shown(update)
    expect(row('rack-01').querySelector('.host-attention')).toHaveTextContent(word)
    expect(status()).toHaveTextContent(sentence)
    expect(status()).toHaveTextContent('0.5.0 → 0.6.0 · asked by alice')
    // While it is under way it cannot be asked again.
    expect(within(worker('rack-01')).queryByRole('button', { name: /Update to/ })).toBeNull()
    expect(within(status()).queryByRole('button', { name: 'Cancel the update' }) !== null).toBe(update.state !== 'applying')
  })

  it('waiting for runners: how many, which have a job, and the offer to drain first', async () => {
    answers['POST /api/hosts/host_2/update/hold'] = { body: snapshot({ hosts: [linuxHost({ worker: behind({ update: updateView({ state: 'waiting', runners: 2, hold: true, canHold: false, draining: { since: NOW - 60_000 }, waitingFor: [{ runnerName: 'rm-7', jobUrl: null }] }) }) })] }) }
    shown({ state: 'waiting', runners: 2, canHold: true, waitingFor: [{ runnerName: 'rm-7', jobUrl: 'https://github.com/o/r/actions/runs/1/job/2' }] })
    expect(row('rack-01').querySelector('.host-attention')).toHaveTextContent('waits for 2 runners')
    expect(status()).toHaveTextContent('Waiting for 2 runners to finish. 0.6.0 is fetched and verified, and this host goes on serving until it has no runner.')
    expect(within(status()).getByRole('link', { name: 'open it on GitHub' })).toHaveAttribute('href', 'https://github.com/o/r/actions/runs/1/job/2')
    fireEvent.click(within(status()).getByRole('button', { name: 'Drain, then update' }))
    await waitFor(() => expect(status()).toHaveTextContent('Draining for an update to 0.6.0 — waiting for 1 job, for 1 min'))
    expect(status()).toHaveTextContent('Nothing new is started on this host and a job in progress is left to finish, however long it takes.')
    expect(asked).toEqual([{ method: 'POST', path: '/api/hosts/host_2/update/hold', body: undefined }])
    expect(within(status()).queryByRole('button', { name: 'Drain, then update' })).toBeNull()
  })

  describe('drained for the update (issue #119)', () => {
    const MIN = 60_000
    const job = { runnerName: 'rm-7', jobUrl: 'https://github.com/o/r/actions/runs/1/job/2' }
    const draining = (minutes: number, extra: Parameters<typeof updateView>[0] = {}): Parameters<typeof updateView>[0] =>
      ({ state: 'waiting', hold: true, runners: 1, waitingFor: [job], draining: { since: NOW - minutes * MIN }, ...extra })

    it('says what it is, what it waits for and for how long, counted from the server’s clock; and that it is not the operator’s Drain', () => {
      shown(draining(37))
      expect(row('rack-01').querySelector('.host-attention')).toHaveTextContent('draining: 1 job left')
      expect(row('rack-01').querySelector('.host-attention')).toHaveClass('host-attention-info')
      expect(status()).toHaveTextContent('Draining for an update to 0.6.0 — waiting for 1 job, for 37 min (since ')
      expect(status()).toHaveTextContent('This is not your Drain: Resume, the target and what you asked for are untouched, and the host is served again as before afterwards.')
      expect(within(status()).getByRole('link', { name: 'open it on GitHub' })).toHaveAttribute('href', job.jobUrl)
      expect(status()).toHaveClass('message-info')
      // No time limit is stated, because there is none; the way out is one button.
      expect(within(status()).getByRole('button', { name: 'Cancel the update and resume now' })).toBeEnabled()
      expect(within(status()).queryByRole('button', { name: 'Drain, then update' })).toBeNull()
    })

    it.each([
      [{ runners: 2, waitingFor: [job, { runnerName: 'rm-8', jobUrl: null }] }, 'draining: 2 jobs left', 'waiting for 2 jobs, for 5 min'],
      [{ runners: 2, waitingFor: [] }, 'draining for update', 'withdrawing 2 runners, for 5 min'],
      [{ runners: 0, waitingFor: [] }, 'draining for update', 'no runner left, for 5 min'],
    ])('what it waits for: %o', (extra, word, sentence) => {
      shown(draining(5, extra))
      expect(row('rack-01').querySelector('.host-attention')).toHaveTextContent(word)
      expect(status()).toHaveTextContent(sentence)
    })

    it('cancelling asks the server once and shows what it answers', async () => {
      answers['POST /api/hosts/host_2/update/cancel'] = { body: snapshot({ hosts: [linuxHost({ worker: behind({ update: updateView({ state: 'cancelled', canCancel: false, canDismiss: true }) }) })] }) }
      shown(draining(5))
      fireEvent.click(within(status()).getByRole('button', { name: 'Cancel the update and resume now' }))
      await waitFor(() => expect(status()).toHaveTextContent('The update was cancelled. Nothing was installed.'))
      expect(asked).toEqual([{ method: 'POST', path: '/api/hosts/host_2/update/cancel', body: undefined }])
    })

    it('contact lost while drained: said as a warning with when it ends by itself, and it can be cancelled now', () => {
      show(snapshot({ hosts: [linuxHost({ inContact: false, worker: behind({ update: updateView(draining(20, { contactLost: { since: NOW - 6 * MIN, cancelAt: NOW + 9 * MIN } })) }) })] }))
      expect(row('rack-01').querySelector('.host-attention')).toHaveTextContent('update: contact lost')
      expect(status()).toHaveClass('message-warning')
      expect(status()).toHaveTextContent('Draining for an update to 0.6.0 — waiting for 1 job, for 20 min')
      expect(status()).toHaveTextContent('This host has not been in contact since ')
      expect(status()).toHaveTextContent('If it stays away, the update is cancelled at ')
      expect(status()).toHaveTextContent('and the host is served as before when it returns.')
      expect(within(status()).getByRole('button', { name: 'Cancel the update and resume now' })).toBeEnabled()
    })

    it('staged and waiting its turn behind another host: it goes on serving, and says whom it waits for', () => {
      shown({ state: 'waiting', hold: true, runners: 2, turn: { hostId: 'host_1', name: 'Build Mac', restoring: false } })
      expect(row('rack-01').querySelector('.host-attention')).toHaveTextContent('update waits its turn')
      expect(status()).toHaveTextContent('0.6.0 is fetched and verified. This host goes on serving until Build Mac is back from its update: two hosts are never drained for an update at once.')
      expect(within(status()).queryByRole('button', { name: /Go on/ })).toBeNull()
    })

    it('the host before it is back and has no runner yet: an operator may say to go on', async () => {
      answers['POST /api/hosts/host_1/update/go-on'] = { body: snapshot({ hosts: [linuxHost({ worker: behind({ update: updateView(draining(0, { waitingFor: [], runners: 2 })) }) })] }) }
      shown({ state: 'waiting', hold: true, runners: 2, turn: { hostId: 'host_1', name: 'Build Mac', restoring: true } })
      expect(status()).toHaveTextContent('This host goes on serving until Build Mac has a runner again after its update')
      fireEvent.click(within(status()).getByRole('button', { name: 'Go on without waiting for Build Mac' }))
      await waitFor(() => expect(status()).toHaveTextContent('Draining for an update to 0.6.0 — withdrawing 2 runners'))
      expect(asked).toEqual([{ method: 'POST', path: '/api/hosts/host_1/update/go-on', body: undefined }])
    })

    it('updated and resuming: said in green, with the way to stop waiting for its runners', async () => {
      const done = { state: 'done', canCancel: false, canDismiss: true } as const
      answers['POST /api/hosts/host_2/update/go-on'] = { body: snapshot({ hosts: [linuxHost({ worker: workerView({ update: updateView(done) }) })] }) }
      show(snapshot({ hosts: [linuxHost({ worker: workerView({ update: updateView({ ...done, restoring: true, canGoOn: true }) }) })] }))
      expect(status()).toHaveClass('message-success')
      expect(status()).toHaveTextContent('Updated from 0.5.0 to 0.6.0. The drain for the update is over, and its runners are being started again as you had asked for them.')
      fireEvent.click(within(status()).getByRole('button', { name: 'Go on without waiting for its runners' }))
      await waitFor(() => expect(within(status()).queryByRole('button', { name: /Go on/ })).toBeNull())
      expect(status()).toHaveTextContent('Updated from 0.5.0 to 0.6.0.')
      expect(asked).toEqual([{ method: 'POST', path: '/api/hosts/host_2/update/go-on', body: undefined }])
    })

    it('cancelled because contact was lost: said as it was, with nothing installed, until it is dismissed', () => {
      shown({ state: 'cancelled', code: 'contact_lost', canCancel: false, canDismiss: true, message: 'The host stayed out of contact for 15 minutes while its update waited, so the update was cancelled and the host is no longer held for it. Nothing was installed.' })
      expect(status()).toHaveClass('message-warning')
      expect(status()).toHaveTextContent('so the update was cancelled and the host is no longer held for it. Nothing was installed.')
      expect(within(status()).getByRole('button', { name: 'Dismiss' })).toBeInTheDocument()
    })

    it('started on the machine itself: says so in place of an operator’s name', () => {
      shown(draining(5, { origin: 'host', requestedBy: "the host's own command" }))
      expect(status()).toHaveTextContent('0.5.0 → 0.6.0 · asked on the machine itself (update --drain)')
      expect(status()).not.toHaveTextContent('asked by')
    })

    it('the home page’s strip says it only when the server says it needs a look', () => {
      const { rerender } = render(<AttentionStrip entries={[]} />)
      expect(screen.getByRole('status')).toHaveTextContent('Nothing needs a look.')
      rerender(<AttentionStrip entries={[{ kind: 'host', ref: 'host_2', name: 'rack-01', line: 'draining for an update to 0.6.0 for 45 min, waiting for 1 job' }]} />)
      expect(screen.getByRole('status', { name: 'What needs a look' })).toHaveTextContent('1 thing needs a lookrack-01: draining for an update to 0.6.0 for 45 min, waiting for 1 job')
      expect(screen.getByRole('link', { name: 'rack-01' })).toHaveAttribute('href', expect.stringContaining('host_2'))
    })
  })

  it('one runner is said in the singular', () => {
    shown({ state: 'waiting', runners: 1, hold: true })
    expect(row('rack-01').querySelector('.host-attention')).toHaveTextContent('waits for 1 runner')
  })

  it('can be cancelled before it switches', async () => {
    answers['POST /api/hosts/host_2/update/cancel'] = { body: snapshot({ hosts: [linuxHost({ worker: behind({ update: updateView({ state: 'cancelled', canCancel: false, canDismiss: true }) }) })] }) }
    shown({ state: 'requested' })
    fireEvent.click(within(status()).getByRole('button', { name: 'Cancel the update' }))
    await waitFor(() => expect(status()).toHaveTextContent('The update was cancelled. Nothing was installed.'))
    // Ended, it can be asked again.
    expect(within(worker('rack-01')).getByRole('button', { name: 'Update to 0.6.0' })).toBeEnabled()
  })
})

describe('how an update ended', () => {
  it('a worker that did not come back: said in red, with what to look at, and a way to stop waiting', async () => {
    answers['POST /api/hosts/host_2/update/dismiss'] = { body: snapshot({ hosts: [linuxHost({ worker: behind() })] }) }
    show(snapshot({ hosts: [linuxHost({ worker: behind({ update: updateView({ state: 'not_returned', canCancel: false, canDismiss: true, message: 'The host was told to switch to 0.6.0 and did not come back within 15 minutes.', advice: 'On the machine: `sudo -u svc-ci running-man-worker update status` says which version runs.' }) }) })] }))
    const status = within(worker('rack-01')).getByRole('status')
    expect(status).toHaveClass('message-error')
    expect(status).toHaveTextContent('did not come back within 15 minutes')
    expect(status).toHaveTextContent('On the machine: sudo -u svc-ci running-man-worker update status says which version runs.')
    expect(status.querySelector('code')).toHaveTextContent('sudo -u svc-ci running-man-worker update status')
    expect(row('rack-01').querySelector('.host-attention')).toHaveClass('host-attention-danger')
    expect(row('rack-01').querySelector('.host-attention')).toHaveTextContent('did not come back')
    expect(worker('rack-01').querySelector('.chip')).toHaveTextContent('no return')
    fireEvent.click(within(status).getByRole('button', { name: 'Stop waiting for it' }))
    await waitFor(() => expect(within(worker('rack-01')).queryByRole('status')).toBeNull())
  })

  it('failed: the reason, and it can be asked again', () => {
    show(snapshot({ hosts: [linuxHost({ worker: behind({ update: updateView({ state: 'failed', code: 'server_checksum_mismatch', canCancel: false, canDismiss: true, message: 'What the worker fetched is not the one this server was built with. Nothing was installed.' }) }) })] }))
    expect(within(worker('rack-01')).getByRole('status')).toHaveTextContent('not the one this server was built with. Nothing was installed.')
    expect(row('rack-01').querySelector('.host-attention')).toHaveTextContent('update failed')
    expect(within(worker('rack-01')).getByRole('button', { name: 'Update to 0.6.0' })).toBeEnabled()
    expect(within(worker('rack-01')).getByRole('button', { name: 'Dismiss' })).toBeInTheDocument()
  })

  it('done: said once in green on a host that now matches, until it is dismissed', () => {
    show(snapshot({ hosts: [linuxHost({ worker: workerView({ update: updateView({ state: 'done', canCancel: false, canDismiss: true }) }) })] }))
    const status = within(worker('rack-01')).getByRole('status')
    expect(status).toHaveClass('message-success')
    expect(status).toHaveTextContent('Updated from 0.5.0 to 0.6.0.')
    expect(row('rack-01').querySelector('.host-attention')).toBeEmptyDOMElement()
    expect(within(worker('rack-01')).queryByRole('button', { name: /Update to/ })).toBeNull()
  })
})

describe('a host ahead of the server', () => {
  it('is taken back only as such', async () => {
    answers['POST /api/hosts/host_2/update'] = { status: 202, body: { snapshot: snapshot() } }
    show(snapshot({ hosts: [linuxHost({ worker: workerView({ version: '0.7.0', match: false, relation: 'ahead' }) })] }))
    expect(row('rack-01').querySelector('.chip')).toHaveTextContent('ahead')
    expect(screen.queryByRole('button', { name: /Update all/ })).toBeNull()
    fireEvent.click(within(worker('rack-01')).getByRole('button', { name: 'Take back to 0.6.0' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Take rack-01 back to 0.6.0?' })
    expect(dialog).toHaveTextContent('an older version')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take back to 0.6.0' }))
    await waitFor(() => expect(asked).toHaveLength(1))
    expect(asked[0]!.body).toEqual({ confirm: true, hold: true, downgrade: true })
  })
})

describe('update all that are behind', () => {
  const plan: UpdatePlan = {
    targetVersion: '0.6.0',
    order: [{ hostId: 'host_2', name: 'rack-01', fromVersion: '0.5.0', busy: 0 }, { hostId: 'host_1', name: 'Build Mac', fromVersion: '0.5.0', busy: 1 }],
    skipped: [{ hostId: 'host_3', name: 'old-box', reason: 'not_from_dashboard', message: 'This worker can update itself but does not take the instruction from the dashboard yet.', byHand: BY_HAND }],
  }
  const two = () => [hostView({ worker: behind() }), linuxHost({ worker: behind() })]

  it('is offered only when a host is behind, and shows what it would do before it does it', async () => {
    answers['GET /api/updates/plan'] = { body: plan }
    answers['POST /api/updates'] = { status: 202, body: { runId: 'run_1', snapshot: snapshot({ hosts: two(), updateRun: { id: 'run_1', targetVersion: '0.6.0', state: 'running', requestedBy: 'alice', requestedAt: 1, finishedAt: null, current: { hostId: 'host_2', name: 'rack-01', restoring: false, waitsFor: 'the new version to be fetched and verified', canGoOn: false }, done: [], pending: [{ hostId: 'host_1', name: 'Build Mac' }], skipped: [], stoppedBy: null } }) } }
    show(snapshot({ hosts: two() }))
    fireEvent.click(screen.getByRole('button', { name: 'Update all that are behind (2)' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Update 2 hosts to 0.6.0?' })
    expect(asked).toEqual([{ method: 'GET', path: '/api/updates/plan', body: undefined }])
    expect(dialog).toHaveTextContent('One at a time, in this order: rack-01, Build Mac. Each is drained for its update and resumed afterwards')
    expect(dialog).toHaveTextContent('The next begins only when the one before is back on 0.6.0 and has a runner again, so two hosts are never drained at once.')
    expect(within(dialog).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'rack-01 0.5.0 → 0.6.0 · no job now',
      'Build Mac 0.5.0 → 0.6.0 · 1 with a job: waits for it',
      expect.stringContaining('old-box'),
    ])
    expect(within(dialog).getByLabelText('Command to update old-box')).toHaveTextContent(BY_HAND)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update 2 hosts' }))
    const banner = await screen.findByRole('status', { name: 'Update of all hosts' })
    expect(asked[1]).toEqual({ method: 'POST', path: '/api/updates', body: { confirm: true } })
    expect(banner).toHaveTextContent('Updating hosts to 0.6.0, one at a time: 0 of 2 done, now rack-01 — waiting for the new version to be fetched and verified, then Build Mac.')
    // Nothing to go on from while its own update is under way.
    expect(within(banner).queryByRole('button', { name: /Go on/ })).toBeNull()
    // While it runs it is not offered again, and a single host is not asked beside it.
    expect(screen.queryByRole('button', { name: /Update all/ })).toBeNull()
    expect(within(worker('Build Mac')).getByRole('button', { name: 'Update to 0.6.0' })).toBeDisabled()
    expect(within(banner).getByRole('button', { name: 'Cancel the update of all hosts' })).toBeInTheDocument()
  })

  it('with nothing it may start, says so and offers only to close', async () => {
    answers['GET /api/updates/plan'] = { body: { ...plan, order: [] } }
    show(snapshot({ hosts: two() }))
    fireEvent.click(screen.getByRole('button', { name: /Update all/ }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Nothing can be updated from here' })
    expect(within(dialog).queryByRole('button', { name: /^Update/ })).toBeNull()
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument()
  })

  it('a run that stopped names the host and why, and what was left', () => {
    show(snapshot({ hosts: two(), updateRun: { id: 'run_1', targetVersion: '0.6.0', state: 'stopped', requestedBy: 'alice', requestedAt: 1, finishedAt: 2, current: null, done: [{ hostId: 'host_2', name: 'rack-01' }], pending: [], skipped: [{ hostId: 'host_1', name: 'Build Mac', reason: 'run_stopped', message: 'The update of all hosts stopped before this one.' }], stoppedBy: { hostId: 'host_3', name: 'old-box', message: 'The worker could not download the release.' } } }))
    const banner = screen.getByRole('status', { name: 'Update of all hosts' })
    expect(banner).toHaveClass('message-error')
    expect(banner).toHaveTextContent('The update of all hosts stopped at old-box. The worker could not download the release. Updated before it: rack-01. The hosts after it were left as they are; you can start it again.')
    expect(banner).toHaveTextContent('Build Mac: The update of all hosts stopped before this one.')
    expect(within(banner).queryByRole('button')).toBeNull()
    // Stopped, another can be begun.
    expect(screen.getByRole('button', { name: /Update all/ })).toBeInTheDocument()
  })
})

describe('what the review of the update found (issue #119)', () => {
  const status = () => within(worker('rack-01')).getByRole('status', { name: 'Update of rack-01' })
  const withUpdate = (update: Parameters<typeof updateView>[0], host: Parameters<typeof linuxHost>[0] = {}) =>
    show(snapshot({ hosts: [linuxHost({ worker: behind({ update: updateView(update) }), ...host })] }))
  const run = (overrides: Partial<NonNullable<Snapshot['updateRun']>>): NonNullable<Snapshot['updateRun']> => ({
    id: 'run_1', targetVersion: '0.6.0', state: 'running', requestedBy: 'alice', requestedAt: 1, finishedAt: null, current: null, done: [], pending: [], skipped: [], stoppedBy: null, ...overrides,
  })

  it('a run that waits on a host says what it waits for and offers to go on, and going on is asked of that host', async () => {
    answers['POST /api/hosts/host_2/update/go-on'] = { body: snapshot({ hosts: [linuxHost()], updateRun: run({ current: { hostId: 'host_1', name: 'Build Mac', restoring: false, waitsFor: 'its next contact with this server', canGoOn: false } }) }) }
    show(snapshot({ hosts: [linuxHost()], updateRun: run({ current: { hostId: 'host_2', name: 'rack-01', restoring: true, waitsFor: 'it to have a runner again (its update ended: cancelled)', canGoOn: true }, pending: [{ hostId: 'host_1', name: 'Build Mac' }] }) }))
    const banner = screen.getByRole('status', { name: 'Update of all hosts' })
    expect(banner).toHaveTextContent('0 of 2 done, now rack-01 — waiting for it to have a runner again (its update ended: cancelled), then Build Mac.')
    fireEvent.click(within(banner).getByRole('button', { name: 'Go on without waiting for rack-01' }))
    await waitFor(() => expect(screen.getByRole('status', { name: 'Update of all hosts' })).toHaveTextContent('now Build Mac — waiting for its next contact with this server'))
    expect(asked).toEqual([{ method: 'POST', path: '/api/hosts/host_2/update/go-on', body: undefined }])
  })

  it('a run that stopped because its host went out of contact says so, and that it can be started again', () => {
    render(<WithState initial={snapshot({})}><UpdateRunBanner run={run({ state: 'stopped', finishedAt: 2, stoppedBy: { hostId: 'host_2', name: 'rack-01', message: 'Contact with this host was lost while it was drained for the update, and it stayed out of contact for 15 minutes.' } })} /></WithState>)
    expect(screen.getByRole('status', { name: 'Update of all hosts' })).toHaveTextContent('stopped at rack-01. Contact with this host was lost while it was drained for the update, and it stayed out of contact for 15 minutes. None was updated before it. The hosts after it were left as they are; you can start it again.')
  })

  it('a kind held for an update reads “updating”, with the server’s sentence and no second warning that repeats it', () => {
    const sentence = "Draining for an update of this host's worker to 0.6.0 — no runner is left here. Nothing new is started here until the update is over. Your target of 1 is kept and is served again afterwards."
    const capacity = capacityView({ status: 'updating', sentence, hold: { reason: 'Draining for an update of this host’s worker to 0.6.0: nothing new starts here.', code: 'updating', update: { phase: 'draining', targetVersion: '0.6.0' } } })
    show(snapshot({ hosts: [linuxHost({ worker: behind({ update: updateView({ state: 'waiting', hold: true, draining: { since: NOW - 60_000 } }) }), offerings: [offeringView({ capacity })] })] }))
    const badge = card('rack-01').querySelector('.status.status-info')
    expect(badge).toHaveTextContent('updating')
    expect(card('rack-01')).toHaveTextContent(sentence)
    expect(card('rack-01')).not.toHaveTextContent('nothing new starts here.')
    // Not a hold that needs a look: the row does not say "held".
    expect(row('rack-01').querySelector('.host-attention')).toHaveTextContent('draining for update')
    expect(row('rack-01')).not.toHaveTextContent('held')
  })

  it('a host that cannot take a job because it is drained for an update is said to be that, not busy', () => {
    const availability = { ...snapshot({}).cloud.availability, ownCanTakeWork: false, reason: 'updating' as const, idle: 0, hosts: [{ hostId: 'host_2', name: 'rack-01', canTakeWork: false, reason: 'updating' as const, idle: 0 }] }
    const value = snapshot({})
    render(<WithState initial={{ ...value, cloud: { ...value.cloud, availability } }}><AvailabilityCard /></WithState>)
    expect(document.body).toHaveTextContent('draining for an update')
    expect(document.body).not.toHaveTextContent('every runner is busy')
  })

  it('a host held for another reason whose update failed says both in its row', () => {
    const capacity = capacityView({ status: 'needs_action', hold: { reason: 'Too many launches failed.', kind: 'too_many_failures', code: 'too_many_failures' } as never })
    withUpdate({ state: 'failed', code: 'download_failed', message: 'The worker could not download the release.', canCancel: false, canDismiss: true }, { offerings: [offeringView({ capacity })] })
    expect(row('rack-01').querySelector('.host-attention')!.getAttribute('title')).toBe('held, update failed')
  })

  it('an update that was cancelled and whose host has no runner back is said in the row; one that has is not', () => {
    withUpdate({ state: 'cancelled', message: 'The update was cancelled. Nothing was installed.', canCancel: false, canDismiss: true, look: 'its update to 0.6.0 was cancelled, and no runner is back after 10 min' })
    expect(row('rack-01').querySelector('.host-attention')).toHaveTextContent('no runner back after its update')
    cleanup()
    withUpdate({ state: 'cancelled', message: 'The update was cancelled. Nothing was installed.', canCancel: false, canDismiss: true })
    expect(row('rack-01')).not.toHaveTextContent('no runner back')
  })

  it('while it is drained and in contact, it says why it is not switching yet', () => {
    withUpdate({ state: 'waiting', hold: true, draining: { since: NOW - 120_000 }, notYet: 'cannot read what this host holds: sbx. It is not switched on a guess; it is as soon as that can be read and it holds nothing' })
    expect(status()).toHaveTextContent('Draining for an update to 0.6.0 — cannot read what this host holds: sbx. It is not switched on a guess; it is as soon as that can be read and it holds nothing, for 2 min')
    cleanup()
    withUpdate({ state: 'waiting', notYet: 'the worker is not ready: it has not yet said what this host holds' })
    expect(status()).toHaveTextContent('0.6.0 is fetched and verified. Not switching yet: the worker is not ready: it has not yet said what this host holds.')
  })

  it('told to fetch it again while drained: says why, and that the drain is kept', () => {
    withUpdate({ state: 'preparing', again: true, hold: true, draining: { since: NOW - 120_000 } })
    expect(row('rack-01').querySelector('.host-attention')).toHaveTextContent('fetching again')
    expect(status()).toHaveTextContent('The worker no longer has 0.6.0 as it was fetched and verified')
    expect(status()).toHaveTextContent('This host stays drained for the update meanwhile')
    expect(within(status()).getByRole('button', { name: 'Cancel the update and resume now' })).toBeInTheDocument()
  })

  it('found on the version already: the server’s sentence, in green', () => {
    show(snapshot({ hosts: [linuxHost({ worker: workerView({ update: updateView({ state: 'done', code: 'found_on_target', message: 'This host was found on 0.6.0 before the server told it to switch: it was updated on the machine. The server installed nothing.', canCancel: false, canDismiss: true }) }) })] }))
    expect(status()).toHaveClass('message-success')
    expect(status()).toHaveTextContent('it was updated on the machine. The server installed nothing.')
  })

  it('a state or a reason from a newer server is said in plain words, never left blank', () => {
    withUpdate({ state: 'verifying_twice' as never, message: null })
    expect(status()).toHaveTextContent('This update to 0.6.0 is in a state this page does not know (“verifying_twice”): the server is newer than the page you have open. Reload the page to see it.')
    expect(row('rack-01').querySelector('.host-attention')).toHaveTextContent('update: see the host')
    // Nothing is offered beside an update this page cannot read.
    expect(within(worker('rack-01')).queryByRole('button', { name: /^Update to/ })).toBeNull()
    expect(ownReason('quarantined' as never)).toBe('for a reason this page does not know (reload it)')
    cleanup()
    // With the server's own sentence where it sent one.
    withUpdate({ state: 'verifying_twice' as never, message: 'It is being verified a second time.' })
    expect(status()).toHaveTextContent('It is being verified a second time. This update to 0.6.0 is in a state this page does not know')
  })
})
