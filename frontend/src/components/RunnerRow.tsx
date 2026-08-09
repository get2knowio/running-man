import StatusBadge from './StatusBadge'
import type { RunnerInstance } from '../hooks/usePoolStatus'

interface RunnerRowProps {
  runner: RunnerInstance
  poolId: string
  onViewLogs: (slot: number) => void
}

export default function RunnerRow({ runner, onViewLogs }: RunnerRowProps) {
  return (
    <tr className="border-t border-gray-100">
      <td className="py-2 px-3 text-sm text-gray-600">#{runner.slot}</td>
      <td className="py-2 px-3 text-sm font-mono text-xs text-gray-700">{runner.container_name}</td>
      <td className="py-2 px-3">
        <StatusBadge status={runner.container_status} type="container" />
      </td>
      <td className="py-2 px-3">
        <StatusBadge status={runner.github_status} type="github" />
        {runner.github_busy && (
          <span className="ml-1 px-2 py-0.5 text-xs rounded-full bg-yellow-100 text-yellow-800">busy</span>
        )}
      </td>
      <td className="py-2 px-3">
        <button
          onClick={() => onViewLogs(runner.slot)}
          className="text-xs text-blue-600 hover:text-blue-800 underline"
        >
          Logs
        </button>
      </td>
    </tr>
  )
}
