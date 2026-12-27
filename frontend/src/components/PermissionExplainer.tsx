import type { Access, PermissionComparison } from '../../../shared/cloud'
import More from './More'

interface Props {
  access: Access
  variableName: string
  /** For the installation in use; null until GitHub has been asked. */
  permissions: PermissionComparison[] | null
}

/** What the Variables permission is, what Running Man does with it, and how it is granted without re-creating the App (FR-024, FR-064). */
export default function PermissionExplainer({ access, variableName, permissions }: Props) {
  if (access === 'write') return null
  const needed = permissions?.find((permission) => permission.group === 'switch') ?? null
  return (
    <div className="message message-warning message-flush" role="note" aria-label="Permission for the cloud switch">
      {access === 'read'
        ? 'The GitHub App may read Actions variables but not change them: the state is shown, and changes are not offered.'
        : access === 'unknown'
          ? 'Running Man has not yet learned whether the GitHub App may read Actions variables.'
          : 'The GitHub App may not read Actions variables, so the cloud switch cannot be read or changed. Everything else works as before.'}
      <More label="What this permission allows, and how it is granted">
      <ul>
        <li>
          The permission, as GitHub shows it: <strong>{needed?.label ?? 'Repository permissions → Variables: Read and write'}</strong>.
        </li>
        <li>It allows creating, changing and deleting every Actions variable of the repositories the App is installed on, not only Running Man's.</li>
        <li>
          Running Man reads, writes and removes only the one variable <code>{variableName}</code> of the connected repository.
        </li>
        <li>Variables are not secrets, and this permission gives no access to secrets.</li>
        {needed?.status === 'approval_pending' && (
          <li>The App already requests it. The account where it is installed has not approved the request yet: approve it in Settings → GitHub App installations.</li>
        )}
        {needed?.status === 'not_requested' && (
          <li>The App does not request it yet. Its owner adds it in GitHub, then each account approves it: Settings → GitHub App installations says where. The App does not need to be re-created.</li>
        )}
        <li>Running Man notices the grant within two minutes, or at once with "Check now".</li>
      </ul>
      </More>
    </div>
  )
}
