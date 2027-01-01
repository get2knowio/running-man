import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import type { AttentionEntry } from '../../../shared/snapshot'
import AttentionStrip from './AttentionStrip'

afterEach(cleanup)

const host: AttentionEntry = { kind: 'host', ref: 'host_1', name: 'Build Mac', line: 'held: too_many_failures' }
const late: AttentionEntry = { kind: 'scale_set', ref: 'ss_1', name: 'acme · running-man-linux-arm64', line: '1 job given to it 2 min ago with no runner started' }
const waits: AttentionEntry = { kind: 'job', ref: 'tgt_1', name: 'acme/api', line: '1 job waiting, the oldest 3 min' }
const quiet: AttentionEntry = { ...waits, quiet: true }
const strip = () => screen.queryByRole('status', { name: 'What needs a look' })
const said = () => screen.queryByRole('status', { name: 'Waiting, with nothing to look at' })

describe('the strip under the header', () => {
  it('says so in one quiet line when nothing needs a look', () => {
    render(<AttentionStrip entries={[]} />)
    expect(screen.getByRole('status')).toHaveTextContent('Nothing needs a look.')
    expect(screen.getByRole('status')).toHaveClass('attention-none')
    expect(strip()).toBeNull()
    expect(said()).toBeNull()
  })

  it('counts what needs a look and leads to each: a job that waits, and a job given with no runner started', () => {
    render(<AttentionStrip entries={[host, waits, late]} />)
    expect(strip()).toHaveClass('attention')
    expect(strip()).toHaveTextContent('3 things need a look')
    expect(within(strip()!).getByRole('link', { name: 'acme/api' })).toHaveAttribute('href', '#target-tgt_1')
    expect(within(strip()!).getByRole('link', { name: 'acme · running-man-linux-arm64' })).toHaveAttribute('href', '#scale-set-ss_1')
    expect(within(strip()!).getAllByRole('listitem')).toHaveLength(3)
    expect(said()).toBeNull()
  })

  // #302: a job behind its scale set's own busy slot.
  it('keeps the line of a job that waits behind its own scale set’s running job, without the warning and without counting it', () => {
    render(<AttentionStrip entries={[quiet]} />)
    expect(strip()).toBeNull()
    expect(document.querySelector('.attention')).toBeNull()
    expect(said()).toHaveClass('attention-quiet')
    expect(said()).toHaveTextContent('Nothing needs a look.acme/api: 1 job waiting, the oldest 3 min, behind a job of its own scale set')
    expect(within(said()!).getByRole('link', { name: 'acme/api' })).toHaveAttribute('href', '#target-tgt_1')
  })

  it('beside something that does need a look, counts only that, and says the quiet line under it', () => {
    render(<AttentionStrip entries={[host, quiet, late]} />)
    expect(strip()).toHaveTextContent('2 things need a look')
    expect(within(strip()!).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Build Mac: held: too_many_failures', 'acme · running-man-linux-arm64: 1 job given to it 2 min ago with no runner started'])
    expect(said()).toHaveTextContent('acme/api: 1 job waiting, the oldest 3 min, behind a job of its own scale set')
    expect(said()).not.toHaveTextContent('Nothing needs a look')
    cleanup()
    render(<AttentionStrip entries={[host, quiet]} />)
    expect(strip()).toHaveTextContent('1 thing needs a look')
  })
})
