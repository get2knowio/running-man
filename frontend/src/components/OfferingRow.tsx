import { blockedSentence, FINDING_WORDS, LAN_NOT_MEASURED, PEER_WORDS, type EngineView } from '../../../shared/separation'
import type { HostView, OfferingView } from '../../../shared/snapshot'
import CapacityCard from './CapacityCard'
import { formatTime } from './format'
import { kindLabels, kindOnHost, MACOS_OWN_USE, offeringTitle, runsOn, SBX_LICENCE, siblings } from './hostText'

/**
 * One thing a host reports it can run: what it is, the labels its runners carry, how a workflow
 * asks for it, and — where this release can start it — its capacity with Start and Drain.
 */
export default function OfferingRow({ host, offering }: { host: HostView; offering: OfferingView }) {
  const title = offeringTitle(offering)
  const others = siblings(host, offering)
  const here = kindOnHost(offering, others)
  if (!offering.known) {
    return (
      <section className="offering offering-unknown" aria-label={`${title} on ${host.name}`}>
        <div className="card-head">
          <div>
            <p className="eyebrow">Offering · {offering.offering}</p>
            <h3 className="card-title">{title}</h3>
          </div>
          <span className="status status-muted">not supported by this release</span>
        </div>
        <div className="card-body">
          <p>
            {host.name} reports that it can run this. This release cannot verify or start it, so nothing is started for it and no
            runner carries labels for it.
            {offering.withdrawnAt !== null && ` No longer offered since ${formatTime(offering.withdrawnAt)}.`}
          </p>
        </div>
      </section>
    )
  }
  if (offering.engine) return <EngineOffering host={host} offering={offering} engine={offering.engine} />
  // A macOS guest kind (005): what holds it comes first, with the command its owner runs on the Mac; then what the Mac measured.
  const guest = offering.guest
  return (
    <div className="offering-row" data-offering={offering.offering} {...(guest ? { 'data-kind': 'guest' } : {})}>
      <CapacityCard host={host} offering={offering} />
      <div className="card-body">
        {guest && (
          <>
            <p className="offering-note">
              A job on this kind gets a macOS virtual machine of its own on {host.name}, cloned for that one job and deleted
              after it. {MACOS_OWN_USE}
            </p>
            {guest.hold && guest.hold.code === 'test_pending' && (
              // Not a fault and nothing to do: the Mac is making room for its own test, and opens the kind again by itself.
              <div className="message message-info message-flush" role="status" aria-label={`Why ${title} waits on ${host.name}`}>
                <p><strong>Waiting for a test: no new guest is started until it has been made.</strong> <WithCommands text={guest.hold.sentence} /></p>
                <p><WithCommands text={guest.hold.fix} /></p>
                {guest.hold.detail && <p>{guest.hold.detail}</p>}
              </div>
            )}
            {guest.hold && guest.hold.code !== 'test_pending' && (
              <div className="message message-warning message-flush" role="status" aria-label={`Why ${title} is held on ${host.name}`}>
                <p><strong>Held: no job is given one.</strong> <WithCommands text={guest.hold.sentence} /></p>
                <p><WithCommands text={guest.hold.fix} /></p>
                {guest.hold.detail && <p className="mono">Observed: {guest.hold.detail}</p>}
              </div>
            )}
            {guest.lines.length > 0 && (
              <ul className="measured" aria-label={`What ${host.name} measured of ${title}`}>
                {guest.lines.map((line) => <li key={line}>{line}</li>)}
              </ul>
            )}
          </>
        )}
        <dl className="facts facts-mono" aria-label={`How a workflow reaches ${title} on ${host.name}`}>
          <div><dt>Runner labels</dt><dd>{offering.labels.join(', ')}</dd></div>
          <div><dt>This host only</dt><dd>{runsOn(['self-hosted', ...here, host.deploymentLabel])}</dd></div>
          <div><dt>This kind, any host</dt><dd>{runsOn(kindLabels(offering, others))}</dd></div>
          {host.extraLabels.map((label) => (
            <div key={label}><dt>Any host with {label}</dt><dd>{runsOn(['self-hosted', ...here, label])}</dd></div>
          ))}
          {offering.source === 'implied' && (
            <div><dt>Reported</dt><dd>not by the worker: it is older than 0.6.0, and such a worker runs only this</dd></div>
          )}
        </dl>
        {guest && (
          <p className="offering-note">
            A macOS runner carries <code>macOS</code> and <code>tart-vm</code> besides this host’s own and extra labels. A job that
            names only <code>self-hosted</code>, <code>ARM64</code> or one of this host’s labels can be given any kind of runner
            that carries them, on this Mac or another host: name <code>macOS</code> for a macOS job and <code>linux</code> for a Linux one.
          </p>
        )}
      </div>
    </div>
  )
}

/** A sentence in which what stands between backticks is a command to copy. */
function WithCommands({ text }: { text: string }) {
  return <>{text.split('`').map((part, index) => (index % 2 === 1 ? <code key={index}>{part}</code> : part))}</>
}

const AGENT: Record<EngineView['hostAgent'], string> = {
  not_reachable: 'not reachable from inside',
  reachable: 'reachable from inside',
  not_measured: 'not measured',
}
const INNER: Record<EngineView['innerEngine'], string> = { ok: 'its own, inside the sandbox', missing: 'none found', not_usable: 'there, and not usable', not_measured: 'not measured' }

/**
 * What a host says of the sandboxes it made for jobs: each is tested before it is given a runner, and counted. A
 * worker that does not test them one by one (0.14.1 or before) is said to be that, with what it does instead.
 */
