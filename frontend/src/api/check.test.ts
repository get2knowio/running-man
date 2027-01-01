import { afterEach, describe, expect, it } from 'vitest'
import { checkWhileEditing, CHECK_AFTER_MS, CHECK_PATH } from './check'
import { createApiFetch, SignedOutError } from './client'
import { createConnection, watchInput } from './connection'
import { fakeServer, fakeTab, settle } from '../test/connection'

/** A page that asked once when it opened (Settings, Spend, a runner's page), with the check wired as `SignedIn` wires it. */
async function opened() {
  const { tab, env, connection } = fakeTab()
  const server = fakeServer(tab)
  const apiFetch = createApiFetch({ fetch: server.fetch, connection })
  const stop = checkWhileEditing({ connection, ask: () => apiFetch(CHECK_PATH) })
  await apiFetch('/api/cloud/spend')
  const checks = () => server.asked.filter((asked) => asked.path === CHECK_PATH)
  return { tab, env, connection, server, apiFetch, stop, checks }
}

describe('the sign-in is checked while a form is being filled in', () => {
  it('asks nothing on a timer: a page left alone for an hour has made its one request', async () => {
    const page = await opened()
    expect(CHECK_AFTER_MS).toBe(15_000)
    page.tab.advance(3_600_000)
    await settle()
    expect(page.server.asked.map((asked) => asked.path)).toEqual(['/api/cloud/spend'])
    expect(page.tab.pending()).toEqual([])
  })

  it('a lapsed sign-in is said when the form is first typed in, before it is submitted, and what was typed is kept', async () => {
    const page = await opened()
    // The proxy's session ends while the page sits there. The open stream goes on bringing frames.
    page.tab.advance(20 * 60_000)
    page.server.answer = 'cross-origin-redirect'
    page.connection.alive()
    expect(page.connection.status()).toBe('live')
    page.tab.type()
    await settle()
    expect(page.checks()).toHaveLength(1)
    expect(page.connection.view()).toMatchObject({ status: 'signed-out', by: 'proxy', held: 'input' })
    // Not loaded again by itself: the form still holds what was typed.
    expect(page.tab.went).toEqual([])
    // And the save, pressed all the same, asks the proxy nothing more.
    await expect(page.apiFetch('/api/settings', { method: 'PUT' })).rejects.toBeInstanceOf(SignedOutError)
    expect(page.server.asked).toHaveLength(2)
  })

  it('still signed in: one small request, and none again while answers are fresh', async () => {
    const page = await opened()
    page.tab.advance(CHECK_AFTER_MS - 1)
    page.tab.type()
    await settle()
    // The page's own request was answered less than fifteen seconds ago.
    expect(page.checks()).toHaveLength(0)
    page.tab.advance(1)
    page.tab.type()
    page.tab.type()
    page.tab.type()
    await settle()
    expect(page.checks()).toHaveLength(1)
    expect(page.checks()[0]!.init.method ?? 'GET').toBe('GET')
    // A minute of typing, a key every second: one request each fifteen seconds, none between.
    for (let second = 0; second < 60; second++) { page.tab.advance(1_000); page.tab.type(); await settle() }
    expect(page.checks()).toHaveLength(5)
    // The check is not a save: what was typed is still unsaved.
    expect(page.tab.saves).toBe(0)
    expect(page.connection.status()).toBe('live')
  })

  it('a page that asks on its own never makes the check, and the stream alone does not stand in for an answer', async () => {
    const page = await opened()
    for (let turn = 0; turn < 8; turn++) { page.tab.advance(10_000); await page.apiFetch('/api/cloud'); page.tab.type(); await settle() }
    expect(page.checks()).toHaveLength(0)
    // Frames of the open stream for a minute, and no request: the next key asks.
    for (let turn = 0; turn < 6; turn++) { page.tab.advance(10_000); page.connection.alive() }
    page.tab.type()
    await settle()
    expect(page.checks()).toHaveLength(1)
  })

  it('asks nothing before the first answer, while the server is not reached, once signed out, or after the page has gone', async () => {
    const { tab, connection } = fakeTab()
    const server = fakeServer(tab)
    const apiFetch = createApiFetch({ fetch: server.fetch, connection })
    const stop = checkWhileEditing({ connection, ask: () => apiFetch(CHECK_PATH) })
    tab.advance(60_000)
    tab.type()
    await settle()
    expect(server.asked).toEqual([])

    await apiFetch('/api/state')
    tab.advance(60_000)
    connection.unreachable()
    tab.type()
    await settle()
    expect(server.asked.filter((asked) => asked.path === CHECK_PATH)).toEqual([])

    connection.good()
    stop()
    tab.advance(60_000)
    tab.type()
    await settle()
    expect(server.asked.filter((asked) => asked.path === CHECK_PATH)).toEqual([])

    const again = await opened()
    again.connection.signedOut('proxy')
    again.tab.advance(60_000)
    again.tab.type()
    await settle()
    expect(again.checks()).toEqual([])
  })

  it('one check at a time: keys pressed while it is on its way do not ask again', async () => {
    const { tab, connection } = fakeTab()
    let asked = 0
    let answer = () => {}
    connection.good()
    checkWhileEditing({ connection, ask: () => { asked += 1; return new Promise<void>((resolve) => { answer = resolve }) } })
    tab.advance(CHECK_AFTER_MS)
    tab.type()
    tab.advance(CHECK_AFTER_MS)
    tab.type()
    expect(asked).toBe(1)
    answer()
    await settle()
    tab.type()
    expect(asked).toBe(2)
  })
})

describe('in the browser, typing in a form is what asks', () => {
  afterEach(() => { document.body.innerHTML = '' })

  it('a field of a form tells the connection it was typed in; a filter outside a form does not', () => {
    document.body.innerHTML = '<form><input id="name"></form><input id="filter">'
    const input = watchInput(document)
    const { env } = fakeTab()
    const connection = createConnection({ ...env, onEdit: input.onEdit })
    let edits = 0
    const stop = connection.onEdit(() => { edits += 1 })
    const type = (id: string) => document.getElementById(id)!.dispatchEvent(new Event('input', { bubbles: true }))
    type('filter')
    expect(edits).toBe(0)
    type('name')
    expect(edits).toBe(1)
    stop()
    type('name')
    expect(edits).toBe(1)
  })
})
