import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import type { Snapshot } from '../../../shared/snapshot'
import { createApiFetch } from '../api/client'
import { AppStateProvider } from './AppStateContext'
import { useAppState } from './appStateStore'
import { fakeServer, fakeTab } from '../test/connection'
import { installFakeEventSource, instances } from '../test/fakeEventSource'
import { snapshot } from '../test/fixtures'

beforeEach(() => { installFakeEventSource() })
afterEach(cleanup)

function Shown() {
  const { snapshot: current, connectionError } = useAppState()
  return <><output data-testid="operator">{current?.operator ?? 'nothing'}</output><output data-testid="trouble">{connectionError ?? ''}</output></>
}

async function open() {
  const { tab, connection } = fakeTab()
  const server = fakeServer(tab)
  const apiFetch = createApiFetch({ fetch: server.fetch, connection })
  render(<AppStateProvider connection={connection} timers={tab.pollTimers} load={() => apiFetch<Snapshot>('/api/state')}><Shown /></AppStateProvider>)
  await act(async () => {})
  const pass = async (ms: number, step = 1_000) => { for (let gone = 0; gone < ms; gone += step) await act(async () => { tab.advance(step) }) }
  return { tab, connection, server, pass }
}
const streams = () => instances.length
const live = () => instances.filter((source) => source.readyState !== source.CLOSED)

describe('the state stream', () => {
  it('is opened once the plain question has been answered, and shows what it brings', async () => {
    const { server } = await open()
    expect(server.asked.map((request) => request.path)).toEqual(['/api/state'])
    expect(streams()).toBe(1)
    act(() => instances[0]!.emit('snapshot', snapshot({ operator: 'alice' })))
    expect(screen.getByTestId('operator')).toHaveTextContent('alice')
  })

  it('that fails is closed, so that the browser does not open it again by itself, and is asked for again five seconds on', async () => {
    const { server, pass } = await open()
    act(() => instances[0]!.emitError())
    expect(instances[0]!.closeCalls).toBe(1)
    expect(screen.getByTestId('trouble')).toHaveTextContent('Lost connection to the server. Reconnecting…')
    await pass(4_000)
    expect(streams()).toBe(1)
    await pass(1_000)
    expect(server.asked).toHaveLength(2)
    expect(streams()).toBe(2)
    act(() => instances[1]!.emit('snapshot', snapshot()))
    expect(screen.getByTestId('trouble')).toHaveTextContent('')
  })

  it('that keeps failing while the server answers is asked for less and less often', async () => {
    const { server, pass } = await open()
    server.asked.length = 0
    // A proxy that lets requests through and no stream: each one ends as it opens.
    for (let second = 0; second < 600; second++) {
      for (const source of live()) act(() => source.emitError())
      await pass(1_000)
    }
    // Every five seconds would be 120; after the first few it is every forty.
    expect(server.asked.length).toBeLessThanOrEqual(20)
  })

  it('that held and then ended is opened again without a word', async () => {
    const { tab, pass } = await open()
    act(() => instances[0]!.emit('snapshot', snapshot()))
    tab.advance(31_000)
    act(() => instances[0]!.emitError())
    expect(screen.getByTestId('trouble')).toHaveTextContent('')
    await pass(5_000)
    expect(streams()).toBe(2)
  })

  it('signed out at the proxy: the question is turned away, no stream is opened, and nothing is asked again', async () => {
    const { tab, server, connection, pass } = await open()
    act(() => instances[0]!.emit('snapshot', snapshot()))
    server.answer = 'cross-origin-redirect'
    server.asked.length = 0
    act(() => instances[0]!.emitError())
    await pass(5_000)
    expect(server.asked.map((request) => request.path)).toEqual(['/api/state'])
    expect(connection.status()).toBe('signed-out')
    expect(tab.went).toEqual(['reload'])
    await pass(3_600_000, 60_000)
    expect(server.asked).toHaveLength(1)
    expect(streams()).toBe(1)
    expect(tab.pending()).toEqual([])
  })

  it('an open stream is closed when another request finds the operator signed out', async () => {
    const { connection } = await open()
    expect(live()).toHaveLength(1)
    act(() => connection.signedOut('proxy'))
    expect(live()).toHaveLength(0)
  })

  it('the server not reached: no stream is opened until the plain question is answered', async () => {
    const { server, connection, pass } = await open()
    server.answer = 'down'
    act(() => instances[0]!.emitError())
    await pass(120_000)
    expect(connection.status()).toBe('unreachable')
    expect(streams()).toBe(1)
    // The page says it once (`ConnectionNotice`): the stream does not say it a second time.
    expect(screen.getByTestId('trouble')).toHaveTextContent('')
    server.answer = 'ok'
    await pass(60_000)
    expect(connection.status()).toBe('live')
    expect(streams()).toBe(2)
  })

  it('a ping or a snapshot is the server answering', async () => {
    const { tab, connection } = await open()
    tab.advance(20_000)
    act(() => instances[0]!.emit('ping', ''))
    expect(connection.view().lastGoodAt).toBe(tab.now())
  })
})
