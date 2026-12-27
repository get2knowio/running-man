import type { CloudEventView } from '../../../shared/cloud-view'
import { eventText } from './cloudText'
import { formatTime } from './format'
import More from './More'

interface Props {
  events: CloudEventView[]
  /** A destination's name by id. */
  names: (id: string) => string
  limit?: number
}

/** The record of changes to the switch, newest first. */
export default function ChangeRecord({ events, names, limit = 8 }: Props) {
  if (events.length === 0) return <p className="note">No change has been recorded yet.</p>
  return (
    <More label="Recent changes">
      <ul aria-label="Recent changes">
        {events.slice(0, limit).map((event) => (
          <li key={event.id}>{formatTime(event.at)}: {eventText(event, names)}</li>
        ))}
      </ul>
    </More>
  )
}
