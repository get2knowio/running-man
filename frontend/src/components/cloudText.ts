import type { CloudEventView, CloudWarning, DestinationView, NotLookedAt, OwnReason, SpendMissing, StateView, ValueView } from '../../../shared/cloud-view'
import { formatTime } from './format'
import { ARCH, BASIS, formatDuration, formatMinutes, formatMoney } from './money'

/** Why the jobs of a repository served are not being looked at. */
export const NOT_LOOKED_AT: Record<NotLookedAt, string> = {
  app_not_installed: 'its GitHub App is not installed',
  installation_suspended: 'the installation of the App on its account is suspended',
  installation_unreachable: 'the installation of the App on its account does not answer',
  being_removed: 'its account is being removed',
}

/** Repositories not being looked at, each with why, as one phrase. */
export const notLookedAtText = (repositories: ReadonlyArray<{ repository: string; reason: NotLookedAt; since?: number }>) =>
  repositories.map((entry) => `${entry.repository} (${entry.since === undefined ? '' : `since ${formatTime(entry.since)}: `}${NOT_LOOKED_AT[entry.reason] ?? 'not reachable'})`).join(', ')

/** How many repositories are counted: those served now, and apart from them those no longer served whose jobs of the period stay counted. */
export function countedText(counted: ReadonlyArray<{ served: boolean }>): string {
  const served = counted.filter((entry) => entry.served).length
  const earlier = counted.length - served
  const now = `${served} ${served === 1 ? 'repository' : 'repositories'} served`
  return earlier === 0 ? now : `${now} and ${earlier} no longer served`
}

/** One thing that belongs in the total and is not in it, in words. */
export function missingText(gap: SpendMissing): string {
  if (gap.kind === 'observation_behind') return `Jobs of ${gap.repository} have not all been looked at since ${formatTime(gap.since)}: its part of an estimate may be short.`
  if (gap.kind === 'not_observed_yet') return `${gap.repository} has not been looked at yet: none of its jobs is counted so far.`
  if (gap.kind === 'not_looked_at') return `${gap.repository} is not being looked at${gap.since === undefined ? '' : ` since ${formatTime(gap.since)}`}: ${NOT_LOOKED_AT[gap.reason] ?? 'it cannot be reached'}. Whatever runs in it now is not counted.`
  const where = gap.readFor === null ? 'GitHub’s figures were read for an account that is no longer connected.' : `GitHub’s figures are read for the account ${gap.readFor} only.`
  return `${gap.name}: ${where} ${formatMinutes(gap.minutes)} observed in ${gap.repositories.join(', ')} ${gap.minutes === 1 ? 'is' : 'are'} not in the figure${gap.valueMicros === null ? '' : ` (about ${formatMoney(gap.valueMicros)} at the rate you declared)`}.`
}

/** Everything that keeps a total from being complete, one line each: what could not be counted, and destinations whose spend is unknown. */
export const incompleteLines = (missing: readonly SpendMissing[], unknownDestinations: readonly string[]): string[] => [
  ...unknownDestinations.map((name) => `${name}: its spend is unknown, so it is not in the total.`),
  ...missing.map(missingText),
]

const UNKNOWN: Record<string, string> = {
  permission: 'the GitHub App may not read Actions variables',
  never_read: 'GitHub has not been asked yet',
  github_unreachable: 'GitHub could not be reached',
  rate_limited: 'GitHub is limiting requests',
  installation_gone: 'the GitHub App installation is gone',
  repository_gone: 'the repository can no longer be reached',
}

export const unknownReason = (reason: string | undefined) => UNKNOWN[reason ?? ''] ?? 'GitHub could not be read'

/** Where new jobs go, as one short phrase. */
export function valueText(value: ValueView): string {
  if (value.kind === 'own') return 'your own runners'
  if (value.kind === 'destination') return value.name ?? 'a destination'
  return value.usable ? 'labels Running Man does not recognise' : 'nowhere: the value is not a list of labels'
}

/** The headline of the switch. */
export function stateTitle(state: StateView): string {
  if (state.kind === 'unknown') return 'Not known'
  if (state.kind === 'own') return 'Own runners'
  if (state.kind === 'destination') return state.current?.name ?? 'A destination'
  return 'Unrecognised'
}

