import AvailabilityCard from '../components/AvailabilityCard'
import CloudCard from '../components/CloudCard'
import ConnectionCard from '../components/ConnectionCard'
import HostList from '../components/HostList'
import RecoveryCard from '../components/RecoveryCard'
import RunnerList from '../components/RunnerList'
import Topbar from '../components/Topbar'
import { useAppState } from '../context/appStateStore'

export default function Dashboard() {
  const { snapshot, connectionError } = useAppState()

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">Skip to the runners</a>
      <Topbar />
      <main id="main" className="page">
        <section className="dashboard-hero" aria-labelledby="dashboard-title">
          <div>
            <p className="eyebrow">Native runners / live</p>
            <h1 id="dashboard-title" className="page-title">Your runners,<br />on your hosts.</h1>
            <p className="page-lede">Keep disposable GitHub Actions runners ready on the machines you have paired. Each host reports what it can run, and every runner is verified native on its host before GitHub ever sees it.</p>
          </div>
          {snapshot && (
            <ul className="metric-rail" aria-label="The pool in all">
              <li className="metric"><span className="metric-value">{snapshot.pool.hosts}</span><span className="metric-label">{snapshot.pool.hosts === 1 ? 'host' : 'hosts'}</span></li>
              <li className="metric"><span className="metric-value">{snapshot.pool.runners.wanted}</span><span className="metric-label">wanted</span></li>
              <li className="metric"><span className="metric-value">{snapshot.pool.runners.idle}</span><span className="metric-label">idle</span></li>
              <li className="metric"><span className="metric-value">{snapshot.pool.runners.busy}</span><span className="metric-label">busy</span></li>
            </ul>
          )}
        </section>

        {connectionError && <p className="message message-warning message-flush" role="alert">{connectionError}</p>}
        {!snapshot && <div className="loading-state"><p>Connecting…</p></div>}
        {snapshot && (
          <div className="stack">
            <HostList />
            <CloudCard />
            <AvailabilityCard />
            <RunnerList title="Runners" runners={snapshot.runners} empty="No runner is occupying a slot." />
            <RecoveryCard />
            <ConnectionCard />
            {snapshot.recentRunners.length > 0 && <RunnerList title="Recent runners" runners={snapshot.recentRunners} />}
          </div>
        )}
      </main>
    </div>
  )
}
