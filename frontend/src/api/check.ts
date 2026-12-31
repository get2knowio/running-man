import type { Connection } from './connection'

/** A form being filled in asks whether the operator is still signed in when no request has been answered for this long. */
export const CHECK_AFTER_MS = 15_000
export const CHECK_PATH = '/api/session'

/**
 * A lapsed sign-in is learnt before a form is submitted, on pages where nothing asks on a timer.
 *
 * There is no timer here either. When a field of a form is typed in and no request has been answered for
 * `CHECK_AFTER_MS`, one small request is made; what comes back reports to the connection like any other answer, so
 * a sign-in proxy turning it away shows the signed-out notice while the form still holds what was typed. A page
 * that is not typed in asks nothing; a page that asks on its own (the dashboard) has a fresh answer and asks nothing
 * more; while typing goes on, at most one request per `CHECK_AFTER_MS`.
 */
export function checkWhileEditing({ connection, ask }: { connection: Pick<Connection, 'onEdit' | 'status' | 'answeredAt' | 'now'>; ask: () => Promise<unknown> }): () => void {
  let asking = false
  return connection.onEdit(() => {
    // Not reached: the connection is trying again by itself. Signed out: it is known.
    if (asking || connection.status() !== 'live') return
    const answered = connection.answeredAt()
    // Nothing answered yet: the page's first request is on its way and will say.
    if (answered === null || connection.now() - answered < CHECK_AFTER_MS) return
    asking = true
    const done = () => { asking = false }
    ask().then(done, done)
  })
}
