import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import CountsPanel from './CountsPanel'
import { snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { Snapshot } from '../../../shared/snapshot'

afterEach(cleanup)

const show = (value: Snapshot) => render(<WithState initial={value}><CountsPanel /></WithState>)

describe('CountsPanel', () => {
  it('shows each side, and never fills in one that is unknown', () => {
    show(snapshot({ counts: { records: { active: 2, at: 1 }, github: { owned: 2, unrecognised: 1, at: 1 }, mac: null, agree: null } }))
    expect(screen.getByText(/2 of ours, 1 unrecognised/)).toBeInTheDocument()
    expect(screen.getByText('not known')).toBeInTheDocument()
    expect(screen.getByText('cannot compare')).toBeInTheDocument()
  })
})
