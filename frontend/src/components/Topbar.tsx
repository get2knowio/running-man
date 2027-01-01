import { useState } from 'react'
import { Link, NavLink } from 'react-router-dom'
import { useAppState } from '../context/appStateStore'
import { chooseTheme, storedTheme } from '../theme'
import BrandMark from './BrandMark'

export default function Topbar() {
  const { snapshot } = useAppState()
  const [theme, setTheme] = useState(storedTheme)

  function logout() {
    fetch('/auth/logout', { method: 'POST', credentials: 'include' })
      .finally(() => { window.location.href = '/login' })
  }

  function toggle() {
    const next = theme === 'dark' ? 'light' : 'dark'
    chooseTheme(next)
    setTheme(next)
  }

  return (
    <header className="topbar">
      <Link className="brand" to="/" aria-label="Running Man dashboard"><BrandMark /></Link>
      <nav className="nav-main" aria-label="Pages">
        <NavLink to="/" end className="nav-link">Dashboard</NavLink>
        <NavLink to="/spend" className="nav-link">Spend</NavLink>
        <NavLink to="/settings" className="nav-link">Settings</NavLink>
      </nav>
      <div className="nav-actions">
        {/* Nothing stands where the name goes until the server has said whose session this is. */}
        {snapshot?.operator && <span className="nav-user">{snapshot.operator}</span>}
        <button type="button" onClick={toggle} className="button button-ghost theme-toggle" aria-label={theme === 'dark' ? 'Light theme' : 'Dark theme'} aria-pressed={theme === 'light'}>
          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            {theme === 'dark'
              ? <><circle cx="8" cy="8" r="3" /><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" /></>
              : <path d="M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5a5.8 5.8 0 1 0 7.1 7.1z" />}
          </svg>
        </button>
        <button type="button" onClick={logout} className="button button-ghost">Sign out</button>
      </div>
    </header>
  )
}
