import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import type { RunnerView } from '../../../shared/snapshot'
import { runnerView, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import RunnerList from './RunnerList'

afterEach(cleanup)

const repoTarget = { id: 'tgt_1', account: 'octo', kind: 'repository' as const, repository: 'octo/private-repo' }
const groupTarget = { id: 'tgt_2', account: 'acme', kind: 'organization' as const, repository: null }
const URL = 'https://github.com/octo/private-repo/actions/runs/9000/job/70000'
const busy = (overrides: Partial<RunnerView>) => runnerView({ state: 'busy', display: 'busy', ...overrides })

function show(runners: RunnerView[], title = 'Runners') {
  render(<WithState initial={snapshot({ runners })}><RunnerList title={title} runners={runners} /></WithState>)
  const rows = screen.getAllByRole('row')
  // The table always has the outcome and job columns: it is the recent list's. Runners occupying a slot are listed under their hosts.
  expect(within(rows[0]!).getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Name', 'Host', 'For', 'State', 'Since', 'Runner outcome', 'Job result', 'Details', 'Actions'])
  return rows.slice(1).map((row) => within(row).getAllByRole('cell')[2]!)
}
const lines = (cell: HTMLElement) => [...cell.querySelectorAll('.runner-for-line')].map((line) => [line.className.replace('runner-for-line ', ''), line.textContent, line.getAttribute('title')])

describe('where a runner’s work comes from, in the runners table', () => {
  it('two jobs of one workflow are told apart by the job’s own name, as text beside the workflow', () => {
    const [lint, unit, nameless] = show([
      busy({ id: 'r1', target: repoTarget, jobFrom: { repository: 'octo/private-repo', workflow: 'Build and test', job: 'lint <b>x</b>', url: URL } }),
      busy({ id: 'r2', name: 'rm-two', target: repoTarget, jobFrom: { repository: 'octo/private-repo', workflow: 'Build and test', job: 'unit (node 22)', url: null } }),
      busy({ id: 'r3', name: 'rm-three', target: repoTarget, jobFrom: { repository: 'octo/private-repo', workflow: null, job: 'deploy', url: null } }),
    ])
    expect(lines(lint!)[1]).toEqual(['runner-for-work', 'Build and test · lint <b>x</b>', 'Workflow: Build and test · job: lint <b>x</b>'])
    expect(lint!.querySelector('b')).toBeNull()
    expect(lines(unit!)[1]).toEqual(['runner-for-work', 'Build and test · unit (node 22)', 'Workflow: Build and test · job: unit (node 22)'])
    expect(lines(nameless!)[1]).toEqual(['runner-for-work', 'deploy', 'Job: deploy'])
  })

  it('with one repository served: a busy runner names the repository and its workflow, linked to the job; an idle one says quietly what it is registered for', () => {
    const [working, idle] = show([
      busy({ id: 'r1', target: repoTarget, jobFrom: { repository: 'octo/private-repo', workflow: 'Build and test', url: URL } }),
      runnerView({ id: 'r2', name: 'rm-idle', target: repoTarget }),
    ])
    expect(lines(working!)).toEqual([['runner-for-repo', 'octo/private-repo', 'octo/private-repo'], ['runner-for-work', 'Build and test', 'Workflow: Build and test']])
    const link = within(working!).getByRole('link', { name: 'Build and test' })
    expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual([URL, '_blank', 'noreferrer'])
    expect(lines(idle!)).toEqual([['runner-for-quiet', 'octo/private-repo', 'Registered for octo/private-repo; it has taken no job']])
    expect(within(idle!).queryByRole('link')).toBeNull()
  })

  it('a busy runner whose job has been found but not yet read by name still links to it; one not found at all yet names its repository alone', () => {
    const [found, early] = show([
      busy({ id: 'r1', target: repoTarget, jobFrom: { repository: 'octo/private-repo', workflow: null, url: URL } }),
      busy({ id: 'r2', name: 'rm-early', target: repoTarget, jobFrom: { repository: 'octo/private-repo', workflow: null, url: null } }),
    ])
    expect(lines(found!).map((line) => line[1])).toEqual(['octo/private-repo', 'job on GitHub'])
    expect(within(found!).getByRole('link', { name: 'job on GitHub' })).toHaveAttribute('href', URL)
    expect(lines(early!)).toEqual([['runner-for-repo', 'octo/private-repo', 'octo/private-repo']])
  })

  it('an address that is not an https page of github.com is never a link: the workflow is given as words', () => {
    for (const url of ['http://github.com/octo/private-repo/actions/runs/1/job/2', 'https://github.com.example.org/x', 'javascript:alert(1)']) {
      const [named, unnamed] = show([
        busy({ id: 'r1', target: repoTarget, jobFrom: { repository: 'octo/private-repo', workflow: 'Build and test', url } }),
        busy({ id: 'r2', name: 'rm-other', target: repoTarget, jobFrom: { repository: 'octo/private-repo', workflow: null, url } }),
      ])
      expect(lines(named!).map((line) => line[1])).toEqual(['octo/private-repo', 'Build and test'])
      expect(lines(unnamed!).map((line) => line[1])).toEqual(['octo/private-repo'])
      expect(within(named!).queryByRole('link', { name: 'Build and test' })).toBeNull()
      expect(within(unnamed!).queryByRole('link', { name: 'job on GitHub' })).toBeNull()
      cleanup()
    }
  })

  it('a group’s runner: idle, the group; busy before its job is found, "not known yet" in words and never a blank; then the repository the job is from', () => {
    const [idle, early, known] = show([
      runnerView({ id: 'r1', target: groupTarget }),
      busy({ id: 'r2', name: 'rm-early', target: groupTarget, jobFrom: { repository: null, workflow: null, url: null } }),
      busy({ id: 'r3', name: 'rm-known', target: { ...groupTarget, repository: 'acme/web' }, jobFrom: { repository: 'acme/web', workflow: 'Deploy', url: null } }),
    ])
    expect(lines(idle!)).toEqual([['runner-for-quiet', 'acme (group)', 'Registered for acme (group); it has taken no job']])
    expect(lines(early!)).toEqual([['runner-for-unknown', 'not known yet', 'Its job has not been found yet in the repositories of acme (group). They are looked through, a few at a time, while it is busy.']])
    expect(early!.textContent).not.toBe('')
    expect(lines(known!)).toEqual([['runner-for-repo', 'acme/web', 'acme/web — a job of acme (group)'], ['runner-for-work', 'Deploy', 'Workflow: Deploy']])
    // No page of the job is held: the workflow is said and is not a link to nowhere.
    expect(within(known!).queryByRole('link')).toBeNull()
  })

  it('among recent runners: where the job ran, and for one that ended without a job what it was registered for; a record from before targets keeps its repository', () => {
    const [ran, none, old] = show([
      runnerView({ id: 'r1', state: 'finished', display: 'finished', endedAt: 5, outcome: 'finished_after_job', target: { ...groupTarget, repository: 'acme/api' }, job: { known: true, runId: 9000, jobId: 70000, url: URL, conclusion: 'success' }, jobFrom: { repository: 'acme/api', workflow: 'Release', url: URL } }),
      runnerView({ id: 'r2', name: 'rm-retired', state: 'finished', display: 'finished', endedAt: 5, outcome: 'retired', target: groupTarget }),
      runnerView({ id: 'r3', name: 'rm-old', state: 'finished', display: 'finished', endedAt: 5, outcome: 'retired', target: null }),
    ], 'Recent runners')
    expect(lines(ran!).map((line) => line[1])).toEqual(['acme/api', 'Release'])
    expect(lines(none!).map((line) => [line[0], line[1]])).toEqual([['runner-for-quiet', 'acme (group)']])
    expect(lines(old!).map((line) => [line[0], line[1]])).toEqual([['runner-for-quiet', 'octo/private-repo']])
  })

  it('a scale set’s runner: before its job, the organization and the name a workflow wrote to get it; with its job, the repository and workflow', () => {
    const scaleSetTarget = { ...groupTarget, scaleSet: 'running-man-linux-arm64' }
    const [starting, running] = show([
      runnerView({ id: 'rnr_s', name: 'rm-s', state: 'starting', display: 'starting', target: scaleSetTarget, jobFrom: null }),
      busy({ id: 'rnr_b', name: 'rm-b', target: { ...scaleSetTarget, repository: 'acme/api' }, jobFrom: { repository: 'acme/api', workflow: 'ci.yml', url: null } }),
    ])
    expect(lines(starting!)).toEqual([['runner-for-quiet', 'acme · running-man-linux-arm64', 'Registered for acme · running-man-linux-arm64; it has taken no job']])
    expect(lines(running!).map((line) => line.slice(0, 2))).toEqual([['runner-for-repo', 'acme/api'], ['runner-for-work', 'ci.yml']])
  })

  it('a long name is cut short on one line and given whole in its title', () => {
    const long = 'an-organization-with-a-long-name/a-repository-with-an-even-longer-name-than-that'
    const [cell] = show([busy({ target: { ...repoTarget, repository: long }, jobFrom: { repository: long, workflow: 'A workflow with a name that goes on and on and on', url: null } })])
    expect(lines(cell!)[0]).toEqual(['runner-for-repo', long, long])
    expect(lines(cell!)[1]![2]).toBe('Workflow: A workflow with a name that goes on and on and on')
    expect(cell).toHaveClass('runner-for')
  })
})