export function stateSentence(state: StateView, variableName: string): string {
  if (state.kind === 'unknown') {
    // A repository that can no longer be read: what was read before is an earlier reading, and says nothing about now.
    if (state.reason === 'repository_gone' && state.lastKnown) {
      const when = state.readingAt === null ? '' : `, at ${formatTime(state.readingAt)},`
      return `Where new jobs go is not known: ${unknownReason(state.reason)}. An earlier reading${when} showed ${valueText(state.lastKnown)}; it says nothing about now.`
    }
    const last = state.lastKnown ? ` The last reading showed ${valueText(state.lastKnown)}.` : ''
    return `Where new jobs go is not known: ${unknownReason(state.reason)}.${last}`
  }
  const current = state.current!
  if (current.kind === 'own') {
    return current.explicit
      ? `New jobs go to your own runners. The variable ${variableName} holds your own-runner labels.`
      : `New jobs go to your own runners. The variable ${variableName} is not set.`
  }
  if (current.kind === 'destination') return `New jobs go to ${current.name}.`
  return current.usable
    ? `The variable ${variableName} holds labels Running Man does not recognise. New jobs go wherever those labels lead.`
    : `The variable ${variableName} holds something that is not a list of labels. Jobs that read it will fail to start.`
}

export const archText = (destination: Pick<DestinationView, 'declaredArch'>) =>
  destination.declaredArch === 'unstated' ? 'architecture not stated' : `${ARCH[destination.declaredArch]}, declared by you, not measured`

const budgetName = (warning: { budget: string; name: string | null }) => (warning.budget === 'total' ? 'the total budget' : `the budget of ${warning.name ?? 'a removed destination'}`)

export function warningText(warning: CloudWarning): string {
  switch (warning.code) {
    case 'permission_lost':
      return `The GitHub App may no longer read Actions variables. The last reading${warning.readingAt ? `, at ${formatTime(warning.readingAt)},` : ''} did not show your own runners. The state can no longer be read or changed, and a switch-back time or budget action cannot act until the permission returns.`
    case 'jobs_will_fail':
      return 'The variable holds something that is not a list of labels. Jobs that read it will fail to start until it is replaced or removed.'
    case 'on_without_switch_back':
      return `New jobs have gone elsewhere than your own runners since ${formatTime(warning.since)}, with no switch-back time set.`
    case 'switch_back_overdue':
      return warning.canAct
        ? `The switch-back has been due since ${formatTime(warning.since)} and GitHub has not confirmed it. Running Man keeps trying.`
        : `The switch-back has been due since ${formatTime(warning.since)}, and Running Man may not change the variable. Remove it in GitHub, or grant the permission.`
    case 'not_picking_up':
      return `${warning.name} is on, and ${warning.jobs === 1 ? 'a job has' : `${warning.jobs} jobs have`} waited ${formatDuration(warning.waitedMs)} for it${warning.repositories?.length ? ` (in ${warning.repositories.join(', ')})` : ''}. Nothing was switched.`
    case 'cloud_would_help':
      return warning.reason === 'own_job_waiting'
        ? `A job has waited ${formatDuration(warning.waitedMs ?? 0)} for your own runners. A destination would take new jobs; this one stays where it is. Nothing was switched.`
        : 'Your own runners cannot take a job right now. A destination would take new jobs. Nothing was switched.'
    case 'destination_also_served_by_host':
      return `${warning.name} asks for labels that ${warning.hosts.map((host) => host.name).join(' and ')} also ${warning.hosts.length === 1 ? 'carries' : 'carry'} in full, so a job sent there can be taken by your own runner instead. Give the destination a label none of your hosts has.`
    case 'not_routed':
      return `${warning.jobs === 1 ? 'A job' : `${warning.jobs} jobs`} asked for a destination's labels while the switch read "own runners": the workflow named them itself.`
    case 'threshold':
      return `${warning.threshold}% of ${budgetName(warning)} is used: ${formatMoney(warning.figureMicros)} of ${formatMoney(warning.budgetMicros)} (${BASIS[warning.basis]}).`
    case 'over_budget':
      return `${formatMoney(warning.figureMicros)} of ${formatMoney(warning.budgetMicros)}: ${budgetName(warning)} is reached (${BASIS[warning.basis]}). ${
        warning.acted
          ? 'New jobs were switched back to your own runners.'
          : warning.sinceCounting !== undefined && warning.heldUntilMicros !== undefined
            ? `It was reached because every repository served is counted since ${formatTime(warning.sinceCounting)}: ${formatMoney(warning.heldExcessMicros ?? 0)} of the figure had been spent in the other repositories before they were counted${warning.holdSettling ? ' (still being worked out, while each repository is looked at for the first time)' : ''}. Nothing was switched for that alone. Running Man switches back when the figure reaches ${formatMoney(warning.heldUntilMicros)}, or at once if you change this budget${warning.canAct ? '' : ' — though for now it may not change the variable'}. Switch back yourself if new jobs should return to your own runners now.`
            : warning.canAct
              ? 'Nothing was switched.'
              : 'Running Man cannot change the variable (its repository is not connected, or the permission is missing), so nothing was switched.'
      } Figures lag: this is not a cap.`
    case 'observation_behind':
      return `Jobs ${warning.repositories?.length ? `of ${warning.repositories.join(', ')} ` : ''}have not been looked at fully since ${formatTime(warning.since)}. Waiting jobs, own-runner minutes and estimates are incomplete until they have been.`
    case 'not_looked_at':
      return `Not being looked at: ${notLookedAtText(warning.repositories)}. Jobs waiting there are not listed, and whatever runs there is in no estimate: totals are a lower bound until ${warning.repositories.length === 1 ? 'it is' : 'they are'} looked at again.`
  }
}

