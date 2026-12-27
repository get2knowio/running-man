import { useState } from 'react'
import { useAppState } from '../context/appStateStore'
import HostCard from './HostCard'
import PairDialog from './PairDialog'

/** Every host that has registered, in the order they were paired. A host exists here only because an operator paired it. */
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
        <div>
          <p className="eyebrow">Runner hosts</p>
          <h2 id="hosts-title" className="section-heading">
            {hosts.length === 0 ? 'Nothing has registered yet' : `${hosts.length} ${hosts.length === 1 ? 'host' : 'hosts'} registered`}
          </h2>
        </div>
        {hosts.length > 0 && pairButton}
      </div>
      {full && <p id="pair-blocked" className="message message-warning message-flush">This server manages at most {pool.hostCeiling} hosts. Unpair or revoke one to pair another.</p>}
      {hosts.length === 0 && (
        <div className="card card-featured">
          <div className="card-body card-body-top">
            <p>
              Running Man manages whatever has registered with it. A machine registers when you pair it: you copy one command
              from here and run it there. Nothing can register by itself.
            </p>
            <p>
              A host reports what it can run, measured on the machine. This release starts Linux runners in a container, ARM64 or
              x64, each on a host of that same architecture. It does not run macOS jobs.
            </p>
          </div>
          <div className="card-actions">{pairButton}</div>
        </div>
      )}
      {hosts.map((host) => <HostCard key={host.id} host={host} />)}
      {pairing && <PairDialog onClose={() => setPairing(false)} />}
    </section>
  )
}
