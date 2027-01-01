import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import HostList from './HostList'
import { apiFetch } from '../api/client'
import { ENGINE_HOLDS } from '../../../shared/reasons'
import { capacityView, engineHold, engineOffering, engineView, hostView, offeringView, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { Snapshot } from '../../../shared/snapshot'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => {
  vi.mocked(apiFetch).mockReset()
})
afterEach(cleanup)

const show = (value: Snapshot) => render(<WithState initial={value}><HostList /></WithState>)
const card = (name: string) => screen.getByRole('heading', { name, level: 2 }).closest('section') as HTMLElement
const docker = () => offeringView({ labels: ['self-hosted', 'linux', 'ARM64', 'docker-container', 'rm-studio'], capacity: capacityView({ enabled: true, target: 1, localMax: 2, occupied: 1, status: 'idle', sentence: 'Idle — 1 ready.', actual: { starting: 0, idle: 1, busy: 0 } }) })
const engine = (overrides: Parameters<typeof engineOffering>[0] = {}) => engineOffering({ labels: ['self-hosted', 'linux-sandbox', 'ARM64', 'sbx-sandbox', 'rm-studio-sandbox'], ...overrides })
const mac = (...offerings: ReturnType<typeof offeringView>[]) => snapshot({ hosts: [hostView({ name: 'studio', deploymentLabel: 'rm-studio', extraLabels: ['fleet'], maximum: { value: 2, setOn: 'host', known: true }, offerings })] })
const engineRow = () => card('studio').querySelector('[data-offering="linux/arm64/sbx-sandbox"]') as HTMLElement
const dockerRow = () => card('studio').querySelector('[data-offering="linux/arm64/docker-container"]') as HTMLElement

