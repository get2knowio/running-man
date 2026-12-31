import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import HostList from './HostList'
import { apiFetch } from '../api/client'
import { capacityView, engineOffering, hostView, linuxHost, NOW, offeringView, runnerView, snapshot, workerView } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { OfferingView, Snapshot } from '../../../shared/snapshot'
import { formatTime } from './format'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => {
  vi.mocked(apiFetch).mockReset()
})
afterEach(cleanup)

/** The cards as the dashboard shows them: one per host of the snapshot. */
const show = (value: Snapshot) => render(<WithState initial={value}><HostList /></WithState>)
const card = (name: string) => screen.getByRole('heading', { name, level: 2 }).closest('section') as HTMLElement

describe('runner isolation', () => {
  it.each([
    [{ result: 'isolated', observed: 'other network: no answer (timed out)', at: 1 } as const, /runners cannot reach each other · measured/],
    [{ result: 'not_isolated', observed: 'other network: connection refused (the peer answered)', at: 1 } as const, /runners can reach each other · measured/],
    [{ result: 'unknown', observed: 'docker network create: failed', at: 1 } as const, /could not be checked · measured/],
  ])('shows what was measured and what was seen', (isolation, text) => {
    show(snapshot({ hosts: [hostView({ isolation })] }))
    expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.getByText(isolation.observed)).toBeInTheDocument()
  })

  it('says when nothing was measured', () => {
    show(snapshot({ hosts: [hostView({ isolation: null })] }))
    expect(screen.getByText('Runner isolation').nextElementSibling).toHaveTextContent('not measured')
  })
})

describe('a label that an upgrade carried over although it is reserved now (#69)', () => {
  it('warns on the host card, says that nothing was renamed, and what to do', () => {
    show(snapshot({ hosts: [hostView({ deploymentLabel: 'linux', reservedLabels: ['linux'] })] }))
    const warning = within(card('Build Mac')).getByRole('note', { name: 'Reserved label linux' })
    expect(warning).toHaveClass('message-warning')
    expect(warning).toHaveTextContent("This Mac's label linux is one Running Man itself gives to every runner of a kind")
    expect(warning).toHaveTextContent('the upgrade kept it as it was: nothing was renamed')
    expect(warning).toHaveTextContent('It could not be chosen today.')
    expect(warning).toHaveTextContent('drain this Mac and give it one of its own with "Rename or relabel"')
  })

  it('says nothing for a host whose labels are its own', () => {
    show(snapshot({ hosts: [hostView()] }))
    expect(within(card('Build Mac')).queryByRole('note', { name: /Reserved label/ })).toBeNull()
  })
})

