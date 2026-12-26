import type { CloudEventView } from '../../../shared/cloud-view'
import { eventText } from './cloudText'
import { formatTime } from './format'

interface Props {
  events: CloudEventView[]
  /** A destination's name by id. */
  names: (id: string) => string
  limit?: number
}

/** The record of changes to the switch, newest first. */
export default function ChangeRecord({ events, names, limit = 8 }: Props) {
  if (events.length === 0) return <p>No change has been recorded yet.</p>
  return (
    <>
      <p id="cloud-changes">Recent changes</p>
      <ul aria-labelledby="cloud-changes">
        {events.slice(0, limit).map((event) => (
          <li key={event.id}>{formatTime(event.at)}: {eventText(event, names)}</li>
        ))}
      </ul>
    </>
  )
}
