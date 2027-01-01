import { useEffect, useMemo, useRef, useState } from 'react'
import type { JobView, OwnReason } from '../../../shared/cloud-view'
import { formatDuration } from './money'
import More from './More'
import { groupJobs, HIDDEN_KEY, ROWS_SHOWN, workOf, type JobGroup } from './waitingJobs'

interface Props {
  jobs: JobView[]
  title: string
  empty: string
  /** Several repositories are served: each job says which it belongs to. */
  showRepository?: boolean
  /** A finding that is not about a job the own runners should be taking can be hidden, in this browser, until it changes. */
  dismissible?: boolean
  /** The jobs are a record of what was queued, not of what waits now: each says how long ago, and nothing of hosts. */
  record?: boolean
}

const WHY: Record<OwnReason, string> = {
  not_paired: 'nothing has registered',
  not_in_contact: 'out of contact',
  reconciling: 'being reconciled',
  pool_off: 'not started',
  draining: 'draining',
  held: 'launches are held',
  updating: 'draining for an update',
  all_busy: 'every runner busy or still starting',
  nothing_offered: 'offers nothing this release can run',
}

function readHidden(): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(HIDDEN_KEY) ?? '[]')
    return Array.isArray(stored) ? stored.filter((entry): entry is string => typeof entry === 'string') : []
  } catch {
    return []
  }
}

function writeHidden(keys: readonly string[]): void {
  try {
    if (keys.length) window.localStorage.setItem(HIDDEN_KEY, JSON.stringify(keys))
    else window.localStorage.removeItem(HIDDEN_KEY)
  } catch {
    // A browser that keeps nothing: hidden for this page only.
  }
}

/** A record names what each job asked for on its own line: it is not grouped. */
const askedFor = (job: JobView) =>
  job.ask === 'own'
    ? 'your own runners'
    : job.ask === 'no_host'
      ? 'something no host offers'
      : job.ask === 'unknown'
        ? 'a label Running Man does not know'
        : job.askedForName ?? 'cloud runners'

/** What the jobs of one block asked for, said once above them: the kind of ask, its labels, and the hosts that could take it. */
const sameAsk = (job: JobView): string =>
  [job.ask, job.askedForName ?? '', [...new Set(job.labels.map((label) => label.toLowerCase()))].sort().join(','), job.eligible.map((host) => `${host.hostId}:${host.reason ?? ''}`).join(',')].join('\n')

const ASKED: Record<JobView['ask'], string> = { own: 'For your own runners', no_host: 'No host offers', unknown: 'Label not known:', cloud: 'For cloud runners' }

const STATE: Record<JobView['state'], string> = { queued: '', in_progress: 'started, ', completed: 'finished, ' }

interface RowsProps {
  groups: JobGroup[]
  title: string
  showRepository: boolean
  record: boolean
  onHide?: (key: string) => void
}

/** At most `ROWS_SHOWN` rows; "N more" opens the rest in place, in a labelled region no taller than those rows were, that the keyboard reaches and scrolls. */
function Rows({ groups, title, showRepository, record, onHide }: RowsProps) {
  const [open, setOpen] = useState(false)
  // Opened, the list keeps the height its first rows had: the card does not grow, and the rest scroll in place.
  const [height, setHeight] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  const expanded = open && groups.length > ROWS_SHOWN
  // Waiting jobs stand under what they asked for, in the order the first of each ask has: own runners first, the longest wait first.
  const asks = [...new Set(groups.map((group) => sameAsk(group.oldest)))]
  const ordered = record ? groups : asks.flatMap((ask) => groups.filter((group) => sameAsk(group.oldest) === ask))
  const shown = expanded ? ordered : ordered.slice(0, ROWS_SHOWN)
  const rows = (
    <ul aria-label={title} className="plain-list" ref={list}>
      {shown.flatMap(({ key, jobs, oldest, newest, names }, index) => {
        const where = showRepository && oldest.repository ? <><span className="mono">{oldest.repository}</span> · </> : null
        const link = oldest.url && <> · <a href={oldest.url} target="_blank" rel="noreferrer">open in GitHub</a></>
        if (record) {
          return [
            <li key={key}>
              {where}{workOf({ oldest, names })}{jobs > 1 && <> · {jobs} jobs</>} · asked for {askedFor(oldest)} (<span className="mono">{oldest.labels.join(', ')}</span>) ·{' '}
              {`${jobs > 1 ? 'the latest ' : ''}${STATE[newest.state]}queued ${formatDuration(newest.waitedMs)} ago`}{link}
            </li>,
          ]
        }
        const ask = sameAsk(oldest)
        const first = index === 0 || sameAsk(shown[index - 1]!.oldest) !== ask
        return [
          // Said once for every job beneath it. Not an item of the list: the items are the jobs.
          first && (
            <li key={`ask:${ask}`} role="presentation" className="job-ask">
              {ASKED[oldest.ask]}{oldest.ask === 'own' ? ' (' : ' '}<span className="mono">{oldest.labels.join(', ')}</span>{oldest.ask === 'own' && ')'}
              {oldest.eligible.length > 0 && (
                <span className="job-ask-hosts"> · could run on: {oldest.eligible.map((host) => `${host.name}${host.reason ? ` (${WHY[host.reason] ?? "for a reason this page does not know"})` : ''}`).join(', ')}.{oldest.eligible.some((host) => host.reason === null) && ' GitHub chooses among those that are idle.'}</span>
              )}
            </li>
          ),
          <li key={key} className="job-row">
            {where}{workOf({ oldest, names })}{jobs > 1 && <> · {jobs} jobs</>} · {`${jobs > 1 ? 'the oldest ' : ''}waiting ${formatDuration(oldest.waitedMs)}`}{link}
            {onHide && oldest.ask !== 'own' && (
              <> · <button type="button" className="link-button" onClick={() => onHide(key)} aria-label={`Hide ${oldest.workflowName ?? 'this job'}${showRepository && oldest.repository ? ` in ${oldest.repository}` : ''}`}>hide</button></>
            )}
          </li>,
        ]
      })}
    </ul>
  )
  const toggle = () => {
    if (!open) setHeight(list.current?.offsetHeight ?? 0)
    setOpen(!open)
  }
  return (
    <>
      {expanded ? (
        <div className="job-scroll" role="region" aria-label={`${title}: all ${groups.length}`} tabIndex={0} style={height > 0 ? { maxHeight: height } : undefined}>{rows}</div>
      ) : rows}
      {groups.length > ROWS_SHOWN && (
        <p>
          <button type="button" className="link-button" aria-expanded={expanded} onClick={toggle}>
            {expanded ? 'Show fewer' : `${groups.length - ROWS_SHOWN} more`}
          </button>
        </p>
      )}
    </>
  )
}

