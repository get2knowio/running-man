import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useLocation } from 'react-router-dom'
import type { ActivityView } from '../../../shared/activity'
import { activityView, emptyActivity, fakeActivityApi, FROM, manualTimers, memoryStorage, tailOf, type HostSketch } from '../test/activity'
import { hostView, linuxHost, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import ActivityPanel, { REFRESH_MS } from './ActivityPanel'

// jsdom has no pointer events, no media queries and no layout: each is given the least that a browser has.
let phone = false
let seen: 'visible' | 'hidden' = 'visible'
beforeAll(() => {
  class PointerEventOfTest extends MouseEvent {
    pointerType: string
    constructor(type: string, init: MouseEventInit & { pointerType?: string } = {}) { super(type, init); this.pointerType = init.pointerType ?? 'mouse' }
  }
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: PointerEventOfTest })
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: phone && query.includes('max-width'), media: query }) })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => seen })
  // The panel is 600 wide and 400 high at the page's corner; every plot is 480 wide from 100 (two pixels a point in the hour); the pop-up is 260 by 120.
  const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) })
  HTMLElement.prototype.getBoundingClientRect = function () { return this.classList.contains('act-plot') ? box(100, 50, 480, 60) : this.classList.contains('act') ? box(0, 0, 600, 400) : box(0, 0, 0, 0) }
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return (this as HTMLElement).classList.contains('act-tip') ? 260 : 0 } })
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return (this as HTMLElement).classList.contains('act-tip') ? 120 : 0 } })
})
beforeEach(() => { phone = false; seen = 'visible' })
afterEach(cleanup)

const Where = () => <output data-testid="where">{useLocation().search}</output>
const where = () => screen.getByTestId('where').textContent
const FIVE: HostSketch[] = [
  { id: 'h_mac', name: 'mac-1', os: 'darwin', cores: 10, memGiB: 32, slots: 3, busy: 2, cpu: 0.35, mem: 0.72 },
  { id: 'h_vm', name: 'vm-x64', cores: 4, memGiB: 8, slots: 2, busy: 2, idle: 0, cpu: 0.9, mem: 0.6 },
  { id: 'h_m1', name: 'mini-1', cores: 8, memGiB: 16, slots: 2, busy: 1, cpu: 0.2, mem: 0.4 },
  { id: 'h_m2', name: 'mini-2', reporting: false, workerVersion: '0.8.2', slots: 2, busy: 1 },
  { id: 'h_m3', name: 'mini-3', inContact: false, cores: 8, memGiB: 16, slots: 2, busy: (i) => (i < 180 ? 1 : 0), idle: (i) => (i < 180 ? 1 : 0), cpu: (i) => (i < 180 ? 0.4 : null), mem: (i) => (i < 180 ? 0.5 : null), contact: (i) => (i < 180 ? 1 : 0) },
]

async function show(view: ActivityView | Parameters<typeof fakeActivityApi>[0], options: { at?: string; kept?: Record<string, string> } = {}) {
  const fake = fakeActivityApi(view)
  const clock = manualTimers()
  const storage = memoryStorage(options.kept)
  const hosts = [hostView({ id: 'h_mac', name: 'mac-1' }), linuxHost({ id: 'h_vm', name: 'vm-x64' })]
  const shown = render(
    <WithState initial={snapshot({ hosts })} {...(options.at ? { at: options.at } : {})}>
      <ActivityPanel api={fake.api} timers={clock.timers} storage={storage} /><Where /><button type="button">elsewhere</button>
    </WithState>
  )
  await act(async () => {})
  return { fake, clock, storage, ...shown }
}
const chart = (name: RegExp) => screen.getByRole('img', { name })
const cap = (name: RegExp) => chart(name).closest('.act-chart')!.querySelector('.act-cap')!.textContent
const plots = () => document.querySelector('.act-plots')!
const tip = () => document.querySelector<HTMLElement>('.act-tip:not(.act-tip-block)')!
const pinnedBlock = () => document.querySelector<HTMLElement>('.act-tip-block')
const selectorButton = () => screen.getByRole('button', { name: /^Hosts:/ })
const openSelector = () => { fireEvent.click(selectorButton()); return within(screen.getByRole('group', { name: 'Hosts shown in the charts' })) }
/** The x of point `i` on the page, as laid out above. */
const xOf = (i: number) => 100 + i * 2 + 1
const point = (name: RegExp, i: number, type: 'mouse' | 'touch' = 'mouse', y = 200) => ({ target: chart(name), init: { clientX: xOf(i), clientY: y, pointerType: type, bubbles: true } })
const move = (i: number, type: 'mouse' | 'touch' = 'mouse', y = 200) => { const at = point(/CPU/, i, type, y); fireEvent.pointerMove(at.target, at.init) }
const tap = (i: number) => { const at = point(/CPU/, i, 'touch'); fireEvent.pointerDown(at.target, at.init); fireEvent.pointerUp(at.target, at.init) }
const tipRows = (root: HTMLElement) => [...root.querySelectorAll('tbody tr')].map((row) => [...row.children].map((cell) => cell.textContent))

