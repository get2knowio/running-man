import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import type { Snapshot } from '../../../shared/snapshot'
import { apiFetch, errorText } from '../api/client'
import { useAppState } from '../context/appStateStore'
import Modal from './Modal'

interface Choice {
  id: number
  fullName: string
  installationId: number
  account: string
  served?: boolean
  primary?: boolean
  /** False: served, and not among what GitHub lists for its App now (0.8.1). It can only be unticked. */
  reachable?: boolean
  /** The account that App is installed on, when it is not the repository's owner. */
  through?: string
}

/** Which repositories are served: tick, save. Only private repositories of accepted installations are listed. */
export default function ServeDialog({ onClose, request = apiFetch }: { onClose: () => void; request?: typeof apiFetch }) {
  const { apply, snapshot } = useAppState()
  const [listed, setRepos] = useState<Choice[] | null>(null)
  /** What was served when the dialog opened. */
  const servedAtOpen = useRef((snapshot?.targets ?? []).flatMap((target) => target.repositories.map((repository) => repository.id)))
  const [ticked, setTicked] = useState<Set<number>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)

  useEffect(() => {
    let current = true
    request<Choice[]>('/api/github/repos')
      .then((loaded) => {
        if (!current || !loaded) return
        setRepos(loaded)
        // Everything served starts ticked, listed by GitHub or not: only what is unticked is stopped.
        const unlistedNow = servedAtOpen.current.filter((id) => !loaded.some((repo) => repo.id === id))
        setTicked(new Set([...loaded.filter((repo) => repo.served).map((repo) => repo.id), ...unlistedNow]))
      })
      .catch((e) => current && setError(errorText(e)))
    return () => {
      current = false
    }
  }, [request])

  // What is served and not listed is out of its App's reach, or no longer private. It is shown all the same,
  // under its owner, so that serving it can be stopped here: otherwise there would be no way to untick it.
  const unlisted: Choice[] = (snapshot?.targets ?? []).flatMap((target) =>
    target.repositories
      .filter((repository) => !(listed ?? []).some((repo) => repo.id === repository.id))
      .map((repository) => ({
        id: repository.id,
        fullName: repository.fullName,
        installationId: 0,
        account: target.kind === 'repository' ? target.account : repository.fullName.split('/')[0]!,
        served: true,
        primary: repository.primary,
        reachable: false,
        ...(target.through ? { through: target.through.account } : {}),
      })),
  )
  const repos = listed ? [...listed, ...unlisted] : null
  const add = (repos ?? []).filter((repo) => !repo.served && ticked.has(repo.id))
  const remove = (repos ?? []).filter((repo) => repo.served && !ticked.has(repo.id))
  const accounts = [...new Set((repos ?? []).map((repo) => repo.account))]
  // An organization's repositories that are served on their own join the runner group a further repository gets (0.8.2).
  const joining = (snapshot?.targets ?? []).filter(
    (target) => target.kind === 'repository' && target.accountType === 'Organization' && !target.through && !target.paused && target.repositories.length > 0 &&
      add.some((repo) => repo.account.toLowerCase() === target.account.toLowerCase()) && !remove.some((repo) => repo.id === target.repositories[0]!.id),
  )
  const hasGroup = joining.length > 0 && joining.every((target) => (snapshot?.targets ?? []).some((other) => other.kind === 'organization' && other.account.toLowerCase() === target.account.toLowerCase()))

  async function save(event: FormEvent) {
    event.preventDefault()
    setError(null)
    setSending(true)
    try {
      const result = await request<{ snapshot: Snapshot }>('/api/served-repositories', {
        method: 'PUT',
        body: JSON.stringify({ add: add.map((repo) => ({ installationId: repo.installationId, repoId: repo.id })), remove: remove.map((repo) => repo.id) }),
      })
      if (result?.snapshot) apply(result.snapshot)
      onClose()
    } catch (e) {
      setError(errorText(e))
      setSending(false)
    }
  }

  function toggle(id: number) {
    setTicked((before) => {
      const next = new Set(before)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  return (
    <Modal label="Repositories to serve" wide onClose={onClose}>
      <form onSubmit={save}>
        <p>Private repositories only: a public repository is never served. Any repository you tick can run code on your hosts.</p>
        {error && <p className="message message-error message-flush" role="alert">{error}</p>}
        {!repos && !error && <p>Asking GitHub…</p>}
        {repos && repos.length === 0 && <p>No GitHub App installation you accepted can reach a private repository.</p>}
        <div className="serve-list">
          {accounts.map((account) => (
            <fieldset key={account} className="serve-account">
              <legend>{account}</legend>
              {repos!.filter((repo) => repo.account === account).map((repo) => (
                <label key={repo.id} className="check">
                  <input type="checkbox" checked={ticked.has(repo.id)} disabled={repo.primary} onChange={() => toggle(repo.id)} />
                  <span className="mono">{repo.fullName}</span>
                  {(repo.primary || repo.reachable === false) && (
                    <span className="note">
                      {[
                        repo.primary ? 'the cloud switch is kept here: stop serving it last, or keep the switch elsewhere in Settings' : null,
                        repo.reachable !== false
                          ? null
                          : `${repo.through ? `reached through an App installed on ${repo.through}, which cannot see it` : 'not among what GitHub lists for its App now'}${repo.primary ? '' : ': untick to stop serving it'}`,
                      ].filter(Boolean).join(' · ')}
                    </span>
                  )}
                </label>
              ))}
            </fieldset>
          ))}
        </div>
        {remove.length > 0 && (
          <p className="message message-warning message-flush">
            Stops serving {remove.map((repo) => repo.fullName).join(', ')}: idle runners are withdrawn, a running job finishes first.
          </p>
        )}
        {joining.length > 0 && (
          <p className="message message-info message-flush">
            {[...new Set(joining.map((target) => target.account))].join(', ')}: {joining.map((target) => target.repositories[0]!.fullName).join(', ')}{' '}
            {joining.length === 1 ? 'is' : 'are'} served on {joining.length === 1 ? 'its' : 'their'} own now. {hasGroup ? 'With what you add,' : 'If GitHub lets the App create a runner group there,'}{' '}
            {joining.length === 1 ? 'it joins' : 'they join'} the organization’s runner group{hasGroup ? '' : ' together with what you add'}: idle runners registered for{' '}
            {joining.length === 1 ? 'that repository' : 'those repositories'} alone are exchanged for runners of the group, and a running job finishes first.
            {!hasGroup && ' If GitHub does not, each repository is served on its own and its row says why.'}
          </p>
        )}
        <p className="note">
          An account that is missing: <Link to="/settings">install the App on it, or add another App</Link>, in Settings.
        </p>
        <div className="modal-actions">
          <button type="button" className="button button-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="button button-primary" disabled={sending || add.length + remove.length === 0}>
            {add.length + remove.length === 0 ? 'Nothing to change' : `Save${add.length ? `: serve ${add.length} more` : ''}${remove.length ? `${add.length ? ',' : ':'} stop ${remove.length}` : ''}`}
          </button>
        </div>
      </form>
    </Modal>
  )
}
