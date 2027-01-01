import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { asOf } from './landscapeText'
import { useSearchParams } from 'react-router-dom'
import { ACTIVITY_WINDOWS, LOW_SPACE_BYTES, type HostSpace, type ActivityHostView, type ActivityView, type ActivityWindow } from '../../../shared/activity'
import { activityApi, type ActivityApi } from '../api/activity'
import { errorText, isConnectionProblem } from '../api/client'
import { usePolling } from '../api/poll'
import { useAppState } from '../context/appStateStore'
import {
  aggregate, areaPath, assignColours, axisTicks, bandPath, coresOf, endLabels, gaps, gibText, hasPeaks, isEmpty, last, LINE_COLOURS, liveText, maxOf, meanOf, memGiB,
  mergeTail, modeOf, nowCount, num, olderThan, pct, readSelection, reports, slotsOf, stackPaths, strokePath, tailFrom, tipOf, WINDOW_TEXT,
  type Aggregate, type Mode, type Selection, type Tip,
} from './activityModel'
import { hostRuns } from './hostText'

/** Time, as the panel asks for it: given, so that a test can make it pass. */
export interface ActivityTimers {
  every(ms: number, run: () => void): () => void
  after(ms: number, run: () => void): () => void
}
const realTimers: ActivityTimers = {
  every: (ms, run) => { const id = window.setInterval(run, ms); return () => window.clearInterval(id) },
  after: (ms, run) => { const id = window.setTimeout(run, ms); return () => window.clearTimeout(id) },
}
type Kept = Pick<Storage, 'getItem' | 'setItem'>
const browserStorage = (): Kept | null => { try { return window.localStorage } catch { return null } }

export const REFRESH_MS = 15_000
const REST_MS = 600
const KEY = { sel: 'rm.activity.hosts', win: 'rm.activity.window', hidden: 'rm.activity.hidden' }
const PHONE = '(max-width: 760px)'
const isWindow = (text: string | null | undefined): text is ActivityWindow => (ACTIVITY_WINDOWS as readonly string[]).includes(text ?? '')
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

interface Pick_ { hosts: ActivityHostView[]; all: boolean; mode: Mode; colours: Record<string, number> }

/**
 * The pool's activity over time, at the top of the dashboard: runners, jobs waiting, and what the work costs the
 * machines (specs/012-activity-graphs, layout D). It shows every host until some are chosen. It asks the server for
 * the record when opened and for what is new every 15 seconds while the page is visible; nothing of it travels on
 * the snapshot or the event stream.
 */
