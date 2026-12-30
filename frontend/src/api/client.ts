import { connection as tabConnection, type Connection, type SignedOutBy } from './connection'

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  /** The whole error body: some refusals say what is needed (a confirmation, the current view). */
  readonly body: Record<string, unknown>

  constructor(status: number, code: string, message: string, body: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.code = code
    this.body = body
  }
}

export const SIGNED_OUT_TEXT = 'You have been signed out. Sign in again to continue.'
export const UNREACHABLE_TEXT = 'Not reaching the server.'

/** The operator is no longer signed in: at a sign-in proxy in front of Running Man, or at the server itself. */
export class SignedOutError extends Error {
  readonly by: SignedOutBy
  constructor(by: SignedOutBy) {
    super(SIGNED_OUT_TEXT)
    this.name = 'SignedOutError'
    this.by = by
  }
}

/** No answer from the server: the network, or a gateway that could not reach it. Not a sign-in matter. */
export class UnreachableError extends Error {
  constructor() {
    super(UNREACHABLE_TEXT)
    this.name = 'UnreachableError'
  }
}

/** Said once for the whole page (`ConnectionNotice`), not by each part of it that asked. */
export const isConnectionProblem = (problem: unknown): boolean => problem instanceof SignedOutError || problem instanceof UnreachableError

export type Outcome = { kind: 'answered' } | { kind: 'signed-out'; by: SignedOutBy } | { kind: 'unreachable' }

const isJson = (response: Pick<Response, 'headers'>) => /\bjson\b/i.test(response.headers.get('content-type') ?? '')

/**
 * What an answer to an API request says about the way to the server, before its body is read.
 *
 * Requests are made with `redirect: "manual"`: the API never redirects, so a redirect is a sign-in proxy sending the
 * browser to its sign-in page. Followed, a redirect to another origin fails as "Failed to fetch", which cannot be
 * told from a network failure (measured in Chromium); held, it is an `opaqueredirect` answer.
 */
export async function classifyResponse(response: Pick<Response, 'type' | 'status' | 'redirected' | 'headers' | 'json'>): Promise<Outcome> {
  if (response.type === 'opaqueredirect' || response.redirected) return { kind: 'signed-out', by: 'proxy' }
  if (response.status === 401) {
    // The server's own refusal names its code, and its sign-in page is where to go. Any other 401 is a proxy's.
    const body: unknown = isJson(response) ? await response.json().catch(() => null) : null
    const own = typeof body === 'object' && body !== null && (body as { code?: unknown }).code === 'signed_out'
    return { kind: 'signed-out', by: own ? 'server' : 'proxy' }
  }
  // A page in place of the API's JSON refusal: the proxy turning the operator away.
  if (response.status === 403 && !isJson(response)) return { kind: 'signed-out', by: 'proxy' }
  if (response.status === 502 || response.status === 503 || response.status === 504 || response.status === 0) return { kind: 'unreachable' }
  return { kind: 'answered' }
}

export interface ApiFetchDeps {
  fetch: (path: string, init: RequestInit) => Promise<Response>
  connection: Connection
}

export function createApiFetch({ fetch: send, connection }: ApiFetchDeps) {
  const signedOut = (by: SignedOutBy): never => {
    connection.signedOut(by)
    throw new SignedOutError(by)
  }

  return async function apiFetch<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
    // Signed out: nothing more is asked of the proxy until the page has been through sign-in.
    if (connection.status() === 'signed-out') throw new SignedOutError(connection.view().by ?? 'proxy')

    let res: Response
    try {
      res = await send(path, {
        ...options,
        credentials: 'include',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/json',
          // What a sign-in proxy looks at to answer 401 instead of redirecting to its sign-in page.
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...options.headers,
        },
      })
    } catch (problem) {
      if (problem instanceof DOMException && problem.name === 'AbortError') throw problem
      connection.unreachable()
      throw new UnreachableError()
    }

    const outcome = await classifyResponse(res)
    if (outcome.kind === 'signed-out') return signedOut(outcome.by)
    if (outcome.kind === 'unreachable') {
      connection.unreachable()
      throw new UnreachableError()
    }

    if (!res.ok) {
      connection.good()
      const body = await res.json().catch(() => ({ error: res.statusText }))
      const code = body.error ?? `HTTP ${res.status}`
      throw new ApiError(res.status, code, body.message ?? code, typeof body === 'object' && body !== null ? body : {})
    }

    let text: string
    try {
      text = res.status === 204 ? '' : await res.text()
    } catch {
      // The answer broke off on its way.
      connection.unreachable()
      throw new UnreachableError()
    }
    // A page where JSON was expected: a sign-in page, served in the API's place.
    if (text && !isJson(res)) return signedOut('proxy')
    connection.good((options.method ?? 'GET').toUpperCase() !== 'GET')
    return (text ? JSON.parse(text) : undefined) as T
  }
}

export const apiFetch = createApiFetch({ fetch: (path, init) => fetch(path, init), connection: tabConnection })

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))
