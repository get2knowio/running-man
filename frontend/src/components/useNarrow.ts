import { useSyncExternalStore } from 'react'

/** The width below which the home page folds its lists to one line each: a phone held upright. */
export const NARROW = '(max-width: 620px)'

const media = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(NARROW) : null)

/** Whether the page is as narrow as a phone, kept up to date. False where the width cannot be asked. */
export function useNarrow(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const list = media()
      list?.addEventListener('change', changed)
      return () => list?.removeEventListener('change', changed)
    },
    () => media()?.matches ?? false,
    () => false,
  )
}
