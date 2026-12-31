import { createConnection, type ConnectionEnv } from '../api/connection'
import type { PollTimers } from '../api/poll'

/** A tab's surroundings, held by the test: its clock, its timers, whether it is looked at, what it keeps, where it went. */
export function fakeTab(kept: Map<string, string> = new Map(), startedAt = 1_800_000_000_000) {
  let now = startedAt
  let next = 1
  const timers = new Map<number, { at: number; every: number | null; run: () => void }>()
  const visibility = new Set<() => void>()
  const online = new Set<() => void>()
  const editing = new Set<() => void>()
  const add = (ms: number, every: number | null, run: () => void) => {
    const id = next++
    timers.set(id, { at: now + ms, every, run })
    return () => { timers.delete(id) }
  }
  const tab = {
    hidden: false,
    unsaved: false,
    random: 1,
    /** `null`: the browser keeps nothing for this page. */
    storage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value) } } as Pick<Storage, 'getItem' | 'setItem'> | null,
    kept,
    went: [] as string[],
    saves: 0,
    now: () => now,
    /** Lets time pass, running what falls due in order. */
    advance(ms: number) {
      const until = now + ms
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]
        if (!due) break
        const [id, timer] = due
        now = Math.max(now, timer.at)
        if (timer.every === null) timers.delete(id)
        else timer.at += timer.every
        timer.run()
      }
      now = until
    },
    /** When each pending timer falls due, from now, soonest first. */
    pending: () => [...timers.values()].map((timer) => timer.at - now).sort((a, b) => a - b),
    look(shown: boolean) { tab.hidden = !shown; for (const run of [...visibility]) run() },
    comeOnline() { for (const run of [...online]) run() },
    /** The operator types in a field of a form. */
    type() { tab.unsaved = true; for (const run of [...editing]) run() },
    pollTimers: { every: (ms, run) => add(ms, ms, run) } as PollTimers,
  }
  const env: ConnectionEnv = {
    now: () => now,
    random: () => tab.random,
    after: (ms, run) => add(ms, null, run),
    hidden: () => tab.hidden,
    onVisibility: (run) => { visibility.add(run); return () => { visibility.delete(run) } },
    onOnline: (run) => { online.add(run); return () => { online.delete(run) } },
    storage: () => tab.storage,
    unsaved: () => tab.unsaved,
    saved: () => { tab.saves += 1; tab.unsaved = false },
    onEdit: (run) => { editing.add(run); return () => { editing.delete(run) } },
    navigate: (to) => { tab.went.push(to) },
  }
  return { tab, env, connection: createConnection(env) }
}

/** Lets promises that are already settled run their handlers. */
export const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

type Answer = 'ok' | 'cross-origin-redirect' | 'followed-redirect' | 'page' | 'server-401' | 'proxy-401' | 'proxy-403' | 'down' | 'bad-gateway' | 'server-500'
const page = '<!doctype html><title>Sign in</title>'
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const html = (status: number) => new Response(page, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } })

/** What a browser's `fetch` gave in each case, as measured in Chromium against a sign-in proxy (see the pull request). */
export function answerOf(kind: Answer): Promise<Response> {
  switch (kind) {
    case 'ok': return Promise.resolve(json(200, { fine: true }))
    // `redirect: "manual"`: nothing of the answer can be read but that it was a redirect.
    case 'cross-origin-redirect': return Promise.resolve({ type: 'opaqueredirect', status: 0, ok: false, redirected: false, headers: new Headers(), text: async () => '' } as unknown as Response)
    // A redirect that was followed all the same, to a page on this origin.
    case 'followed-redirect': return Promise.resolve(Object.defineProperty(html(200), 'redirected', { value: true }))
    case 'page': return Promise.resolve(html(200))
    case 'server-401': return Promise.resolve(json(401, { error: 'Unauthorized', code: 'signed_out', loginUrl: '/login' }))
    case 'proxy-401': return Promise.resolve(html(401))
    case 'proxy-403': return Promise.resolve(html(403))
    case 'down': return Promise.reject(new TypeError('Failed to fetch'))
    case 'bad-gateway': return Promise.resolve(html(502))
    case 'server-500': return Promise.resolve(json(500, { error: 'internal', message: 'It broke.' }))
  }
}

/** A server behind a proxy, as `fetch` sees it: `answer` says how it is now, `asked` what was asked and when. */
export function fakeServer(tab: { now(): number }) {
  const server = {
    answer: 'ok' as Answer,
    asked: [] as Array<{ path: string; at: number; init: RequestInit }>,
    fetch: (path: string, init: RequestInit) => { server.asked.push({ path, at: tab.now(), init }); return answerOf(server.answer) },
  }
  return server
}
