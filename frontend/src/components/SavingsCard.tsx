import type { OwnRunnerSpend } from '../../../shared/cloud-view'
import { observationText } from './cloudText'
import More from './More'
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
          {' '}{observationText(own.completeSince, own.behindSince)}
        </p>
        {own.byHost.length > 0 && (
          <ul aria-label="By host">
            {own.byHost.map((line) => (
              <li key={line.hostId}>
                {line.name}{line.revoked ? ' (revoked)' : ''}: {line.jobs} {line.jobs === 1 ? 'job' : 'jobs'}, {formatMinutes(line.minutes)}
                {line.savingMicros !== null && ` · ${formatMoney(line.savingMicros)} at the declared rate`}
              </li>
            ))}
          </ul>
        )}
        {own.all && (
          <div aria-label="Every repository served">
            <p>
              Every repository served: <strong>{own.all.total.jobs} {own.all.total.jobs === 1 ? 'job' : 'jobs'}, {formatMinutes(own.all.total.minutes)}</strong>
              {own.all.total.savingMicros !== null && ` · ${formatMoney(own.all.total.savingMicros)} at the declared rate`}
              {own.all.incomplete && ' · not complete yet for every repository'}
            </p>
            <More label="By account and repository">
              <ul>
                {own.all.accounts.map((account) => (
                  <li key={account.account}>
                    {account.account}: {account.jobs} {account.jobs === 1 ? 'job' : 'jobs'}, {formatMinutes(account.minutes)}
                    {account.savingMicros !== null && ` · ${formatMoney(account.savingMicros)}`}
                    <ul>
                      {own.all!.repositories.filter((line) => line.account === account.account).map((line) => (
                        <li key={line.repoId}>
                          <span className="mono">{line.repository}</span>{line.primary ? ' (primary)' : ''}{line.served ? '' : ' (no longer served)'}: {line.jobs} {line.jobs === 1 ? 'job' : 'jobs'}, {formatMinutes(line.minutes)}
                          {line.savingMicros !== null && ` · ${formatMoney(line.savingMicros)}`}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </More>
          </div>
        )}
        {own.byHost.length > 0 && <p>A job is counted for the host whose runner ran it, by that runner’s record and never by its labels.</p>}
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
