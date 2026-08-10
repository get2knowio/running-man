import { useEffect, useState } from 'react'
import { usePoolStatusStream, type PoolStatus } from '../context/poolStatusStore'

export type { RunnerInstance, PoolStatus } from '../context/poolStatusStore'

/**
 * Freshness window for a single pool's status before the card shows a stale
 * warning instead of sitting blank. Comfortably above the worst case for a
 * brand-new pool to appear on the stream (server resync interval + one poll
 * cycle, ~12-24s) — a stale timeout too close to that cadence flags healthy
 * connections as broken (see PR description: try-hola/hola hit this with too
 * tight a heartbeat timeout and had to widen it).
 */
export const POOL_STATUS_STALE_TIMEOUT_MS = 30_000

/**
 * Per-pool view onto the single shared `/api/status` stream (see
 * PoolStatusContext). Keeps the same `{ status, error }` shape the previous
 * per-pool-EventSource implementation returned, so `PoolCard` didn't need to
 * change.
 */
export function usePoolStatus(poolId: string) {
  const { entries, connectionError } = usePoolStatusStream()
  const entry = entries.get(poolId)
  const [stale, setStale] = useState(false)

  useEffect(() => {
    setStale(false)
    const lastEventAt = entry?.lastEventAt ?? null
    // No event yet for this pool: give it a full window from now (e.g. it was
    // just created) rather than flagging it stale on the very first render.
    const remaining = lastEventAt
      ? Math.max(POOL_STATUS_STALE_TIMEOUT_MS - (Date.now() - lastEventAt), 0)
      : POOL_STATUS_STALE_TIMEOUT_MS
    const timer = setTimeout(() => setStale(true), remaining)
    return () => clearTimeout(timer)
  }, [entry?.lastEventAt])

  const status: PoolStatus | null = entry?.status ?? null

  let error: string | null = status?.error ?? null
  if (connectionError) {
    error = connectionError
  } else if (stale) {
    error = 'No status update received recently. This pool may be showing stale data.'
  }

  return { status, error }
}
