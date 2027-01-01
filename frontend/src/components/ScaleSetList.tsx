import { useState } from 'react'
import type { ScaleSetView, Snapshot, TargetView } from '../../../shared/snapshot'
import { kindOf } from '../../../shared/offerings'
import { noHostText, SHARING_TEXT } from './scaleSetText'
import { apiFetch, errorText } from '../api/client'
import { useAppState } from '../context/appStateStore'
import { formatTime } from './format'
import More from './More'

const TONE: Partial<Record<ScaleSetView['state'], string>> = {
  listening: 'status-success',
  not_listening: 'status-muted',
  connecting: 'status-muted',
  paused: 'status-muted',
  removing: 'status-muted',
  taking_over: 'status-warning',
  no_host: 'status-warning',
  unreachable: 'status-warning',
}

const LABEL: Record<ScaleSetView['state'], string> = {
  listening: 'listening',
  not_listening: 'not listening',
  connecting: 'connecting',
  paused: 'paused',
  removing: 'removing',
  taking_over: 'taking over',
  no_host: 'no host',
  unreachable: 'GitHub not reachable',
  held: 'held',
}

const MODE: Record<NonNullable<TargetView['mode']>, string> = {
  registration: 'standing runners only',
  beside: 'beside standing runners',
  scale_set: 'scale set only',
}

const WAITING: Record<string, string> = {
  no_free_slot: 'no slot of its kind is free',
  no_host: 'no host of its kind can start a runner now',
  held: 'the scale set is held',
  paused: 'the organization is paused',
  account_max: 'the organization is at its maximum',
  turn: 'the free slot is offered to another scale set first',
}

/** Why a job given to the scale set has no runner. "No host" is said with its cause where the server names one. */
function waitingText(set: ScaleSetView): string {
  const because = set.jobs.waitingBecause ?? ''
  if (because === 'no_host' && set.noHostBecause === 'updating') return 'the host of its kind is draining for an update of its worker, or restarting on it'
  if (because === 'no_host' && set.noHostBecause === 'held') return 'its kind is held on the host that offers it'
  return WAITING[because] ?? because.replaceAll('_', ' ')
}

const OFFER_TONE: Record<string, string> = {
  on_offer: 'status-success',
  waiting_turn: 'status-wait',
  owed: 'status-warning',
  no_free_slot: 'status-muted',
  account_max: 'status-muted',
}

/** What each of those means, in one sentence. */
const OFFER_MEANS: Record<string, string> = {
  on_offer: 'GitHub has been told a slot is free for it: a job that names it is given and started at once.',
  waiting_turn: 'A slot is free and is another organization’s for now; a job that names this scale set stays queued at GitHub, unseen here, until its turn (about ten seconds each).',
  owed: 'GitHub has given it a job that has no runner yet: it has the next free slot, before anything is offered to anybody.',
  no_free_slot: 'Every slot of its kind is taken; a job that names it stays queued at GitHub, unseen here, until one frees.',
  account_max: 'Its organization has as many runners as its maximum allows; a job that names it stays queued at GitHub.',
}

/** What changing how an organization is served would do, as the server says it. */
interface ModeAnswer { mode: string; change: Partial<Record<'beside' | 'registration' | 'scale_set', string[]>>; snapshot?: Snapshot }

type Send = (path: string, init: RequestInit) => Promise<unknown>

/** The one word a workflow writes, with a way to copy it. */
function RunsOn({ name }: { name: string }) {
  const [copied, setCopied] = useState(false)
  const line = `runs-on: ${name}`
  return (
    <span className="ss-runs-on">
      <code className="mono">{line}</code>
      <button type="button" className="button button-secondary ss-copy" onClick={() => navigator.clipboard?.writeText(line).then(() => setCopied(true), () => {})}>
        {copied ? 'Copied' : 'Copy'}
      </button>
    </span>
  )
}

