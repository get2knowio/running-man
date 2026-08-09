import { useState, useEffect, useRef } from 'react'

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

export function usePoolStatus(poolId: string) {
  const [status, setStatus] = useState<PoolStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const esRef = useRef<EventSource | null>(null)

  useEffect(() => {
    const url = `/api/pools/${poolId}/status`

    function connect() {
      const es = new EventSource(url, { withCredentials: true })
      esRef.current = es

      es.addEventListener('status', (e) => {
        try {
          setStatus(JSON.parse(e.data))
          setError(null)
        } catch { /* ignore */ }
      })

      es.addEventListener('error', (e) => {
        if ((e as MessageEvent).data) {
          try {
            setError(JSON.parse((e as MessageEvent).data).error)
          } catch { /* ignore */ }
        }
      })

      es.onerror = () => {
        es.close()
        setTimeout(connect, 5000)
      }
    }

    connect()
    return () => { esRef.current?.close() }
  }, [poolId])

  return { status, error }
}
