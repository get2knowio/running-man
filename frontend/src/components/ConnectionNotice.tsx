import { useEffect, useSyncExternalStore } from 'react'
import { SIGNED_OUT_TEXT } from '../api/client'
import { connection as tabConnection, type Connection } from '../api/connection'

const clock = (ms: number) => new Date(ms).toLocaleTimeString()

/**
 * Said once, above every page: the operator is signed out, or the server is not being reached. In either case what
 * the page shows is no longer being kept up, and the page is marked so (`data-connection` on the document), so that
 * old figures are not read as live ones.
 */
export default function ConnectionNotice({ connection = tabConnection }: { connection?: Connection }) {
  const view = useSyncExternalStore(connection.subscribe, connection.view)

  useEffect(() => {
    document.documentElement.dataset.connection = view.status
    return () => { delete document.documentElement.dataset.connection }
  }, [view.status])

  if (view.status === 'live') return null

  if (view.status === 'signed-out') {
    return (
      <div className="connection connection-out" role="alert">
        <p>
          <strong>{SIGNED_OUT_TEXT}</strong>
          {view.held === 'input' && <> This page was not loaded again by itself, because it holds input that is not saved: signing in again loads it anew, so copy what you need first.</>}
          {view.lastGoodAt !== null && <> What is shown was read at {clock(view.lastGoodAt)} and is no longer kept up.</>}
        </p>
        <button type="button" className="button button-primary" onClick={() => connection.signIn()}>Sign in again</button>
      </div>
    )
  }

  return (
    <div className="connection connection-lost" role="status">
      <p>
        Not reaching the server — retrying.{' '}
        {view.lastGoodAt === null ? 'Nothing has been read yet.' : <>Last read at {clock(view.lastGoodAt)}.</>}
      </p>
    </div>
  )
}