export default function ActivityPanel({ api = activityApi, timers = realTimers, storage = browserStorage() }: { api?: ActivityApi; timers?: ActivityTimers; storage?: Kept | null }) {
  const { snapshot } = useAppState()
  const [params, setParams] = useSearchParams()
  const keep = useCallback((key: string, value: string) => { try { storage?.setItem(key, value) } catch { /* private browsing: not remembered */ } }, [storage])
  const kept = (key: string) => { try { return storage?.getItem(key) ?? null } catch { return null } }

  // The address wins over what was remembered: a link shows what its sender saw.
  const [win, setWin] = useState<ActivityWindow>(() => { const asked = params.get('win'); const before = kept(KEY.win); return isWindow(asked) ? asked : isWindow(before) ? before : '1h' })
  const [wanted, setWanted] = useState<string>(() => (params.has('sel') ? params.get('sel') ?? '' : kept(KEY.sel) ?? ''))
  const [hidden, setHidden] = useState(() => kept(KEY.hidden) === '1')
  const [table, setTable] = useState(false)
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<ActivityView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [pinned, setPinned] = useState(false)
  const [block, setBlock] = useState(false)
  const [live, setLive] = useState('')

  const rootRef = useRef<HTMLElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<ActivityView | null>(null)
  const pointer = useRef({ y: 0, fromKeys: false })
  const touch = useRef<{ was: number | null } | null>(null)
  const coloursRef = useRef<Record<string, number>>({})
  viewRef.current = view

  // The whole record when the panel opens, the window changes or the page comes back into view; after that only
  // what can still have changed: the last fifteen minutes (`tailFrom`), since a host's measurements arrive after their moment.
  // When it asks, and when it does not (one question at a time, less often after failures, not at all while the page
  // is hidden or the operator is signed out), is the poller's business: `api/poll.ts`.
  usePolling(
    ({ first, signal }) => {
      const held = first ? null : viewRef.current
      const asked = held && held.window === win ? api.activity(win, tailFrom(held)) : api.activity(win)
      return asked.then(
        (answer) => {
          // The window changed, or the panel was folded away, while this was on its way: it answers a question no longer put.
          if (signal.aborted) return
          const before = viewRef.current
          setView(held && before && before.window === win ? mergeTail(before, answer) : answer)
          setError(null)
        },
        (problem) => {
          // Not reaching the server, or signed out, is said once for the whole page, not here.
          if (!signal.aborted && !isConnectionProblem(problem)) setError(errorText(problem))
          throw problem
        }
      )
    },
    [api, win],
    { everyMs: REFRESH_MS, timers, enabled: !hidden }
  )

  const ids = useMemo(() => (view ? view.hosts.map((host) => host.id) : []), [view])
  const selection: Selection = useMemo(() => (view ? readSelection(wanted, ids) : null), [view, wanted, ids])
  const pick: Pick_ | null = useMemo(() => {
    if (!view) return null
    const hosts = selection === null ? view.hosts : view.hosts.filter((host) => selection.includes(host.id))
    const mode = modeOf(selection, hosts.length)
    coloursRef.current = mode === 'lines' ? assignColours(coloursRef.current, hosts.map((host) => host.id)) : {}
    return { hosts, all: selection === null, mode, colours: coloursRef.current }
  }, [view, selection])
  const totals = useMemo(() => (view && pick ? aggregate(view, pick.hosts) : null), [view, pick])
  const empty = view ? isEmpty(view) : false
  const shown = view && !table && !hidden && !empty && view.window === win && hover !== null && hover < view.points ? hover : null

  const address = (change: (next: URLSearchParams) => void) => setParams((before) => { const next = new URLSearchParams(before); change(next); return next }, { replace: true })
  const choose = (next: string[] | null) => {
    const chosen = next === null || next.length === 0 || next.length === ids.length ? null : ids.filter((id) => next.includes(id))
    const text = chosen === null ? '' : chosen.join(',')
    setWanted(text)
    keep(KEY.sel, text)
    address((to) => (chosen === null ? to.delete('sel') : to.set('sel', text)))
    release()
  }
  const changeWindow = (next: ActivityWindow) => {
    if (next === win) return
    setWin(next)
    keep(KEY.win, next)
    address((to) => to.set('win', next))
    release()
  }
  const release = () => { setHover(null); setPinned(false); setBlock(false); touch.current = null }

  // ── The guide and the pop-up ──────────────────────────────────────────────────────────────────────────────
  const plotBox = () => rootRef.current?.querySelector('.act-plot')?.getBoundingClientRect() ?? null
  const indexAt = (clientX: number): number | null => {
    const box = plotBox()
    if (!view || !box || box.width <= 0) return null
    return Math.max(0, Math.min(view.points - 1, Math.floor(((clientX - box.left) / box.width) * view.points)))
  }
  /** Beside the guide, on the side with room, at the pointer's height: never over the moment it describes. */
  const place = () => {
    const root = rootRef.current, tip = tipRef.current, plot = plotBox()
    if (!root || !tip || !plot || !view || shown === null) return
    const box = root.getBoundingClientRect()
    const guide = plot.left + ((shown + 0.5) / view.points) * plot.width - box.left
    const w = tip.offsetWidth, h = tip.offsetHeight
    const right = guide + 14 + w <= Math.min(box.width, window.innerWidth - box.left) - 4
    const x = right ? guide + 14 : Math.max(4, guide - 14 - w)
    const wantY = (pointer.current.fromKeys ? plot.top : pointer.current.y - h / 2) - box.top
    const maxY = Math.min(box.height, window.innerHeight - box.top) - h - 4
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(Math.max(4, Math.min(wantY, maxY)))}px)`
  }
  useLayoutEffect(place)

  const onPlot = (target: EventTarget | null) => target instanceof Element && target.closest('.act-plot') !== null
  const pointerMove = (event: ReactPointerEvent) => {
    pointer.current = { y: event.clientY, fromKeys: false }
    if (event.pointerType === 'mouse') {
      setBlock(false)
      setPinned(false)
      if (onPlot(event.target)) setHover(indexAt(event.clientX))
    } else if (touch.current) setHover(indexAt(event.clientX))
    place()
  }
  const pointerDown = (event: ReactPointerEvent) => {
    pointer.current = { y: event.clientY, fromKeys: false }
    if (event.pointerType === 'mouse' || !onPlot(event.target)) return
    // A touch pins the guide where it lands, and the numbers go under the charts, not under the finger.
    touch.current = { was: pinned ? hover : null }
    setBlock(true)
    setPinned(true)
    setHover(indexAt(event.clientX))
  }
  const pointerUp = (event: ReactPointerEvent) => {
    if (event.pointerType === 'mouse' || !touch.current) return
    const { was } = touch.current
    touch.current = null
    const at = indexAt(event.clientX)
    // A second tap where the guide already stands lets it go.
    if (was !== null && at !== null && Math.abs(was - at) <= 3) release()
  }
  const pointerLeave = (event: ReactPointerEvent) => { if (event.pointerType === 'mouse' && !pinned) setHover(null) }
  const plotKey = (event: KeyboardEvent) => {
    if (!view) return
    if (event.key === 'Escape' && hover !== null) { release(); event.preventDefault(); return }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const by = (event.shiftKey ? 10 : 1) * (event.key === 'ArrowLeft' ? -1 : 1)
    pointer.current = { ...pointer.current, fromKeys: true }
    setBlock(false)
    setPinned(false)
    setHover((before) => Math.max(0, Math.min(view.points - 1, (before ?? view.points) + by)))
  }
  // A touch anywhere else lets a pinned guide go.
  useEffect(() => {
    if (!pinned) return
    const elsewhere = (event: PointerEvent) => {
      const target = event.target
      if (event.pointerType === 'mouse' || !(target instanceof Element)) return
      if (!target.closest('.act-plot') && !target.closest('.act-tip-block')) release()
    }
    document.addEventListener('pointerdown', elsewhere)
    return () => document.removeEventListener('pointerdown', elsewhere)
  }, [pinned])
  // For a screen reader: one line, and only once the guide has come to rest.
  useEffect(() => {
    if (shown === null || !view || !pick) return
    return timers.after(REST_MS, () => setLive(liveText(view, pick.hosts, shown)))
  }, [shown, view, pick, timers])

  const tip = view && pick && shown !== null ? tipOf(view, pick.hosts, selection, pick.colours, shown) : null
  const text = WINDOW_TEXT[win]
  const kinds = new Map((snapshot?.hosts ?? []).map((host) => [host.id, hostRuns(host)]))
  const label = !view || selection === null ? 'All hosts' : selection.length === 1 ? pick!.hosts[0]!.name : `${selection.length} of ${ids.length} hosts`

  return (
    <section ref={rootRef} className={`act${shown !== null ? ' is-hover' : ''}`} aria-labelledby="act-title">
      <div className="act-head">
        <h2 className="act-title" id="act-title">Activity</h2>
        {view && view.hosts.length > 0 && (
          <HostSelector hosts={view.hosts} selection={selection} label={label} kinds={kinds} open={open} setOpen={setOpen} choose={choose} />
        )}
        <div className="act-tools">
          <span className="act-seg" role="group" aria-label="Time window">
            {ACTIVITY_WINDOWS.map((key) => (
              <button key={key} type="button" aria-pressed={win === key} onClick={() => changeWindow(key)}>{WINDOW_TEXT[key].label}</button>
            ))}
          </span>
          <button type="button" className="button button-ghost table-action" aria-pressed={table} onClick={() => { setTable(!table); release() }}>{table ? 'Charts' : 'Table'}</button>
          <button type="button" className="button button-ghost table-action" aria-expanded={!hidden} aria-controls="act-body"
            onClick={() => { keep(KEY.hidden, hidden ? '' : '1'); setHidden(!hidden); release() }}>{hidden ? 'Show' : 'Hide'}</button>
        </div>
      </div>
      {!hidden && (
        <div className="act-body" id="act-body">
          {error && <p className="act-error" role="status">The activity record could not be read: {error}</p>}
          {!view && !error && <p className="act-empty">Reading the record…</p>}
          {view && pick && totals && (table ? (
            <ActivityTable view={view} pick={pick} kinds={kinds} />
          ) : (
            <>
              <p className="sr-only">
                Charts of {text.word} for {pick.all ? 'all hosts' : pick.mode === 'one' ? pick.hosts[0]!.name : plural(pick.hosts.length, 'host')}. Each chart is described where it stands;
                with a chart in focus the left and right arrow keys step through time, and the Table button gives every number.
              </p>
              <div className={`act-plots${pick.mode === 'lines' ? ' has-ends' : ''}`} onPointerMove={pointerMove} onPointerDown={pointerDown} onPointerUp={pointerUp} onPointerCancel={() => { touch.current = null }}
                onPointerLeave={pointerLeave}>
                <Runners view={view} pick={pick} a={totals} empty={empty} guide={shown} onKey={plotKey} />
                <Waiting view={view} pick={pick} empty={empty} guide={shown} onKey={plotKey} />
                <System name="cpu" view={view} pick={pick} a={totals} empty={empty} guide={shown} onKey={plotKey} />
                <System name="mem" view={view} pick={pick} a={totals} empty={empty} guide={shown} onKey={plotKey} />
                <div className="act-axis" aria-hidden="true">
                  <div className="act-ticks">
                    {axisTicks(view).map((tick, i) => (
                      <span key={i}><i style={{ left: `${i * 25}%` }} /><span className={i === 0 ? 'first' : i === 4 ? 'last' : undefined} style={{ left: `${i * 25}%` }}>{tick}</span></span>
                    ))}
                  </div>
                </div>
              </div>
              {pick.mode === 'one' && <Facts host={pick.hosts[0]!} kind={kinds.get(pick.hosts[0]!.id) ?? null} />}
              {tip && block && (
                <div className="act-tip act-tip-block">
                  <TipBody tip={tip} />
                  <button type="button" className="act-tip-close" onClick={release}>Release</button>
                </div>
              )}
            </>
          ))}
          {view && (
            <div className="act-foot">
              <span>{text.label} · {text.step}</span>
              {!table && !empty && <span className="wide">Point at a chart, or focus it and use ← →, for every host’s numbers</span>}
              {!table && !empty && <span className="narrow">Tap a chart for every host’s numbers</span>}
            </div>
          )}
        </div>
      )}
      <div className="act-tip" ref={tipRef} hidden={!tip || block}>{tip && !block && <TipBody tip={tip} />}</div>
      <div className="sr-only" role="status" aria-live="polite">{shown === null ? '' : live}</div>
    </section>
  )
}

// ── The selector ────────────────────────────────────────────────────────────────────────────────────────────
function HostSelector({ hosts, selection, label, kinds, open, setOpen, choose }: {
  hosts: ActivityHostView[]; selection: Selection; label: string; kinds: Map<string, string>; open: boolean; setOpen: (open: boolean) => void; choose: (next: string[] | null) => void
}) {
  const wrap = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const allBox = useRef<HTMLInputElement>(null)
  const all = selection === null
  const close = (focus: boolean) => { setOpen(false); if (focus) button.current?.focus() }

  useEffect(() => { if (allBox.current) allBox.current.indeterminate = !all }, [all, open])
  // Opened: the first box has the focus, so that the keyboard is already in the list.
  useEffect(() => { if (open) panel.current?.querySelector('input')?.focus() }, [open])
  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => { if (event.target instanceof Node && !wrap.current?.contains(event.target)) setOpen(false) }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('click', outside)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('click', outside) }
  }, [open, setOpen])

  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.stopPropagation(); close(true); return }
    // On a phone the list is a sheet over the page: the focus stays in it until it is closed.
    if (event.key !== 'Tab' || !window.matchMedia?.(PHONE).matches) return
    const stops = [...(panel.current?.querySelectorAll<HTMLElement>('input, button') ?? [])]
    const first = stops[0], end = stops[stops.length - 1]
    if (!first || !end) return
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); end.focus() }
    else if (!event.shiftKey && document.activeElement === end) { event.preventDefault(); first.focus() }
  }
  const toggle = (id: string, on: boolean) => {
    const now = selection ?? hosts.map((host) => host.id)
    choose(on ? [...now, id] : now.filter((other) => other !== id))
  }
  const slots = hosts.reduce((total, host) => total + slotsOf(host), 0)

  return (
    <div className="act-sel" ref={wrap}>
      <button type="button" ref={button} className="act-sel-button" aria-expanded={open} aria-controls="act-sel-panel" aria-haspopup="true" onClick={() => (open ? close(true) : setOpen(true))}>
        <span className="act-lbl">Hosts:</span> {label}<i className="act-caret" aria-hidden="true" />
      </button>
      {open && (
        <>
          <div className="act-sel-back" onClick={() => close(true)} />
          <div className="act-sel-panel" id="act-sel-panel" ref={panel} role="group" aria-label="Hosts shown in the charts" onKeyDown={keys}>
            <div className="act-sel-head"><strong>Hosts shown</strong><button type="button" className="button button-ghost table-action" onClick={() => close(true)}>Done</button></div>
            <label className="act-sel-row act-sel-all">
              <input type="checkbox" ref={allBox} checked={all} onChange={() => choose(null)} />
              <span className="act-sel-name">All hosts</span>
              <span className="act-sel-kind">{plural(hosts.length, 'host')} · {plural(slots, 'slot')}</span>
            </label>
            <ul>
              {hosts.map((host) => {
                const state = !host.inContact ? 'lost' : reports(host) ? 'ok' : 'old'
                const kind = kinds.get(host.id)
                return (
                  <li key={host.id}>
                    <label className="act-sel-row">
                      <input type="checkbox" checked={all || selection.includes(host.id)} onChange={(event) => toggle(host.id, event.target.checked)} />
                      <i className={`act-dot act-dot-${state}`} aria-hidden="true" />
                      <span className="act-sel-name">{host.name}</span>
                      <span className="act-sel-kind">{host.facts?.space?.low && <b className="act-lost">low on space · </b>}{kind ? `${kind} · ` : ''}{plural(slotsOf(host), 'slot')}</span>
                      {state === 'old' && <span className="act-sel-mark">not reporting</span>}
                      {state === 'lost' && <span className="act-sel-mark act-sel-lost">out of contact</span>}
                    </label>
                    <button type="button" className="act-sel-only" aria-label={`Only ${host.name}`} onClick={() => choose([host.id])}>only</button>
                  </li>
                )
              })}
            </ul>
            <p className="act-sel-note">One host: its own numbers. Two or three: a line each. More: the range across them.</p>
          </div>
        </>
      )}
    </div>
  )
}

// ── The charts ──────────────────────────────────────────────────────────────────────────────────────────────
const BUSY = 'var(--busy)', STARTING = 'var(--starting)', ROOM = 'var(--act-room)', ROOM_EDGE = 'var(--act-room-edge)', BASE = 'var(--line-3)'
interface ChartProps { view: ActivityView; pick: Pick_; empty: boolean; guide: number | null; onKey: (event: KeyboardEvent) => void }

function Chart({ id, title, legend, read, label, kind, view, guide, onKey, children }: {
  id: string; title: ReactNode; legend?: ReactNode; read?: ReactNode; label: string; kind: string; view: ActivityView; guide: number | null; onKey: (event: KeyboardEvent) => void; children: ReactNode
}) {
  return (
    <div className="act-chart">
      <div className="act-cap"><span className="act-chart-title">{title}</span><span className="act-key">{legend}</span><span className="act-read">{read}</span></div>
      <div className={`act-plot ${kind}`} data-chart={id} tabIndex={0} role="img" aria-label={label} onKeyDown={onKey}>
        {children}
        <i className="act-guide" style={guide === null ? undefined : { left: `${((guide + 0.5) / view.points) * 100}%` }} />
      </div>
    </div>
  )
}
const Svg = ({ n, children }: { n: number; children: ReactNode }) => <svg viewBox={`0 0 ${n} 100`} preserveAspectRatio="none" aria-hidden="true">{children}</svg>
const Hatch = ({ id }: { id: string }) => (
  <defs>
    <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="var(--gap-a)" /><rect width="2" height="6" fill="var(--gap-b)" /></pattern>
  </defs>
)
/** Where a host was out of contact: hatched, and said in words where there is room for them. Never a line at zero. */
const LostRects = ({ host, pattern }: { host: ActivityHostView; pattern: string }) => (
  <>{gaps(host.series.contact).map(([from, to]) => <rect key={from} className="act-lost-span" x={from} y="0" width={to - from} height="100" fill={`url(#${pattern})`} />)}</>
)
const LostWords = ({ host, n }: { host: ActivityHostView; n: number }) => (
  <>{gaps(host.series.contact).filter(([from, to]) => (to - from) / n > 0.09).map(([from, to]) => (
    <span key={from} className="act-gap-note" style={{ left: `${(from / n) * 100}%`, width: `${((to - from) / n) * 100}%` }}><span>out of contact</span></span>
  ))}</>
)
const EmptyNote = () => <span className="act-plot-note">No record yet for this window — the first points arrive within a minute of upgrading.</span>
const Key = ({ sw, children }: { sw: string; children: ReactNode }) => <span className="act-k"><i className={`act-sw ${sw}`} />{children}</span>

