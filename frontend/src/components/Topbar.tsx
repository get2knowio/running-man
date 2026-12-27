import { Link, NavLink } from 'react-router-dom'
import { useAppState } from '../context/appStateStore'

export default function Topbar() {
  const { snapshot } = useAppState()

  function logout() {
    fetch('/auth/logout', { method: 'POST', credentials: 'include' })
      .finally(() => { window.location.href = '/login' })
  }

  return (
    <header className="topbar">
      <Link className="brand" to="/" aria-label="Running Man dashboard">
        <span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>
        <span>running-man</span>
      </Link>
      <nav className="nav-main" aria-label="Pages">
        <NavLink to="/" end className="nav-link">Dashboard</NavLink>
        <NavLink to="/spend" className="nav-link">Spend</NavLink>
        <NavLink to="/settings" className="nav-link">Settings</NavLink>
      </nav>
      <div className="nav-actions">
        <span className="nav-user">{snapshot?.operator ?? 'Operator'}</span>
        <button type="button" onClick={logout} className="button button-ghost">Sign out</button>
      </div>
    </header>
  )
}
