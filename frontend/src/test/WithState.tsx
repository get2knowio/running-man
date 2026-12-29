import { useState, type ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import type { Snapshot } from '../../../shared/snapshot'
import { AppStateContext } from '../context/appStateStore'

/** `at`: the address the page is opened at, for a page that reads it. */
export function WithState({ initial, children, at }: { initial: Snapshot; children: ReactNode; at?: string }) {
  const [value, apply] = useState<Snapshot>(initial)
  return (
    <MemoryRouter {...(at ? { initialEntries: [at] } : {})}>
      <AppStateContext.Provider value={{ snapshot: value, connectionError: null, apply }}>{children}</AppStateContext.Provider>
    </MemoryRouter>
  )
}
