import { createContext, useContext } from 'react'

export interface RunnerInstance {
  slot: number
  container_name: string
  container_id: string | null
  container_status: string
  github_runner_id: number | null
  github_runner_name: string | null
  github_status: string | null
  github_busy: boolean
  github_labels: string[]
  container_started_at: string | null
  last_seen_at: string | null
}

export interface PoolStatus {
  pool_id: string
  pool_name: string
  desired_count: number
  runners: RunnerInstance[]
  summary: { total: number; online: number; offline: number; busy: number }
  docker_host_reachable: boolean
  github_reachable: boolean
  error: string | null
  polled_at: string
}

export interface StreamEntry {
  status: PoolStatus
  /** When this pool's most recent `status` event arrived, for per-pool staleness detection. */
  lastEventAt: number
}

export interface PoolStatusContextValue {
  /** Latest known status per pool id, from the single shared `/api/status` stream. */
  entries: Map<string, StreamEntry>
  /** Set when the underlying EventSource itself is down (not a pool-scoped error, which travels on the payload). */
  connectionError: string | null
}

export const PoolStatusContext = createContext<PoolStatusContextValue | null>(null)

export function usePoolStatusStream(): PoolStatusContextValue {
  const ctx = useContext(PoolStatusContext)
  if (!ctx) throw new Error('usePoolStatusStream must be used within a PoolStatusProvider')
  return ctx
}
