import type { RunnerView } from '../../../shared/snapshot'

export type BadgeState = 'starting' | 'waiting' | 'busy' | 'finished' | 'failed'

/** The four states of the spec, plus "starting" for the steps before the runner is online. */
export function displayState(runner: Pick<RunnerView, 'state' | 'containerRemoved' | 'registrationRetired' | 'endedAt'>): BadgeState {
  if (runner.state === 'requested' || runner.state === 'verifying' || runner.state === 'starting') return 'starting'
  if (cleanupLeft(runner).length > 0) return 'failed'
  return runner.state
}

/** What is known not to have been cleaned up after an ended runner. */
export function cleanupLeft(runner: Pick<RunnerView, 'containerRemoved' | 'registrationRetired' | 'endedAt'>): string[] {
  if (runner.endedAt === null) return []
  const left: string[] = []
  if (runner.containerRemoved === false) left.push('container on the Mac')
  if (runner.registrationRetired === false) left.push('runner registration in GitHub')
  return left
}

/** The runner has ended, but the Mac never reported whether its container is gone. */
export function containerUnconfirmed(runner: Pick<RunnerView, 'containerRemoved' | 'endedAt'>): boolean {
  return runner.endedAt !== null && runner.containerRemoved === null
}

export const CONTAINER_UNCONFIRMED = 'The Mac has not confirmed that the container is gone.'
