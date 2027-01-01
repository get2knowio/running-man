import { useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Snapshot } from '../../../shared/snapshot'
import { apiFetch } from '../api/client'
import { connection as tabConnection, type Connection } from '../api/connection'
import { usePolling, type PollTimers } from '../api/poll'
import { AppStateContext } from './appStateStore'

const RECONNECT_DELAY_MS = 5000
/** A stream that held this long was a working one: when it ends, the next is opened without counting a failure. */
const SETTLED_MS = 30_000

/** The whole dashboard state, pushed over one server-sent event stream. */
export function AppStateProvider({ children, connection = tabConnection, timers, load = () => apiFetch<Snapshot>('/api/state') }: {
  children: ReactNode
  connection?: Connection
  timers?: PollTimers
  load?: () => Promise<Snapshot>
}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [connectionError, setConnectionError] = useState<string | null>(null)

  // The stream is a poller like any other (`api/poll.ts`): its question is answered when the stream ends.
  usePolling(
    async ({ signal }) => {
      // A plain request first: it can tell signed out from not reached, which EventSource cannot report. A stream is
      // opened only once this has been answered, so a proxy that turns the operator away is asked once, not twice.
      const current = await load()
      if (signal.aborted) return
      if (current) setSnapshot((previous) => previous ?? current)

      const opened = connection.now()
      let heard = false
      await new Promise<void>((resolve, reject) => {
        const es = new EventSource('/api/events', { withCredentials: true })
        const close = () => { es.close(); signal.removeEventListener('abort', stopped) }
        const stopped = () => { close(); resolve() }
        signal.addEventListener('abort', stopped)
        es.addEventListener('snapshot', (event) => {
          try {
            setSnapshot(JSON.parse(event.data) as Snapshot)
            setConnectionError(null)
            heard = true
            connection.alive()
          } catch {
            /* ignore a malformed frame */
          }
        })
        es.addEventListener('ping', () => connection.alive())
        es.onerror = () => {
          // Left alone, the browser opens the stream again every few seconds for as long as the tab lives, whatever
          // answers. It is closed here instead, and the next turn asks the plain question first.
          close()
          if (heard && connection.now() - opened >= SETTLED_MS) return resolve()
          setConnectionError('Lost connection to the server. Reconnecting…')
          reject(new Error('The event stream ended.'))
        }
      })
    },
    [],
    { everyMs: RECONNECT_DELAY_MS, whileHidden: true, connection, timers }
  )

  // Signed out or the server not reached is said once for the whole page; what the stream says of itself is for
  // a server that answers and a stream that does not hold.
  const status = useSyncExternalStore(connection.subscribe, connection.status)
  return (
    <AppStateContext.Provider value={{ snapshot, connectionError: status === 'live' ? connectionError : null, apply: setSnapshot }}>
      {children}
    </AppStateContext.Provider>
  )
}
