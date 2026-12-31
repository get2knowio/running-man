import { Link } from 'react-router-dom'
import type { CloudView } from '../../../shared/cloud-view'
import { cloudApi, type CloudApi } from '../api/cloud'
import { useAppState } from '../context/appStateStore'
import { useCloud } from '../context/useCloud'
import { notLookedAtText, observationText, ownReason, poolReason } from './cloudText'
import { formatTime } from './format'
import { asOf } from './landscapeText'
import HeartbeatLine from './HeartbeatLine'
import More from './More'
import UnservedJobs from './UnservedJobs'

type Observed = CloudView['observation']['repositories']

/** How far the jobs of several repositories have been looked at: the ones not complete are named. */
function observedText(repositories: Observed): string {
  const never = repositories.filter((entry) => entry.completeSince === null)
  const behind = repositories.filter((entry) => entry.completeSince !== null && entry.behindSince !== null)
  if (never.length === 0 && behind.length === 0) {
    return `Each is complete since Running Man first looked at it, the latest from ${formatTime(Math.max(...repositories.map((entry) => entry.completeSince ?? 0)))}; jobs before then were not all observed.`
  }
  const parts: string[] = []
  if (behind.length) parts.push(`jobs have not all been looked at in ${behind.map((entry) => entry.repository).join(', ')} since ${formatTime(Math.min(...behind.map((entry) => entry.behindSince ?? 0)))}`)
  if (never.length) parts.push(`${never.map((entry) => entry.repository).join(', ')} ${never.length === 1 ? 'has' : 'have'} not been looked at yet`)
  return `Incomplete: ${parts.join('; ')}. Some jobs may be missing.`
}

