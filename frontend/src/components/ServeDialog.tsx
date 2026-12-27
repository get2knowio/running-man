import { useEffect, useState, type FormEvent } from 'react'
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
}

/** Which repositories are served: tick, save. Only private repositories of accepted installations are listed. */
export default function ServeDialog({ onClose, request = apiFetch }: { onClose: () => void; request?: typeof apiFetch }) {
  const { apply } = useAppState()
  const [repos, setRepos] = useState<Choice[] | null>(null)
  const [ticked, setTicked] = useState<Set<number>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)

  useEffect(() => {
    let current = true
    request<Choice[]>('/api/github/repos')
      .then((loaded) => {
        if (!current || !loaded) return
        setRepos(loaded)
        setTicked(new Set(loaded.filter((repo) => repo.served).map((repo) => repo.id)))
      })
      .catch((e) => current && setError(errorText(e)))
    return () => {
      current = false
    }
  }, [request])

  const add = (repos ?? []).filter((repo) => !repo.served && ticked.has(repo.id))
  const remove = (repos ?? []).filter((repo) => repo.served && !ticked.has(repo.id))
  const accounts = [...new Set((repos ?? []).map((repo) => repo.account))]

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
                  {repo.primary && <span className="note">primary: changed in Settings</span>}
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
