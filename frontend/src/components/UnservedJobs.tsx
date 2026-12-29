import type { JobView, OwnReason } from '../../../shared/cloud-view'
import { formatDuration } from './money'

interface Props {
  jobs: JobView[]
  title: string
  empty: string
  /** Several repositories are served: each job says which it belongs to. */
  showRepository?: boolean
}

const WHY: Record<OwnReason, string> = {
  not_paired: 'nothing has registered',
  not_in_contact: 'out of contact',
  reconciling: 'being reconciled',
  pool_off: 'not started',
  draining: 'draining',
  held: 'launches are held',
  all_busy: 'every runner busy or still starting',
  nothing_offered: 'offers nothing this release can run',
}

const askedFor = (job: JobView) =>
  job.askedFor === 'own' ? 'your own runners' : job.askedForName ?? (job.noHostOffers ? 'something no host offers' : 'labels nobody here serves')

/** Jobs of the repositories served, with what each asked for and which hosts could take it. Links go to GitHub. */
export default function UnservedJobs({ jobs, title, empty, showRepository = false }: Props) {
  return (
    <>
      <p>
        <span id={`jobs-${title.replaceAll(' ', '-')}`} className="list-label">{title}</span>
        {jobs.length === 0 && <> <span>{empty}</span></>}
      </p>
      {jobs.length > 0 && (
        <ul aria-label={title} className="plain-list">
          {jobs.map((job) => (
            <li key={job.jobId}>
              {showRepository && job.repository && <><span className="mono">{job.repository}</span> · </>}
              {job.workflowName ?? 'A job'} · asked for {askedFor(job)} (<span className="mono">{job.labels.join(', ')}</span>) · waiting {formatDuration(job.waitedMs)}
              {job.url && <> · <a href={job.url} target="_blank" rel="noreferrer">open in GitHub</a></>}
              {job.noHostOffers && (
                <div className="message message-warning message-flush">
                  No host offers this. No host’s runners carry every one of these labels, so the job waits in GitHub’s queue.
                  Running Man cannot serve it and cannot move it.
                </div>
              )}
              {job.eligible.length > 0 && (
                <div>
                  Could run on: {job.eligible.map((host) => `${host.name}${host.reason ? ` (${WHY[host.reason]})` : ''}`).join(', ')}. GitHub chooses among those that are idle.
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
