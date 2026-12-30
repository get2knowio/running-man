import { useEffect, type DependencyList } from 'react'
import { SignedOutError, UnreachableError } from './client'
import { connection as tabConnection, type Connection } from './connection'

/** Time, as a poller asks for it: given, so that a test can make it pass. */
export interface PollTimers {
  every(ms: number, run: () => void): () => void
}
const realTimers: PollTimers = {
  every: (ms, run) => { const id = window.setInterval(run, ms); return () => window.clearInterval(id) },
}

/** After repeated failures of its own, a poller asks at most this many turns apart less one. */
const MOST_RESTS = 7

export interface Turn {
  /** The first question since the poller started, or since the tab was looked at again. */
  first: boolean
  /** Aborted when the answer is no longer wanted: the poller stopped, the tab was hidden, or the operator is signed out. */
  signal: AbortSignal
}

export interface PollOptions {
  ask: (turn: Turn) => Promise<unknown>
  /** Ask again this often. Without it the question is put once, and again only until the server has answered it. */
  everyMs?: number
  /** Keep going while the tab is not looked at: for a connection that is held open, not for one that asks. */
  whileHidden?: boolean
  timers?: PollTimers
  connection?: Connection
}

/**
 * The one way this app asks the server anything again and again. Every poller is the same:
 *
 * - one question at a time: while one is unanswered the next is not put;
 * - signed out (`connection.ts`): it stops for good, with every other poller, at once;
 * - the server not reached: it waits, and the connection tries one poller for all of them, with a growing pause;
 * - a failure of its own while the server answers: it lets one turn pass, then three, then seven;
 * - a tab nobody is looking at: it does not ask (unless `whileHidden`), and starts over when the tab is looked at.
 *
 * Returns what stops it.
 */
export function startPolling({ ask, everyMs, whileHidden = everyMs === undefined, timers = realTimers, connection = tabConnection }: PollOptions): () => void {
  let stopped = false
  let done = false
  let waiting = false
  let asking = false
  let failures = 0
  let resting = 0
  let first = true
  // One run: from a start to the next pause. An answer to an earlier run's question is nobody's.
  let run = 0
  let abort = new AbortController()
  let stopTicker: (() => void) | null = null

  function put(): Promise<void> {
    if (stopped || done || asking) return Promise.resolve()
    asking = true
    waiting = false
    const mine = run
    const turn: Turn = { first, signal: abort.signal }
    first = false
    const over = () => mine === run && !stopped
    return Promise.resolve()
      .then(() => ask(turn))
      .then(
        () => {
          if (!over()) return
          asking = false
          failures = 0
          resting = 0
          if (everyMs === undefined) done = true
        },
        (problem: unknown) => {
          if (!over()) return
          asking = false
          // Every poller has been halted by the connection.
          if (problem instanceof SignedOutError) return
          if (problem instanceof UnreachableError) { waiting = true; return }
          // The server answered, and this question failed: once is the answer; again and again is asked less often.
          if (everyMs === undefined) { done = true; return }
          failures += 1
          resting = Math.min(2 ** (failures - 1), MOST_RESTS + 1) - 1
        }
      )
  }

  function tick() {
    if (stopped || done) return
    if (connection.status() !== 'live') { waiting = !asking; return }
    if (resting > 0) { resting -= 1; return }
    void put()
  }

  function begin() {
    if (stopped || stopTicker) return
    first = true
    if (connection.status() === 'live') void put()
    else waiting = true
    if (everyMs !== undefined) stopTicker = timers.every(everyMs, tick)
  }

  function pause() {
    stopTicker?.()
    stopTicker = null
    abort.abort()
    abort = new AbortController()
    run += 1
    asking = false
    waiting = false
  }

  let unregister = () => {}
  let unwatch = () => {}

  function stop() {
    if (stopped) return
    pause()
    stopped = true
    unregister()
    unwatch()
  }

  unregister = connection.register({ waiting: () => waiting && !stopped, ask: put, halt: stop })
  if (stopped) return stop
  if (!whileHidden) unwatch = connection.onVisibility(() => (connection.hidden() ? pause() : begin()))

  if (whileHidden || !connection.hidden()) begin()
  return stop
}

/** `startPolling` for as long as a component is shown and `deps` stay as they are. `enabled: false` asks nothing. */
export function usePolling(ask: (turn: Turn) => Promise<unknown>, deps: DependencyList, options: Omit<PollOptions, 'ask'> & { enabled?: boolean } = {}): void {
  const { enabled = true, everyMs, whileHidden, timers, connection } = options
  useEffect(() => {
    if (!enabled) return
    return startPolling({ ask, everyMs, whileHidden, timers, connection })
    // The question is the caller's, and changes when what it is asked about does: `deps`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, enabled, everyMs, whileHidden, timers, connection])
}