function Runners({ view, pick, a, empty, guide, onKey }: ChartProps & { a: Aggregate }) {
  const n = view.points
  const top = Math.max(1, a.run.slots, maxOf(a.run.cap) ?? 0) * 1.14
  const y = (v: number) => 100 - (v / top) * 100
  const one = pick.mode === 'one' ? pick.hosts[0]! : null
  const [busy, starting] = stackPaths([a.run.busy, a.run.starting], top)
  const now = (name: 'busy' | 'starting' | 'idle') => num(nowCount(a.run[name]))
  const gone = pick.hosts.filter((host) => !host.inContact)
  const title = pick.all ? 'Runners' : one ? `Runners on ${one.name}` : `Runners on ${pick.hosts.length} hosts`
  return (
    <Chart id="runners" kind="act-runners" view={view} guide={guide} onKey={onKey} title={title}
      legend={<><Key sw="act-sw-busy">busy</Key><Key sw="act-sw-starting">starting</Key><Key sw="act-sw-room">idle</Key><Key sw="act-sw-slots">slots</Key></>}
      read={empty ? 'no record yet' : <><b>{now('busy')}</b> busy · <b>{now('starting')}</b> starting · <b>{now('idle')}</b> idle <span className="act-lbl">of {a.run.slots}{gone.length > 0 ? ` · ${gone.reduce((total, host) => total + slotsOf(host), 0)} out of contact` : ''}</span></>}
      label={empty ? `${title}: no record yet.` : `${title} over ${WINDOW_TEXT[view.window].word}: now ${now('busy')} busy, ${now('starting')} starting, ${now('idle')} idle of ${plural(a.run.slots, 'slot')}.`}>
      <Svg n={n}>
        <Hatch id="act-lost-runners" />
        <path d={areaPath(a.run.cap, top)} fill={ROOM} />
        <path d={busy} style={{ fill: BUSY }} />
        <path d={starting} fill={STARTING} />
        <path d={strokePath(a.run.cap, top)} fill="none" stroke={ROOM_EDGE} strokeWidth="1" />
        {!empty && <line className="act-slots-line" x1="0" x2={n} y1={y(a.run.slots)} y2={y(a.run.slots)} strokeWidth="1.25" strokeDasharray="5 4" />}
        <line x1="0" x2={n} y1="100" y2="100" stroke={BASE} />
        {one && <LostRects host={one} pattern="act-lost-runners" />}
      </Svg>
      {!empty && a.run.slots > 0 && <span className="act-ylab" style={{ top: `${y(a.run.slots)}%` }}>{plural(a.run.slots, 'slot')}</span>}
      {one && <LostWords host={one} n={n} />}
      {empty && <EmptyNote />}
    </Chart>
  )
}

