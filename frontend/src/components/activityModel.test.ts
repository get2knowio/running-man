import { describe, expect, it } from 'vitest'
import { activityView, FROM, tailOf } from '../test/activity'
import {
  aggregate, areaPath, assignColours, axisTicks, bandPath, endLabels, gaps, isEmpty, linePath, liveText, lonePath, mergeTail, modeOf, olderThan, readSelection, stackPaths, standsFor, strokePath, tailFrom, tipOf, whenText, carried } from './activityModel'

describe('which hosts are shown, and how', () => {
  const ids = ['a', 'b', 'c', 'd', 'e']
  it('reads a selection from text, keeps only hosts that exist, in the hosts’ order; none or every one is "all"', () => {
    expect(readSelection('c,a', ids)).toEqual(['a', 'c'])
    expect(readSelection('c,gone', ids)).toEqual(['c'])
    expect(readSelection('', ids)).toBeNull()
    expect(readSelection(null, ids)).toBeNull()
    expect(readSelection('gone', ids)).toBeNull()
    expect(readSelection('a,b,c,d,e', ids)).toBeNull()
  })
  it('one host has its own numbers, two or three a line each, and all or four and more the range', () => {
    expect(modeOf(['a'], 1)).toBe('one')
    expect(modeOf(['a', 'b'], 2)).toBe('lines')
    expect(modeOf(['a', 'b', 'c'], 3)).toBe('lines')
    expect(modeOf(['a', 'b', 'c', 'd'], 4)).toBe('band')
    expect(modeOf(null, 3)).toBe('band')
    // A pool of one host is that host.
    expect(modeOf(null, 1)).toBe('one')
  })
  it('a host keeps its colour while it stays selected, and a new one takes the first that is free', () => {
    const first = assignColours({}, ['a', 'b', 'c'])
    expect(first).toEqual({ a: 0, b: 1, c: 2 })
    const without = assignColours(first, ['b', 'c'])
    expect(without).toEqual({ b: 1, c: 2 })
    expect(assignColours(without, ['b', 'c', 'e'])).toEqual({ b: 1, c: 2, e: 0 })
  })
  it('knows a worker older than the first that measures, and does not call an unreadable version old', () => {
    expect(olderThan('0.8.2', '0.9.0')).toBe(true)
    expect(olderThan('0.9.0', '0.9.0')).toBe(false)
    expect(olderThan('0.10.0', '0.9.0')).toBe(false)
    expect(olderThan('dev', '0.9.0')).toBe(false)
  })
})

