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
    <>
      <button className="log-backdrop" onClick={onClose} aria-label="Close logs" />
      <aside className="log-drawer" aria-label={`Runner ${slot} logs`}>
      <div className="log-head">
        <h2>runner-{String(slot).padStart(2, '0')} / live output</h2>
        <button onClick={onClose} className="icon-button" aria-label="Close logs">&times;</button>
      </div>
      <div className="log-content" aria-live="polite">
        {error && <p className="text-red-400">{error}</p>}
        {lines.length === 0 && !error && <p className="log-muted">Waiting for output…</p>}
        {lines.map((l, i) => (
          <div key={i} className={l.stream === 'stderr' ? 'text-red-300' : 'text-gray-100'}>
            {l.line}
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
      </aside>
    </>
  )
}
