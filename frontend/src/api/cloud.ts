import type { CloudEventView, CloudView, SpendView } from '../../../shared/cloud-view'
import type { PermissionComparison } from '../../../shared/cloud'
import type { Snapshot } from '../../../shared/snapshot'
import { apiFetch } from './client'

export interface InstallationView {
  id: number
  account: string
  accountType: 'User' | 'Organization' | null
  repositorySelection: 'all' | 'selected'
  suspended: boolean
  inUse: boolean
  accepted: boolean
  serving?: boolean
  /** The stored App it belongs to (0.7.0). */
  appRef?: string | null
  permissions: PermissionComparison[]
  settingsUrl: string | null
}

export interface InstallationsView {
  readAt: number | null
  fresh: boolean
  app: {
    slug: string | null
    owner: string | null
    ownerType: 'User' | 'Organization' | null
    createdPublic: boolean | null
    links: {
      install: string
      settings: { url: string; confirmed: false } | null
      permissions: { url: string; confirmed: false } | null
    }
  }
  installations: InstallationView[]
  /** Every App stored here (0.7.0). Never a key. */
  apps?: AppView[]
  gone: Array<{ id: number; account: string }>
}

export interface AppView {
  ref: string
  slug: string
  owner: string | null
  ownerType: 'User' | 'Organization' | null
  primary: boolean
  targets: number
  installations: number
  links: { install: string; settings: { url: string; confirmed: false } | null; permissions: { url: string; confirmed: false } | null }
}

export interface RepoChoice {
  id: number
  fullName: string
  installationId?: number
  account?: string
}

export type SwitchBackChoice = { afterMinutes: number } | { at: number } | null

export interface SwitchRequest {
  target: string
  shownReadingAt: number | null
  switchBack?: SwitchBackChoice
  confirm?: string[]
}

/** Everything the cloud pages ask of the server. Components take one of these, so a test passes its own. */
export interface CloudApi {
  getCloud(): Promise<CloudView>
  refresh(): Promise<CloudView>
  switchTo(request: SwitchRequest): Promise<CloudView>
  setSwitchBack(choice: SwitchBackChoice): Promise<CloudView>
  getEvents(before?: number): Promise<{ events: CloudEventView[] }>
  createDestination(body: Record<string, unknown>): Promise<CloudView>
  updateDestination(id: string, body: Record<string, unknown>): Promise<CloudView>
  removeDestination(id: string): Promise<CloudView>
  saveCredential(id: string, credential: string): Promise<CloudView>
  removeCredential(id: string): Promise<CloudView>
  enterReading(id: string, body: { minutes: number; valueMicros: number; billedMicros?: number | null; appliesAt?: number }): Promise<CloudView>
  setBudget(body: Record<string, unknown>): Promise<CloudView>
  setGithubUsage(body: Record<string, unknown>): Promise<CloudView>
  setVariableName(name: string): Promise<CloudView>
  getSpend(period?: string): Promise<SpendView>
  getInstallations(): Promise<InstallationsView>
  acceptInstallation(id: number): Promise<InstallationsView>
  removeApp(ref: string): Promise<unknown>
  getRepos(): Promise<RepoChoice[]>
  chooseRepo(body: { repoId: number; installationId?: number; leaveVariable?: boolean }): Promise<Snapshot>
}

const send = <T,>(method: string, path: string, body?: unknown) =>
  apiFetch<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

export const cloudApi: CloudApi = {
  getCloud: () => apiFetch('/api/cloud'),
  refresh: () => send('POST', '/api/cloud/refresh', {}),
  switchTo: (request) => send('PUT', '/api/cloud/switch', request),
  setSwitchBack: (choice) => send('PUT', '/api/cloud/switch-back', choice),
  getEvents: (before) => apiFetch(`/api/cloud/events${before ? `?before=${before}` : ''}`),
  createDestination: (body) => send('POST', '/api/cloud/destinations', body),
  updateDestination: (id, body) => send('PUT', `/api/cloud/destinations/${encodeURIComponent(id)}`, body),
  removeDestination: (id) => send('DELETE', `/api/cloud/destinations/${encodeURIComponent(id)}`),
  saveCredential: (id, credential) => send('PUT', `/api/cloud/destinations/${encodeURIComponent(id)}/credential`, { credential }),
  removeCredential: (id) => send('DELETE', `/api/cloud/destinations/${encodeURIComponent(id)}/credential`),
  enterReading: (id, body) => send('POST', `/api/cloud/destinations/${encodeURIComponent(id)}/readings`, body),
  setBudget: (body) => send('PUT', '/api/cloud/budget', body),
  setGithubUsage: (body) => send('PUT', '/api/cloud/github-usage', body),
  setVariableName: (name) => send('PUT', '/api/cloud/variable-name', { name }),
  getSpend: (period) => apiFetch(`/api/cloud/spend${period ? `?period=${encodeURIComponent(period)}` : ''}`),
  getInstallations: () => apiFetch('/api/github/installations'),
  acceptInstallation: (id) => send('POST', `/api/github/installations/${id}/accept`, {}),
  removeApp: (ref) => apiFetch(`/api/github/apps/${encodeURIComponent(ref)}`, { method: 'DELETE' }),
  getRepos: () => apiFetch('/api/github/repos'),
  chooseRepo: (body) => send('PUT', '/api/github/repo', body),
}

/** Whether a response is the cloud view. Anything else is treated as not loaded. */
export const isCloudView = (value: unknown): value is CloudView =>
  typeof value === 'object' && value !== null && Array.isArray((value as CloudView).destinations) && typeof (value as CloudView).variableName === 'string'

export const isSpendView = (value: unknown): value is SpendView =>
  typeof value === 'object' && value !== null && Array.isArray((value as SpendView).destinations) && typeof (value as SpendView).period === 'string'

export const isInstallationsView = (value: unknown): value is InstallationsView =>
  typeof value === 'object' && value !== null && Array.isArray((value as InstallationsView).installations) && typeof (value as InstallationsView).app === 'object'
