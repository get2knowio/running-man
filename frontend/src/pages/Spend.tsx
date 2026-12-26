import { useEffect, useState } from 'react'
import type { SpendView } from '../../../shared/cloud-view'
import { errorText } from '../api/client'
import { cloudApi, isSpendView, type CloudApi } from '../api/cloud'
import { formatTime } from '../components/format'
import { BASIS, formatMoney } from '../components/money'
import SavingsCard from '../components/SavingsCard'
import SpendTable from '../components/SpendTable'
import Topbar from '../components/Topbar'
import { useAppState } from '../context/appStateStore'

const periodName = (period: string) =>
  new Date(`${period}-01T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })

const MARK: Record<string, string> = { action: 'budget action taken', override: 'turned on again by an operator' }

export default function Spend({ api = cloudApi }: { api?: CloudApi }) {
  const { snapshot } = useAppState()
  const [period, setPeriod] = useState<string | undefined>(undefined)
  const [view, setView] = useState<SpendView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // A new reading or a crossed threshold moves the summary on the snapshot: load again then.
  const stamp = JSON.stringify(snapshot?.cloud?.spend ?? null)

  useEffect(() => {
    let current = true
    api
      .getSpend(period)
      .then((loaded) => {
        if (current && isSpendView(loaded)) {
          setView(loaded)
          setError(null)
        }
      })
      .catch((e) => current && setError(errorText(e)))
    return () => {
      current = false
    }
  }, [api, period, stamp])

  async function readNow() {
    setBusy(true)
    setError(null)
    try {
      await api.refresh()
      const loaded = await api.getSpend(period)
      if (isSpendView(loaded)) setView(loaded)
    } catch (e) {
      setError(errorText(e))
    }
    setBusy(false)
  }

  const name = (budget: { budget: string; name: string | null }) => (budget.budget === 'total' ? 'Total' : budget.name ?? 'A removed destination')

  return (
    <div className="app-shell">
      <Topbar />
      <main id="main" className="page">
        <section className="dashboard-hero" aria-labelledby="spend-title">
          <div>
            <p className="eyebrow">Cloud runners / spend</p>
            <h1 id="spend-title" className="page-title">Spend.</h1>
            <p className="page-lede">What each destination has cost this calendar month, where each figure comes from, and what your own runners did meanwhile.</p>
          </div>
        </section>
        {error && <p className="message message-error message-flush" role="alert">{error}</p>}
        {!view && !error && <div className="loading-state"><p>Loading…</p></div>}
        {view && (
          <div className="stack">
            <p className="message message-warning message-flush" role="note" aria-label="Figures lag">
              Figures lag. Sources report with a delay, so every figure is as of its reading time, shown beside it. The budget action acts as of the last reading and cannot cap spend.
            </p>
            <section className="card card-featured" aria-labelledby="period-title">
              <div className="card-head">
                <div>
                  <p className="eyebrow">{view.current ? 'This period, in UTC' : 'A past period, in UTC'}</p>
                  <h2 id="period-title" className="card-title">
                    {periodName(view.period)}: {view.total.valueMicros === null ? 'unknown' : formatMoney(view.total.valueMicros)}
                  </h2>
                </div>
                <span className="status status-muted">US dollars</span>
              </div>
              <div className="card-body">
                <p role="status">
                  {view.total.valueMicros === null
                    ? 'No part of the total is known.'
                    : `Total across destinations: ${formatMoney(view.total.valueMicros)}.`}
                  {view.total.includesEstimate && ' Part of it is an estimate.'}
                  {view.total.incomplete && ' It is incomplete: a destination whose spend is unknown is not in it.'}
                </p>
                <label className="field">
                  <span>Period</span>
                  <select className="input" value={view.period} onChange={(e) => setPeriod(e.target.value)}>
                    {view.periods.map((entry) => <option key={entry} value={entry}>{periodName(entry)}</option>)}
                  </select>
                </label>
                {view.budgets.length > 0 && (
                  <ul aria-label="Budgets">
                    {view.budgets.map((budget) => (
                      <li key={budget.budget}>
                        {name(budget)}: {budget.figureMicros === null ? 'unknown' : formatMoney(budget.figureMicros)} of {formatMoney(budget.budgetMicros)}
                        {budget.percent !== null && ` (${budget.percent}%)`} · {BASIS[budget.basis]}{budget.reached ? ' · reached' : ''}
                      </li>
                    ))}
                  </ul>
                )}
                <p>
                  When a budget is reached: {view.action === 'switch_back' ? 'warn, and switch new jobs back to your own runners' : 'warn only'}. Warnings at {view.thresholds.join('%, ')}%.
                </p>
                {view.crossed.length > 0 && (
                  <ul aria-label="Thresholds crossed">
                    {view.crossed.map((mark) => (
                      <li key={`${mark.budget}-${mark.mark}`}>
                        {formatTime(mark.at)}: {name(mark)} · {MARK[mark.mark] ?? `${mark.mark.slice(1)}% used`} at {formatMoney(mark.figureMicros)} ({BASIS[mark.basis]})
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {view.current && (
                <div className="card-actions">
                  <button type="button" className="button button-secondary" disabled={busy} onClick={readNow}>Read the sources now</button>
                </div>
              )}
            </section>
            <SpendTable view={view} />
            <SavingsCard own={view.ownRunners} repository={view.repository} />
          </div>
        )}
      </main>
    </div>
  )
}
