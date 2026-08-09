import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiFetch } from '../api/client'

interface Settings {
  version: string
  github_token_set: boolean
  github_token_scopes: string[] | null
}

export default function Settings() {
  const navigate = useNavigate()
  const [settings, setSettings] = useState<Settings | null>(null)

  useEffect(() => {
    apiFetch<Settings>('/api/settings').then(setSettings).catch(console.error)
  }, [])

  return (
    <div className="min-h-screen bg-gray-50">
      <nav className="bg-white border-b border-gray-200 px-6 py-4 flex items-center gap-3">
        <button onClick={() => navigate('/')} className="text-gray-500 hover:text-gray-700">← Back</button>
        <h1 className="text-xl font-bold text-gray-900">Settings</h1>
      </nav>
      <main className="max-w-xl mx-auto p-6 space-y-4">
        {settings ? (
          <div className="bg-white rounded-xl shadow border border-gray-200 p-5 space-y-3">
            <p className="text-sm"><span className="font-medium">Version:</span> {settings.version}</p>
            <p className="text-sm"><span className="font-medium">GitHub Token:</span> {settings.github_token_set ? '✅ Configured' : '❌ Not set'}</p>
            {settings.github_token_scopes && (
              <p className="text-sm"><span className="font-medium">Token Scopes:</span> {settings.github_token_scopes.join(', ')}</p>
            )}
          </div>
        ) : (
          <p className="text-gray-400">Loading...</p>
        )}
      </main>
    </div>
  )
}
