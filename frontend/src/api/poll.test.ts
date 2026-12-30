import { describe, expect, it } from 'vitest'
import { createApiFetch } from './client'
import { startPolling, type Turn } from './poll'
import { fakeServer, fakeTab, settle } from '../test/connection'

const HOUR = 3_600_000

/** A dashboard's worth of pollers over one connection: the state stream, the activity panel, and a page's one read. */
function dashboard() {
  const { tab, connection } = fakeTab()
  const server = fakeServer(tab)
  const apiFetch = createApiFetch({ fetch: server.fetch, connection })
  const turns: Record<string, Turn[]> = { stream: [], activity: [], spend: [] }
  const common = { connection, timers: tab.pollTimers }
  const stop = [
    // Held open like the event stream: asked again five seconds after it ends, hidden or not.
    startPolling({ ...common, everyMs: 5_000, whileHidden: true, ask: (turn) => { turns.stream!.push(turn); return apiFetch('/api/state') } }),
    startPolling({ ...common, everyMs: 15_000, ask: (turn) => { turns.activity!.push(turn); return apiFetch('/api/activity?window=1h') } }),
    startPolling({ ...common, ask: (turn) => { turns.spend!.push(turn); return apiFetch('/api/cloud/spend') } }),
  ]
  const paths = () => server.asked.map((request) => request.path)
  const pass = async (ms: number, step = 1_000) => { for (let gone = 0; gone < ms; gone += step) { tab.advance(step); await settle() } }
  return { tab, connection, server, turns, stop, paths, pass }
}

describe('a poller', () => {
  it('asks when it starts and again every interval; a read with no interval is asked once', async () => {
    const { server, pass, paths } = dashboard()
    await settle()
    expect(paths()).toEqual(['/api/state', '/api/activity?window=1h', '/api/cloud/spend'])
    server.asked.length = 0
    await pass(60_000)
    expect(paths().filter((path) => path.startsWith('/api/activity'))).toHaveLength(4)
    expect(paths().filter((path) => path === '/api/cloud/spend')).toHaveLength(0)
  })

  it('does not ask again while a question is unanswered', async () => {
    const { tab, connection } = fakeTab()
    let asked = 0
    const answers: Array<() => void> = []
    startPolling({ connection, timers: tab.pollTimers, everyMs: 1_000, ask: () => { asked += 1; return new Promise<void>((resolve) => answers.push(resolve)) } })
    await settle()
    tab.advance(10_000)
    await settle()
    expect(asked).toBe(1)
    answers[0]!()
    await settle()
    tab.advance(1_000)
    await settle()
    expect(asked).toBe(2)
  })

  it('whose own question keeps failing while the server answers lets one turn pass, then three, then seven; and asks as before once it is answered', async () => {
    const { tab, connection } = fakeTab()
    let fail = false
    let asked = 0
    startPolling({ connection, timers: tab.pollTimers, everyMs: 15_000, ask: async () => { asked += 1; if (fail) throw new Error('500') } })
    await settle()
    fail = true
    const askedAt: number[] = []
    for (let turn = 1; turn <= 32; turn++) {
      const before = asked
      tab.advance(15_000)
      await settle()
      if (asked > before) askedAt.push(turn)
    }
    expect(askedAt).toEqual([1, 2, 4, 8, 16, 24, 32])
    fail = false
    for (let turn = 0; turn < 8; turn++) { tab.advance(15_000); await settle() }
    const resumed = asked
    for (let turn = 0; turn < 3; turn++) { tab.advance(15_000); await settle() }
    expect(asked - resumed).toBe(3)
  })

  it('with no interval does not ask again when the server answered with an error', async () => {
    const { tab, connection } = fakeTab()
    const server = fakeServer(tab)
    server.answer = 'server-500'
    const apiFetch = createApiFetch({ fetch: server.fetch, connection })
    startPolling({ connection, timers: tab.pollTimers, ask: () => apiFetch('/api/runners/1') })
    await settle()
    tab.advance(HOUR)
    await settle()
    expect(server.asked).toHaveLength(1)
    expect(tab.pending()).toEqual([])
  })

  it('stopped, asks nothing more and leaves no timer', async () => {
    const { tab, server, stop, pass } = dashboard()
    await settle()
    for (const each of stop) each()
    server.asked.length = 0
    await pass(HOUR, 60_000)
    expect(server.asked).toEqual([])
    expect(tab.pending()).toEqual([])
  })
})

