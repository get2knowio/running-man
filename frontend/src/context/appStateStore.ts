import { createContext, useContext } from 'react'
import type { Snapshot } from '../../../shared/snapshot'

export interface AppState {
  snapshot: Snapshot | null
  connectionError: string | null
  /** Shows a snapshot returned by a request without waiting for the stream. */
  apply: (snapshot: Snapshot) => void
}

export const AppStateContext = createContext<AppState>({
  snapshot: null,
  connectionError: null,
  apply: () => {},
})

export const useAppState = () => useContext(AppStateContext)