describe('what each runner is given', () => {
  const GIB = 1024 ** 3
  const row = (name = 'Build Mac') => within(card(name)).getByText('Per runner').nextElementSibling!
  /** A host whose worker is of the given version, as the server shows it. */
  const worker = (version: string) => ({ workerVersion: version, worker: workerView({ version, match: false, supported: true, relation: 'behind' }) })

  describe("the runner image's user, next to the hardening (#76)", () => {
    const check = (imageUser: string | null) => ({ pass: true, imageRef: 'ghcr.io/actions/actions-runner:latest', imageId: 'sha256:abc', imageUser, at: 1, reasons: [], stale: false })
    const hardened = (on: boolean) => ({ cpus: null, memoryBytes: null, pidsLimit: 4096, hardened: on })

    it.each([
      ['runner', true, 'hardened: yes', 'Runner image user: runner (not root) · read from ghcr.io/actions/actions-runner:latest'],
      ['', true, 'hardened: yes', "Runner image user: root (the image names no user); hardening takes root's capabilities away"],
      ['root', false, 'hardened: no', 'Runner image user: root ("root"); hardening is off, so it keeps root\'s usual capabilities'],
    ])('shows %p as the worker read it from the image', (user, on, hardening, text) => {
      show(snapshot({ hosts: [hostView({ perRunner: hardened(on), lastCheck: check(user) })] }))
      expect(row()).toHaveTextContent(hardening)
      expect(row()).toHaveTextContent(text)
    })

    it('says "not reported" for a worker that does not send it, and before any check', () => {
      show(snapshot({ hosts: [hostView({ lastCheck: check(null) })] }))
      expect(row()).toHaveTextContent('Runner image user: not reported')
      cleanup()
      show(snapshot({ hosts: [hostView({ lastCheck: null })] }))
      expect(row()).toHaveTextContent('Runner image user: not reported')
    })
  })

  it.each([
    [{ cpus: 4, memoryBytes: 8 * GIB, pidsLimit: 4096, hardened: true }, '4 CPUs, 8 GiB, no swap, 4096 processes; hardened: yes'],
    [{ cpus: null, memoryBytes: null, pidsLimit: 4096, hardened: true }, 'no CPU limit, no memory limit, 4096 processes; hardened: yes'],
    [{ cpus: 1, memoryBytes: 512 * 1024 ** 2, pidsLimit: 512, hardened: false }, '1 CPU, 512 MiB, no swap, 512 processes; hardened: no'],
  ])('shows what the Mac reported', (perRunner, text) => {
    show(snapshot({ hosts: [hostView({ perRunner })] }))
    expect(row()).toHaveTextContent(text)
  })

  it.each([
    [{ cpus: 4, memoryBytes: 8 * GIB, pidsLimit: 4096, hardened: true, cpuHints: true }, '4 CPUs, 8 GiB, no swap, 4096 processes; hardened: yes · CPU hints: on (4)'],
    [{ cpus: 2, memoryBytes: null, pidsLimit: 4096, hardened: true, cpuHints: false }, '2 CPUs, no memory limit, 4096 processes; hardened: yes · CPU hints: off'],
  ])('says whether a runner with a CPU limit is given the CPU hints, as the worker reported it', (perRunner, text) => {
    show(snapshot({ hosts: [hostView({ perRunner })] }))
    expect(row()).toHaveTextContent(text)
  })

  it.each([
    // A worker from before there were hints reports a CPU limit and nothing more: it gives none, and none is claimed.
    { cpus: 4, memoryBytes: 8 * GIB, pidsLimit: 4096, hardened: true },
    // No CPU limit: there is nothing to hint at.
    { cpus: null, memoryBytes: null, pidsLimit: 4096, hardened: true },
  ])('says nothing of CPU hints where the worker did not', (perRunner) => {
    show(snapshot({ hosts: [hostView({ perRunner })] }))
    expect(row()).not.toHaveTextContent('CPU hints')
  })

  it('says when an older worker did not report it', () => {
    show(snapshot({ hosts: [hostView({ perRunner: null, ...worker('0.5.0') })] }))
    expect(row()).toHaveTextContent('not reported by the worker (one before 0.5.1 never does)')
  })

  it.each(['0.5.1', '0.6.0'])('says that a %s worker, which does report it, cannot read its setting, and starts nothing', (version) => {
    show(snapshot({ hosts: [hostView({ perRunner: null, ...worker(version) })] }))
    expect(row()).toHaveTextContent('not reported: the worker cannot read its own setting, and starts no runner until it can. Run running-man-worker status on the Mac to see why.')
  })

  it('is read-only: it names the commands on the Mac and offers nothing to change', () => {
    show(snapshot({ hosts: [hostView({ perRunner: { cpus: 4, memoryBytes: 8 * GIB, pidsLimit: 4096, hardened: true } })] }))
    expect(row()).toHaveTextContent('Set on the Mac with running-man-worker resources and running-man-worker hardening; it cannot be changed here.')
    expect(row().querySelector('input, select, button, textarea')).toBeNull()
    // Every button of the card: capacity, the host's name and label, and leaving. None changes what a runner is given.
    expect(within(card('Build Mac')).getAllByRole('button').map((button) => button.textContent)).toEqual(['Set capacity', 'Start', 'Rename or relabel', 'Unpair', 'Revoke'])
  })

  it('shows each host its own, and says where a Linux host sets it', () => {
    const mac = { cpus: 4, memoryBytes: 8 * GIB, pidsLimit: 4096, hardened: true }
    const linux = { cpus: 2, memoryBytes: null, pidsLimit: 512, hardened: false }
    show(snapshot({ hosts: [hostView({ perRunner: mac }), linuxHost({ perRunner: linux })] }))
    expect(row('Build Mac')).toHaveTextContent('4 CPUs, 8 GiB, no swap, 4096 processes; hardened: yes')
    expect(row('rack-01')).toHaveTextContent('2 CPUs, no memory limit, 512 processes; hardened: no')
    expect(row('rack-01')).toHaveTextContent('Set on the host with running-man-worker resources and running-man-worker hardening; it cannot be changed here.')
    cleanup()
    show(snapshot({ hosts: [hostView({ perRunner: mac }), linuxHost({ perRunner: null })] }))
    expect(row('Build Mac')).toHaveTextContent('4 CPUs, 8 GiB')
    expect(row('rack-01')).toHaveTextContent('Run running-man-worker status on the host to see why.')
  })
})

