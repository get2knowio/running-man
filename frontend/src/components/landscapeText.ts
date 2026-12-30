import type { LandscapeSender, LandscapeView, TargetView } from '../../../shared/snapshot'

/** "1 host", "3 hosts". */
export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** How long ago, in the one unit that fits: "under a minute", "6 min", "3 h", "2 d". */
export function ago(since: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - since) / 60_000)
  if (minutes < 1) return 'under a minute'
  if (minutes < 120) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} d`
}

/** "2 busy · 1 starting · 1 idle": only what there is, and "none" when there is nothing. */
export function runnersText(runners: { busy: number; idle: number; starting: number }): string {
  const parts = [runners.busy ? `${runners.busy} busy` : null, runners.starting ? `${runners.starting} starting` : null, runners.idle ? `${runners.idle} idle` : null].filter(Boolean)
  return parts.length ? parts.join(' · ') : 'none'
}

/**
 * What the header states: the whole landscape in one line, with no repository's or account's name in it.
 * With one account the word "account" introduces nothing.
 */
export function landscapeLede({ totals }: Pick<LandscapeView, 'totals'>): string {
  const runners = totals.wanted === totals.runners ? count(totals.runners, 'runner') : `${totals.runners} of ${totals.wanted} runners wanted`
  const served =
    totals.repositories === 0
      ? 'no repository served'
      : totals.accounts > 1
        ? `${totals.repositories} repositories of ${totals.accounts} accounts`
        : count(totals.repositories, 'repository', 'repositories')
  return [count(totals.hosts, 'host'), runners, served].join(' · ')
}

/** How an account's repositories reach the pool, and through which App. */
export function howReached(target: Pick<TargetView, 'kind' | 'accountType' | 'group' | 'through'>, sender: Pick<LandscapeSender, 'app'> | null): string {
  const who = target.accountType === 'Organization' || target.kind === 'organization' ? 'organization' : target.accountType === 'User' ? 'personal account' : null
  const how = target.kind === 'organization' ? `runner group ${target.group?.name || '(not created yet)'}` : who === 'organization' ? 'this repository on its own' : 'registered with the repository'
  // Where the App is installed on another account than the repository's owner, a tag beside this says so.
  const app = sender?.app.slug && !target.through ? `App ${sender.app.slug}` : null
  return [who, how, app].filter(Boolean).join(' · ')
}
