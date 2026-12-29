import { useState } from 'react'
import { useAppState } from '../context/appStateStore'
import HostCard from './HostCard'
import More from './More'
import PairDialog from './PairDialog'
import { UpdateAllButton, UpdateRunBanner } from './UpdateAll'

/** Every host that has registered, in the order they were paired: one row each. A host exists here only because an operator paired it. */
export default function HostList() {
  const { snapshot } = useAppState()
  const [pairing, setPairing] = useState(false)
  if (!snapshot) return null
  const { hosts, pool } = snapshot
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
          {hosts.length === 0 ? 'Nothing has registered yet' : `${hosts.length} ${hosts.length === 1 ? 'host' : 'hosts'} registered`}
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
          {hosts.map((host) => <HostCard key={host.id} host={host} defaultOpen={hosts.length === 1} />)}
        </div>
      )}
      {pairing && <PairDialog onClose={() => setPairing(false)} />}
    </section>
  )
}
