import { useState, useEffect, useCallback } from 'react'
import { apiFetch } from '../api/client'

export interface Pool {
  id: string
  name: string
  target_type: 'org' | 'repo'
  target: string
  runner_url: string
  runner_name_prefix: string
  runner_labels: string
  runner_group: string
  runner_image: string
  desired_count: number
  runner_workdir: string
  disable_update: boolean
  docker_host: string | null
  docker_tls_ca_path: string | null
  docker_tls_cert_path: string | null
  docker_tls_key_path: string | null
  created_at: string
  updated_at: string
}

export type CreatePoolInput = Omit<Pool, 'id' | 'created_at' | 'updated_at'>

export function usePools() {
  const [pools, setPools] = useState<Pool[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refetch = useCallback(async () => {
    try {
      setLoading(true)
      const data = await apiFetch<Pool[]>('/api/pools')
      setPools(data)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load pools')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { refetch() }, [refetch])

  const createPool = useCallback(async (input: CreatePoolInput): Promise<Pool> => {
    const pool = await apiFetch<Pool>('/api/pools', {
      method: 'POST',
      body: JSON.stringify(input),
    })
    await refetch()
    return pool
  }, [refetch])

  const deletePool = useCallback(async (id: string): Promise<void> => {
    await apiFetch(`/api/pools/${id}`, { method: 'DELETE' })
    setPools(prev => prev.filter(p => p.id !== id))
  }, [])

  return { pools, loading, error, refetch, createPool, deletePool }
}
