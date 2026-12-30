import type { LandscapeView } from '../../../shared/snapshot'

/** What the page shows: everything, one account, or one repository. A filter, never a setting. */
export type Scope = { kind: 'all' } | { kind: 'account'; account: string } | { kind: 'repository'; repository: string }

export const SCOPE_KEY = 'running-man.scope'
export const scopeValue = (scope: Scope): string => (scope.kind === 'all' ? '' : scope.kind === 'account' ? `account:${scope.account}` : `repository:${scope.repository}`)

/** A scope as the address holds it; `all` for anything that is not one. */
export function parseScope(value: string | null): Scope {
  if (value?.startsWith('account:') && value.length > 8) return { kind: 'account', account: value.slice(8) }
  if (value?.startsWith('repository:') && value.length > 11) return { kind: 'repository', repository: value.slice(11) }
  return { kind: 'all' }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The targets a scope leaves; null for everything, and for a scope that names nothing served (`known` says which). */
export function targetsIn(scope: Scope, landscape: Pick<LandscapeView, 'senders'>): { only: ReadonlySet<string> | null; known: boolean } {
  if (scope.kind === 'all') return { only: null, known: true }
  const ids = landscape.senders.flatMap((sender) =>
    sender.targets
      .filter((target) => (scope.kind === 'account' ? same(sender.account, scope.account) : target.repositories.some((repo) => same(repo.fullName, scope.repository))))
      .map((target) => target.id),
  )
  return ids.length > 0 ? { only: new Set(ids), known: true } : { only: null, known: false }
}
