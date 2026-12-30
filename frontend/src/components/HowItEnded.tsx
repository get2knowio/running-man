import type { RunnerView } from '../../../shared/snapshot'
import JobResult from './JobResult'
import { howItEnded } from './runnerState'

/** One line saying how an ended runner ended, for a list that has no outcome and job columns. Nothing for a runner that has not ended. */
export default function HowItEnded({ runner }: { runner: Pick<RunnerView, 'outcome' | 'job'> }) {
  const ended = howItEnded(runner)
  if (!ended) return null
  return (
    <div className="runner-ended">
      Ended: {ended.outcome}.{ended.job && <> Job result: <JobResult job={ended.job} />.</>}
    </div>
  )
}