describe('sums and ranges over the hosts shown', () => {
  it('adds the runners, and gives the least, the most and the mean weighted by the machines’ sizes', () => {
    const view = activityView([
      { id: 'big', cores: 12, memGiB: 48, slots: 4, busy: 3, cpu: 0.5, mem: 0.25 },
      { id: 'small', cores: 4, memGiB: 16, slots: 2, busy: 1, starting: 1, idle: 0, cpu: 0.9, mem: 0.75 },
    ])
    const a = aggregate(view, view.hosts)
    expect(a.run.slots).toBe(6)
    expect([a.run.busy[0], a.run.starting[0], a.run.idle[0], a.run.cap[0]]).toEqual([4, 1, 1, 6])
    expect([a.cpu.min[0], a.cpu.max[0], a.cpu.hot[0], a.cpu.count[0]]).toEqual([0.5, 0.9, 'small', 2])
    // (0.5 × 12 + 0.9 × 4) / 16, not the plain average 0.7.
    expect(a.cpu.mean[0]).toBeCloseTo(0.6, 10)
    expect(a.mem.mean[0]).toBeCloseTo((0.25 * 48 + 0.75 * 16) / 64, 10)
  })
  it('draws the edge of the room at what the hosts in contact are asked to keep: flat while a runner is replaced, a step when a host goes quiet or keeps fewer', () => {
    const view = activityView([
      // At point 10 a runner has ended and its replacement is not counted yet: one runner fewer, the same three slots.
      { id: 'a', slots: 3, busy: 1, idle: (i) => (i === 10 ? 1 : 2) },
      // Out of contact from point 100, with a runner the server still holds as busy.
      { id: 'b', slots: 2, busy: 1, idle: (i) => (i < 100 ? 1 : 0), contact: (i) => (i < 100 ? 1 : 0) },
    ])
    view.hosts[0]!.series.slots = view.hosts[0]!.series.slots.map((v, i) => (i >= 200 ? 1 : v))
    const a = aggregate(view, view.hosts)
    expect([a.run.cap[9], a.run.cap[10], a.run.cap[11]]).toEqual([5, 5, 5])
    expect([a.run.cap[99], a.run.cap[100]]).toEqual([5, 3])
    // Lowered to one slot from point 200; the busy runner of the quiet host is still drawn inside the room.
    expect([a.run.cap[199], a.run.cap[200]]).toEqual([3, 2])
  })
  it('leaves out a host with nothing recorded, and says nothing — not zero — where no host has anything', () => {
    const view = activityView([
      { id: 'a', cpu: (i) => (i < 100 ? 0.4 : null), busy: (i) => (i < 100 ? 2 : null), contact: (i) => (i < 100 ? 1 : 0) },
      { id: 'old', reporting: false, busy: (i) => (i < 100 ? 1 : null) },
    ])
    const a = aggregate(view, view.hosts)
    expect([a.cpu.count[0], a.cpu.mean[0], a.run.busy[0]]).toEqual([1, 0.4, 3])
    expect([a.cpu.count[150], a.cpu.mean[150], a.cpu.min[150], a.cpu.max[150], a.cpu.hot[150], a.run.busy[150], a.run.cap[150]]).toEqual([0, null, null, null, null, null, null])
  })
  it('does not leap to one machine’s level where the other’s measurements have not arrived yet: a host in contact is counted with its last, for a minute at most', () => {
    // Each host's samples come with its own poll. At the newest points one has arrived and the other has not.
    const view = activityView([
      { id: 'small', cores: 4, memGiB: 8, cpu: 0.02, mem: (i) => (i <= 236 ? 0.07 : null) },
      { id: 'big', cores: 16, memGiB: 32, cpu: 0.1, mem: (i) => (i <= 238 && i !== 200 ? 0.77 : null) },
    ])
    const a = aggregate(view, view.hosts)
    const both = (0.07 * 8 + 0.77 * 32) / 40
    expect(standsFor(view)).toBe(4)
    // 237 and 238: only the big host has arrived. The mean stays where it was, and the range still spans both.
    for (const i of [236, 237, 238]) {
      expect(a.mem.mean[i]).toBeCloseTo(both, 10)
      expect([a.mem.min[i], a.mem.max[i], a.mem.hot[i], a.mem.count[i]]).toEqual([0.07, 0.77, 'big', 2])
    }
    // One point the big host missed in the middle: the mean does not fall to the small host's 7 % and come back.
    expect(a.mem.mean[200]).toBeCloseTo(both, 10)
    // Where no host has anything, nothing is said: the last measurements are not drawn on to "now".
    expect([a.mem.mean[239], a.mem.min[239], a.mem.max[239], a.mem.count[239]]).toEqual([null, null, null, 0])
    // CPU, which every host has at every point, is as it was.
    expect(a.cpu.mean[239]).toBeCloseTo((0.02 * 4 + 0.1 * 16) / 20, 10)
  })
  it('the pop-up says of such a host what the range counts it with: its last measurement and how old it is, and "not reported" only where the range does not count it', () => {
    const view = activityView([
      { id: 'small', cores: 4, memGiB: 8, cpu: (i) => (i <= 236 ? 0.02 : null), mem: (i) => (i <= 236 ? 0.07 : null) },
      { id: 'big', cores: 16, memGiB: 32, cpu: (i) => (i <= 238 ? 0.1 : null), mem: (i) => (i <= 238 && i !== 200 ? 0.77 : null) },
    ])
    const a = aggregate(view, view.hosts)
    const row = (i: number, id: string) => tipOf(view, view.hosts, null, {}, i).rows.find((entry) => entry.id === id)!
    // 238: the range counts both hosts; the small one's newest is two points (30 s) old.
    expect(a.cpu.count[238]).toBe(2)
    expect(carried(view, view.hosts, view.hosts[0]!, 'cpu', 238)).toEqual({ v: 0.02, ago: '30 s' })
    expect(row(238, 'small')).toMatchObject({ words: null, last: 'last reported 2% · 7%, 30 s ago' })
    expect(row(238, 'big')).toMatchObject({ words: null, last: null, memAgo: null, cpu: '10%', mem: '77%' })
    // One measurement of one host missing in the middle: that cell alone says it is the last one.
    expect(row(200, 'big')).toMatchObject({ words: null, last: null, cpu: '10%', memAgo: '77%, 15 s ago' })
    // 239: nothing has arrived from anybody; the range has nothing, and neither host is given a number.
    expect(a.cpu.count[239]).toBe(0)
    expect([row(239, 'small').words, row(239, 'big').words]).toEqual(['not reported', 'not reported'])
    expect(row(239, 'small').last).toBeNull()
    // Wherever the pop-up carries a value the range counts that host, and nowhere else.
    for (let i = 0; i < view.points; i++) {
      const said = view.hosts.filter((host) => (host.series.cpu[i] ?? null) !== null || carried(view, view.hosts, host, 'cpu', i) !== null).length
      expect([i, said]).toEqual([i, a.cpu.count[i]!])
    }
  })
  it('stops counting a host with its last measurement after a minute, at once when it is out of contact, and never across a stretch the server kept no record of', () => {
    const quiet = activityView([
      { id: 'a', mem: 0.2, memGiB: 16 },
      { id: 'stopped', mem: (i) => (i < 100 ? 0.8 : null), memGiB: 16 },
      { id: 'lost', mem: (i) => (i < 50 ? 0.6 : null), memGiB: 16, contact: (i) => (i < 50 ? 1 : 0) },
      { id: 'norecord', mem: (i) => (i < 150 ? 0.4 : null), memGiB: 16, contact: (i) => (i < 150 ? 1 : null) },
    ])
    const a = aggregate(quiet, quiet.hosts)
    expect([a.mem.count[49], a.mem.count[50]]).toEqual([4, 3])
    expect([a.mem.count[99], a.mem.count[103], a.mem.count[104]]).toEqual([3, 3, 2])
    expect(a.mem.max[104]).toBe(0.4)
    expect([a.mem.count[149], a.mem.count[150]]).toEqual([2, 1])
    // A day's point is five minutes wide: the last one stands for one point, no more.
    const day = activityView([{ id: 'a', mem: 0.2 }, { id: 'b', mem: (i) => (i < 286 ? 0.8 : null) }], { window: '24h' })
    expect(standsFor(day)).toBe(1)
    const d = aggregate(day, day.hosts)
    expect([d.mem.count[285], d.mem.count[286], d.mem.count[287]]).toEqual([2, 2, 1])
    // The top of the range is still the peak of the point the measurement came from.
    expect(d.mem.max[286]).toBeCloseTo(0.9, 10)
  })
  it('takes the top of the range from the hosts’ peaks where a point is an average', () => {
    const view = activityView([{ id: 'a', cpu: 0.3, peakOver: 0.4 }, { id: 'b', cpu: 0.5, peakOver: 0.05 }], { window: '24h' })
    const a = aggregate(view, view.hosts)
    expect([a.cpu.min[0], a.cpu.hot[0]]).toEqual([0.3, 'a'])
    expect(a.cpu.max[0]).toBeCloseTo(0.7, 10)
  })
})

