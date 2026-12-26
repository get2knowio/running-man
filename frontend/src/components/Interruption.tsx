import { INTERRUPTION_CAUSES } from '../../../shared/display'
import type { InterruptionView } from '../../../shared/snapshot'

/** A job that was lost, or may have been. It only links: nothing here runs a job again. */
export default function Interruption({ interruption }: { interruption: InterruptionView | null }) {
  if (!interruption) return null
  const { interrupted, cause, run } = interruption
  return (
    <div>
      <span className="status status-danger">{interrupted ? 'job interrupted' : 'job may have been interrupted'}</span>
      {cause && <span> because {INTERRUPTION_CAUSES[cause]}.</span>}{' '}
      {run.known ? (
        run.url ? <a href={run.url} target="_blank" rel="noreferrer">Run {run.runId}</a> : <span>Run {run.runId}</span>
      ) : (
        <a href={run.runsUrl} target="_blank" rel="noreferrer">The run is not known; see the repository’s runs</a>
      )}
      <span>. Re-running is done in GitHub.</span>
    </div>
  )
}
