import type { CloudView, OwnReason } from '../../../shared/cloud-view'
import { cloudApi, type CloudApi } from '../api/cloud'
import { useAppState } from '../context/appStateStore'
import { useCloud } from '../context/useCloud'
import { formatTime } from './format'
import UnservedJobs from './UnservedJobs'

const REASON: Record<OwnReason, string> = {
  not_paired: 'no Mac is paired',
  not_in_contact: 'the Mac is out of contact',
  reconciling: 'the pool is being reconciled with the Mac',
  pool_off: 'the pool is not started',
  draining: 'the pool is draining',
  held: 'launches are held',
  all_busy: 'every runner is busy or still starting',
}

/** Whether the own runners can take work, and which jobs nobody is picking up. It reports; it switches nothing. */
export default function AvailabilityCard({ api = cloudApi }: { api?: CloudApi }) {
  const { snapshot } = useAppState()
  const summary = snapshot?.cloud
  const { view } = useCloud(api, JSON.stringify([summary?.unserved, summary?.availability, snapshot?.repo?.id]))
  if (!snapshot || !summary || !snapshot.repo) return null
  const { availability } = summary
  const detail: CloudView | null = view

  return (
    <section className="card" aria-labelledby="availability-title">
      <div className="card-head">
        <div>
          <p className="eyebrow">Availability</p>
          <h2 id="availability-title" className="card-title">
            {availability.ownCanTakeWork ? 'Your own runners can take a job' : 'Your own runners cannot take a job now'}
          </h2>
        </div>
        <span className={`status ${availability.ownCanTakeWork ? 'status-success' : 'status-warning'}`}>
          {availability.ownCanTakeWork ? `${availability.idle} idle` : REASON[availability.reason ?? 'all_busy']}
        </span>
      </div>
      <div className="card-body">
        <p role="status">
          {availability.ownCanTakeWork
            ? `${availability.idle} ${availability.idle === 1 ? 'runner is' : 'runners are'} idle.`
            : `Not now: ${REASON[availability.reason ?? 'all_busy']}.`}{' '}
          {availability.waiting === 0
            ? 'No job is waiting for them.'
            : `${availability.waiting} ${availability.waiting === 1 ? 'job is' : 'jobs are'} waiting for them${availability.oldestWaitingSince ? `, the oldest since ${formatTime(availability.oldestWaitingSince)}` : ''}.`}
        </p>
        <p>Running Man never switches by itself because of this. It shows it, and you decide.</p>
        {detail && (
          <>
            <UnservedJobs jobs={detail.unservedJobs} title="Jobs waiting more than two minutes" empty="None." />
            {detail.notRouted.length > 0 && (
              <UnservedJobs jobs={detail.notRouted} title="Jobs the switch did not route" empty="None." />
            )}
            <p>
              Jobs are those of {detail.repository} only
              {detail.observation.completeSince ? `, complete since ${formatTime(detail.observation.completeSince)}` : ', not yet observed'}
              {detail.observation.behindSince ? `; behind since ${formatTime(detail.observation.behindSince)}` : ''}. {detail.observation.requestsThisHour} of at most {detail.observation.requestsLimit} requests to GitHub used this hour.
            </p>
          </>
        )}
      </div>
    </section>
  )
}
