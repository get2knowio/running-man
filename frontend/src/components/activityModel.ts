/**
 * What the Activity panel draws, worked out from the server's record (specs/012-activity-graphs). Nothing here
 * touches the page: it is sums, shapes and sentences, so that each can be checked without a browser.
 *
 * A value that was not recorded is null and stays null: it is never drawn, summed or said as zero.
 */
import { MAX_SAMPLE_AGE_MS, type ActivityHostView, type ActivityView, type ActivityWindow, type Series } from '../../../shared/activity'

export const WINDOW_TEXT: Record<ActivityWindow, { label: string; word: string; step: string; point: string | null }> = {
  '1h': { label: '1 h', word: 'the last hour', step: 'one point = 15 s', point: null },
  '24h': { label: '24 h', word: 'the last 24 hours', step: 'one point = 5 min: its average, and its peak', point: '5-minute' },
  '7d': { label: '7 d', word: 'the last 7 days', step: 'one point = 30 min: its average, and its peak', point: '30-minute' },
}

/** Lines that can be told apart by anyone, three at most: checked pair by pair in both themes (index.css has the values), and no fourth colour passed. */
export const LINE_COLOURS = ['var(--act-l1)', 'var(--act-l2)', 'var(--act-l3)'] as const
export const MAX_LINES = LINE_COLOURS.length
/** Rows the pop-up gives before it says how many more there are. */
export const TIP_ROWS = 8
const GIB = 1024 ** 3

export type Mode = 'one' | 'lines' | 'band'
/** The hosts chosen, by id; null is all of them, which is what the absence of a choice means. */
export type Selection = string[] | null

