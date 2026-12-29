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
          {own.all
            ? `Jobs of every repository served (${own.all.repositories.length} counted) that ran on runners this server started, each rounded up to a whole minute.`
            : `Jobs of ${repository ?? 'the connected repository'} that ran on runners this server started, each rounded up to a whole minute.`}
          {' '}{observationText(own.completeSince, own.behindSince)}
          {own.all?.incomplete && ' Not complete yet for every repository: the figures are a lower bound.'}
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
          <More label="By account and repository">
            <ul aria-label="By account and repository">
              {own.all.accounts.map((account) => (
                <li key={account.account}>
                  {account.account}: {account.jobs} {account.jobs === 1 ? 'job' : 'jobs'}, {formatMinutes(account.minutes)}
                  {account.savingMicros !== null && ` · ${formatMoney(account.savingMicros)}`}
                  <ul>
                    {own.all!.repositories.filter((line) => line.account === account.account).map((line) => (
                      <li key={line.repoId}>
                        <span className="mono">{line.repository}</span>{line.served ? '' : ' (no longer served)'}: {line.jobs} {line.jobs === 1 ? 'job' : 'jobs'}, {formatMinutes(line.minutes)}
                        {line.savingMicros !== null && ` · ${formatMoney(line.savingMicros)}`}
                        {line.served && line.completeSince === null && ' · not looked at yet'}
                        {line.served && line.completeSince !== null && line.behindSince !== null && ' · behind: some jobs may be missing'}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </More>
        )}
        {own.byHost.length > 0 && <p>A job is counted for the host whose runner ran it, by that runner’s record and never by its labels{own.all ? ', whichever repository it belongs to' : ''}.</p>}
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