describe('shapes', () => {
  it('breaks a line and an area where nothing was recorded, and never draws through the gap', () => {
    expect(linePath([0.5, 1, null, 0], 1)).toBe('M0.5 50.0L1.5 0.0M3.5 100.0')
    expect(areaPath([0.5, null, 1], 1)).toBe('M0.5 50.0L0.5 100L0.5 100ZM2.5 0.0L2.5 100L2.5 100Z')
    expect(bandPath([0.2, null, 0.1, 0.1], [0.6, 0.9, 0.5, null])).toBe('M0.5 40.0L0.5 80.0ZM2.5 50.0L2.5 90.0Z')
    expect(linePath([null, null], 1)).toBe('')
  })
  it('draws a value that stands alone as a short stroke: a line needs two points, and a measurement must not be invisible', () => {
    expect(lonePath([0.5, 1, null, 0], 1)).toBe('M3.1 100.0H3.9')
    expect(lonePath([0.25, null, 0.5, 0.5, null, null, 1, null], 1)).toBe('M0.1 75.0H0.9M6.1 0.0H6.9')
    expect(lonePath([0.5, 0.5], 1)).toBe('')
    expect(lonePath([null], 1)).toBe('')
    expect(strokePath([0.5, 1, null, 0], 1)).toBe('M0.5 50.0L1.5 0.0M3.5 100.0M3.1 100.0H3.9')
  })
  it('stands the starting runners on the busy ones, a column per point', () => {
    const [busy, starting] = stackPaths([[1, null, 0], [1, 2, 0]], 4)
    expect(busy).toBe('M0 100.0V75.0h1.04V100.0Z')
    expect(starting).toBe('M0 75.0V50.0h1.04V75.0ZM1 100.0V50.0h1.04V100.0Z')
  })
  it('finds the stretches out of contact, and not the ones with no record at all', () => {
    expect(gaps([1, 0, 0.2, 1, null, 0.4])).toEqual([[1, 3], [5, 6]])
    expect(gaps([null, null])).toEqual([])
  })
  it('keeps the names at the line ends apart, and inside the chart', () => {
    const placed = endLabels([{ y: 50, id: 'a' }, { y: 51, id: 'b' }, { y: 99, id: 'c' }])
    expect(placed.map((end) => end.id)).toEqual(['a', 'b', 'c'])
    expect(placed[1]!.y - placed[0]!.y).toBeGreaterThanOrEqual(24)
    expect(placed[2]!.y - placed[1]!.y).toBeGreaterThanOrEqual(24)
    expect(placed[0]!.y).toBeGreaterThanOrEqual(4)
    expect(placed[2]!.y).toBeLessThanOrEqual(96)
  })
})

