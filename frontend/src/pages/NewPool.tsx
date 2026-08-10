import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { usePools, type CreatePoolInput } from '../hooks/usePools'
import { apiFetch } from '../api/client'

export default function NewPool() {
  const navigate = useNavigate()
  const { createPool } = usePools()
  const [checkingGitHubApp, setCheckingGitHubApp] = useState(true)
  const [githubAppInstalled, setGitHubAppInstalled] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dockerMode, setDockerMode] = useState<'local' | 'remote'>('local')
  const [testing, setTesting] = useState(false)
  const [connection, setConnection] = useState<{ reachable: boolean; docker_version?: string; error?: string } | null>(null)
  const [form, setForm] = useState({
    name: '', target_type: 'org' as 'org' | 'repo', target: '', runner_url: '', desired_count: 1,
    runner_name_prefix: 'running-man', runner_labels: 'self-hosted', runner_group: '',
    runner_image: 'ghcr.io/actions/actions-runner:latest', runner_workdir: '/runner-work', disable_update: false,
    docker_host: null as string | null, docker_tls_ca_path: null as string | null,
    docker_tls_cert_path: null as string | null, docker_tls_key_path: null as string | null,
  })
  function update(field: string, value: unknown) { setForm(prev => ({ ...prev, [field]: value })) }

  useEffect(() => {
    apiFetch<{ github_app_installed: boolean }>('/api/settings')
      .then(settings => setGitHubAppInstalled(settings.github_app_installed))
      .catch(() => setError('Unable to verify the GitHub App connection.'))
      .finally(() => setCheckingGitHubApp(false))
  }, [])

  // FR-013: verify Docker host reachability before the pool is saved.
  async function testConnection() {
    setTesting(true); setConnection(null)
    try {
      const result = await apiFetch<{ reachable: boolean; docker_version?: string; error?: string }>(
        '/api/pools/test-connection',
        {
          method: 'POST',
          body: JSON.stringify({
            docker_host: dockerMode === 'remote' ? form.docker_host : null,
            docker_tls_ca_path: dockerMode === 'remote' ? form.docker_tls_ca_path : null,
            docker_tls_cert_path: dockerMode === 'remote' ? form.docker_tls_cert_path : null,
            docker_tls_key_path: dockerMode === 'remote' ? form.docker_tls_key_path : null,
          }),
        }
      )
      setConnection(result)
    } catch (err) {
      setConnection({ reachable: false, error: err instanceof Error ? err.message : String(err) })
    } finally {
      setTesting(false)
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault(); setSubmitting(true); setError(null)
    if (!githubAppInstalled) {
      navigate('/settings')
      return
    }
    const input: CreatePoolInput = { ...form, runner_url: form.runner_url || `https://github.com/${form.target}`,
      docker_host: dockerMode === 'remote' ? form.docker_host : null,
      docker_tls_ca_path: dockerMode === 'remote' ? form.docker_tls_ca_path : null,
      docker_tls_cert_path: dockerMode === 'remote' ? form.docker_tls_cert_path : null,
      docker_tls_key_path: dockerMode === 'remote' ? form.docker_tls_key_path : null }
    try { await createPool(input); navigate('/') }
    catch (err) { setError(err instanceof Error ? err.message : 'Failed to create pool') }
    finally { setSubmitting(false) }
  }

  const textField = (label: string, field: keyof typeof form, options: { type?: string; placeholder?: string; required?: boolean; hint?: string; wide?: boolean } = {}) => (
    <label className={`field ${options.wide ? 'field-wide' : ''}`}><span>{label}{options.required ? ' *' : ''}</span>
      <input className="input" type={options.type ?? 'text'} value={String(form[field] ?? '')} placeholder={options.placeholder}
        required={options.required} onChange={e => update(field, e.target.value || (field.toString().startsWith('docker_') ? null : ''))} />
      {options.hint && <small>{options.hint}</small>}
    </label>
  )

  return <div className="app-shell">
    <header className="topbar"><Link className="brand" to="/"><span className="brand-mark">RM</span><span>running-man</span></Link><Link to="/" className="button button-ghost">Cancel</Link></header>
    <main className="form-page">
      <button onClick={() => navigate('/')} className="back-link">← Back to fleet</button>
      <p className="eyebrow">Provision / new pool</p><h1 className="page-title">Add capacity.</h1>
      <p className="page-lede">Define where your runners register and where their containers run. You can scale the pool after creation.</p>

      {!checkingGitHubApp && !githubAppInstalled && <section className="form-card">
        <p className="message message-error" role="alert">{error ?? 'Install the GitHub App before creating a runner pool.'}</p>
        <Link to="/settings" className="button button-primary">Set up GitHub App</Link>
      </section>}

      {githubAppInstalled && <form onSubmit={handleSubmit} className="form-layout">
        <div className="form-card">
          {error && <p className="message message-error" role="alert">{error}</p>}
          <section className="form-section"><h2 className="section-title">01 / GitHub target</h2><div className="field-grid">
            {textField('Pool name', 'name', { required: true, placeholder: 'Build fleet', hint: 'A memorable name for this group of runners.' })}
            <div className="field"><span>Target type</span><div className="segmented">
              {(['org','repo'] as const).map(t => <label className="segment" key={t}><input type="radio" checked={form.target_type === t} onChange={() => update('target_type', t)} /><span>{t === 'org' ? 'Organization' : 'Repository'}</span></label>)}
            </div></div>
            {textField(form.target_type === 'org' ? 'Organization' : 'Repository', 'target', { required: true, wide: true, placeholder: form.target_type === 'org' ? 'acme-labs' : 'acme-labs/web-app', hint: form.target_type === 'org' ? 'The GitHub organization name.' : 'Use owner/repository format.' })}
            {textField('Runner URL', 'runner_url', { type: 'url', wide: true, placeholder: `https://github.com/${form.target || 'your-target'}`, hint: 'Optional. Derived from your target when left blank.' })}
            <label className="field"><span>Initial runner count</span><input className="input" type="number" min="1" max="20" value={form.desired_count} onChange={e => update('desired_count', Number(e.target.value))} /><small>Between 1 and 20 runners.</small></label>
          </div></section>

          <section className="form-section"><h2 className="section-title">02 / Runner configuration</h2><div className="field-grid">
            {textField('Name prefix', 'runner_name_prefix', { hint: 'Slots become prefix-1, prefix-2, and so on.' })}
            {textField('Labels', 'runner_labels', { hint: 'Comma-separated GitHub runner labels.' })}
            {textField('Runner group', 'runner_group', { placeholder: 'Optional' })}
            {textField('Work directory', 'runner_workdir')}
            {textField('Container image', 'runner_image', { wide: true })}
            <label className="check field-wide"><input type="checkbox" checked={form.disable_update} onChange={e => update('disable_update', e.target.checked)} /><span>Disable automatic runner updates</span></label>
          </div></section>

          <section className="form-section"><h2 className="section-title">03 / Docker host</h2><div className="field-grid">
            <div className="field field-wide"><span>Connection</span><div className="segmented">
              {(['local','remote'] as const).map(mode => <label className="segment" key={mode}><input type="radio" checked={dockerMode === mode} onChange={() => setDockerMode(mode)} /><span>{mode === 'local' ? 'Local socket' : 'Remote host'}</span></label>)}
            </div></div>
            {dockerMode === 'remote' && <>
              {textField('Docker host URL', 'docker_host', { required: true, wide: true, placeholder: 'tcp://build-server.internal:2376' })}
              {textField('TLS CA path', 'docker_tls_ca_path', { placeholder: '/certs/ca.pem' })}
              {textField('TLS certificate path', 'docker_tls_cert_path', { placeholder: '/certs/cert.pem' })}
              {textField('TLS key path', 'docker_tls_key_path', { placeholder: '/certs/key.pem', wide: true })}
            </>}
            <div className="field field-wide">
              <button type="button" onClick={testConnection} disabled={testing} className="button button-secondary">
                {testing ? 'Testing connection…' : 'Test connection'}
              </button>
              {connection && (
                <p className={`message ${connection.reachable ? 'message-info' : 'message-error'}`} role="status">
                  {connection.reachable
                    ? `Reachable — Docker ${connection.docker_version}`
                    : `Unreachable: ${connection.error}`}
                </p>
              )}
            </div>
          </div></section>
          <footer className="form-footer"><button type="button" onClick={() => navigate('/')} className="button button-secondary">Cancel</button><button type="submit" disabled={submitting} className="button button-primary">{submitting ? 'Creating pool…' : 'Create pool'}</button></footer>
        </div>
        <aside className="form-aside"><p className="eyebrow">Launch sequence</p><h2>What happens next</h2><ol><li>The pool definition is saved.</li><li>Registration tokens are minted securely.</li><li>Runner containers launch on your selected host.</li><li>Live status appears on the fleet dashboard.</li></ol><p>Creating a pool does not interrupt any existing runners.</p></aside>
      </form>
      }
    </main>
  </div>
}