export const pct = (v: number | null | undefined): string => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`)
export const num = (v: number | null | undefined): string => (v === null || v === undefined ? '—' : String(Math.round(v * 10) / 10))
export const last = (series: Series): number | null => {
  for (let i = series.length - 1; i >= 0; i--) if (series[i] !== null) return series[i]!
  return null
}
export const maxOf = (series: Series): number | null => {
  let top: number | null = null
  for (const v of series) if (v !== null && (top === null || v > top)) top = v
  return top
}
export const meanOf = (series: Series): number | null => {
  let total = 0
  let count = 0
  for (const v of series) if (v !== null) { total += v; count++ }
  return count ? total / count : null
}
/** Where the newest recorded value of a series is; -1 when nothing is recorded. */
export const newest = (series: Series): number => series.findLastIndex((value) => value !== null)

/** A count as it stands now: a whole number of runners or jobs. */
export const nowCount = (series: Series): number | null => {
  const v = last(series)
  return v === null ? null : Math.round(v)
}

/** The selection a piece of text names, kept to hosts that exist, in the hosts' own order. None, or every one, is "all". */
export function readSelection(text: string | null | undefined, ids: string[]): Selection {
  const want = (text ?? '').split(',').filter((id) => ids.includes(id))
  return want.length === 0 || want.length === ids.length ? null : ids.filter((id) => want.includes(id))
}

export const modeOf = (selection: Selection, shown: number): Mode => (shown === 1 ? 'one' : selection !== null && shown <= MAX_LINES ? 'lines' : 'band')

/** A host keeps its colour for as long as it stays selected; a newly selected one takes the first that is free. */
export function assignColours(before: Record<string, number>, ids: string[]): Record<string, number> {
  const next: Record<string, number> = {}
  for (const id of ids) if (id in before) next[id] = before[id]!
  for (const id of ids) {
    if (id in next) continue
    const free = [0, 1, 2].find((slot) => !Object.values(next).includes(slot))
    if (free !== undefined) next[id] = free
  }
  return next
}

export const reports = (host: ActivityHostView): boolean => host.reporting === 'reported'
export const slotsOf = (host: ActivityHostView): number => Math.round(last(host.series.slots) ?? 0)
export const coresOf = (host: ActivityHostView): number | null => host.facts?.cores ?? null
export const memGiB = (host: ActivityHostView): number | null => (host.facts?.memTotalBytes ? host.facts.memTotalBytes / GIB : null)
export const gibText = (v: number): string => String(Math.round(v * 10) / 10)

export interface SystemRange {
  min: Series
  max: Series
  mean: Series
  /** The host whose value is the highest at each point. */
  hot: Array<string | null>
  count: number[]
}
export interface Aggregate {
  run: { busy: Series; starting: Series; idle: Series; cap: Series; slots: number }
  cpu: SystemRange
  mem: SystemRange
}

/** Whether a window's points are averages of many measurements, with a peak beside each. */
export const hasPeaks = (view: Pick<ActivityView, 'window'>): boolean => view.window !== '1h'

/** For how many points a host's last measurement stands for it among the others: a minute, and one point at least. */
export const standsFor = (view: Pick<ActivityView, 'stepMs'>): number => Math.max(1, Math.ceil(60_000 / view.stepMs))

/**
 * Sums over the hosts shown and, for CPU and memory, the least, the most and the mean over those that reported.
 * The mean is weighted by the machines' sizes (CPUs, memory), so it is the share of the whole that is in use;
 * the top of the range is the hosts' peak where a point covers more than one measurement.
 *
 * Hosts' measurements do not arrive together: each comes with its host's own poll, up to most of a minute after it
 * was taken. A mean over whichever hosts happen to have arrived at a point would leap between one machine's level and
 * another's. So at a point where some host has a measurement, a host in contact that has none there yet is counted
 * with its last one, for a minute at most; where no host has one the range has nothing, and is not drawn.
 */
export function aggregate(view: ActivityView, hosts: ActivityHostView[]): Aggregate {
  const n = view.points
  const peaks = hasPeaks(view)
  const sum = (name: 'busy' | 'starting' | 'idle'): Series =>
    Array.from({ length: n }, (_, i) => {
      let total: number | null = null
      for (const host of hosts) {
        const v = host.series[name][i] ?? null
        if (v !== null) total = (total ?? 0) + v
      }
      return total
    })
  const busy = sum('busy')
  const starting = sum('starting')
  const idle = sum('idle')
  // The edge of the room is what the hosts in contact are asked to keep, not the runners they have at the moment: a slot
  // whose runner is being replaced is still a slot. Runners still at work on a host that keeps fewer are never drawn above it.
  const cap = busy.map((v, i) => {
    if (v === null) return null
    let slots = 0
    for (const host of hosts) slots += (host.series.slots[i] ?? 0) * (host.series.contact[i] ?? 0)
    return Math.max(slots, v + (starting[i] ?? 0))
  })
  const system = (name: 'cpu' | 'mem', weight: (host: ActivityHostView) => number | null): SystemRange => {
    const out: SystemRange = { min: [], max: [], mean: [], hot: [], count: [] }
    const held = hosts.map((): { i: number; v: number; top: number } | null => null)
    const reach = standsFor(view)
    for (let i = 0; i < n; i++) {
      let lo: number | null = null
      let hi: number | null = null
      let hot: string | null = null
      let weights = 0
      let total = 0
      let count = 0
      const any = hosts.some((host) => (host.series[name][i] ?? null) !== null)
      hosts.forEach((host, k) => {
        let v = host.series[name][i] ?? null
        let top = v === null ? null : peaks ? (host.series[`${name}Peak`][i] ?? v) : v
        if (v !== null && top !== null) held[k] = { i, v, top }
        else {
          const before = held[k] ?? null
          const contact = host.series.contact[i] ?? null
          if (!any || before === null || i - before.i > reach || contact === null || contact < 0.5) return
          ;({ v, top } = before)
        }
        if (v === null || top === null) return
        const w = weight(host) ?? 1
        count++
        weights += w
        total += v * w
        if (lo === null || v < lo) lo = v
        if (hi === null || top > hi) { hi = top; hot = host.name }
      })
      out.min.push(lo)
      out.max.push(hi)
      out.mean.push(count ? total / weights : null)
      out.hot.push(hot)
      out.count.push(count)
    }
    return out
  }
  return { run: { busy, starting, idle, cap, slots: hosts.reduce((total, host) => total + slotsOf(host), 0) }, cpu: system('cpu', coresOf), mem: system('mem', memGiB) }
}

// ── Shapes. Each is drawn in a box as wide as the number of points and 100 high. ────────────────────────────
const y = (v: number, top: number) => (100 - (v / top) * 100).toFixed(1)

/** A line through the values, broken where nothing was recorded. */
export function linePath(series: Series, top: number): string {
  let d = ''
  let pen = false
  series.forEach((v, i) => {
    if (v === null) { pen = false; return }
    d += `${pen ? 'L' : 'M'}${i + 0.5} ${y(v, top)}`
    pen = true
  })
  return d
}

/**
 * A short stroke for each value that has nothing on either side. A line needs two points: without this a measurement
 * that stands alone — the first after a gap, the only one of a host just paired — would be in the record and not on the page.
 */
export function lonePath(series: Series, top: number): string {
  let d = ''
  series.forEach((v, i) => {
    if (v !== null && (series[i - 1] ?? null) === null && (series[i + 1] ?? null) === null) d += `M${i + 0.1} ${y(v, top)}H${i + 0.9}`
  })
  return d
}

/** The line as it is drawn: through the values, and a stroke for each that stands alone. */
export const strokePath = (series: Series, top: number): string => linePath(series, top) + lonePath(series, top)

export function areaPath(series: Series, top: number): string {
  let d = ''
  let start: number | null = null
  const close = (i: number) => {
    if (start !== null) d += `L${i - 0.5} 100L${start + 0.5} 100Z`
    start = null
  }
  series.forEach((v, i) => {
    if (v === null) return close(i)
    d += `${start === null ? 'M' : 'L'}${i + 0.5} ${y(v, top)}`
    if (start === null) start = i
  })
  close(series.length)
  return d
}

/** The area between two series, broken where either has nothing. */
export function bandPath(lo: Series, hi: Series): string {
  let d = ''
  let from: number | null = null
  const close = (to: number) => {
    if (from === null) return
    for (let i = to - 1; i >= from; i--) d += `L${i + 0.5} ${y(lo[i]!, 1)}`
    d += 'Z'
    from = null
  }
  hi.forEach((v, i) => {
    if (v === null || lo[i] === null || lo[i] === undefined) return close(i)
    d += `${from === null ? 'M' : 'L'}${i + 0.5} ${y(v, 1)}`
    if (from === null) from = i
  })
  close(hi.length)
  return d
}

/** Columns standing on one another, one per point: the layers from the bottom up. */
export function stackPaths(layers: Series[], top: number): string[] {
  const paths = layers.map(() => '')
  const n = layers[0]?.length ?? 0
  for (let i = 0; i < n; i++) {
    let below = 0
    layers.forEach((layer, k) => {
      const v = layer[i] ?? null
      if (v === null || v <= 0) return
      paths[k] += `M${i} ${y(below, top)}V${y(below + v, top)}h1.04V${y(below, top)}Z`
      below += v
    })
  }
  return paths
}

/** The stretches in which a host was out of contact for most of each point, as [from, to) pairs. */
export function gaps(contact: Series): Array<[number, number]> {
  const runs: Array<[number, number]> = []
  let from: number | null = null
  contact.forEach((c, i) => {
    const lost = c !== null && c < 0.5
    if (lost && from === null) from = i
    if (!lost && from !== null) { runs.push([from, i]); from = null }
  })
  if (from !== null) runs.push([from, contact.length])
  return runs
}

/** Names at the ends of the lines, kept apart where two lines end together. Positions are shares of the height, in percent. */
export function endLabels<T extends { y: number }>(ends: T[]): T[] {
  const sorted = [...ends].sort((p, q) => p.y - q.y)
  const gap = Math.min(24, 100 / Math.max(1, sorted.length))
  sorted.forEach((end, k) => {
    end.y = Math.max(k === 0 ? 4 : sorted[k - 1]!.y + gap, Math.min(end.y, 96 - (sorted.length - 1 - k) * gap))
  })
  return sorted
}

// ── Words ───────────────────────────────────────────────────────────────────────────────────────────────────
const two = (v: number) => String(v).padStart(2, '0')
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const clock = (t: Date, seconds: boolean) => `${two(t.getHours())}:${two(t.getMinutes())}${seconds ? `:${two(t.getSeconds())}` : ''}`

/** When a point began, in the reader's own time: to the second within the hour, with the day beyond it. */
export function whenText(view: Pick<ActivityView, 'window' | 'from' | 'stepMs'>, i: number): string {
  const t = new Date(view.from + i * view.stepMs)
  return view.window === '1h' ? clock(t, true) : `${DAYS[t.getDay()]} ${clock(t, false)}`
}

/** Five marks along the time axis: clock times within the hour, and how long ago beyond it. */
export function axisTicks(view: Pick<ActivityView, 'window' | 'from' | 'stepMs' | 'points'>): string[] {
  if (view.window === '24h') return ['−24 h', '−18 h', '−12 h', '−6 h', 'now']
  if (view.window === '7d') return ['−7 d', '−5¼ d', '−3½ d', '−1¾ d', 'now']
  const span = view.points * view.stepMs
  return [0, 1, 2, 3].map((k) => clock(new Date(view.from + (k * span) / 4), false)).concat('now')
}

export const isEmpty = (view: ActivityView): boolean =>
  view.fleet.busy.every((v) => v === null) && view.hosts.every((host) => host.series.contact.every((v) => v === null) && host.series.cpu.every((v) => v === null))

export interface TipRow {
  id: string
  name: string
  colour: string | null
  /** What stands in the place of the numbers, when there are none to give. */
  words: 'no record' | 'out of contact' | 'not reported' | null
  /** In the place of `not reported`, where the range above counts the host with its last measurement: "last reported 7% · 77%, 30 s ago". */
  last: string | null
  /** Its memory alone is the last one reported: how long ago. */
  memAgo: string | null
  cpu: string
  cpuPeak: string | null
  mem: string
  memPeak: string | null
  memGiB: string | null
  busy: string
}
/**
 * The measurement the range counts a host with at a point where its own has not arrived: its last one, by the rule
 * of `aggregate` (some host shown has one there, this one is in contact, and its last is at most a minute old).
 * Null where the host has its own value, or is not counted there at all.
 */
export function carried(view: ActivityView, hosts: ActivityHostView[], host: ActivityHostView, name: 'cpu' | 'mem', i: number): { v: number; ago: string } | null {
  const contact = host.series.contact[i] ?? null
  if ((host.series[name][i] ?? null) !== null || contact === null || contact < 0.5) return null
  if (!hosts.some((other) => (other.series[name][i] ?? null) !== null)) return null
  for (let j = i - 1; j >= Math.max(0, i - standsFor(view)); j--) {
    const v = host.series[name][j] ?? null
    if (v === null) continue
    const seconds = Math.round(((i - j) * view.stepMs) / 1000)
    return { v, ago: seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min` }
  }
  return null
}

