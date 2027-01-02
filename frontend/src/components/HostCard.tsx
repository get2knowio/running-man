import { useState, type FormEvent } from 'react'
import { cpuHintsText, imageUserText, limitAbsence, reportsRunnerLimits, reservedSum, reservedText, runnerLimitsText } from '../../../shared/resources'
import type { HostView, Snapshot } from '../../../shared/snapshot'
import { apiFetch, errorText } from '../api/client'
import { useAppState } from '../context/appStateStore'
import ConfirmDialog from './ConfirmDialog'
import CountsPanel from './CountsPanel'
import { formatTime } from './format'
import { hostNoun, hostOs, hostOsNote, hostRuns, offeringShort } from './hostText'
import More from './More'
import OfferingRow from './OfferingRow'
import RecoveryCard from './RecoveryCard'
import RevokeDialog from './RevokeDialog'
import StatusBadge from './StatusBadge'
import { underWay, updateWord, workerChip } from './updateText'
import WorkerUpdate from './WorkerUpdate'
import { olderThan } from './activityModel'

/** The first worker that measures its machine's CPU and memory (012). */
const MEASURES_FROM = '0.9.0'

/** Measured on the host with two throwaway containers; information, not a limit. */
const ISOLATION_LABELS = {
  isolated: 'runners cannot reach each other',
  not_isolated: 'runners can reach each other',
  unknown: 'could not be checked',
} as const

const KIND = { paired: 'paired', built_in: 'built in' } as const

/** A sentence of the worker's, with what it wrote between backticks shown as a command. */
const withCommands = (text: string) => text.split('`').map((part, index) => (index % 2 === 1 ? <code key={index}>{part}</code> : part))

/** The extra labels as typed: separated by spaces or commas, in the order given. */
const parseLabels = (text: string): string[] => text.split(/[\s,]+/).filter(Boolean)
const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((label, index) => label === b[index])

/**
 * One host: a row that says what it is, what it holds and whether it needs a look; opened, what it is as
 * measured, what it offers with the capacity of each, and what may be done to it alone.
 */
