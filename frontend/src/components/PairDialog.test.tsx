import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import HostList from './HostList'
import { ApiError, apiFetch } from '../api/client'
import { AppStateContext } from '../context/appStateStore'
import { hostView, linuxHost, snapshot } from '../test/fixtures'
import { WithState } from '../test/WithState'
import type { Snapshot } from '../../../shared/snapshot'

vi.mock('../api/client', async (original) => ({ ...(await original<typeof import('../api/client')>()), apiFetch: vi.fn() }))

beforeEach(() => {
  vi.mocked(apiFetch).mockReset()
})
afterEach(cleanup)

const LINE = (check: string, pair = "RUNNING_MAN_PAIR='rmpair1.abc' ") =>
  `d=$(mktemp -d) && curl -fsSL -o "$d/install.sh" https://github.com/get2knowio/running-man/releases/download/v0.8.0/install.sh && echo "${'a'.repeat(64)}  $d/install.sh" | ${check} >/dev/null && RUNNING_MAN_SUMS=${'b'.repeat(64)} ${pair}sh "$d/install.sh"`
const SETUP = {
  available: true as const,
  version: '0.8.0',
  scriptUrl: 'https://github.com/get2knowio/running-man/releases/download/v0.8.0/install.sh',
  scriptSha256: 'a'.repeat(64),
  sumsSha256: 'b'.repeat(64),
  oneLine: { linux: LINE('sha256sum -c -'), macos: LINE('shasum -a 256 -c -') },
  askOnMachine: { linux: LINE('sha256sum -c -', ''), macos: LINE('shasum -a 256 -c -', '') },
}
const OFFER = { command: 'running-man-worker pair', setup: SETUP, token: 'rmpair1.abc', expiresAt: 0, name: null, deploymentLabel: 'running-man-mac', extraLabels: [] as string[] }
/** The dialog as the host list opens it. */
const show = (value: Snapshot) => render(<WithState initial={value}><HostList /></WithState>)

