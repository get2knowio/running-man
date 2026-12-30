import { describe, expect, it } from 'vitest'
import { ApiError, classifyResponse, createApiFetch, SignedOutError, SIGNED_OUT_TEXT, UnreachableError } from './client'
import { answerOf, fakeServer, fakeTab } from '../test/connection'

const classified = async (kind: Parameters<typeof answerOf>[0]) => classifyResponse(await answerOf(kind))
const jsonAnswer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function setup() {
  const { tab, connection } = fakeTab()
  const server = fakeServer(tab)
  return { tab, connection, server, apiFetch: createApiFetch({ fetch: server.fetch, connection }) }
}
const failure = async (asked: Promise<unknown>) => asked.then(() => { throw new Error('it answered') }, (problem: unknown) => problem)

describe('what an answer says about the way to the server', () => {
  it('a redirect that was held back is a sign-in proxy sending the browser to sign in', async () => {
    expect(await classified('cross-origin-redirect')).toEqual({ kind: 'signed-out', by: 'proxy' })
  })
  it('so is a redirect that was followed', async () => {
    expect(await classified('followed-redirect')).toEqual({ kind: 'signed-out', by: 'proxy' })
  })
  it('the server’s own 401 names its code; any other 401, and a 403 that is a page, is the proxy’s', async () => {
    expect(await classified('server-401')).toEqual({ kind: 'signed-out', by: 'server' })
    expect(await classified('proxy-401')).toEqual({ kind: 'signed-out', by: 'proxy' })
    // A proxy set to answer the API with 401 may well answer in JSON: it is still the proxy's.
    expect(await classifyResponse(jsonAnswer(401, { error: 'unauthorized' }))).toEqual({ kind: 'signed-out', by: 'proxy' })
    expect(await classified('proxy-403')).toEqual({ kind: 'signed-out', by: 'proxy' })
  })
  it('a gateway that cannot reach the server is not a sign-in matter', async () => {
    for (const status of [502, 503, 504]) expect(await classifyResponse(new Response('<html>', { status }))).toEqual({ kind: 'unreachable' })
  })
  it('anything else is the server’s answer, good or bad', async () => {
    expect(await classified('ok')).toEqual({ kind: 'answered' })
    expect(await classified('server-500')).toEqual({ kind: 'answered' })
    expect(await classifyResponse(new Response(JSON.stringify({ error: 'forbidden' }), { status: 403, headers: { 'Content-Type': 'application/json' } }))).toEqual({ kind: 'answered' })
    expect(await classifyResponse(new Response(null, { status: 204 }))).toEqual({ kind: 'answered' })
  })
})

describe('a request', () => {
  it('holds redirects back, sends the cookie, and says it wants JSON', async () => {
    const { apiFetch, server } = setup()
    expect(await apiFetch('/api/state')).toEqual({ fine: true })
    expect(server.asked[0]!.init).toMatchObject({ redirect: 'manual', credentials: 'include', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json' } })
  })

  it.each(['cross-origin-redirect', 'followed-redirect', 'page', 'proxy-401', 'proxy-403'] as const)('%s: signed out at the proxy, and the page is loaded again', async (kind) => {
    const { apiFetch, server, connection, tab } = setup()
    server.answer = kind
    const problem = await failure(apiFetch('/api/activity?window=1h'))
    expect(problem).toBeInstanceOf(SignedOutError)
    expect((problem as Error).message).toBe(SIGNED_OUT_TEXT)
    expect(connection.view()).toMatchObject({ status: 'signed-out', by: 'proxy' })
    expect(tab.went).toEqual(['reload'])
  })

  it('the server’s own 401: signed out, and on to the server’s sign-in page, as before', async () => {
    const { apiFetch, server, connection, tab } = setup()
    server.answer = 'server-401'
    expect(await failure(apiFetch('/api/state'))).toBeInstanceOf(SignedOutError)
    expect(connection.view()).toMatchObject({ status: 'signed-out', by: 'server' })
    expect(tab.went).toEqual(['/login'])
  })

  it('once signed out, nothing more is sent', async () => {
    const { apiFetch, server } = setup()
    server.answer = 'cross-origin-redirect'
    await failure(apiFetch('/api/state'))
    server.answer = 'ok'
    expect(await failure(apiFetch('/api/state'))).toBeInstanceOf(SignedOutError)
    expect(await failure(apiFetch('/api/hosts/h/capacity', { method: 'PUT', body: '{}' }))).toBeInstanceOf(SignedOutError)
    expect(server.asked).toHaveLength(1)
  })

  it.each(['down', 'bad-gateway'] as const)('%s: the server is not reached, which is not signed out', async (kind) => {
    const { apiFetch, server, connection, tab } = setup()
    server.answer = kind
    const problem = await failure(apiFetch('/api/state'))
    expect(problem).toBeInstanceOf(UnreachableError)
    expect((problem as Error).message).toBe('Not reaching the server.')
    expect(connection.status()).toBe('unreachable')
    expect(tab.went).toEqual([])
    server.answer = 'ok'
    await apiFetch('/api/state')
    expect(connection.status()).toBe('live')
  })

  it('an error of the server’s own is an error as before, and the server was reached', async () => {
    const { apiFetch, server, connection } = setup()
    server.answer = 'server-500'
    const problem = await failure(apiFetch('/api/state'))
    expect(problem).toBeInstanceOf(ApiError)
    expect(problem).toMatchObject({ status: 500, code: 'internal', message: 'It broke.' })
    expect(connection.status()).toBe('live')
    expect(connection.view().lastGoodAt).not.toBeNull()
  })

  it('an answer with nothing in it is no page', async () => {
    const { tab, connection } = fakeTab()
    const apiFetch = createApiFetch({ fetch: async () => new Response(null, { status: 202 }), connection })
    expect(await apiFetch('/api/cloud/refresh', { method: 'POST' })).toBeUndefined()
    expect(connection.status()).toBe('live')
    // A change that went through: what was typed before it is saved.
    expect(tab.saves).toBe(1)
  })

  it('a read that went through saves nothing', async () => {
    const { apiFetch, tab } = setup()
    await apiFetch('/api/state')
    expect(tab.saves).toBe(0)
  })

  it('a request that was called off is neither', async () => {
    const { connection } = fakeTab()
    const apiFetch = createApiFetch({ fetch: async () => { throw new DOMException('Aborted', 'AbortError') }, connection })
    expect(await failure(apiFetch('/api/state'))).toMatchObject({ name: 'AbortError' })
    expect(connection.status()).toBe('live')
  })
})