export default function HostCard({ host, defaultOpen = false }: { host: HostView; defaultOpen?: boolean }) {
  const { snapshot, apply } = useAppState()
  const [open, setOpen] = useState(defaultOpen)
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
  // Said by the host itself: runners with no CPU or memory limit where more than one may run at once, and every kind
  // of runner at its maximum reserving more than three quarters of the machine's memory. Shown, never counted as
  // a host that needs a look: both are the host owner's to weigh.
  const unlimited = host.perRunner === null ? null : limitAbsence(host.perRunner, host.maxRunners)
  const reserved = host.reserved === null ? null : { text: reservedText(host.reserved), warning: reservedSum(host.reserved).warning, kinds: host.reserved.kinds.length }
  const known = host.offerings.filter((offering) => offering.known)
  /** The kinds whose runners carry the host's labels; an engine kind's do not (013). */
  const labelled = known.filter((offering) => offering.engine === undefined)
  const engines = known.length - labelled.length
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

  // What the row says of the host's runners: every offering this release can start, together.
  const capacities = known.flatMap((offering) => (offering.capacity ? [offering.capacity] : []))
  const count = (pick: (actual: { starting: number; idle: number; busy: number }) => number) => capacities.reduce((sum, capacity) => sum + pick(capacity.actual), 0)
  const busy = count((actual) => actual.busy)
  const idle = count((actual) => actual.idle)
  const starting = count((actual) => actual.starting)
  // A slot is drawn as wanted only where a standing runner is asked for: not one that what is served leaves free (issue #323).
  const wanted = capacities.reduce((sum, capacity) => sum + (capacity.enabled ? (capacity.asked ?? capacity.target) : 0), 0)
  const slots = Math.max(host.maximum.value, busy + idle + starting)
  const said = (actual: { starting: number; idle: number; busy: number }) => `${actual.starting > 0 ? `${actual.starting} starting, ` : ''}${actual.busy} busy, ${actual.idle} idle`
  /** A host with more than one kind of runner says each kind's own share of its one maximum (issue #59); with one kind, nothing changes. */
  const kinds = known.filter((offering) => offering.capacity !== null).map((offering) => ({ short: offeringShort(offering, known), capacity: offering.capacity!, key: offering.offering }))
  const several = kinds.length > 1
  /** The words beside the meter, which say all the meter shows. */
  const held = several
    ? `${kinds.map((kind) => `${kind.short}: ${said(kind.capacity.actual)}`).join('; ')}; of ${host.maximum.value} in all`
    : `${said({ starting, idle, busy })} of ${host.maximum.value}`
  /** The same, short enough for the row: how many each kind holds now. */
  const heldShort = several
    ? `${kinds.map((kind) => `${kind.short} ${kind.capacity.actual.starting + kind.capacity.actual.idle + kind.capacity.actual.busy}`).join(' · ')} of ${host.maximum.value}`
    : held
  const update = host.worker.update
  const chip = workerChip(host)
  // An update that is under way, or ended badly, is said in place of "version differs": it is why the version differs.
  const updateSaid = update !== null && update.state !== 'done' && update.state !== 'cancelled'
  const foreign = host.recovery.unrecognised.containers.length + host.recovery.unrecognised.registrations.length
  // A worker's version is marked on the row only when it costs the operator something: it is too old to be given
  // runners, or older than the first that measures its machine. Another patch of the same release is not news;
  // the opened row states both versions.
  const versionMark = !host.worker.supported
    ? 'worker too old'
    : !host.worker.match && olderThan(host.worker.version, MEASURES_FROM) ? `no measurements: worker ${host.worker.version}, needs ${MEASURES_FROM}` : null
  // One word each, most pressing first; the body says the rest.
  const attention = [
    ...(capacities.some((capacity) => capacity.hold?.kind) ? ['held'] : []),
    ...(updateSaid ? [updateWord(update)] : []),
    // An update that ended well, or was cancelled, and whose host has no runner back: that is said too, beside any hold.
    ...(update && !updateSaid && update.look ? ['no runner back after its update'] : []),
    ...(versionMark && !(updateSaid && host.worker.supported) ? [versionMark] : []),
    ...(host.offerings.length === 0 && host.inContact ? ['offers nothing'] : []),
    ...(host.lastCheck && !host.lastCheck.pass ? ['check failed'] : []),
    ...(host.counts.agree === false ? ['counts differ'] : []),
    ...(foreign > 0 ? ['unrecognised items'] : []),
    ...(host.reservedLabels.length > 0 ? ['reserved label'] : []),
    ...(mixed.length > 0 ? ['mixed architectures'] : []),
  ]

  return (
    <section className="host-card" aria-labelledby={titleId}>
      <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary className="host-row">
          <span className="host-caret" aria-hidden="true" />
          <h2 id={titleId} className="host-name" title={host.name}>{host.name}</h2>
          <span className="host-kind" title={`${hostRuns(host)} · on ${hostOs(host)} · ${KIND[host.kind]}`}><span className="sr-only">Runs </span>{hostRuns(host)} · on {hostOs(host)}{host.kind === 'built_in' ? ' · built in' : ''}<span className="sr-only"> · {KIND[host.kind]}</span></span>
          <span className="host-labels" title={[host.deploymentLabel, ...host.extraLabels].join(', ')}>
            <span className="sr-only">label </span><span className="mono">{host.deploymentLabel}</span>
            {host.extraLabels.length > 0 && <> <span className="sr-only">· extra labels </span>+ <span className="mono">{host.extraLabels.join(', ')}</span></>}
          </span>
          <span className="host-capacity">
            <span className="slots" aria-hidden="true" title={held}>
              {Array.from({ length: slots }, (_, slot) => (
                <span
                  key={slot}
                  className={`slot ${slot < busy ? 'slot-busy' : slot < busy + idle ? 'slot-idle' : slot < busy + idle + starting ? 'slot-starting' : slot < wanted ? 'slot-wanted' : ''}`}
                />
              ))}
            </span>
            <span className="host-capacity-text" title={several ? held : undefined}>{several ? <><span aria-hidden="true">{heldShort}</span><span className="sr-only">{held}</span></> : held}</span>
          </span>
          <span className={`host-state ${several ? 'host-state-several' : ''}`}>
            {capacities.length === 0
              ? <span className="status status-muted">nothing to start</span>
              : several
                ? kinds.map((kind) => <span key={kind.key} className="host-state-kind"><span className="host-state-name">{kind.short}</span> <StatusBadge state={kind.capacity.status} /></span>)
                : capacities.map((capacity, index) => <StatusBadge key={index} state={capacity.status} />)}
          </span>
          <span
            className={`host-contact ${host.inContact ? '' : 'host-contact-lost'}`}
            title={host.lastSeenAt ? `Last contact ${formatTime(host.lastSeenAt)}` : 'No contact yet'}
          >
            {host.inContact ? 'in contact' : 'not in contact'}
          </span>
          <span className={`host-worker ${versionMark ? 'host-worker-behind' : ''}`} title={`worker ${host.worker.version} · server ${snapshot.versions.server}`}><span className="sr-only">worker </span>{host.worker.version}{chip && !underWay(update) && <> <span className={`chip chip-${chip.tone}`}>{chip.text}</span></>}</span>
          <span className={`host-attention ${attention[0] === 'held' || attention[0] === 'worker too old' || attention[0] === 'did not come back' || attention[0] === 'update failed' || attention[0] === 'update put back' ? 'host-attention-danger' : underWay(update) && attention[0] === updateWord(update) ? 'host-attention-info' : ''}`} title={attention.join(', ')}>
            {attention.length > 0 && <>{attention[0]}{attention.length > 1 && ` +${attention.length - 1}`}</>}
          </span>
        </summary>
        <div className="host-body">
          {error && <p className="message message-error message-flush" role="alert">{error}</p>}

          {host.reservedLabels.map((label) => (
            <div key={label} className="message message-warning message-flush" role="note" aria-label={`Reserved label ${label}`}>
              This {noun}'s label <span className="mono">{label}</span> is one Running Man itself gives to every runner of a kind, so a
              job that asks for <code>[self-hosted, {label}]</code> is meant for all such runners and not for this {noun} alone.
              <More label="Why, and what to do">
                It was chosen before 0.6.0 reserved it, and the upgrade kept it as it was: nothing was renamed, because workflows may name it. It
                could not be chosen today. When your workflows name another label, drain this {noun} and give it one of its own with
                "Rename or relabel".
              </More>
            </div>
          ))}

          {unlimited?.level === 'warning' && (
            <div className="message message-warning message-flush" role="note" aria-label="No CPU or memory limit">
              {withCommands(unlimited.text)} It is set on the {noun}; it cannot be changed here.
            </div>
          )}

          {reserved?.warning && (
            <div className="message message-warning message-flush" role="note" aria-label="Reserved memory">
              {withCommands(reserved.warning)}
            </div>
          )}

          {mixed.map((shared) => (
            <div key={shared.label} className="message message-warning message-flush">
              The label <span className="mono">{shared.label}</span> is carried by runners of more than one architecture ({shared.architectures.join(' and ')}
              {shared.others.length > 0 && `; also on ${shared.others.map((other) => other.name).join(', ')}`}).
              <More label="What that means for a job">
                GitHub gives a job that
                asks for <code>[self-hosted, {shared.label}]</code> to any idle runner with that label, of either architecture. Such a job
                must not depend on the architecture; one that does should name it too, or check <code>RUNNER_ARCH</code> in its first step.
              </More>
            </div>
          ))}
          {/* The worker against this server: what differs, what that means, and what to do about it — said once, here. */}
          {(!host.worker.match || update !== null) && <WorkerUpdate host={host} />}
          {!host.inContact && <p>Start <code>running-man-worker run</code> on the {noun}.</p>}
          {hostOsNote(host) && <p>{hostOsNote(host)}</p>}
          {host.offerings.length === 0 && (
            <p role="status">
              {host.inContact
                ? `${host.name} reports nothing this release can run. Its container engine must be of the machine’s own architecture: nothing is run under emulation.`
                : `${host.name} has not said what it can run yet. It says so when its worker runs.`}
            </p>
          )}
          {known.length > 1 && (
            <p className="offering-note" role="note" aria-label={`Kinds of runner on ${host.name}`}>
              {host.name} runs {known.length} kinds of runner, which share its maximum of {host.maximum.value}. Each has its own capacity, Drain and
              Resume below; "Drain this host" drains them all.{' '}
              {labelled.length > 1 && (
                <>
                  Every {engines > 0 ? 'runner that is not an engine runner' : 'runner here'} carries the host's label{host.extraLabels.length > 0 ? 's' : ''}, whatever it
                  runs, so a job that names only <code>[self-hosted, {host.deploymentLabel}]</code> can be given to any {engines > 0 ? 'of those kinds' : 'kind'}: name the kind too, as
                  "This host only" shows for each.{' '}
                </>
              )}
              {engines > 0 && (
                <>
                  An engine runner carries none of the host's labels: a job that names <code>[self-hosted, {host.deploymentLabel}]</code> is
                  never given one, and a job that asks for <code>linux-sandbox</code> is given nothing else.
                </>
              )}
            </p>
          )}
          {host.offerings.map((offering) => <OfferingRow key={offering.offering} host={host} offering={offering} />)}

          <div className="host-section">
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
              <div>
                <dt>Per runner</dt>
                <dd>
                  {host.perRunner !== null
                    ? [runnerLimitsText(host.perRunner), cpuHintsText(host.perRunner)].filter((part) => part !== null).join(' · ')
                    : reportsRunnerLimits(host.worker.version)
                      ? `not reported: the worker cannot read its own setting, and starts no runner until it can. Run running-man-worker status on the ${noun} to see why.`
                      : 'not reported by the worker (one before 0.5.1 never does)'}
                  <div>
                    {host.lastCheck === null || host.lastCheck.imageUser === null
                      ? 'Runner image user: not reported (a worker before 0.6.1 never does; otherwise, with the next check).'
                      : `Runner image user: ${imageUserText(host.lastCheck.imageUser, host.perRunner?.hardened ?? null)} · read from ${host.lastCheck.imageRef}`}
                  </div>
                  {reserved && (reserved.kinds > 1 || reserved.warning) && <div>Reserved by every kind together, at their maximums: {reserved.text}.</div>}
                  <div>
                    Set on the {noun} with <code>running-man-worker resources</code> and <code>running-man-worker hardening</code>; it cannot be changed here.
                  </div>
                </dd>
              </div>
            </dl>
          </div>
          <div className="host-split">
            <CountsPanel host={host} />
            <RecoveryCard host={host} />
          </div>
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
                  <small>Up to 8, separated by spaces. Only while this host is drained.</small>
                </label>
              </div>
              <More label="How extra labels differ from the label">
                Unlike the label above, several hosts may have the same extra label: a job that asks
                for it runs on whichever of them has an idle runner.
              </More>
              <div className="inline-actions">
                <button type="button" className="button button-secondary" onClick={() => { setEditing(false); setName(host.name); setLabel(host.deploymentLabel); setExtra(host.extraLabels.join(' ')) }}>Cancel</button>
                <button type="submit" className="button button-primary" disabled={sending}>Save</button>
              </div>
            </form>
          )}
          <div className="host-actions">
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
            {drainFirst && (
              <span id={`unpair-blocked-${host.id}`} className="note">
                {lost
                  ? `If this ${noun} is not coming back, stop each of its runners. A few minutes later they are given up and it can be unpaired. Or use Revoke.`
                  : `Drain this host first to unpair it.`}
              </span>
            )}
          </div>
          <More label="Unpair or revoke?">
            Unpair is the tidy way out: the host is drained and has confirmed it is empty. Revoke ends the pairing at once,
            whatever the {noun} is doing, and cannot be undone. Neither touches any other host.
          </More>
          <More label="Remove it from the machine">
            On the machine, <code>{host.os === 'linux' ? 'sudo running-man-worker remove' : 'running-man-worker remove'}</code> does
            all of it for a host set up with the setup command: it drains, waits for the job, unpairs here, and removes the
            service, the program and the pairing{host.os === 'linux' ? ', and the worker’s own user' : ''}. Docker is left as it is.
          </More>
        </div>
      </details>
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
