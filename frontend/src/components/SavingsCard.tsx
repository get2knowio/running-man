import type { OwnRunnerSpend } from '../../../shared/cloud-view'
import { formatTime } from './format'
import { formatMinutes, formatMoney, formatRate } from './money'

/** What the own runners did this period, and what that would have cost elsewhere. Always an estimate. */
export default function SavingsCard({ own, repository }: { own: OwnRunnerSpend; repository: string | null }) {
  return (
    <section className="card" aria-labelledby="savings-title">
      <div className="card-head">
        <div>
          <p className="eyebrow">Your own runners</p>
          <h2 id="savings-title" className="card-title">
            {own.jobs} {own.jobs === 1 ? 'job' : 'jobs'}, {formatMinutes(own.minutes)}
          </h2>
        </div>
      </div>
      <div className="card-body">
        <p>
          Jobs of {repository ?? 'the connected repository'} that ran on runners this server started, each rounded up to a whole minute.
          {own.completeSince !== null ? ` Complete since ${formatTime(own.completeSince)}; jobs before that were not observed.` : ' Not observed yet.'}
        </p>
        {own.savingMicros !== null && own.comparison ? (
          <p role="status">
            Estimate: at the rate you declared for {own.comparison.name} ({formatRate(own.comparison.rateMicrosPerMinute ?? 0)}), these minutes would have cost <strong>{formatMoney(own.savingMicros)}</strong>. This is an estimate, not a bill avoided: the other runners may be faster or slower.
          </p>
        ) : (
          <p role="status">
            {own.comparison
              ? `No money figure: ${own.comparison.name} has no declared rate.`
              : 'No money figure: choose a destination to compare with in Settings → Budgets.'}
          </p>
        )}
      </div>
    </section>
  )
}
