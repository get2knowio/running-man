import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useLocation } from 'react-router-dom'
import type { Snapshot } from '../../../shared/snapshot'
import { ApiError, apiFetch, errorText, isConnectionProblem } from '../api/client'
import { usePolling } from '../api/poll'
import CloudSettings from '../components/CloudSettings'
import HeartbeatSettings from '../components/HeartbeatSettings'
import InstallationsSection from '../components/InstallationsSection'
import More from '../components/More'
import Topbar from '../components/Topbar'
import TrustedNotice from '../components/TrustedNotice'
import { useAppState } from '../context/appStateStore'

interface Repo {
  id: number
  fullName: string
  /** The installation that gives access to it, and the account that installation is on. */
  installationId?: number
  account?: string
  /** Served already (0.7.0). */
  served?: boolean
}

/** Why the repository and the image cannot change now, or null. They are one for every host, so every host must be drained. */
function lockedReason({ hosts, runners }: Snapshot): string | null {
  const started = hosts.filter((host) => host.offerings.some((offering) => offering.capacity?.enabled))
  if (started.length > 0) return `Drain ${started.map((host) => host.name).join(', ')} first, then change this. It is the same for every host.`
  if (runners.length > 0) return 'Wait until every runner has been removed. The dashboard shows what is still awaited.'
  return null
}