describe('signed out at the proxy', () => {
  it('the first poller to be turned away stops all of them at once: one request, one reload, and nothing in the hour after', async () => {
    const { tab, connection, server, turns, pass, paths } = dashboard()
    await settle()
    server.asked.length = 0
    server.answer = 'cross-origin-redirect'
    // The stream's turn comes first, five seconds on.
    await pass(5_000)
    expect(paths()).toEqual(['/api/state'])
    expect(connection.status()).toBe('signed-out')
    expect(tab.went).toEqual(['reload'])
    expect(turns.activity![0]!.signal.aborted).toBe(true)
    expect(tab.pending()).toEqual([])
    await pass(HOUR, 60_000)
    tab.look(false)
    tab.look(true)
    tab.comeOnline()
    await settle()
    expect(paths()).toEqual(['/api/state'])
    expect(tab.went).toEqual(['reload'])
  })

  it('a page that loads signed out asks once for each part that starts with it, and then nothing', async () => {
    const before = fakeTab()
    before.connection.signedOut('proxy')
    // The reload landed back on the page, still signed out.
    const { tab, connection } = fakeTab(before.tab.kept, before.tab.now() + 2_000)
    const server = fakeServer(tab)
    server.answer = 'page'
    const apiFetch = createApiFetch({ fetch: server.fetch, connection })
    for (const path of ['/api/state', '/api/activity?window=1h', '/api/cloud'])
      startPolling({ connection, timers: tab.pollTimers, everyMs: 15_000, ask: () => apiFetch(path) })
    await settle()
    expect(server.asked.length).toBeLessThanOrEqual(3)
    const asked = server.asked.length
    for (let minute = 0; minute < 120; minute++) { tab.advance(60_000); await settle() }
    expect(server.asked).toHaveLength(asked)
    expect(tab.went).toEqual([])
    expect(connection.view()).toMatchObject({ status: 'signed-out', held: 'tried' })
    expect(tab.pending()).toEqual([])
  })

  it('a poller started after that asks nothing', async () => {
    const { tab, connection } = fakeTab()
    connection.signedOut('proxy')
    let asked = 0
    startPolling({ connection, timers: tab.pollTimers, everyMs: 1_000, ask: async () => { asked += 1 } })
    await settle()
    tab.advance(HOUR)
    expect(asked).toBe(0)
    expect(tab.pending()).toEqual([])
  })
})

