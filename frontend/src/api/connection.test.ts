import { afterEach, describe, expect, it } from 'vitest'
import { backoffMs, BACKOFF_CAP_MS, RELOAD_GUARD_MS, RELOAD_KEY, watchInput, type Waiter } from './connection'
import { fakeTab, settle } from '../test/connection'

/** A poller that has a question waiting. Put, the question does what `answer` says; `false` from it: it got no answer and waits again. */
function waiter(answer: () => boolean | void) {
  const state = { asked: 0, halted: 0, waiting: true }
  const it: Waiter = {
    waiting: () => state.waiting,
    ask: async () => {
      state.asked += 1
      state.waiting = false
      try { if (answer() === false) state.waiting = true } catch (problem) { state.waiting = true; throw problem }
    },
    halt: () => { state.halted += 1; state.waiting = false },
  }
  return { state, it }
}

describe('the pause before the next try', () => {
  it('doubles from a second to a minute and stays there', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 40].map((failures) => backoffMs(failures, 1))).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000, 60000])
  })
  it('is between half of that and all of it, by chance', () => {
    expect(backoffMs(1, 0)).toBe(500)
    expect(backoffMs(4, 0.5)).toBe(6000)
    expect(backoffMs(20, 0)).toBe(BACKOFF_CAP_MS / 2)
  })
})

describe('not reaching the server', () => {
  it('one poller is tried for all of them, after 1, 2, 4 … 60 seconds, until the server answers', async () => {
    const { tab, connection } = fakeTab()
    const first = waiter(() => { connection.unreachable(); return false })
    const second = waiter(() => { connection.unreachable(); return false })
    connection.register(first.it)
    connection.register(second.it)
    const started = tab.now()
    connection.unreachable()
    expect(connection.status()).toBe('unreachable')
    const triedAt: number[] = []
    for (let second_ = 1; second_ <= 300; second_++) {
      const before = first.state.asked
      tab.advance(1000)
      await settle()
      if (first.state.asked > before) triedAt.push((tab.now() - started) / 1000)
    }
    expect(triedAt).toEqual([1, 3, 7, 15, 31, 63, 123, 183, 243])
    expect(second.state.asked).toBe(0)
  })

  it('with jitter the tries fall between half the pause and all of it', async () => {
    const { tab, connection } = fakeTab()
    tab.random = 0
    const one = waiter(() => { connection.unreachable(); return false })
    connection.register(one.it)
    connection.unreachable()
    expect(tab.pending()).toEqual([500])
    tab.advance(500)
    await settle()
    expect(tab.pending()).toEqual([1000])
  })

  it('requests that fail together are one failure', () => {
    const { tab, connection } = fakeTab()
    connection.unreachable()
    connection.unreachable()
    connection.unreachable()
    expect(tab.pending()).toEqual([1000])
  })

  it('an answer makes it live again, wakes every poller that was waiting, and the pauses start over', async () => {
    const { tab, connection } = fakeTab()
    let down = true
    const first = waiter(() => { if (!down) return connection.good(); connection.unreachable(); return false })
    const second = waiter(() => connection.good())
    connection.register(first.it)
    connection.register(second.it)
    connection.unreachable()
    tab.advance(1000)
    await settle()
    tab.advance(2000)
    await settle()
    expect(tab.pending()).toEqual([4000])
    down = false
    tab.advance(4000)
    await settle()
    expect(connection.status()).toBe('live')
    expect(connection.view().lastGoodAt).toBe(tab.now())
    expect(second.state.asked).toBe(1)
    expect(tab.pending()).toEqual([])
    // The next time it is lost the first pause is a second again.
    connection.unreachable()
    expect(tab.pending()).toEqual([1000])
  })

  it('is tried at once when the browser comes back online', async () => {
    const { tab, connection } = fakeTab()
    const one = waiter(() => connection.good())
    connection.register(one.it)
    connection.unreachable()
    tab.comeOnline()
    await settle()
    expect(one.state.asked).toBe(1)
    expect(connection.status()).toBe('live')
  })

  it('a tab nobody is looking at does not try at all, and tries at once when it is looked at', async () => {
    const { tab, connection } = fakeTab()
    const one = waiter(() => { connection.unreachable(); return false })
    connection.register(one.it)
    tab.look(false)
    connection.unreachable()
    expect(tab.pending()).toEqual([])
    tab.advance(3_600_000)
    tab.comeOnline()
    await settle()
    expect(one.state.asked).toBe(0)
    tab.look(true)
    await settle()
    expect(one.state.asked).toBe(1)
  })

  it('a tab that is hidden while it waits stops waiting', () => {
    const { tab, connection } = fakeTab()
    connection.unreachable()
    expect(tab.pending()).toEqual([1000])
    tab.look(false)
    expect(tab.pending()).toEqual([])
  })

  it('a poller that fails without a request having said so still lengthens the pause', async () => {
    const { tab, connection } = fakeTab()
    const one = waiter(() => { throw new Error('something else') })
    connection.register(one.it)
    connection.unreachable()
    tab.advance(1000)
    await settle()
    expect(tab.pending()).toEqual([2000])
  })
})

