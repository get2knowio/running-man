import type { JobResult, RunnerOutcome, RunnerView } from '../../../shared/snapshot'

/** What is known not to have been cleaned up after an ended runner. */
export function cleanupLeft(runner: Pick<RunnerView, 'containerRemoved' | 'registrationRetired' | 'endedAt'>): string[] {
  if (runner.endedAt === null) return []
  const left: string[] = []
  if (runner.containerRemoved === false) left.push('container on its host')
  if (runner.registrationRetired === false) left.push('runner registration in GitHub')
  return left
}

/** The runner has ended, but its host never reported whether its container is gone. */
export function containerUnconfirmed(runner: Pick<RunnerView, 'containerRemoved' | 'endedAt'>): boolean {
  return runner.endedAt !== null && runner.containerRemoved === null
}

export const CONTAINER_UNCONFIRMED = 'Its host has not confirmed that the container is gone.'

/** How the runner itself ended. Never the job's result. */
export const OUTCOMES: Record<RunnerOutcome, string> = {
  finished_after_job: 'finished after a job',
  retired: 'retired',
  stopped: 'stopped by operator',
  failed: 'failed',
}

/**
 * How an ended runner ended, in the words of the "Runner outcome" and "Job result" columns: the one place a list
 * without those columns takes them from. Null while the runner has not ended. The job's result is given when a job
 * is known, or when the runner finished after one that was never matched (then it reads "unknown"); a runner that
 * took no job says nothing of one. `job` is drawn with the `JobResult` component, which owns its words and its link.
 */
export function howItEnded(runner: Pick<RunnerView, 'outcome' | 'job'>): { outcome: string; job: JobResult | null } | null {
  if (runner.outcome === null) return null
  return { outcome: OUTCOMES[runner.outcome], job: runner.job.known || runner.outcome === 'finished_after_job' ? runner.job : null }
}

/** What a runner is registered for: a repository, or an organization's runner group. */
export const registeredFor = (runner: Pick<RunnerView, 'target' | 'repoFullName'>): string =>
  runner.target?.scaleSet ? `${runner.target.account} · ${runner.target.scaleSet}` : runner.target ? (runner.target.kind === 'organization' ? `${runner.target.account} (group)` : (runner.target.repository ?? runner.target.account)) : runner.repoFullName || '—'
