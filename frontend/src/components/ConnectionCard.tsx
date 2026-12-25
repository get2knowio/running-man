import { Link } from 'react-router-dom'
import { useAppState } from '../context/appStateStore'
import TrustedNotice from './TrustedNotice'

export default function ConnectionCard() {
  const { snapshot } = useAppState()
  if (!snapshot) return null
  const { github, repo } = snapshot
  const ready = github.connected && repo && github.accessOk === true

  return (
    <section className="card" aria-labelledby="connection-title">
      <div className="card-head">
        <div>
          <p className="eyebrow">GitHub connection</p>
          <h2 id="connection-title" className="card-title">{repo ? repo.fullName : 'No repository connected'}</h2>
        </div>
        <span className={`status ${ready ? 'status-success' : github.accessOk === false ? 'status-danger' : 'status-muted'}`}>
          {ready ? 'connected, runner access OK' : github.accessOk === false ? 'access missing' : repo ? 'checking' : 'not ready'}
        </span>
      </div>
      <div className="card-body">
        {!github.connected && <p>Create and install a GitHub App to let Running Man manage runners.</p>}
        {github.connected && !repo && <p>Choose one private repository in Settings.</p>}
        {github.accessOk === false && (
          <div className="message message-error message-flush" role="alert">
            The connection is missing:
            <ul>{github.missing.map((item) => <li key={item}>{item}</li>)}</ul>
          </div>
        )}
        <TrustedNotice />
      </div>
      <div className="card-actions">
        <Link to="/settings" className="button button-secondary">{ready ? 'Change' : 'Set up GitHub'}</Link>
      </div>
    </section>
  )
}
