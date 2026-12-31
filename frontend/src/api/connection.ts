/**
 * What this tab knows about its way to the server, in one place: every request reports here (`client.ts`), and every
 * poller asks here before it asks the server (`poll.ts`).
 *
 * - `live`: the last answer came from the server.
 * - `unreachable`: no answer, or a gateway's 502/503/504. Every poller waits; one of them is tried again after a
 *   pause that doubles from a second to a minute, with jitter, and at once when the browser comes back online or the
 *   tab is looked at again. A tab nobody is looking at does not try at all.
 * - `signed-out`: a sign-in proxy in front of Running Man (or the server itself) no longer knows the operator. Every
 *   poller stops for good, and the page is loaded again once, so that the proxy can take the browser through sign-in.
 *   Once: a mark in `sessionStorage` survives the reload, and a tab that comes back signed out stays stopped and says
 *   so. A hidden tab waits until it is looked at; a page with input that is not saved is never reloaded by itself.
 *
 * A stream that stays open says the server is there, not that the operator is still signed in: a sign-in proxy does
 * not cut a stream it let through. Only an answer to a request says that (`answeredAt`), and `api/check.ts` asks
 * for one when a form is being filled in and none has come for a while.
 */

export type ConnectionStatus = 'live' | 'unreachable' | 'signed-out'
/** Who said so: a sign-in proxy in front of the server (a redirect, a page), or the server's own 401. */
export type SignedOutBy = 'proxy' | 'server'
/** Why a signed-out page has not loaded itself again. `null`: it is about to. */
export type Held = null | 'tried' | 'input' | 'hidden' | 'storage'

export interface ConnectionView {
  status: ConnectionStatus
  /** When the server last answered, by this tab's clock. */
  lastGoodAt: number | null
  by: SignedOutBy | null
  held: Held
}

/** A poller, as the connection sees it. */
export interface Waiter {
  /** It has a question it could not put, or that got no answer. */
  waiting(): boolean
  /** Put the question now. Settles when it is answered or has failed. */
  ask(): Promise<void>
  /** Signed out: never ask again. */
  halt(): void
}

export interface ConnectionEnv {
  now(): number
  random(): number
  after(ms: number, run: () => void): () => void
  hidden(): boolean
  /** The tab is looked at again, or stopped being. */
  onVisibility(run: () => void): () => void
  onOnline(run: () => void): () => void
  storage(): Pick<Storage, 'getItem' | 'setItem'> | null
  /** A dialog is open, or a form holds something typed and not saved. */
  unsaved(): boolean
  /** A save went through: what was typed before it is no longer unsaved. */
  saved(): void
  /** A field of a form was just typed in. */
  onEdit(run: () => void): () => void
  /** One full page load: the page again, or the server's own sign-in page. */
  navigate(to: 'reload' | '/login'): void
}

export const BACKOFF_BASE_MS = 1_000
export const BACKOFF_CAP_MS = 60_000
/** A page that loaded itself again does not do so a second time within this long: it shows the notice instead. */
export const RELOAD_GUARD_MS = 10 * 60_000
export const RELOAD_KEY = 'rm.signedOut.reloadedAt'

/** The pause before try `failures` + 1: 1 s, 2 s, 4 s … 60 s, and between half of that and all of it. */
export function backoffMs(failures: number, random: number): number {
  const full = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, Math.min(failures, 30) - 1))
  return Math.round(full * (0.5 + 0.5 * random))
}

export type Connection = ReturnType<typeof createConnection>