function ScaleSetRow({ set, request }: { set: ScaleSetView; request: typeof apiFetch }) {
  const { apply } = useAppState()
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  /** What is being asked about before it is done: a change of mode with what it does, a removal, or creating it again. */
  const [asking, setAsking] = useState<null | { what: 'mode'; to: 'beside' | 'registration'; lines: string[] } | { what: 'remove'; force: boolean } | { what: 'recreate' }>(null)

  const send: Send = async (path, init) => {
    setError(null)
    setSending(true)
    try {
      const answer = await request<Snapshot | { snapshot?: Snapshot }>(path, init)
      const current = answer && 'snapshot' in answer ? answer.snapshot : (answer as Snapshot | undefined)
      if (current && 'hosts' in current) apply(current)
      setAsking(null)
      return answer
    } catch (e) {
      // Jobs are assigned to it: removing it anyway is asked about once more, with that said.
      if (asking?.what === 'remove' && !asking.force && /jobs_assigned|assigned/i.test(errorText(e))) setAsking({ what: 'remove', force: true })
      setError(errorText(e))
    } finally {
      setSending(false)
    }
  }

  async function askMode(to: 'beside' | 'registration') {
    setError(null)
    try {
      const answer = await request<ModeAnswer>(`/api/targets/${set.targetId}/mode`)
      setAsking({ what: 'mode', to, lines: answer?.change[to] ?? [] })
    } catch (e) {
      setError(errorText(e))
    }
  }

  const late = set.jobs.noRunner
  const offerLine = set.state === 'listening' ? set.offer.line : null
  const [max, setMax] = useState(set.accountLimit.max === null ? '' : String(set.accountLimit.max))
  const place = set.place
  /** The state itself needs a look: its sentence is then the warning. */
  const stateAttention = set.state === 'held' || set.state === 'taking_over' || set.state === 'no_host' || set.state === 'unreachable'
  const attention = stateAttention || late.count > 0 || place.takenBack > 0 || set.removal !== null
  const totals = set.totals
  return (
    <details className="host-card" id={`scale-set-${set.id}`} open={attention || undefined}>
      <summary className={`target-row ss-row ${offerLine && offerLine.length > 12 ? 'ss-row-long' : ''}`} aria-label={`Scale set ${set.runsOn} of ${set.account}, ${LABEL[set.state]}`}>
        <span className="host-caret" aria-hidden="true" />
        <h3 className="host-name">{set.account}</h3>
        <span className="target-cell mono" title={set.kind}>{set.runsOn}</span>
        <span className="target-cell" title="As GitHub last counted them">
          {totals ? `${totals.assigned} assigned · ${totals.running} running` : 'not told yet'}
        </span>
        <span className="target-cell">
          {set.runners.idle} idle · {set.runners.busy} busy{set.runners.starting > 0 ? ` · ${set.runners.starting} starting` : ''}
        </span>
        <span className="target-cell" title="When GitHub last sent a message about a job">{set.session.lastMessageAt === null ? 'no message yet' : formatTime(set.session.lastMessageAt)}</span>
        {/* While it listens, the state says how it stands to the free slots: on offer, waiting its turn, or a job assigned and waiting. */}
        <span><span className={`status ${offerLine ? OFFER_TONE[set.offer.state ?? ''] ?? 'status-muted' : TONE[set.state] ?? 'status-danger'}`} title={offerLine ? `Listening: ${OFFER_MEANS[set.offer.state ?? ''] ?? ''}` : undefined}>{offerLine ?? (set.state === 'no_host' ? noHostText(set) : LABEL[set.state])}</span></span>
        <span className={`host-attention ${attention ? 'host-attention-danger' : ''}`}>
          {late.lastOffer > 0 ? 'job stuck' : late.count > 0 ? `${late.count} without a runner` : attention ? 'needs a look' : place.waiting > 0 ? `${place.waiting} waiting for a slot` : set.jobs.waiting > 0 ? `${set.jobs.waiting} waiting` : ''}
        </span>
      </summary>
      <div className="host-body">
        {error && <p className="message message-error message-flush" role="alert">{error}</p>}
        {late.line && (
          <p className={`message ${late.lastOffer > 0 ? 'message-error' : 'message-warning'} message-flush`} role="alert">
            {late.line}{set.jobs.waitingBecause ? ` Why no runner: ${waitingText(set)}.` : ''}
          </p>
        )}
        {set.removal && <p className="message message-warning message-flush" role="alert">{set.removal.line}</p>}
        {place.takenBackLine && (
          <p className="message message-warning message-flush" role="alert">
            {place.takenBackLine}
            {place.canAcknowledge && <>{' '}<button type="button" className="button button-secondary" disabled={sending} onClick={() => send(`/api/scale-sets/${set.id}/acknowledge`, { method: 'POST', body: '{}' })}>Seen</button></>}
          </p>
        )}
        {place.line && <p className="message message-flush" role="status">{place.line.charAt(0).toUpperCase() + place.line.slice(1)}. It is started first when a slot of this kind frees, before any standing runner.</p>}
        <p className={stateAttention && !late.line ? 'message message-warning message-flush' : undefined} role={stateAttention && !late.line ? 'alert' : undefined}>
          {set.sentence}{set.action ? ` What to do: ${set.action}` : ''}
        </p>
        <dl className="facts">
          <div><dt>Workflow line</dt><dd><RunsOn name={set.runsOn} /></dd></div>
          <div><dt>Kind of runner</dt><dd className="mono">{set.kind}</dd></div>
          <div><dt>{set.account} is served by</dt><dd>{MODE[set.mode]}</dd></div>
          <div><dt>Session</dt><dd>{set.session.since !== null ? `open since ${formatTime(set.session.since)}` : set.session.lostAt !== null ? `none since ${formatTime(set.session.lostAt)}` : 'none'}{set.session.failures > 0 ? ` · ${set.session.failures} failed ${set.session.failures === 1 ? 'request' : 'requests'} in a row` : ''}</dd></div>
          <div><dt>Last message</dt><dd>{set.session.lastMessageAt === null ? 'none yet' : formatTime(set.session.lastMessageAt)}</dd></div>
          <div><dt>GitHub counts</dt><dd>{totals ? `${totals.assigned} assigned, ${totals.running} running, as of ${formatTime(totals.at)}` : 'not told yet'}</dd></div>
          <div>
            <dt>Jobs here</dt>
            <dd>
              {set.jobs.running} running{set.jobs.runningUnconfirmed > 0 ? ` (${set.jobs.runningUnconfirmed === set.jobs.running ? 'as its runner reports' : `${set.jobs.runningUnconfirmed} as the runner reports`}; GitHub’s message that it started has not come yet)` : ''}, {set.jobs.waiting} waiting for a runner
              {set.jobs.waiting > 0 && set.jobs.waitingBecause ? ` (${waitingText(set)})` : ''}
              {set.jobs.waiting > 0 && set.jobs.oldestWaitingAt !== null ? `, the oldest since ${formatTime(set.jobs.oldestWaitingAt)}` : ''}
              {set.jobs.takenBack > 0 ? `, taken back by GitHub and given again ${set.jobs.takenBack === 1 ? 'once' : `${set.jobs.takenBack} times`}` : ''}
            </dd>
          </div>
          <div><dt>Capacity reported</dt><dd>{set.capacity.reported ?? 'none yet'}{` (${set.capacity.offered} free ${set.capacity.offered === 1 ? 'slot' : 'slots'} offered to it)`}</dd></div>
          {set.offer.line && (
            <div>
              <dt>Free slots</dt>
              <dd>
                {set.offer.line.charAt(0).toUpperCase() + set.offer.line.slice(1)}. {OFFER_MEANS[set.offer.state ?? '']}
                {set.offer.sharedWith > 0 ? ` ${set.offer.sharedWith === 1 ? 'One other organization shares' : `${set.offer.sharedWith} other organizations share`} the slots of this kind.` : ''}
              </dd>
            </div>
          )}
          {set.sharing.note && <div><dt>How slots are shared</dt><dd>{set.sharing.note}</dd></div>}
          <div>
            <dt>Maximum for {set.account}</dt>
            <dd>
              <form className="target-limits" aria-label={`Maximum of runners for ${set.account}`} onSubmit={(event) => { event.preventDefault(); void send(`/api/accounts/${set.accountLimit.id}`, { method: 'PATCH', body: JSON.stringify({ maxRunners: max.trim() === '' ? null : Number(max) }) }) }}>
                <label className="field field-inline"><span className="sr-only">Maximum</span><input className="input input-number" inputMode="numeric" placeholder="none" value={max} onChange={(event) => setMax(event.target.value)} /></label>
                <button type="submit" className="button button-secondary" disabled={sending}>Save</button>
                <span className="note">{set.accountLimit.live} live now, of every kind, standing runners included. 1 to 64, or empty for none. It never stops a running job.</span>
              </form>
            </dd>
          </div>
        </dl>
        {asking === null && (
          <div className="row-actions">
            {set.state !== 'removing' && set.mode === 'registration' && set.holdCode === null && <button type="button" className="button button-primary" disabled={sending} onClick={() => askMode('beside')}>Start listening, beside standing runners</button>}
            {set.state !== 'removing' && set.mode !== 'registration' && <button type="button" className="button button-secondary" disabled={sending} onClick={() => askMode('registration')}>Go back to standing runners only</button>}
            {set.canRecreate && <button type="button" className="button button-warning" disabled={sending} onClick={() => setAsking({ what: 'recreate' })}>Create again</button>}
            {set.canClear && <button type="button" className="button button-secondary" disabled={sending} onClick={() => send(`/api/scale-sets/${set.id}/clear`, { method: 'POST', body: '{}' })}>Clear the hold</button>}
            {set.state !== 'removing' && <button type="button" className="button button-secondary" disabled={sending} onClick={() => setAsking({ what: 'remove', force: false })}>Remove</button>}
          </div>
        )}
        {asking?.what === 'mode' && (
          <div className="message message-warning message-flush" role="alertdialog" aria-label={asking.to === 'beside' ? 'Start listening' : 'Go back to standing runners only'}>
            <ul>{asking.lines.map((line) => <li key={line}>{line}</li>)}</ul>
            <div className="row-actions">
              <button type="button" className="button button-warning" disabled={sending} onClick={() => send(`/api/targets/${set.targetId}/mode`, { method: 'POST', body: JSON.stringify({ mode: asking.to, confirm: true }) })}>
                {asking.to === 'beside' ? 'Start listening' : 'Go back now'}
              </button>
              <button type="button" className="button button-secondary" onClick={() => setAsking(null)}>Cancel</button>
            </div>
          </div>
        )}
        {asking?.what === 'remove' && (
          <div className="message message-warning message-flush" role="alertdialog" aria-label="Remove the scale set">
            <p>
              {asking.force
                ? 'GitHub counts jobs as assigned to it. Removing it anyway starts no runner for them: a running job finishes, the others wait at GitHub with nobody to take them.'
                : `This closes its session and deletes the scale set at GitHub once its runners have ended. A workflow that still says runs-on: ${set.runsOn} then waits with nobody to take its jobs. Standing runners are not touched.`}
            </p>
            <div className="row-actions">
              <button type="button" className="button button-warning" disabled={sending} onClick={() => send(`/api/scale-sets/${set.id}`, { method: 'DELETE', body: JSON.stringify({ force: asking.force }) })}>{asking.force ? 'Remove anyway' : 'Remove now'}</button>
              <button type="button" className="button button-secondary" onClick={() => setAsking(null)}>Cancel</button>
            </div>
          </div>
        )}
        {asking?.what === 'recreate' && (
          <div className="message message-warning message-flush" role="alertdialog" aria-label="Create the scale set again">
            <p>This deletes the scale set Running Man created, if GitHub still has it, and creates a new one named {set.runsOn}. A scale set of that name that Running Man did not create is never touched: while it exists, this is refused.</p>
            <div className="row-actions">
              <button type="button" className="button button-warning" disabled={sending} onClick={() => send(`/api/scale-sets/${set.id}/recreate`, { method: 'POST', body: JSON.stringify({ confirm: true }) })}>Create again now</button>
              <button type="button" className="button button-secondary" onClick={() => setAsking(null)}>Cancel</button>
            </div>
          </div>
        )}
        <More label="More">
          <p>GitHub assigns a job that names this scale set, and Running Man starts one runner for it on a free slot of its kind. No runner is kept waiting for it, and no standing runner is moved or withdrawn to make room.</p>
          <p>{SHARING_TEXT[set.sharing.rule]}</p>
          <p>A slot a job has just ended on is given by GitHub to the same organization again while it has jobs queued, because the number Running Man reports counts the runner that held it. It does not count a runner on a host that is starting nothing (draining for an update, held, drained or out of contact): the next job then stays queued at GitHub until a slot can be used.</p>
          <p>Not shown here: jobs GitHub has queued for the scale set and not yet assigned. Running Man is told only of jobs once they are assigned, so a job that waits because nothing is free may not appear above.</p>
          <p>A job that names a scale set does not move to a GitHub-hosted runner by itself, and the cloud switch does not act on it.</p>
        </More>
      </div>
    </details>
  )
}