/** Whether the own runners can take work, and which jobs nobody is picking up. It reports; it switches nothing. */
export default function AvailabilityCard({ api = cloudApi }: { api?: CloudApi }) {
  const { snapshot } = useAppState()
  const summary = snapshot?.cloud
  const { view } = useCloud(api, JSON.stringify([summary?.unserved, summary?.waitingForCloud?.jobs, summary?.availability, snapshot?.repo?.id]))
  // With no first repository connected there may still be others served: their waiting jobs are shown all the same.
  if (!snapshot || !summary || (!snapshot.repo && snapshot.targets.length === 0)) return null
  const { availability } = summary
  const detail: CloudView | null = view
  // Every repository served (014 increment B); one repository reads exactly as before.
  const repositories = detail?.observation.repositories ?? []
  const waiting = detail?.waitingByRepository ?? []
  // The same figure the repository's row in the accounts table shows, from the same place: what was last seen, with its age.
  const lastSeen = (snapshot?.landscape?.senders ?? []).flatMap((sender) => sender.targets.flatMap((target) => target.repositories)).filter((repo) => repo.notLookedAt !== null && repo.lastSeen && repo.lastSeen.waiting > 0)
  const notLookedAt = detail?.notLookedAt ?? []
  // Jobs that named a cloud runner were never meant for these hosts: one quiet count, never a row.
  const forCloud = detail?.waitingForCloud
  const several = repositories.length > 1
  // A job names its repository whenever more than one is served, also while only one of them is being looked at.
  const named = repositories.length + notLookedAt.length > 1
  // One count, said once: every job that asks for self-hosted runners and has no runner yet, and how many of those
  // name labels these runners carry. Never "none waiting" beside a count of jobs that are.
  const waitingTotal = Math.max(waiting.reduce((sum, entry) => sum + entry.waiting, 0), availability.waiting)
  const oldest = availability.oldestWaitingSince ? `, the oldest since ${formatTime(availability.oldestWaitingSince)}` : ''
  const waitingText = !several
    ? availability.waiting === 0
      ? 'No job is waiting for them.'
      : `${availability.waiting} ${availability.waiting === 1 ? 'job is' : 'jobs are'} waiting for them${oldest}.`
    : waitingTotal === 0
      ? 'No job is waiting for them.'
      : `${waitingTotal} ${waitingTotal === 1 ? 'job asks' : 'jobs ask'} for self-hosted runners and ${waitingTotal === 1 ? 'has' : 'have'} no runner yet; ${
          availability.waiting === 0
            ? `${waitingTotal === 1 ? 'it does not name' : 'none of them names'} labels your runners carry`
            : `${availability.waiting === waitingTotal ? (waitingTotal === 1 ? 'it names' : 'all of them name') : `${availability.waiting} of them ${availability.waiting === 1 ? 'names' : 'name'}`} labels your runners carry${oldest}`
        }.`

  return (
    <section className="card" aria-labelledby="availability-title">
      <div className="card-head">
        <div>
          <h2 id="availability-title" className="card-title">
            {availability.ownCanTakeWork ? 'Your own runners can take a job' : 'Your own runners cannot take a job now'}
          </h2>
        </div>
        <span className={`status ${availability.ownCanTakeWork ? 'status-success' : 'status-warning'}`}>
          {availability.ownCanTakeWork ? `${availability.idle} idle` : poolReason(availability.reason)}
        </span>
      </div>
      <div className="card-body">
        <p role="status">
          {availability.ownCanTakeWork
            ? `${availability.idle} ${availability.idle === 1 ? 'runner is' : 'runners are'} idle.`
            : `Not now: ${poolReason(availability.reason)}.`}{' '}
          {waitingText}
        </p>
        {availability.hosts.length > 1 && (
          <More label="Each host">
            <ul aria-label="Each host">
              {availability.hosts.map((host) => (
                <li key={host.hostId}>
                  {host.name}: {host.canTakeWork ? `${host.idle} idle` : `cannot take a job now — ${ownReason(host.reason)}`}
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
            {notLookedAt.length > 0 && (
              <p className="message message-warning message-flush" aria-label="Not being looked at">
                Not being looked at: {notLookedAtText(notLookedAt)}. Jobs waiting there are not listed here: what was last seen of them says nothing about now.
                {lastSeen.length > 0 && ` Last seen: ${lastSeen.map((repo) => `${repo.fullName} ${asOf(`${repo.lastSeen!.waiting} waiting`, repo.lastSeen!.at, snapshot.landscape!.at)}`).join('; ')}.`}
              </p>
            )}
            {several && waiting.some((entry) => entry.waiting > 0) && (
              <p aria-label="Waiting by repository">
                {waitingTotal} {waitingTotal === 1 ? 'job asks' : 'jobs ask'} for self-hosted runners and {waitingTotal === 1 ? 'has' : 'have'} no runner yet:{' '}
                {waiting.filter((entry) => entry.waiting > 0).map((entry, index) => (
                  <span key={entry.repository}>{index > 0 && ', '}{entry.waiting} in <span className="mono">{entry.repository}</span></span>
                ))}
                . The same count as the rows of the repositories table.
              </p>
            )}
            <UnservedJobs jobs={detail.unservedJobs} title="Jobs waiting more than two minutes" empty="None." showRepository={named} dismissible />
            {forCloud && forCloud.jobs > 0 && (
              <p className="note" aria-label="Waiting for cloud runners">
                {forCloud.jobs} {forCloud.jobs === 1 ? 'job is' : 'jobs are'} waiting for cloud runners ({forCloud.by.map((entry) => `${entry.name} ${entry.jobs}`).join(', ')}), not for yours.{' '}
                <Link to="/settings">How jobs are routed</Link>
              </p>
            )}
            {detail.notRouted.length > 0 && (
              <More label={`${detail.notRouted.length} ${detail.notRouted.length === 1 ? 'job' : 'jobs'} the switch did not route`}>
                <UnservedJobs jobs={detail.notRouted} title="Jobs the switch did not route" empty="None." showRepository={named} record />
              </More>
            )}
            {several ? (
              <p className="note">
                Jobs are those of every repository served ({repositories.length}), each named. {observedText(repositories)}{' '}
                Requests to GitHub used this hour, of at most {detail.observation.requestsLimit} for each account’s App installation:{' '}
                {(detail.observation.installations ?? []).map((entry) => `${entry.account || 'the first installation'} ${entry.requestsThisHour}`).join(', ')}.
                {' '}The more repositories one installation serves, the less often each is looked at.
              </p>
            ) : repositories.length === 0 ? (
              <p className="note">No repository is being looked at, so no job is listed.</p>
            ) : (
              <p className="note">
                Jobs are those of {repositories[0]?.repository ?? detail.repository} only{notLookedAt.length > 0 && ': the one repository being looked at'}. {observationText(detail.observation.completeSince, detail.observation.behindSince)} {detail.observation.requestsThisHour} of at most {detail.observation.requestsLimit} requests to GitHub used this hour.
              </p>
            )}
          </>
        )}
      </div>
    </section>
  )
}