describe('runners with no CPU or no memory limit', () => {
  const GIB = 1024 ** 3
  const base = { pidsLimit: 4096, hardened: true }
  const warning = (name = 'Build Mac') => within(card(name)).queryByRole('note', { name: 'No CPU or memory limit' })

  it.each([
    [{ ...base, cpus: null, memoryBytes: null }, 'Runners have no CPU limit and no memory limit: with up to 2 at once', 'running-man-worker resources --cpus <n> --memory <size>'],
    [{ ...base, cpus: null, memoryBytes: 8 * GIB }, 'Runners have no CPU limit: with up to 2 at once', 'running-man-worker resources --cpus <n>'],
    [{ ...base, cpus: 4, memoryBytes: null }, 'Runners have no memory limit: with up to 2 at once', 'running-man-worker resources --memory <size>'],
  ])('warns on the card of a host that allows more than one runner, with the command that sets what is missing', (perRunner, text, command) => {
    show(snapshot({ hosts: [hostView({ perRunner, maxRunners: 2 })] }))
    expect(warning()).toHaveTextContent(text)
    expect([...warning()!.querySelectorAll('code')].map((code) => code.textContent)).toEqual([command])
    expect(warning()).toHaveTextContent('It is set on the Mac; it cannot be changed here.')
  })

  it('says nothing more than the values with one runner at a time, with both limits set, or where the worker did not report', () => {
    show(snapshot({ hosts: [hostView({ perRunner: { ...base, cpus: null, memoryBytes: null }, maxRunners: 1 })] }))
    expect(warning()).toBeNull()
    cleanup()
    show(snapshot({ hosts: [hostView({ perRunner: { ...base, cpus: 4, memoryBytes: 8 * GIB }, maxRunners: 4 })] }))
    expect(warning()).toBeNull()
    cleanup()
    show(snapshot({ hosts: [hostView({ perRunner: null, maxRunners: 4 })] }))
    expect(warning()).toBeNull()
  })

  it('is not counted as a host that needs a look', () => {
    show(snapshot({ hosts: [hostView({ perRunner: { ...base, cpus: null, memoryBytes: null }, maxRunners: 2 })] }))
    expect(card('Build Mac').querySelector('.host-attention')).toHaveTextContent('')
  })
})

describe('what every kind of runner reserves together', () => {
  const GIB = 1024 ** 3
  const containers = { method: 'docker-container', max: 2, cpus: 2, memoryBytes: 8 * GIB, totalMemoryBytes: 16 * GIB }
  const guests = { method: 'tart-vm', max: 2, cpus: 4, memoryBytes: 8 * GIB, totalMemoryBytes: 16 * GIB }
  const warning = () => within(card('Build Mac')).queryByRole('note', { name: 'Reserved memory' })
  const row = () => within(card('Build Mac')).getByText('Per runner').nextElementSibling!

  it('shows the sum where a host has more than one kind, and warns when it passes three quarters of the host’s memory', () => {
    show(snapshot({ hosts: [hostView({ reserved: { kinds: [containers, guests], hostCpus: 12, hostMemoryBytes: 64 * GIB } })] }))
    expect(row()).toHaveTextContent('Reserved by every kind together, at their maximums: 32 GiB of the host\'s 64 GiB.')
    expect(warning()).toBeNull()
    cleanup()
    show(snapshot({ hosts: [hostView({ reserved: { kinds: [containers, guests], hostCpus: 12, hostMemoryBytes: 36 * GIB } })] }))
    expect(warning()).toHaveTextContent('reserve 32 GiB of memory together (container runners 16 GiB, macOS guests 16 GiB), more than three quarters of the host\'s 36 GiB')
    expect(card('Build Mac').querySelector('.host-attention')).toHaveTextContent('')
  })

  it('says nothing for one kind within the host, or for a worker that does not report it', () => {
    show(snapshot({ hosts: [hostView({ reserved: { kinds: [containers], hostCpus: 12, hostMemoryBytes: 64 * GIB } })] }))
    expect(row()).not.toHaveTextContent('Reserved by every kind')
    expect(warning()).toBeNull()
    cleanup()
    show(snapshot({ hosts: [hostView({ reserved: null })] }))
    expect(row()).not.toHaveTextContent('Reserved by every kind')
    expect(warning()).toBeNull()
  })
})

