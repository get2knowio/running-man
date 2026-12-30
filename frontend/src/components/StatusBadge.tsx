import type { PoolStatus, RunnerDisplay } from '../../../shared/snapshot'

const BADGES: Record<RunnerDisplay | PoolStatus, string> = {
  starting: 'status-warning',
  idle: 'status-success',
  busy: 'status-busy',
  draining: 'status-warning',
  reconciling: 'status-warning',
  offline: 'status-danger',
  failing: 'status-danger',
  needs_action: 'status-danger',
  updating: 'status-info',
  failed: 'status-danger',
  finished: 'status-muted',
  drained: 'status-muted',
  stopped: 'status-muted',
}

/** The words come from the server's snapshot; only the colour is chosen here. */
export default function StatusBadge({ state }: { state: RunnerDisplay | PoolStatus }) {
  return <span className={`status ${BADGES[state] ?? 'status-muted'}`}>{state === 'stopped' ? 'not started' : state.replaceAll('_', ' ')}</span>
}
