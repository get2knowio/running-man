import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import HostList from './HostList'
import { hostView, linuxHost, runnerView, snapshot, updateView, workerView } from '../test/fixtures'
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

  it('with runners up, offers to wait for them or to drain first, and says no job is ended', async () => {
    const runners = [runnerView({ id: 'r1', hostId: 'host_2', state: 'busy' }), runnerView({ id: 'r2', name: 'rm-2', hostId: 'host_2', state: 'waiting' })]
    answers['POST /api/hosts/host_2/update'] = { status: 202, body: { snapshot: snapshot({ hosts: [linuxHost({ worker: behind() })], runners }) } }
    show(snapshot({ hosts: [linuxHost({ worker: behind() })], runners }))
    fireEvent.click(within(worker('rack-01')).getByRole('button', { name: 'Update to 0.6.0' }))
    const dialog = screen.getByRole('alertdialog')
    expect(dialog).toHaveTextContent('This host has 2 runners, 1 with a job. No job is ended by an update.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update when idle' }))
    await waitFor(() => expect(asked).toHaveLength(1))
    expect(asked[0]!.body).toEqual({ confirm: true })
    fireEvent.click(within(worker('rack-01')).getByRole('button', { name: 'Update to 0.6.0' }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Drain, then update' }))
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
    answers['POST /api/hosts/host_2/update/hold'] = { body: snapshot({ hosts: [linuxHost({ worker: behind({ update: updateView({ state: 'waiting', runners: 2, hold: true, canHold: false }) }) })] }) }
    shown({ state: 'waiting', runners: 2, canHold: true, waitingFor: [{ runnerName: 'rm-7', jobUrl: 'https://github.com/o/r/actions/runs/1/job/2' }] })
    expect(row('rack-01').querySelector('.host-attention')).toHaveTextContent('waits for 2 runners')
    expect(status()).toHaveTextContent('Waiting for 2 runners to finish. 0.6.0 is fetched and verified, and this host goes on serving until it has no runner.')
    expect(within(status()).getByRole('link', { name: 'open it on GitHub' })).toHaveAttribute('href', 'https://github.com/o/r/actions/runs/1/job/2')
    fireEvent.click(within(status()).getByRole('button', { name: 'Drain, then update' }))
    await waitFor(() => expect(status()).toHaveTextContent('Waiting for 2 runners to finish. Nothing new is started on this host; a job in progress is left to finish.'))
    expect(asked).toEqual([{ method: 'POST', path: '/api/hosts/host_2/update/hold', body: undefined }])
    expect(within(status()).queryByRole('button', { name: 'Drain, then update' })).toBeNull()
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
    answers['POST /api/updates'] = { status: 202, body: { runId: 'run_1', snapshot: snapshot({ hosts: two(), updateRun: { id: 'run_1', targetVersion: '0.6.0', state: 'running', requestedBy: 'alice', requestedAt: 1, finishedAt: null, current: { hostId: 'host_2', name: 'rack-01' }, done: [], pending: [{ hostId: 'host_1', name: 'Build Mac' }], skipped: [], stoppedBy: null } }) } }
    show(snapshot({ hosts: two() }))
    fireEvent.click(screen.getByRole('button', { name: 'Update all that are behind (2)' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Update 2 hosts to 0.6.0?' })
    expect(asked).toEqual([{ method: 'GET', path: '/api/updates/plan', body: undefined }])
    expect(dialog).toHaveTextContent('One at a time, in this order.')
    expect(within(dialog).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'rack-01 0.5.0 → 0.6.0 · no job now',
      'Build Mac 0.5.0 → 0.6.0 · 1 with a job: waits for it',
      expect.stringContaining('old-box'),
    ])
    expect(within(dialog).getByLabelText('Command to update old-box')).toHaveTextContent(BY_HAND)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update 2 hosts' }))
    const banner = await screen.findByRole('status', { name: 'Update of all hosts' })
    expect(asked[1]).toEqual({ method: 'POST', path: '/api/updates', body: { confirm: true } })
    expect(banner).toHaveTextContent('Updating hosts to 0.6.0, one at a time: 0 of 2 done, now rack-01, then Build Mac.')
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
    expect(banner).toHaveTextContent('The update of all hosts stopped at old-box. The worker could not download the release. Updated before it: rack-01.')
    expect(banner).toHaveTextContent('Build Mac: The update of all hosts stopped before this one.')
    expect(within(banner).queryByRole('button')).toBeNull()
    // Stopped, another can be begun.
    expect(screen.getByRole('button', { name: /Update all/ })).toBeInTheDocument()
  })
})
