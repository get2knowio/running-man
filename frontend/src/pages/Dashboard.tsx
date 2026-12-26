import AvailabilityCard from '../components/AvailabilityCard'
import CapacityCard from '../components/CapacityCard'
import CloudCard from '../components/CloudCard'
import ConnectionCard from '../components/ConnectionCard'
import CountsPanel from '../components/CountsPanel'
import RecoveryCard from '../components/RecoveryCard'
import HostCard from '../components/HostCard'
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
            <p className="eyebrow">Native linux/arm64 / live</p>
            <h1 id="dashboard-title" className="page-title">Your runners,<br />on your Mac.</h1>
            <p className="page-lede">Keep disposable Linux ARM64 GitHub Actions runners ready in Docker on your paired Apple Silicon Mac, each verified native before GitHub ever sees it.</p>
          </div>
        </section>

        {connectionError && <p className="message message-warning message-flush" role="alert">{connectionError}</p>}
        {!snapshot && <div className="loading-state"><p>Connecting…</p></div>}
        {snapshot && (
          <div className="stack">
            <CapacityCard />
            <CloudCard />
            <AvailabilityCard />
            <RunnerList title="Runners" runners={snapshot.runners} empty="No runner is occupying a slot." />
            <RecoveryCard />
            <CountsPanel />
            <div className="card-grid">
              <ConnectionCard />
              <HostCard />
            </div>
            {snapshot.recentRunners.length > 0 && <RunnerList title="Recent runners" runners={snapshot.recentRunners} />}
          </div>
        )}
      </main>
    </div>
  )
}
