import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { InstallationsView } from '../api/cloud'
import { fakeCloudApi, installationsView, permissions } from '../test/fixtures'
import InstallationsSection from './InstallationsSection'

afterEach(cleanup)

const OTHER = { id: 8, account: 'alice', accountType: 'User' as const, repositorySelection: 'all' as const, suspended: false, inUse: false, accepted: false, permissions: permissions({ organization_administration: 'not_applicable' }), settingsUrl: 'https://github.com/settings/installations/8' }

async function show(view: Partial<InstallationsView> = {}, heartbeatOn = false) {
  const fake = fakeCloudApi({ installations: installationsView(view) })
  render(<InstallationsSection api={fake.api} connected appCreated owner="octo" heartbeatOn={heartbeatOn} />)
  await screen.findByRole('list', { name: 'Installations' })
  return fake
}

describe('the GitHub App installations', () => {
  it('before anything is installed, offers to create and install the App and asks GitHub nothing', () => {
    const fake = fakeCloudApi()
    render(<InstallationsSection api={fake.api} connected={false} appCreated={false} owner={null} />)
    expect(screen.getByText('Not installed.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Create and install GitHub App' })).toHaveAttribute('href', '/github-app/new')
    expect(fake.calls).toEqual([])
  })

  it('at first creation, takes the organization that is to own the App and starts the creation under it', () => {
    render(<InstallationsSection api={fakeCloudApi().api} connected={false} appCreated={false} owner={null} />)
    const field = screen.getByLabelText(/^Owned by organization/)
    expect(field).toHaveAttribute('placeholder', 'your own account')
    expect(screen.getByText(/a private App can be installed only on the account that owns it/)).toBeInTheDocument()
    expect(screen.getByText(/Leave empty to create it under your own account\./)).toBeInTheDocument()
    fireEvent.change(field, { target: { value: '  my-org ' } })
    expect(screen.getByRole('link', { name: 'Create and install GitHub App' })).toHaveAttribute('href', '/github-app/new?owner=my-org')
    fireEvent.change(field, { target: { value: '' } })
    expect(screen.getByRole('link', { name: 'Create and install GitHub App' })).toHaveAttribute('href', '/github-app/new')
  })

  it('once the App exists and is only to be installed, asks for no owner: the App already has one', () => {
    render(<InstallationsSection api={fakeCloudApi().api} connected={false} appCreated owner={null} />)
    expect(screen.getByRole('link', { name: 'Install GitHub App' })).toHaveAttribute('href', '/github-app/new')
    expect(screen.queryByLabelText(/^Owned by organization/)).toBeNull()
  })

  it('re-creating takes the organization too, next to the button', async () => {
    await show()
    const field = screen.getByLabelText(/^Owned by organization/)
    fireEvent.change(field, { target: { value: 'my-org' } })
    const recreate = screen.getByRole('link', { name: 'Re-create GitHub App' })
    expect(recreate).toHaveAttribute('href', '/github-app/new?recreate=1&owner=my-org')
    // Still the last thing on the page, after the field that belongs to it.
    expect(field.compareDocumentPosition(recreate) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it.each(['two words', '-lead', '../evil', 'org?recreate=0', 'a/b'])('a name the server would refuse (%s) is said to be none, and leads nowhere', async (name) => {
    await show()
    fireEvent.change(screen.getByLabelText(/^Owned by organization/), { target: { value: name } })
    expect(screen.getByRole('alert')).toHaveTextContent('That is not the name of a GitHub organization')
    const recreate = screen.getByRole('link', { name: 'Re-create GitHub App' })
    expect(recreate).not.toHaveAttribute('href')
    expect(recreate).toHaveAttribute('aria-disabled', 'true')
    fireEvent.change(screen.getByLabelText(/^Owned by organization/), { target: { value: 'my-org' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('lists every installation with its account, kind, selection and whether it is in use', async () => {
    await show({ installations: [installationsView().installations[0]!, OTHER, { ...OTHER, id: 9, account: 'third', accepted: true }, { ...OTHER, id: 10, account: 'fourth', accepted: true, suspended: true }] })
    const items = within(screen.getByRole('list', { name: 'Installations' })).getAllByRole('listitem').filter((item) => item.parentElement?.getAttribute('aria-label') === 'Installations')
    expect(items[0]).toHaveTextContent('octo · organization · selected repositories · in use')
    expect(items[1]).toHaveTextContent('alice · personal account · all repositories · not in use')
    expect(items[2]).toHaveTextContent('third · personal account · all repositories · accepted, not in use')
    expect(items[3]).toHaveTextContent('fourth · personal account · all repositories · suspended, not in use')
    expect(screen.getByText('Only the installation that covers the connected repository is in use. Every other one is listed and never acted on.')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'GitHub App' })).toHaveTextContent('The App running-man-test is owned by octo (an organization).')
  })

  it('groups permissions by what they are for, with a distinct message for each status', async () => {
    await show({ installations: [{ ...installationsView().installations[0]!, permissions: permissions({ actions_variables: 'approval_pending', organization_administration: 'not_requested' }) }, OTHER] })
    const first = within(screen.getByRole('list', { name: 'Installations' })).getAllByRole('listitem')[0]!
    expect(first).toHaveTextContent('Needed for runners:')
    expect(first).toHaveTextContent('Repository permissions → Administration: Read and write: granted')
    expect(first).toHaveTextContent('Needed for the cloud switch:')
    expect(first).toHaveTextContent('Repository permissions → Variables: Read and write: requested by the App; this account has not approved it yet')
    expect(first).toHaveTextContent('Optional, for reading spend through the App:')
    expect(first).toHaveTextContent('Organization permissions → Administration: Read-only: not requested by the App (it is optional and off by default)')
    expect(screen.getByText(/Organization permissions → Administration: Read-only: does not apply: only an organization has it/)).toBeInTheDocument()
    // Awaiting approval: where to approve, and that nothing is lost meanwhile.
    const pending = within(first).getByText(/octo must approve the permissions the App now requests\. Until then this installation keeps its present permissions\./)
    expect(pending).toHaveClass('message-warning')
    expect(within(first).getByRole('link', { name: "Review the request on the installation's page in GitHub" })).toHaveAttribute('href', 'https://github.com/organizations/octo/settings/installations/7')
  })

  it('when the App does not request a needed permission, guides to adding it without re-creating the App', async () => {
    await show({ installations: [{ ...installationsView().installations[0]!, permissions: permissions({ actions_variables: 'not_requested' }) }] })
    const note = screen.getByRole('note', { name: 'Adding a permission' })
    expect(note).toHaveTextContent('The App does not request: Repository permissions → Variables: Read and write. It can be added without re-creating the App:')
    expect(note).toHaveTextContent("Only the App's owner (octo) can change its permissions, in GitHub")
    expect(note).toHaveTextContent('Each account where the App is installed must then approve the request')
    expect(note).toHaveTextContent('Until then each installation keeps its present permissions')
    expect(note).toHaveTextContent('Running Man shows the permission as granted once GitHub reports it.')
    expect(within(note).getByRole('link', { name: "Open the App's permissions" })).toHaveAttribute('href', 'https://github.com/organizations/octo/settings/apps/running-man-test/permissions')
    expect(note).toHaveTextContent('GitHub did not confirm it')
  })

  it('no App requests the heartbeat permission by default: while the heartbeat is off the list says it is optional, and there is no notice', async () => {
    // The permissions of an App exactly as Running Man creates it.
    await show()
    const first = within(screen.getByRole('list', { name: 'Installations' })).getAllByRole('listitem')[0]!
    expect(first).toHaveTextContent('Repository permissions → Actions: Read-only: granted')
    expect(first).toHaveTextContent('Optional, for the availability heartbeat:')
    expect(first).toHaveTextContent('Repository permissions → Actions: Read and write: not requested by the App (it is optional: only the availability heartbeat, which is off by default, uses it)')
    expect(screen.queryByRole('note', { name: 'Adding a permission' })).toBeNull()
    expect(first.querySelector('.message-warning')).toBeNull()
  })

  it('with the heartbeat turned on, an App that lacks the permission is told that it is optional, what it also allows, and how to add it', async () => {
    await show({ installations: [{ ...installationsView().installations[0]!, permissions: permissions({ 'heartbeat:actions': 'not_requested' }) }] }, true)
    const first = within(screen.getByRole('list', { name: 'Installations' })).getAllByRole('listitem')[0]!
    // Reading Actions, which runners need, is granted; writing, which only the heartbeat needs, is not requested.
    expect(first).toHaveTextContent('Repository permissions → Actions: Read-only: granted')
    expect(first).toHaveTextContent('Optional, for the availability heartbeat:')
    expect(first).toHaveTextContent('Repository permissions → Actions: Read and write: not requested by the App (it is optional: only the availability heartbeat, which is off by default, uses it)')
    const note = screen.getByRole('note', { name: 'Adding a permission' })
    expect(note).toHaveClass('message-warning')
    expect(note).toHaveTextContent('Optional: the App does not request Repository permissions → Actions: Read and write, which only the availability heartbeat needs. Everything else works without it. The heartbeat is turned on, and nothing is dispatched until the permission is added; turn the heartbeat off instead if you would rather the App did not hold it.')
    expect(note).toHaveTextContent('It also allows re-running and cancelling workflow runs, dispatching any workflow that has a workflow_dispatch trigger, and disabling and enabling workflows')
    expect(note).toHaveTextContent('It never re-runs, cancels, disables or dispatches anything else.')
    expect(note).toHaveTextContent('Guard your other dispatchable workflows against a bot')
    expect(note).toHaveTextContent('It can be added without re-creating the App:')
    expect(note).toHaveTextContent("Only the App's owner (octo) can change its permissions, in GitHub")
    // It is not said to be a missing needed permission.
    expect(note).not.toHaveTextContent('The App does not request: ')
  })

  it('with a needed permission missing too, the needed one is named first and the optional one after it', async () => {
    await show({ installations: [{ ...installationsView().installations[0]!, permissions: permissions({ actions_variables: 'not_requested', 'heartbeat:actions': 'not_requested' }) }] }, true)
    const note = screen.getByRole('note', { name: 'Adding a permission' })
    expect(note).toHaveTextContent('The App does not request: Repository permissions → Variables: Read and write. It can be added without re-creating the App:')
    expect(note).toHaveTextContent('Also, optional: the App does not request Repository permissions → Actions: Read and write')
  })

  it('an approval that is pending for the heartbeat permission is asked of the account like any other', async () => {
    await show({ installations: [{ ...installationsView().installations[0]!, permissions: permissions({ 'heartbeat:actions': 'approval_pending' }) }] })
    const first = within(screen.getByRole('list', { name: 'Installations' })).getAllByRole('listitem')[0]!
    expect(first).toHaveTextContent('Repository permissions → Actions: Read and write: requested by the App; this account has not approved it yet')
    expect(within(first).getByText(/octo must approve the permissions the App now requests\./)).toHaveClass('message-warning')
    expect(screen.queryByRole('note', { name: 'Adding a permission' })).toBeNull()
  })

  it('shows no such guidance when everything needed is granted; the optional permission is never asked for', async () => {
    await show()
    expect(screen.queryByRole('note', { name: 'Adding a permission' })).toBeNull()
  })

  it('an installation is only used after the operator accepts it as theirs', async () => {
    const fake = await show({ installations: [installationsView().installations[0]!, OTHER] })
    expect(screen.getByText("Running Man asks GitHub nothing about this installation's repositories until you accept it as yours.")).toBeInTheDocument()
    fake.state.installations = installationsView({ installations: [installationsView().installations[0]!, { ...OTHER, accepted: true }] })
    fireEvent.click(screen.getByRole('button', { name: 'This is mine: accept alice' }))
    await waitFor(() => expect(fake.called('acceptInstallation')).toEqual([[8]]))
    expect(await screen.findByText('accepted, not in use')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'This is mine: accept alice' })).toBeNull()
  })

  it('offers installing on another account, and says what to do when the App is restricted to its owner', async () => {
    await show()
    expect(screen.getByRole('link', { name: 'Install on another account' })).toHaveAttribute('href', '/github-app/install')
    // An App of an earlier release: not known, and how to find out.
    expect(screen.getByText(/Running Man does not know whether this App may be installed outside octo: it was created by an earlier release\./)).toBeInTheDocument()
    const note = screen.getByRole('note', { name: 'Installing an App restricted to its owner' })
    expect(note).toHaveTextContent('Make the App installable by any account')
    expect(note).toHaveTextContent('This cannot be undone once another account has installed it.')
    expect(note).toHaveTextContent('Move the App to the organization')
    expect(note).toHaveTextContent('Re-create the App, either as installable by any account or owned by the organization.')
    expect(note).toHaveTextContent("Only the App's owner can do the first two, in GitHub. Running Man cannot do them.")
  })

  it('says who owns a restricted App, and that a public one gives others nothing here', async () => {
    await show({ app: { ...installationsView().app, createdPublic: false } })
    expect(screen.getByText('This App was created as installable only by octo.')).toBeInTheDocument()
    cleanup()
    await show({ app: { ...installationsView().app, createdPublic: true } })
    expect(screen.getByText(/Others can install it too; such installations give them nothing in this Running Man/)).toBeInTheDocument()
    expect(screen.queryByRole('note', { name: 'Installing an App restricted to its owner' })).toBeNull()
  })

  it('names installations that are gone, and says when GitHub could not be asked again', async () => {
    await show({ fresh: false, gone: [{ id: 9, account: 'left-org' }] })
    expect(screen.getByText(/No longer installed, and never used: left-org\./)).toHaveClass('message-warning')
    expect(screen.getByText(/GitHub could not be asked again just now/)).toBeInTheDocument()
  })

  it('keeps re-creating the App available, last and worded as the last resort', async () => {
    await show({ installations: [{ ...installationsView().installations[0]!, permissions: permissions({ actions_variables: 'not_requested' }) }] })
    const recreate = screen.getByRole('link', { name: 'Re-create GitHub App' })
    expect(recreate).toHaveAttribute('href', '/github-app/new?recreate=1')
    expect(screen.getByRole('heading', { name: 'Last resort' })).toBeInTheDocument()
    expect(screen.getByText(/Use it only when the paths above do not work\./)).toBeInTheDocument()
    // After every other path on the page.
    for (const earlier of [screen.getByRole('note', { name: 'Adding a permission' }), screen.getByRole('link', { name: 'Install on another account' })]) {
      expect(earlier.compareDocumentPosition(recreate) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })

  it('still shows the last resort when GitHub cannot list the installations', async () => {
    const fake = fakeCloudApi()
    fake.failures.set('getInstallations', new Error('GitHub could not be asked.'))
    render(<InstallationsSection api={fake.api} connected appCreated owner="octo" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('GitHub could not be asked.')
    expect(screen.getByText('Installed on octo.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Re-create GitHub App' })).toBeInTheDocument()
  })

  it('says what a return from GitHub means, and acts on nothing because of it', async () => {
    const fake = fakeCloudApi()
    render(<InstallationsSection api={fake.api} connected appCreated owner="octo" search="?github_app_installed=1" />)
    expect(await screen.findByRole('status')).toHaveTextContent('The App was installed on another account. It is listed below and is not used until you accept it as yours.')
    await screen.findByRole('list', { name: 'Installations' })
    expect(fake.calls.map(([name]) => name)).toEqual(['getInstallations'])
    cleanup()
    render(<InstallationsSection api={fakeCloudApi().api} connected appCreated owner="octo" search="?github_app_updated=1" />)
    expect(await screen.findByRole('status')).toHaveTextContent('GitHub reports a change to an installation.')
  })
})
