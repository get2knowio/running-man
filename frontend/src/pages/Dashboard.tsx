import ActivityPanel from '../components/ActivityPanel'
import AvailabilityCard from '../components/AvailabilityCard'
import CloudCard from '../components/CloudCard'
import ConnectionCard from '../components/ConnectionCard'
import HostList from '../components/HostList'
import RecoveryCard from '../components/RecoveryCard'
import RunnerList from '../components/RunnerList'
import ScaleSetList from '../components/ScaleSetList'
import TargetList from '../components/TargetList'
import Topbar from '../components/Topbar'
import { useAppState } from '../context/appStateStore'

export default function Dashboard() {
  const { snapshot, connectionError } = useAppState()

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">Skip to the runners</a>
      <Topbar />
      <main id="main" className="page">
        <header className="page-head">
          <h1 id="dashboard-title" className="page-title">Dashboard</h1>
          {snapshot?.repo && <span className="page-lede mono">{snapshot.repo.fullName}{(snapshot.targets?.length ?? 0) > 1 && <span className="tag">primary</span>}</span>}
          {snapshot && (
            <ul className="metric-rail" aria-label="The pool in all">
              <li className="metric"><span className="metric-value">{snapshot.pool.hosts}</span><span className="metric-label">{snapshot.pool.hosts === 1 ? 'host' : 'hosts'}</span></li>
              <li className="metric"><span className="metric-value">{snapshot.pool.runners.wanted}</span><span className="metric-label">wanted</span></li>
              <li className="metric"><span className="metric-value">{snapshot.pool.runners.idle}</span><span className="metric-label">idle</span></li>
              <li className="metric"><span className="metric-value">{snapshot.pool.runners.busy}</span><span className="metric-label">busy</span></li>
            </ul>
          )}
        </header>

        {connectionError && <p className="message message-warning message-flush" role="alert">{connectionError}</p>}
        {!snapshot && <div className="loading-state"><p>Connecting…</p></div>}
        {snapshot && <ActivityPanel />}
        {snapshot && (
          <div className="dash">
            <div className="stack">
              <HostList />
              <TargetList />
              <ScaleSetList />
              <RunnerList title="Runners" runners={snapshot.runners} empty="No runner is occupying a slot." />
              {snapshot.recentRunners.length > 0 && <RunnerList title="Recent runners" runners={snapshot.recentRunners} recent />}
            </div>
            <div className="stack">
              <CloudCard />
              <AvailabilityCard />
              <RecoveryCard />
              <ConnectionCard />
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
