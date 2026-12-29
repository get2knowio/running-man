import type { HostView, OfferingView } from '../../../shared/snapshot'
import CapacityCard from './CapacityCard'
import { formatTime } from './format'
import { kindLabels, kindOnHost, offeringTitle, runsOn, siblings } from './hostText'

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
  return (
    <div className="offering-row" data-offering={offering.offering}>
      <CapacityCard host={host} offering={offering} />
      <div className="card-body">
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
      </div>
    </div>
  )
}
