import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ScaleSetView, Snapshot, TargetView } from '../../../shared/snapshot'
import { targetText } from '../../../shared/targets'
import type { apiFetch } from '../api/client'
import { hostView, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import ScaleSetList from './ScaleSetList'

afterEach(cleanup)

const NAME = 'running-man-linux-arm64'

function acme(overrides: Partial<TargetView> = {}): TargetView {
  const text = targetText('serving', 'organization')
  return {
    id: 'tgt_2', kind: 'organization', account: 'acme', accountType: 'Organization', through: null, appRef: 'app_2', primary: false,
    repositories: [{ id: 21, fullName: 'acme/api', primary: false }],
    group: { id: 5, name: 'running-man-ab12' }, fallback: null, state: 'serving', label: text.label, line: text.line, detail: null,
    attention: false, restorable: false, paused: false, min: 1, max: 1, runners: { idle: 1, busy: 0, starting: 0 }, waiting: 0, rate: null, delayedUntil: null,
    mode: 'beside',
    ...overrides,
  }
}

function scaleSet(overrides: Partial<ScaleSetView> = {}): ScaleSetView {
  return {
    id: 'ss_1', targetId: 'tgt_2', account: 'acme', kind: 'linux/arm64/docker-container', runsOn: NAME, mode: 'beside',
    state: 'listening', sentence: 'Listening.', noHostBecause: null, action: null, holdCode: null, experimental: true,
    session: { since: Date.UTC(2026, 11, 30, 9, 0), lostAt: null, lastMessageAt: Date.UTC(2026, 11, 30, 9, 30), failures: 0, lastError: null },
    totals: { assigned: 2, running: 1, at: Date.UTC(2026, 11, 30, 9, 30) },
    jobs: { waiting: 1, running: 1, runningUnconfirmed: 0, oldestWaitingAt: Date.UTC(2026, 11, 30, 9, 29), takenBack: 0, waitingBecause: 'no_free_slot', noRunner: { count: 0, since: null, lastOffer: 0, line: null } },
    capacity: { reported: 1, offered: 0 },
    offer: { state: null, sharedWith: 0, line: null, givingWay: false },
    sharing: { rule: 'all', note: null },
    place: { waiting: 0, since: null, line: null, takenBack: 0, takenBackLine: null, canAcknowledge: false },
    removal: null,
    accountLimit: { id: 7002, max: null, live: 2 },
    runners: { starting: 0, idle: 0, busy: 1 },
    canRecreate: false, canClear: false,
    ...overrides,
  }
}

function server(answers: Record<string, unknown> = {}) {
  const calls: Array<{ path: string; method: string; body: unknown }> = []
  const request = ((path: string, init?: RequestInit) => {
    calls.push({ path, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const answer = answers[`${init?.method ?? 'GET'} ${path}`]
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
  }) as typeof apiFetch
  return { calls, request }
}

const show = (initial: Snapshot, request?: typeof apiFetch) => render(<WithState initial={initial}><ScaleSetList request={request} /></WithState>)

describe('ScaleSetList', () => {
  it('shows nothing at all while the server has scale sets switched off', () => {
    const { container } = show(snapshot({ targets: [acme({ mode: undefined })] }))
    expect(container.textContent).toBe('')
  })

  it('marks the whole section as experimental and not validated live', () => {
    show(snapshot({ targets: [acme()], scaleSets: [scaleSet()] }))
    const section = screen.getByRole('region', { name: /Scale sets/ })
    expect(within(section).getByText('experimental · not validated live')).toBeTruthy()
    expect(section.textContent).toContain('not yet validated against GitHub itself')
  })

  it('one line: the account, the name a workflow writes, what GitHub counts, its runners, the last message and its state', () => {
    show(snapshot({ targets: [acme()], scaleSets: [scaleSet()] }))
    const row = screen.getByLabelText(`Scale set ${NAME} of acme, listening`)
    expect(row.textContent).toContain('acme')
    expect(row.textContent).toContain(NAME)
    expect(row.textContent).toContain('2 assigned · 1 running')
    expect(row.textContent).toContain('0 idle · 1 busy')
    expect(row.textContent).toContain('listening')
    expect(row.textContent).toContain('1 waiting')
    expect(row.textContent).not.toContain('no message yet')
  })

  it('opened: the workflow line with a way to copy it, the session, why a job waits, and what is not visible', () => {
    show(snapshot({ targets: [acme()], scaleSets: [scaleSet()] }))
    const body = screen.getByLabelText(`Scale set ${NAME} of acme, listening`).parentElement!
    expect(body.textContent).toContain(`runs-on: ${NAME}`)
    expect(within(body).getByRole('button', { name: 'Copy' })).toBeTruthy()
    expect(body.textContent).toContain('open since')
    expect(body.textContent).toContain('beside standing runners')
    expect(body.textContent).toContain('1 running, 1 waiting for a runner (no slot of its kind is free)')
    expect(body.textContent).toContain('2 assigned, 1 running, as of')
    expect(body.textContent).toContain('Not shown here: jobs GitHub has queued for the scale set and not yet assigned')
    expect(body.textContent).toContain('does not move to a GitHub-hosted runner by itself')
  })

  it('a held scale set is open, says why and what to do, and offers what the server allows', () => {
    show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ state: 'held', holdCode: 'name_in_use', sentence: 'A scale set of this name exists in the runner group, and Running Man did not create it.', action: 'Remove the other one at GitHub, then create this one again.', canRecreate: true, session: { since: null, lostAt: null, lastMessageAt: null, failures: 0, lastError: null }, totals: null })] }))
    const row = screen.getByLabelText(`Scale set ${NAME} of acme, held`)
    expect((row.parentElement as HTMLDetailsElement).open).toBe(true)
    expect(row.textContent).toContain('needs a look')
    expect(row.textContent).toContain('not told yet')
    expect(row.textContent).toContain('no message yet')
    expect(screen.getByRole('alert').textContent).toContain('Running Man did not create it. What to do: Remove the other one at GitHub')
    expect(screen.getByRole('button', { name: 'Create again' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Clear the hold' })).toBeNull()
  })

  it('a job given to it for a while with no runner started: the line opens by itself, says so and why, and the attention column counts it', () => {
    const line = '1 job has been given to this scale set for 2 min with no runner started. GitHub takes such a job back after about 5 minutes and gives it again.'
    show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ jobs: { waiting: 1, running: 0, runningUnconfirmed: 0, oldestWaitingAt: Date.UTC(2026, 11, 30, 9, 29), takenBack: 1, waitingBecause: 'no_free_slot', noRunner: { count: 1, since: Date.UTC(2026, 11, 30, 9, 29), lastOffer: 0, line } } })] }))
    const row = document.getElementById('scale-set-ss_1') as HTMLDetailsElement
    expect(row.open).toBe(true)
    expect(within(row.querySelector('summary')!).getByText('1 without a runner')).toBeTruthy()
    const alert = within(row).getAllByRole('alert')[0]!
    expect(alert.textContent).toContain(line)
    expect(alert.textContent).toContain('Why no runner: no slot of its kind is free.')
    expect(alert.className).toContain('message-warning')
    // One job, taken back once: not two jobs, and not a cancelled one.
    expect(row.textContent).toContain('0 running, 1 waiting for a runner')
    expect(row.textContent).toContain('taken back by GitHub and given again once')
    expect(row.textContent).not.toMatch(/cancel+ed/)
  })

  it('a job on its third assignment with no runner is said louder: GitHub will not offer it again', () => {
    const line = '1 job is on the third assignment with no runner. GitHub will not offer such a job again: it stays assigned here and shows as queued at GitHub. Free a slot of this kind, or cancel the run.'
    show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ jobs: { waiting: 1, running: 0, runningUnconfirmed: 0, oldestWaitingAt: Date.UTC(2026, 11, 30, 9, 0), takenBack: 2, waitingBecause: null, noRunner: { count: 1, since: Date.UTC(2026, 11, 30, 9, 10), lastOffer: 1, line } } })] }))
    const row = document.getElementById('scale-set-ss_1') as HTMLDetailsElement
    expect(row.open).toBe(true)
    expect(within(row.querySelector('summary')!).getByText('job stuck')).toBeTruthy()
    const alert = within(row).getAllByRole('alert')[0]!
    expect(alert.textContent).toBe(line)
    expect(alert.className).toContain('message-error')
    expect(row.textContent).toContain('given again 2 times')
  })

  it('with nothing late, a listening scale set stays closed and says only how many wait', () => {
    show(snapshot({ targets: [acme()], scaleSets: [scaleSet()] }))
    const row = document.getElementById('scale-set-ss_1') as HTMLDetailsElement
    expect(row.open).toBe(false)
    expect(within(row.querySelector('summary')!).getByText('1 waiting')).toBeTruthy()
    expect(within(row).queryByText(/without a runner|job stuck/)).toBeNull()
  })

  it('going back to standing runners only is shown with what it does, and done on a second press', async () => {
    const after = snapshot({ targets: [acme({ mode: 'registration' })], scaleSets: [scaleSet({ mode: 'registration', state: 'not_listening', sentence: 'Not listening.' })] })
    const { calls, request } = server({
      'GET /api/targets/tgt_2/mode': { mode: 'beside', change: { registration: ['The scale set is given no new jobs and its session is closed; a job that is running finishes.'] } },
      'POST /api/targets/tgt_2/mode': { mode: 'registration', changed: true, snapshot: after },
    })
    show(snapshot({ targets: [acme()], scaleSets: [scaleSet()] }), request)
    fireEvent.click(screen.getByRole('button', { name: 'Go back to standing runners only' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('a job that is running finishes')
    expect(calls.filter((call) => call.method === 'POST')).toEqual([])
    fireEvent.click(within(dialog).getByRole('button', { name: 'Go back now' }))
    await waitFor(() => expect(screen.getByLabelText(`Scale set ${NAME} of acme, not listening`)).toBeTruthy())
    expect(calls.at(-1)).toEqual({ path: '/api/targets/tgt_2/mode', method: 'POST', body: { mode: 'registration', confirm: true } })
    expect(screen.getByRole('button', { name: 'Start listening, beside standing runners' })).toBeTruthy()
  })

  it('removing asks first, and asks again when GitHub counts jobs as assigned to it', async () => {
    const { calls, request } = server({ 'DELETE /api/scale-sets/ss_1': new Error('jobs_assigned: 2 jobs are assigned to it.') })
    show(snapshot({ targets: [acme()], scaleSets: [scaleSet()] }), request)
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(calls).toEqual([])
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove now' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove anyway' })).toBeTruthy())
    expect(calls.at(-1)).toEqual({ path: '/api/scale-sets/ss_1', method: 'DELETE', body: { force: false } })
    expect(screen.getByRole('alertdialog').textContent).toContain('a running job finishes')
    fireEvent.click(screen.getByRole('button', { name: 'Remove anyway' }))
    await waitFor(() => expect(calls.at(-1)).toEqual({ path: '/api/scale-sets/ss_1', method: 'DELETE', body: { force: true } }))
  })

  it('an organization without one can be given one: the kind is chosen from what hosts offer, and no name is asked for', async () => {
    const created = snapshot({ targets: [acme({ mode: 'registration' })], scaleSets: [scaleSet({ mode: 'registration', state: 'not_listening' })] })
    const { calls, request } = server({ 'POST /api/targets/tgt_2/scale-sets': { scaleSet: created.scaleSets![0], snapshot: created } })
    show(snapshot({ hosts: [hostView()], targets: [acme({ mode: 'registration' })], scaleSets: [] }), request)
    const form = screen.getByRole('form', { name: 'Create a scale set' })
    expect(within(form).queryByLabelText(/name/i)).toBeNull()
    expect((within(form).getByLabelText('Kind of runner') as HTMLSelectElement).value).toBe('linux/arm64/docker-container')
    fireEvent.click(within(form).getByRole('button', { name: 'Create a scale set' }))
    await waitFor(() => expect(screen.getByLabelText(`Scale set ${NAME} of acme, not listening`)).toBeTruthy())
    expect(calls).toEqual([{ path: '/api/targets/tgt_2/scale-sets', method: 'POST', body: { kind: 'linux/arm64/docker-container' } }])
  })

  it('no host because its host is drained for an update, or its kind is held there: the state says which, and the row is open with the sentence', () => {
    const sentence = 'Listening, and no runner can be started now: the host that offers this kind is drained for an update of its worker, or restarting on it.'
    show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ state: 'no_host', noHostBecause: 'updating', sentence, jobs: { waiting: 1, running: 0, runningUnconfirmed: 0, oldestWaitingAt: null, takenBack: 0, waitingBecause: 'no_host', noRunner: { count: 0, since: null, lastOffer: 0, line: null } } })] }))
    const row = screen.getByLabelText(`Scale set ${NAME} of acme, no host`)
    expect(row.textContent).toContain('no host: draining for an update')
    expect(screen.getByText(new RegExp(sentence.slice(0, 60)))).toBeTruthy()
    // The job it holds is said to wait for the update, not for "contact" the host never lost.
    expect(row.closest('details')!.textContent).toContain('1 waiting for a runner (the host of its kind is draining for an update of its worker, or restarting on it)')
    cleanup()
    show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ state: 'no_host', noHostBecause: 'held' })] }))
    expect(screen.getByLabelText(`Scale set ${NAME} of acme, no host`).textContent).toContain('no host: its kind is held')
    cleanup()
    // No cause the server names: the words it always had.
    show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ state: 'no_host' })] }))
    const plain = screen.getByLabelText(`Scale set ${NAME} of acme, no host`)
    expect(plain.textContent).toContain('no host')
    expect(plain.textContent).not.toContain('no host:')
  })

  it('only a container kind is offered for a new scale set: a macOS guest or a sandboxed runner a host offers is not in the list', () => {
    const base = hostView()
    const other = (offering: string) => ({ ...base.offerings[0]!, offering })
    const host = { ...base, offerings: [base.offerings[0]!, other('macos/arm64/tart-vm'), other('linux/arm64/sbx-sandbox')] }
    show(snapshot({ hosts: [host], targets: [acme({ mode: 'registration' })], scaleSets: [] }))
    const kinds = within(screen.getByRole('form', { name: 'Create a scale set' })).getByLabelText('Kind of runner') as HTMLSelectElement
    expect([...kinds.options].map((option) => option.value)).toEqual(['linux/arm64/docker-container'])
  })

  it('a repository served on its own cannot be given one, and that is said', () => {
    show(snapshot({ targets: [acme({ kind: 'repository', group: null, mode: 'registration' })], scaleSets: [] }))
    expect(screen.queryByRole('form', { name: 'Create a scale set' })).toBeNull()
    expect(screen.getByText(/A scale set is for an organization that is served from a runner group/)).toBeTruthy()
  })

  describe('several organizations on the same slots (slice B2)', () => {
    const cell = (label: string) => screen.getByLabelText(label).querySelector('.status')!

    it('says on the line whether a free slot is on offer to it, in so many words', () => {
      show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ offer: { state: 'on_offer', sharedWith: 2, line: 'on offer', givingWay: false }, capacity: { reported: 2, offered: 1 } })] }))
      expect(cell(`Scale set ${NAME} of acme, listening`).textContent).toBe('on offer')
      expect(cell(`Scale set ${NAME} of acme, listening`).className).toContain('status-success')
    })

    it('says that it waits its turn and how many other organizations share the slots', () => {
      const note = 'SCALE_SET_OFFER=one_at_a_time: a free slot is promised to one organization at a time, in turns, so a job can wait for its organization\u2019s turn. Stricter and slower than the default, with known gaps: see docs/scale-sets.md.'
      show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ sharing: { rule: 'one_at_a_time', note }, offer: { state: 'waiting_turn', sharedWith: 2, line: 'waiting its turn · 2 other organizations', givingWay: false } })] }))
      const row = screen.getByLabelText(`Scale set ${NAME} of acme, listening`)
      expect(row.querySelector('.status')!.textContent).toBe('waiting its turn · 2 other organizations')
      const body = row.parentElement!.textContent!
      expect(body).toContain('A slot is free and is another organization’s for now')
      expect(body).toContain('2 other organizations share the slots of this kind.')
      // The stricter option says on the row what it is, in the server's words.
      expect(body).toContain(note)
    })

    it('by default says that two organizations can be given a job for one slot, where others share the slots', () => {
      const note = 'Free slots of this kind are offered to every organization at once. When the slots are full, two organizations can each be given a job for the same slot: one runs, the other waits here as assigned and is started first when a slot frees.'
      show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ sharing: { rule: 'all', note }, offer: { state: 'on_offer', sharedWith: 1, line: 'on offer', givingWay: false } })] }))
      const body = screen.getByLabelText(`Scale set ${NAME} of acme, listening`).parentElement!.textContent!
      expect(body).toContain(note)
      expect(body).not.toContain('promised to one organization')
    })

    it('says how many jobs are assigned and waiting for a slot, and that they start first', () => {
      show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ place: { waiting: 2, since: 1_000_000, line: '2 jobs assigned and waiting for a slot · oldest 1 min', takenBack: 0, takenBackLine: null, canAcknowledge: false } })] }))
      const row = screen.getByLabelText(`Scale set ${NAME} of acme, listening`)
      expect(row.querySelector('.host-attention')!.textContent).toBe('2 waiting for a slot')
      expect(row.parentElement!.textContent).toContain('2 jobs assigned and waiting for a slot · oldest 1 min. It is started first when a slot of this kind frees, before any standing runner.')
    })

    it('needs a look when GitHub took a waiting job back, with how often', () => {
      const takenBackLine = 'Waited for a slot; GitHub took it back 2 times. GitHub queues such a job and gives it again, three times in all as reported from a live run.'
      show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ place: { waiting: 0, since: null, line: null, takenBack: 2, takenBackLine, canAcknowledge: false } })] }))
      const row = screen.getByLabelText(`Scale set ${NAME} of acme, listening`)
      expect(row.querySelector('.host-attention')!.textContent).toBe('needs a look')
      expect(within(row.parentElement!).getAllByRole('alert').map((alert) => alert.textContent)).toContain(takenBackLine)
    })

    it('a take-back of a job that has not come again can be marked as seen; one of a job that waits now cannot', async () => {
      const takenBackLine = 'Waited for a slot; GitHub took it back once.'
      const { calls, request } = server({ [`POST /api/scale-sets/ss_1/acknowledge`]: undefined })
      show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ place: { waiting: 0, since: null, line: null, takenBack: 1, takenBackLine, canAcknowledge: true } })] }), request)
      const alert = screen.getAllByRole('alert').find((entry) => entry.textContent!.startsWith(takenBackLine))!
      fireEvent.click(within(alert).getByRole('button', { name: 'Seen' }))
      await waitFor(() => expect(calls).toEqual([{ path: '/api/scale-sets/ss_1/acknowledge', method: 'POST', body: {} }]))
      cleanup()
      show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ place: { waiting: 1, since: 1_000_000, line: '1 job assigned and waiting for a slot', takenBack: 1, takenBackLine, canAcknowledge: false } })] }))
      expect(screen.queryByRole('button', { name: 'Seen' })).toBeNull()
    })

    it('counts a job as running from what its runner reports, and says that GitHub has not confirmed it yet', () => {
      show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ jobs: { waiting: 0, running: 1, runningUnconfirmed: 1, oldestWaitingAt: null, takenBack: 0, waitingBecause: null, noRunner: { count: 0, since: null, lastOffer: 0, line: null } } })] }))
      const row = screen.getByLabelText(`Scale set ${NAME} of acme, listening`)
      expect(row.querySelector('.host-attention')!.textContent).toBe('')
      expect(row.parentElement!.textContent).toContain('1 running (as its runner reports; GitHub\u2019s message that it started has not come yet), 0 waiting for a runner')
    })

    it('once GitHub has said so, a running job is said plainly', () => {
      show(snapshot({ targets: [acme()], scaleSets: [scaleSet()] }))
      const body = screen.getByLabelText(`Scale set ${NAME} of acme, listening`).parentElement!.textContent!
      expect(body).toContain('1 running, 1 waiting for a runner')
      expect(body).not.toContain('has not come yet')
    })

    describe('"More" describes the rule in force (issue #301)', () => {
      const more = (rule: ScaleSetView['sharing']['rule']) => {
        show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ sharing: { rule, note: null } })] }))
        return screen.getByLabelText(`Scale set ${NAME} of acme, listening`).parentElement!.querySelector('details.more')!.textContent!
      }

      it('the default: every organization is told of every free slot at once, and nothing of turns or of a slot promised to one', () => {
        const text = more('all')
        expect(text).toContain('every one of them is told of every free slot at once, and nothing takes turns')
        expect(text).toContain('two organizations can each be given a job for the same slot')
        expect(text).toContain('is started first when a slot of its kind frees')
        expect(text).not.toContain('never promised to two of them at once')
        expect(text).not.toContain('go round in turns')
        expect(text).not.toContain('SCALE_SET_OFFER')
      })

      it('one_at_a_time: named as set and not the default, with its promise and its turns', () => {
        const text = more('one_at_a_time')
        expect(text).toContain('SCALE_SET_OFFER=one_at_a_time is set, which is not the default')
        expect(text).toContain('never promised to two of them at once')
        expect(text).toContain('go round in turns')
        expect(text).not.toContain('nothing takes turns')
      })

      it.each(['turns', 'all_then_turns'] as const)('%s: named as set and not the default, and not described as another rule', (rule) => {
        const text = more(rule)
        expect(text).toContain(`SCALE_SET_OFFER=${rule} is set, which is not the default`)
        expect(text).not.toContain('never promised to two of them at once')
        expect(text).not.toContain('nothing takes turns')
      })

      it('under every rule: a runner on a host that starts nothing is not in the number reported', () => {
        for (const rule of ['all', 'one_at_a_time', 'turns', 'all_then_turns'] as const) {
          expect(more(rule)).toContain('It does not count a runner on a host that is starting nothing')
          cleanup()
        }
      })
    })

    it('says that a removal has not ended, and what holds it', () => {
      const line = 'Being removed for 12 min: GitHub has not confirmed that it is gone. It is asked again by itself; nothing of its organization\u2019s runner group is deleted before it is gone.'
      show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ state: 'removing', sentence: 'Being removed: no new jobs; a job that is running finishes first.', removal: { since: 1_000_000, line } })] }))
      expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toContain(line)
    })

    it('says that a job is assigned and waits for a slot, as a warning', () => {
      show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ offer: { state: 'owed', sharedWith: 1, line: 'job assigned, waiting for a slot', givingWay: false } })] }))
      const status = cell(`Scale set ${NAME} of acme, listening`)
      expect(status.textContent).toBe('job assigned, waiting for a slot')
      expect(status.className).toContain('status-warning')
    })

    it('a scale set that does not listen says that, never an offer', () => {
      show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ state: 'held', offer: { state: 'on_offer', sharedWith: 1, line: 'on offer', givingWay: false } })] }))
      expect(cell(`Scale set ${NAME} of acme, held`).textContent).toBe('held')
    })

    it('shows the maximum for its organization with what lives now, and saves a new one', async () => {
      const { calls, request } = server({ 'PATCH /api/accounts/7002': { account: { id: 7002, max: 3, live: 2 } } })
      show(snapshot({ targets: [acme()], scaleSets: [scaleSet()] }), request)
      const form = screen.getByRole('form', { name: 'Maximum of runners for acme' })
      expect(form.textContent).toContain('2 live now, of every kind, standing runners included')
      fireEvent.change(within(form).getByRole('textbox'), { target: { value: '3' } })
      fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
      await waitFor(() => expect(calls).toEqual([{ path: '/api/accounts/7002', method: 'PATCH', body: { maxRunners: 3 } }]))
    })

    it('an empty maximum is sent as none', async () => {
      const { calls, request } = server({ 'PATCH /api/accounts/7002': { account: { id: 7002, max: null, live: 2 } } })
      show(snapshot({ targets: [acme()], scaleSets: [scaleSet({ accountLimit: { id: 7002, max: 4, live: 2 } })] }), request)
      const form = screen.getByRole('form', { name: 'Maximum of runners for acme' })
      expect((within(form).getByRole('textbox') as HTMLInputElement).value).toBe('4')
      fireEvent.change(within(form).getByRole('textbox'), { target: { value: '' } })
      fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
      await waitFor(() => expect(calls[0]!.body).toEqual({ maxRunners: null }))
    })
  })
})
