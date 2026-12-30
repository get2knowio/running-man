import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import type { SpendView } from '../../../shared/cloud-view'
import { cloudApi, isSpendView, type CloudApi } from '../api/cloud'
import { useAppState } from '../context/appStateStore'
import AvailabilityCard from './AvailabilityCard'
import CloudCard from './CloudCard'
import { stateTitle } from './cloudText'
import { heartbeatLine } from './heartbeatText'
import { count } from './landscapeText'
import { formatMinutes, formatMoney } from './money'
import RecoveryCard from './RecoveryCard'
import { useNarrow } from './useNarrow'

/** The month's spend figures, read once and again when the snapshot's total moves. Asks GitHub nothing. */
function useSpend(api: CloudApi, stamp: string): SpendView | null {
  const [spend, setSpend] = useState<SpendView | null>(null)
  useEffect(() => {
    let current = true
    api.getSpend().then((loaded) => current && isSpendView(loaded) && setSpend(loaded)).catch(() => undefined)
    return () => {
      current = false
    }
  }, [api, stamp])
  return spend
}

/**
 * Cost and cloud, rolled up beneath the two lists: spend against budget, minutes still on cloud runners, minutes
 * run on own runners, and where new jobs go. Each links to the page where it is acted on. The last one still acts
 * on one repository: it names it, and holds today's cloud switch and availability cards.
 */
export default function RollupTiles({ api = cloudApi }: { api?: CloudApi }) {
  const { snapshot } = useAppState()
  const narrow = useNarrow()
  const cloud = snapshot?.cloud
  const spend = useSpend(api, JSON.stringify([cloud?.spend.totalMicros, cloud?.spend.period, cloud?.spend.readAt]))
  if (!snapshot || !cloud) return null
  const { landscape, heartbeat } = snapshot
  const actsOn = landscape?.actsOn ?? snapshot.repo?.fullName ?? null
  const served = landscape?.totals.repositories ?? snapshot.targets.reduce((sum, target) => sum + target.repositories.length, 0)
  const others = actsOn ? served - 1 : served
  // Before anything is served there is no cost and no switch to state: the two lists say what to do first. What a revocation left is still shown.
  if (served === 0 && !actsOn) return <RecoveryCard />
  const total = cloud.spend
  const destinations = (spend?.destinations ?? []).filter((destination) => !destination.removed)
  const cloudMinutes = destinations.reduce((sum, destination) => sum + (destination.figure.minutes ?? 0), 0)
  const own = spend?.ownRunners ?? null
  const used = total.totalMicros !== null && total.budgetMicros ? Math.min(100, Math.round((total.totalMicros / total.budgetMicros) * 100)) : null
  // What wants a decision is shown opened; a quiet switch stays one line. Waiting jobs are said in the strip and on
  // their repositories, so they open nothing here. On a phone only what cannot wait opens the cards, and the line
  // says how many warnings are inside.
  const urgent = cloud.state.kind !== 'own' || heartbeat?.status === 'stopped' || snapshot.lastRevocation !== null
  const open = urgent || (!narrow && cloud.warnings.length > 0)

  return (
    <section className="stack" aria-labelledby="cloud-tiles">
      <h2 id="cloud-tiles" className="section-heading">Cost and cloud</h2>
      <div className="tiles">
        <div className="tile">
          <h3 className="tile-label">Spend this month</h3>
          <p className="tile-value">
            <strong>{total.totalMicros === null ? 'unknown' : `${total.incomplete ? 'at least ' : ''}${formatMoney(total.totalMicros)}`}</strong>
            {total.budgetMicros !== null && ` of ${formatMoney(total.budgetMicros)} budget`}
            {total.incomplete && total.totalMicros !== null && <> <span className="status status-warning">incomplete</span></>}
          </p>
          {used !== null && <div className="tile-bar" aria-hidden="true"><i style={{ width: `${used}%` }} /></div>}
          <p className="tile-note">{total.includesEstimate ? 'Includes an estimate. ' : ''}{total.budgetMicros === null ? 'No budget set. ' : ''}<Link to="/spend">Spend</Link></p>
        </div>
        <div className="tile">
          <h3 className="tile-label">Still on cloud runners this month</h3>
          <p className="tile-value"><strong>{spend ? formatMinutes(cloudMinutes) : '…'}</strong></p>
          {destinations.filter((destination) => destination.figure.minutes).map((destination) => (
            <p key={destination.id} className="tile-row"><span>{destination.name}</span><span>{formatMinutes(destination.figure.minutes ?? 0)}</span></p>
          ))}
          <p className="tile-note"><Link to="/spend">Where the minutes go</Link></p>
        </div>
        <div className="tile">
          <h3 className="tile-label">Run on your own runners this month</h3>
          <p className="tile-value">
            <strong>{own ? formatMinutes(own.minutes) : '…'}</strong>
            {own && own.savingMicros !== null && ` · about ${formatMoney(own.savingMicros)} saved`}
          </p>
          {own && <p className="tile-row"><span>{count(own.jobs, 'job')}{served > 1 ? `, across ${served} repositories` : ''}</span></p>}
          <p className="tile-note">{own && own.savingMicros !== null ? 'An estimate, at the rate you declared. ' : ''}<Link to="/spend">Spend</Link></p>
        </div>
        <div className="tile">
          <h3 className="tile-label">Where new jobs go</h3>
          <p className="tile-value"><strong>{stateTitle(cloud.state)}</strong></p>
          {actsOn && others > 0 && (
            <p className="tile-row">
              <span>The cloud switch is kept in <span className="mono">{actsOn}</span>. The other {others === 1 ? 'repository is' : `${others} repositories are`} not covered yet: their jobs go where their workflows say.</span>
            </p>
          )}
          {heartbeat && heartbeat.status !== 'off' && <p className="tile-row"><span>{heartbeatLine(heartbeat)}</span></p>}
        </div>
      </div>
      {/* Today's cards, in place, until the cloud switch covers every repository and has a page of its own. */}
      <details className="tiles-more" open={open || undefined}>
        <summary><span>Cloud switch and availability{actsOn && others > 0 ? <> of <span className="mono">{actsOn}</span></> : null}{!open && cloud.warnings.length > 0 ? ` · ${count(cloud.warnings.length, 'warning')}` : ''}</span></summary>
        <div className="tiles-cards">
          <CloudCard />
          <AvailabilityCard />
          <RecoveryCard />
        </div>
      </details>
    </section>
  )
}
