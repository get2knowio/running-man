import type { ReactNode } from 'react'

/**
 * What need not be read every time: one line that opens on demand. Nothing in it is removed from the
 * page, so a reader of the page's text, and a screen reader that opens it, still find it.
 */
export default function More({ label, children, open }: { label: ReactNode; children: ReactNode; open?: boolean }) {
  return (
    <details className="more" open={open}>
      <summary>{label}</summary>
      <div>{children}</div>
    </details>
  )
}
