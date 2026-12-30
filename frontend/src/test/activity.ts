import type { ActivityHostView, ActivityView, ActivityWindow, Series } from '../../../shared/activity'
import type { ActivityApi } from '../api/activity'
import type { ActivityTimers } from '../components/ActivityPanel'

const SHAPE: Record<ActivityWindow, { points: number; stepMs: number }> = { '1h': { points: 240, stepMs: 15_000 }, '24h': { points: 288, stepMs: 300_000 }, '7d': { points: 336, stepMs: 1_800_000 } }
/** The start of the first point of a one-hour record: 13:00:00 on a Tuesday, in whatever zone the test runs. */
export const FROM = new Date(2026, 11, 29, 13, 0, 0).getTime()
const GIB = 1024 ** 3
type Fill = number | null | ((i: number) => number | null)
/** What the sketch says, where it says anything: null is said (nothing recorded), and only silence takes the usual value. */
const said = (value: Fill | undefined, usual: Fill): Fill => (value === undefined ? usual : value)
const fill = (points: number, value: Fill): Series => Array.from({ length: points }, (_, i) => (typeof value === 'function' ? value(i) : value))

export interface HostSketch {
  id: string
  name?: string
  os?: 'darwin' | 'linux'
  inContact?: boolean
  reporting?: boolean
  workerVersion?: string
  cores?: number
  memGiB?: number
  slots?: number
  busy?: Fill
  starting?: Fill
  idle?: Fill
  cpu?: Fill
  mem?: Fill
  contact?: Fill
  disk?: Fill
  /** How far a point's peak stands above its average, in the longer windows. */
  peakOver?: number
}

export function activityHost(sketch: HostSketch, window: ActivityWindow = '1h'): ActivityHostView {
  const { points } = SHAPE[window]
  const reporting = sketch.reporting ?? true
  const slots = sketch.slots ?? 2
  const busy = fill(points, said(sketch.busy, 1))
  const cpu = reporting ? fill(points, said(sketch.cpu, 0.4)) : fill(points, null)
  const mem = reporting ? fill(points, said(sketch.mem, 0.5)) : fill(points, null)
  const over = (series: Series) => series.map((v) => (v === null ? null : Math.min(1, v + (sketch.peakOver ?? 0.1))))
  return {
    id: sketch.id,
    name: sketch.name ?? sketch.id,
    os: sketch.os ?? 'linux',
    inContact: sketch.inContact ?? true,
    workerVersion: sketch.workerVersion ?? '0.9.0',
    reporting: reporting ? 'reported' : 'not_reported',
    facts: reporting
      ? { reportedAt: FROM, cores: sketch.cores ?? 8, memTotalBytes: (sketch.memGiB ?? 16) * GIB, diskTotalBytes: sketch.os === 'darwin' ? null : 80 * GIB, engine: { cpus: sketch.os === 'darwin' ? 6 : null, memoryBytes: sketch.os === 'darwin' ? 12 * GIB : null }, sources: { cpu: 'proc', memory: 'proc', disk: null } }
      : null,
    series: {
      contact: fill(points, said(sketch.contact, 1)),
      slots: fill(points, slots),
      busy,
      busyPeak: busy.map((v) => (v === null ? null : Math.ceil(v))),
      idle: fill(points, said(sketch.idle, (i) => (busy[i] === null ? null : slots - busy[i]!))),
      starting: fill(points, said(sketch.starting, 0)),
      cpu,
      cpuPeak: over(cpu),
      mem,
      memPeak: over(mem),
      disk: fill(points, said(sketch.disk, sketch.os === 'darwin' || !reporting ? null : 0.58)),
    },
  }
}

export function activityView(hosts: HostSketch[], options: { window?: ActivityWindow; waiting?: Fill; from?: number } = {}): ActivityView {
  const window = options.window ?? '1h'
  const { points, stepMs } = SHAPE[window]
  const built = hosts.map((host) => activityHost(host, window))
  const sum = (name: 'slots' | 'busy' | 'idle' | 'starting' | 'busyPeak'): Series =>
    Array.from({ length: points }, (_, i) => built.reduce<number | null>((total, host) => (host.series[name][i] === null ? total : (total ?? 0) + host.series[name][i]!), null))
  const waiting = fill(points, said(options.waiting, 0))
  const from = options.from ?? FROM
  return {
    window, from, stepMs, points, generatedAt: from + points * stepMs - 1, minWorker: '0.9.0', waitingAtLeast: false,
    fleet: { slots: sum('slots'), busy: sum('busy'), busyPeak: sum('busyPeak'), idle: sum('idle'), starting: sum('starting'), waiting, waitingPeak: waiting },
    hosts: built,
  }
}

/** Just after an upgrade: the hosts are known and nothing has been recorded of them. */
export function emptyActivity(hosts: HostSketch[] = []): ActivityView {
  const view = activityView(hosts.map((host) => ({ ...host, busy: null, idle: null, starting: null, cpu: null, mem: null, contact: null, disk: null })), { waiting: null })
  return { ...view, hosts: view.hosts.map((host) => ({ ...host, reporting: 'not_reported', facts: null })) }
}

/** The last `count` points of a record moved on by `moved` points, as the server answers `after=`. */
export function tailOf(view: ActivityView, moved: number, count: number, change: (view: ActivityView) => ActivityView = (same) => same): ActivityView {
  const from = view.from + (view.points + moved - count) * view.stepMs
  const cut = (series: Series) => [...series, ...Array.from({ length: moved }, () => series[series.length - 1] ?? null)].slice(-count)
  const all = <K extends string>(record: Record<K, Series>) => Object.fromEntries(Object.entries<Series>(record).map(([key, series]) => [key, cut(series)])) as Record<K, Series>
  return change({ ...view, from, points: count, fleet: all(view.fleet), hosts: view.hosts.map((host) => ({ ...host, series: all(host.series) })) })
}

/** An API that answers from what it is given and remembers what it was asked. */
export function fakeActivityApi(answer: ActivityView | ((window: ActivityWindow, after: number | undefined) => ActivityView | Promise<ActivityView>)) {
  const calls: Array<{ window: ActivityWindow; after: number | undefined }> = []
  const state = { answer }
  const api: ActivityApi = {
    async activity(window, after) {
      calls.push({ window, after })
      return typeof state.answer === 'function' ? state.answer(window, after) : state.answer
    },
  }
  return { api, calls, state }
}

/** Time that passes only when the test says so. */
export function manualTimers() {
  let now = 0
  let next = 1
  const waiting = new Map<number, { at: number; every: number | null; run: () => void }>()
  const add = (ms: number, every: number | null, run: () => void) => {
    const id = next++
    waiting.set(id, { at: now + ms, every, run })
    return () => { waiting.delete(id) }
  }
  const timers: ActivityTimers = { every: (ms, run) => add(ms, ms, run), after: (ms, run) => add(ms, null, run) }
  return {
    timers,
    pending: () => waiting.size,
    advance(ms: number) {
      const until = now + ms
      for (;;) {
        const due = [...waiting.entries()].filter(([, entry]) => entry.at <= until).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        const [id, entry] = due
        now = entry.at
        if (entry.every === null) waiting.delete(id)
        else entry.at += entry.every
        entry.run()
      }
      now = until
    },
  }
}

export function memoryStorage(start: Record<string, string> = {}) {
  const held = new Map(Object.entries(start))
  return { getItem: (key: string) => held.get(key) ?? null, setItem: (key: string, value: string) => void held.set(key, value), held }
}
