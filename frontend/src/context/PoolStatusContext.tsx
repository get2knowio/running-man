import { useEffect, useRef, useState, type ReactNode } from 'react'
import { PoolStatusContext, type PoolStatus, type StreamEntry } from './poolStatusStore'

const RECONNECT_DELAY_MS = 5000

/**
 * Single shared `/api/status` SSE connection for the whole dashboard (fixes #4).
 *
 * Previously every `PoolCard` opened its own `EventSource`, and browsers cap
 * concurrent HTTP/1.1 connections at 6 per origin — the 7th+ pool card queued
 * forever with no error shown, and ordinary API calls queued behind the
 * streams too. Mounting exactly one `EventSource` here and fanning updates
 * out via context means pool count no longer affects connection count at all.
 */
export function PoolStatusProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<Map<string, StreamEntry>>(new Map())
  const [connectionError, setConnectionError] = useState<string | null>(null)
  const esRef = useRef<EventSource | null>(null)

  useEffect(() => {
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined

    function connect() {
      if (cancelled) return
      const es = new EventSource('/api/status', { withCredentials: true })
      esRef.current = es

      es.addEventListener('status', (e) => {
        try {
          const parsed = JSON.parse(e.data) as PoolStatus
          setConnectionError(null)
          setEntries((prev) => {
            const next = new Map(prev)
            next.set(parsed.pool_id, { status: parsed, lastEventAt: Date.now() })
            return next
          })
        } catch {
          /* ignore malformed frame */
        }
      })

      // `ping` events exist only to resync the pool subscription list and keep
      // idle connections (dashboards with zero pools) alive; nothing to do here.

      es.onerror = () => {
        // A server-sent `event: error` would also land here if we listened for
        // one, so only treat a genuinely dropped connection as reconnect-worthy.
        if (es.readyState !== EventSource.CLOSED) return
        if (cancelled) return
        setConnectionError('Lost connection to the status stream. Reconnecting…')
        retryTimer = setTimeout(connect, RECONNECT_DELAY_MS)
      }
    }

    connect()
    return () => {
      cancelled = true
      if (retryTimer) clearTimeout(retryTimer)
      esRef.current?.close()
    }
  }, [])

  return (
    <PoolStatusContext.Provider value={{ entries, connectionError }}>
      {children}
    </PoolStatusContext.Provider>
  )
}