describe('pairing', () => {
  it('asks for a name and a label with the server’s defaults, then shows the one-time command and its expiry', async () => {
    vi.mocked(apiFetch).mockResolvedValue(OFFER)
    show(snapshot({ hosts: [] }))
    fireEvent.click(screen.getByRole('button', { name: 'Pair a runner host' }))
    const dialog = await screen.findByRole('dialog', { name: 'Pair a runner host' })
    // A card clips what is inside it.
    expect(dialog.closest('.card')).toBeNull()
    expect(within(dialog).getByLabelText(/^Label/)).toHaveAttribute('placeholder', 'running-man-mac')
    expect(dialog).toHaveTextContent('No macOS jobs.')
    expect(apiFetch).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show the pairing command' }))
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByLabelText('Setup command').textContent).toBe(SETUP.oneLine.linux))
    // Nothing typed: nothing is asked for, and the server chooses.
    expect(apiFetch).toHaveBeenCalledWith('/api/pairing', { method: 'POST', body: '{}' })
    expect(screen.getByRole('dialog')).toHaveTextContent(/expires at/i)
    expect(within(screen.getByRole('dialog')).getByText('Name').nextElementSibling).toHaveTextContent('the machine’s own name')
    expect(within(screen.getByRole('dialog')).getByText('Label').nextElementSibling).toHaveTextContent('running-man-mac')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('is offered while hosts are paired, and sends the name and label that were typed', async () => {
    vi.mocked(apiFetch).mockResolvedValue({ ...OFFER, name: 'rack-01', deploymentLabel: 'rack' })
    show(snapshot({ hosts: [hostView()] }))
    fireEvent.click(screen.getByRole('button', { name: 'Pair a runner host' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText(/^Label/)).toHaveAttribute('placeholder', 'the next free running-man-<n>')
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: ' rack-01 ' } })
    fireEvent.change(within(dialog).getByLabelText(/^Label/), { target: { value: 'rack' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show the pairing command' }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/pairing', { method: 'POST', body: JSON.stringify({ name: 'rack-01', deploymentLabel: 'rack' }) }))
    expect(await screen.findByText('rack')).toBeInTheDocument()
  })

  it('has a field for extra labels: what is typed is sent as a list, and the command page says which the host will carry (#70)', async () => {
    vi.mocked(apiFetch).mockResolvedValue({ ...OFFER, deploymentLabel: 'rm-b', extraLabels: ['team-ci', 'gpu'] })
    show(snapshot({ hosts: [hostView()] }))
    fireEvent.click(screen.getByRole('button', { name: 'Pair a runner host' }))
    const dialog = await screen.findByRole('dialog', { name: 'Pair a runner host' })
    const field = within(dialog).getByLabelText(/^Extra labels/)
    expect(field).toHaveAttribute('placeholder', 'none')
    expect(dialog).toHaveTextContent('several hosts may have the same extra label')
    expect(dialog).toHaveTextContent('the host carries them from its first runner on')
    fireEvent.change(within(dialog).getByLabelText(/^Label/), { target: { value: 'rm-b' } })
    fireEvent.change(field, { target: { value: ' team-ci,  gpu ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show the pairing command' }))
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByLabelText('Setup command').textContent).toBe(SETUP.oneLine.linux))
    expect(apiFetch).toHaveBeenCalledWith('/api/pairing', { method: 'POST', body: JSON.stringify({ deploymentLabel: 'rm-b', extraLabels: ['team-ci', 'gpu'] }) })
    expect(within(screen.getByRole('dialog')).getByText('Extra labels').nextElementSibling).toHaveTextContent('team-ci, gpu')
  })

  it('left empty, no extra labels are asked for, and the command page says none', async () => {
    vi.mocked(apiFetch).mockResolvedValue(OFFER)
    show(snapshot({ hosts: [] }))
    fireEvent.click(screen.getByRole('button', { name: 'Pair a runner host' }))
    const dialog = await screen.findByRole('dialog', { name: 'Pair a runner host' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show the pairing command' }))
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByLabelText('Setup command').textContent).toBe(SETUP.oneLine.linux))
    expect(apiFetch).toHaveBeenCalledWith('/api/pairing', { method: 'POST', body: '{}' })
    expect(within(screen.getByRole('dialog')).getByText('Extra labels').nextElementSibling).toHaveTextContent('none')
  })

  it('shows the server’s refusal of an extra label word for word, as the card does, and keeps what was typed (#70)', async () => {
    vi.mocked(apiFetch).mockRejectedValue(new ApiError(400, 'extra_labels_invalid', '"Linux" cannot be an extra label. An extra label must be 1-64 letters'))
    show(snapshot({ hosts: [hostView()] }))
    fireEvent.click(screen.getByRole('button', { name: 'Pair a runner host' }))
    const dialog = await screen.findByRole('dialog', { name: 'Pair a runner host' })
    fireEvent.change(within(dialog).getByLabelText(/^Extra labels/), { target: { value: 'Linux' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show the pairing command' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('"Linux" cannot be an extra label. An extra label must be 1-64 letters')
    expect(within(dialog).getByLabelText(/^Extra labels/)).toHaveValue('Linux')
  })

  it('shows the server’s refusal of a name or label and keeps what was typed', async () => {
    vi.mocked(apiFetch).mockRejectedValue(new ApiError(409, 'label_taken', 'Build Mac already has the label running-man-mac.'))
    show(snapshot({ hosts: [hostView()] }))
    fireEvent.click(screen.getByRole('button', { name: 'Pair a runner host' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(/^Label/), { target: { value: 'running-man-mac' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show the pairing command' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Build Mac already has the label running-man-mac.')
    expect(within(dialog).getByLabelText(/^Label/)).toHaveValue('running-man-mac')
    expect(dialog).not.toHaveTextContent('running-man-worker pair')
  })

  it('closes itself when the new host appears, so that a redeemed command does not stay on screen', async () => {
    vi.mocked(apiFetch).mockResolvedValue(OFFER)
    let apply: (next: Snapshot) => void = () => {}
    function Live() {
      const [value, set] = useState<Snapshot>(snapshot({ hosts: [hostView()] }))
      apply = set
      return (
        <MemoryRouter>
          <AppStateContext.Provider value={{ snapshot: value, connectionError: null, apply: set }}><HostList /></AppStateContext.Provider>
        </MemoryRouter>
      )
    }
    render(<Live />)
    fireEvent.click(screen.getByRole('button', { name: 'Pair a runner host' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Show the pairing command' }))
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('running-man-worker pair'))
    // An update that adds no host leaves it open.
    act(() => apply(snapshot({ hosts: [hostView({ lastSeenAt: 2 })] })))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    act(() => apply(snapshot({ hosts: [hostView(), linuxHost()] })))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('heading', { name: '0 runners on 2 hosts' })).toBeInTheDocument()
  })

  describe('the setup command (009)', () => {
    const open = async (offer: unknown = OFFER) => {
      vi.mocked(apiFetch).mockResolvedValue(offer)
      show(snapshot({ hosts: [] }))
      fireEvent.click(screen.getByRole('button', { name: 'Pair a runner host' }))
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Show the pairing command' }))
      await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent(/expires at/i))
      return screen.getByRole('dialog')
    }

    it('shows one line for Linux, with one short sentence on what the password is for and what the docker group means', async () => {
      const dialog = await open()
      expect(within(dialog).getByRole('radio', { name: 'Linux' })).toBeChecked()
      expect(within(dialog).getByLabelText('Setup command').textContent).toBe(SETUP.oneLine.linux)
      expect(dialog).toHaveTextContent('Asks for your password once.')
      expect(dialog).toHaveTextContent('whoever can use Docker can take control of the machine')
      // The rest is there, and closed until asked for.
      const more = [...dialog.querySelectorAll('details')]
      expect(more.map((entry) => entry.querySelector('summary')!.textContent)).toEqual(['What the command does', 'Without the code in the command', 'A worker that is already on the machine'])
      expect(more.every((entry) => !entry.open)).toBe(true)
      expect(more[0]).toHaveTextContent('This server sends nothing that is run.')
      expect(more[0]).toHaveTextContent(SETUP.scriptSha256)
    })

    it('switches to the macOS line, which checks with shasum and asks for no password', async () => {
      const dialog = await open()
      fireEvent.click(within(dialog).getByRole('radio', { name: 'macOS' }))
      expect(within(dialog).getByLabelText('Setup command').textContent).toBe(SETUP.oneLine.macos)
      expect(dialog).toHaveTextContent('Needs no password.')
      expect(dialog).not.toHaveTextContent('Asks for your password once.')
    })

    it('copies the line that is shown', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined)
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
      const dialog = await open()
      fireEvent.click(within(dialog).getByRole('radio', { name: 'macOS' }))
      fireEvent.click(within(dialog).getByRole('button', { name: 'Copy command' }))
      expect(writeText).toHaveBeenCalledWith(SETUP.oneLine.macos)
      expect(await within(dialog).findByRole('button', { name: 'Copied' })).toBeInTheDocument()
    })

    it('offers the form without the code, and the command for a worker already there, which never holds the code', async () => {
      const dialog = await open()
      expect(within(dialog).getByLabelText('Setup command without the code').textContent).toBe(SETUP.askOnMachine.linux)
      expect(within(dialog).getByLabelText('Setup command without the code')).not.toHaveTextContent('rmpair1.abc')
      expect(dialog).toHaveTextContent('Run running-man-worker pair there and paste this code when it asks.')
      // The by-hand command is the prompt form: the code is shown apart, and is in no line that is run but the setup line's environment.
      expect(dialog).toHaveTextContent('typed after the command, other users of the machine could read it, and the worker refuses it')
      expect(dialog.textContent).not.toMatch(/running-man-worker (pair|setup)[^.]*rmpair1\./)
      for (const code of dialog.querySelectorAll('code')) expect(code.textContent).not.toContain('rmpair1.')
    })

    it('keeps the keyboard in the dialog when the form gives way to the command, and gives it back to the button that opened it', async () => {
      vi.mocked(apiFetch).mockResolvedValue(OFFER)
      show(snapshot({ hosts: [] }))
      const opener = screen.getByRole('button', { name: 'Pair a runner host' })
      opener.focus()
      fireEvent.click(opener)
      const submit = within(await screen.findByRole('dialog')).getByRole('button', { name: 'Show the pairing command' })
      // As a keyboard user has it: the button that is pressed holds the focus, and is gone a moment later.
      submit.focus()
      fireEvent.click(submit)
      await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent(/expires at/i))
      const dialog = screen.getByRole('dialog')
      expect(dialog.contains(document.activeElement)).toBe(true)
      // And for the page without a line to run.
      fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }))
      expect(document.activeElement).toBe(opener)
    })

    it('says where the pasted line stays, beside the form that keeps the code out of the shell’s history', async () => {
      const dialog = await open()
      const without = [...dialog.querySelectorAll('details')].find((entry) => entry.querySelector('summary')!.textContent === 'Without the code in the command')!
      expect(without).toHaveTextContent('A pasted line stays in the history of the shell it was pasted into, the code with it.')
      expect(without).toHaveTextContent('This form keeps it out of the history as well')
    })

    it('a server not built from a release says so and shows the code to paste, with no line to run', async () => {
      const dialog = await open({ ...OFFER, setup: { available: false, unavailableReason: 'This server was not built from a release, so it has no checksum to state. Use the steps by hand.', version: '0.8.0' } })
      expect(dialog).toHaveTextContent('This server was not built from a release')
      expect(within(dialog).queryByLabelText('Setup command')).toBeNull()
      expect(within(dialog).getByLabelText('Pairing code')).toHaveTextContent('rmpair1.abc')
      expect(within(dialog).getByRole('button', { name: 'Copy code' })).toBeInTheDocument()
      expect(dialog.querySelector('[role="radiogroup"]')).toBeNull()
    })
  })
})
