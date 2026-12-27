import { episodeSentence } from '../../../shared/display'
import type { HostView } from '../../../shared/snapshot'
import { useAppState } from '../context/appStateStore'
import { formatTime } from './format'
import { hostNoun } from './hostText'

/**
 * With a host: what happened while it was away, what is being settled, and what on it is left to
 * the operator. Without one: the last revocation, which belongs to no host that is still paired.
 */
export default function RecoveryCard({ host }: { host?: HostView }) {
  const { snapshot } = useAppState()
  if (!snapshot) return null

  if (!host) {
    const { lastRevocation } = snapshot
    if (!lastRevocation) return null
    return (
      <section className="card" aria-labelledby="recovery-title">
        <div className="card-head"><h2 id="recovery-title" className="card-title">Revoked: {lastRevocation.hostName}</h2></div>
        <div className="card-body">
          <p>
            On {formatTime(lastRevocation.at)}. {lastRevocation.withdrawn} registration(s) withdrawn. Its containers are
            not confirmed removed. No other host was touched.
          </p>
          {lastRevocation.outstanding.length > 0 && (
            <ul aria-label="Registrations still listed">
              {lastRevocation.outstanding.map((entry) => (
                <li key={entry.runnerName}>
                  <a href={entry.settingsUrl} target="_blank" rel="noreferrer">{entry.runnerName}</a>: {entry.githubStatus}
                </li>
              ))}
            </ul>
          )}
          <p>On that machine:</p>
          <ol>{lastRevocation.hostSteps.map((step) => <li key={step} className="mono">{step}</li>)}</ol>
        </div>
      </section>
    )
  }

  const { contactEpisodes, unrecognised } = host.recovery
  const reconciling = host.reconcile.state !== 'complete' ? host.reconcile.reason : null
  const foreign = unrecognised.containers.length + unrecognised.registrations.length
  if (!reconciling && !contactEpisodes.length && !foreign) return null
  const id = `recovery-${host.id}`

  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="subhead">Recovery</h3>
      {reconciling && <p role="status" className="message message-info message-flush">{reconciling}</p>}

      {foreign > 0 && (
        <>
          <h4 className="subhead">Not ours — not touched</h4>
          <p>These look like Running Man’s but it has no record of them, so it leaves them alone.</p>
          <ul aria-label={`Unrecognised on ${host.name}`}>
            {unrecognised.registrations.map((entry) => (
              <li key={entry.name}>
                Registration <a href={entry.settingsUrl} target="_blank" rel="noreferrer">{entry.name}</a>
              </li>
            ))}
            {unrecognised.containers.map((entry) => (
              <li key={entry.containerId}>
                Container of runner {entry.runnerId}. To remove it on the {hostNoun(host)}: <code>{entry.command}</code>
              </li>
            ))}
          </ul>
        </>
      )}

      {contactEpisodes.length > 0 && (
        <>
          <h4 id={`episodes-${host.id}`} className="subhead">Lost contact</h4>
          <ul aria-labelledby={`episodes-${host.id}`}>
            {contactEpisodes.map((episode) => <li key={episode.lostAt}>{episodeSentence(episode)}</li>)}
          </ul>
        </>
      )}
    </section>
  )
}
