import StatusBadge from './StatusBadge'
import type { RunnerInstance } from '../hooks/usePoolStatus'

interface RunnerRowProps {
  runner: RunnerInstance
  onViewLogs: (slot: number) => void
}

export default function RunnerRow({ runner, onViewLogs }: RunnerRowProps) {
  return (
    <tr>
      <td>#{String(runner.slot).padStart(2, '0')}</td>
      <td className="mono">{runner.container_name}</td>
      <td>
        <StatusBadge status={runner.container_status} type="container" />
      </td>
      <td>
        <StatusBadge status={runner.github_status} type="github" />
        {runner.github_busy && (
          <span className="status status-warning ml-1">busy</span>
        )}
      </td>
      <td>
        <button
          onClick={() => onViewLogs(runner.slot)}
          className="table-action"
        >
          View logs
        </button>
      </td>
    </tr>
  )
}