describe('the activity panel, with every host shown', () => {
  it('opens on all hosts: runners of the whole pool, jobs waiting, and CPU and memory as the range across the machines with their weighted mean', async () => {
    const { fake } = await show(activityView(FIVE, { waiting: (i) => (i > 200 ? 3 : 0) }))
    expect(fake.calls).toEqual([{ window: '1h', after: undefined }])
    expect(screen.getByRole('heading', { name: 'Activity', level: 2 })).toBeInTheDocument()
    expect(selectorButton()).toHaveTextContent('Hosts: All hosts')
    expect(selectorButton()).toHaveAttribute('aria-expanded', 'false')
    // mini-3 is out of contact: its two slots are still its slots, and are said to be out of reach.
    expect(cap(/^Runners over/)).toBe('Runnersbusystartingidleslots6 busy · 0 starting · 3 idle of 11 · 2 out of contact')
    expect(chart(/^Runners over/)).toHaveAccessibleName('Runners over the last hour: now 6 busy, 0 starting, 3 idle of 11 slots.')
    expect(cap(/^Jobs waiting/)).toBe('Jobs waiting3 now · most 3')
    // Three hosts report now: (0.35×10 + 0.9×4 + 0.2×8) / 22 = 40%. The old worker and the lost host are not zeros in it.
    expect(cap(/^CPU across/)).toBe('CPU busymean, by CPUsleast to most loaded hostmean 40% · highest 90% vm-x64 · 3 of 5 hosts reporting')
    expect(chart(/^CPU across/)).toHaveAccessibleName('CPU across 3 of 5 hosts reporting: mean 40%, highest 90% on vm-x64.')
    expect(cap(/^Memory across/)).toContain('mean 61% · highest 72% mac-1 · 3 of 5 hosts reporting')
    // #302: the reading is three parts, each kept whole, so a caption too narrow for it breaks between them.
    for (const name of [/^CPU across/, /^Memory across/]) {
      const parts = [...chart(name).closest('.act-chart')!.querySelectorAll('.act-read > .act-part')]
      expect(parts.map((part) => part.textContent!.trim())).toEqual([expect.stringMatching(/^mean \d+%$/), expect.stringMatching(/^· highest \d+% \S+$/), '· 3 of 5 hosts reporting'])
    }
    expect(chart(/^Memory across/).closest('.act-chart')!.querySelectorAll('.act-part')[1]).toHaveAttribute('title', 'mac-1')
    expect(document.querySelectorAll('.act-plot')).toHaveLength(4)
    expect(document.querySelector('.act-band')!.getAttribute('d')).not.toBe('')
    expect(document.querySelectorAll('[data-line]')).toHaveLength(0)
    expect(document.querySelector('.act-ticks')!.textContent).toBe('13:0013:1513:3013:45now')
    expect(screen.getByText('1 h · one point = 15 s')).toBeInTheDocument()
    // Nothing of the mock-up's own furniture, and nothing about any one repository.
    expect(document.body.textContent).not.toMatch(/Simulated|primary|octo\//)
    expect(where()).toBe('')
  })

  it('says where there is no record yet, in every chart, and offers no pop-up over nothing', async () => {
    await show(emptyActivity(FIVE))
    expect(screen.getAllByText('No record yet for this window — the first points arrive within a minute of upgrading.')).toHaveLength(3)
    expect(cap(/^Runners: no record yet/)).toContain('no record yet')
    expect(chart(/^CPU: no record yet/)).toBeInTheDocument()
    expect(chart(/^Jobs waiting for a runner, all hosts: not known/)).toBeInTheDocument()
    move(50)
    expect(tip().hidden).toBe(true)
    expect(document.querySelector('.act')).not.toHaveClass('is-hover')
    expect(screen.queryByText(/Point at a chart/)).toBeNull()
  })

  it('with no host at all there is nothing to choose from, and the charts say there is no record', async () => {
    await show(emptyActivity([]))
    expect(screen.queryByRole('button', { name: /^Hosts:/ })).toBeNull()
    expect(cap(/^Runners: no record yet/)).toContain('no record yet')
  })

  it('says so when the record cannot be read, and keeps what it had', async () => {
    let fail = false
    const view = activityView(FIVE)
    const { clock } = await show(async () => { if (fail) throw new Error('The server did not answer.'); return view })
    fail = true
    await act(async () => clock.advance(REFRESH_MS))
    expect(screen.getByText('The activity record could not be read: The server did not answer.')).toBeInTheDocument()
    expect(chart(/^Runners over/)).toBeInTheDocument()
    fail = false
    await act(async () => clock.advance(REFRESH_MS))
    expect(screen.queryByText(/could not be read/)).toBeNull()
  })
})

describe('the newest point', () => {
  it('is still filling: the hosts counted as reporting are those of the newest point that has measurements, not of an empty last one', async () => {
    await show(activityView([{ id: 'a', cpu: (i) => (i === 239 ? null : 0.4), mem: (i) => (i === 239 ? null : 0.5) }, { id: 'b', cpu: (i) => (i === 239 ? null : 0.8), mem: (i) => (i === 239 ? null : 0.5) }]))
    expect(cap(/^CPU across/)).toContain('mean 60% · highest 80% b · 2 of 2 hosts reporting')
  })
})

describe('choosing hosts', () => {
  it('lists every host with what it is, and opens with the keyboard already in the list', async () => {
    await show(activityView(FIVE))
    const list = openSelector()
    expect(selectorButton()).toHaveAttribute('aria-expanded', 'true')
    expect(selectorButton()).toHaveAttribute('aria-controls', 'act-sel-panel')
    const all = list.getByRole('checkbox', { name: /^All hosts/ }) as HTMLInputElement
    expect(all).toHaveFocus()
    expect([all.checked, all.indeterminate]).toEqual([true, false])
    expect(all.closest('label')).toHaveTextContent('All hosts5 hosts · 11 slots')
    expect(list.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      // What the host's runners are comes from the snapshot, where the page has it.
      'mac-1Linux ARM64 Docker · 3 slotsonly',
      'vm-x64Linux x64 Docker · 2 slotsonly',
      'mini-12 slotsonly',
      'mini-22 slotsnot reportingonly',
      'mini-32 slotsout of contactonly',
    ])
    expect(list.getAllByRole('checkbox').every((box) => (box as HTMLInputElement).checked)).toBe(true)
    expect(list.getByText('One host: its own numbers. Two or three: a line each. More: the range across them.')).toBeInTheDocument()
  })

  it('one host: its own runners and slots, its CPU against its CPUs, its memory in GiB, and a line about the machine; jobs waiting stay those of all hosts', async () => {
    const { storage } = await show(activityView(FIVE, { waiting: 2 }))
    const only = openSelector().getByRole('button', { name: 'Only mac-1' })
    // A browser gives the focus to what is clicked; the test says so itself.
    only.focus()
    fireEvent.click(only)
    expect(selectorButton()).toHaveTextContent('Hosts: mac-1')
    expect(where()).toBe('?sel=h_mac')
    expect(storage.held.get('rm.activity.hosts')).toBe('h_mac')
    expect(cap(/^Runners on mac-1/)).toContain('2 busy · 0 starting · 1 idle of 3')
    expect(cap(/^Jobs waiting/)).toBe('Jobs waiting all hostsa job waits for any host, so this does not follow the selection2 now · most 2')
    expect(cap(/^CPU on mac-1/)).toBe('CPU busyof 10 CPUs35% ≈ 3.5 of 10 CPUs')
    expect(cap(/^Memory on mac-1/)).toBe('Memory in useof 32 GiB23 GiB of 32 · 72%')
    expect(chart(/^CPU on mac-1/)).toHaveAccessibleName('CPU on mac-1: 35% now, average 35%, peak 45% over the last hour.')
    expect(document.querySelector('.act-facts')!.textContent).toBe(
      'mac-1 · Linux ARM64 Docker · on macOS · 10 CPUs · 32 GiB · engine VM 6 CPUs · 12 GiB (its runners live there) · engine disk not measured on macOS · CPU and memory are the whole Mac’s, engine VM included'
    )
    // The list stays open and the focus stays in it, so that another host can be added.
    expect(screen.getByRole('button', { name: 'Only mac-1' })).toHaveFocus()
    const boxes = within(screen.getByRole('group', { name: 'Hosts shown in the charts' })).getAllByRole('checkbox') as HTMLInputElement[]
    expect(boxes.map((box) => box.checked)).toEqual([false, true, false, false, false, false])
    expect(boxes[0]!.indeterminate).toBe(true)
  })

  it('a host low on space is marked in its row of the list and of the table, and its line says what is free; one that is not, or that measured nothing, is not marked', async () => {
    const GIB = 1024 ** 3
    const view = activityView(FIVE, { waiting: 2 })
    const withSpace = { ...view, hosts: view.hosts.map((host) =>
      host.id === 'h_mac' ? { ...host, facts: { ...host.facts!, space: { engine: null, machine: { freeBytes: 6.4 * GIB, totalBytes: 460 * GIB }, low: true, at: view.generatedAt } } }
        : host.id === 'h_vm' ? { ...host, facts: { ...host.facts!, space: { engine: { freeBytes: 55 * GIB, totalBytes: 100 * GIB }, machine: null, low: false, at: view.generatedAt } } }
          : host) }
    await show(withSpace)
    const list = openSelector()
    const kinds = [...document.querySelectorAll('.act-sel-kind')].map((kind) => kind.textContent)
    expect(kinds.filter((text) => text!.includes('low on space'))).toEqual(['low on space · Linux ARM64 Docker · 3 slots'])
    const only = list.getByRole('button', { name: 'Only mac-1' })
    only.focus()
    fireEvent.click(only)
    expect(document.querySelector('.act-facts')!.textContent).toBe(
      'mac-1 · low on space · Linux ARM64 Docker · on macOS · 10 CPUs · 32 GiB · engine VM 6 CPUs · 12 GiB (its runners live there) · engine disk not measured on macOS · its own disk 6 GiB free of 460 · CPU and memory are the whole Mac’s, engine VM included'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    expect(within(screen.getByRole('table')).getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['All hosts', 'mac-1 Linux ARM64 Docker low on space: 6 GiB free (its own disk)'])
  })

  it('with no slots at all the Runners chart has no "0 slots" label to sit on the next title', async () => {
    await show(activityView([{ id: 'h_mac', name: 'mac-1', slots: 0, busy: 0, idle: 0, cpu: 0.1, mem: 0.2 }]))
    const labels = () => [...document.querySelectorAll('.act-ylab')].map((label) => label.textContent).filter((text) => /slot/.test(text ?? ''))
    expect(labels()).toEqual([])
    cleanup()
    await show(activityView(FIVE))
    expect(labels()).toEqual(['11 slots'])
  })

  it('the pop-up gives a host whose newest measurement has not arrived what the range counts it with: "last reported", with its age', async () => {
    await show(activityView([
      { id: 'h_mac', name: 'mac-1', cores: 10, memGiB: 32, slots: 3, busy: 2, cpu: (i) => (i <= 236 ? 0.35 : null), mem: (i) => (i <= 236 ? 0.72 : null) },
      { id: 'h_vm', name: 'vm-x64', cores: 4, memGiB: 8, slots: 2, busy: 2, cpu: 0.9, mem: 0.6 },
    ]))
    move(238)
    expect(tipRows(tip())).toEqual([['vm-x64', '90%', '60%', '2/2'], ['mac-1', 'last reported 35% · 72%, 30 s ago', '2/3']])
    move(100)
    expect(tipRows(tip())).toEqual([['vm-x64', '90%', '60%', '2/2'], ['mac-1', '35%', '72%', '2/3']])
  })

  it('two or three: a line each, named at its end, each host keeping its colour while it stays; four: the range again, of those four', async () => {
    await show(activityView(FIVE))
    const list = openSelector()
    fireEvent.click(list.getByRole('button', { name: 'Only mac-1' }))
    const box = (name: RegExp) => list.getByRole('checkbox', { name })
    box(/^vm-x64/).focus()
    fireEvent.click(box(/^vm-x64/))
    // The charts were drawn again around it and the focus is still on the box that was ticked.
    expect(box(/^vm-x64/)).toHaveFocus()
    expect(selectorButton()).toHaveTextContent('Hosts: 2 of 5 hosts')
    expect(where()).toBe('?sel=h_mac%2Ch_vm')
    expect(document.querySelector('.act-plots')).toHaveClass('has-ends')
    const lines = (name: RegExp) => [...chart(name).querySelectorAll('[data-line]')].map((group) => [group.getAttribute('data-line'), group.querySelectorAll('path')[1]!.getAttribute('stroke')])
    expect(lines(/^CPU, one line per host/)).toEqual([['h_mac', 'var(--act-l1)'], ['h_vm', 'var(--act-l2)']])
    expect([...chart(/^CPU, one line/).querySelectorAll('.act-end')].map((end) => end.textContent)).toEqual(['vm-x64', 'mac-1'])
    expect(cap(/^CPU, one line/)).toBe('CPU busyshare of each machine35%90%')
    expect(cap(/^Runners on 2 hosts/)).toContain('4 busy · 0 starting · 1 idle of 5')
    fireEvent.click(box(/^mini-1/))
    expect(lines(/^Memory, one line/)).toEqual([['h_mac', 'var(--act-l1)'], ['h_vm', 'var(--act-l2)'], ['h_m1', 'var(--act-l3)']])
    // The first leaves: the others keep theirs, and the next to come takes the one left free.
    fireEvent.click(box(/^mac-1/))
    fireEvent.click(box(/^mini-3/))
    expect(lines(/^CPU, one line/)).toEqual([['h_vm', 'var(--act-l2)'], ['h_m1', 'var(--act-l3)'], ['h_m3', 'var(--act-l1)']])
    // A host out of contact has a line as far as it was heard from, and says so where its number would be.
    expect(cap(/^CPU, one line/)).toBe('CPU busyshare of each machine90%20%out')
    fireEvent.click(box(/^mini-2/))
    expect(selectorButton()).toHaveTextContent('Hosts: 4 of 5 hosts')
    expect(document.querySelectorAll('[data-line]')).toHaveLength(0)
    expect(document.querySelector('.act-plots')).not.toHaveClass('has-ends')
    expect(cap(/^Runners on 4 hosts/)).toContain('4 busy · 0 starting · 2 idle of 8 · 2 out of contact')
    expect(cap(/^CPU across/)).toContain('mean 43% · highest 90% vm-x64 · 2 of 4 hosts reporting')
    // The last one added makes it every host, which is no selection at all.
    fireEvent.click(box(/^mac-1/))
    expect(selectorButton()).toHaveTextContent('Hosts: All hosts')
    expect(where()).toBe('')
  })

  it('taking the last host away, or ticking "All hosts", is all hosts again', async () => {
    const { storage } = await show(activityView(FIVE), { at: '/?sel=h_vm' })
    expect(selectorButton()).toHaveTextContent('Hosts: vm-x64')
    const list = openSelector()
    fireEvent.click(list.getByRole('checkbox', { name: /^vm-x64/ }))
    expect(selectorButton()).toHaveTextContent('Hosts: All hosts')
    expect([where(), storage.held.get('rm.activity.hosts')]).toEqual(['', ''])
    fireEvent.click(list.getByRole('button', { name: 'Only mini-1' }))
    fireEvent.click(list.getByRole('checkbox', { name: /^All hosts/ }))
    expect(selectorButton()).toHaveTextContent('Hosts: All hosts')
    expect(chart(/^Runners over/)).toBeInTheDocument()
  })

  it('Escape closes the list and gives the focus back to its button; a click outside closes it and leaves the focus alone', async () => {
    await show(activityView(FIVE))
    const list = openSelector()
    fireEvent.keyDown(list.getByRole('checkbox', { name: /^mini-1/ }), { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'Hosts shown in the charts' })).toBeNull()
    expect(selectorButton()).toHaveFocus()
    expect(selectorButton()).toHaveAttribute('aria-expanded', 'false')
    openSelector()
    const outside = screen.getByRole('button', { name: 'elsewhere' })
    outside.focus()
    fireEvent.pointerDown(outside, { pointerType: 'mouse', bubbles: true })
    expect(screen.queryByRole('group', { name: 'Hosts shown in the charts' })).toBeNull()
    expect(outside).toHaveFocus()
  })

  it('on a phone the list is a sheet: the focus goes round inside it, and "Done" or the page behind closes it and returns the focus', async () => {
    phone = true
    await show(activityView(FIVE))
    const list = openSelector()
    const stops = [...screen.getByRole('group', { name: 'Hosts shown in the charts' }).querySelectorAll<HTMLElement>('input, button')]
    const done = list.getByRole('button', { name: 'Done' })
    expect(stops[0]).toBe(done)
    // Opened: on the first box, not on "Done".
    expect(list.getByRole('checkbox', { name: /^All hosts/ })).toHaveFocus()
    const end = stops[stops.length - 1]!
    end.focus()
    expect(fireEvent.keyDown(end, { key: 'Tab' })).toBe(false)
    expect(done).toHaveFocus()
    expect(fireEvent.keyDown(done, { key: 'Tab', shiftKey: true })).toBe(false)
    expect(end).toHaveFocus()
    // In the middle the browser moves the focus as it always does.
    stops[3]!.focus()
    expect(fireEvent.keyDown(stops[3]!, { key: 'Tab' })).toBe(true)
    fireEvent.click(done)
    expect(screen.queryByRole('group', { name: 'Hosts shown in the charts' })).toBeNull()
    expect(selectorButton()).toHaveFocus()
    openSelector()
    fireEvent.click(document.querySelector('.act-sel-back')!)
    expect(screen.queryByRole('group', { name: 'Hosts shown in the charts' })).toBeNull()
    expect(selectorButton()).toHaveFocus()
  })

  it('off a phone the Tab key is left alone: the list is not a trap', async () => {
    await show(activityView(FIVE))
    openSelector()
    const stops = [...screen.getByRole('group', { name: 'Hosts shown in the charts' }).querySelectorAll<HTMLElement>('input, button')]
    const end = stops[stops.length - 1]!
    end.focus()
    expect(fireEvent.keyDown(end, { key: 'Tab' })).toBe(true)
    expect(end).toHaveFocus()
  })
})