/**
 * Jobs of the repositories served, with what each asked for and which hosts could take it. Links go to GitHub.
 *
 * Grouped: jobs that asked for the same thing stand under one line that says it once, so no row repeats it.
 * Bounded: identical asks of one workflow are one row with a count; the jobs the own runners should be taking come first, the
 * longest wait first, then those no host offers; at most five rows show, and the rest open in a region that
 * scrolls by itself. Jobs that name a label nobody knows are a group of their own, closed.
 *
 * A row describes a job still queued at GitHub, so it cannot be deleted. One that is not for the own runners to take
 * can be hidden: kept in this browser by repository, workflow and labels, until the finding goes away. One that
 * comes back later shows again.
 */
export default function UnservedJobs({ jobs, title, empty, showRepository = false, dismissible = false, record = false }: Props) {
  const [hidden, setHidden] = useState<string[]>(() => (dismissible ? readHidden() : []))
  // A job that waits for a cloud runner is not listed here, whoever sent it.
  const groups = useMemo(() => groupJobs(jobs.filter((job) => record || job.ask !== 'cloud')), [jobs, record])
  // What is no longer there is forgotten, so that it shows when it comes back.
  const present = useMemo(() => new Set(groups.filter((group) => group.oldest.ask !== 'own').map((group) => group.key)), [groups])
  const kept = useMemo(() => hidden.filter((key) => present.has(key)), [hidden, present])
  if (kept.length !== hidden.length) setHidden(kept)
  useEffect(() => {
    if (dismissible && kept.length !== readHidden().length) writeHidden(kept)
  }, [dismissible, kept])
  const visible = groups.filter((group) => !kept.includes(group.key))
  const hide = dismissible
    ? (key: string) => {
        const next = [...kept, key]
        setHidden(next)
        writeHidden(next)
      }
    : undefined
  const restore = () => {
    setHidden([])
    writeHidden([])
  }
  const own = visible.filter((group) => group.oldest.ask === 'own')
  const noHost = visible.filter((group) => group.oldest.ask === 'no_host')
  const main = record ? visible : [...own, ...noHost]
  const unknown = record ? [] : visible.filter((group) => group.oldest.ask === 'unknown')
  const unknownJobs = unknown.reduce((sum, group) => sum + group.jobs, 0)
  return (
    <>
      {!record && (
        <p>
          <span id={`jobs-${title.replaceAll(' ', '-')}`} className="list-label">{title}</span>
          {groups.length === 0 && <> <span>{empty}</span></>}
        </p>
      )}
      {main.length > 0 && <Rows groups={main} title={title} showRepository={showRepository} record={record} onHide={hide} />}
      {!record && noHost.length > 0 && (
        <More label="No host offers this: what it means">
          <p>
            No host’s runners carry every one of these labels, so the job waits in GitHub’s queue. Running Man cannot serve it and cannot move it.
          </p>
        </More>
      )}
      {unknown.length > 0 && (
        <More label={`${unknownJobs} ${unknownJobs === 1 ? 'job' : 'jobs'} asked for a label Running Man does not know`}>
          <Rows groups={unknown} title="Jobs that asked for a label Running Man does not know" showRepository={showRepository} record={false} onHide={hide} />
        </More>
      )}
      {kept.length > 0 && (
        <p className="note" aria-label="Hidden findings">
          {kept.length} hidden · <button type="button" className="link-button" onClick={restore}>show</button>
        </p>
      )}
    </>
  )
}
