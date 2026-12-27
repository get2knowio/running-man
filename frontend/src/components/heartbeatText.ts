import { heartbeatReasonText, type HeartbeatView } from '../../../shared/heartbeat'
import { formatTime } from './format'

/** The one read-only line about the availability heartbeat, as the dashboard and Settings show it. */
export function heartbeatLine(heartbeat: HeartbeatView): string {
  // One phrase about the hosts together, however many there are; each host's own state is on its card.
  const why = () => heartbeatReasonText(heartbeat.reason!, heartbeat.everyHost, heartbeat.setting?.label ?? null)
  const success = heartbeat.lastSuccessAt === null ? 'no successful run seen yet' : `last success ${formatTime(heartbeat.lastSuccessAt)}`
  switch (heartbeat.status) {
    case 'off':
      return 'Heartbeat: off.'
    case 'ok':
      return `Heartbeat: ${heartbeat.lastDispatchedAt === null ? 'not dispatched since this server started' : `last dispatched ${formatTime(heartbeat.lastDispatchedAt)}`}, ${success}.`
    case 'not_dispatching':
      return `Heartbeat: not dispatching: ${why()}. ${success[0]!.toUpperCase()}${success.slice(1)}.${heartbeat.nextAttemptAt === null ? '' : ` GitHub is asked again ${formatTime(heartbeat.nextAttemptAt)}.`}`
    case 'stopped':
      return `Heartbeat stopped: ${why()}.`
  }
}

/** What a stopped heartbeat needs from a person, in one or two sentences. */
export function heartbeatRemedy(heartbeat: HeartbeatView): string {
  const file = heartbeat.setting?.workflow ?? 'the workflow'
  const ref = heartbeat.setting?.ref ?? 'the ref'
  switch (heartbeat.reason) {
    case 'permission_missing':
      return heartbeat.permission === 'approval_pending'
        ? 'The App requests "Actions: Read and write", and the account where it is installed has not approved it yet: approve it in Settings → GitHub App installations. Nothing is dispatched until then.'
        : heartbeat.permission === 'granted'
          ? 'GitHub refused although the installation is listed with "Actions: Read and write". Check that the App is still installed on the repository, then use "Try again" in Settings.'
          : 'Dispatching a workflow needs the GitHub App permission "Actions: Read and write" on the repository. Settings → Availability heartbeat says what that permission also allows and how to add it. Nothing is dispatched until then.'
    case 'workflow_missing':
      return `GitHub answered 404 for ${file}: there is no such file under .github/workflows, or the App can no longer read the repository's workflow runs. Put the name right in Settings, or add the workflow, then use "Try again".`
    case 'not_dispatchable':
      return `GitHub answered 422: ${file} has no workflow_dispatch trigger on ${ref}, or ${ref} does not exist. Add "workflow_dispatch:" under "on:" in the workflow on that ref, then use "Try again" in Settings.`
    default:
      return ''
  }
}