describe('signed out', () => {
  it('every poller is stopped at once and the page is loaded again, once', () => {
    const { tab, connection } = fakeTab()
    const pollers = [waiter(() => {}), waiter(() => {}), waiter(() => {})]
    for (const poller of pollers) connection.register(poller.it)
    connection.signedOut('proxy')
    expect(pollers.map((poller) => poller.state.halted)).toEqual([1, 1, 1])
    expect(tab.went).toEqual(['reload'])
    expect(tab.kept.get(RELOAD_KEY)).toBe(String(tab.now()))
    // Said again by every request that was on its way: nothing more happens.
    connection.signedOut('proxy')
    connection.signedOut('server')
    tab.look(false)
    tab.look(true)
    tab.comeOnline()
    tab.advance(3_600_000)
    expect(tab.went).toEqual(['reload'])
    expect(tab.pending()).toEqual([])
    expect(pollers.map((poller) => poller.state.asked)).toEqual([0, 0, 0])
  })

  it('a page that comes back from its reload still signed out stays stopped and says so: no second reload', () => {
    const before = fakeTab()
    before.connection.signedOut('proxy')
    expect(before.tab.went).toEqual(['reload'])
    // The page again, in the same tab: what sessionStorage kept is still there.
    const after = fakeTab(before.tab.kept, before.tab.now() + 3_000)
    const poller = waiter(() => {})
    after.connection.register(poller.it)
    after.connection.signedOut('proxy')
    expect(after.tab.went).toEqual([])
    expect(after.connection.view()).toMatchObject({ status: 'signed-out', held: 'tried' })
    expect(poller.state.halted).toBe(1)
    after.tab.look(false)
    after.tab.look(true)
    after.tab.advance(24 * 3_600_000)
    expect(after.tab.went).toEqual([])
    expect(after.tab.pending()).toEqual([])
  })

  it('the button loads the page again whatever was tried before', () => {
    const before = fakeTab()
    before.connection.signedOut('proxy')
    const after = fakeTab(before.tab.kept, before.tab.now() + 3_000)
    after.connection.signedOut('proxy')
    after.connection.signIn()
    after.connection.signIn()
    expect(after.tab.went).toEqual(['reload'])
  })

  it('the next time the sign-in lapses, an hour on, is another occurrence and gets its one reload', () => {
    const before = fakeTab()
    before.connection.signedOut('proxy')
    const later = fakeTab(before.tab.kept, before.tab.now() + RELOAD_GUARD_MS)
    later.connection.signedOut('proxy')
    expect(later.tab.went).toEqual(['reload'])
    const sooner = fakeTab(before.tab.kept, later.tab.now() + RELOAD_GUARD_MS - 1)
    sooner.connection.signedOut('proxy')
    expect(sooner.tab.went).toEqual([])
  })

  it('a tab nobody is looking at stops, and loads itself again only when it is looked at', () => {
    const { tab, connection } = fakeTab()
    const poller = waiter(() => {})
    connection.register(poller.it)
    tab.look(false)
    connection.signedOut('proxy')
    expect(poller.state.halted).toBe(1)
    expect(connection.view().held).toBe('hidden')
    tab.advance(12 * 3_600_000)
    expect(tab.went).toEqual([])
    tab.look(true)
    expect(tab.went).toEqual(['reload'])
    tab.look(false)
    tab.look(true)
    expect(tab.went).toEqual(['reload'])
  })

  it('a page with input that is not saved is never loaded again by itself', () => {
    const { tab, connection } = fakeTab()
    tab.unsaved = true
    connection.signedOut('proxy')
    expect(connection.view()).toMatchObject({ status: 'signed-out', held: 'input' })
    tab.look(false)
    tab.look(true)
    tab.advance(3_600_000)
    expect(tab.went).toEqual([])
    expect(tab.kept.has(RELOAD_KEY)).toBe(false)
    // The operator decides.
    connection.signIn()
    expect(tab.went).toEqual(['reload'])
  })

  it('a hidden tab that was typed in before it is looked at is not loaded again either', () => {
    const { tab, connection } = fakeTab()
    tab.look(false)
    connection.signedOut('proxy')
    tab.unsaved = true
    tab.look(true)
    expect(tab.went).toEqual([])
    expect(connection.view().held).toBe('input')
  })

  it('a browser that keeps nothing for the page could not stop a second reload, so there is no first', () => {
    const { tab, connection } = fakeTab()
    tab.storage = null
    connection.signedOut('proxy')
    expect(tab.went).toEqual([])
    expect(connection.view().held).toBe('storage')
    const refusing = fakeTab()
    refusing.tab.storage = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError') } }
    refusing.connection.signedOut('proxy')
    expect(refusing.tab.went).toEqual([])
  })

  it('the server’s own refusal leads to the server’s sign-in page, under the same rules', () => {
    const { tab, connection } = fakeTab()
    connection.signedOut('server')
    expect(tab.went).toEqual(['/login'])
  })

  it('wins over not reaching the server: nothing is tried again', async () => {
    const { tab, connection } = fakeTab()
    const one = waiter(() => {})
    connection.register(one.it)
    connection.unreachable()
    connection.signedOut('proxy')
    connection.unreachable()
    connection.good()
    tab.advance(3_600_000)
    await settle()
    expect(one.state.asked).toBe(0)
    expect(connection.status()).toBe('signed-out')
    expect(tab.pending()).toEqual([])
  })

  it('a poller that starts after it is stopped before it asks', () => {
    const { connection } = fakeTab()
    connection.signedOut('proxy')
    const late = waiter(() => {})
    connection.register(late.it)
    expect(late.state.halted).toBe(1)
  })
})

describe('input that is not saved', () => {
  afterEach(() => { document.body.innerHTML = '' })
  const type = (field: Element) => field.dispatchEvent(new Event('input', { bubbles: true }))

  it('is a field of a form that was typed in, until a change goes through or the field is gone', () => {
    document.body.innerHTML = '<form><input id="name"></form><select id="scope"></select><input id="filter">'
    const input = watchInput(document)
    expect(input.unsaved()).toBe(false)
    // A filter outside a form takes effect as it is changed.
    type(document.getElementById('scope')!)
    type(document.getElementById('filter')!)
    expect(input.unsaved()).toBe(false)
    type(document.getElementById('name')!)
    expect(input.unsaved()).toBe(true)
    input.saved()
    expect(input.unsaved()).toBe(false)
    type(document.getElementById('name')!)
    document.querySelector('form')!.remove()
    expect(input.unsaved()).toBe(false)
  })

  it('is an open dialog, typed in or not', () => {
    const input = watchInput(document)
    document.body.innerHTML = '<div role="dialog" aria-modal="true"><button>Revoke</button></div>'
    expect(input.unsaved()).toBe(true)
    document.body.innerHTML = ''
    expect(input.unsaved()).toBe(false)
  })
})
