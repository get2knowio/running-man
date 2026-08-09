import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import { apiFetch } from '../api/client'

interface SettingsData {
  version: string
  github_app_created: boolean
  github_app_installed: boolean
  github_app_owner: string | null
}

export default function Settings() {
  const [settings, setSettings] = useState<SettingsData | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { apiFetch<SettingsData>('/api/settings').then(setSettings).catch(e => setError(e instanceof Error ? e.message : 'Unable to load settings')) }, [])

  return <div className="app-shell">
    <header className="topbar"><Link className="brand" to="/"><span className="brand-mark">RM</span><span>running-man</span></Link><Link to="/" className="button button-ghost">Back to fleet</Link></header>
    <main className="form-page">
      <p className="eyebrow">System / settings</p><h1 className="page-title">System status.</h1><p className="page-lede">Read-only configuration details supplied by your running-man environment.</p>
      <div className="form-layout">
        <section className="form-card" aria-label="System settings">
          {error && <p className="message message-error" role="alert">{error}</p>}
          {!settings && !error && <div className="form-section">Loading configuration…</div>}
          {settings && <div className="form-section field-grid">
            <div className="field"><span>Application version</span><div className="input mono">{settings.version}</div></div>
            <div className="field"><span>GitHub App</span><div><span className={`status ${settings.github_app_installed ? 'status-success' : 'status-danger'}`}>{settings.github_app_installed ? 'Installed' : 'Not installed'}</span></div></div>
            <div className="field field-wide"><span>GitHub organization or account</span><div className="input mono">{settings.github_app_owner ?? 'No GitHub App installation connected'}</div></div>
            {!settings.github_app_installed && <div className="field field-wide"><span>GitHub connection</span><div><a href="/github-app/new" className="button button-primary">{settings.github_app_created ? 'Install GitHub App' : 'Create and install GitHub App'}</a></div></div>}
          </div>}
        </section>
        <aside className="form-aside"><h2>Environment managed</h2><p>Secrets and connection settings are configured at deploy time. Update your environment file, then restart the service to apply changes.</p></aside>
      </div>
    </main>
  </div>
}
