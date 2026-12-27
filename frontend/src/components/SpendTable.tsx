import type { DestinationSpend, SpendView } from '../../../shared/cloud-view'
import type { UsageFailure } from '../../../shared/spend'
import { observationText } from './cloudText'
import { formatTime } from './format'
import { BASIS, formatMinutes, formatMoney, formatRate } from './money'

const FAILURE: Record<UsageFailure, string> = {
  unreachable: 'the source could not be reached',
  not_permitted: 'the source refused: not permitted',
  refused: 'the source refused the request',
  malformed: 'the source answered with something that is not the expected format',
  wrong_period: 'the source answered for another period',
  currency: 'the source answered in a currency other than US dollars',
  too_large: 'the source answered with too much',
  inconsistent: 'the figures of the source do not add up',
}

const SOURCE: Record<string, string> = {
  github_billing: "GitHub's billing usage",
  http_json: 'the usage address',
  observed: 'worked out by Running Man from the jobs it observed',
}

const TO_KNOW: Record<string, string> = {
  set_a_rate_or_a_source: 'To know it: declare a rate for an estimate, or set a usage source, in Settings.',
  choose_how_github_figures_are_read: "To know it: choose how GitHub's figures are read, in Settings → Usage sources.",
}

function Figure({ entry, repository, observed }: { entry: DestinationSpend; repository: string | null; observed: string }) {
  const { figure } = entry
  if (figure.basis === 'unknown') {
    return (
      <>
        <strong>unknown</strong>
        {entry.estimate.jobs > 0 && ` · ${formatMinutes(entry.estimate.minutes)} observed in ${repository ?? 'the connected repository'}, no rate declared`}
        {entry.toKnow && <div>{TO_KNOW[entry.toKnow]}</div>}
      </>
    )
  }
  return (
    <>
      <strong>{formatMoney(figure.valueMicros ?? 0)}</strong> · {BASIS[figure.basis]}
      {figure.minutes !== null && ` · ${formatMinutes(figure.minutes)}`}
      {figure.basis === 'estimate' ? (
        <div>
          Estimate: {formatMinutes(figure.minutes ?? 0)} observed in {repository ?? 'the connected repository'} only, each job rounded up to a whole minute, times {formatRate(figure.rateMicrosPerMinute ?? 0)} as you declared. {observed}
        </div>
      ) : (
        <div>
          {figure.source === 'manual' ? 'Entered by hand' : `From ${SOURCE[figure.source ?? ''] ?? 'a source'}`}
          {entry.account && ` for the whole account ${entry.account}`}
          {figure.enteredBy && ` by ${figure.enteredBy}`}
          {figure.readAt !== null && ` · read ${formatTime(figure.readAt)}`}
          {figure.appliesAt !== null && figure.appliesAt !== figure.readAt && ` · as of ${formatTime(figure.appliesAt)}`}
          {figure.old && ' · old: read more than six hours ago'}
          {figure.billedMicros !== null && ` · billed ${formatMoney(figure.billedMicros)}`}
          {figure.coveredMicros !== null && ` · covered by an allowance or discount ${formatMoney(figure.coveredMicros)}`}
        </div>
      )}
    </>
  )
}

/** Spend per destination for one period: each figure with its basis, its source and when it was read. */
export default function SpendTable({ view }: { view: SpendView }) {
  if (view.destinations.length === 0) return <p>No destination is defined, so there is no cloud spend to show.</p>
  return (
    <div className="card">
    <div className="runner-wrap">
      <table className="runner-table">
        <thead>
          <tr><th scope="col">Destination</th><th scope="col">Spend</th><th scope="col">Budget</th><th scope="col">Detail</th></tr>
        </thead>
        <tbody>
          {view.destinations.map((entry) => (
            <tr key={entry.id}>
              <th scope="row">{entry.name}{entry.removed ? ' (removed)' : ''}</th>
              <td>
                <Figure entry={entry} repository={view.repository} observed={observationText(view.ownRunners.completeSince, view.ownRunners.behindSince)} />
                {entry.failure && (
                  <p className="message message-warning message-flush">
                    The latest reading failed at {formatTime(entry.failure.at)}: {FAILURE[entry.failure.failure]}. {entry.figure.basis === 'reported' ? 'The figure above is the last good one.' : 'A failed reading is never shown as zero.'}
                  </p>
                )}
              </td>
              <td className="nowrap">
                {entry.budgetMicros === null
                  ? 'none'
                  : entry.budgetLeftMicros === null
                    ? `${formatMoney(entry.budgetMicros)} · left: unknown`
                    : entry.budgetLeftMicros < 0
                      ? `${formatMoney(entry.budgetMicros)} · over by ${formatMoney(-entry.budgetLeftMicros)}`
                      : `${formatMoney(entry.budgetMicros)} · ${formatMoney(entry.budgetLeftMicros)} left`}
                {entry.allowance && (
                  <div>
                    Included: {entry.allowance.kind === 'minutes' ? `${formatMinutes(entry.allowance.left ?? 0)} left` : `${formatMoney(entry.allowance.left ?? 0)} left`}
                  </div>
                )}
              </td>
              <td>
                {entry.figure.basis !== 'estimate' && entry.figure.basis !== 'unknown' && entry.estimate.valueMicros !== null && (
                  <div>
                    Beside it, an estimate from the jobs observed in {view.repository ?? 'the connected repository'} only: {formatMoney(entry.estimate.valueMicros)} for {formatMinutes(entry.estimate.minutes)}. Not added to the figure. {observationText(view.ownRunners.completeSince, view.ownRunners.behindSince)}
                  </div>
                )}
                {entry.byCategory && entry.byCategory.length > 0 && (
                  <ul aria-label={`${entry.name} by category`}>
                    {entry.byCategory.map((line) => (
                      <li key={line.name}>{line.name}: {formatMinutes(line.minutes)}, {formatMoney(line.valueMicros)}{line.counted ? '' : ' (not counted)'}</li>
                    ))}
                  </ul>
                )}
                {entry.byRepository && entry.byRepository.length > 0 && (
                  <ul aria-label={`${entry.name} by repository`}>
                    {entry.byRepository.map((line) => <li key={line.name}>{line.name}: {formatMinutes(line.minutes)}, {formatMoney(line.valueMicros)}</li>)}
                  </ul>
                )}
                {entry.byWorkflow ? (
                  <ul aria-label={`${entry.name} by workflow`}>
                    {entry.byWorkflow.map((line) => <li key={line.name}>{line.name}: {formatMinutes(line.minutes)}, {formatMoney(line.valueMicros)}</li>)}
                  </ul>
                ) : (
                  entry.figure.basis === 'reported' && <div>Per workflow: not reported by this source.</div>
                )}
                {entry.observedByWorkflow.length > 0 && (
                  <ul aria-label={`${entry.name} observed by workflow`}>
                    {entry.observedByWorkflow.map((line) => (
                      <li key={line.name}>
                        {line.name}: {line.jobs} {line.jobs === 1 ? 'job' : 'jobs'}, {formatMinutes(line.minutes)}
                        {line.valueMicros !== null && `, ${formatMoney(line.valueMicros)} (estimate)`} · observed here
                      </li>
                    ))}
                  </ul>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </div>
  )
}
