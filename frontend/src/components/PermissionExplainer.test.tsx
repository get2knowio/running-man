import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { permissions } from '../test/fixtures'
import PermissionExplainer from './PermissionExplainer'

afterEach(cleanup)

const note = () => screen.getByRole('note', { name: 'Permission for the cloud switch' })

describe('the permission explainer', () => {
  it('says nothing when the App may change the variable', () => {
    const { container } = render(<PermissionExplainer access="write" variableName="RUNNING_MAN_RUNS_ON" permissions={permissions()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it.each(['none', 'read', 'unknown'] as const)('with access %s: names the permission as GitHub shows it, how far it reaches, and what Running Man does with it', (access) => {
    render(<PermissionExplainer access={access} variableName="CI_RUNS_ON" permissions={null} />)
    expect(note()).toHaveClass('message-warning')
    expect(note()).toHaveTextContent('Repository permissions → Variables: Read and write')
    expect(note()).toHaveTextContent('every Actions variable of the repositories the App is installed on, not only Running Man\'s')
    expect(note()).toHaveTextContent('only the one variable CI_RUNS_ON of the connected repository')
    expect(note()).toHaveTextContent('Variables are not secrets, and this permission gives no access to secrets.')
    expect(note()).toHaveTextContent('Running Man notices the grant within two minutes, or at once with "Check now".')
  })

  it('says what does not work without it, and that everything else does', () => {
    render(<PermissionExplainer access="none" variableName="RUNNING_MAN_RUNS_ON" permissions={permissions({ actions_variables: 'not_requested' })} />)
    expect(note()).toHaveTextContent('the cloud switch cannot be read or changed. Everything else works as before.')
    expect(note()).toHaveTextContent('The App does not request it yet. Its owner adds it in GitHub, then each account approves it')
    expect(note()).toHaveTextContent('The App does not need to be re-created.')
  })

  it('tells a request awaiting approval apart from one never made', () => {
    render(<PermissionExplainer access="none" variableName="RUNNING_MAN_RUNS_ON" permissions={permissions({ actions_variables: 'approval_pending' })} />)
    expect(note()).toHaveTextContent('The App already requests it. The account where it is installed has not approved the request yet')
    expect(note()).not.toHaveTextContent('does not request it yet')
  })
})