describe('an engine kind on a host (013)', () => {
  it('says what it is, the licence constraint, what was measured in three values, and how a workflow asks for it', () => {
    show(mac(docker(), engine()))
    const row = engineRow()
    expect(row).toHaveTextContent('Linux ARM64 engine runner (Docker Sandboxes)')
    expect(row).toHaveTextContent("Docker's terms accepted for now; not for commercial or multi-tenant use until re-read.")
    const measured = within(row).getByLabelText('What studio measured of Linux ARM64 engine runner (Docker Sandboxes)')
    expect(within(measured).getByText('This host, from inside').nextElementSibling).toHaveTextContent('not reached')
    expect(within(measured).getByText('Another job’s sandbox').nextElementSibling).toHaveTextContent('not reached')
    // Never shown as kept apart.
    expect(within(measured).getByText('Your local network').nextElementSibling).toHaveTextContent(/^Not measured: this method answers connections itself/)
    expect(within(measured).getByText('Your SSH agent').nextElementSibling).toHaveTextContent('not reachable from inside')
    expect(within(measured).getByText('Outgoing').nextElementSibling).toHaveTextContent('limited to 25 allowed names and patterns')
    expect(within(measured).getByText('Survives a worker restart').nextElementSibling).toHaveTextContent('not measured')
    const reach = within(row).getByLabelText('How a workflow reaches Linux ARM64 engine runner (Docker Sandboxes) on studio')
    expect(within(reach).getByText('This kind, any host').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, linux-sandbox, ARM64]')
    expect(within(reach).getByText('This host only').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, rm-studio-sandbox]')
    // The host's extra label is not a way to an engine runner.
    expect(within(reach).queryByText('Any host with fleet')).toBeNull()
    expect(within(row).queryByText(/Held:/)).toBeNull()
  })

  it('says that each sandbox is tested before its runner, how many passed and failed, the last failure, and when the last full check was — never how old a test may be', () => {
    show(mac(docker(), engine({ engine: engineView({ separation: { host: 'not_reached', lan: 'not_measured', peer: 'not_applicable' }, validation: { passed: 7, failed: 1, lastFailure: { code: 'host_path_mounted', at: 1_800_000_100_000 }, recheckAt: null } }) })))
    const measured = within(engineRow()).getByLabelText('What studio measured of Linux ARM64 engine runner (Docker Sandboxes)')
    const each = within(measured).getByText('Each sandbox, before its runner').nextElementSibling as HTMLElement
    expect(each).toHaveTextContent('tested: 7 passed, 1 failed since the worker started.')
    expect(each).toHaveTextContent('(host_path_mounted), was removed and given no runner; nothing was asked of GitHub for it.')
    // One sandbox at a time: the neighbour is said to be not applicable, and not "not measured".
    expect(within(measured).getByText('Another job’s sandbox').nextElementSibling).toHaveTextContent('not applicable: one sandbox at a time')
    const full = within(measured).getByText('Last full check').nextElementSibling as HTMLElement
    expect(full).toHaveTextContent('not by the clock')
    expect(within(measured).queryByText('Measured')).toBeNull()
    expect(measured).not.toHaveTextContent(/fifteen|five minutes/)
    cleanup()
    // None failed: nothing is said of a failure.
    show(mac(docker(), engine()))
    expect(within(engineRow()).getByText('Each sandbox, before its runner').nextElementSibling).toHaveTextContent(/^tested: 0 passed, 0 failed since the worker started\.$/)
  })

  it('says that the one automatic re-check of a hold was made, and that no other is made for that hold; says nothing of it where none was', () => {
    show(mac(docker(), engine({ engine: engineView({ validation: { passed: 2, failed: 1, lastFailure: { code: 'host_path_mounted', at: 1_800_000_100_000 }, recheckAt: 1_800_000_400_000 } }) })))
    const each = within(engineRow()).getByText('Each sandbox, before its runner').nextElementSibling as HTMLElement
    expect(each).toHaveTextContent(/One automatic re-check of a hold was made, .+; no other is made for that hold\.$/)
    cleanup()
    show(mac(docker(), engine({ engine: engineView({ validation: { passed: 2, failed: 1, lastFailure: { code: 'host_path_mounted', at: 1_800_000_100_000 }, recheckAt: null } }) })))
    expect(within(engineRow()).getByText('Each sandbox, before its runner').nextElementSibling).not.toHaveTextContent(/automatic/)
  })

  it('a host whose worker is 0.14.1 or older is said to test stand-ins on a timer instead, and is shown as it reported', () => {
    show(mac(docker(), engine({ engine: engineView({ validation: null }) })))
    const measured = within(engineRow()).getByLabelText('What studio measured of Linux ARM64 engine runner (Docker Sandboxes)')
    expect(within(measured).getByText('Each sandbox, before its runner').nextElementSibling).toHaveTextContent('not tested one by one: this host’s worker is 0.14.1 or older. It tests stand-in sandboxes every five minutes instead, and starts no job on a test older than fifteen. Update the worker.')
    expect(within(measured).getByText('Measured')).toBeInTheDocument()
    expect(within(measured).queryByText('Last full check')).toBeNull()
    expect(within(measured).getByText('Another job’s sandbox').nextElementSibling).toHaveTextContent('not reached')
  })

  it('does not take the method label for the host\'s own: a host with no label of its own for this kind is reached by the kind only', () => {
    // A host whose own label would be too long, or would be the method's (a host labelled `sbx`): four labels.
    show(mac(docker(), engine({ labels: ['self-hosted', 'linux-sandbox', 'ARM64', 'sbx-sandbox'] })))
    const reach = within(engineRow()).getByLabelText('How a workflow reaches Linux ARM64 engine runner (Docker Sandboxes) on studio')
    expect(within(reach).getByText('This kind, any host').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, linux-sandbox, ARM64]')
    expect(within(reach).queryByText('This host only')).toBeNull()
    expect(reach).not.toHaveTextContent('runs-on: [self-hosted, sbx-sandbox]')
  })

  it('leaves the container kind of the same host as it is on a host that has only that', () => {
    show(mac(docker(), engine()))
    const reach = () => within(dockerRow()).getByLabelText('How a workflow reaches Linux ARM64 in a container on studio').textContent
    const withEngine = reach()
    expect(withEngine).toContain('runs-on: [self-hosted, rm-studio]')
    cleanup()
    show(mac(docker()))
    expect(reach()).toBe(withEngine)
    expect(dockerRow()).not.toHaveTextContent('Docker Sandboxes')
  })

  it.each(Object.keys(ENGINE_HOLDS))('held (%s): the reason, the command to run as something to copy, and what was observed', (code) => {
    show(mac(docker(), engine({ engine: engineView({ hold: engineHold(code, 'what was seen'), separation: { host: 'not_measured', lan: 'not_measured', peer: 'not_measured' }, hostAgent: 'not_measured', innerEngine: 'not_measured', egress: 'not_measured', measuredAt: null }) })))
    const held = within(engineRow()).getByRole('status', { name: 'Why Linux ARM64 engine runner (Docker Sandboxes) is held on studio' })
    expect(held).toHaveTextContent('Held: no job is given one.')
    expect(held).toHaveTextContent(ENGINE_HOLDS[code as keyof typeof ENGINE_HOLDS].sentence.replaceAll('`', ''))
    expect(held).toHaveTextContent('Observed: what was seen')
    // "Not measured" stays that: it is never shown as kept apart.
    const measured = within(engineRow()).getByLabelText(/^What studio measured/)
    expect(within(measured).getByText('This host, from inside').nextElementSibling).toHaveTextContent('not measured')
    // The container kind beside it is untouched.
    expect(dockerRow()).toHaveTextContent('Idle — 1 ready.')
  })

  it('gives the exact command for the SSH agent as code, and says who runs it', () => {
    show(mac(docker(), engine({ engine: engineView({ hold: engineHold('host_agent_forwarded', 'ssh.agentForwardingEnabled = true') }) })))
    const held = within(engineRow()).getByRole('status', { name: /^Why / })
    expect([...held.querySelectorAll('code')].map((code) => code.textContent)).toEqual(expect.arrayContaining(['sbx settings set ssh.agentForwardingEnabled false', 'sbx daemon restart', 'running-man-worker check']))
    expect(held).toHaveTextContent('Running Man does not change this setting for you.')
    expect(held).toHaveTextContent('What it costs')
  })

  it('says that its maximum is 0, with the command on the host, and what a blocked connection may have cost', () => {
    show(mac(docker(), engine({ offeringMax: 0, engine: engineView({ egressBlocked: { logStorage: 1, actionsService: 0, other: 2 } }) })))
    expect(engineRow()).toHaveTextContent('Its maximum on studio is 0, so nothing can be started. On the host: running-man-worker limit --offering linux/arm64/sbx-sandbox <n>')
    expect(engineRow()).toHaveTextContent("Outgoing: 1 connection to what looks like GitHub's log storage, 2 connections to other names were blocked in the last jobs. A job's log may be missing. On the host: running-man-worker engine blocked.")
  })

  it('does not say that every runner of the host carries its label: an engine runner does not', () => {
    show(mac(docker(), engine()))
    const note = within(card('studio')).getByRole('note', { name: 'Kinds of runner on studio' })
    expect(note).toHaveTextContent('studio runs 2 kinds of runner, which share its maximum of 2.')
    expect(note).not.toHaveTextContent('Every runner')
    expect(note).toHaveTextContent("An engine runner carries none of the host's labels: a job that names [self-hosted, rm-studio] is never given one, and a job that asks for linux-sandbox is given nothing else.")
  })

  it('names both kinds in the host row', () => {
    show(mac(docker(), engine({ capacity: capacityView({ enabled: true, target: 1, localMax: 1, occupied: 1, status: 'busy', sentence: 'Busy — 1 of 1 running a job.', actual: { starting: 0, idle: 0, busy: 1 } }) })))
    expect(card('studio').querySelector('summary')).toHaveTextContent('Docker 1 · engine 1 of 2')
    expect(card('studio').querySelector('summary')).toHaveTextContent('Linux ARM64 Docker, Linux ARM64 engine')
  })
})