describe('HostCard', () => {
  it('shows the measured host, its label and whether it is in contact', () => {
    show(snapshot())
    expect(screen.getByRole('heading', { name: 'Build Mac', level: 2 })).toBeInTheDocument()
    expect(screen.getByText(/Apple M2 · Mac14,12 · arm64/)).toBeInTheDocument()
    expect(screen.getByText('in contact')).toBeInTheDocument()
    expect(card('Build Mac')).toHaveTextContent('label running-man-mac')
    expect(card('Build Mac')).toHaveTextContent(/Runs Linux ARM64 Docker · on macOS · paired/)
    cleanup()
    show(snapshot({ hosts: [hostView({ inContact: false })] }))
    expect(screen.getByText('not in contact')).toBeInTheDocument()
    expect(screen.getByText('running-man-worker run').closest('p')).toHaveTextContent('Start running-man-worker run on the Mac.')
  })

  it('shows two hosts at once, each with what was measured on it, and nothing from a name', () => {
    // The names suggest the opposite of what was measured.
    show(snapshot({ hosts: [hostView({ name: 'linux-x64-box' }), linuxHost({ name: 'my-arm-mac' })] }))
    expect(screen.getByRole('heading', { name: '0 runners on 2 hosts' })).toBeInTheDocument()
    expect(card('linux-x64-box')).toHaveTextContent(/Runs Linux ARM64 Docker · on macOS · paired/)
    expect(card('linux-x64-box')).toHaveTextContent('Capacity · Linux ARM64 in a container')
    expect(card('my-arm-mac')).toHaveTextContent(/Runs Linux x64 Docker · on Linux · paired/)
    expect(card('my-arm-mac')).toHaveTextContent('Capacity · Linux x64 in a container')
    expect(within(card('my-arm-mac')).getByText('Its own name').nextElementSibling).toHaveTextContent('rack-01')
    // Each card has its own actions.
    expect(screen.getAllByRole('button', { name: 'Unpair' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Revoke' })).toHaveLength(2)
  })

  it('says how a workflow reaches this host only, and this kind on any host', () => {
    show(snapshot({ hosts: [hostView(), linuxHost()] }))
    const mac = within(card('Build Mac'))
    expect(mac.getByText('Runner labels').nextElementSibling).toHaveTextContent('self-hosted, linux, ARM64, docker-container, running-man-mac')
    expect(mac.getByText('This host only').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, running-man-mac]')
    expect(mac.getByText('This kind, any host').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, linux, ARM64]')
    const linux = within(card('rack-01'))
    expect(linux.getByText('This host only').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, running-man-2]')
    expect(linux.getByText('This kind, any host').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, linux, X64]')
  })

  it('unpairs only after confirmation, and only that host', async () => {
    vi.mocked(apiFetch).mockResolvedValue(snapshot({ hosts: [linuxHost()] }))
    show(snapshot({ hosts: [hostView(), linuxHost()] }))
    fireEvent.click(within(card('Build Mac')).getByRole('button', { name: 'Unpair' }))
    expect(apiFetch).not.toHaveBeenCalled()
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.closest('.card')).toBeNull()
    expect(dialog).toHaveTextContent('Unpair Build Mac?')
    expect(dialog).toHaveTextContent('Other hosts are not affected.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Unpair' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: '0 runners on 1 host' })).toBeInTheDocument())
    expect(apiFetch).toHaveBeenCalledWith('/api/hosts/host_1', { method: 'DELETE' })
    expect(screen.queryByRole('heading', { name: 'Build Mac' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'rack-01', level: 2 })).toBeInTheDocument()
  })

  it.each([
    ['it is started', { hosts: [hostView({ capacity: capacityView({ enabled: true }) })] }],
    ['a runner is active', { runners: [runnerView()] }],
    ['a container is not confirmed removed', { runners: [runnerView({ state: 'failed', endedAt: 2 })] }],
  ])('asks to drain first while %s', (_name, overrides) => {
    show(snapshot(overrides))
    const button = screen.getByRole('button', { name: 'Unpair' })
    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription(/drain this host first/i)
  })

  it('another host’s runners do not hold this host’s unpairing back', () => {
    show(snapshot({ hosts: [hostView(), linuxHost()], runners: [runnerView({ hostId: 'host_2', hostName: 'rack-01' })] }))
    expect(within(card('Build Mac')).getByRole('button', { name: 'Unpair' })).toBeEnabled()
    expect(within(card('rack-01')).getByRole('button', { name: 'Unpair' })).toBeDisabled()
  })

  it('lets a silent host be unpaired with a container unconfirmed', () => {
    show(snapshot({ hosts: [hostView({ inContact: false })], runners: [runnerView({ state: 'failed', endedAt: 2 })] }))
    expect(screen.getByRole('button', { name: 'Unpair' })).toBeEnabled()
  })

  it('says how to give up the runners of a host that is lost', () => {
    show(snapshot({ hosts: [hostView({ inContact: false, capacity: capacityView({ enabled: false }) })], runners: [runnerView()] }))
    expect(screen.getByRole('button', { name: 'Unpair' })).toHaveAccessibleDescription(/stop each of its runners/i)
    cleanup()
    // While it is started, a drain still comes first.
    show(snapshot({ hosts: [hostView({ inContact: false, capacity: capacityView({ enabled: true }) })], runners: [runnerView()] }))
    expect(screen.getByRole('button', { name: 'Unpair' })).toHaveAccessibleDescription(/drain this host first/i)
  })

  it('shows where the architecture was measured, the engine and the maximum set on the host', () => {
    show(snapshot())
    expect(screen.getByText(/measured at pairing/)).toBeInTheDocument()
    expect(screen.getByText(/available · local, linux\/aarch64 · as of/)).toBeInTheDocument()
    expect(screen.getByText('Maximum').nextElementSibling).toHaveTextContent('1 · set on this host')
    cleanup()
    show(
      snapshot({
        hosts: [
          hostView({
            maximum: { value: 1, setOn: 'host', known: false },
            architecture: { value: 'arm64', source: 'runner_verification', verifiedAt: 5 },
            engine: { available: false, observed: 'amd64', reason: 'The engine is not ARM64.', reportedAt: 5 },
          }),
        ],
      }),
    )
    expect(screen.getByText(/verified by a runner/)).toBeInTheDocument()
    expect(screen.getByText(/unavailable · amd64 · The engine is not ARM64/)).toBeInTheDocument()
    expect(screen.getByText('Maximum').nextElementSibling).toHaveTextContent('1 (not reported) · set on this host')
  })

  it('renames and relabels through the host’s own route, and shows the server’s refusal', async () => {
    show(snapshot({ hosts: [hostView(), linuxHost()] }))
    fireEvent.click(within(card('rack-01')).getByRole('button', { name: 'Rename or relabel' }))
    const form = within(card('rack-01')).getByRole('form', { name: 'Rename rack-01' })
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'rack-02' } })
    fireEvent.change(within(form).getByLabelText(/^Label/), { target: { value: 'running-man-mac' } })
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Build Mac already has that label.'))
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Build Mac already has that label.')
    expect(apiFetch).toHaveBeenCalledWith('/api/hosts/host_2', { method: 'PUT', body: JSON.stringify({ name: 'rack-02', deploymentLabel: 'running-man-mac' }) })
    // Only what changed is sent.
    fireEvent.change(within(form).getByLabelText(/^Label/), { target: { value: 'running-man-2' } })
    vi.mocked(apiFetch).mockResolvedValueOnce(snapshot({ hosts: [hostView(), linuxHost({ name: 'rack-02' })] }))
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'rack-02', level: 2 })).toBeInTheDocument())
    expect(apiFetch).toHaveBeenLastCalledWith('/api/hosts/host_2', { method: 'PUT', body: JSON.stringify({ name: 'rack-02' }) })
  })

  it('opens the form with the name and label the host has now, not the ones it had when the card was first shown', async () => {
    show(snapshot({ hosts: [linuxHost()] }))
    fireEvent.click(within(card('rack-01')).getByRole('button', { name: 'Rename or relabel' }))
    let form = within(card('rack-01')).getByRole('form', { name: 'Rename rack-01' })
    fireEvent.change(within(form).getByLabelText(/^Label/), { target: { value: 'running-man-8' } })
    // Another operator renamed it meanwhile, and the server stored the label in its own spelling: the snapshot that comes back says so.
    vi.mocked(apiFetch).mockResolvedValueOnce(snapshot({ hosts: [linuxHost({ name: 'rack-09', deploymentLabel: 'running-man-9' })] }))
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'rack-09', level: 2 })).toBeInTheDocument())
    await waitFor(() => expect(within(card('rack-09')).queryByRole('form')).not.toBeInTheDocument())

    fireEvent.click(within(card('rack-09')).getByRole('button', { name: 'Rename or relabel' }))
    form = within(card('rack-09')).getByRole('form', { name: 'Rename rack-09' })
    expect(within(form).getByLabelText('Name')).toHaveValue('rack-09')
    expect(within(form).getByLabelText(/^Label/)).toHaveValue('running-man-9')
    // Saving without a change sends nothing: the other operator's name is not put back.
    vi.mocked(apiFetch).mockClear()
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(within(card('rack-09')).queryByRole('form')).not.toBeInTheDocument())
    expect(apiFetch).not.toHaveBeenCalled()
  })
})