describe('words', () => {
  it('names a moment to the second within the hour, and by its day beyond it', () => {
    expect(whenText({ window: '1h', from: FROM, stepMs: 15_000 }, 50)).toBe('13:12:30')
    expect(whenText({ window: '24h', from: FROM, stepMs: 300_000 }, 1)).toBe('Tue 13:05')
    expect(axisTicks({ window: '1h', from: FROM, stepMs: 15_000, points: 240 })).toEqual(['13:00', '13:15', '13:30', '13:45', 'now'])
    expect(axisTicks({ window: '7d', from: FROM, stepMs: 1_800_000, points: 336 })).toEqual(['−7 d', '−5¼ d', '−3½ d', '−1¾ d', 'now'])
  })
  it('the pop-up puts the busiest host first, stops at eight and says how many more', () => {
    const view = activityView(Array.from({ length: 11 }, (_, k) => ({ id: `h${k}`, cpu: k / 20 })), { waiting: 3 })
    const tip = tipOf(view, view.hosts, null, {}, 10)
    expect(tip.heading).toBe('Host, busiest first')
    expect(tip.rows.map((row) => row.name)).toEqual(['h10', 'h9', 'h8', 'h7', 'h6', 'h5', 'h4', 'h3'])
    expect(tip.more).toBe(3)
    expect(tip.rows[0]).toMatchObject({ cpu: '50%', cpuPeak: null, mem: '50%', memGiB: null, busy: '1/2', words: null, colour: null })
    expect(tip.runners).toEqual({ busy: '11', starting: '0', idle: '11', slots: 22 })
    expect(tip.waiting).toEqual({ now: '3', most: null, allHosts: false, atLeast: false })
    expect(tip.scope).toBeNull()
  })
  it('the pop-up uses words where there is no number: no record, out of contact, not reported', () => {
    const view = activityView([
      { id: 'ok' },
      { id: 'gone', contact: 0, cpu: null, mem: null, busy: 0 },
      { id: 'old', reporting: false },
      { id: 'new', contact: null, cpu: null, mem: null, busy: null, idle: null },
    ], { waiting: null })
    const tip = tipOf(view, view.hosts, null, {}, 0)
    expect(Object.fromEntries(tip.rows.map((row) => [row.name, [row.words, row.busy]]))).toEqual({ ok: [null, '1/2'], gone: ['out of contact', '—'], old: ['not reported', '1/2'], new: ['no record', '—'] })
    expect(tip.waiting).toBeNull()
  })
  it('for one host the pop-up gives memory in GiB too; for two or three, each line’s colour; under a selection it says whose runners and that waiting is all hosts', () => {
    const view = activityView([{ id: 'a', memGiB: 32, mem: 0.5 }, { id: 'b' }, { id: 'c' }], { window: '24h', waiting: 2 })
    const one = tipOf(view, [view.hosts[0]!], ['a'], {}, 0)
    expect(one.rows[0]).toMatchObject({ mem: '50%', memPeak: '60%', memGiB: '16' })
    expect([one.scope, one.point, one.heading]).toEqual(['a', '5-minute', 'Host'])
    expect(one.waiting).toEqual({ now: '2', most: '2', allHosts: true, atLeast: false })
    const two = tipOf(view, view.hosts.slice(0, 2), ['a', 'b'], { a: 2, b: 0 }, 0)
    expect(two.rows.map((row) => [row.name, row.colour])).toEqual([['a', 'var(--act-l3)'], ['b', 'var(--act-l1)']])
    expect(two.scope).toBe('2 hosts')
  })
  it('one line for a screen reader', () => {
    const view = activityView([{ id: 'a', cpu: 0.4 }, { id: 'b', cpu: 0.8 }], { waiting: 2 })
    expect(liveText(view, view.hosts, 50)).toBe('13:12:30: 2 of 4 runners busy, 2 jobs waiting; highest CPU 80% on b.')
  })
  it('tells a record with nothing in it from one with a host out of contact', () => {
    expect(isEmpty(activityView([{ id: 'a', cpu: null, mem: null, busy: null, idle: null, starting: null, contact: null }]))).toBe(true)
    expect(isEmpty(activityView([{ id: 'a', cpu: null, mem: null, busy: null, idle: null, starting: null, contact: 0 }]))).toBe(false)
  })
})

