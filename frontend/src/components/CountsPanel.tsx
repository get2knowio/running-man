import { useAppState } from '../context/appStateStore'
import { formatTime } from './format'

/** The same number asked of three places, each with when it was asked. */
export default function CountsPanel() {
  const { snapshot } = useAppState()
  const counts = snapshot?.counts
  if (!counts) return null
  const { records, github, mac, agree } = counts

  return (
    <section className="card" aria-labelledby="counts-title">
      <div className="card-head">
        <h2 id="counts-title" className="card-title">Counts</h2>
        <span className={`status ${agree === null ? 'status-muted' : agree ? 'status-success' : 'status-danger'}`}>
          {agree === null ? 'cannot compare' : agree ? 'agree' : 'disagree'}
        </span>
      </div>
      <div className="card-body">
        <dl className="facts">
          <div><dt>Records</dt><dd>{records.active} · {formatTime(records.at)}</dd></div>
          <div>
            <dt>GitHub</dt>
            <dd>
              {github ? `${github.owned} of ours, ${github.unrecognised} unrecognised · ${formatTime(github.at)}` : 'not known'}
            </dd>
          </div>
          <div><dt>Mac</dt><dd>{mac ? `${mac.containers} · ${formatTime(mac.at)}` : 'not known'}</dd></div>
        </dl>
      </div>
    </section>
  )
}
