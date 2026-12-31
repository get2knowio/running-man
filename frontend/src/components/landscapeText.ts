import type { LandscapeRepository, LandscapeSender, LandscapeView, TargetView } from '../../../shared/snapshot'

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

/**
 * The one way a figure that is last known, and not of now, is said: "3 waiting, as of 2 h ago". Used wherever a
 * count is shown that was true when something was last looked at: a repository whose account is suspended or does
 * not answer, and the jobs the observer has not got round to during a burst.
 */
export const asOf = (what: string, at: number, now: number): string => `${what}, as of ${ago(at, now)} ago`

/** A job's workflow and its own name, which tells two jobs of one workflow apart: "Build and test · lint". Null when neither is held. */
export const workName = (from: { workflow: string | null; job?: string }): string | null =>
  from.workflow ? (from.job ? `${from.workflow} · ${from.job}` : from.workflow) : (from.job ?? null)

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

/**
 * What a repository was served today, in the day of the clock this page is read on: the quarters of an hour that
 * began at or after its midnight. Every time zone's midnight falls on a quarter, so none is cut in two.
 */
export function servedToday(lately: LandscapeRepository['servedLately'], now: number): { jobs: number; minutes: number } {
  const midnight = new Date(now)
  midnight.setHours(0, 0, 0, 0)
  const today = lately.filter((entry) => entry.at >= midnight.getTime())
  return { jobs: today.reduce((sum, entry) => sum + entry.jobs, 0), minutes: today.reduce((sum, entry) => sum + entry.minutes, 0) }
}

/** How one place of an account reaches the pool, in a few words, for an account that has several. */
export const wayIn = (target: Pick<TargetView, 'kind' | 'group'>): string => (target.kind === 'organization' ? `runner group ${target.group?.name || '(not created yet)'}` : 'on its own')

/** A repository that should be seen without being asked for: jobs waiting, or something said about it. */
export const wantsALook = (repo: LandscapeRepository): boolean => Boolean(repo.waiting) || repo.notLookedAt !== null || repo.noHostOffers.length > 0 || repo.behind
