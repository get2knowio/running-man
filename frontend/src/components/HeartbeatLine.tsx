import { Link } from 'react-router-dom'
import type { HeartbeatView } from '../../../shared/heartbeat'
import { heartbeatLine, heartbeatRemedy } from './heartbeatText'

/** The availability heartbeat on the dashboard: one line, read-only. A stop is a warning. */
export default function HeartbeatLine({ heartbeat }: { heartbeat: HeartbeatView | undefined }) {
  if (!heartbeat) return null
  if (heartbeat.status === 'stopped') {
    return (
      <p className="message message-warning message-flush" role="note" aria-label="Availability heartbeat">
        {heartbeatLine(heartbeat)} {heartbeatRemedy(heartbeat)} <Link to="/settings">Open Settings</Link>
      </p>
    )
  }
  return (
    <p role="note" aria-label="Availability heartbeat">
      {heartbeatLine(heartbeat)}
      {heartbeat.status !== 'off' && heartbeat.setting && (
        <>
          {' '}
          <span className="mono">{heartbeat.setting.workflow}</span> on <span className="mono">{heartbeat.setting.ref}</span>, every {heartbeat.setting.intervalMinutes} minutes while a runner is idle.
        </>
      )}
    </p>
  )
}
