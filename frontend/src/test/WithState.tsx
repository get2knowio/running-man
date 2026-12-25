import { useState, type ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import type { Snapshot } from '../../../shared/snapshot'
import { AppStateContext } from '../context/appStateStore'

export function WithState({ initial, children }: { initial: Snapshot; children: ReactNode }) {
  const [value, apply] = useState<Snapshot>(initial)
  return (
    <MemoryRouter>
      <AppStateContext.Provider value={{ snapshot: value, connectionError: null, apply }}>{children}</AppStateContext.Provider>
    </MemoryRouter>
  )
}
