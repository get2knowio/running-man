import { useEffect } from 'react'
import { Outlet } from 'react-router-dom'
import { checkWhileEditing, CHECK_PATH } from '../api/check'
import { apiFetch } from '../api/client'
import { connection } from '../api/connection'
import { AppStateProvider } from '../context/AppStateContext'

const stillSignedIn = () => apiFetch(CHECK_PATH)

/** One state stream for every signed-in page, and one check of the sign-in while a form is being filled in. */
export default function SignedIn() {
  useEffect(() => checkWhileEditing({ connection, ask: stillSignedIn }), [])
  return (
    <AppStateProvider>
      <Outlet />
    </AppStateProvider>
  )
}
