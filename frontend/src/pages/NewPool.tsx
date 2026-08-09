import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { usePools } from '../hooks/usePools'
import type { CreatePoolInput } from '../hooks/usePools'

export default function NewPool() {
  const navigate = useNavigate()
  const { createPool } = usePools()
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dockerMode, setDockerMode] = useState<'local' | 'remote'>('local')
  
  const [form, setForm] = useState({
    name: '',
    target_type: 'org' as 'org' | 'repo',
    target: '',
    runner_url: '',
    desired_count: 1,
    runner_name_prefix: 'running-man',
    runner_labels: 'self-hosted',
    runner_group: '',
    runner_image: 'ghcr.io/actions/actions-runner:latest',
    runner_workdir: '/runner-work',
    disable_update: false,
    docker_host: null as string | null,
    docker_tls_ca_path: null as string | null,
    docker_tls_cert_path: null as string | null,
    docker_tls_key_path: null as string | null,
  })

  function update(field: string, value: unknown) {
    setForm(prev => ({ ...prev, [field]: value }))
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setSubmitting(true)
    setError(null)
    
    const input: CreatePoolInput = {
      ...form,
      runner_url: form.runner_url || `https://github.com/${form.target}`,
      docker_host: dockerMode === 'remote' ? form.docker_host : null,
      docker_tls_ca_path: dockerMode === 'remote' ? form.docker_tls_ca_path : null,
      docker_tls_cert_path: dockerMode === 'remote' ? form.docker_tls_cert_path : null,
      docker_tls_key_path: dockerMode === 'remote' ? form.docker_tls_key_path : null,
    }
    
    try {
      await createPool(input)
      navigate('/')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create pool')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="max-w-2xl mx-auto p-6">
      <div className="flex items-center gap-3 mb-6">
        <button onClick={() => navigate('/')} className="text-gray-500 hover:text-gray-700">← Back</button>
        <h1 className="text-2xl font-bold text-gray-900">New Runner Pool</h1>
      </div>
      
      <form onSubmit={handleSubmit} className="space-y-6 bg-white rounded-xl shadow border border-gray-200 p-6">
        {error && <p className="text-sm text-red-600 bg-red-50 rounded p-3">{error}</p>}
        
        {/* Basic fields */}
        <div className="space-y-4">
          <h2 className="text-sm font-semibold text-gray-700 uppercase tracking-wide">Pool Settings</h2>
          
          <label className="block">
            <span className="text-sm font-medium text-gray-700">Pool Name *</span>
            <input type="text" value={form.name} onChange={e => update('name', e.target.value)}
              required className="mt-1 block w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none" />
          </label>
          
          <div>
            <span className="text-sm font-medium text-gray-700">Target Type *</span>
            <div className="mt-1 flex gap-4">
              {(['org', 'repo'] as const).map(t => (
                <label key={t} className="flex items-center gap-2 cursor-pointer">
                  <input type="radio" value={t} checked={form.target_type === t}
                    onChange={() => update('target_type', t)} />
                  <span className="text-sm">{t === 'org' ? 'Organization' : 'Repository'}</span>
                </label>
              ))}
            </div>
          </div>
          
          <label className="block">
            <span className="text-sm font-medium text-gray-700">
              Target * {form.target_type === 'org' ? '(org name)' : '(owner/repo)'}
            </span>
            <input type="text" value={form.target} onChange={e => update('target', e.target.value)}
              required placeholder={form.target_type === 'org' ? 'my-org' : 'owner/repo'}
              className="mt-1 block w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none" />
          </label>
          
          <label className="block">
            <span className="text-sm font-medium text-gray-700">Runner URL (auto-filled if blank)</span>
            <input type="url" value={form.runner_url} onChange={e => update('runner_url', e.target.value)}
              placeholder={`https://github.com/${form.target || 'your-org'}`}
              className="mt-1 block w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none" />
          </label>
          
          <label className="block">
            <span className="text-sm font-medium text-gray-700">Desired Count (1–20)</span>
            <input type="number" min={1} max={20} value={form.desired_count}
              onChange={e => update('desired_count', Number(e.target.value))}
              className="mt-1 block w-32 border border-gray-300 rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none" />
          </label>
        </div>

        {/* Runner config */}
        <div className="space-y-4">
          <h2 className="text-sm font-semibold text-gray-700 uppercase tracking-wide">Runner Configuration</h2>
          
          <label className="block">
            <span className="text-sm font-medium text-gray-700">Name Prefix</span>
            <input type="text" value={form.runner_name_prefix} onChange={e => update('runner_name_prefix', e.target.value)}
              className="mt-1 block w-full border border-gray-300 rounded-md px-3 py-2 text-sm" />
          </label>
          
          <label className="block">
            <span className="text-sm font-medium text-gray-700">Labels (comma-separated)</span>
            <input type="text" value={form.runner_labels} onChange={e => update('runner_labels', e.target.value)}
              className="mt-1 block w-full border border-gray-300 rounded-md px-3 py-2 text-sm" />
          </label>
          
          <label className="block">
            <span className="text-sm font-medium text-gray-700">Runner Group (optional)</span>
            <input type="text" value={form.runner_group} onChange={e => update('runner_group', e.target.value)}
              className="mt-1 block w-full border border-gray-300 rounded-md px-3 py-2 text-sm" />
          </label>
          
          <label className="block">
            <span className="text-sm font-medium text-gray-700">Container Image</span>
            <input type="text" value={form.runner_image} onChange={e => update('runner_image', e.target.value)}
              className="mt-1 block w-full border border-gray-300 rounded-md px-3 py-2 text-sm" />
          </label>
          
          <label className="block">
            <span className="text-sm font-medium text-gray-700">Work Directory</span>
            <input type="text" value={form.runner_workdir} onChange={e => update('runner_workdir', e.target.value)}
              className="mt-1 block w-full border border-gray-300 rounded-md px-3 py-2 text-sm" />
          </label>
          
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={form.disable_update}
              onChange={e => update('disable_update', e.target.checked)} />
            <span className="text-sm text-gray-700">Disable auto-update</span>
          </label>
        </div>

        {/* Docker Host */}
        <div className="space-y-4">
          <h2 className="text-sm font-semibold text-gray-700 uppercase tracking-wide">Docker Host</h2>
          
          <div className="flex gap-4">
            {(['local', 'remote'] as const).map(m => (
              <label key={m} className="flex items-center gap-2 cursor-pointer">
                <input type="radio" value={m} checked={dockerMode === m} onChange={() => setDockerMode(m)} />
                <span className="text-sm capitalize">{m}</span>
              </label>
            ))}
          </div>
          
          {dockerMode === 'remote' && (
            <div className="space-y-3 pl-4 border-l-2 border-gray-200">
              <label className="block">
                <span className="text-sm font-medium text-gray-700">Docker Host URL *</span>
                <input type="text" value={form.docker_host ?? ''} onChange={e => update('docker_host', e.target.value || null)}
                  placeholder="tcp://build-server.internal:2376" required={dockerMode === 'remote'}
                  className="mt-1 block w-full border border-gray-300 rounded-md px-3 py-2 text-sm" />
              </label>
              <p className="text-xs text-gray-500">TLS (optional — leave blank for plain TCP on trusted networks)</p>
              {(['docker_tls_ca_path', 'docker_tls_cert_path', 'docker_tls_key_path'] as const).map(field => (
                <label key={field} className="block">
                  <span className="text-sm font-medium text-gray-700">{field.replace('docker_tls_', 'TLS ').replace('_path', ' path')}</span>
                  <input type="text" value={form[field] ?? ''}
                    onChange={e => update(field, e.target.value || null)}
                    placeholder="/certs/ca.pem"
                    className="mt-1 block w-full border border-gray-300 rounded-md px-3 py-2 text-sm" />
                </label>
              ))}
            </div>
          )}
        </div>

        <div className="flex gap-3 justify-end pt-2">
          <button type="button" onClick={() => navigate('/')}
            className="px-4 py-2 text-sm bg-gray-100 hover:bg-gray-200 rounded-md">Cancel</button>
          <button type="submit" disabled={submitting}
            className="px-4 py-2 text-sm bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white rounded-md transition-colors">
            {submitting ? 'Creating...' : 'Create Pool'}
          </button>
        </div>
      </form>
    </div>
  )
}
