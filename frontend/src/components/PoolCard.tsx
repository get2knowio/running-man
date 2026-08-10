import { useState } from 'react'
import { usePoolStatus } from '../hooks/usePoolStatus'
import { apiFetch } from '../api/client'
import RunnerRow from './RunnerRow'
import LogDrawer from './LogDrawer'
import type { Pool } from '../hooks/usePools'

interface PoolCardProps {
  pool: Pool
  onDelete: () => Promise<void>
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
      // onDelete removes the pool definition; deleting here as well would 404
      // on the second call and leave the card on screen.
      await onDelete()
    } catch (err) {
      setActionMsg(`Deprovision error: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const summary = status?.summary
  const isLocal = !pool.docker_host

  return (
    <article className="pool-card">
      {/* Header */}
      <div className="pool-head">
        <div>
          <h2 className="pool-title">{pool.name}</h2>
          <div className="pool-meta">
            <span className="chip">
              {pool.target_type}
            </span>
            <span>{pool.target}</span>
            <span className="chip">{isLocal ? 'local host' : 'remote host'}</span>
          </div>
        </div>
        <div className="live-summary" aria-live="polite">
          <span className="live-dot" />
          {summary ? (
            <span>{summary.online}/{summary.total} online{summary.busy > 0 ? ` · ${summary.busy} busy` : ''}</span>
          ) : (
            <span>Connecting…</span>
          )}
        </div>
      </div>

      {/* Error banners */}
      {statusError && <p className="message message-error">{statusError}</p>}
      {status && !status.docker_host_reachable && (
        <p className="message message-warning">Docker host unreachable. Runner status may be stale.</p>
      )}
      {actionMsg && <p className="message message-info">{actionMsg}</p>}

      {/* Runner table */}
      {status && status.runners.length > 0 && (
        <div className="runner-wrap">
          <table className="runner-table">
            <thead>
              <tr>
                <th>Slot</th><th>Container</th><th>Docker</th><th>GitHub</th><th><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {status.runners.map(r => (
                <RunnerRow key={r.slot} runner={r} onViewLogs={setLogSlot} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Actions */}
      <div className="pool-actions">
        <div className="scale-control" aria-label="Desired runner count">
          <button
            onClick={() => scale(count - 1)}
            disabled={count <= 1 || scaling}
            aria-label="Decrease runner count"
          >−</button>
          <span aria-live="polite">{count}</span>
          <button
            onClick={() => scale(count + 1)}
            disabled={count >= 20 || scaling}
            aria-label="Increase runner count"
          >+</button>
        </div>

        <button
          onClick={launch}
          disabled={launching}
          className="button button-primary"
        >
          {launching ? 'Launching…' : 'Launch pool'}
        </button>
        <button
          onClick={() => setShowDrainDialog(true)}
          className="button button-warning"
        >
          Drain
        </button>
        <button
          onClick={() => setShowDeprovisionDialog(true)}
          className="button button-danger"
        >
          Deprovision
        </button>
      </div>

      {/* Drain dialog */}
      {showDrainDialog && (
        <div className="modal-backdrop" role="presentation">
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="drain-title">
            <h3 id="drain-title">Drain {pool.name}?</h3>
            <p>Idle runners stop immediately. Active jobs get time to finish before shutdown.</p>
            <label className="field">
              <span>Wait time in minutes</span>
              <input
                type="number"
                value={drainTimeout}
                onChange={e => setDrainTimeout(Number(e.target.value))}
                min={1} max={120}
                className="input"
              />
            </label>
            <div className="modal-actions">
              <button onClick={() => setShowDrainDialog(false)} className="button button-secondary">Cancel</button>
              <button onClick={drain} className="button button-warning">Drain pool</button>
            </div>
          </div>
        </div>
      )}

      {/* Deprovision dialog */}
      {showDeprovisionDialog && (
        <div className="modal-backdrop" role="presentation">
          <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="deprovision-title">
            <h3 id="deprovision-title">Deprovision {pool.name}?</h3>
            <p>This permanently removes every container, GitHub runner registration, and the saved pool definition.</p>
            <div className="modal-actions">
              <button onClick={() => setShowDeprovisionDialog(false)} className="button button-secondary">Keep pool</button>
              <button onClick={deprovision} className="button button-danger">Deprovision</button>
            </div>
          </div>
        </div>
      )}

      {/* Log drawer */}
      {logSlot !== null && (
        <LogDrawer poolId={pool.id} slot={logSlot} onClose={() => setLogSlot(null)} />
      )}
    </article>
  )
}
