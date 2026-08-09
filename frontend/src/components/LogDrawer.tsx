import { useEffect, useRef, useState } from 'react'

interface LogLine {
  slot: number
  stream: 'stdout' | 'stderr'
  line: string
}

interface LogDrawerProps {
  poolId: string
  slot: number
  onClose: () => void
}

export default function LogDrawer({ poolId, slot, onClose }: LogDrawerProps) {
  const [lines, setLines] = useState<LogLine[]>([])
  const [error, setError] = useState<string | null>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const esRef = useRef<EventSource | null>(null)

  useEffect(() => {
    const url = `/api/pools/${poolId}/runners/${slot}/logs`
    const es = new EventSource(url, { withCredentials: true })
    esRef.current = es

    es.addEventListener('log', (e) => {
      try {
        const parsed = JSON.parse(e.data) as LogLine
        setLines(prev => [...prev.slice(-500), parsed])
      } catch { /* ignore */ }
    })

    es.addEventListener('error', (e) => {
      if ((e as MessageEvent).data) {
        try {
          setError(JSON.parse((e as MessageEvent).data).error)
        } catch { /* ignore */ }
      }
    })

    return () => { es.close() }
  }, [poolId, slot])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [lines])

  return (
    <div className="fixed inset-y-0 right-0 w-2/3 max-w-3xl bg-gray-900 text-gray-100 shadow-2xl flex flex-col z-50">
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-700">
        <h2 className="text-sm font-semibold">Runner #{slot} Logs</h2>
        <button onClick={onClose} className="text-gray-400 hover:text-white text-xl leading-none">&times;</button>
      </div>
      <div className="flex-1 overflow-y-auto p-4 font-mono text-xs">
        {error && <p className="text-red-400 mb-2">{error}</p>}
        {lines.length === 0 && !error && <p className="text-gray-500">Waiting for logs...</p>}
        {lines.map((l, i) => (
          <div key={i} className={l.stream === 'stderr' ? 'text-red-300' : 'text-gray-100'}>
            {l.line}
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
    </div>
  )
}