export interface Tip {
  time: string
  /** "5-minute", "30-minute": what a point is, where it is an average. */
  point: string | null
  /** Whose runners the first line counts, under a selection. */
  scope: string | null
  runners: { busy: string; starting: string; idle: string; slots: number } | null
  /** `atLeast`: the newest count, when the server says it is a lower bound. */
  waiting: { now: string; most: string | null; allHosts: boolean; atLeast: boolean } | null
  heading: string
  rows: TipRow[]
  more: number
}

/** What the pop-up says of one moment: the time, the runners and the queue, then a row for each host shown. */
export function tipOf(view: ActivityView, hosts: ActivityHostView[], selection: Selection, colours: Record<string, number>, i: number): Tip {
  const mode = modeOf(selection, hosts.length)
  const a = aggregate(view, hosts)
  const peaks = hasPeaks(view)
  const at = (series: Series) => series[i] ?? null
  let rows = hosts.map((host) => ({ host, cpu: at(host.series.cpu) }))
  if (mode === 'band') rows = rows.sort((p, q) => (q.cpu ?? -1) - (p.cpu ?? -1))
  const more = Math.max(0, rows.length - TIP_ROWS)
  const shown = rows.slice(0, TIP_ROWS).map(({ host }): TipRow => {
    const contact = at(host.series.contact)
    const cpu = at(host.series.cpu)
    const mem = at(host.series.mem)
    const busy = at(host.series.busy)
    const slots = Math.round(at(host.series.slots) ?? slotsOf(host))
    const colour = mode === 'lines' && reports(host) && colours[host.id] !== undefined ? LINE_COLOURS[colours[host.id]!]! : null
    const size = memGiB(host)
    // What the range counts this host with where its own measurement has not arrived: said as that, not as "not reported".
    const [cpuWas, memWas] = reports(host) ? [carried(view, hosts, host, 'cpu', i), carried(view, hosts, host, 'mem', i)] : [null, null]
    const words = contact === null && cpu === null ? 'no record' : contact !== null && contact < 0.5 ? 'out of contact' : !reports(host) || (cpu === null && !cpuWas) ? 'not reported' : null
    return {
      id: host.id,
      name: host.name,
      colour,
      words,
      last: words === null && cpuWas ? `last reported ${pct(cpuWas.v)} · ${pct(mem ?? memWas?.v)}, ${cpuWas.ago} ago` : null,
      memAgo: words === null && !cpuWas && memWas ? `${pct(memWas.v)}, ${memWas.ago} ago` : null,
      cpu: pct(cpu),
      cpuPeak: peaks && cpu !== null ? pct(at(host.series.cpuPeak)) : null,
      mem: pct(mem),
      memPeak: peaks && mem !== null ? pct(at(host.series.memPeak)) : null,
      memGiB: mode === 'one' && mem !== null && size !== null ? gibText(mem * size) : null,
      busy: busy === null || words === 'no record' || words === 'out of contact' ? '—' : `${num(busy)}/${slots}`,
    }
  })
  const waiting = at(view.fleet.waiting)
  return {
    time: whenText(view, i),
    point: WINDOW_TEXT[view.window].point,
    scope: selection === null ? null : mode === 'one' ? hosts[0]!.name : `${hosts.length} hosts`,
    runners: at(a.run.busy) === null ? null : { busy: num(at(a.run.busy)), starting: num(at(a.run.starting)), idle: num(at(a.run.idle)), slots: a.run.slots },
    waiting: waiting === null ? null : { now: num(waiting), most: peaks ? num(at(view.fleet.waitingPeak)) : null, allHosts: selection !== null, atLeast: view.waitingAtLeast && i === newest(view.fleet.waiting) },
    heading: mode === 'band' && shown.length > 1 ? 'Host, busiest first' : 'Host',
    rows: shown,
    more,
  }
}