function RepositoryPicker({ snapshot, onSaved }: { snapshot: Snapshot; onSaved: (snapshot: Snapshot) => void }) {
  const [all, setRepos] = useState<Repo[] | null>(null)
  const [choice, setChoice] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const [leave, setLeave] = useState<string | null>(null)

  usePolling(
    ({ signal }) =>
      apiFetch<Repo[]>('/api/github/repos').then(
        (found) => { if (!signal.aborted) { setRepos(found); setError(null) } },
        (e) => {
          if (!signal.aborted && !isConnectionProblem(e)) setError(errorText(e))
          throw e
        }
      ),
    []
  )

  // The dashboard's "Keep the switch elsewhere" leads here: the section is brought into view and takes the focus.
  // The address of before 014 still does.
  const heading = useRef<HTMLHeadingElement>(null)
  const { hash } = useLocation()
  useEffect(() => {
    if (hash !== '#switch-repository' && hash !== '#primary-repository') return
    heading.current?.scrollIntoView?.({ block: 'start' })
    heading.current?.focus({ preventScroll: true })
  }, [hash])

  // With several repositories served, this one is only a choice among them: nothing is drained for it.
  const several = (snapshot.targets ?? []).reduce((sum, target) => sum + target.repositories.length, 0) > 1
  const repos = all && several ? all.filter((repo) => repo.served) : all
  // The saved repository may have left the list; the select then shows the first one, so submit that.
  const wanted = repos?.find((repo) => repo.id === (choice ?? snapshot.repo?.id))
  const selected = (wanted ?? repos?.[0])?.id ?? null
  const reason = several ? null : lockedReason(snapshot)
  // This repository's owner is not the account its App is installed on, and that App cannot see it (0.8.1).
  const stranded = (snapshot.targets ?? []).find((target) => target.primary && target.through && target.state === 'repo_unavailable') ?? null
  const locked = reason !== null

  // The installation the connected repository is reached through; sent only when the choice is on another one.
  const inUse = repos?.find((repo) => repo.id === snapshot.repo?.id)?.installationId
  const chosen = wanted ?? repos?.[0]
  const accounts = [...new Set((repos ?? []).map((repo) => repo.account).filter((account): account is string => Boolean(account)))]

  async function save(event: FormEvent | null, leaveVariable = false) {
    event?.preventDefault()
    setError(null)
    setSaved(null)
    const left = snapshot.repo
    const other = chosen?.installationId !== undefined && inUse !== undefined && chosen.installationId !== inUse
    try {
      const now = await apiFetch<Snapshot>('/api/github/repo', {
        method: 'PUT',
        body: JSON.stringify({ repoId: selected, ...(other ? { installationId: chosen!.installationId } : {}), ...(leaveVariable ? { leaveVariable: true } : {}) }),
      })
      onSaved(now)
      setLeave(null)
      // What follows the repository by itself, and what is a setting of each repository and has to be made again.
      setSaved(
        left && now.repo && left.id !== now.repo.id
          ? `Saved. The cloud switch, the budgets and reported spend now act on ${now.repo.fullName}; the budgets themselves are unchanged. ${
              now.heartbeat?.setting ? 'The heartbeat is as it was last set for this repository.' : 'The heartbeat is set for each repository: it is off for this one until you turn it on below.'
            } The switch variable in ${left.fullName} is left as it is: Running Man no longer reads or changes it.`
          : 'Saved.'
      )
    } catch (e) {
      // The switch of the repository being left is not on own runners: the operator decides whether to leave it so.
      if (e instanceof ApiError && (e.code === 'cloud_switch_on' || e.code === 'cloud_state_unknown')) setLeave(e.code)
      else setError(errorText(e))
    }
  }

  return (
    <form className="form-section" onSubmit={save}>
      <h2 className="section-title" id="switch-repository" tabIndex={-1} ref={heading}>Where the cloud switch is kept</h2>
      <p className="note">
        The cloud switch and its variable, the budgets, GitHub’s billing figures and the heartbeat still act on this one repository; the others served are not covered yet.{' '}
        {several ? 'It is chosen among the repositories served; runners are not interrupted.' : 'Further repositories are added on the dashboard.'}
      </p>
      {error && <p className="message message-error message-flush" role="alert">{error}</p>}
      {saved && <p className="message message-info message-flush" role="alert">{saved}</p>}
      {stranded && snapshot.repo && (
        <p className="message message-warning message-flush" role="alert">
          <span className="mono">{snapshot.repo.fullName}</span>, where the cloud switch is kept, belongs to {stranded.account} and is reached through an App installed on {stranded.through!.account}, which cannot see it.{' '}
          {several
            ? 'Choose one of the repositories served below; then stop serving it on the dashboard.'
            : `Choose a repository of ${stranded.through!.account} below, or add its repositories on the dashboard first, which needs no drain.`}
        </p>
      )}
      {leave && (
        <div className="message message-warning message-flush" role="alert">
          {leave === 'cloud_switch_on'
            ? 'The cloud switch of the repository you are leaving does not read "own runners". Its workflows will keep sending new jobs there, and Running Man will no longer watch or change it.'
            : 'Running Man cannot read the cloud switch of the repository you are leaving right now, so it cannot say where its new jobs go.'}{' '}
          Switch back to your own runners on the dashboard first, or leave the variable as it is.
          <div><button type="button" className="button button-warning" onClick={() => save(null, true)}>Change repository and leave the variable as it is</button></div>
        </div>
      )}
      <TrustedNotice />
      <label className="field">
        <span>Private repository</span>
        <select className="input" value={selected ?? snapshot.repo?.id ?? ''} disabled={!repos?.length || locked} onChange={(e) => setChoice(Number(e.target.value))}>
          {/* Until the list has arrived the field still says which repository holds the switch: the stored one. */}
          {!repos && snapshot.repo && <option value={snapshot.repo.id}>{snapshot.repo.fullName}</option>}
          {accounts.length > 1
            ? accounts.map((account) => (
                <optgroup key={account} label={`Account ${account}`}>
                  {repos?.filter((repo) => repo.account === account).map((repo) => <option key={repo.id} value={repo.id}>{repo.fullName}</option>)}
                </optgroup>
              ))
            : repos?.map((repo) => <option key={repo.id} value={repo.id}>{repo.fullName}</option>)}
        </select>
        <small>
          {reason !== null
            ? reason
            : repos && repos.length === 0
              ? 'The GitHub App installation cannot access any private repository.'
              : 'Only private repositories are listed. Public repositories are declined.'}
        </small>
      </label>
      <div><button type="submit" className="button button-primary" disabled={selected === null || locked}>Use this repository</button></div>
    </form>
  )
}

