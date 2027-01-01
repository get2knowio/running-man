import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { githubPage } from '../../../shared/github-url'
import type { HostView, RunnerView } from '../../../shared/snapshot'
import Interruption from './Interruption'
import HowItEnded from './HowItEnded'
import { cannotAskText, offeringTitle } from './hostText'
import { ago, workName } from './landscapeText'
import { cleanupLeft, CONTAINER_UNCONFIRMED, containerUnconfirmed } from './runnerState'
import StatusBadge from './StatusBadge'

/** Whom a runner serves, in one phrase: the repository of its job, or what it is registered for. */
function Serves({ runner, now, lead }: { runner: RunnerView; now: number; lead: ReactNode }) {
  const target = runner.target
  const group = target?.kind === 'organization'
  const registered = target ? (group ? target.account : (target.repository ?? target.account)) : runner.repoFullName || null
  const tag = group ? <span className="tag tag-plain" title={`Registered with ${target.account}, in its runner group: it takes a job of any repository of the group`}>group</span> : null
  // A busy runner whose job has not been read at all yet is said the same way as one whose repository is not found yet.
  const from = runner.jobFrom ?? (runner.state === 'busy' && runner.endedAt === null ? { repository: null, workflow: null, url: null } : null)
  if (from) {
    // Checked here as on the server: nothing but an https page of GitHub's own host becomes a link.
    const url = githubPage(from.url)
    const work = workName(from) ?? (url ? 'job on GitHub' : null)
    return (
      // The whole of it as a title: past two lines it is cut.
      <span className="runner-serves" title={[from.repository, work].filter(Boolean).join(' · ') || undefined}>
        {lead}
        {from.repository
          ? <span className="mono runner-serves-repo">{from.repository}</span>
          : <span className="runner-serves-unknown" title={`Its job has not been found yet in the repositories of ${registered ?? 'its account'}. They are looked through, a few at a time, while it is busy.`}>job not known yet{registered ? <> (<span className="mono">{registered}</span>{tag})</> : null}</span>}
        {work && <> · {url ? <a href={url} target="_blank" rel="noreferrer">{work}</a> : work}</>}
        {runner.endedAt === null && runner.state === 'busy' && <> · {ago(runner.stateChangedAt, now)}</>}
      </span>
    )
  }
  if (!registered) return <span className="runner-serves">{lead}—</span>
  const word = runner.contactLost ? 'was ready for' : runner.display === 'idle' ? 'ready for' : 'for'
  return <span className="runner-serves" title={`${word} ${registered}`}>{lead}{word} <span className="mono">{registered}</span>{tag}</span>
}

/**
 * The runners that occupy a slot on one host, one line each, saying whom each serves. On a host that offers
 * several kinds the lines are grouped by kind; where it offers one, the host's own row says it all.
 */
export default function RunnerLines({ host, runners, hidden, now, marked, onMark, onStop, onCleanup }: {
  host: HostView
  runners: RunnerView[]
  /** Runners of this host that a chosen scope leaves out. */
  hidden: number
  /** The server's clock, from which ages are counted. */
  now: number
  marked?: string | null
  onMark?: (targetId: string | null) => void
  onStop: (runner: RunnerView) => void
  onCleanup: (runner: RunnerView) => void
}) {
  if (runners.length === 0 && hidden === 0) return null
  const known = host.offerings.filter((offering) => offering.known)
  const kinds = known.length > 1 ? known.filter((offering) => runners.some((runner) => runner.offering === offering.offering)) : []
  const groups: Array<{ title: string | null; list: RunnerView[] }> = kinds.length > 0 ? kinds.map((offering) => ({ title: offeringTitle(offering), list: runners.filter((runner) => runner.offering === offering.offering) })) : [{ title: null, list: runners }]
  /** The kinds whose method did not answer at the host's last list: their runners are as last known. */
  const silent = new Set(known.filter((offering) => offering.own?.cannotAsk).map((offering) => offering.offering))
  const whySilent = cannotAskText(host)
  // A runner of a kind the host no longer reports is still a runner on it.
  const stray = kinds.length > 0 ? runners.filter((runner) => !kinds.some((offering) => offering.offering === runner.offering)) : []
  if (stray.length > 0) groups.push({ title: 'Another kind', list: stray })

  return (
    <div className="runner-lines">
      {groups.map((group) => (
        <ul key={group.title ?? 'all'} aria-label={group.title ? `Runners on ${host.name}: ${group.title}` : `Runners on ${host.name}`}>
          {group.title && <li className="runner-kind-head" aria-hidden="true">{group.title}{group.list.some((runner) => silent.has(runner.offering)) && <span className="runner-kind-silent"> · {whySilent}</span>}</li>}
          {group.list.map((runner) => {
            const left = cleanupLeft(runner)
            const unconfirmed = containerUnconfirmed(runner)
            const isMarked = marked !== null && marked !== undefined && runner.target?.id === marked
            // One that has ended is listed only while something of it is left: it says first how it ended, then why it is still here.
            const details = runner.outcome !== null || runner.interruption || runner.stateReason || runner.whatToDo || left.length > 0 || unconfirmed
            return (
              <li
                key={runner.id}
                className={`runner-line ${isMarked ? 'is-marked' : ''}`}
                onMouseEnter={() => onMark?.(runner.target?.id ?? null)} onMouseLeave={() => onMark?.(null)}
                onFocus={() => onMark?.(runner.target?.id ?? null)} onBlur={() => onMark?.(null)}
              >
                <span className="runner-line-state">
                  {runner.contactLost
                    ? <span className="status status-muted" title={`Contact with ${runner.hostName} is lost; this may be out of date.`}>not confirmed</span>
                    : silent.has(runner.offering) && runner.endedAt === null
                      // Its kind could not be asked: what it was last known to be is not shown as what it is.
                      ? <span className="status status-muted" title={`Last known ${runner.display}. ${whySilent}`}>not confirmed<span className="sr-only">: last known {runner.display}. {whySilent}</span></span>
                      : <StatusBadge state={runner.display} />}
                </span>
                <Serves runner={runner} now={now} lead={isMarked && <span className="sr-only">(marked) </span>} />
                <Link className="mono runner-line-name" to={`/runners/${runner.id}`}>{runner.name}</Link>
                <span className="runner-line-actions">
                  {runner.endedAt === null && <button type="button" className="button button-ghost button-small" aria-label={`Stop ${runner.name}`} onClick={() => onStop(runner)}>Stop</button>}
                  {(left.length > 0 || unconfirmed) && <button type="button" className="button button-warning button-small" aria-label={`Retry cleanup of ${runner.name}`} onClick={() => onCleanup(runner)}>Retry cleanup</button>}
                </span>
                {details && (
                  <div className="runner-line-detail">
                    <HowItEnded runner={runner} />
                    <Interruption interruption={runner.interruption} />
                    {runner.stateReason && <div>{runner.stateReason}</div>}
                    {runner.whatToDo && <div>{runner.whatToDo}</div>}
                    {left.length > 0 && <div>Cleanup did not finish. Still there: {left.join(' and ')}.</div>}
                    {unconfirmed && <div>{CONTAINER_UNCONFIRMED}</div>}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      ))}
      {hidden > 0 && <p className="runner-lines-hidden">{hidden === 1 ? '1 other runner' : `${hidden} other runners`} not shown</p>}
    </div>
  )
}
