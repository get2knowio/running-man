import { useState } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { usePoolStatus, POOL_STATUS_STALE_TIMEOUT_MS } from './usePoolStatus'
import { PoolStatusContext, type PoolStatus, type StreamEntry } from '../context/poolStatusStore'

function makeStatus(poolId: string, overrides: Partial<PoolStatus> = {}): PoolStatus {
  return {
    pool_id: poolId,
    pool_name: poolId,
    desired_count: 1,
    runners: [],
    summary: { total: 0, online: 0, offline: 0, busy: 0 },
    docker_host_reachable: true,
    github_reachable: true,
    error: null,
    polled_at: new Date().toISOString(),
    ...overrides,
  }
}

interface Controller {
  setEntries: (entries: Map<string, StreamEntry>) => void
  setConnectionError: (error: string | null) => void
}

let controller: Controller | null = null

function Reporter({ poolId }: { poolId: string }) {
  const { status, error } = usePoolStatus(poolId)
  return <div data-testid="out">{JSON.stringify({ status, error })}</div>
}

/** Stands in for PoolStatusProvider, but lets the test drive `entries` and
 * `connectionError` directly instead of going through a real/fake EventSource. */
function Harness({ poolId }: { poolId: string }) {
  const [entries, setEntries] = useState<Map<string, StreamEntry>>(new Map())
  const [connectionError, setConnectionError] = useState<string | null>(null)
  controller = { setEntries, setConnectionError }
  return (
    <PoolStatusContext.Provider value={{ entries, connectionError }}>
      <Reporter poolId={poolId} />
    </PoolStatusContext.Provider>
  )
}

function readOut(): { status: PoolStatus | null; error: string | null } {
  return JSON.parse(screen.getByTestId('out').textContent ?? 'null')
}

beforeEach(() => {
  controller = null
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('usePoolStatus staleness', () => {
  it('surfaces a stale/error state when no status event arrives within the timeout', () => {
    render(<Harness poolId="pool-a" />)
    expect(readOut().error).toBeNull()

    act(() => {
      vi.advanceTimersByTime(POOL_STATUS_STALE_TIMEOUT_MS)
    })

    expect(readOut().error).toMatch(/stale/i)
  })

  it('resets the staleness timer when a fresh event arrives before the timeout', () => {
    render(<Harness poolId="pool-a" />)

    act(() => {
      vi.advanceTimersByTime(POOL_STATUS_STALE_TIMEOUT_MS - 1000)
    })
    expect(readOut().error).toBeNull()

    act(() => {
      controller!.setEntries(
        new Map([['pool-a', { status: makeStatus('pool-a'), lastEventAt: Date.now() }]])
      )
    })

    // Almost the full timeout again, but the fresh event should have reset the clock.
    act(() => {
      vi.advanceTimersByTime(POOL_STATUS_STALE_TIMEOUT_MS - 1000)
    })
    expect(readOut().error).toBeNull()

    // Now cross the reset timeout boundary.
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(readOut().error).toMatch(/stale/i)
  })

  it('prioritizes a connection-level error over a per-pool stale flag', () => {
    render(<Harness poolId="pool-a" />)

    act(() => {
      vi.advanceTimersByTime(POOL_STATUS_STALE_TIMEOUT_MS)
    })
    expect(readOut().error).toMatch(/stale/i)

    act(() => {
      controller!.setConnectionError('Lost connection to the status stream. Reconnecting…')
    })

    expect(readOut().error).toBe('Lost connection to the status stream. Reconnecting…')
  })
})
