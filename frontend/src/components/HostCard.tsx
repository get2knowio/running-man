import { useState } from 'react'
import { reportsRunnerLimits, runnerLimitsText } from '../../../shared/resources'
import type { PairingOffer, Snapshot } from '../../../shared/snapshot'
import { apiFetch, errorText } from '../api/client'
import { useAppState } from '../context/appStateStore'
import ConfirmDialog from './ConfirmDialog'
import { formatTime } from './format'
import PairDialog from './PairDialog'
import RevokeDialog from './RevokeDialog'

/** Measured on the Mac with two throwaway containers; information, not a limit. */
const ISOLATION_LABELS = {
  isolated: 'runners cannot reach each other',
  not_isolated: 'runners can reach each other',
  unknown: 'could not be checked',
} as const

export default function HostCard() {
  const { snapshot, apply } = useAppState()
  const [offer, setOffer] = useState<PairingOffer | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [revoking, setRevoking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!snapshot) return null
  const { host, capacity, runners, versions } = snapshot
  // A silent Mac may be unpaired although it never confirmed its containers gone.
  const drainFirst = Boolean(
    host && (capacity?.enabled || runners.some((runner) => runner.endedAt === null) || (runners.length > 0 && host.inContact)),
  )
  const macLost = Boolean(host && !host.inContact && !capacity?.enabled)
  // A redeemed command must not reappear if the Mac is later unpaired.
  if (host && offer) setOffer(null)

  async function pair() {
    setError(null)
    try {
      setOffer(await apiFetch<PairingOffer>('/api/pairing', { method: 'POST' }))
    } catch (e) {
      setError(errorText(e))
    }
  }

  async function unpair() {
    setConfirming(false)
    setError(null)
    try {
      apply(await apiFetch<Snapshot>('/api/host', { method: 'DELETE' }))
      setOffer(null)
    } catch (e) {
      setError(errorText(e))
    }
  }

  return (
    <section className="card" aria-labelledby="host-title">
      <div className="card-head">
        <div>
          <p className="eyebrow">Runner host</p>
          <h2 id="host-title" className="card-title">{host ? host.displayName : 'No runner host paired'}</h2>
        </div>
        {host && (
          <span className={`status ${host.inContact ? 'status-success' : 'status-danger'}`}>
            {host.inContact ? 'in contact' : 'not in contact'}
          </span>
        )}
      </div>
      <div className="card-body">
        {error && <p className="message message-error message-flush" role="alert">{error}</p>}
        {!host && <p>Pair one runner host. Only it can launch runners. It runs Linux ARM64 jobs in Docker, not macOS jobs. Needs an Apple Silicon Mac for now.</p>}
        {host && (
          <dl className="facts">
            <div><dt>Hardware</dt><dd>{host.chip} · {host.model} · {host.hwArch}</dd></div>
            <div><dt>macOS</dt><dd>{host.osVersion}</dd></div>
            <div><dt>Worker</dt><dd>{host.workerVersion} · server {versions.server}</dd></div>
            <div><dt>Last contact</dt><dd>{host.lastSeenAt ? formatTime(host.lastSeenAt) : 'never'}</dd></div>
            <div>
              <dt>Architecture</dt>
              <dd>
                {host.architecture.value}
                {host.architecture.source === 'runner_verification'
                  ? ` · verified by a runner, ${formatTime(host.architecture.verifiedAt)}`
                  : ` · measured at pairing, ${formatTime(host.architecture.verifiedAt)}; no runner has verified it yet`}
              </dd>
            </div>
            <div>
              <dt>Container engine</dt>
              <dd>
                {host.engine.available === null ? 'not reported' : host.engine.available ? 'available' : 'unavailable'}
                {host.engine.observed && ` · ${host.engine.observed}`}
                {host.engine.reason && ` · ${host.engine.reason}`}
                {host.engine.reportedAt !== null && ` · as of ${formatTime(host.engine.reportedAt)}`}
              </dd>
            </div>
            <div><dt>Local maximum</dt><dd>{host.maxRunners}{host.maxRunnersKnown ? '' : ' (not reported)'}</dd></div>
            <div>
              <dt>Per runner</dt>
              <dd>
                {host.perRunner !== null
                  ? runnerLimitsText(host.perRunner)
                  : reportsRunnerLimits(host.workerVersion)
                    ? 'not reported: the worker cannot read its own setting, and starts no runner until it can. Run running-man-worker status on the Mac to see why.'
                    : 'not reported by the worker (one before 0.5.1 never does)'}
                <div>
                  Set on the Mac with <code>running-man-worker resources</code> and <code>running-man-worker hardening</code>; it cannot be changed here.
                </div>
              </dd>
            </div>
            <div>
              <dt>Runner isolation</dt>
              <dd>
                {host.isolation === null
                  ? 'not measured'
                  : `${ISOLATION_LABELS[host.isolation.result]} · measured ${formatTime(host.isolation.at)}`}
                {host.isolation?.observed && <div>{host.isolation.observed}</div>}
              </dd>
            </div>
            <div>
              <dt>Last check</dt>
              <dd>
                {host.lastCheck === null
                  ? 'none yet'
                  : `${host.lastCheck.pass ? 'native ARM64' : 'failed'} · ${host.lastCheck.imageRef} · ${formatTime(host.lastCheck.at)}`}
                {host.lastCheck?.stale && ' · from before the Mac last came back'}
                {host.lastCheck?.reasons.map((reason) => <div key={reason}>{reason}</div>)}
              </dd>
            </div>
          </dl>
        )}
        {host && !versions.match && (
          <p className="message message-warning message-flush">
            {versions.workerSupported
              ? 'The worker and the server are different versions. Upgrade them together.'
              : 'This worker is too old to be given anything to start. Update it to the server’s version.'}
          </p>
        )}
        {host && !host.inContact && <p>Start <code>running-man-worker run</code> on the Mac.</p>}
        {drainFirst && (
          <p id="unpair-blocked">
            {macLost
              ? 'If this Mac is not coming back, stop each of its runners. A few minutes later they are given up and it can be unpaired. Or use Revoke.'
              : 'Drain the pool first to unpair this Mac.'}
          </p>
        )}
        {host && (
          <p>
            Unpair is the tidy way out: the pool is drained and the Mac has confirmed it is empty. Revoke ends the
            pairing at once, whatever the Mac is doing, and cannot be undone.
          </p>
        )}
      </div>
      <div className="card-actions">
        {host ? (
          <>
            <button type="button" className="button button-secondary" disabled={drainFirst} aria-describedby={drainFirst ? 'unpair-blocked' : undefined} onClick={() => setConfirming(true)}>
              Unpair
            </button>
            <button type="button" className="button button-danger" onClick={() => setRevoking(true)}>Revoke</button>
          </>
        ) : (
          <button type="button" className="button button-primary" onClick={pair}>Pair a runner host</button>
        )}
      </div>
      {/* The dialog closes itself once the Mac appears. */}
      {offer && !host && <PairDialog offer={offer} onClose={() => setOffer(null)} />}
      {revoking && host && (
        <RevokeDialog
          busy={runners.filter((runner) => runner.state === 'busy' && runner.endedAt === null).map((runner) => runner.name)}
          onClose={() => setRevoking(false)}
        />
      )}
      {confirming && host && (
        <ConfirmDialog
          title="Unpair this Mac?"
          body="It will no longer be able to launch runners. Pairing again needs a new code."
          confirmLabel="Unpair"
          onCancel={() => setConfirming(false)}
          onConfirm={unpair}
        />
      )}
    </section>
  )
}
