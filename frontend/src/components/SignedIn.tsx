import { Outlet } from 'react-router-dom'
import { AppStateProvider } from '../context/AppStateContext'

/** One state stream for every signed-in page. */
export default function SignedIn() {
  return (
    <AppStateProvider>
      <Outlet />
    </AppStateProvider>
  )
}