function RunnerSettings({ snapshot, onSaved }: { snapshot: Snapshot; onSaved: (snapshot: Snapshot) => void }) {
  const [image, setImage] = useState(snapshot.settings.runnerImage)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const reason = lockedReason(snapshot)
  const locked = reason !== null

  async function save(event: FormEvent) {
    event.preventDefault()
    setMessage(null)
    try {
      onSaved(await apiFetch<Snapshot>('/api/settings', { method: 'PUT', body: JSON.stringify({ runnerImage: image }) }))
      setMessage({ ok: true, text: 'Saved.' })
    } catch (e) {
      setMessage({ ok: false, text: errorText(e) })
    }
  }

  return (
    <form className="form-section" onSubmit={save}>
      <h2 className="section-title">Runner</h2>
      {reason && <p className="message message-info message-flush">{reason}</p>}
      {message && <p className={`message message-flush ${message.ok ? 'message-info' : 'message-error'}`} role="alert">{message.text}</p>}
      <p className="note">Each host has its own label, edited on its card on the dashboard.</p>
      <label className="field">
        <span>Runner image</span>
        <input className="input mono" value={image} disabled={locked} onChange={(e) => setImage(e.target.value)} />
        <small>
          The same for every host. Each host verifies it for its own architecture before every start; a host the image has no build for is held.{' '}
          {snapshot.settings.runnerImage === snapshot.settings.defaultRunnerImage
            ? 'This is the default: the runner image of this release. It changes when the server is upgraded, and stays as it is once you name another.'
            : <>You named this image, so it stays as it is. The default of this release is <code className="mono">{snapshot.settings.defaultRunnerImage}</code>: save that name to go back to it.</>}
        </small>
      </label>
      <div><button type="submit" className="button button-primary" disabled={locked}>Save</button></div>
    </form>
  )
}

export default function Settings() {
  const { snapshot, apply } = useAppState()
  const github = snapshot?.github

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">Skip to the settings</a>
      <Topbar />
      <main id="main" className="form-page">
        <header className="page-head">
          <h1 className="page-title">Settings</h1>
          <p className="page-lede">GitHub, the repository, the runner image, the heartbeat and where else new jobs may go.</p>
        </header>
        <div className="form-layout">
          <aside className="form-aside">
            <More label="Credentials stay here">
              <p>The App's private key is encrypted on this server. A host only ever receives a single-use configuration for one runner.</p>
              <p>A read-only token for GitHub's billing figures and a credential for a usage address can be stored too. Both are encrypted here, tried once before they are kept, and never shown again.</p>
              <p>An App created before 0.5.0 lacks the permission for the cloud switch. It can be added in GitHub without re-creating the App: see GitHub App installations.</p>
              <p>The availability heartbeat is off unless you turn it on. It needs "Actions: Read and write", which allows more than the heartbeat uses and which the App does not request unless its owner adds it; it is added the same way, and only if you turn the heartbeat on.</p>
            </More>
          </aside>
          <div className="form-card">
            {!snapshot && <div className="form-section">Loading…</div>}
            {snapshot && github && (
              <>
                <InstallationsSection connected={github.connected} appCreated={github.appCreated} owner={github.owner} heartbeatOn={snapshot.heartbeat?.setting?.enabled === true} />
                {github.connected && <RepositoryPicker snapshot={snapshot} onSaved={apply} />}
                <RunnerSettings snapshot={snapshot} onSaved={apply} />
                {github.connected && snapshot.repo && (
                  <HeartbeatSettings key={snapshot.repo.id} snapshot={snapshot} onSaved={apply} />
                )}
                {github.connected && snapshot.repo && <CloudSettings stamp={`${snapshot.repo.id}:${snapshot.cloud?.access ?? ''}:${snapshot.hosts.map((host) => [host.deploymentLabel, ...host.extraLabels].join('+')).join(',')}`} />}
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  )
}
