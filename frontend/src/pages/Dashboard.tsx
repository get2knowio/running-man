import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { usePools } from '../hooks/usePools'
import PoolCard from '../components/PoolCard'
import { apiFetch } from '../api/client'
import { PoolStatusProvider } from '../context/PoolStatusContext'

export default function Dashboard() {
  const { pools, loading, error, deletePool } = usePools()
  const [user, setUser] = useState<{ userId: string; displayName: string } | null>(null)
  const [githubAppInstalled, setGitHubAppInstalled] = useState(false)

  useEffect(() => {
    fetch('/auth/me', { credentials: 'include' }).then(r => r.json())
      .then((d: { authenticated: boolean; userId?: string; displayName?: string }) => {
        if (d.authenticated && d.userId) setUser({ userId: d.userId, displayName: d.displayName ?? d.userId })
      }).catch(() => {})
  }, [])

  useEffect(() => {
    apiFetch<{ github_app_installed: boolean }>('/api/settings')
      .then(settings => setGitHubAppInstalled(settings.github_app_installed))
      .catch(() => {})
  }, [])

  function logout() {
    fetch('/auth/logout', { method: 'POST', credentials: 'include' })
      .finally(() => { window.location.href = '/login' })
  }

  const desiredRunners = pools.reduce((sum, pool) => sum + pool.desired_count, 0)

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">Skip to runner pools</a>
      <header className="topbar">
        <Link className="brand" to="/" aria-label="Running Man dashboard"><span className="brand-mark">RM</span><span>running-man</span></Link>
        <nav className="nav-actions" aria-label="Account and pool actions">
          <span className="nav-user">{user?.displayName ?? 'Operator'}</span>
          <Link to="/settings" className="button button-ghost" aria-label="Settings">Settings</Link>
          <button onClick={logout} className="button button-ghost" aria-label="Sign out">Sign out</button>
          {githubAppInstalled
            ? <Link to="/pools/new" className="button button-primary">New pool <span aria-hidden="true">+</span></Link>
            : <Link to="/settings" className="button button-primary">Set up GitHub App</Link>}
        </nav>
      </header>

      <main id="main" className="page">
        <section className="dashboard-hero" aria-labelledby="dashboard-title">
          <div>
            <p className="eyebrow">Fleet control / live</p>
            <h1 id="dashboard-title" className="page-title">Runner pools,<br />under control.</h1>
            <p className="page-lede">Provision, scale, and inspect every self-hosted GitHub Actions runner from one quiet control surface.</p>
          </div>
          <div className="metric-rail" aria-label="Fleet summary">
            <div className="metric"><span className="metric-value">{pools.length}</span><span className="metric-label">Active pools</span></div>
            <div className="metric"><span className="metric-value">{desiredRunners}</span><span className="metric-label">Desired runners</span></div>
          </div>
        </section>

        {loading && <div className="loading-state"><p>Establishing fleet connection…</p></div>}
        {error && <div className="message message-error" role="alert">Couldn’t load runner pools: {error}</div>}
        {!loading && !error && pools.length === 0 && (
          <section className="empty-state">
            <div><div className="empty-icon">01</div><h2>Your first pool starts here.</h2><p>Connect a GitHub organization or repository, choose a Docker host, and bring your first runners online.</p>{githubAppInstalled ? <Link to="/pools/new" className="button button-primary">Create a runner pool</Link> : <Link to="/settings" className="button button-primary">Set up GitHub App first</Link>}</div>
          </section>
        )}
        <PoolStatusProvider>
          <section className="stack" aria-label="Runner pools">
            {pools.map(pool => <PoolCard key={pool.id} pool={pool} onDelete={() => deletePool(pool.id)} />)}
          </section>
        </PoolStatusProvider>
      </main>
    </div>
  )
}