function Waiting({ view, pick, empty, guide, onKey }: ChartProps) {
  const n = view.points
  const fleet = view.fleet
  const most = maxOf(fleet.waitingPeak) ?? maxOf(fleet.waiting)
  const top = Math.max(1, most ?? 1)
  const now = nowCount(fleet.waiting)
  // A count that leaves a repository out, or part of one, is drawn all the same and said to be a lower bound.
  const least = view.waitingAtLeast ? 'at least ' : ''
  const last = lastKnown(view, now)
  return (
    <Chart id="waiting" kind="act-waiting" view={view} guide={guide} onKey={onKey}
      title={<>Jobs waiting{!pick.all && <> <span className="act-scope">all hosts</span></>}</>}
      legend={pick.all ? null : <span className="act-lbl">a job waits for any host, so this does not follow the selection</span>}
      read={empty ? null : now === null ? <span className="act-lbl">not known{last && ` now · ${last}`}</span> : <>{least}<b>{num(now)}</b> now <span className="act-lbl">· most {num(most)}{last && ` · ${last}`}</span></>}
      label={`${now === null ? `Jobs waiting for a runner, all hosts: not known${last ? ' now' : ''}.` : `Jobs waiting for a runner, all hosts: ${least}${num(now)} now, most ${num(most)} over ${WINDOW_TEXT[view.window].word}.`}${last ? ` ${last}.` : ''}`}>
      <Svg n={n}>
        {hasPeaks(view) && <path d={areaPath(fleet.waitingPeak, top)} style={{ fill: 'var(--wait)' }} opacity=".18" />}
        <path d={areaPath(fleet.waiting, top)} style={{ fill: 'var(--wait)' }} opacity=".8" />
        <line x1="0" x2={n} y1="100" y2="100" stroke={BASE} />
      </Svg>
    </Chart>
  )
}