describe('the server not reached', () => {
  it.each(['down', 'bad-gateway'] as const)('%s: every poller waits and one request is made per pause, 1, 2, 4 … 60 seconds apart', async (kind) => {
    const { tab, connection, server, pass } = dashboard()
    await settle()
    server.answer = kind
    await pass(5_000)
    expect(connection.status()).toBe('unreachable')
    const lost = tab.now()
    server.asked.length = 0
    await pass(5 * 60_000)
    expect(server.asked.map((request) => (request.at - lost) / 1000)).toEqual([1, 3, 7, 15, 31, 63, 123, 183, 243])
    expect(tab.went).toEqual([])
    // At the cap that is sixty an hour, and with jitter between sixty and a hundred and twenty.
    server.asked.length = 0
    await pass(HOUR)
    expect(server.asked).toHaveLength(60)
    tab.random = 0
    server.asked.length = 0
    await pass(HOUR)
    expect(server.asked.length).toBeGreaterThan(110)
    expect(server.asked.length).toBeLessThanOrEqual(120)
  })

  it('back again: every poller asks at once, the pauses start over, and the interval is as before', async () => {
    const { tab, connection, server, pass, paths } = dashboard()
    await settle()
    server.answer = 'down'
    await pass(120_000)
    server.asked.length = 0
    server.answer = 'ok'
    await pass(60_000)
    expect(connection.status()).toBe('live')
    // One request found the server, and the other poller that waited followed at once. The read that had been
    // answered before the server went is not asked again.
    expect(new Set(paths().slice(0, 2))).toEqual(new Set(['/api/state', '/api/activity?window=1h']))
    expect(server.asked[1]!.at).toBe(server.asked[0]!.at)
    expect(paths()).not.toContain('/api/cloud/spend')
    server.asked.length = 0
    await pass(60_000)
    expect(paths().filter((path) => path.startsWith('/api/activity'))).toHaveLength(4)
    expect(paths().filter((path) => path === '/api/cloud/spend')).toHaveLength(0)
    server.answer = 'down'
    while (connection.status() === 'live') await pass(1_000)
    const lost = tab.now()
    server.asked.length = 0
    await pass(8_000)
    expect(server.asked.map((request) => (request.at - lost) / 1000)).toEqual([1, 3, 7])
    expect(tab.went).toEqual([])
  })

  it('is tried at once when the browser comes back online', async () => {
    const { tab, connection, server, pass } = dashboard()
    await settle()
    server.answer = 'down'
    await pass(200_000)
    server.asked.length = 0
    server.answer = 'ok'
    tab.comeOnline()
    await settle()
    expect(server.asked.length).toBeGreaterThanOrEqual(1)
    expect(connection.status()).toBe('live')
  })
})

describe('a tab nobody is looking at', () => {
  it('healthy: a poller that asks stops asking, and starts over when the tab is looked at', async () => {
    const { tab, server, turns, pass, paths } = dashboard()
    await settle()
    tab.look(false)
    server.asked.length = 0
    await pass(HOUR, 5_000)
    // The stream is held open and asks nothing while it holds; here each "stream" answers at once, so only it is seen.
    expect(paths().filter((path) => path !== '/api/state')).toEqual([])
    const before = turns.activity!.length
    tab.look(true)
    await settle()
    expect(turns.activity!).toHaveLength(before + 1)
    expect(turns.activity!.at(-1)!.first).toBe(true)
    expect(turns.activity![0]!.signal.aborted).toBe(true)
  })

  it('server down: asks nothing at all, and asks at once when it is looked at', async () => {
    const { tab, connection, server, pass } = dashboard()
    await settle()
    server.answer = 'down'
    await pass(10_000)
    tab.look(false)
    server.asked.length = 0
    await pass(HOUR, 5_000)
    expect(server.asked).toEqual([])
    server.answer = 'ok'
    tab.look(true)
    await settle()
    expect(connection.status()).toBe('live')
    expect(server.asked.length).toBeGreaterThanOrEqual(2)
  })

  it('signed out: stops, does not reload, and reloads once when it is looked at', async () => {
    const { tab, connection, server, pass } = dashboard()
    await settle()
    tab.look(false)
    server.answer = 'cross-origin-redirect'
    server.asked.length = 0
    await pass(HOUR, 5_000)
    expect(server.asked).toHaveLength(1)
    expect(connection.view()).toMatchObject({ status: 'signed-out', held: 'hidden' })
    expect(tab.went).toEqual([])
    tab.look(true)
    await settle()
    expect(tab.went).toEqual(['reload'])
    expect(server.asked).toHaveLength(1)
  })

  it('a poller started in a hidden tab waits to be looked at', async () => {
    const { tab, connection } = fakeTab()
    tab.look(false)
    let asked = 0
    startPolling({ connection, timers: tab.pollTimers, everyMs: 1_000, ask: async () => { asked += 1 } })
    await settle()
    tab.advance(60_000)
    expect(asked).toBe(0)
    tab.look(true)
    await settle()
    expect(asked).toBe(1)
  })
})