/** One line for a screen reader, said once the guide has come to rest. */
export function liveText(view: ActivityView, hosts: ActivityHostView[], i: number): string {
  const a = aggregate(view, hosts)
  const hot = a.cpu.hot[i] ?? null
  const waiting = view.fleet.waiting[i] ?? null
  return (
    `${whenText(view, i)}: ${num(a.run.busy[i] ?? null)} of ${a.run.slots} runners busy, ${waiting === null ? 'jobs waiting not known' : `${view.waitingAtLeast && i === newest(view.fleet.waiting) ? 'at least ' : ''}${num(waiting)} jobs waiting`}` +
    (hot ? `; highest CPU ${pct(a.cpu.max[i] ?? null)} on ${hot}.` : '.')
  )
}

/**
 * The record with a later answer joined on. The answer begins at the point that holds the moment asked after and
 * runs to now, so its first point replaces one already held; the window keeps its length and moves on with it.
 */
export function mergeTail(view: ActivityView, tail: ActivityView): ActivityView {
  if (tail.window !== view.window || tail.stepMs !== view.stepMs || tail.points >= view.points) return tail
  const kept = Math.round((tail.from - view.from) / view.stepMs)
  // Nothing in common with what is held (a long sleep): only a whole answer will do.
  if (kept < 0 || kept > view.points) return view
  const total = view.points
  const drop = Math.max(0, kept + tail.points - total)
  const join = (old: Series | undefined, next: Series): Series => {
    const before = old ? old.slice(drop, kept) : Array.from({ length: kept - drop }, () => null)
    return [...before, ...next].slice(-total)
  }
  const joinAll = <K extends string>(old: Record<K, Series> | undefined, next: Record<K, Series>): Record<K, Series> => {
    const out = {} as Record<K, Series>
    for (const key of Object.keys(next) as K[]) out[key] = join(old?.[key], next[key])
    return out
  }
  const points = Math.min(total, kept - drop + tail.points)
  return {
    ...tail,
    from: tail.from + tail.points * tail.stepMs - points * tail.stepMs,
    points,
    fleet: joinAll(view.fleet, tail.fleet),
    hosts: tail.hosts.map((host) => ({ ...host, series: joinAll(view.hosts.find((old) => old.id === host.id)?.series, host.series) })),
  }
}

/**
 * Where the next answer should begin: as far before the newest point held as a measurement can still arrive for.
 * A host's samples come with its next poll, tens of seconds after they were taken and minutes after an outage, and
 * the server places them at the moment they were taken — in points this page already holds as empty. Asking only for
 * the newest point would leave every one of them empty for as long as the page stays open.
 */
export const tailFrom = (view: ActivityView): number => view.from + (view.points - 1) * view.stepMs - MAX_SAMPLE_AGE_MS

/** Whether a worker is older than the first that measures its machine. Unknown versions are not called old. */
export function olderThan(version: string, least: string): boolean {
  const parse = (text: string) => /^(\d+)\.(\d+)\.(\d+)/.exec(text)?.slice(1).map(Number)
  const a = parse(version)
  const b = parse(least)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]!
  return false
}