describe('extra labels', () => {
  const shared = (others: Array<{ hostId: string; name: string }>, architectures: string[]) =>
    ({ label: 'team-ci', others, architectures, mixedArchitectures: architectures.length > 1 })

  it('shows a host its extra labels, among its runner labels, and how a workflow reaches any host that has each', () => {
    const labels = ['self-hosted', 'linux', 'ARM64', 'docker-container', 'running-man-mac', 'team-ci', 'gpu']
    const mac = hostView({ extraLabels: ['team-ci', 'gpu'], sharedLabels: [shared([], ['arm64'])] })
    mac.offerings = mac.offerings.map((offering) => ({ ...offering, labels }))
    show(snapshot({ hosts: [mac, linuxHost()] }))
    const card1 = within(card('Build Mac'))
    expect(card1.getByText('team-ci, gpu')).toBeInTheDocument()
    expect(card1.getByText('Runner labels').nextElementSibling).toHaveTextContent(labels.join(', '))
    expect(card1.getByText('This host only').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, running-man-mac]')
    expect(card1.getByText('Any host with team-ci').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, team-ci]')
    expect(card1.getByText('Any host with gpu').nextElementSibling).toHaveTextContent('runs-on: [self-hosted, gpu]')
    // A host with none says nothing of them.
    const linux = within(card('rack-01'))
    expect(linux.queryByText(/extra labels/)).not.toBeInTheDocument()
    expect(linux.queryByText(/^Any host with/)).not.toBeInTheDocument()
  })

  it('warns on each host that shares an extra label with a host of another measured architecture, and says what the job must not depend on', () => {
    show(
      snapshot({
        hosts: [
          hostView({ extraLabels: ['team-ci'], sharedLabels: [shared([{ hostId: 'host_2', name: 'rack-01' }], ['arm64', 'x64'])] }),
          linuxHost({ extraLabels: ['team-ci'], sharedLabels: [shared([{ hostId: 'host_1', name: 'Build Mac' }], ['arm64', 'x64'])] }),
        ],
      }),
    )
    for (const [name, other] of [['Build Mac', 'rack-01'], ['rack-01', 'Build Mac']] as const) {
      const warning = card(name).querySelector('.message-warning') as HTMLElement
      expect(warning).toHaveTextContent(`The label team-ci is carried by runners of more than one architecture (arm64 and x64; also on ${other}).`)
      expect(warning).toHaveTextContent('GitHub gives a job that asks for [self-hosted, team-ci] to any idle runner with that label, of either architecture.')
      expect(warning).toHaveTextContent('Such a job must not depend on the architecture; one that does should name it too, or check RUNNER_ARCH in its first step.')
    }
  })

  it('does not warn when the hosts that share a label measured the same architecture, or when nobody shares it', () => {
    show(
      snapshot({
        hosts: [
          hostView({ extraLabels: ['team-ci'], sharedLabels: [shared([{ hostId: 'host_2', name: 'rack-01' }], ['arm64'])] }),
          linuxHost({ extraLabels: ['team-ci', 'alone'], sharedLabels: [shared([{ hostId: 'host_1', name: 'Build Mac' }], ['arm64']), { label: 'alone', others: [], architectures: ['x64'], mixedArchitectures: false }] }),
        ],
      }),
    )
    expect(document.querySelector('.message-warning')).toBeNull()
  })

  it('edits them as one list in the form, sends the whole list only when it changed, and shows the server’s refusal', async () => {
    show(snapshot({ hosts: [hostView(), linuxHost({ extraLabels: ['team-ci'] })] }))
    fireEvent.click(within(card('rack-01')).getByRole('button', { name: 'Rename or relabel' }))
    const form = within(card('rack-01')).getByRole('form', { name: 'Rename rack-01' })
    const input = within(form).getByLabelText(/^Extra labels/)
    expect(input).toHaveValue('team-ci')
    expect(form).toHaveTextContent('several hosts may have the same extra label')
    expect(form).toHaveTextContent('Only while this host is drained')
    // Spaces or commas separate them; the order typed is the order sent.
    fireEvent.change(input, { target: { value: ' team-ci,  gpu   running-man-mac ' } })
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('The label running-man-mac is the own label of Build Mac, which names that host alone.'))
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The label running-man-mac is the own label of Build Mac')
    expect(apiFetch).toHaveBeenCalledWith('/api/hosts/host_2', { method: 'PUT', body: JSON.stringify({ extraLabels: ['team-ci', 'gpu', 'running-man-mac'] }) })
    // The form stays open with what was typed.
    expect(input).toHaveValue(' team-ci,  gpu   running-man-mac ')
    fireEvent.change(input, { target: { value: '' } })
    vi.mocked(apiFetch).mockResolvedValueOnce(snapshot({ hosts: [hostView(), linuxHost({ extraLabels: [] })] }))
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(within(card('rack-01')).queryByRole('form')).not.toBeInTheDocument())
    expect(apiFetch).toHaveBeenLastCalledWith('/api/hosts/host_2', { method: 'PUT', body: JSON.stringify({ extraLabels: [] }) })
  })

  it('sends nothing for extra labels typed as they already are, however they are spaced', async () => {
    show(snapshot({ hosts: [linuxHost({ extraLabels: ['team-ci', 'gpu'] })] }))
    fireEvent.click(within(card('rack-01')).getByRole('button', { name: 'Rename or relabel' }))
    const form = within(card('rack-01')).getByRole('form', { name: 'Rename rack-01' })
    fireEvent.change(within(form).getByLabelText(/^Extra labels/), { target: { value: 'team-ci, gpu' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(within(card('rack-01')).queryByRole('form')).not.toBeInTheDocument())
    expect(apiFetch).not.toHaveBeenCalled()
  })
})

