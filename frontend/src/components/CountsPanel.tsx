import type { HostView } from '../../../shared/snapshot'
import { formatTime } from './format'
import { hostNoun } from './hostText'

/** The same number asked of three places for one host, each with when it was asked. */
export default function CountsPanel({ host }: { host: HostView }) {
  const { records, github, host: listed, agree } = host.counts
  const id = `counts-${host.id}`

  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="subhead">
        Counts{' '}
        <span className={`status ${agree === null ? 'status-muted' : agree ? 'status-success' : 'status-danger'}`}>
          {agree === null ? 'cannot compare' : agree ? 'agree' : 'disagree'}
        </span>
      </h3>
      <dl className="facts">
        <div><dt>Records</dt><dd>{records.active} · {formatTime(records.at)}</dd></div>
        <div>
          <dt>GitHub</dt>
          <dd>
            {github ? `${github.owned} of ours, ${github.unrecognised} unrecognised · ${formatTime(github.at)}` : 'not known'}
          </dd>
        </div>
        <div><dt>The {hostNoun(host)}</dt><dd>{listed ? `${listed.containers} · ${formatTime(listed.at)}` : 'not known'}</dd></div>
      </dl>
    </section>
  )
}
