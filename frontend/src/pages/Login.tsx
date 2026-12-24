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
        <p className="login-caption">Native ARM64 runners from your own Mac</p>
      </section>
      <section className="login-panel">
        <div className="login-card">
          <p className="eyebrow">Operator access</p>
          <h2>Sign in through your proxy.</h2>
          <p>
            running-man trusts the identity your forward-auth proxy injects — there is no
            separate sign-in here.
          </p>
          <ul className="login-note">
            <li>Reach this app through your proxy (Caddy, Authelia, Authentik, oauth2-proxy…).</li>
            <li>
              Set <code>FORWARD_AUTH_ENABLED=true</code> and, if your proxy uses a different
              header, <code>FORWARD_AUTH_HEADER</code>.
            </li>
            <li>If <code>FORWARD_AUTH_SECRET</code> is set, the proxy must send that value too.</li>
            <li>Restart running-man, then reload this page.</li>
          </ul>
          <button type="button" className="button login-button" onClick={() => window.location.reload()}>
            Retry authentication
          </button>
        </div>
      </section>
    </main>
  )
}
