import { Link } from 'react-router-dom'
import ConnectionCard from '../components/ConnectionCard'
import { formatTime } from '../components/format'
import HostCard from '../components/HostCard'
import RunnerCard from '../components/RunnerCard'
import { displayState } from '../components/runnerState'
import StatusBadge from '../components/StatusBadge'
import Topbar from '../components/Topbar'
import { useAppState } from '../context/appStateStore'

export default function Dashboard() {
  const { snapshot, connectionError } = useAppState()

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">Skip to the runner</a>
      <Topbar />
      <main id="main" className="page">
        <section className="dashboard-hero" aria-labelledby="dashboard-title">
          <div>
            <p className="eyebrow">Native linux/arm64 / live</p>
            <h1 id="dashboard-title" className="page-title">One runner,<br />on your Mac.</h1>
            <p className="page-lede">Start a disposable GitHub Actions runner on your paired Apple Silicon Mac, verified native before GitHub ever sees it.</p>
          </div>
        </section>

        {connectionError && <p className="message message-warning message-flush" role="alert">{connectionError}</p>}
        {!snapshot && <div className="loading-state"><p>Connecting…</p></div>}
        {snapshot && (
          <div className="stack">
            <RunnerCard />
            <div className="card-grid">
              <ConnectionCard />
              <HostCard />
            </div>
            {snapshot.recentRunners.length > 0 && (
              <section className="card" aria-labelledby="history-title">
                <div className="card-head"><h2 id="history-title" className="card-title">Recent runners</h2></div>
                <div className="runner-wrap">
                  <table className="runner-table">
                    <thead><tr><th>Name</th><th>State</th><th>Started</th><th>Reason</th></tr></thead>
                    <tbody>
                      {snapshot.recentRunners.map((runner) => (
                        <tr key={runner.id}>
                          <td className="mono"><Link to={`/runners/${runner.id}`}>{runner.name}</Link></td>
                          <td><StatusBadge state={displayState(runner)} /></td>
                          <td>{formatTime(runner.createdAt)}</td>
                          <td>{runner.stateReason ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        )}
      </main>
    </div>
  )
}