describe('HostCard revocation and checks', () => {
  it('revokes only once the word is typed, offers it whatever state the host is in, and names the host', async () => {
    vi.mocked(apiFetch).mockResolvedValue(snapshot({ hosts: [linuxHost()] }))
    show(snapshot({ hosts: [hostView({ inContact: false }), linuxHost()], runners: [runnerView({ state: 'busy' }), runnerView({ id: 'rnr_2', name: 'rm-rack-01-zzz', hostId: 'host_2', state: 'busy' })] }))
    fireEvent.click(within(card('Build Mac')).getByRole('button', { name: 'Revoke' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Revoke Build Mac?' })
    // Only this host's busy runner is named.
    expect(dialog).toHaveTextContent('A job is running on rm-build-mac-abc123.')
    expect(dialog).not.toHaveTextContent('rm-rack-01-zzz')
    expect(dialog).toHaveTextContent('Other hosts keep serving.')
    const confirm = within(dialog).getByRole('button', { name: 'Revoke' })
    expect(confirm).toBeDisabled()
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'REVOKE' } })
    fireEvent.click(confirm)
    await waitFor(() => expect(screen.getByRole('heading', { name: '0 runners on 1 host' })).toBeInTheDocument())
    expect(apiFetch).toHaveBeenCalledWith('/api/hosts/host_1/revoke', { method: 'POST', body: JSON.stringify({ confirm: true, confirmBusy: true }) })
  })

  it('warns about a worker too old to be started, per host, and shows the last check', () => {
    show(snapshot({
      hosts: [
        hostView({
          worker: workerView({ version: '0.3.0', match: false, supported: false, relation: 'behind' }),
          lastCheck: { pass: false, imageRef: 'img:1', imageId: null, imageUser: null, at: 1, reasons: ['The image is not ARM64.'], stale: true },
        }),
        linuxHost(),
      ],
    }))
    const warning = within(card('Build Mac')).getByText(/too old to be given anything to start/)
    expect(warning).toHaveClass('message-warning')
    expect(within(card('rack-01')).queryByText(/too old/)).not.toBeInTheDocument()
    expect(screen.getByText(/failed · img:1/)).toHaveTextContent('from before the Mac last came back')
    expect(screen.getByText('The image is not ARM64.')).toBeInTheDocument()
  })
})