export function createConnection(env: ConnectionEnv) {
  let view: ConnectionView = { status: 'live', lastGoodAt: null, by: null, held: null }
  const listeners = new Set<() => void>()
  const waiters = new Set<Waiter>()
  /** When a request was last answered: the stream's frames do not count. */
  let answeredAt: number | null = null
  let failures = 0
  let cancelRetry: (() => void) | null = null
  let trying = false
  let navigated = false

  const set = (next: Partial<ConnectionView>) => {
    view = { ...view, ...next }
    for (const listener of [...listeners]) listener()
  }
  const stopRetry = () => { cancelRetry?.(); cancelRetry = null }

  function schedule() {
    stopRetry()
    // Nobody is looking: nothing is asked until somebody is.
    if (view.status !== 'unreachable' || env.hidden()) return
    cancelRetry = env.after(backoffMs(failures, env.random()), () => { cancelRetry = null; retry() })
  }

  /** One poller asks, for all of them. Its request reports here like any other. */
  function retry() {
    if (view.status !== 'unreachable' || trying) return
    stopRetry()
    const one = [...waiters].find((waiter) => waiter.waiting())
    if (!one) return schedule()
    trying = true
    const settled = () => {
      // It failed without a request having said so.
      if (!trying) return
      trying = false
      if (view.status === 'unreachable') { failures += 1; schedule() }
    }
    one.ask().then(settled, settled)
  }

  function good(saved = false, request = true) {
    if (saved) env.saved()
    if (view.status === 'signed-out') return
    view.lastGoodAt = env.now()
    if (request) answeredAt = view.lastGoodAt
    if (view.status !== 'unreachable') return
    failures = 0
    trying = false
    stopRetry()
    set({ status: 'live' })
    for (const waiter of [...waiters]) if (waiter.waiting()) void waiter.ask()
  }

  function unreachable() {
    if (view.status === 'signed-out') return
    if (view.status === 'live') {
      failures = 1
      set({ status: 'unreachable' })
      return schedule()
    }
    // Only the try that was made for everyone lengthens the pause: three requests failing together are one failure.
    if (!trying) return
    trying = false
    failures += 1
    schedule()
  }

  /** `byHand`: the operator pressed the button, which is always obeyed. */
  function load(byHand: boolean) {
    if (navigated || view.status !== 'signed-out') return
    const storage = env.storage()
    const mark = () => { try { storage?.setItem(RELOAD_KEY, String(env.now())); return storage !== null } catch { return false } }
    if (!byHand) {
      let before: number | null = null
      let readable = storage !== null
      try { const kept = storage?.getItem(RELOAD_KEY); before = kept ? Number(kept) : null } catch { readable = false }
      // Nothing can be kept across the reload, so nothing would stop a second one.
      if (!readable) return set({ held: 'storage' })
      if (before !== null && Number.isFinite(before) && env.now() - before < RELOAD_GUARD_MS && env.now() >= before) return set({ held: 'tried' })
      if (env.unsaved()) return set({ held: 'input' })
      if (env.hidden()) return set({ held: 'hidden' })
      if (!mark()) return set({ held: 'storage' })
    } else mark()
    navigated = true
    set({ held: null })
    env.navigate(view.by === 'server' ? '/login' : 'reload')
  }

  function signedOut(by: SignedOutBy) {
    if (view.status === 'signed-out') return
    stopRetry()
    trying = false
    set({ status: 'signed-out', by })
    for (const waiter of [...waiters]) waiter.halt()
    waiters.clear()
    load(false)
  }

  env.onVisibility(() => {
    if (env.hidden()) return stopRetry()
    if (view.status === 'signed-out' && view.held === 'hidden') load(false)
    else if (view.status === 'unreachable') retry()
  })
  env.onOnline(() => { if (view.status === 'unreachable' && !env.hidden()) retry() })

  return {
    view: () => view,
    status: () => view.status,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    /** The server answered a request. `saved`: it was a change, and it went through. */
    good: (saved = false) => good(saved),
    /** The open stream brought something: the server is there. Whether the operator is still signed in, it does not say. */
    alive: () => good(false, false),
    answeredAt: () => answeredAt,
    onEdit: (run: () => void) => env.onEdit(run),
    unreachable,
    signedOut,
    /** The notice's button. */
    signIn: () => load(true),
    hidden: () => env.hidden(),
    now: () => env.now(),
    onVisibility: (run: () => void) => env.onVisibility(run),
    register(waiter: Waiter) {
      if (view.status === 'signed-out') { waiter.halt(); return () => {} }
      waiters.add(waiter)
      return () => { waiters.delete(waiter) }
    },
  }
}

// ── The browser ───────────────────────────────────────────────────────────────────────────────────────────────

const FIELDS = 'input, textarea, select'

/**
 * What would be lost by loading the page again: an open dialog, or a field of a form that was typed in since the last
 * change the server accepted. A field outside a form (a filter, a chart's host list) takes effect as it is changed
 * and holds nothing unsaved.
 */
export function watchInput(doc: Document) {
  let edited = new Set<Element>()
  const editing = new Set<() => void>()
  doc.addEventListener('input', (event) => {
    const target = event.target
    if (!(target instanceof Element && target.matches(FIELDS) && target.closest('form, [aria-modal="true"]'))) return
    edited.add(target)
    for (const run of [...editing]) run()
  }, true)
  return {
    onEdit(run: () => void) { editing.add(run); return () => { editing.delete(run) } },
    unsaved() {
      if (doc.querySelector('[aria-modal="true"]')) return true
      edited = new Set([...edited].filter((field) => field.isConnected))
      return edited.size > 0
    },
    saved() { edited.clear() },
  }
}

export function browserEnv(): ConnectionEnv {
  const input = watchInput(document)
  const listen = (target: EventTarget, name: string, run: () => void) => { target.addEventListener(name, run); return () => target.removeEventListener(name, run) }
  return {
    now: () => Date.now(),
    random: () => Math.random(),
    after: (ms, run) => { const id = window.setTimeout(run, ms); return () => window.clearTimeout(id) },
    hidden: () => document.visibilityState === 'hidden',
    onVisibility: (run) => listen(document, 'visibilitychange', run),
    onOnline: (run) => listen(window, 'online', run),
    storage: () => { try { return window.sessionStorage } catch { return null } },
    unsaved: input.unsaved,
    saved: input.saved,
    onEdit: input.onEdit,
    navigate: (to) => (to === 'reload' ? window.location.reload() : window.location.assign(to)),
  }
}

/** This tab's connection. */
export const connection: Connection = createConnection(browserEnv())