/** A scale set for an organization that has none: the kind is chosen, the name follows from it. */
function Create({ targets, kinds, some, request }: { targets: TargetView[]; kinds: string[]; /** A scale set exists already. */ some: boolean; request: typeof apiFetch }) {
  const { apply } = useAppState()
  const [targetId, setTargetId] = useState(targets[0]?.id ?? '')
  const [kind, setKind] = useState(kinds[0] ?? '')
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  if (targets.length === 0 && some) return null
  if (targets.length === 0) return <p className="note">A scale set is for an organization that is served from a runner group. None is served that has no scale set yet.</p>
  if (kinds.length === 0) return <p className="note">No host in contact offers a kind of runner a scale set can be created for.</p>

  async function create() {
    setError(null)
    setSending(true)
    try {
      const answer = await request<{ snapshot?: Snapshot }>(`/api/targets/${targets.find((target) => target.id === targetId)?.id ?? targets[0]!.id}/scale-sets`, { method: 'POST', body: JSON.stringify({ kind }) })
      if (answer?.snapshot) apply(answer.snapshot)
    } catch (e) {
      setError(errorText(e))
    }
    setSending(false)
  }

  return (
    <form className="target-limits ss-create" aria-label="Create a scale set" onSubmit={(event) => { event.preventDefault(); void create() }}>
      {error && <p className="message message-error message-flush" role="alert">{error}</p>}
      <label className="field field-inline"><span>Organization</span>
        <select className="input" value={targetId} onChange={(event) => setTargetId(event.target.value)}>
          {targets.map((target) => <option key={target.id} value={target.id}>{target.account}</option>)}
        </select>
      </label>
      <label className="field field-inline"><span>Kind of runner</span>
        <select className="input" value={kind} onChange={(event) => setKind(event.target.value)}>
          {kinds.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
        </select>
      </label>
      <button type="submit" className="button button-secondary" disabled={sending}>Create a scale set</button>
      <span className="note">Creating it starts nothing: it listens once its organization is set beside its standing runners.</span>
    </form>
  )
}

/**
 * Scale sets (011): shown only when the server has them switched on. Each is one dense line, as an account is;
 * opened, what it says of itself and what may be done.
 */
export default function ScaleSetList({ request = apiFetch }: { request?: typeof apiFetch }) {
  const { snapshot } = useAppState()
  // The server leaves the list out entirely while the switch is off: then nothing of this is shown.
  if (!snapshot || snapshot.scaleSets === undefined || !snapshot.github.connected || !snapshot.repo) return null
  const sets = snapshot.scaleSets
  const has = new Set(sets.map((set) => set.targetId))
  const eligible = (snapshot.targets ?? []).filter((target) => target.kind === 'organization' && target.group !== null && target.state !== 'removing' && !has.has(target.id))
  // Only a container of the host's engine: the server refuses a scale set for a macOS guest or a sandboxed runner in this release.
  const kinds = [...new Set(snapshot.hosts.flatMap((host) => host.offerings.filter((offering) => offering.known && offering.withdrawnAt === null && kindOf(offering.offering) === 'container').map((offering) => offering.offering)))].sort()

  return (
    <section className="stack" aria-labelledby="scale-sets-title">
      <div className="section-head">
        <h2 id="scale-sets-title" className="section-heading">
          Scale sets
          <span className="tag tag-plain ss-experimental">experimental · not validated live</span>
        </h2>
      </div>
      {sets.length > 0 && (
        <div className="host-table target-table">
          <div className="target-cols ss-cols" aria-hidden="true">
            <span />
            <span>Account</span>
            <span>runs-on</span>
            <span>GitHub counts</span>
            <span>Runners</span>
            <span>Last message</span>
            <span>State</span>
            <span>Attention</span>
          </div>
          {sets.map((set) => <ScaleSetRow key={`${set.id}:${set.accountLimit.max}`} set={set} request={request} />)}
        </div>
      )}
      <Create key={`${eligible.map((target) => target.id).join(',')}:${kinds.join(',')}`} targets={eligible} kinds={kinds} some={sets.length > 0} request={request} />
      <p className="note">
        A workflow uses a scale set by naming it, alone, after <code className="mono">runs-on</code>. Built against a stand-in for GitHub and not yet validated against GitHub itself: not for work that matters.
      </p>
    </section>
  )
}
