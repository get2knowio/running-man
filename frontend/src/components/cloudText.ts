import type { CloudEventView, CloudWarning, DestinationView, OwnReason, StateView, ValueView } from '../../../shared/cloud-view'
import { formatTime } from './format'
import { ARCH, BASIS, formatDuration, formatMoney } from './money'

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
          : warning.sinceCounting !== undefined
            ? `It was reached when every repository served began to be counted, at ${formatTime(warning.sinceCounting)}; for that alone Running Man does not switch back this month. Nothing was switched: switch back yourself if new jobs should return to your own runners.`
            : warning.canAct
              ? 'Nothing was switched.'
              : 'Running Man may not change the variable, so nothing was switched.'
      } Figures lag: this is not a cap.`
    case 'observation_behind':
      return `Jobs ${warning.repositories?.length ? `of ${warning.repositories.join(', ')} ` : ''}have not been looked at fully since ${formatTime(warning.since)}. Waiting jobs, own-runner minutes and estimates are incomplete until they have been.`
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
      const held = Array.isArray(detail.heldBudgets) && detail.heldBudgets.length > 0
      // Nothing rose when a second repository was simply added: only an upgrade finds minutes that were not counted.
      const rose = typeof detail.afterMicros === 'number' && detail.afterMicros !== detail.beforeMicros
      const from = typeof detail.beforeMicros === 'number' ? formatMoney(detail.beforeMicros) : 'unknown'
      return `Every repository served is counted from here on (${detail.repositories}), where one was before${
        rose ? `: this month's total went from ${from} to ${formatMoney(Number(detail.afterMicros))} without more being spent` : ''
      }${held ? '. A budget this alone reached is not acted on this month' : ''}`
    }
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
  all_busy: 'every runner is busy or still starting',
  nothing_offered: 'it offers nothing this release can run',
}

/** Why none of the hosts can: the reason of the host that is nearest to taking one. */
export const POOL_REASON: Record<OwnReason, string> = {
  not_paired: 'nothing has registered',
  not_in_contact: 'no host is in contact',
  reconciling: 'the hosts are being reconciled',
  pool_off: 'nothing is started',
  draining: 'the hosts are draining',
  held: 'launches are held',
  all_busy: 'every runner is busy or still starting',
  nothing_offered: 'no host offers anything this release can run',
}
