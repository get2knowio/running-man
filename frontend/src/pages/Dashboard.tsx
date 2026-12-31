import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import ActivityPanel from '../components/ActivityPanel'
import AttentionStrip from '../components/AttentionStrip'
import HostList from '../components/HostList'
import { landscapeLede } from '../components/landscapeText'
import RollupTiles from '../components/RollupTiles'
import RunnerList from '../components/RunnerList'
import ScaleSetList from '../components/ScaleSetList'
import { parseScope, SCOPE_KEY, scopeValue, targetsIn, type Scope } from '../components/scope'
import ScopeSelect from '../components/ScopeSelect'
import TargetList from '../components/TargetList'
import Topbar from '../components/Topbar'
import { useNarrow } from '../components/useNarrow'
import { useAppState } from '../context/appStateStore'

const remembered = (): string | null => {
  try {
    return window.localStorage.getItem(SCOPE_KEY)
  } catch {
    return null
  }
}

/**
 * The home page is the whole landscape (specs/014-whole-landscape): every host and runner, and every account and
 * repository that sends jobs to them. No repository is named in the header.
 */
export default function Dashboard() {
  const { snapshot, connectionError } = useAppState()
  const [params, setParams] = useSearchParams()
  const narrow = useNarrow()
  // Which target is pointed at, in either list: its counterpart in the other is marked.
  const [marked, setMarked] = useState<string | null>(null)
  const landscape = snapshot?.landscape
  // The address says what is shown; without one, what was chosen last in this browser.
  const asked = params.get('scope') ?? remembered()
  const scope: Scope = parseScope(asked)
  const { only, known } = landscape ? targetsIn(scope, landscape) : { only: null, known: true }
  const several = (landscape?.totals.repositories ?? 0) > 1

  useEffect(() => {
    try {
      if (params.has('scope')) window.localStorage.setItem(SCOPE_KEY, params.get('scope')!)
    } catch {
      // A browser that keeps nothing still filters by the address.
    }
  }, [params])

  function choose(next: Scope) {
    const value = scopeValue(next)
    try {
      window.localStorage.setItem(SCOPE_KEY, value)
    } catch {
      // As above.
    }
    setParams(value ? { scope: value } : {}, { replace: true })
  }

  const totals = landscape?.totals
  const linking = { marked, onMark: setMarked, only: several ? only : null }
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">Skip to the runners</a>
      <Topbar />
      <main id="main" className="page">
        <header className="page-head">
          <h1 id="dashboard-title" className="page-title">Dashboard</h1>
          {landscape && <span className="page-lede">{landscapeLede(landscape)}</span>}
          {landscape && <ScopeSelect landscape={landscape} scope={scope} onChange={choose} />}
          {snapshot && (
            <ul className="metric-rail" aria-label="The pool in all">
              <li className="metric"><span className="metric-value">{totals?.runners ?? snapshot.runners.length}</span><span className="metric-label">{(totals?.runners ?? snapshot.runners.length) === 1 ? 'runner' : 'runners'}</span></li>
              <li className="metric metric-busy"><span className="metric-value">{totals?.busy ?? snapshot.pool.runners.busy}</span><span className="metric-label">busy</span></li>
              <li className="metric metric-idle"><span className="metric-value">{totals?.idle ?? snapshot.pool.runners.idle}</span><span className="metric-label">idle</span></li>
              {totals && <li className="metric metric-wait"><span className="metric-value">{totals.waitingAtLeast && <span className="metric-least">at least </span>}{totals.waiting}</span><span className="metric-label">{totals.waiting === 1 ? 'job waiting' : 'jobs waiting'}</span></li>}
            </ul>
          )}
        </header>

        {connectionError && <p className="message message-warning message-flush" role="alert">{connectionError}</p>}
        {!snapshot && <div className="loading-state"><p>Connecting…</p></div>}
        {landscape && <AttentionStrip entries={landscape.attention} />}
        {landscape && several && asked && !known && (
          <p className="note" role="status">Everything is shown: <span className="mono">{asked.replace(/^(account|repository):/, '')}</span> is not served here any more.</p>
        )}
        {snapshot && <ActivityPanel />}
        {snapshot && (
          <>
            <div className="land">
              <HostList {...linking} />
              <TargetList {...linking} />
            </div>
            {/* Scale sets (011) are a second way jobs reach the same hosts: beneath the two lists, above cost. Nothing while the switch is off. */}
            <ScaleSetList />
            <RollupTiles />
            {snapshot.recentRunners.length > 0 && (narrow ? (
              // On a phone what has ended is one line until it is asked for.
              <details className="tiles-more recent-fold">
                <summary><span>Recent runners · {snapshot.recentRunners.length}</span></summary>
                <RunnerList title="Recent runners" runners={snapshot.recentRunners} />
              </details>
            ) : <RunnerList title="Recent runners" runners={snapshot.recentRunners} />)}
          </>
        )}
      </main>
    </div>
  )
}
