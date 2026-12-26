import type { JobView } from '../../../shared/cloud-view'
import { formatDuration } from './money'

interface Props {
  jobs: JobView[]
  title: string
  empty: string
}

const askedFor = (job: JobView) => (job.askedFor === 'own' ? 'your own runners' : job.askedForName ?? 'labels nobody here serves')

/** Jobs of the connected repository, with what each asked for. Links go to GitHub. */
export default function UnservedJobs({ jobs, title, empty }: Props) {
  return (
    <>
      <p id={`jobs-${title.replaceAll(' ', '-')}`}>{title}</p>
      {jobs.length === 0 ? (
        <p>{empty}</p>
      ) : (
        <ul aria-label={title}>
          {jobs.map((job) => (
            <li key={job.jobId}>
              {job.workflowName ?? 'A job'} · asked for {askedFor(job)} (<span className="mono">{job.labels.join(', ')}</span>) · waiting {formatDuration(job.waitedMs)}
              {job.url && <> · <a href={job.url} target="_blank" rel="noreferrer">open in GitHub</a></>}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