function System({ name, view, pick, a, empty, guide, onKey }: ChartProps & { name: 'cpu' | 'mem'; a: Aggregate }) {
  const n = view.points
  const cpu = name === 'cpu'
  const word = cpu ? 'CPU' : 'Memory'
  const title = cpu ? 'CPU busy' : 'Memory in use'
  const peaks = hasPeaks(view)
  const peak = `${name}Peak` as const
  const reporting = pick.hosts.filter(reports)
  const grid = <><line className="act-grid" x1="0" x2={n} y1="0.5" y2="0.5" /><line className="act-grid" x1="0" x2={n} y1="50" y2="50" /><line x1="0" x2={n} y1="100" y2="100" stroke={BASE} /></>
  const shared = { id: name, kind: 'act-sys', view, guide, onKey }

  if (empty) return <Chart {...shared} title={title} label={`${word}: no record yet.`}><Svg n={n}>{grid}</Svg><EmptyNote /></Chart>

  if (reporting.length === 0) {
    const host = pick.hosts[0]
    const old = host !== undefined && olderThan(host.workerVersion, view.minWorker)
    const why = pick.hosts.length === 1 && host
      ? old ? `${host.name} runs worker ${host.workerVersion}; ${cpu ? 'CPU' : 'memory'} needs ${view.minWorker}` : `${host.name} has sent no measurements yet`
      : `none of the ${pick.all ? '' : 'selected '}hosts has sent measurements; they need worker ${view.minWorker}`
    return (
      <Chart {...shared} title={word} read={<span className="act-lbl">not reported</span>} label={`${word}: not reported — ${why}.`}>
        <span className="act-plot-note"><span>not reported — {why}</span>{(old || pick.hosts.length > 1) && <> <a href="#hosts-title">update</a></>}</span>
      </Chart>
    )
  }

  if (pick.mode === 'one') {
    const host = pick.hosts[0]!
    const series = host.series[name]
    const size = cpu ? coresOf(host) : memGiB(host)
    const sizeText = size === null ? null : cpu ? plural(size, 'CPU') : `${gibText(size)} GiB`
    const v = last(series)
    const read = !host.inContact
      ? <><span className="act-lost">out of contact</span> <span className="act-lbl">last {pct(v)}</span></>
      : cpu
        ? <><b>{pct(v)}</b>{v !== null && size !== null && <> <span className="act-lbl">≈ {gibText(v * size)} of {sizeText}</span></>}</>
        : v !== null && size !== null ? <><b>{gibText(v * size)} GiB</b> <span className="act-lbl">of {gibText(size)} ·</span> <b>{pct(v)}</b></> : <b>{pct(v)}</b>
    return (
      <Chart {...shared} title={title} read={read}
        legend={<span className="act-lbl">{sizeText ? `of ${sizeText}` : 'share of the machine'}{peaks ? ' · average, peak faint' : ''}</span>}
        label={`${word} on ${host.name}: ${host.inContact ? `${pct(v)} now` : `out of contact, last ${pct(v)}`}, average ${pct(meanOf(series))}, peak ${pct(maxOf(host.series[peak]) ?? maxOf(series))} over ${WINDOW_TEXT[view.window].word}.`}>
        <Svg n={n}>
          <Hatch id={`act-lost-${name}`} />
          {grid}
          <path d={areaPath(series, 1)} style={{ fill: 'var(--ink-2)' }} opacity=".1" />
          {peaks && <path d={strokePath(host.series[peak], 1)} fill="none" style={{ stroke: 'var(--ink)' }} strokeWidth="1" opacity=".35" />}
          <path d={strokePath(series, 1)} fill="none" style={{ stroke: 'var(--ink)' }} strokeWidth="1.75" strokeLinejoin="round" />
          <LostRects host={host} pattern={`act-lost-${name}`} />
        </Svg>
        {sizeText && <span className="act-ylab" style={{ top: 0 }}>{sizeText}</span>}
        <LostWords host={host} n={n} />
      </Chart>
    )
  }

  if (pick.mode === 'lines') {
    const colour = (host: ActivityHostView) => LINE_COLOURS[pick.colours[host.id] ?? 0]!
    const ends = endLabels(reporting.flatMap((host) => { const v = last(host.series[name]); return v === null ? [] : [{ y: (1 - v) * 100, host }] }))
    const silent = pick.hosts.filter((host) => !reports(host))
    return (
      <Chart {...shared} title={title}
        legend={<><span className="act-lbl">share of each machine</span>{silent.map((host) => <span key={host.id} className="act-lbl">· {host.name} not reported</span>)}</>}
        read={reporting.map((host) => (
          <span key={host.id} className="act-k"><i className="act-sw" style={{ background: colour(host) }} />{host.inContact ? <b>{pct(last(host.series[name]))}</b> : <span className="act-lost">out</span>}</span>
        ))}
        label={`${word}, one line per host: ${reporting.map((host) => `${host.name} ${host.inContact ? pct(last(host.series[name])) : 'out of contact'}`).join(', ')}${silent.map((host) => `, ${host.name} not reported`).join('')}.`}>
        <Svg n={n}>
          {grid}
          {reporting.map((host) => (
            <g key={host.id} data-line={host.id}>
              <path d={strokePath(host.series[name], 1)} fill="none" stroke="var(--surface)" strokeWidth="3.5" strokeLinejoin="round" />
              <path d={strokePath(host.series[name], 1)} fill="none" stroke={colour(host)} strokeWidth="1.75" strokeLinejoin="round" />
            </g>
          ))}
        </Svg>
        {ends.map((end) => <span key={end.host.id} className="act-end" style={{ top: `${end.y}%` }}><i style={{ background: colour(end.host) }} /><span title={end.host.name}>{end.host.name}</span></span>)}
      </Chart>
    )
  }

  const range = a[name]
  // "Now" is the newest point any host has measurements in: the point that is still filling has none until the next poll.
  const newest = last(range.count.map((count, i) => (count > 0 ? i : null)))
  const count = newest === null ? 0 : range.count[newest]!
  const hottest = newest === null ? null : range.hot[newest]
  return (
    <Chart {...shared} title={title}
      legend={<><Key sw="act-sw-line">mean{cpu ? ', by CPUs' : ', by GiB'}</Key><Key sw="act-sw-band">least to most loaded host{peaks ? ' (its peak)' : ''}</Key></>}
      // Three parts, each kept whole: where the caption is narrower than the reading, it breaks between them.
      read={<><span className="act-part"><span className="act-lbl">mean</span> <b>{pct(last(range.mean))}</b></span> <span className="act-part" title={hottest ?? undefined}><span className="act-lbl">· highest</span> <b>{pct(last(range.max))}</b> {hottest}</span> <span className="act-part act-lbl">· {count} of {plural(pick.hosts.length, 'host')}<span className="act-read-more"> reporting</span></span></>}
      label={`${word} across ${count} of ${plural(pick.hosts.length, 'host')} reporting: mean ${pct(last(range.mean))}, highest ${pct(last(range.max))}${hottest ? ` on ${hottest}` : ''}.`}>
      <Svg n={n}>
        {grid}
        <path className="act-band" d={bandPath(range.min, range.max)} opacity=".3" />
        <path className="act-band-edge" d={strokePath(range.max, 1)} fill="none" strokeWidth="1" />
        <path d={strokePath(range.mean, 1)} fill="none" style={{ stroke: 'var(--ink)' }} strokeWidth="1.75" strokeLinejoin="round" />
      </Svg>
      <span className="act-ylab" style={{ top: 0 }}>100%</span>
    </Chart>
  )
}