const who = (event: CloudEventView) =>
  event.cause === 'operator' ? (event.by ? `by ${event.by}` : 'by an operator') : event.cause === 'timer' ? 'by the switch-back time' : event.cause === 'budget' ? 'by the budget action' : event.cause === 'outside' ? 'outside Running Man' : ''

/** One entry of the change record, in words. `names` gives a destination's name by id, removed ones included. */
export function eventText(event: CloudEventView, names: (id: string) => string): string {
  const detail = event.detail as Record<string, any>
  const place = (key: unknown) =>
    key === 'own' ? 'own runners' : key === 'unrecognised' ? 'an unrecognised value' : key === 'not_read' ? 'not read before' : typeof key === 'string' && key.startsWith('dst:') ? names(key.slice(4)) : typeof key === 'string' ? names(key) : 'not known'
  const tail = who(event)
  const withWho = (text: string) => (tail ? `${text}, ${tail}` : text)
  switch (event.type) {
    case 'switch_requested':
      return withWho(`Change to ${place(detail.target)} requested`)
    case 'switch_confirmed':
      return withWho(`GitHub confirmed: new jobs go to ${place(detail.to)}`)
    case 'switch_unconfirmed':
      return `GitHub did not confirm the change to ${place(detail.target)} (${String(detail.reason ?? 'no reason recorded').replaceAll('_', ' ')})`
    case 'switch_refused':
      return withWho('Change refused: GitHub held something other than what was shown')
    case 'external_change':
      return detail.first ? `First reading: the variable already held ${place(detail.to)}, set outside Running Man` : `Changed outside Running Man: from ${place(detail.from)} to ${place(detail.to)}`
    case 'auto_switch_back':
      return detail.outcome === 'done' ? 'Switched back to own runners at the switch-back time' : `Switch-back due and not confirmed (${String(detail.reason ?? 'GitHub did not confirm').replaceAll('_', ' ')})`
    case 'budget_switch_back':
      return `Switched back to own runners: ${detail.budget === 'total' ? 'the total budget' : `the budget of ${names(String(detail.budget))}`} was reached (${formatMoney(Number(detail.figureMicros))} of ${formatMoney(Number(detail.budgetMicros))}, ${BASIS[detail.basis as keyof typeof BASIS] ?? detail.basis})`
    case 'switch_back_time_set':
      return withWho(`Switch-back time set to ${formatTime(Number(detail.at))}`)
    case 'switch_back_time_cleared':
      return withWho('Switch-back time cleared')
    case 'overbudget_confirmed':
      return withWho('Turned on again although a budget was reached')
    case 'threshold_crossed':
      return `${detail.threshold}% of ${detail.budget === 'total' ? 'the total budget' : `the budget of ${names(String(detail.budget))}`} used (${BASIS[detail.basis as keyof typeof BASIS] ?? detail.basis})`
    case 'access_changed':
      return `Access to Actions variables changed from ${detail.from} to ${detail.to}`
    case 'destination_created':
      return withWho(`Destination ${detail.name} defined`)
    case 'destination_updated':
      return withWho(`Destination ${detail.name} changed (${(detail.fields as string[] | undefined)?.join(', ') ?? 'details'})`)
    case 'destination_removed':
      return withWho(`Destination ${detail.name} removed`)
    case 'budget_changed':
      return withWho('Budget settings changed')
    case 'usage_source_changed':
      return withWho('How GitHub figures are read changed')
    case 'credential_saved':
      return withWho('A credential was saved')
    case 'credential_removed':
      return withWho('A credential was removed')
    case 'reading_entered':
      return withWho(`Figures entered for ${detail.name}`)
    case 'variable_name_changed':
      return withWho(`Variable name changed from ${detail.from} to ${detail.to}`)
    case 'installation_accepted':
      return withWho(`Installation on ${detail.account} accepted`)
    case 'repository_left_with_variable':
      return withWho('Repository changed while the variable was left as it was')
    case 'heartbeat_changed':
      if (detail.followed === 'default_branch') return `Availability heartbeat follows the default branch: ${detail.ref}, was ${detail.from}`
      return withWho(detail.enabled ? `Availability heartbeat on: ${detail.workflow} on ${detail.ref}, every ${detail.intervalMinutes} minutes${detail.label ? `, for hosts that carry ${detail.label}` : ''}` : 'Availability heartbeat turned off')
    case 'counting_widened': {
      const held = Array.isArray(detail.heldBudgets) ? (detail.heldBudgets as unknown[]) : []
      const until = Array.isArray(detail.heldUntilMicros) ? (detail.heldUntilMicros as unknown[]) : []
      const budget = (id: unknown) => (id === 'total' ? 'the total budget' : `the budget of ${names(String(id))}`)
      // Nothing rose when a second repository was simply added: only an upgrade finds minutes that were not counted.
      const rose = typeof detail.afterMicros === 'number' && detail.afterMicros !== detail.beforeMicros
      const from = typeof detail.beforeMicros === 'number' ? formatMoney(detail.beforeMicros) : 'unknown'
      const waits = held.map((id, index) => (typeof until[index] === 'number' ? `${budget(id)} until the figure reaches ${formatMoney(until[index] as number)}` : budget(id)))
      return `Every repository served is counted from here on (${detail.repositoriesServed ?? detail.repositories}), where one was before${
        rose ? `: this month's total went from ${from} to ${formatMoney(Number(detail.afterMicros))} without more being spent` : ''
      }${held.length ? `. Reached by that alone, so its switch-back waits: ${waits.join('; ')}, or until the budget is changed` : ''}${
        detail.afterFirstLook === false ? `. Written before ${detail.repositoriesNotLookedAt} of them had been looked at completely` : ''
      }`
    }
    case 'counting_hold_released':
      return withWho(`${detail.budget === 'total' ? 'The total budget' : `The budget of ${names(String(detail.budget))}`} was changed: its switch-back no longer waits on what counting every repository added`)
    default:
      return withWho(event.type.replaceAll('_', ' '))
  }
}

/** How far the figures worked out from observed jobs can be relied on: never "complete" while jobs are not all being looked at. */
export function observationText(completeSince: number | null, behindSince: number | null): string {
  if (completeSince === null) return 'Not observed yet.'
  if (behindSince !== null) {
    return `Incomplete: jobs have not all been looked at since ${formatTime(behindSince)}, so some may be missing. Jobs before ${formatTime(completeSince)} were not observed either.`
  }
  return `Complete since ${formatTime(completeSince)}; incomplete before that: jobs before then were not all observed.`
}

/** Why one host cannot take a job now. */
export const OWN_REASON: Record<OwnReason, string> = {
  not_paired: 'nothing has registered',
  not_in_contact: 'out of contact',
  reconciling: 'being reconciled',
  pool_off: 'not started',
  draining: 'draining',
  held: 'launches are held',
  updating: 'draining for an update of its worker',
  all_busy: 'every runner is busy or still starting',
  nothing_offered: 'it offers nothing this release can run',
}

/** A reason a newer server gives that this page does not know: said plainly, never left blank. */
export const UNKNOWN_REASON = 'for a reason this page does not know (reload it)'
export const ownReason = (reason: OwnReason | null): string => OWN_REASON[reason ?? 'all_busy'] ?? UNKNOWN_REASON
export const poolReason = (reason: OwnReason | null): string => POOL_REASON[reason ?? 'all_busy'] ?? UNKNOWN_REASON

/** Why none of the hosts can: the reason of the host that is nearest to taking one. */
export const POOL_REASON: Record<OwnReason, string> = {
  not_paired: 'nothing has registered',
  not_in_contact: 'no host is in contact',
  reconciling: 'the hosts are being reconciled',
  pool_off: 'nothing is started',
  draining: 'the hosts are draining',
  held: 'launches are held',
  updating: 'a host is draining for an update',
  all_busy: 'every runner is busy or still starting',
  nothing_offered: 'no host offers anything this release can run',
}
