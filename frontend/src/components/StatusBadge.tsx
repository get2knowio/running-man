interface StatusBadgeProps {
  status: string | null
  type?: 'container' | 'github'
}

const containerColors: Record<string, string> = {
  running: 'bg-green-100 text-green-800',
  exited: 'bg-red-100 text-red-800',
  stopped: 'bg-red-100 text-red-800',
  missing: 'bg-gray-100 text-gray-600',
  created: 'bg-yellow-100 text-yellow-800',
}

const githubColors: Record<string, string> = {
  online: 'bg-green-100 text-green-800',
  offline: 'bg-gray-100 text-gray-600',
}

export default function StatusBadge({ status, type = 'container' }: StatusBadgeProps) {
  if (!status) return <span className="px-2 py-0.5 text-xs rounded-full bg-gray-100 text-gray-500">unknown</span>
  
  const colors = type === 'github' ? githubColors : containerColors
  const colorClass = colors[status] ?? 'bg-gray-100 text-gray-600'
  
  return (
    <span className={`px-2 py-0.5 text-xs font-medium rounded-full ${colorClass}`}>
      {status}
    </span>
  )
}