describe('joining a later answer on', () => {
  it('replaces the newest point held, adds the new ones, and moves the window on by as many', () => {
    const view = activityView([{ id: 'a', cpu: (i) => i / 1000 }], { waiting: (i) => i })
    // Asked from fifteen minutes before the newest point held: that is how old a measurement may be when it arrives.
    expect(tailFrom(view)).toBe(FROM + 239 * 15_000 - 15 * 60_000)
    // Two new points since: the answer holds the point asked after and the two that followed.
    const tail = tailOf(view, 2, 3, (t) => ({ ...t, fleet: { ...t.fleet, waiting: [900, 901, 902] } }))
    const merged = mergeTail(view, tail)
    expect([merged.points, merged.from]).toEqual([240, FROM + 2 * 15_000])
    expect(merged.fleet.waiting.slice(0, 2)).toEqual([2, 3])
    expect(merged.fleet.waiting.slice(-4)).toEqual([238, 900, 901, 902])
    expect(merged.hosts[0]!.series.cpu).toHaveLength(240)
    expect(merged.hosts[0]!.series.cpu[0]).toBe(0.002)
  })
  it('shows a measurement that arrives after its point was first fetched: a host’s samples come with its next poll, placed back at the moment they were taken', () => {
    // As the server first answered: the host's last three points are still empty — its poll had not come.
    const first = activityView([{ id: 'a', cpu: (i) => (i < 237 ? 0.4 : null), mem: (i) => (i < 237 ? 0.5 : null) }])
    // Fifteen seconds on the poll has come, and after an outage it also brought samples eight minutes old.
    const later = activityView([{ id: 'a', cpu: (i) => (i < 239 ? 0.4 : null), mem: (i) => (i < 239 ? 0.5 : null) }], { from: FROM + 15_000 })
    later.hosts[0]!.series.cpu[205] = 0.9
    // What the server gives for the question the page puts: every point from the one that holds `after`.
    const asked = tailFrom(first)
    const count = Math.round((later.from + later.points * later.stepMs - asked) / later.stepMs)
    const merged = mergeTail(first, tailOf(later, 0, count))
    expect(merged.from).toBe(later.from)
    expect(merged.hosts[0]!.series.cpu).toEqual(later.hosts[0]!.series.cpu)
    expect(merged.hosts[0]!.series.mem.slice(-5)).toEqual([0.5, 0.5, 0.5, 0.5, null])
    // And nothing older than a measurement can be is asked for again.
    expect(count).toBe(62)
  })
  it('a host that appears has nothing before it appeared, and one that went is gone', () => {
    const view = activityView([{ id: 'a' }, { id: 'went' }])
    const tail = tailOf(activityView([{ id: 'a' }, { id: 'came', cpu: 0.9 }]), 1, 2)
    const merged = mergeTail(view, tail)
    expect(merged.hosts.map((host) => host.id)).toEqual(['a', 'came'])
    const came = merged.hosts[1]!.series.cpu
    expect(came).toHaveLength(240)
    expect([came[0], came[237], came[238], came[239]]).toEqual([null, null, 0.9, 0.9])
  })
  it('takes a whole answer as it is, and keeps what it has when the answer does not meet it', () => {
    const view = activityView([{ id: 'a' }])
    const whole = activityView([{ id: 'a', cpu: 0.9 }], { from: FROM + 60_000 })
    expect(mergeTail(view, whole)).toBe(whole)
    const far = tailOf(view, 500, 2)
    expect(mergeTail(view, far)).toBe(view)
    const other = tailOf(activityView([{ id: 'a' }], { window: '24h' }), 1, 2)
    expect(mergeTail(view, other)).toBe(other)
  })
})
