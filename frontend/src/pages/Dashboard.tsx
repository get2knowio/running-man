import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { usePools } from '../hooks/usePools'
import PoolCard from '../components/PoolCard'

export default function Dashboard() {
  const navigate = useNavigate()
  const { pools, loading, error, deletePool } = usePools()
  const [user, setUser] = useState<{ userId: string; displayName: string } | null>(null)

  useEffect(() => {
    fetch('/auth/me', { credentials: 'include' })
      .then(r => r.json())
      .then((d: { authenticated: boolean; userId?: string; displayName?: string }) => {
        if (d.authenticated && d.userId) setUser({ userId: d.userId, displayName: d.displayName ?? d.userId })
      })
      .catch(() => {})
  }, [])

  function logout() {
    fetch('/auth/logout', { method: 'POST', credentials: 'include' })
      .finally(() => { window.location.href = '/login' })
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <nav className="bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
        <h1 className="text-xl font-bold text-gray-900">🏃 Running Man</h1>
        <div className="flex items-center gap-3">
          <span className="text-sm text-gray-600">{user && `@${user.userId}`}</span>
          <button
            onClick={() => navigate('/pools/new')}
            className="px-4 py-2 text-sm bg-blue-600 hover:bg-blue-700 text-white rounded-md transition-colors"
          >
            + New Pool
          </button>
          <button onClick={logout} className="text-sm text-gray-500 hover:text-gray-700">Sign out</button>
        </div>
      </nav>

      <main className="max-w-5xl mx-auto p-6 space-y-4">
        {loading && (
          <div className="text-center py-12 text-gray-400">Loading pools...</div>
        )}
        {error && (
          <div className="text-center py-12 text-red-600">{error}</div>
        )}
        {!loading && pools.length === 0 && (
          <div className="text-center py-16 space-y-4">
            <p className="text-5xl">🏃</p>
            <h2 className="text-xl font-semibold text-gray-700">No pools yet</h2>
            <p className="text-gray-500">Click <strong>+ New Pool</strong> to define your first runner pool.</p>
          </div>
        )}
        {pools.map(pool => (
          <PoolCard key={pool.id} pool={pool} onDelete={() => deletePool(pool.id)} />
        ))}
      </main>
    </div>
  )
}
