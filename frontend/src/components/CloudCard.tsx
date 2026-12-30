import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { DestinationView } from '../../../shared/cloud-view'
import { errorText } from '../api/client'
import { cloudApi, type CloudApi } from '../api/cloud'
import { useAppState } from '../context/appStateStore'
import { useCloud } from '../context/useCloud'
import ChangeRecord from './ChangeRecord'
import CloudLimits from './CloudLimits'
import { archText, incompleteLines, stateSentence, stateTitle, valueText, warningText } from './cloudText'
import { formatTime } from './format'
import { formatDuration, formatMoney } from './money'
import PermissionExplainer from './PermissionExplainer'
import SwitchDialog from './SwitchDialog'

const STATUS: Record<string, string> = { own: 'status-success', destination: 'status-busy', unrecognised: 'status-warning', unknown: 'status-muted' }

/** Where new jobs go, and the controls to change it. The state is only ever what GitHub last returned. */
export default function CloudCard({ api = cloudApi }: { api?: CloudApi }) {
  const { snapshot } = useAppState()
  const summary = snapshot?.cloud
  const { view, error: loadError, show } = useCloud(api, JSON.stringify([summary?.state, summary?.pending, summary?.switchBack, summary?.access, summary?.warnings.length, snapshot?.repo?.id]))
  const [target, setTarget] = useState<'own' | DestinationView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (!snapshot) return null

  if (!snapshot.repo) {
    return (
      <section className="card" aria-labelledby="cloud-title">
        <div className="card-head">
          <div>
            <p className="eyebrow">Cloud switch</p>
            <h2 id="cloud-title" className="card-title">No repository connected</h2>
          </div>
        </div>
        <div className="card-body"><p>Connect a repository first. The switch is one Actions variable of that repository.</p></div>
      </section>
    )
  }
  if (!view) {
    return (
      <section className="card" aria-labelledby="cloud-title">
        <div className="card-head">
          <div>
            <p className="eyebrow">Cloud switch</p>
            <h2 id="cloud-title" className="card-title">Where new jobs go</h2>
          </div>
        </div>
        <div className="card-body">
          {loadError ? <p className="message message-error message-flush" role="alert">{loadError}</p> : <p>Loading…</p>}
          <CloudLimits variableName="RUNNING_MAN_RUNS_ON" />
        </div>
      </section>
    )
  }

  const { state } = view
  const notInTotal = view.spend.incomplete ? incompleteLines(view.spend.missing ?? [], view.spend.unknownDestinations ?? []) : []
  const canChange = view.access === 'write'
  const names = (id: string) => view.destinations.find((destination) => destination.id === id)?.name ?? 'a removed destination'
  const notOwn = state.kind === 'destination' || state.kind === 'unrecognised' || (state.kind === 'unknown' && state.lastKnown != null && state.lastKnown.kind !== 'own')
  const on = state.kind === 'destination' ? view.destinations.find((destination) => destination.on) : undefined

  async function act(request: () => Promise<unknown>) {
    setError(null)
    setBusy(true)
    try {
      show(await request())
    } catch (e) {
      setError(errorText(e))
    }
    setBusy(false)
  }

  return (
    <section className="card" aria-labelledby="cloud-title">
      <div className="card-head">
        <div>
          <p className="eyebrow">Cloud switch{view.repository && ` · ${view.repository}`}</p>
          <h2 id="cloud-title" className="card-title">New jobs: {stateTitle(state)}</h2>
        </div>
        <span className={`status ${STATUS[state.kind]}`}>{state.stale && state.kind !== 'unknown' ? 'last reading' : state.kind === 'unknown' ? 'not known' : 'as read from GitHub'}</span>
      </div>
      <div className="card-body">
        {error && <p className="message message-error message-flush" role="alert">{error}</p>}
        <p role="status">{stateSentence(state, view.variableName)}</p>
        {on && <p>Architecture of {on.name}: {archText(on)}.</p>}
        {state.kind === 'unrecognised' && state.current?.value !== undefined && (
          <p className="mono">Held: {state.current.value}{state.current.truncated ? '…' : ''}</p>
        )}
        {state.changedOutside && state.kind !== 'unknown' && (
          <p className="message message-info message-flush">This was set outside Running Man. Running Man follows it and does not change it back.</p>
        )}
        {view.pendingDetail && (
          <p className="message message-warning message-flush">
            A change to {view.pendingDetail.target === 'own' ? 'own runners' : (view.pendingDetail.name ?? 'a destination')} was requested at {formatTime(view.pendingDetail.at)} and GitHub has not confirmed it yet. The state above is still the last reading.
          </p>
        )}
        {view.warnings.map((warning, index) => (
          <p key={`${warning.code}-${index}`} className="message message-warning message-flush">{warningText(warning)}</p>
        ))}
        <PermissionExplainer access={view.access} variableName={view.variableName} permissions={view.permissions} />
        <dl className="facts">
          <div>
            <dt>Since</dt>
            <dd>
              {state.since === null
                ? 'not known'
                : `${formatTime(state.since)} (${formatDuration(state.durationMs ?? 0)}) · ${state.sinceFrom === 'github' ? "GitHub's time of the change" : 'when Running Man first read it so'}`}
            </dd>
          </div>
          <div>
            <dt>Changed</dt>
            <dd>
              {state.changedOutside
                ? 'outside Running Man'
                : state.changedBy
                  ? `${state.changedBy.cause === 'operator' ? `by ${state.changedBy.by ?? 'an operator'}` : state.changedBy.cause === 'timer' ? 'by the switch-back time' : 'by the budget action'} · ${formatTime(state.changedBy.at)}`
                  : 'no change recorded here'}
            </dd>
          </div>
          <div>
            <dt>Read from GitHub</dt>
            <dd>
              {state.readingAt === null ? 'never' : formatTime(state.readingAt)}
              {state.stale && state.readingAt !== null && ' · the latest attempt failed'}
              {state.kind === 'unknown' && state.lastKnown && ` · ${state.reason === 'repository_gone' ? 'earlier reading' : 'last known'}: ${valueText(state.lastKnown)}`}
            </dd>
          </div>
          <div>
            <dt>Switch-back time</dt>
            <dd>
              {view.switchBackDetail
                ? `${formatTime(view.switchBackDetail.at)}${view.switchBackDetail.setBy ? ` · set by ${view.switchBackDetail.setBy}` : ''}`
                : notOwn
                  ? 'none set'
                  : 'not needed on own runners'}
            </dd>
          </div>
          <div>
            <dt>Spend this period</dt>
            <dd>
              {view.spend.totalMicros === null ? 'unknown' : `${view.spend.incomplete ? 'at least ' : ''}${formatMoney(view.spend.totalMicros)}`}
              {view.spend.budgetMicros !== null && ` of ${formatMoney(view.spend.budgetMicros)}`}
              {view.spend.includesEstimate && ' · includes an estimate'}
              {view.spend.incomplete && view.spend.totalMicros !== null && <> <span className="status status-warning">incomplete</span></>}
              {view.spend.readAt !== null && ` · read ${formatTime(view.spend.readAt)}`}
              {'. Figures lag. '}<Link to="/spend">Spend</Link>
              {notInTotal.length > 0 && (
                <ul aria-label="Not in the total">
                  {notInTotal.map((line) => <li key={line}>{line}</li>)}
                </ul>
              )}
            </dd>
          </div>
        </dl>
        <CloudLimits variableName={view.variableName} />
        {view.destinations.length === 0 && <p>No destination is defined. Define one in <Link to="/settings">Settings</Link>.</p>}
        {view.destinations.length > 0 && (
          <ul aria-label="Destinations" className="plain-list">
            {view.destinations.map((destination) => (
              <li key={destination.id}>
                <strong>{destination.name}</strong>{destination.on ? ' (on)' : ''} · <span className="mono">{destination.labels.join(', ')}</span> · {archText(destination)}{' '}
                {!destination.on && (
                  <button type="button" className="button button-secondary table-action" disabled={!canChange || busy} onClick={() => setTarget(destination)}>
                    Send new jobs to {destination.name}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <ChangeRecord events={view.events} names={names} />
      </div>
      <div className="card-actions">
        {(state.kind !== 'own' || state.current?.explicit) && (
          <button type="button" className="button button-primary" disabled={!canChange || busy} onClick={() => setTarget('own')}>Switch back to own runners</button>
        )}
        {view.switchBackDetail && (
          <button type="button" className="button button-secondary" disabled={!canChange || busy} onClick={() => act(() => api.setSwitchBack(null))}>Clear switch-back time</button>
        )}
        {notOwn && !view.switchBackDetail && state.kind !== 'unknown' && (
          <button type="button" className="button button-secondary" disabled={!canChange || busy} onClick={() => act(() => api.setSwitchBack({ afterMinutes: 240 }))}>Switch back in 4 hours</button>
        )}
        <button type="button" className="button button-secondary" disabled={busy} onClick={() => act(() => api.refresh())}>Check now</button>
      </div>
      {target && (
        <SwitchDialog
          view={view}
          target={target}
          api={api}
          onCancel={() => setTarget(null)}
          onStateChanged={show}
          onDone={(next) => {
            show(next)
            setTarget(null)
          }}
        />
      )}
    </section>
  )
}
