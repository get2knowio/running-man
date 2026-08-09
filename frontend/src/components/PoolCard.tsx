import { useState } from 'react'
import { usePoolStatus } from '../hooks/usePoolStatus'
import { apiFetch } from '../api/client'
import RunnerRow from './RunnerRow'
import LogDrawer from './LogDrawer'
import type { Pool } from '../hooks/usePools'

interface PoolCardProps {
  pool: Pool
  onDelete: () => void
}

export default function PoolCard({ pool, onDelete }: PoolCardProps) {
  const { status, error: statusError } = usePoolStatus(pool.id)
  const [launching, setLaunching] = useState(false)
  const [actionMsg, setActionMsg] = useState<string | null>(null)
  const [logSlot, setLogSlot] = useState<number | null>(null)
  const [showDrainDialog, setShowDrainDialog] = useState(false)
  const [drainTimeout, setDrainTimeout] = useState(30)
  const [showDeprovisionDialog, setShowDeprovisionDialog] = useState(false)
  const [scaling, setScaling] = useState(false)
  const [count, setCount] = useState(pool.desired_count)

  async function launch() {
    setLaunching(true)
    setActionMsg(null)
    try {
      const result = await apiFetch<{ started: number; already_running: number; message: string }>(
        `/api/pools/${pool.id}/start`, { method: 'POST' }
      )
      setActionMsg(result.message)
    } catch (err) {
      setActionMsg(`Error: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setLaunching(false)
    }
  }

  async function scale(newCount: number) {
    setScaling(true)
    try {
      await apiFetch(`/api/pools/${pool.id}/scale`, {
        method: 'POST',
        body: JSON.stringify({ desired_count: newCount }),
      })
      setCount(newCount)
    } catch (err) {
      setActionMsg(`Scale error: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setScaling(false)
    }
  }

  async function drain() {
    setShowDrainDialog(false)
    try {
      const result = await apiFetch<{ message: string }>(`/api/pools/${pool.id}/drain`, {
        method: 'POST',
        body: JSON.stringify({ timeout_minutes: drainTimeout }),
      })
      setActionMsg(result.message)
    } catch (err) {
      setActionMsg(`Drain error: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function deprovision() {
    setShowDeprovisionDialog(false)
    try {
      const result = await apiFetch<{ message: string }>(`/api/pools/${pool.id}/deprovision`, {
        method: 'POST',
      })
      setActionMsg(result.message)
      await apiFetch(`/api/pools/${pool.id}`, { method: 'DELETE' }).catch(() => {})
      onDelete()
    } catch (err) {
      setActionMsg(`Deprovision error: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const summary = status?.summary
  const isLocal = !pool.docker_host

  return (
    <div className="bg-white rounded-xl shadow border border-gray-200 p-5 space-y-4">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">{pool.name}</h2>
          <div className="flex items-center gap-2 mt-1 text-sm text-gray-600">
            <span className={`px-2 py-0.5 text-xs rounded-full font-medium ${pool.target_type === 'org' ? 'bg-purple-100 text-purple-700' : 'bg-blue-100 text-blue-700'}`}>
              {pool.target_type}
            </span>
            <span>{pool.target}</span>
            {!isLocal && <span className="px-2 py-0.5 text-xs rounded-full bg-orange-100 text-orange-700">remote docker</span>}
          </div>
        </div>
        <div className="text-right text-sm">
          {summary ? (
            <span className="text-green-700 font-medium">{summary.online}/{summary.total} online{summary.busy > 0 ? `, ${summary.busy} busy` : ''}</span>
          ) : (
            <span className="text-gray-400">Loading...</span>
          )}
        </div>
      </div>

      {/* Error banners */}
      {statusError && <p className="text-xs text-red-600 bg-red-50 rounded p-2">{statusError}</p>}
      {status && !status.docker_host_reachable && (
        <p className="text-xs text-orange-600 bg-orange-50 rounded p-2">⚠ Docker host unreachable</p>
      )}
      {actionMsg && <p className="text-xs text-blue-700 bg-blue-50 rounded p-2">{actionMsg}</p>}

      {/* Runner table */}
      {status && status.runners.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500">
                <th className="py-1 px-3">Slot</th>
                <th className="py-1 px-3">Container</th>
                <th className="py-1 px-3">Docker</th>
                <th className="py-1 px-3">GitHub</th>
                <th className="py-1 px-3"></th>
              </tr>
            </thead>
            <tbody>
              {status.runners.map(r => (
                <RunnerRow key={r.slot} runner={r} poolId={pool.id} onViewLogs={setLogSlot} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-gray-100">
        <div className="flex items-center gap-1">
          <button
            onClick={() => scale(count - 1)}
            disabled={count <= 1 || scaling}
            className="px-2 py-1 text-sm bg-gray-100 hover:bg-gray-200 disabled:opacity-40 rounded"
          >−</button>
          <span className="text-sm px-2">{count}</span>
          <button
            onClick={() => scale(count + 1)}
            disabled={count >= 20 || scaling}
            className="px-2 py-1 text-sm bg-gray-100 hover:bg-gray-200 disabled:opacity-40 rounded"
          >+</button>
        </div>

        <button
          onClick={launch}
          disabled={launching}
          className="px-3 py-1 text-sm bg-green-600 hover:bg-green-700 disabled:bg-green-400 text-white rounded transition-colors"
        >
          {launching ? 'Launching...' : '▶ Launch'}
        </button>
        <button
          onClick={() => setShowDrainDialog(true)}
          className="px-3 py-1 text-sm bg-yellow-500 hover:bg-yellow-600 text-white rounded transition-colors"
        >
          ⏸ Drain
        </button>
        <button
          onClick={() => setShowDeprovisionDialog(true)}
          className="px-3 py-1 text-sm bg-red-600 hover:bg-red-700 text-white rounded transition-colors"
        >
          🗑 Deprovision
        </button>
      </div>

      {/* Drain dialog */}
      {showDrainDialog && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-40">
          <div className="bg-white rounded-xl p-6 max-w-sm w-full shadow-xl space-y-4">
            <h3 className="font-semibold text-gray-900">Drain Pool</h3>
            <p className="text-sm text-gray-600">Idle runners will stop immediately. Busy runners will be waited on.</p>
            <label className="block text-sm">
              <span className="text-gray-700">Wait up to <strong>{drainTimeout}</strong> minutes for busy runners</span>
              <input
                type="number"
                value={drainTimeout}
                onChange={e => setDrainTimeout(Number(e.target.value))}
                min={1} max={120}
                className="mt-1 block w-full border border-gray-300 rounded px-2 py-1 text-sm"
              />
            </label>
            <div className="flex gap-2 justify-end">
              <button onClick={() => setShowDrainDialog(false)} className="px-3 py-1 text-sm bg-gray-100 hover:bg-gray-200 rounded">Cancel</button>
              <button onClick={drain} className="px-3 py-1 text-sm bg-yellow-500 hover:bg-yellow-600 text-white rounded">Drain</button>
            </div>
          </div>
        </div>
      )}

      {/* Deprovision dialog */}
      {showDeprovisionDialog && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-40">
          <div className="bg-white rounded-xl p-6 max-w-sm w-full shadow-xl space-y-4">
            <h3 className="font-semibold text-gray-900">Deprovision Pool?</h3>
            <p className="text-sm text-gray-600">This will stop all containers, delete GitHub runner registrations, and remove containers. The pool definition will be deleted.</p>
            <div className="flex gap-2 justify-end">
              <button onClick={() => setShowDeprovisionDialog(false)} className="px-3 py-1 text-sm bg-gray-100 hover:bg-gray-200 rounded">Cancel</button>
              <button onClick={deprovision} className="px-3 py-1 text-sm bg-red-600 hover:bg-red-700 text-white rounded">Deprovision</button>
            </div>
          </div>
        </div>
      )}

      {/* Log drawer */}
      {logSlot !== null && (
        <LogDrawer poolId={pool.id} slot={logSlot} onClose={() => setLogSlot(null)} />
      )}
    </div>
  )
}
