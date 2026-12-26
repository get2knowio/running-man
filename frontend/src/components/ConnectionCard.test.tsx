import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import ConnectionCard from './ConnectionCard'
import { snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { Snapshot } from '../../../shared/snapshot'

afterEach(cleanup)

const show = (value: Snapshot) => render(<WithState initial={value}><ConnectionCard /></WithState>)

describe('ConnectionCard', () => {
  it('shows the connected repository and the trusted-workflows notice', () => {
    show(snapshot())
    expect(screen.getByRole('heading', { name: 'octo/private-repo' })).toBeInTheDocument()
    expect(screen.getByText('connected, runner access OK')).toBeInTheDocument()
    expect(screen.getByRole('note')).toHaveTextContent(/trusted workflows only/i)
  })

  it('states what access is missing instead of showing it as ready', () => {
    show(snapshot({ github: { appCreated: true, connected: true, owner: 'octo', accessOk: false, missing: ['Administration: read and write'], installations: { count: 1, approvalPending: false } } }))
    expect(screen.getByRole('alert')).toHaveTextContent('Administration: read and write')
    expect(screen.queryByText('connected, runner access OK')).not.toBeInTheDocument()
  })

  it('points at setup when nothing is connected', () => {
    show(snapshot({ repo: null, github: { appCreated: false, connected: false, owner: null, accessOk: null, missing: [], installations: { count: 0, approvalPending: false } } }))
    expect(screen.getByRole('heading', { name: 'No repository connected' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Set up GitHub' })).toHaveAttribute('href', '/settings')
  })
})