describe('removing a host from the machine (009)', () => {
  it('names the one command for that kind of machine, behind More', () => {
    show(snapshot({ hosts: [hostView({ name: 'mac-1' })] }))
    const mac = within(card('mac-1')).getByText('Remove it from the machine').closest('details')!
    expect(mac.open).toBe(false)
    expect(mac).toHaveTextContent('On the machine, running-man-worker remove does all of it')
    expect(mac).not.toHaveTextContent('sudo')
    cleanup()
    show(snapshot({ hosts: [linuxHost({ name: 'rack-1' })] }))
    const linux = within(card('rack-1')).getByText('Remove it from the machine').closest('details')!
    expect(linux).toHaveTextContent('sudo running-man-worker remove')
    expect(linux).toHaveTextContent('the worker’s own user')
    expect(linux).toHaveTextContent('Docker is left as it is.')
  })
})

describe('last check and counts per kind (a host with more than one kind)', () => {
  const check = (overrides: Partial<NonNullable<NonNullable<OfferingView['own']>['check']>> = {}) => ({ pass: true, imageRef: 'ghcr.io/actions/actions-runner:latest', imageId: null, imageUser: 'runner', at: NOW - 60_000, reasons: [], stale: false, ...overrides })
  const own = (active: number, overrides: Partial<NonNullable<OfferingView['own']>> = {}): NonNullable<OfferingView['own']> => ({
    check: check(),
    counts: { records: { active, at: NOW }, github: { owned: active, unrecognised: 0, at: NOW }, host: { containers: active, at: NOW, ok: true }, agree: true },
    cannotAsk: false,
    ...overrides,
  })
  /** The facts of one kind's capacity card, by their terms. */
  const facts = (kind: string) => {
    const capacity = [...card('Build Mac').querySelectorAll('section.offering')].find((section) => section.querySelector('.eyebrow')!.textContent === `Capacity · ${kind}`)!
    return Object.fromEntries([...capacity.querySelectorAll('dl.facts > div')].map((line) => [line.querySelector('dt')!.textContent, line.querySelector('dd')!.textContent]))
  }

  it('with one kind the card is unchanged: the machine’s block has the one last check and the one counts panel, and the kind’s card has neither', () => {
    show(snapshot({ hosts: [hostView()] }))
    expect(Object.keys(facts('Linux ARM64 in a container'))).toEqual(['Wanted', 'Confirmed by the Mac', 'Actual', 'Slots occupied', 'Host maximum'])
    expect(within(card('Build Mac')).getAllByText('Last check', { ignore: 'script' })).toHaveLength(1)
    expect(within(card('Build Mac')).getAllByRole('heading', { name: /^Counts/, hidden: true })).toHaveLength(1)
  })

  it('with two kinds each kind’s card says its own last check and its own counts, and the host’s block still gives the whole', () => {
    const failed = check({ pass: false, imageRef: 'sbx-template', at: NOW - 5_000, reasons: ['tool_missing: sbx was not found.'] })
    show(snapshot({ hosts: [hostView({ offerings: [
      offeringView({ own: own(2) }),
      engineOffering({ own: own(1, { check: failed, counts: { records: { active: 1, at: NOW }, github: { owned: 0, unrecognised: 0, at: NOW }, host: { containers: 1, at: NOW, ok: true }, agree: false } }) }),
    ] })] }))
    const container = facts('Linux ARM64 in a container')
    expect(container['Last check']).toBe(`passed · ghcr.io/actions/actions-runner:latest · ${formatTime(NOW - 60_000)}`)
    expect(container['Counts']).toBe('records 2 · GitHub 2 · the Mac 2 agree')
    const engine = facts('Linux ARM64 engine runner (Docker Sandboxes)')
    expect(engine['Last check']).toBe(`failed · sbx-template · ${formatTime(NOW - 5_000)}tool_missing: sbx was not found.`)
    expect(engine['Counts']).toBe('records 1 · GitHub 0 · the Mac 1 disagree')
    // The machine's own block is as it was.
    expect(within(card('Build Mac')).getAllByRole('heading', { name: /^Counts/, hidden: true })).toHaveLength(1)
  })

  it('a kind that could not be asked says so: its count on the host is not known, and its runner reads "not confirmed" with the reason', () => {
    const why = 'Build Mac could not ask what runs this kind at its last list: its runners are as last known, not confirmed.'
    const silent = own(1, { cannotAsk: true, check: null, counts: { records: { active: 1, at: NOW }, github: null, host: null, agree: null } })
    show(snapshot({
      hosts: [hostView({ offerings: [offeringView({ own: own(1) }), engineOffering({ own: silent })] })],
      runners: [runnerView({ id: 'rnr_1', name: 'rm-a' }), runnerView({ id: 'rnr_2', name: 'rm-b', offering: 'linux/arm64/sbx-sandbox', display: 'idle' })],
    }))
    const engine = facts('Linux ARM64 engine runner (Docker Sandboxes)')
    expect(engine['Last check']).toBe('none yet')
    expect(engine['Counts']).toBe(`records 1 · GitHub not known · the Mac not known cannot compare${why}`)
    const line = (name: string) => screen.getByRole('link', { name, hidden: true }).closest('li')!
    expect(line('rm-b').querySelector('.runner-line-state')).toHaveTextContent(`not confirmed: last known idle. ${why}`)
    expect(line('rm-b').querySelector('.runner-line-state .status')).toHaveAttribute('title', `Last known idle. ${why}`)
    // The reason is in sight once, above that kind's runners; the other kind's runner is as it is.
    expect(line('rm-b').parentElement!.querySelector('.runner-kind-head')).toHaveTextContent(`Linux ARM64 engine runner (Docker Sandboxes) · ${why}`)
    expect(line('rm-a').querySelector('.runner-line-state')).toHaveTextContent(/^idle$/)
    expect(line('rm-a').parentElement!.querySelector('.runner-kind-head')).toHaveTextContent(/^Linux ARM64 in a container$/)
  })
})
