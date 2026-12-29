import type { RunnerView } from '../../../shared/snapshot'
import { registeredFor } from './runnerState'

/**
 * Where a runner's work comes from, in one cell. A runner with a job — busy now, or ended after one — says the
 * repository the job is from and, once it has been read, its workflow, linked to the job's page on GitHub. A group's
 * runner whose job has not been found yet says so in words. A runner without a job says, more quietly, what it is
 * registered for.
 */
export default function RunnerFor({ runner }: { runner: Pick<RunnerView, 'target' | 'repoFullName' | 'jobFrom'> }) {
  const registered = registeredFor(runner)
  const from = runner.jobFrom
  if (!from) return <span className="runner-for-line runner-for-quiet" title={`Registered for ${registered}; it has taken no job`}>{registered}</span>
  const group = runner.target?.kind === 'organization'
  const work = from.workflow ?? (from.url ? 'job on GitHub' : null)
  return (
    <>
      {from.repository
        ? <span className="runner-for-line runner-for-repo" title={group ? `${from.repository} — a job of ${registered}` : from.repository}>{from.repository}</span>
        : <span className="runner-for-line runner-for-unknown" title={`Its job has not been found yet in the repositories of ${registered}. They are looked through every 15 seconds while it is busy.`}>not known yet</span>}
      {work && (
        <span className="runner-for-line runner-for-work" title={from.workflow ? `Workflow: ${from.workflow}` : undefined}>
          {from.url ? <a href={from.url} target="_blank" rel="noreferrer">{work}</a> : work}
        </span>
      )}
    </>
  )
}
