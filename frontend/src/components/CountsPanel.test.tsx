import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import CountsPanel from './CountsPanel'
import { hostView, linuxHost } from '../test/fixtures'

afterEach(cleanup)

describe('CountsPanel', () => {
  it('shows each side for this host, and never fills in one that is unknown', () => {
    render(<CountsPanel host={hostView({ counts: { records: { active: 2, at: 1 }, github: { owned: 2, unrecognised: 1, at: 1 }, host: null, agree: null } })} />)
    expect(screen.getByText(/2 of ours, 1 unrecognised/)).toBeInTheDocument()
    expect(screen.getByText('The Mac').nextElementSibling).toHaveTextContent('not known')
    expect(screen.getByText('cannot compare')).toBeInTheDocument()
  })

  it('says host where Linux was measured, and whether the three agree', () => {
    render(<CountsPanel host={linuxHost({ counts: { records: { active: 1, at: 1 }, github: { owned: 1, unrecognised: 0, at: 1 }, host: { containers: 1, at: 1, ok: true }, agree: true } })} />)
    expect(screen.getByText('The host').nextElementSibling).toHaveTextContent(/^1 · /)
    expect(screen.getByText('agree')).toHaveClass('status-success')
    expect(screen.queryByText('The Mac')).toBeNull()
  })
})
