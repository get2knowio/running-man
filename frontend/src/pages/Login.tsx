import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'

export default function Login() {
  const navigate = useNavigate()
  const [checking, setChecking] = useState(true)

  useEffect(() => {
    fetch('/auth/me', { credentials: 'include' }).then(r => r.json())
      .then((data: { authenticated: boolean }) => data.authenticated ? navigate('/', { replace: true }) : setChecking(false))
      .catch(() => setChecking(false))
  }, [navigate])

  if (checking) return <div className="login-page"><div className="loading-state"><p>Checking authentication…</p></div></div>

  return (
    <main className="login-page">
      <section className="login-story" aria-label="Running Man">
        <div className="brand"><span className="brand-mark">RM</span><span>running-man</span></div>
        <h1>Keep CI<br /><span>moving.</span></h1>
        <p className="login-caption">Self-hosted runner orchestration / your infrastructure</p>
      </section>
      <section className="login-panel">
        <div className="login-card">
          <p className="eyebrow">Operator access</p>
          <h2>Welcome back.</h2>
          <p>Authenticate with GitHub to provision runners and manage your fleet.</p>
          <a href="/auth/login" className="button login-button" aria-label="Continue with GitHub">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2.1c-3.3.7-4-1.4-4-1.4-.5-1.4-1.3-1.8-1.3-1.8-1.1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1.1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-5.9 0-1.3.5-2.4 1.2-3.2-.1-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2.6 1.7.2 2.9.1 3.2.8.8 1.2 1.9 1.2 3.2 0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .3Z"/></svg>
            Continue with GitHub
          </a>
          <p className="login-note">Using forward auth? You may be signed in automatically after your proxy verifies this request.</p>
        </div>
      </section>
    </main>
  )
}
