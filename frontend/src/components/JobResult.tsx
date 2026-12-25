import type { JobResult as Job } from '../../../shared/snapshot'

export default function JobResult({ job }: { job: Job }) {
  if (!job.known) return <>unknown</>
  return (
    <>
      {job.url ? <a href={job.url} target="_blank" rel="noreferrer">run {job.runId}</a> : `run ${job.runId}`}
      {` · ${job.conclusion ?? 'conclusion unknown'}`}
    </>
  )
}
