import { useEffect, useState, type ReactNode } from 'react'
import type { Snapshot } from '../../../shared/snapshot'
import { apiFetch } from '../api/client'
import { AppStateContext } from './appStateStore'

const RECONNECT_DELAY_MS = 5000

/** The whole dashboard state, pushed over one server-sent event stream. */
export function AppStateProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [connectionError, setConnectionError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let source: EventSource | null = null

    function connect() {
      if (cancelled) return
      // A plain request first: it redirects to sign-in on 401, which EventSource cannot report.
      apiFetch<Snapshot>('/api/state')
        .then((current) => {
          if (!cancelled && current) setSnapshot((previous) => previous ?? current)
        })
        .catch(() => {})

      const es = new EventSource('/api/events', { withCredentials: true })
      source = es
      es.addEventListener('snapshot', (event) => {
        try {
          setSnapshot(JSON.parse(event.data) as Snapshot)
          setConnectionError(null)
        } catch {
          /* ignore a malformed frame */
        }
      })
      es.onerror = () => {
        // The browser retries by itself unless the connection is closed for good.
        if (es.readyState !== EventSource.CLOSED || cancelled) return
        setConnectionError('Lost connection to the server. Reconnecting…')
        clearTimeout(retryTimer)
        retryTimer = setTimeout(connect, RECONNECT_DELAY_MS)
      }
    }

    connect()
    return () => {
      cancelled = true
      clearTimeout(retryTimer)
      source?.close()
    }
  }, [])

  return (
    <AppStateContext.Provider value={{ snapshot, connectionError, apply: setSnapshot }}>
      {children}
    </AppStateContext.Provider>
  )
}
