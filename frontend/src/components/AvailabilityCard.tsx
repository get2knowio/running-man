import type { CloudView } from '../../../shared/cloud-view'
import { cloudApi, type CloudApi } from '../api/cloud'
import { useAppState } from '../context/appStateStore'
import { useCloud } from '../context/useCloud'
import { observationText, OWN_REASON, POOL_REASON } from './cloudText'
import { formatTime } from './format'
import HeartbeatLine from './HeartbeatLine'
import More from './More'
import UnservedJobs from './UnservedJobs'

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
          <h2 id="availability-title" className="card-title">
            {availability.ownCanTakeWork ? 'Your own runners can take a job' : 'Your own runners cannot take a job now'}
          </h2>
        </div>
        <span className={`status ${availability.ownCanTakeWork ? 'status-success' : 'status-warning'}`}>
          {availability.ownCanTakeWork ? `${availability.idle} idle` : POOL_REASON[availability.reason ?? 'all_busy']}
        </span>
      </div>
      <div className="card-body">
        <p role="status">
          {availability.ownCanTakeWork
            ? `${availability.idle} ${availability.idle === 1 ? 'runner is' : 'runners are'} idle.`
            : `Not now: ${POOL_REASON[availability.reason ?? 'all_busy']}.`}{' '}
          {availability.waiting === 0
            ? 'No job is waiting for them.'
            : `${availability.waiting} ${availability.waiting === 1 ? 'job is' : 'jobs are'} waiting for them${availability.oldestWaitingSince ? `, the oldest since ${formatTime(availability.oldestWaitingSince)}` : ''}.`}
        </p>
        {availability.hosts.length > 1 && (
          <More label="Each host">
            <ul aria-label="Each host">
              {availability.hosts.map((host) => (
                <li key={host.hostId}>
                  {host.name}: {host.canTakeWork ? `${host.idle} idle` : `cannot take a job now — ${OWN_REASON[host.reason ?? 'all_busy']}`}
                </li>
              ))}
            </ul>
          </More>
        )}
        <More label="Who chooses the runner">
          <p>
            When several idle runners carry every label a job names, GitHub chooses among them. Running Man does not choose, and
            does not predict.
          </p>
          <p>Running Man never switches by itself because of this. It shows it, and you decide.</p>
        </More>
        <HeartbeatLine heartbeat={snapshot.heartbeat} />
        {detail && (
          <>
            <UnservedJobs jobs={detail.unservedJobs} title="Jobs waiting more than two minutes" empty="None." />
            {detail.notRouted.length > 0 && (
              <UnservedJobs jobs={detail.notRouted} title="Jobs the switch did not route" empty="None." />
            )}
            <p className="note">
              Jobs are those of {detail.repository} only. {observationText(detail.observation.completeSince, detail.observation.behindSince)} {detail.observation.requestsThisHour} of at most {detail.observation.requestsLimit} requests to GitHub used this hour.
            </p>
          </>
        )}
      </div>
    </section>
  )
}
