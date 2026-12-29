import type { HostUpdateView, HostView } from '../../../shared/snapshot'
import { formatTime } from './format'

const runnersText = (count: number) => `${count} ${count === 1 ? 'runner' : 'runners'}`

/** Whether an update is under way, as against one that ended and is still shown. */
export const underWay = (update: HostUpdateView | null): update is HostUpdateView =>
  update !== null && ['requested', 'preparing', 'waiting', 'applying', 'not_returned'].includes(update.state)

/** One short phrase for the row: what the update is doing now. */
export function updateWord(update: HostUpdateView): string {
  switch (update.state) {
    case 'requested': return 'update asked'
    case 'preparing': return update.phase === 'verifying' ? 'verifying' : 'fetching'
    case 'waiting': return update.runners > 0 ? `waiting for ${runnersText(update.runners)}` : 'ready to update'
    case 'applying': return update.phase === 'installing' ? 'installing' : 'restarting'
    case 'not_returned': return 'did not come back'
    case 'done': return 'updated'
    case 'failed': return 'update failed'
    case 'rolled_back': return 'update put back'
    case 'cancelled': return 'update cancelled'
  }
}

/** The sentence for the opened host: what is happening, in full. */
export function updateSentence(update: HostUpdateView): string {
  const to = update.targetVersion
  switch (update.state) {
    case 'requested':
      return `Asked. The worker is told of it at its next contact.`
    case 'preparing':
      return update.phase === 'verifying'
        ? `Verifying ${to}: the worker checks what it fetched against the release's published checksums and against the checksum this server was built with.`
        : update.phase === 'fetching'
          ? `Fetching ${to}: the worker downloads it from the project's GitHub release. This server sends it no program.`
          : `The worker was told to fetch ${to} from the project's GitHub release.`
    case 'waiting':
      return update.runners === 0
        ? `${to} is fetched and verified. The worker installs it at its next contact.`
        : update.hold
          ? `Waiting for ${runnersText(update.runners)} to finish. Nothing new is started on this host; a job in progress is left to finish.`
          : `Waiting for ${runnersText(update.runners)} to finish. ${to} is fetched and verified, and this host goes on serving until it has no runner.`
    case 'applying':
      return `${update.phase === 'installing' ? 'Installing' : 'Restarting on'} ${to}.${update.returnBy ? ` Expected back by ${formatTime(update.returnBy)}.` : ''} Nothing is started on this host until it is.`
    case 'not_returned':
      return update.message ?? `It was told to switch to ${to} and did not come back.`
    case 'done':
      return `Updated from ${update.fromVersion} to ${to}.`
    case 'failed':
    case 'rolled_back':
      return update.message ?? 'The update failed.'
    case 'cancelled':
      return update.message ?? 'The update was cancelled. Nothing was installed.'
  }
}

export const updateTone = (update: HostUpdateView): 'info' | 'warning' | 'error' | 'success' =>
  update.state === 'done' ? 'success' : update.state === 'not_returned' || update.state === 'failed' || update.state === 'rolled_back' ? 'error' : update.state === 'cancelled' ? 'warning' : 'info'

/** The chip beside the worker's version in the row; null when there is nothing to say. */
export function workerChip(host: HostView): { text: string; tone: 'warning' | 'danger' | 'info' | 'muted' } | null {
  const { update, relation, supported } = host.worker
  if (underWay(update)) return update.state === 'not_returned' ? { text: 'no return', tone: 'danger' } : { text: 'updating', tone: 'info' }
  if (!supported) return { text: 'too old', tone: 'danger' }
  if (relation === 'behind') return { text: 'behind', tone: 'warning' }
  if (relation === 'ahead') return { text: 'ahead', tone: 'muted' }
  if (relation === 'unknown') return { text: 'differs', tone: 'warning' }
  return null
}