const gib = (bytes: number) => Math.floor(bytes / 1024 ** 3)
/** "6 GiB free (engine)", for each measured volume under the mark (`LOW_SPACE_BYTES`). */
const freeText = (space: HostSpace) =>
  ([['engine', space.engine], ['its own disk', space.machine]] as const)
    .filter(([, volume]) => volume && volume.freeBytes < LOW_SPACE_BYTES)
    .map(([name, volume]) => `${gib(volume!.freeBytes)} GiB free (${name})`).join(', ')

/** One host's machine, as its worker last measured it. */
function Facts({ host, kind }: { host: ActivityHostView; kind: string | null }) {
  const facts = host.facts
  const parts: string[] = []
  if (kind) parts.push(host.os === 'darwin' ? `${kind} · on macOS` : kind)
  if (!facts) parts.push(olderThan(host.workerVersion, '0.9.0') ? `worker ${host.workerVersion} · measurements need 0.9.0` : 'no measurements yet')
  else {
    if (facts.cores !== null) parts.push(plural(facts.cores, 'CPU'))
    const memory = memGiB(host)
    if (memory !== null) parts.push(`${gibText(memory)} GiB`)
    if (host.os === 'darwin' && (facts.engine.cpus !== null || facts.engine.memoryBytes !== null)) {
      parts.push(`engine VM ${[facts.engine.cpus === null ? null : plural(facts.engine.cpus, 'CPU'), facts.engine.memoryBytes === null ? null : `${gibText(facts.engine.memoryBytes / 1024 ** 3)} GiB`].filter(Boolean).join(' · ')} (its runners live there)`)
    }
    const disk = last(host.series.disk)
    if (disk !== null && facts.diskTotalBytes) parts.push(`engine disk ${pct(disk)} used of ${Math.round(facts.diskTotalBytes / 1024 ** 3)} GiB`)
    else if (host.os === 'darwin') parts.push('engine disk not measured on macOS')
    if (facts.space?.machine) parts.push(`its own disk ${gib(facts.space.machine.freeBytes)} GiB free of ${gib(facts.space.machine.totalBytes)}`)
    if (host.os === 'darwin') parts.push('CPU and memory are the whole Mac’s, engine VM included')
  }
  return <div className="act-facts"><b>{host.name}</b>{facts?.space?.low && <b className="act-lost"> · low on space</b>}{parts.map((part) => ` · ${part}`).join('')}</div>
}

