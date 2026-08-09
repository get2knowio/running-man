interface StatusBadgeProps {
  status: string | null
  type?: 'container' | 'github'
}

const containerColors: Record<string, string> = {
  running: 'status-success',
  exited: 'status-danger',
  stopped: 'status-danger',
  missing: 'status-muted',
  created: 'status-warning',
}

const githubColors: Record<string, string> = {
  online: 'status-success',
  offline: 'status-muted',
}

export default function StatusBadge({ status, type = 'container' }: StatusBadgeProps) {
  if (!status) return <span className="status status-muted">unknown</span>
  
  const colors = type === 'github' ? githubColors : containerColors
  const colorClass = colors[status] ?? 'status-muted'
  
  return (
    <span className={`status ${colorClass}`}>
      {status}
    </span>
  )
}
