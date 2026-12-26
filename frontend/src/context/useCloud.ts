import { useCallback, useEffect, useState } from 'react'
import type { CloudView } from '../../../shared/cloud-view'
import { errorText } from '../api/client'
import { isCloudView, type CloudApi } from '../api/cloud'

export interface CloudState {
  view: CloudView | null
  error: string | null
  /** Shows a view a request returned. */
  show: (view: unknown) => void
  reload: () => void
}

/**
 * The cloud view, loaded once and again whenever `stamp` changes: the dashboard
 * snapshot carries a summary, and a change in it means the full view moved too.
 */
export function useCloud(api: CloudApi, stamp: string): CloudState {
  const [view, setView] = useState<CloudView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [turn, setTurn] = useState(0)

  useEffect(() => {
    let current = true
    api
      .getCloud()
      .then((loaded) => {
        if (!current) return
        if (isCloudView(loaded)) {
          setView(loaded)
          setError(null)
        }
      })
      .catch((e) => current && setError(errorText(e)))
    return () => {
      current = false
    }
  }, [api, stamp, turn])

  const show = useCallback((next: unknown) => {
    if (isCloudView(next)) {
      setView(next)
      setError(null)
    }
  }, [])
  const reload = useCallback(() => setTurn((n) => n + 1), [])
  return { view, error, show, reload }
}
