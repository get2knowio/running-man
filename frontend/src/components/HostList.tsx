import { useState } from 'react'
import type { RunnerView, Snapshot } from '../../../shared/snapshot'
import { ApiError, apiFetch, errorText } from '../api/client'
import { useAppState } from '../context/appStateStore'
import ConfirmDialog from './ConfirmDialog'
import HostCard from './HostCard'
import { count } from './landscapeText'
import More from './More'
import PairDialog from './PairDialog'
import RunnerLines from './RunnerLines'
import type { Linking } from './TargetList'
import { useNarrow } from './useNarrow'
import { UpdateAllButton, UpdateRunBanner } from './UpdateAll'

/**
 * Every host that has registered, in the order they were paired: one row each, and beneath it every runner that
 * occupies a slot there, saying whom it serves. A host exists here only because an operator paired it.
 */
export default function HostList({ marked, onMark, only }: Linking = {}) {
  const { snapshot, apply } = useAppState()
  const [pairing, setPairing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<RunnerView | null>(null)
  const narrow = useNarrow()
  if (!snapshot) return null
  const { hosts, pool, runners } = snapshot
  const inScope = (runner: RunnerView) => !only || (runner.target != null && only.has(runner.target.id))

  async function act(request: () => Promise<unknown>) {
    setError(null)
    try {
      await request()
      const current = await apiFetch<Snapshot>('/api/state')
      if (current) apply(current)
    } catch (e) {
      setError(errorText(e))
    }
  }

  async function stop(runner: RunnerView, confirmBusy: boolean) {
    setConfirming(null)
    await act(async () => {
      try {
        await apiFetch(`/api/runners/${runner.id}/stop`, { method: 'POST', body: JSON.stringify({ confirmBusy }) })
      } catch (e) {
        if (e instanceof ApiError && e.code === 'confirm_required') setConfirming(runner)
        else throw e
      }
    })
  }
  const full = pool.hosts >= pool.hostCeiling

  const pairButton = (
    <button
      type="button"
      className="button button-primary"
      disabled={full}
      aria-describedby={full ? 'pair-blocked' : undefined}
      onClick={() => setPairing(true)}
    >
      Pair a runner host
    </button>
  )

  return (
    <section className="stack" aria-labelledby="hosts-title">
      <div className="section-head">
        <h2 id="hosts-title" className="section-heading">
          {hosts.length === 0 ? 'Nothing has registered yet' : `${count(runners.length, 'runner')} on ${count(hosts.length, 'host')}`}
        </h2>
        {hosts.length > 0 && <div className="inline-actions"><UpdateAllButton />{pairButton}</div>}
      </div>
      {snapshot.updateRun && <UpdateRunBanner run={snapshot.updateRun} />}
      {full && <p id="pair-blocked" className="message message-warning message-flush">This server manages at most {pool.hostCeiling} hosts. Unpair or revoke one to pair another.</p>}
      {hosts.length === 0 && (
        <div className="card">
          <div className="card-body card-body-top">
            <p>Pair a machine to register it. It then reports what it can run.</p>
            <More label="How a machine registers, and what it can run">
              <p>
                Running Man manages whatever has registered with it. A machine registers when you pair it: you copy one command
                from here and run it there. Nothing can register by itself.
              </p>
              <p>
                A host reports what it can run, measured on the machine. This release starts Linux runners in a container, ARM64 or
                x64, each on a host of that same architecture. It does not run macOS jobs.
              </p>
            </More>
          </div>
          <div className="card-actions">{pairButton}</div>
        </div>
      )}
      {hosts.length > 0 && (
        <div className="host-table">
          <div className="host-cols" aria-hidden="true">
            <span />
            <span>Host</span>
            <span>Kind</span>
            <span className="host-col-labels">Labels</span>
            <span>Runners</span>
            <span>State</span>
            <span>Contact</span>
            <span className="host-col-worker">Worker</span>
            <span>Attention</span>
          </div>
          {hosts.map((host) => {
            const mine = runners.filter((runner) => runner.hostId === host.id)
            const shown = mine.filter(inScope)
            return (
              <div key={host.id} id={`host-${host.id}-row`} className="pool-host">
                {/* A lone host that has never been started is opened: Start is the next thing to press. Otherwise its row and its runners say enough. */}
                <HostCard host={host} defaultOpen={hosts.length === 1 && !host.offerings.some((offering) => offering.capacity?.everEnabled)} />
                {(() => {
                  const lines = (
                    <RunnerLines
                      host={host} runners={shown} hidden={mine.length - shown.length} now={snapshot.landscape?.at ?? Date.now()} marked={marked} onMark={onMark}
                      onStop={(runner) => (runner.state === 'busy' ? setConfirming(runner) : void stop(runner, false))}
                      onCleanup={(runner) => void act(() => apiFetch(`/api/runners/${runner.id}/cleanup`, { method: 'POST' }))}
                    />
                  )
                  if (!narrow || mine.length === 0) return lines
                  // On a phone a host is its one row until its runners are asked for; a host that needs a look shows them.
                  const look = !host.inContact || host.offerings.some((offering) => offering.capacity?.hold?.kind) || !host.worker.supported || Boolean(host.worker.update?.look) || shown.some((runner) => runner.interruption || runner.whatToDo)
                  return (
                    <details className="runner-fold" open={look || undefined}>
                      <summary>{count(mine.length, 'runner')}</summary>
                      {lines}
                    </details>
                  )
                })()}
              </div>
            )
          })}
        </div>
      )}
      {error && <p className="message message-error message-flush" role="alert">{error}</p>}
      {hosts.length > 0 && (
        <p className="note">
          Every host can take jobs from every repository listed on this page, for the kinds it offers. A runner is registered for one account or
          repository at a time, and a slot nobody needs moves to where jobs are waiting.
        </p>
      )}
      {confirming && (
        <ConfirmDialog
          title="Stop a busy runner?"
          body="A job is in progress. Stopping abandons it."
          confirmLabel="Stop and abandon job"
          onCancel={() => setConfirming(null)}
          onConfirm={() => void stop(confirming, true)}
        />
      )}
      {pairing && <PairDialog onClose={() => setPairing(false)} />}
    </section>
  )
}