describe('hosts that have nothing to show', () => {
  it('a host on an older worker: CPU and memory say "not reported" and what it needs, and its runners are drawn all the same', async () => {
    await show(activityView(FIVE), { at: '/?sel=h_m2' })
    expect(cap(/^Runners on mini-2/)).toContain('1 busy · 0 starting · 1 idle of 2')
    expect(chart(/^Runners on mini-2/).querySelector('svg path')!.getAttribute('d')).not.toBe('')
    expect(chart(/^CPU: not reported/)).toHaveTextContent('not reported — mini-2 runs worker 0.8.2; CPU needs 0.9.0 update')
    expect(chart(/^Memory: not reported/)).toHaveTextContent('not reported — mini-2 runs worker 0.8.2; memory needs 0.9.0 update')
    expect(chart(/^CPU: not reported/).querySelector('svg')).toBeNull()
    expect(within(chart(/^CPU: not reported/)).getByRole('link', { name: 'update' })).toHaveAttribute('href', '#hosts-title')
    expect(document.querySelector('.act-facts')!.textContent).toBe('mini-2 · worker 0.8.2 · measurements need 0.9.0')
  })

  it('beside hosts that report, it is named as not reported and has no line', async () => {
    await show(activityView(FIVE), { at: '/?sel=h_vm,h_m2' })
    expect(cap(/^CPU, one line/)).toBe('CPU busyshare of each machine· mini-2 not reported90%')
    expect(chart(/^CPU, one line/)).toHaveAccessibleName('CPU, one line per host: vm-x64 90%, mini-2 not reported.')
    expect(chart(/^CPU, one line/).querySelectorAll('[data-line]')).toHaveLength(1)
  })

  it('a host out of contact: the stretch is hatched and says so in words, in each of its charts, and is never a line at zero', async () => {
    await show(activityView(FIVE), { at: '/?sel=h_m3' })
    for (const name of [/^Runners on mini-3/, /^CPU on mini-3/, /^Memory on mini-3/]) {
      const spans = [...chart(name).querySelectorAll('.act-lost-span')]
      expect(spans.map((span) => [span.getAttribute('x'), span.getAttribute('width'), span.getAttribute('fill')])).toEqual([['180', '60', expect.stringMatching(/^url\(#act-lost-/)]])
      expect(chart(name).querySelector(`pattern#${spans[0]!.getAttribute('fill')!.slice(5, -1)}`)).not.toBeNull()
      const words = chart(name).querySelector<HTMLElement>('.act-gap-note')!
      expect(words.textContent).toBe('out of contact')
      expect([words.style.left, words.style.width]).toEqual(['75%', '25%'])
    }
    // Its line stops where it was last heard from: nothing is drawn after point 179.
    const drawn = chart(/^CPU on mini-3/).querySelectorAll('svg > path')
    expect(drawn[drawn.length - 1]!.getAttribute('d')).toMatch(/L179\.5 60\.0$/)
    expect(cap(/^CPU on mini-3/)).toBe('CPU busyof 8 CPUsout of contact last 40%')
    expect(chart(/^CPU on mini-3/)).toHaveAccessibleName('CPU on mini-3: out of contact, last 40%, average 40%, peak 50% over the last hour.')
    expect(cap(/^Runners on mini-3/)).toContain('0 busy · 0 starting · 0 idle of 2 · 2 out of contact')
  })

  it('a stretch too short for words is hatched without them', async () => {
    await show(activityView([{ id: 'a', contact: (i) => (i >= 100 && i < 110 ? 0 : 1) }]))
    expect(chart(/^CPU on a/).querySelectorAll('.act-lost-span')).toHaveLength(1)
    expect(chart(/^CPU on a/).querySelector('.act-gap-note')).toBeNull()
  })
})

describe('the window of time', () => {
  it('asks again for the window chosen, puts it in the address and remembers it; the longer windows say what a point is', async () => {
    const { fake, storage } = await show((window) => activityView(FIVE, { window }))
    const group = within(screen.getByRole('group', { name: 'Time window' }))
    expect(group.getAllByRole('button').map((button) => [button.textContent, button.getAttribute('aria-pressed')])).toEqual([['1 h', 'true'], ['24 h', 'false'], ['7 d', 'false']])
    await act(async () => fireEvent.click(group.getByRole('button', { name: '24 h' })))
    expect(fake.calls.at(-1)).toEqual({ window: '24h', after: undefined })
    expect([where(), storage.held.get('rm.activity.window')]).toEqual(['?win=24h', '24h'])
    expect(screen.getByText('24 h · one point = 5 min: its average, and its peak')).toBeInTheDocument()
    expect(document.querySelector('.act-ticks')!.textContent).toBe('−24 h−18 h−12 h−6 hnow')
    expect(cap(/^CPU across/)).toContain('least to most loaded host (its peak)')
    // The top of the range is the hosts' peaks: vm-x64 averaged 90% and touched 100%.
    expect(cap(/^CPU across/)).toContain('highest 100% vm-x64')
    await act(async () => fireEvent.click(group.getByRole('button', { name: '7 d' })))
    expect(fake.calls.at(-1)).toEqual({ window: '7d', after: undefined })
    expect(where()).toBe('?win=7d')
    expect(fake.calls).toHaveLength(3)
  })

  it('the address wins over what was remembered, for the hosts and for the window; without one, the remembered view opens', async () => {
    const kept = { 'rm.activity.hosts': 'h_m1', 'rm.activity.window': '7d' }
    const linked = await show((window) => activityView(FIVE, { window }), { at: '/?sel=h_vm&win=24h', kept })
    expect(linked.fake.calls).toEqual([{ window: '24h', after: undefined }])
    expect(selectorButton()).toHaveTextContent('Hosts: vm-x64')
    cleanup()
    const remembered = await show((window) => activityView(FIVE, { window }), { kept })
    expect(remembered.fake.calls).toEqual([{ window: '7d', after: undefined }])
    expect(selectorButton()).toHaveTextContent('Hosts: mini-1')
    cleanup()
    // An address that names nothing usable is all hosts and the hour: a host that has gone, a window that never was.
    const stale = await show((window) => activityView(FIVE, { window }), { at: '/?sel=h_gone&win=1y' })
    expect(stale.fake.calls).toEqual([{ window: '1h', after: undefined }])
    expect(selectorButton()).toHaveTextContent('Hosts: All hosts')
  })
})

describe('keeping up', () => {
  it('asks every 15 seconds for what can have changed — from fifteen minutes before the newest point it holds, as old as a measurement may arrive — and joins it on', async () => {
    const first = activityView(FIVE, { waiting: 0 })
    const { fake, clock } = await show(first)
    fake.state.answer = tailOf(first, 1, 2, (tail) => ({ ...tail, fleet: { ...tail.fleet, waiting: [4, 7], waitingPeak: [4, 7] } }))
    await act(async () => clock.advance(REFRESH_MS - 1))
    expect(fake.calls).toHaveLength(1)
    await act(async () => clock.advance(1))
    expect(fake.calls[1]).toEqual({ window: '1h', after: FROM + 239 * 15_000 - 15 * 60_000 })
    expect(cap(/^Jobs waiting/)).toBe('Jobs waiting7 now · most 7')
    expect(document.querySelector('.act-ticks')!.textContent).toBe('13:0013:1513:3013:45now')
    // The next question starts from the point that answer brought.
    await act(async () => clock.advance(REFRESH_MS))
    expect(fake.calls[2]).toEqual({ window: '1h', after: FROM + 240 * 15_000 - 15 * 60_000 })
  })

  it('does not ask again while a question is unanswered, and drops an answer that arrives after the window was changed', async () => {
    const first = activityView(FIVE, { waiting: 0 })
    const { fake, clock } = await show(first)
    // The server stops answering.
    const slow: Array<(view: ActivityView) => void> = []
    fake.state.answer = () => new Promise<ActivityView>((resolve) => slow.push(resolve))
    await act(async () => clock.advance(4 * REFRESH_MS))
    expect(fake.calls).toHaveLength(2)
    // The operator asks for the day meanwhile: that is a new question, and the old one's answer is no longer wanted.
    const day = activityView(FIVE, { window: '24h', waiting: 5 })
    fake.state.answer = day
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '24 h' })))
    expect(fake.calls.at(-1)).toEqual({ window: '24h', after: undefined })
    expect(cap(/^Jobs waiting/)).toBe('Jobs waiting5 now · most 5')
    await act(async () => { slow[0]!(tailOf(first, 1, 2, (tail) => ({ ...tail, fleet: { ...tail.fleet, waiting: [9, 9], waitingPeak: [9, 9] } }))) })
    expect(cap(/^Jobs waiting/)).toBe('Jobs waiting5 now · most 5')
  })

  it('asks less often while the server keeps failing — every second, fourth, then eighth time — and as before once it answers', async () => {
    const first = activityView(FIVE, { waiting: 0 })
    const { fake, clock } = await show(first)
    fake.state.answer = () => Promise.reject(new Error('502'))
    const askedAt: number[] = []
    for (let tick = 1; tick <= 32; tick++) {
      const before = fake.calls.length
      await act(async () => clock.advance(REFRESH_MS))
      if (fake.calls.length > before) askedAt.push(tick)
    }
    // The first failure is tried again at once; then one refresh is let pass, then three, then seven, and seven thereafter.
    expect(askedAt).toEqual([1, 2, 4, 8, 16, 24, 32])
    // What was drawn stays drawn.
    expect(cap(/^Jobs waiting/)).toBe('Jobs waiting0 now · most 0')
    fake.state.answer = tailOf(first, 1, 2)
    // Tick by tick, as a browser's timer does: each answer arrives before the next refresh.
    for (let tick = 0; tick < 8; tick++) await act(async () => clock.advance(REFRESH_MS))
    const resumed = fake.calls.length
    for (let tick = 0; tick < 3; tick++) await act(async () => clock.advance(REFRESH_MS))
    expect(fake.calls.length - resumed).toBe(3)
  })

  it('stops asking while the page is not being looked at, and asks for the whole record when it is again', async () => {
    const { fake, clock } = await show(activityView(FIVE))
    seen = 'hidden'
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(clock.pending()).toBe(0)
    await act(async () => clock.advance(10 * REFRESH_MS))
    expect(fake.calls).toHaveLength(1)
    seen = 'visible'
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(fake.calls).toEqual([{ window: '1h', after: undefined }, { window: '1h', after: undefined }])
    expect(clock.pending()).toBe(1)
  })

  it('"Hide" folds the panel away, is remembered, and nothing is asked for while it is folded', async () => {
    const { fake, clock, storage } = await show(activityView(FIVE))
    const hide = screen.getByRole('button', { name: 'Hide' })
    expect(hide).toHaveAttribute('aria-expanded', 'true')
    await act(async () => fireEvent.click(hide))
    expect(screen.getByRole('button', { name: 'Show' })).toHaveAttribute('aria-expanded', 'false')
    expect(document.querySelector('.act-body')).toBeNull()
    expect(storage.held.get('rm.activity.hidden')).toBe('1')
    await act(async () => clock.advance(4 * REFRESH_MS))
    expect(fake.calls).toHaveLength(1)
    cleanup()
    const again = await show(activityView(FIVE), { kept: { 'rm.activity.hidden': '1' } })
    expect(again.fake.calls).toEqual([])
    expect(screen.getByRole('heading', { name: 'Activity' })).toBeInTheDocument()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Show' })))
    expect(again.fake.calls).toEqual([{ window: '1h', after: undefined }])
    expect(again.storage.held.get('rm.activity.hidden')).toBe('')
    expect(chart(/^Runners over/)).toBeInTheDocument()
  })

  it('stops asking when it leaves the page', async () => {
    const { clock, unmount } = await show(activityView(FIVE))
    expect(clock.pending()).toBe(1)
    unmount()
    expect(clock.pending()).toBe(0)
  })
})

describe('the table', () => {
  it('gives every number the charts draw, for the hosts shown, with words where there is no number', async () => {
    await show(activityView(FIVE, { waiting: (i) => (i === 100 ? 5 : 1) }))
    const toggle = screen.getByRole('button', { name: 'Table' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(toggle)
    expect(screen.getByRole('button', { name: 'Charts' })).toHaveAttribute('aria-pressed', 'true')
    expect(document.querySelectorAll('.act-plot')).toHaveLength(0)
    const table = screen.getByRole('table', { name: 'Activity over the last hour, all hosts' })
    const rows = within(table).getAllByRole('row').map((row) => [...row.children].map((cell) => cell.textContent))
    expect(rows).toEqual([
      ['Host', 'CPU now', 'avg', 'peak', 'Memory now', 'avg', 'peak', 'Busy now', 'most', 'In contact'],
      ['All hosts', '1 job waiting now · most 5', '6 / 11', '7', ''],
      ['mac-1 Linux ARM64 Docker', '35%', '35%', '45%', '72%', '72%', '82%', '2 / 3', '2', '100%'],
      ['vm-x64 Linux x64 Docker', '90%', '90%', '100%', '60%', '60%', '70%', '2 / 2', '2', '100%'],
      ['mini-1', '20%', '20%', '30%', '40%', '40%', '50%', '1 / 2', '1', '100%'],
      ['mini-2', 'not reported', '—', '—', 'not reported', '—', '—', '1 / 2', '1', '100%'],
      ['mini-3', '—', '40%', '50%', '—', '50%', '60%', '— / 2', '1', 'out of contact now'],
    ])
    // It follows the selection, and the pool's own row stays.
    fireEvent.click(openSelector().getByRole('button', { name: 'Only vm-x64' }))
    expect(within(screen.getByRole('table', { name: 'Activity over the last hour, 1 host chosen' })).getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['All hosts', 'vm-x64 Linux x64 Docker'])
    fireEvent.click(screen.getByRole('button', { name: 'Charts' }))
    expect(chart(/^Runners on vm-x64/)).toBeInTheDocument()
  })
})

describe('a count of waiting jobs that is a lower bound', () => {
  // Some served repository is not being looked at, or not in full: the count of the rest is drawn and said to be
  // "at least", never "not known". Only the newest count is marked: a stored point keeps its number alone.
  const atLeast = () => ({ ...activityView(FIVE, { waiting: (i) => (i === 100 ? 5 : 3) }), waitingAtLeast: true })

  it('is drawn, and read as "at least N now", in the chart, its label and the table', async () => {
    await show(atLeast())
    expect(cap(/^Jobs waiting/)).toBe('Jobs waitingat least 3 now · most 5')
    expect(chart(/^Jobs waiting for a runner, all hosts: at least 3 now, most 5 over the last hour\./)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/waiting: not known|not known/)
    expect(chart(/^Jobs waiting/).querySelectorAll('svg path').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    const table = screen.getByRole('table', { name: 'Activity over the last hour, all hosts' })
    expect(within(table).getAllByRole('row')[1]!.children[1]!.textContent).toBe('at least 3 jobs waiting now · most 5')
  })

  it('what the count leaves out is said beside it as last known with its age, never added to it', async () => {
    const view = atLeast()
    await show({ ...view, waitingLastKnown: { jobs: 4, asOf: view.generatedAt - 12 * 60_000 } })
    expect(cap(/^Jobs waiting/)).toBe('Jobs waitingat least 3 now · most 5 · 4 more, as of 12 min ago')
    expect(chart(/^Jobs waiting for a runner, all hosts: at least 3 now, most 5 over the last hour\. 4 more, as of 12 min ago\.$/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    const table = screen.getByRole('table', { name: 'Activity over the last hour, all hosts' })
    expect(within(table).getAllByRole('row')[1]!.children[1]!.textContent).toBe('at least 3 jobs waiting now · most 5 · 4 more, as of 12 min ago')
  })

  it('with no count of now, the last known count is shown with its age and not as "now"', async () => {
    const view = activityView(FIVE, { waiting: null })
    await show({ ...view, waitingLastKnown: { jobs: 2, asOf: view.generatedAt - 3 * 3_600_000 } })
    expect(cap(/^Jobs waiting/)).toBe('Jobs waitingnot known now · 2 waiting, as of 3 h ago')
    expect(chart(/^Jobs waiting for a runner, all hosts: not known now\. 2 waiting, as of 3 h ago\.$/)).toBeInTheDocument()
  })

  it('the pop-up says "at least" at the newest point, and gives an earlier point as it was recorded', async () => {
    await show(atLeast())
    move(239)
    expect([...tip().querySelectorAll('.act-tip-fleet')].at(-1)!.textContent).toBe('at least 3 waiting')
    move(50)
    expect([...tip().querySelectorAll('.act-tip-fleet')].at(-1)!.textContent).toBe('3 waiting')
  })

  it('a count that is whole says no such thing', async () => {
    await show(activityView(FIVE, { waiting: 3 }))
    expect(cap(/^Jobs waiting/)).toBe('Jobs waiting3 now · most 3')
    expect(document.body.textContent).not.toContain('at least')
  })
})

describe('the pop-up that follows the pointer', () => {
  it('gives the moment, the runners and the queue, and a row for each host, the busiest first', async () => {
    await show(activityView(FIVE, { waiting: 2 }))
    expect(tip().hidden).toBe(true)
    move(50)
    expect(document.querySelector('.act')).toHaveClass('is-hover')
    expect(tip().hidden).toBe(false)
    expect(tip().querySelector('.act-tip-time')!.textContent).toBe('13:12:30')
    expect([...tip().querySelectorAll('.act-tip-fleet')].map((line) => line.textContent)).toEqual(['7 busy 0 starting · 4 idle of 11', '2 waiting'])
    expect([...tip().querySelectorAll('thead th')].map((cell) => cell.textContent)).toEqual(['Host, busiest first', 'CPU', 'Memory', 'Busy'])
    expect(tipRows(tip())).toEqual([
      ['vm-x64', '90%', '60%', '2/2'],
      ['mini-3', '40%', '50%', '1/2'],
      ['mac-1', '35%', '72%', '2/3'],
      ['mini-1', '20%', '40%', '1/2'],
      ['mini-2', 'not reported', '1/2'],
    ])
    // Every chart carries the guide at the same moment.
    expect([...document.querySelectorAll<HTMLElement>('.act-guide')].map((guide) => guide.style.left)).toEqual(Array.from({ length: 4 }, () => `${(50.5 / 240) * 100}%`))
    // Later, where mini-3 had gone: words, not a zero.
    move(200)
    expect(tipRows(tip()).find((row) => row[0] === 'mini-3')).toEqual(['mini-3', 'out of contact', '—'])
    expect(tip().querySelector('.act-words.act-lost')!.textContent).toBe('out of contact')
  })

  it('stands beside the guide at the pointer’s height, goes to the other side where there is no room, and stays inside the panel', async () => {
    await show(activityView(FIVE))
    // The guide for point 50 is at 201; the pop-up starts 14 to its right, centred on the pointer.
    move(50, 'mouse', 200)
    expect(tip().style.transform).toBe('translate(215px, 140px)')
    // Point 230: the guide is at 561 and 260 more would leave the panel, so it stands to the left.
    move(230, 'mouse', 200)
    expect(tip().style.transform).toBe('translate(287px, 140px)')
    // Near the top and the bottom it stops at the panel's edge.
    move(230, 'mouse', 10)
    expect(tip().style.transform).toBe('translate(287px, 4px)')
    move(230, 'mouse', 390)
    expect(tip().style.transform).toBe('translate(287px, 276px)')
  })

  it('goes when the pointer leaves the charts', async () => {
    await show(activityView(FIVE))
    move(50)
    fireEvent.pointerLeave(plots(), { pointerType: 'mouse' })
    expect(tip().hidden).toBe(true)
    expect(document.querySelector('.act')).not.toHaveClass('is-hover')
  })

  it('stops at eight hosts and says how many more there are', async () => {
    await show(activityView(Array.from({ length: 11 }, (_, k) => ({ id: `h${k}`, cpu: k / 20 }))))
    move(10)
    expect(tipRows(tip()).map((row) => row[0])).toEqual(['h10', 'h9', 'h8', 'h7', 'h6', 'h5', 'h4', 'h3'])
    expect(tip().querySelector('.act-tip-more')!.textContent).toBe('+ 3 more, less loaded — see Table')
  })

  it('under a selection says whose runners they are and that the queue is all hosts’; lines carry their colours; a longer window gives average and peak', async () => {
    await show((window) => activityView(FIVE, { window, waiting: 2 }), { at: '/?sel=h_mac,h_vm&win=24h' })
    move(120)
    expect(tip().querySelector('.act-tip-time')!.textContent).toMatch(/^[A-Z][a-z]{2} \d\d:\d\d · 5-minute point: average ↑peak$/)
    expect([...tip().querySelectorAll('.act-tip-fleet')].map((line) => line.textContent)).toEqual(['2 hosts:4 busy 0 starting · 1 idle of 5', '2 waiting(most 2)all hosts'])
    expect(tipRows(tip())).toEqual([['mac-1', '35% ↑45%', '72% ↑82%', '2/3'], ['vm-x64', '90% ↑100%', '60% ↑70%', '2/2']])
    expect([...tip().querySelectorAll<HTMLElement>('tbody .act-sw')].map((dot) => dot.style.background)).toEqual(['var(--act-l1)', 'var(--act-l2)'])
    expect(tip().querySelector('thead th')!.textContent).toBe('Host')
  })

  it('for one host gives its memory in GiB', async () => {
    await show(activityView(FIVE), { at: '/?sel=h_mac' })
    move(50)
    expect(tipRows(tip())).toEqual([['mac-1', '35%', '72% 23 GiB', '2/3']])
    expect(tip().querySelector('.act-tip-fleet')!.textContent).toBe('mac-1:2 busy 0 starting · 1 idle of 3')
  })

  it('from the keyboard: the arrows walk the guide from the newest point, Shift ten at a time, and Escape puts it away', async () => {
    const { clock } = await show(activityView(FIVE))
    const cpu = chart(/^CPU across/)
    expect(cpu).toHaveAttribute('tabindex', '0')
    cpu.focus()
    fireEvent.keyDown(cpu, { key: 'ArrowLeft' })
    expect(tip().hidden).toBe(false)
    expect(tip().querySelector('.act-tip-time')!.textContent).toBe('13:59:45')
    fireEvent.keyDown(cpu, { key: 'ArrowLeft', shiftKey: true })
    expect(tip().querySelector('.act-tip-time')!.textContent).toBe('13:57:15')
    fireEvent.keyDown(cpu, { key: 'ArrowRight' })
    expect(tip().querySelector('.act-tip-time')!.textContent).toBe('13:57:30')
    // There is no pointer to follow: it stands at the top of the charts, beside the guide.
    expect(tip().style.transform).toBe('translate(287px, 50px)')
    fireEvent.keyDown(cpu, { key: 'ArrowRight', shiftKey: true })
    fireEvent.keyDown(cpu, { key: 'ArrowRight', shiftKey: true })
    expect(tip().querySelector('.act-tip-time')!.textContent).toBe('13:59:45')
    // Said to a screen reader in one line, and only once the guide has rested for a moment.
    const said = () => document.querySelector('.act > [role="status"]')!.textContent
    expect(said()).toBe('')
    act(() => clock.advance(599))
    expect(said()).toBe('')
    act(() => clock.advance(1))
    expect(said()).toBe('13:59:45: 6 of 11 runners busy, 0 jobs waiting; highest CPU 90% on vm-x64.')
    fireEvent.keyDown(cpu, { key: 'ArrowLeft' })
    act(() => clock.advance(300))
    fireEvent.keyDown(cpu, { key: 'ArrowLeft' })
    act(() => clock.advance(599))
    expect(said()).toBe('13:59:45: 6 of 11 runners busy, 0 jobs waiting; highest CPU 90% on vm-x64.')
    act(() => clock.advance(1))
    expect(said()).toMatch(/^13:59:15: /)
    fireEvent.keyDown(cpu, { key: 'Escape' })
    expect(tip().hidden).toBe(true)
    expect(said()).toBe('')
  })

  it('by touch: a tap pins the guide and the numbers go under the charts; a drag moves it; a second tap in the same place, a tap elsewhere or "Release" lets it go', async () => {
    await show(activityView(FIVE))
    expect(pinnedBlock()).toBeNull()
    tap(50)
    // Under the charts, where a finger does not cover it; the floating one stays away.
    expect(tip().hidden).toBe(true)
    expect(pinnedBlock()!.querySelector('.act-tip-time')!.textContent).toBe('13:12:30')
    expect(tipRows(pinnedBlock()!)[0]).toEqual(['vm-x64', '90%', '60%', '2/2'])
    expect(document.querySelector('.act-plots')!.compareDocumentPosition(pinnedBlock()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.querySelector<HTMLElement>('.act-guide')!.style.left).toBe(`${(50.5 / 240) * 100}%`)
    // It stays when the finger lifts, and follows a finger that is dragged along the chart.
    const down = point(/CPU/, 60, 'touch')
    fireEvent.pointerDown(down.target, down.init)
    move(80, 'touch')
    move(120, 'touch')
    expect(pinnedBlock()!.querySelector('.act-tip-time')!.textContent).toBe('13:30:00')
    const up = point(/CPU/, 120, 'touch')
    fireEvent.pointerUp(up.target, up.init)
    expect(pinnedBlock()!.querySelector('.act-tip-time')!.textContent).toBe('13:30:00')
    // A finger passing over without touching down does nothing.
    move(10, 'touch')
    expect(pinnedBlock()!.querySelector('.act-tip-time')!.textContent).toBe('13:30:00')
    // A tap somewhere else on the charts moves it there.
    tap(200)
    expect(pinnedBlock()!.querySelector('.act-tip-time')!.textContent).toBe('13:50:00')
    // A second tap within three points of it releases.
    tap(202)
    expect(pinnedBlock()).toBeNull()
    expect(document.querySelector('.act')).not.toHaveClass('is-hover')
    // Pinned again, then a tap off the charts.
    tap(50)
    expect(pinnedBlock()).not.toBeNull()
    fireEvent.pointerDown(pinnedBlock()!, { pointerType: 'touch', bubbles: true })
    expect(pinnedBlock()).not.toBeNull()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'elsewhere' }), { pointerType: 'touch', bubbles: true })
    expect(pinnedBlock()).toBeNull()
    tap(50)
    fireEvent.click(within(pinnedBlock()!).getByRole('button', { name: 'Release' }))
    expect(pinnedBlock()).toBeNull()
  })

  it('a mouse that arrives after a touch takes the numbers back to the pointer', async () => {
    await show(activityView(FIVE))
    tap(50)
    move(60, 'mouse')
    expect(pinnedBlock()).toBeNull()
    expect(tip().hidden).toBe(false)
    expect(tip().querySelector('.act-tip-time')!.textContent).toBe('13:15:00')
  })

  it('is put away when the hosts, the window or the view change', async () => {
    await show((window) => activityView(FIVE, { window }))
    move(50)
    fireEvent.click(openSelector().getByRole('button', { name: 'Only mac-1' }))
    expect(tip().hidden).toBe(true)
    move(50)
    expect(tip().hidden).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    expect(tip().hidden).toBe(true)
  })
})
