import { episodeSentence } from '../../../shared/display'
import { useAppState } from '../context/appStateStore'
import { formatTime } from './format'

/** What happened while the Mac was away, what is being settled, and what is left to the operator. */
export default function RecoveryCard() {
  const { snapshot } = useAppState()
  if (!snapshot) return null
  const { host, contactEpisodes, unrecognised, lastRevocation } = snapshot
  const reconciling = host && host.reconcile.state !== 'complete' ? host.reconcile.reason : null
  const foreign = unrecognised.containers.length + unrecognised.registrations.length
  if (!reconciling && !contactEpisodes.length && !foreign && !lastRevocation) return null

  return (
    <section className="card" aria-labelledby="recovery-title">
      <div className="card-head"><h2 id="recovery-title" className="card-title">Recovery</h2></div>
      <div className="card-body">
        {reconciling && <p role="status" className="message message-info message-flush">{reconciling}</p>}

        {lastRevocation && (
          <>
            <h3>Revoked: {lastRevocation.hostName}</h3>
            <p>
              On {formatTime(lastRevocation.at)}. {lastRevocation.withdrawn} registration(s) withdrawn. Its containers are
              not confirmed removed.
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
            <p>On the Mac:</p>
            <ol>{lastRevocation.macSteps.map((step) => <li key={step} className="mono">{step}</li>)}</ol>
          </>
        )}

        {foreign > 0 && (
          <>
            <h3>Not ours — not touched</h3>
            <p>These look like Running Man’s but it has no record of them, so it leaves them alone.</p>
            <ul aria-label="Unrecognised">
              {unrecognised.registrations.map((entry) => (
                <li key={entry.name}>
                  Registration <a href={entry.settingsUrl} target="_blank" rel="noreferrer">{entry.name}</a>
                </li>
              ))}
              {unrecognised.containers.map((entry) => (
                <li key={entry.containerId}>
                  Container of runner {entry.runnerId}. To remove it on the Mac: <code>{entry.command}</code>
                </li>
              ))}
            </ul>
          </>
        )}

        {contactEpisodes.length > 0 && (
          <>
            <h3 id="episodes-title">Lost contact</h3>
            <ul aria-labelledby="episodes-title">
              {contactEpisodes.map((episode) => <li key={episode.lostAt}>{episodeSentence(episode)}</li>)}
            </ul>
          </>
        )}
      </div>
    </section>
  )
}
