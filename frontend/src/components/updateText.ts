import type { HostUpdateView, HostView } from '../../../shared/snapshot'
import { formatTime } from './format'
import { ago } from './landscapeText'

const runnersText = (count: number) => `${count} ${count === 1 ? 'runner' : 'runners'}`
const jobsText = (count: number) => `${count} ${count === 1 ? 'job' : 'jobs'}`

/** What a drain for an update waits for now: the jobs, or the idle runners that are being withdrawn. */
export const waitsFor = (update: HostUpdateView): string =>
  update.waitingFor.length > 0 ? `waiting for ${jobsText(update.waitingFor.length)}` : update.runners > 0 ? `withdrawing ${runnersText(update.runners)}` : 'no runner left'

/** Whether an update is under way, as against one that ended and is still shown. */
export const underWay = (update: HostUpdateView | null): update is HostUpdateView =>
  // Every state that is not an end: one a newer server knows and this page does not is under way, so nothing is offered beside it.
  update !== null && !['done', 'failed', 'rolled_back', 'cancelled'].includes(update.state)

/** One short phrase for the row: what the update is doing now. */
export function updateWord(update: HostUpdateView): string {
  switch (update.state) {
    case 'requested': return update.again ? 'fetching again' : 'update asked'
    case 'preparing': return update.again ? 'fetching again' : update.phase === 'verifying' ? 'verifying' : 'fetching'
    case 'waiting':
      if (update.contactLost) return 'update: contact lost'
      if (update.draining) return update.waitingFor.length > 0 ? `draining: ${jobsText(update.waitingFor.length)} left` : 'draining for update'
      if (update.turn) return 'update waits its turn'
      return update.runners > 0 ? `waits for ${runnersText(update.runners)}` : 'ready to update'
    case 'applying': return update.phase === 'installing' ? 'installing' : 'restarting'
    case 'not_returned': return 'did not come back'
    case 'done': return update.restoring ? 'updated, resuming' : 'updated'
    case 'failed': return 'update failed'
    case 'rolled_back': return 'update put back'
    case 'cancelled': return 'update cancelled'
    // A state a newer server knows and this page does not: said plainly, never left blank.
    default: return 'update: see the host'
  }
}

/** A state this page does not know: the server is newer than the page that is open. */
export const unknownState = (update: HostUpdateView): string =>
  `${update.message ? `${update.message} ` : ''}This update to ${update.targetVersion} is in a state this page does not know (“${String(update.state)}”): the server is newer than the page you have open. Reload the page to see it.`

/** Fetching it a second time, and why: said in place of the first-time sentence. */
const AGAIN = (update: HostUpdateView): string =>
  `The worker no longer has ${update.targetVersion} as it was fetched and verified (it started again, or what it had staged was removed on the machine), so it is told to fetch it once more.${
    update.draining ? ' This host stays drained for the update meanwhile: it is empty, or its jobs are finishing, and filling it only to empty it again would cost a second drain. Cancel ends that at once.' : ''
  }`

/** The sentence for the opened host: what is happening, in full. */
export function updateSentence(update: HostUpdateView, now: number): string {
  const to = update.targetVersion
  switch (update.state) {
    case 'requested':
      return update.again ? AGAIN(update) : `Asked. The worker is told of it at its next contact.`
    case 'preparing':
      if (update.again && update.phase === null) return AGAIN(update)
      return update.phase === 'verifying'
        ? `Verifying ${to}: the worker checks what it fetched against the release's published checksums and against the checksum this server was built with.`
        : update.phase === 'fetching'
          ? `Fetching ${to}: the worker downloads it from the project's GitHub release. This server sends it no program.`
          : `The worker was told to fetch ${to} from the project's GitHub release.`
    case 'waiting':
      if (update.draining) {
        // The server's doing, for this update only: said as what it is, with how long it has taken.
        // Why it is not switching yet, where the server says so: the jobs, what the host cannot list, a worker that is not ready.
        const head = `Draining for an update to ${to} — ${update.notYet ?? waitsFor(update)}, for ${ago(update.draining.since, now)} (since ${formatTime(update.draining.since)}).`
        return update.contactLost
          ? `${head} This host has not been in contact since ${formatTime(update.contactLost.since)}. If it stays away, the update is cancelled at ${formatTime(update.contactLost.cancelAt)} and the host is served as before when it returns.`
          : `${head} Nothing new is started on this host and a job in progress is left to finish, however long it takes. This is not your Drain: Resume, the target and what you asked for are untouched, and the host is served again as before afterwards.`
      }
      if (update.contactLost) {
        return `${to} is fetched and verified, and this host has not been in contact since ${formatTime(update.contactLost.since)}. If it stays away, the update is cancelled at ${formatTime(update.contactLost.cancelAt)}.`
      }
      if (update.turn) {
        return `${to} is fetched and verified. This host goes on serving until ${update.turn.name} ${update.turn.restoring ? 'has a runner again after its update' : 'is back from its update'}: two hosts are never drained for an update at once.`
      }
      if (update.runners > 0) return `Waiting for ${runnersText(update.runners)} to finish. ${to} is fetched and verified, and this host goes on serving until it has no runner.`
      return update.notYet ? `${to} is fetched and verified. Not switching yet: ${update.notYet}.` : `${to} is fetched and verified. The worker installs it at its next contact.`
    case 'applying':
      return `${update.phase === 'installing' ? 'Installing' : 'Restarting on'} ${to}.${update.returnBy ? ` Expected back by ${formatTime(update.returnBy)}.` : ''} Nothing is started on this host until it is.`
    case 'not_returned':
      return update.message ?? `It was told to switch to ${to} and did not come back.`
    case 'done':
      // Found on the version already (updated on the machine): the server's own sentence says so.
      if (update.message) return `${update.message}${update.restoring ? RESUMING : ''}`
      return update.restoring
        ? `Updated from ${update.fromVersion} to ${to}. The drain for the update is over, and its runners are being started again as you had asked for them.`
        : `Updated from ${update.fromVersion} to ${to}.`
    case 'failed':
    case 'rolled_back':
      return `${update.message ?? 'The update failed.'}${update.draining || update.restoring ? RESUMING : ''}`
    case 'cancelled':
      return `${update.message ?? 'The update was cancelled. Nothing was installed.'}${update.restoring ? RESUMING : ''}`
    default:
      return unknownState(update)
  }
}

const RESUMING = ' The drain for the update is over, and its runners are being started again as you had asked for them.'

export const updateTone = (update: HostUpdateView): 'info' | 'warning' | 'error' | 'success' =>
  update.state === 'done' ? 'success' : update.state === 'not_returned' || update.state === 'failed' || update.state === 'rolled_back' ? 'error' : update.state === 'cancelled' || update.contactLost ? 'warning' : 'info'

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
