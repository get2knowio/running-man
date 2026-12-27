import { useState, type FormEvent } from 'react'
import { imageUserText, reportsRunnerLimits, runnerLimitsText } from '../../../shared/resources'
import type { HostView, Snapshot } from '../../../shared/snapshot'
import { apiFetch, errorText } from '../api/client'
import { useAppState } from '../context/appStateStore'
import ConfirmDialog from './ConfirmDialog'
import CountsPanel from './CountsPanel'
import { formatTime } from './format'
import { hostNoun, hostOs } from './hostText'
import OfferingRow from './OfferingRow'
import RecoveryCard from './RecoveryCard'
import RevokeDialog from './RevokeDialog'

/** Measured on the host with two throwaway containers; information, not a limit. */
const ISOLATION_LABELS = {
  isolated: 'runners cannot reach each other',
  not_isolated: 'runners can reach each other',
  unknown: 'could not be checked',
} as const

const KIND = { paired: 'paired', built_in: 'built in' } as const

/** The extra labels as typed: separated by spaces or commas, in the order given. */
const parseLabels = (text: string): string[] => text.split(/[\s,]+/).filter(Boolean)
const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((label, index) => label === b[index])

/** One host: what it is as measured, what it offers with the capacity of each, and what may be done to it alone. */
export default function HostCard({ host }: { host: HostView }) {
  const { snapshot, apply } = useAppState()
  const [confirming, setConfirming] = useState(false)
  const [revoking, setRevoking] = useState(false)
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(host.name)
  const [label, setLabel] = useState(host.deploymentLabel)
  const [extra, setExtra] = useState(host.extraLabels.join(' '))
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  if (!snapshot) return null
  const runners = snapshot.runners.filter((runner) => runner.hostId === host.id)
  const noun = hostNoun(host)
  const known = host.offerings.filter((offering) => offering.known)
  const enabled = known.some((offering) => offering.capacity?.enabled)
  // A silent host may be unpaired although it never confirmed its containers gone.
  const drainFirst = enabled || runners.some((runner) => runner.endedAt === null) || (runners.length > 0 && host.inContact)
  const lost = !host.inContact && !enabled
  const titleId = `host-${host.id}`
  const mixed = host.sharedLabels.filter((shared) => shared.mixedArchitectures)

  async function request(path: string, init: RequestInit) {
    setError(null)
    setSending(true)
    try {
      const current = await apiFetch<Snapshot>(path, init)
      if (current) apply(current)
      setSending(false)
      return true
    } catch (e) {
      setError(errorText(e))
      setSending(false)
      return false
    }
  }

  async function unpair() {
    setConfirming(false)
    await request(`/api/hosts/${host.id}`, { method: 'DELETE' })
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    const body = {
      ...(name.trim() !== host.name ? { name: name.trim() } : {}),
      ...(label.trim() !== host.deploymentLabel ? { deploymentLabel: label.trim() } : {}),
      ...(sameList(parseLabels(extra), host.extraLabels) ? {} : { extraLabels: parseLabels(extra) }),
    }
    if (Object.keys(body).length === 0 || (await request(`/api/hosts/${host.id}`, { method: 'PUT', body: JSON.stringify(body) }))) setEditing(false)
  }

  /** The form starts from what the host is called now: it may have been renamed or relabelled since this card was first shown. */
  function startEditing() {
    setName(host.name)
    setLabel(host.deploymentLabel)
    setExtra(host.extraLabels.join(' '))
    setEditing(true)
  }

  const drainAll = (drain: boolean) => request(`/api/hosts/${host.id}/capacity`, { method: 'PUT', body: JSON.stringify({ drain }) })

  return (
    <section className="card card-featured host-card" aria-labelledby={titleId}>
      <div className="card-head">
        <div>
          <p className="eyebrow">Runner host · {KIND[host.kind]} · {hostOs(host)} · {host.architecture.value}</p>
          <h2 id={titleId} className="card-title">{host.name}</h2>
          <p className="host-label">
            label <span className="mono">{host.deploymentLabel}</span>
            {host.extraLabels.length > 0 && <> · extra labels <span className="mono">{host.extraLabels.join(', ')}</span></>}
          </p>
        </div>
        <span className={`status ${host.inContact ? 'status-success' : 'status-danger'}`}>
          {host.inContact ? 'in contact' : 'not in contact'}
        </span>
      </div>
      {error && <div className="card-body"><p className="message message-error message-flush" role="alert">{error}</p></div>}

      {host.reservedLabels.length > 0 && (
        <div className="card-body">
          {host.reservedLabels.map((label) => (
            <p key={label} className="message message-warning message-flush" role="note" aria-label={`Reserved label ${label}`}>
              This {noun}'s label <span className="mono">{label}</span> is one Running Man itself gives to every runner of a kind, so a
              job that asks for <code>[self-hosted, {label}]</code> is meant for all such runners and not for this {noun} alone. It was
              chosen before 0.6.0 reserved it, and the upgrade kept it as it was: nothing was renamed, because workflows may name it. It
              could not be chosen today. When your workflows name another label, drain this {noun} and give it one of its own with
              "Rename or relabel".
            </p>
          ))}
        </div>
      )}

      {mixed.length > 0 && (
        <div className="card-body">
          {mixed.map((shared) => (
            <p key={shared.label} className="message message-warning message-flush">
              The label <span className="mono">{shared.label}</span> is carried by runners of more than one architecture ({shared.architectures.join(' and ')}
              {shared.others.length > 0 && `; also on ${shared.others.map((other) => other.name).join(', ')}`}). GitHub gives a job that
              asks for <code>[self-hosted, {shared.label}]</code> to any idle runner with that label, of either architecture. Such a job
              must not depend on the architecture; one that does should name it too, or check <code>RUNNER_ARCH</code> in its first step.
            </p>
          ))}
        </div>
      )}
      {host.offerings.length === 0 && (
        <div className="card-body">
          <p role="status">
            {host.inContact
              ? `${host.name} reports nothing this release can run. Its container engine must be of the machine’s own architecture: nothing is run under emulation.`
              : `${host.name} has not said what it can run yet. It says so when its worker runs.`}
          </p>
        </div>
      )}
      {host.offerings.map((offering) => <OfferingRow key={offering.offering} host={host} offering={offering} />)}

      <div className="card-body">
        <h3 className="subhead">The machine, as measured</h3>
        <dl className="facts">
          <div><dt>Hardware</dt><dd>{host.chip} · {host.model} · {host.hwArch}</dd></div>
          <div><dt>{host.os === 'linux' ? 'Linux' : 'macOS'}</dt><dd>{host.osVersion}</dd></div>
          {host.displayName !== host.name && <div><dt>Its own name</dt><dd>{host.displayName}</dd></div>}
          <div><dt>Worker</dt><dd>{host.worker.version} · server {snapshot.versions.server}</dd></div>
          <div><dt>Paired</dt><dd>{formatTime(host.pairedAt)}</dd></div>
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
          <div>
            <dt>Maximum</dt>
            <dd>
              {host.maximum.value}{host.maximum.known ? '' : ' (not reported)'} · set on this host
            </dd>
          </div>
          <div>
            <dt>Per runner</dt>
            <dd>
              {host.perRunner !== null
                ? runnerLimitsText(host.perRunner)
                : reportsRunnerLimits(host.worker.version)
                  ? `not reported: the worker cannot read its own setting, and starts no runner until it can. Run running-man-worker status on the ${noun} to see why.`
                  : 'not reported by the worker (one before 0.5.1 never does)'}
              <div>
                {host.lastCheck === null || host.lastCheck.imageUser === null
                  ? 'Runner image user: not reported (a worker before 0.6.1 never does; otherwise, with the next check).'
                  : `Runner image user: ${imageUserText(host.lastCheck.imageUser, host.perRunner?.hardened ?? null)} · read from ${host.lastCheck.imageRef}`}
              </div>
              <div>
                Set on the {noun} with <code>running-man-worker resources</code> and <code>running-man-worker hardening</code>; it cannot be changed here.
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
                : `${host.lastCheck.pass ? 'native' : 'failed'} · ${host.lastCheck.imageRef} · ${formatTime(host.lastCheck.at)}`}
              {host.lastCheck?.stale && ` · from before the ${noun} last came back`}
              {host.lastCheck?.reasons.map((reason) => <div key={reason}>{reason}</div>)}
            </dd>
          </div>
        </dl>
        {!host.worker.match && (
          <p className="message message-warning message-flush">
            {host.worker.supported
              ? 'This host’s worker and the server are different versions. Upgrade them together.'
              : 'This worker is too old to be given anything to start. Update it to the server’s version.'}
          </p>
        )}
        {!host.inContact && <p>Start <code>running-man-worker run</code> on the {noun}.</p>}
        <CountsPanel host={host} />
        <RecoveryCard host={host} />
        {editing && (
          <form onSubmit={save} aria-label={`Rename ${host.name}`}>
            <div className="field-grid">
              <label className="field">
                <span>Name</span>
                <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={64} />
              </label>
              <label className="field">
                <span>Label</span>
                <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={64} />
                <small>Only while this host is drained: its runners are registered with the label, and workflows name it.</small>
              </label>
              <label className="field">
                <span>Extra labels</span>
                <input className="input" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="none" />
                <small>
                  Up to 8, separated by spaces. Unlike the label above, several hosts may have the same extra label: a job that asks
                  for it runs on whichever of them has an idle runner. Only while this host is drained.
                </small>
              </label>
            </div>
            <div className="modal-actions">
              <button type="button" className="button button-secondary" onClick={() => { setEditing(false); setName(host.name); setLabel(host.deploymentLabel); setExtra(host.extraLabels.join(' ')) }}>Cancel</button>
              <button type="submit" className="button button-primary" disabled={sending}>Save</button>
            </div>
          </form>
        )}
        {drainFirst && (
          <p id={`unpair-blocked-${host.id}`}>
            {lost
              ? `If this ${noun} is not coming back, stop each of its runners. A few minutes later they are given up and it can be unpaired. Or use Revoke.`
              : `Drain this host first to unpair it.`}
          </p>
        )}
        <p>
          Unpair is the tidy way out: the host is drained and has confirmed it is empty. Revoke ends the pairing at once,
          whatever the {noun} is doing, and cannot be undone. Neither touches any other host.
        </p>
      </div>
      <div className="card-actions">
        {known.length > 1 && (
          enabled ? (
            <button type="button" className="button button-warning" disabled={sending} onClick={() => drainAll(true)}>Drain this host</button>
          ) : (
            <button type="button" className="button button-primary" disabled={sending} onClick={() => drainAll(false)}>Resume this host</button>
          )
        )}
        {!editing && <button type="button" className="button button-secondary" onClick={startEditing}>Rename or relabel</button>}
        <button
          type="button"
          className="button button-secondary"
          disabled={drainFirst || sending}
          aria-describedby={drainFirst ? `unpair-blocked-${host.id}` : undefined}
          onClick={() => setConfirming(true)}
        >
          Unpair
        </button>
        <button type="button" className="button button-danger" onClick={() => setRevoking(true)}>Revoke</button>
      </div>
      {revoking && (
        <RevokeDialog
          host={host}
          busy={runners.filter((runner) => runner.state === 'busy' && runner.endedAt === null).map((runner) => runner.name)}
          onClose={() => setRevoking(false)}
        />
      )}
      {confirming && (
        <ConfirmDialog
          title={`Unpair ${host.name}?`}
          body="It will no longer be able to launch runners. Pairing again needs a new code. Other hosts are not affected."
          confirmLabel="Unpair"
          onCancel={() => setConfirming(false)}
          onConfirm={unpair}
        />
      )}
    </section>
  )
}
