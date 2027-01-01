import { useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { LandscapeRepository, LandscapeSender, LandscapeTarget, ScaleSetView, Snapshot, TargetView } from '../../../shared/snapshot'
import { noHostText } from './scaleSetText'
import { apiFetch, errorText } from '../api/client'
import { useAppState } from '../context/appStateStore'
import { NOT_LOOKED_AT } from './cloudText'
import { formatTime } from './format'
import { ago, asOf, count, howReached, runnersText, servedToday, wantsALook, wayIn } from './landscapeText'
import More from './More'
import ServeDialog from './ServeDialog'
import { useNarrow } from './useNarrow'

const TONE: Partial<Record<TargetView['state'], string>> = {
  serving: 'status-success',
  checking: 'status-muted',
  paused: 'status-muted',
  removing: 'status-muted',
}

const NOT_SERVED = {
  became_public: 'became public, and public repositories are never served',
  out_of_reach: 'is no longer within reach of its GitHub App',
} as const

const PERMISSION = 'Self-hosted runners: Read and write'

/** Said where the group's minimum is set, and in docs/several-repositories.md (a docs test holds both). */
export const NO_MINIMUM_IN_GROUP = 'A minimum for one repository of a runner group is not possible: GitHub gives a runner of the group to a job of any of its repositories.'

const list = (names: string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)

/**
 * A repository of an organization that is served on its own (0.8.2): why, what to do about it, and, when it can
 * be asked for, moving it with the organization's other such repositories into one runner group. The move is
 * only ever the operator's: it is offered with what it does, and done on a second press.
 */
function GroupMove({ target, granted, sending, onMove }: { target: TargetView; /** The permission was missing when a repository here was added, and is there now. */ granted: boolean; sending: boolean; onMove: () => void }) {
  const [asking, setAsking] = useState(false)
  const move = target.groupMove!
  const { account } = target
  const repositories = list(move.repositories)
  const several = move.repositories.length > 1
  return (
    <div className="stack" role="group" aria-label={`Runner group for ${account}`}>
      {move.state === 'permission_missing' && (
        <p>
          <strong>Served on its own, not from a runner group.</strong> The GitHub App lacks the organization permission “{PERMISSION}” on {account}, which one runner group for the organization needs.
          What to do: an owner of {account} grants it in GitHub. <Link to="/settings">Settings → GitHub App installations</Link> lists what is granted and links to where it is approved.
          Running Man asks GitHub again every ten minutes, and whenever Settings is opened; once the permission is there, this row offers “Move to a runner group”.
        </p>
      )}
      {move.state === 'group_refused' && (
        <p>
          <strong>Served on its own, not from a runner group.</strong> GitHub refused to create a runner group in {account} when it was asked: the organization's plan may not offer runner groups restricted to chosen repositories.
          If that has changed, it can be asked again.
        </p>
      )}
      {move.state === 'ready' && (
        <p>
          <strong>Served on its own; it can be served from a runner group.</strong>{' '}
          {move.group !== null
            ? `Other repositories of ${account} are served from its runner group ${move.group}. ${repositories} can join it.`
            : `${granted ? `${account} has granted the permission “${PERMISSION}”. ` : ''}${repositories} can be served from one runner group of ${account}, with one set of runners for ${several ? 'all of them' : 'it'} on each host.`}
        </p>
      )}
      {move.state !== 'permission_missing' && !asking && (
        <div className="row-actions">
          <button type="button" className="button button-primary" disabled={sending} onClick={() => setAsking(true)}>
            {move.state === 'group_refused' ? 'Try a runner group again' : 'Move to a runner group'}
          </button>
        </div>
      )}
      {asking && (
        <div className="message message-warning message-flush" role="alertdialog" aria-label="Move to a runner group">
          <p>
            {move.group !== null
              ? `This adds ${repositories} to the runner group ${move.group} of ${account}, which stays restricted to exactly the repositories served and closed to public ones.`
              : `This creates one runner group in ${account}, restricted to exactly ${repositories} and closed to public repositories.`}{' '}
            Each host then keeps runners for the group instead of for each repository: the idle runners of {several ? 'these repositories' : 'this repository'} are withdrawn and runners of the group take their place.
            A job in progress is not touched: it finishes on the runner that has it. {move.group !== null
              ? 'The group keeps its own minimum and maximum.'
              : 'The group takes the largest minimum and the smallest maximum these rows have.'}{' '}
            Workflows do not change. If GitHub refuses, everything stays as it is.
          </p>
          <div className="row-actions">
            <button type="button" className="button button-warning" disabled={sending} onClick={() => { setAsking(false); onMove() }}>Move now</button>
            <button type="button" className="button button-secondary" onClick={() => setAsking(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}

/** Above this many repositories in view, each account's quiet ones fold into one line. */
export const FOLD_ABOVE = 20

/**
 * Nothing waiting, nothing running, nothing served today, and nothing said about it. A repository that is not
 * looked at for a reason the account's one line says (`covered`) is quiet too, unless something was last seen waiting.
 */
const isQuiet = (repo: LandscapeRepository, now: number, covered = false): boolean =>
  (covered ? !repo.lastSeen?.waiting && repo.noHostOffers.length === 0 : !wantsALook(repo)) && repo.running.length === 0 && servedToday(repo.servedLately, now).jobs === 0

/** Why several repositories of one account are not looked at, said once for all of them. */
export interface Unwatched { reason: NonNullable<LandscapeRepository['notLookedAt']>; repositories: number; since: number | null }

/** The reasons two or more of these repositories share; one repository alone says its own on its row. */
export const unwatchedTogether = (repositories: LandscapeRepository[]): Unwatched[] => {
  const found = new Map<Unwatched['reason'], LandscapeRepository[]>()
  for (const repo of repositories) if (repo.notLookedAt !== null) found.set(repo.notLookedAt, [...(found.get(repo.notLookedAt) ?? []), repo])
  return [...found].filter(([, repos]) => repos.length > 1).map(([reason, repos]) => ({
    reason,
    repositories: repos.length,
    // The moment from which it holds for every one of them; not said when one of them gives none.
    since: repos.every((repo) => repo.notLookedAtSince !== undefined) ? Math.max(...repos.map((repo) => repo.notLookedAtSince!)) : null,
  }))
}

/** "None of acme's 21 repositories is being looked at since 2 h ago: …. What is waiting in them now is not known." */
export const unwatchedText = (account: string, all: number, { reason, repositories, since }: Unwatched, now: number): string =>
  `${repositories === all ? `None of ${account}’s ${all} repositories is being looked at` : `${repositories} of ${account}’s ${all} repositories are not being looked at`}${since === null ? '' : ` since ${ago(since, now)} ago`}: ${NOT_LOOKED_AT[reason]}. What is waiting in them now is not known.`

/** What marks a block and its runners for each other, and which blocks a chosen scope leaves. */
export interface Linking {
  /** The target whose runners are pointed at, or that is pointed at itself. */
  marked?: string | null
  onMark?: (targetId: string | null) => void
  /** The targets to show; all of them when absent. */
  only?: ReadonlySet<string> | null
}

/** One place of an account with what the landscape says of it. */
interface Place { target: TargetView; sent: LandscapeTarget }

/** A scale-set place in one phrase: how it stands to the free slots, its runners, and jobs given to it with no runner. */
function scaleSetText(set: ScaleSetView): string {
  const state = set.state === 'listening' ? (set.offer.line ?? 'listening') : set.state === 'no_host' ? noHostText(set) : set.state.replaceAll('_', ' ')
  const runners = set.runners.busy + set.runners.idle + set.runners.starting
  return [
    state,
    runners > 0 ? `${set.runners.busy} busy${set.runners.starting > 0 ? ` · ${set.runners.starting} starting` : ''}${set.runners.idle > 0 ? ` · ${set.runners.idle} idle` : ''}` : null,
    // One job that waits is what the state already says; more than one is said.
    set.jobs.waiting > (set.offer.state === 'owed' ? 1 : 0) ? `${count(set.jobs.waiting, 'job')} given to it without a runner` : null,
  ].filter(Boolean).join(' · ')
}

/**
 * The repositories of one account, each with what is waiting, running and served, as a table. A runner group's
 * runners are said once, above; where the account's places differ, each repository names its own way in.
 */
function Repositories({ account, places, full, now, notable = false, fold = false }: {
  account: string; places: Place[]; full: boolean; now: number
  /** A folded block on a phone: only the repositories that want a look, and how many others there are. */
  notable?: boolean
  /** More than `FOLD_ABOVE` repositories are in view: the account's quiet ones are one line until asked for. */
  fold?: boolean
}) {
  const sets = useAppState().snapshot?.scaleSets ?? []
  const [unfolded, setUnfolded] = useState(false)
  const every = places.flatMap(({ sent }) => sent.repositories)
  const together = unwatchedTogether(every)
  /** Its reason is in the account's one line: its row does not repeat it. */
  const covered = (repo: LandscapeRepository) => together.some(({ reason }) => reason === repo.notLookedAt)
  const quiet = notable ? every.filter((repo) => !wantsALook(repo)).length : 0
  const still = fold && !notable ? every.filter((repo) => isQuiet(repo, now, covered(repo))).length : 0
  // One quiet repository is its own line already.
  const folding = still > 1
  const ways = new Set(places.map(({ target }) => wayIn(target))).size > 1
  return (
    <>
      {!notable && places.filter(({ target }) => target.kind === 'organization').map(({ target, sent }) => (
        <p key={target.id} className="src-group">
          The group’s runners, shared by its {count(sent.repositories.length, 'repository', 'repositories')}: <strong>{runnersText(sent.runners)}</strong>
          {sent.hosts.length > 0 ? ` on ${sent.hosts.map((host) => host.name).join(', ')}` : ''}
        </p>
      ))}
      {/* A scale set is another way in for the same repositories: said like the group's runners, one line each. */}
      {!notable && places.flatMap(({ target }) => sets.filter((set) => set.targetId === target.id)).map((set) => (
        <p key={set.id} className="src-group">
          Scale set <a className="mono" href={`#scale-set-${set.id}`}>{set.runsOn}</a>, for jobs that name it: <strong>{scaleSetText(set)}</strong>
        </p>
      ))}
      {together.map((unwatched) => <p key={unwatched.reason} className="src-group src-unwatched">{unwatchedText(account, every.length, unwatched, now)}</p>)}
      <table className="src-table" aria-label={`Repositories of ${account}`}>
        <thead className="sr-only">
          <tr><th scope="col">Repository</th><th scope="col">Waiting</th><th scope="col">Running</th><th scope="col">Served today</th><th scope="col">Runners now</th></tr>
        </thead>
        <tbody>
          {places.flatMap(({ target, sent }) => {
            const group = target.kind === 'organization'
            const where = sent.hosts.length > 0 ? ` on ${sent.hosts.map((host) => host.name).join(', ')}` : ''
            return sent.repositories.map((repo) => {
              const said = covered(repo)
              if (notable && (!wantsALook(repo) || isQuiet(repo, now, said))) return null
              if (folding && !unfolded && isQuiet(repo, now, said)) return null
              const notes = [
                ...(repo.notLookedAt !== null && !said ? [`Its jobs are not being looked at${repo.notLookedAtSince === undefined ? '' : ` since ${ago(repo.notLookedAtSince, now)} ago`}: ${NOT_LOOKED_AT[repo.notLookedAt]}. What is waiting there ${repo.lastSeen?.waiting ? 'now ' : ''}is not known.`] : []),
                ...repo.noHostOffers.map((labels) => `A job waits for labels no host offers: ${labels.join(', ')}.`),
                // A repository that is not looked at at all has said the stronger thing already.
                ...(repo.behind && repo.notLookedAt === null ? ['Its jobs have not all been looked at lately: these figures may be short.'] : []),
              ]
              const served = servedToday(repo.servedLately, now)
              return (
                <tr key={repo.id} className={repo.notLookedAt !== null ? 'src-row src-row-quiet' : 'src-row'}>
                  <th scope="row" title={repo.fullName}>
                    <span className="mono">{full ? repo.fullName : repo.fullName.split('/')[1]}</span>
                    {ways && <span className="src-way"> {wayIn(target)}</span>}
                  </th>
                  <td data-label="Waiting" className={repo.waiting ? 'src-waiting' : 'src-none'}>
                    {repo.waiting === null ? (repo.lastSeen?.waiting ? asOf(`${repo.lastSeen.waiting} waiting`, repo.lastSeen.at, now) : 'not looked at') : repo.waiting === 0 ? 'none' : `${repo.waiting}${repo.oldestWaitingSince !== null ? ` · oldest ${ago(repo.oldestWaitingSince, now)}` : ''}`}
                  </td>
                  <td data-label="Running" className={repo.running.length ? undefined : 'src-none'}>
                    {repo.running.length === 0 ? 'none' : repo.running.map((job) => `${ago(job.since, now)} on ${job.hostName}`).join(', ')}
                  </td>
                  <td data-label="Today" className={served.jobs ? undefined : 'src-none'}>
                    {served.jobs === 0 ? 'none yet' : `${count(served.jobs, 'job')} · ${served.minutes} min`}
                  </td>
                  <td data-label="Runners" className={group ? 'src-none' : undefined}>{group ? 'the group’s' : `${runnersText(sent.runners)}${where}`}</td>
                  {notes.length > 0 && <td className="src-note">{notes.join(' ')}</td>}
                </tr>
              )
            })
          })}
        </tbody>
      </table>
      {quiet > 0 && <p className="src-group src-quiet">{count(quiet, 'other repository', 'other repositories')} with nothing waiting: open {account} to see {quiet === 1 ? 'it' : 'them'}.</p>}
      {folding && (
        <p className="src-group src-quiet">
          <button type="button" className="link-button src-fold" aria-expanded={unfolded} aria-label={`${still} quiet repositories of ${account}`} title="Nothing waiting, nothing running, nothing served today" onClick={() => setUnfolded(!unfolded)}>
            {still} quiet repositories
          </button>
        </p>
      )}
    </>
  )
}

/** What a folded line says of its repositories: how many, and what is waiting and running in them. */
function Counts({ places }: { places: Place[] }) {
  const repositories = places.flatMap(({ sent }) => sent.repositories)
  const waiting = repositories.reduce((sum, repo) => sum + (repo.waiting ?? 0), 0)
  const running = repositories.reduce((sum, repo) => sum + repo.running.length, 0)
  return (
    <span className="src-how src-counts">
      {count(repositories.length, 'repository', 'repositories')}
      {waiting > 0 && <> · <strong className="src-waiting">{waiting} waiting</strong></>}
      {running > 0 && <> · {running} running</>}
    </span>
  )
}

/**
 * One place runners are registered for an account — its runner group, or one repository: a row that says whose it
 * is, how it reaches the pool and whether it needs a look; beneath it, its repositories; opened, what may be done.
 */
function TargetRow({ target, sender, sent, full, granted, onChoose, request, linking, inside, fold }: {
  target: TargetView; sender: LandscapeSender | null; sent: LandscapeTarget | null; full: boolean; granted: boolean; onChoose: () => void; request: typeof apiFetch; linking: Linking; fold: boolean
  /** It is one of several places of its account: the account's block has the heading and the table, and this row names the place. */
  inside: boolean
}) {
  const { apply, snapshot } = useAppState()
  const narrow = useNarrow()
  // On a phone a block is one line until it is opened; before that, only its repositories that want a look are shown.
  const [open, setOpen] = useState(target.attention)
  const wants = sent?.repositories.some(wantsALook) ?? false
  const [min, setMin] = useState(String(target.min))
  const [max, setMax] = useState(target.max === null ? '' : String(target.max))
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const organization = target.kind === 'organization'
  // The one repository the cloud switch, the heartbeat and GitHub's billing figures still act on.
  const actsOn = snapshot?.landscape?.actsOn ?? snapshot?.repo?.fullName ?? null
  const kept = target.repositories.find((entry) => entry.fullName === actsOn) ?? null

  async function send(path: string, init: RequestInit) {
    setError(null)
    setSending(true)
    try {
      const answer = await request<Snapshot | { snapshot: Snapshot }>(path, init)
      const current = answer && 'snapshot' in answer ? answer.snapshot : answer
      if (current) apply(current)
    } catch (e) {
      setError(errorText(e))
    }
    setSending(false)
  }

  const put = (body: Record<string, unknown>) => send(`/api/targets/${target.id}`, { method: 'PUT', body: JSON.stringify(body) })

  function save(event: FormEvent) {
    event.preventDefault()
    void put({ min: Number(min), max: max.trim() === '' ? null : Number(max) })
  }

  // Its owner is not the account its App is installed on, and that App cannot see it: giving the App access is not possible.
  const stranded = target.through !== null && target.through !== undefined && target.state === 'repo_unavailable'
  const repository = target.repositories[0]?.fullName ?? 'it'
  const leaving = target.state === 'removing'
  const mark = (on: boolean) => linking.onMark?.(on ? target.id : null)
  // What this place is called inside its account's block: its repository, or its runner group.
  const place = target.kind === 'organization' ? 'runner group' : (target.repositories[0]?.fullName ?? target.was?.repository ?? 'repository').split('/')[1] ?? 'repository'
  const now = snapshot?.landscape?.at ?? Date.now()
  const listed = !inside && sent !== null && sent.repositories.length > 0
  // On a phone an opened account shows its repositories; what may be changed opens on its own control, and by itself only when the row needs a look.
  const apart = narrow && listed
  const settings = (
    <>
      {error && <p className="message message-error message-flush" role="alert">{error}</p>}
      {stranded ? (
        <>
          <p className="message message-warning message-flush" role="alert">{target.through!.line}</p>
          <p>
            An App installed on {target.through!.account} cannot be given access to a repository of {target.account}.{' '}
            {kept
              ? `To go on with ${target.through!.account}: add its repositories with Choose repositories, keep the cloud switch in one of them (Settings), then untick ${repository} under Choose repositories.`
              : `To stop serving it, untick ${repository} under Choose repositories.`}
          </p>
        </>
      ) : (
        <>
          {target.through && <p>{target.through.line}</p>}
          {target.line && <p className={target.attention ? 'message message-warning message-flush' : undefined} role={target.attention ? 'alert' : undefined}>{target.line}</p>}
        </>
      )}
      {target.detail && <p>{target.detail}</p>}
      {target.groupMove
        ? <GroupMove target={target} granted={granted} sending={sending} onMove={() => send(`/api/targets/${target.id}/group/move`, { method: 'POST' })} />
        : target.fallback && target.repositories.length > 0 && (
          <p>
            {target.fallback === 'group_refused'
              ? `${target.account} does not offer restricted runner groups, so this repository is served on its own.`
              : `The App lacks the organization permission "Self-hosted runners: Read and write" on ${target.account}, so this repository is served on its own.`}
          </p>
        )}
      <div className="row-actions">
        {target.restorable && <button type="button" className="button button-warning" disabled={sending} onClick={() => send(`/api/targets/${target.id}/group/restore`, { method: 'POST' })}>Put the group back</button>}
        {(target.state === 'repo_unavailable' || target.state === 'repo_not_private') && (
          <button type="button" className="button button-primary" onClick={onChoose}>Choose repositories</button>
        )}
        {/* A row on its way out is changed by nothing: the server refuses it, so nothing is offered. */}
        {!leaving && <button type="button" className="button button-secondary" disabled={sending} onClick={() => put({ paused: !target.paused })}>{target.paused ? 'Resume' : 'Pause'}</button>}
      </div>
      {kept && (
        <p className="note">
          The cloud switch is kept in <span className="mono">{kept.fullName}</span>, and the heartbeat and GitHub’s billing figures are its too{(snapshot?.landscape?.totals.repositories ?? 1) > 1 ? '; the other repositories are not covered yet' : ''}.{' '}
          <Link to="/settings#switch-repository">Keep the switch elsewhere</Link>
        </p>
      )}
      {!leaving && <form className="target-limits" onSubmit={save} aria-label={`Minimum and maximum for ${target.account}`}>
        <label className="field field-inline"><span>Minimum</span><input className="input input-number" inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} /></label>
        <label className="field field-inline"><span>Maximum</span><input className="input input-number" inputMode="numeric" placeholder="none" value={max} onChange={(e) => setMax(e.target.value)} /></label>
        <button type="submit" className="button button-secondary" disabled={sending}>Save</button>
        <span className="note">Runners kept ready, and the most it may hold, on each host.{organization && ` ${NO_MINIMUM_IN_GROUP}`}</span>
      </form>}
      <More label="More">
        <p>
          {organization
            ? `Runners register with the organization, in the runner group ${target.group?.name ?? '(not created yet)'}, which only these repositories may use. Running Man reads the group back before every registration.`
            : 'Runners register with this one repository and can take only its jobs.'}
        </p>
        <ul>{target.repositories.map((repository) => <li key={repository.id} className="mono">{repository.fullName}</li>)}</ul>
        {target.rate && target.rate.remaining !== null && (
          <p>GitHub requests left this hour for this installation: {target.rate.remaining}{target.rate.limit !== null ? ` of ${target.rate.limit}` : ''}.</p>
        )}
        {target.delayedUntil !== null && <p>Registrations were refused; the next is tried {formatTime(target.delayedUntil)}.</p>}
        <p>Capacity is one pool: a slot nobody needs goes to whichever account has jobs waiting, and comes back by itself. A busy runner is never moved.</p>
      </More>
    </>
  )
  return (
    <div
      id={`target-${target.id}`}
      className={`src-block ${linking.marked === target.id ? 'is-marked' : ''}`}
      onMouseEnter={() => mark(true)} onMouseLeave={() => mark(false)} onFocus={() => mark(true)} onBlur={() => mark(false)}
    >
    <details className="host-card" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className={`src-head ${inside ? 'src-head-inside' : ''}`} aria-label={inside ? `${target.account}, ${place}, ${target.label}` : `${target.account}, ${target.label}`}>
        <span className="host-caret" aria-hidden="true" />
        {inside ? <span className="host-name mono">{place}</span> : <h3 className="host-name">{target.account}</h3>}
        {narrow && !inside && sent ? <Counts places={[{ target, sent }]} /> : <span className="src-how">
          {inside ? wayIn(target) : howReached(target, sender)}
          {target.through && <span className="tag tag-plain target-through" title={target.through.line}>App on {target.through.account}</span>}
          {target.repositories.length === 0 && target.was && <> · was <span className="mono">{target.was.repository}</span></>}
        </span>}
        <span className="src-state">
          <span className={`status ${TONE[target.state] ?? 'status-danger'}`}>{target.label}</span>
          {target.attention && <span className="host-attention host-attention-danger">needs a look</span>}
        </span>
      </summary>
      {apart && open && <Repositories account={target.account} places={[{ target, sent: sent! }]} full={full} now={now} fold={fold} />}
      <div className={apart ? 'host-body src-apart' : 'host-body'}>
        {apart ? <More label="Settings" open={target.attention || undefined}>{settings}</More> : settings}
      </div>
    </details>
    {listed && (narrow ? !open && wants : true) && <Repositories account={target.account} places={[{ target, sent: sent! }]} full={full} now={now} notable={narrow} fold={fold} />}
    </div>
  )
}

/**
 * An account that reaches the pool in several places — repositories each on their own, or a runner group and a
 * repository beside it: one block, named once, with all its repositories in one table and each place beneath.
 */
function AccountBlock({ targets, sender, now, marked, fold, children }: { targets: TargetView[]; sender: LandscapeSender | null; now: number; marked: string | null; fold: boolean; children: ReactNode }) {
  const narrow = useNarrow()
  const places: Place[] = targets.flatMap((target) => {
    const sent = sender?.targets.find((entry) => entry.id === target.id)
    return sent && sent.repositories.length > 0 ? [{ target, sent }] : []
  })
  const attention = targets.some((target) => target.attention)
  const [open, setOpen] = useState(!narrow || attention)
  const wants = places.some(({ sent }) => sent.repositories.some(wantsALook))
  const first = targets[0]!
  const who = first.accountType === 'Organization' || targets.some((target) => target.kind === 'organization') ? 'organization' : first.accountType === 'User' ? 'personal account' : null
  const ways = [...new Set(targets.filter((target) => target.repositories.length > 0).map((target) => (target.kind === 'organization' ? wayIn(target) : 'on their own')))]
  const how = [who, ways.length === 1 && ways[0] === 'on their own' ? 'each repository on its own' : ways.length > 0 ? `in ${count(ways.length, 'way')}` : null, sender?.app.slug ? `App ${sender.app.slug}` : null].filter(Boolean).join(' · ')
  return (
    <div className={`src-block src-account ${targets.some((target) => target.id === marked) ? 'is-marked' : ''}`}>
      <details open={open} onToggle={(event) => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open) }}>
        <summary className="src-head" aria-label={`${first.account}, ${count(places.length, 'place')}`}>
          <span className="host-caret" aria-hidden="true" />
          <h3 className="host-name">{first.account}</h3>
          {narrow ? <Counts places={places} /> : <span className="src-how">{how}</span>}
          <span className="src-state">{attention && <span className="host-attention host-attention-danger">needs a look</span>}</span>
        </summary>
        {places.length > 0 && <Repositories account={first.account} places={places} full={false} now={now} fold={fold} />}
        <div className="src-places">{children}</div>
      </details>
      {/* Folded on a phone: what wants a look is still shown. */}
      {!open && wants && <Repositories account={first.account} places={places} full={false} now={now} notable />}
    </div>
  )
}

/** Every account and repository that sends jobs to the pool, how each reaches it, and the way to serve another repository. */
export default function TargetList({ request = apiFetch, ...linking }: { request?: typeof apiFetch } & Linking) {
  const { snapshot } = useAppState()
  const [choosing, setChoosing] = useState(false)
  if (!snapshot) return null
  const targets = snapshot.targets ?? []
  const notServed = snapshot.notServed ?? []
  const senders = snapshot.landscape?.senders ?? []
  const repositories = targets.reduce((sum, target) => sum + target.repositories.length, 0)
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  // Two repositories of one organization that are each served on their own are one account, not two; a row on its way out counts for none.
  const accounts = new Set(targets.filter((target) => target.repositories.length > 0).map((target) => target.account.toLowerCase())).size
  const granted = (target: TargetView) => targets.some((other) => same(other.account, target.account) && other.fallback === 'permission_missing')
  const senderOf = (target: TargetView) => senders.find((sender) => sender.targets.some((entry) => entry.id === target.id)) ?? null
  const shown = targets.filter((target) => !linking.only || linking.only.has(target.id))
  // One block per account, in the order its first place was added: an organization served repository by repository is one block.
  const accountsShown: TargetView[][] = []
  for (const target of shown) {
    const mine = accountsShown.find((group) => same(group[0]!.account, target.account))
    if (mine) mine.push(target)
    else accountsShown.push([target])
  }
  const idle = snapshot.landscape?.nothingServed ?? []
  const fold = shown.reduce((sum, target) => sum + target.repositories.length, 0) > FOLD_ABOVE
  const add = <button type="button" className={`button ${repositories === 0 ? 'button-primary' : 'button-secondary'}`} onClick={() => setChoosing(true)}>Add repositories</button>

  return (
    <section className="stack" aria-labelledby="targets-title">
      <div className="section-head">
        <h2 id="targets-title" className="section-heading">
          {repositories === 0
            ? 'No repository sends jobs here yet'
            : accounts > 1
              ? `${repositories} repositories of ${accounts} accounts send jobs here`
              : `${count(repositories, 'repository sends', 'repositories send')} jobs here`}
        </h2>
        {snapshot.github.connected && repositories > 0 && add}
      </div>
      {notServed.map((entry) => (
        <p key={entry.repoId} className="message message-warning message-flush" role="alert">
          <span className="mono">{entry.fullName}</span> {NOT_SERVED[entry.reason]}. It was stopped {formatTime(entry.at)}.
        </p>
      ))}
      {repositories === 0 && (
        <div className="card">
          <div className="card-body card-body-top">
            {snapshot.github.connected
              ? <p>Add the private repositories whose jobs these runners should take. Each is served as soon as it is ticked.</p>
              : <p>Create and install a GitHub App to let Running Man register runners. Repositories are added here afterwards.</p>}
          </div>
          <div className="card-actions">
            {snapshot.github.connected ? add : <Link to="/settings" className="button button-primary">Set up GitHub</Link>}
          </div>
        </div>
      )}
      {shown.length > 0 && (
        <div className="host-table src-list">
          <div className="src-cols" aria-hidden="true">
            <span>Repository</span>
            <span>Waiting</span>
            <span>Running</span>
            <span>Served today</span>
            <span>Runners now</span>
          </div>
          {accountsShown.map((mine) => {
            const row = (target: TargetView, inside: boolean) => {
              const sender = senderOf(target)
              return (
                <TargetRow
                  key={`${target.id}:${target.min}:${target.max}`} target={target} sender={sender} sent={sender?.targets.find((entry) => entry.id === target.id) ?? null}
                  full={repositories === 1} granted={granted(target)} request={request} onChoose={() => setChoosing(true)} linking={linking} inside={inside} fold={fold}
                />
              )
            }
            // One place: the row is the account's block, as it always was.
            if (mine.length === 1) return row(mine[0]!, false)
            return <AccountBlock key={mine[0]!.account.toLowerCase()} targets={mine} sender={senderOf(mine.find((target) => target.repositories.length > 0) ?? mine[0]!)} now={snapshot.landscape?.at ?? Date.now()} marked={linking.marked ?? null} fold={fold}>{mine.map((target) => row(target, true))}</AccountBlock>
          })}
        </div>
      )}
      {idle.length > 0 && (
        <p className="note">
          Connected, with nothing served: {idle.map((entry) => entry.account).join(', ')}.
        </p>
      )}
      {choosing && <ServeDialog request={request} onClose={() => setChoosing(false)} />}
    </section>
  )
}
