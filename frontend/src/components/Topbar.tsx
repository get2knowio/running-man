import { Link } from 'react-router-dom'
import { useAppState } from '../context/appStateStore'

export default function Topbar() {
  const { snapshot } = useAppState()

  function logout() {
    fetch('/auth/logout', { method: 'POST', credentials: 'include' })
      .finally(() => { window.location.href = '/login' })
  }

  return (
    <header className="topbar">
      <Link className="brand" to="/" aria-label="Running Man dashboard"><span className="brand-mark">RM</span><span>running-man</span></Link>
      <nav className="nav-actions" aria-label="Account">
        <span className="nav-user">{snapshot?.operator ?? 'Operator'}</span>
        <Link to="/" className="button button-ghost button-text">Dashboard</Link>
        <Link to="/spend" className="button button-ghost button-text">Spend</Link>
        <Link to="/settings" className="button button-ghost button-text">Settings</Link>
        <button type="button" onClick={logout} className="button button-ghost button-text">Sign out</button>
      </nav>
    </header>
  )
}