function validationWords(validation: EngineView['validation']): string {
  if (validation === null) {
    return 'not tested one by one: this host’s worker is 0.14.1 or older. It tests stand-in sandboxes every five minutes instead, and starts no job on a test older than fifteen. Update the worker.'
  }
  const { passed, failed, lastFailure, recheckAt } = validation
  const counted = `${passed} passed, ${failed} failed since the worker started`
  // The one full check the worker makes by itself for a hold: said with its time, so nobody waits for a second.
  const rechecked = recheckAt != null ? ` One automatic re-check of a hold was made, ${formatTime(recheckAt)}; no other is made for that hold.` : ''
  if (lastFailure === null) return `tested: ${counted}.${rechecked}`
  return `tested: ${counted}. The last that failed${lastFailure.at !== null ? `, ${formatTime(lastFailure.at)}` : ''} (${lastFailure.code}), was removed and given no runner; nothing was asked of GitHub for it.${rechecked}`
}

/**
 * An engine runner's kind on a host (013): a job is given a machine of its own with a container engine inside. What
 * holds it comes first, with the command its owner runs; then what was measured, in three values and never rounded
 * up — "not measured" is said as that, and the local network is never said to be kept apart.
 */
function EngineOffering({ host, offering, engine }: { host: HostView; offering: OfferingView; engine: EngineView }) {
  const title = offeringTitle(offering)
  // The host's own label for this kind: the one ending as such a label does that is neither the kind's nor the method's.
  const method = offering.offering.split('/')[2]
  const own = offering.labels.find((label) => label.toLowerCase().endsWith('-sandbox') && label !== 'linux-sandbox' && label !== method)
  const blocked = engine.egressBlocked ? blockedSentence(engine.egressBlocked) : null
  const outgoing =
    engine.egress === 'limited'
      ? `limited to ${engine.egressNames ?? 'the'} allowed names and patterns`
      : engine.egress === 'not_limited'
        ? 'not limited: a job can connect anywhere'
        : 'not measured'
  return (
    <div className="offering-row" data-offering={offering.offering} data-kind="engine">
      <CapacityCard host={host} offering={offering} />
      <div className="card-body">
        <p className="offering-note">
          A job on this kind gets a virtual machine of its own with a container engine inside, so it can build and run
          containers without this host’s engine. {SBX_LICENCE}
        </p>
        {engine.hold && (
          <div className="message message-warning message-flush" role="status" aria-label={`Why ${title} is held on ${host.name}`}>
            <p><strong>Held: no job is given one.</strong> <WithCommands text={engine.hold.sentence} /></p>
            <p><WithCommands text={engine.hold.fix} /></p>
            {engine.hold.detail && <p className="mono">Observed: {engine.hold.detail}</p>}
          </div>
        )}
        {!engine.hold && offering.offeringMax === 0 && (
          <p className="message message-info message-flush">
            Its maximum on {host.name} is 0, so nothing can be started. On the host: <code>running-man-worker limit --offering {offering.offering} &lt;n&gt;</code>
          </p>
        )}
        {blocked && <p className="message message-warning message-flush"><WithCommands text={blocked} /></p>}
        <dl className="facts" aria-label={`What ${host.name} measured of ${title}`}>
          <div><dt>Tool</dt><dd>{engine.tool ?? 'not measured'}</dd></div>
          <div><dt>This host, from inside</dt><dd>{FINDING_WORDS[engine.separation.host]}</dd></div>
          <div><dt>Another job’s sandbox</dt><dd>{PEER_WORDS[engine.separation.peer]}</dd></div>
          <div><dt>Your local network</dt><dd>{engine.separation.lan === 'not_measured' ? LAN_NOT_MEASURED : FINDING_WORDS[engine.separation.lan]}</dd></div>
          <div><dt>Your SSH agent</dt><dd>{AGENT[engine.hostAgent]}</dd></div>
          <div><dt>Container engine</dt><dd>{INNER[engine.innerEngine]}</dd></div>
          <div><dt>Outgoing</dt><dd>{outgoing}</dd></div>
          {engine.machine.cpus !== null && engine.machine.memoryMb !== null && (
            <div><dt>Each sandbox</dt><dd>{engine.machine.cpus} CPUs, up to {engine.machine.memoryMb} MB of this host’s memory</dd></div>
          )}
          <div><dt>Survives a worker restart</dt><dd>{engine.survivesWorker === null ? 'not measured' : engine.survivesWorker ? 'yes' : 'no'}</dd></div>
          <div><dt>Each sandbox, before its runner</dt><dd>{validationWords(engine.validation)}</dd></div>
          {engine.measuredAt !== null && (
            <div>
              <dt>{engine.validation === null ? 'Measured' : 'Last full check'}</dt>
              <dd>
                {formatTime(engine.measuredAt)}{engine.observed ? ` — ${engine.observed}` : ''}
                {engine.validation !== null && ' Made with stand-in sandboxes when the kind is turned on, the worker starts, a check is run on the host, or something read of the tool changes: not by the clock.'}
              </dd>
            </div>
          )}
        </dl>
        <dl className="facts facts-mono" aria-label={`How a workflow reaches ${title} on ${host.name}`}>
          <div><dt>Runner labels</dt><dd>{offering.labels.join(', ')}</dd></div>
          {own && <div><dt>This host only</dt><dd>{runsOn(['self-hosted', own])}</dd></div>}
          <div><dt>This kind, any host</dt><dd>{runsOn(offering.labels.slice(0, 3))}</dd></div>
        </dl>
        <p className="offering-note">
          Engine runners carry neither <code>linux</code> nor this host’s own or extra labels: a job that does not ask for
          {' '}<code>linux-sandbox</code> is never given one.
        </p>
      </div>
    </div>
  )
}
