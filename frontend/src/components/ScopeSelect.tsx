import type { LandscapeView } from '../../../shared/snapshot'

import { parseScope, scopeValue, targetsIn, type Scope } from './scope'

/** "Show": everything, an account, or a repository. Absent while one repository is served: there is nothing to choose. */
export default function ScopeSelect({ landscape, scope, onChange }: { landscape: LandscapeView; scope: Scope; onChange: (scope: Scope) => void }) {
  if (landscape.totals.repositories <= 1) return null
  const known = targetsIn(scope, landscape).known
  return (
    <label className="scope">
      <span>Show</span>
      <select className="input" value={known ? scopeValue(scope) : ''} onChange={(event) => onChange(parseScope(event.target.value))}>
        <option value="">Everything</option>
        {landscape.senders.map((sender) => (
          <optgroup key={sender.account} label={sender.account}>
            {landscape.totals.accounts > 1 && <option value={`account:${sender.account}`}>All of {sender.account}</option>}
            {sender.targets.flatMap((target) => target.repositories).map((repo) => <option key={repo.id} value={`repository:${repo.fullName}`}>{repo.fullName}</option>)}
          </optgroup>
        ))}
      </select>
    </label>
  )
}
