import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { PoolStatusProvider } from './PoolStatusContext'
import { usePoolStatusStream, type PoolStatus } from './poolStatusStore'
import { FakeEventSource, installFakeEventSource, instances } from '../test/fakeEventSource'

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

function Consumer({ poolId }: { poolId: string }) {
  const { entries, connectionError } = usePoolStatusStream()
  const entry = entries.get(poolId)
  return (
    <div>
      <span data-testid="conn-error">{connectionError ?? ''}</span>
      <span data-testid={`status-${poolId}`}>{entry ? JSON.stringify(entry.status) : ''}</span>
    </div>
  )
}

beforeEach(() => {
  installFakeEventSource()
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('PoolStatusProvider', () => {
  it('keeps status events isolated per pool_id in the shared map', () => {
    render(
      <PoolStatusProvider>
        <Consumer poolId="pool-a" />
        <Consumer poolId="pool-b" />
      </PoolStatusProvider>
    )
    const es = instances[0]

    act(() => es.emit('status', makeStatus('pool-a', { pool_name: 'Pool A' })))

    expect(screen.getByTestId('status-pool-a').textContent).toContain('Pool A')
    expect(screen.getByTestId('status-pool-b').textContent).toBe('')

    const poolAAfterFirstFrame = screen.getByTestId('status-pool-a').textContent

    act(() => es.emit('status', makeStatus('pool-b', { pool_name: 'Pool B' })))

    // pool-b now has an entry, but pool-a's entry must be untouched by pool-b's frame.
    expect(screen.getByTestId('status-pool-b').textContent).toContain('Pool B')
    expect(screen.getByTestId('status-pool-a').textContent).toBe(poolAAfterFirstFrame)
  })

  it('does not set a connection error or schedule a reconnect when onerror fires while still open', () => {
    render(
      <PoolStatusProvider>
        <Consumer poolId="pool-a" />
      </PoolStatusProvider>
    )
    const es = instances[0]
    es.readyState = FakeEventSource.OPEN

    // Regression guard: a server-sent `status` payload carrying a pool-scoped
    // `error` field must never reach here as an `onerror` call, but even if
    // something spuriously fires onerror without the connection actually
    // closing, it must be a no-op.
    act(() => es.emitError())

    expect(screen.getByTestId('conn-error').textContent).toBe('')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('sets a connection error and schedules exactly one reconnect timer when genuinely closed', () => {
    render(
      <PoolStatusProvider>
        <Consumer poolId="pool-a" />
      </PoolStatusProvider>
    )
    const es = instances[0]
    es.readyState = FakeEventSource.CLOSED

    act(() => es.emitError())

    expect(screen.getByTestId('conn-error').textContent).toMatch(/reconnect/i)
    expect(vi.getTimerCount()).toBe(1)

    // A later re-render (e.g. a status frame racing the close) must not pile
    // up additional reconnect timers.
    act(() => es.emit('status', makeStatus('pool-a')))
    expect(vi.getTimerCount()).toBe(1)
  })

  it('closes the EventSource and clears the pending reconnect timer on unmount', () => {
    const { unmount } = render(
      <PoolStatusProvider>
        <Consumer poolId="pool-a" />
      </PoolStatusProvider>
    )
    const es = instances[0]
    es.readyState = FakeEventSource.CLOSED

    act(() => es.emitError())
    expect(vi.getTimerCount()).toBe(1)

    unmount()

    expect(es.closeCalls).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
