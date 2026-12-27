import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { NOW } from '../test/fixtures'
import UnservedJobs from './UnservedJobs'

afterEach(cleanup)

describe('the list of waiting jobs', () => {
  it('says so when there is none', () => {
    render(<UnservedJobs jobs={[]} title="Jobs waiting more than two minutes" empty="None." />)
    expect(screen.getByText('None.')).toBeInTheDocument()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('gives for each job what it asked for, its labels, how long it has waited, and a link that opens GitHub in a new tab', () => {
    render(
      <UnservedJobs
        title="Jobs waiting more than two minutes"
        empty="None."
        jobs={[
          { jobId: 1, labels: ['self-hosted', 'linux', 'ARM64', 'running-man-mac'], askedFor: 'own', askedForName: null, workflowName: 'ci', since: NOW - 7_500_000, waitedMs: 7_500_000, url: 'https://github.com/octo/private-repo/actions/runs/1/job/1', eligible: [], noHostOffers: false },
          { jobId: 2, labels: ['gone'], askedFor: 'dst:dst_removed', askedForName: null, workflowName: 'old', since: NOW, waitedMs: 130_000, url: null, eligible: [], noHostOffers: false },
        ]}
      />
    )
    const items = within(screen.getByRole('list', { name: 'Jobs waiting more than two minutes' })).getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('ci · asked for your own runners (self-hosted, linux, ARM64, running-man-mac) · waiting 2 hours 5 minutes')
    const link = within(items[0]!).getByRole('link', { name: 'open in GitHub' })
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noreferrer')
    expect(items[1]).toHaveTextContent('old · asked for labels nobody here serves (gone) · waiting 2 minutes')
    expect(within(items[1]!).queryByRole('link')).toBeNull()
  })
})
