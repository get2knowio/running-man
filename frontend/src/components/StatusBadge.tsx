import type { BadgeState } from './runnerState'

const BADGES: Record<BadgeState, string> = {
  starting: 'status-warning',
  waiting: 'status-success',
  busy: 'status-success',
  finished: 'status-muted',
  failed: 'status-danger',
}

export default function StatusBadge({ state }: { state: BadgeState }) {
  return <span className={`status ${BADGES[state]}`}>{state}</span>
}