function TipBody({ tip }: { tip: Tip }) {
  return (
    <>
      <div className="act-tip-time"><b>{tip.time}</b>{tip.point && <span className="act-lbl"> · {tip.point} point: average ↑peak</span>}</div>
      <div className="act-tip-fleet">
        {tip.scope && <span className="act-lbl">{tip.scope}:</span>}
        {tip.runners
          ? <><i className="act-sw act-sw-busy" /><b>{tip.runners.busy}</b> busy <i className="act-sw act-sw-starting" /><b>{tip.runners.starting}</b> starting · <b>{tip.runners.idle}</b> idle <span className="act-lbl">of {tip.runners.slots}</span></>
          : <span className="act-lbl">no record</span>}
      </div>
      <div className="act-tip-fleet">
        {tip.waiting
          ? <>{tip.waiting.atLeast && 'at least '}<b>{tip.waiting.now}</b> waiting{tip.waiting.most !== null && <span className="act-lbl">(most {tip.waiting.most})</span>}{tip.waiting.allHosts && <span className="act-lbl">all hosts</span>}</>
          : <span className="act-lbl">waiting: not known</span>}
      </div>
      <table>
        <thead><tr><th scope="col">{tip.heading}</th><th scope="col">CPU</th><th scope="col">Memory</th><th scope="col">Busy</th></tr></thead>
        <tbody>
          {tip.rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">{row.colour && <i className="act-sw" style={{ background: row.colour }} />}{row.name}</th>
              {row.words
                ? <td colSpan={2} className={`act-words${row.words === 'out of contact' ? ' act-lost' : ''}`}>{row.words}</td>
                : row.last ? <td colSpan={2} className="act-words">{row.last}</td> : <>
                    <td>{row.cpu}{row.cpuPeak !== null && <span className="act-pk"> ↑{row.cpuPeak}</span>}</td>
                    <td>{row.memAgo ? <span className="act-pk">last {row.memAgo}</span> : row.mem}{row.memPeak !== null && <span className="act-pk"> ↑{row.memPeak}</span>}{row.memGiB !== null && <span className="act-pk"> {row.memGiB} GiB</span>}</td>
                  </>}
              <td>{row.busy}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {tip.more > 0 && <div className="act-lbl act-tip-more">+ {tip.more} more, less loaded — see Table</div>}
    </>
  )
}

/** What the newest count leaves out, as it was when last looked at: said beside the count, never added to it. */
const lastKnown = (view: ActivityView, now: number | null): string | null =>
  view.waitingLastKnown ? asOf(`${view.waitingLastKnown.jobs} ${now === null ? 'waiting' : 'more'}`, view.waitingLastKnown.asOf, view.generatedAt) : null

/** Every number the charts draw, for the hosts shown: the alternative to the charts, not a summary of them. */
function ActivityTable({ view, pick, kinds }: { view: ActivityView; pick: Pick_; kinds: Map<string, string> }) {
  const fleet = view.fleet
  const slots = view.hosts.reduce((total, host) => total + slotsOf(host), 0)
  const waiting = nowCount(fleet.waiting)
  return (
    <div className="act-table-wrap">
      <table className="act-table">
        <caption className="sr-only">Activity over {WINDOW_TEXT[view.window].word}{pick.all ? ', all hosts' : `, ${plural(pick.hosts.length, 'host')} chosen`}</caption>
        <thead>
          <tr><th scope="col">Host</th><th scope="col">CPU now</th><th scope="col">avg</th><th scope="col">peak</th><th scope="col">Memory now</th><th scope="col">avg</th><th scope="col">peak</th><th scope="col">Busy now</th><th scope="col">most</th><th scope="col">In contact</th></tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">All hosts</th>
            <td colSpan={6} className="act-table-words">{waiting === null ? 'jobs waiting: not known' : `${view.waitingAtLeast ? 'at least ' : ''}${plural(waiting, 'job')} waiting now · most ${num(maxOf(fleet.waitingPeak) ?? maxOf(fleet.waiting))}`}{lastKnown(view, waiting) && ` · ${lastKnown(view, waiting)}`}</td>
            <td>{num(nowCount(fleet.busy))} / {slots}</td><td>{num(maxOf(fleet.busyPeak) ?? maxOf(fleet.busy))}</td><td />
          </tr>
          {pick.hosts.map((host) => {
            const s = host.series
            const silent = !reports(host), gone = !host.inContact
            const now = (series: typeof s.cpu) => (silent ? 'not reported' : gone ? '—' : pct(last(series)))
            const kind = kinds.get(host.id)
            return (
              <tr key={host.id}>
                <th scope="row">{host.name}{kind && <> <span className="note">{kind}</span></>}{host.facts?.space?.low && <> <span className="act-lost">low on space: {freeText(host.facts.space)}</span></>}</th>
                <td>{now(s.cpu)}</td><td>{silent ? '—' : pct(meanOf(s.cpu))}</td><td>{silent ? '—' : pct(maxOf(s.cpuPeak) ?? maxOf(s.cpu))}</td>
                <td>{now(s.mem)}</td><td>{silent ? '—' : pct(meanOf(s.mem))}</td><td>{silent ? '—' : pct(maxOf(s.memPeak) ?? maxOf(s.mem))}</td>
                <td>{gone ? '—' : num(nowCount(s.busy))} / {slotsOf(host)}</td><td>{num(maxOf(s.busyPeak) ?? maxOf(s.busy))}</td>
                <td>{gone ? 'out of contact now' : pct(meanOf(s.contact))}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
