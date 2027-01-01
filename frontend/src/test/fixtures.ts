import type { CloudSummary, CloudView, DestinationView, SpendView, DestinationSpend, StateView } from '../../../shared/cloud-view'
import { engineHoldText } from '../../../shared/reasons'
import type { EngineView } from '../../../shared/separation'
import { PERMISSIONS_NEEDED, type PermissionComparison } from '../../../shared/cloud'
import type { HeartbeatSetting, HeartbeatView } from '../../../shared/heartbeat'
import type { Figure } from '../../../shared/spend'
import type { CapacityView, HostUpdateView, HostView, LandscapeSender, LandscapeView, OfferingView, RunnerView, Snapshot, WorkerView } from '../../../shared/snapshot'
import type { CloudApi, InstallationsView } from '../api/cloud'

export function capacityView(overrides: Partial<CapacityView> = {}): CapacityView {
  return {
    status: 'stopped',
    sentence: 'Not started.',
    enabled: false,
    everEnabled: false,
    target: 1,
    effective: 0,
    localMax: 1,
    occupied: 0,
    actual: { starting: 0, idle: 0, busy: 0 },
    waitingFor: [],
    hold: null,
    drainRequestedAt: null,
    drainedConfirmedAt: null,
    recentChanges: [],
    desired: { enabled: false, target: 1, changedAt: 1, changedBy: 'alice' },
    confirmed: { containers: 0, runners: [], engine: true, maxRunners: 1, at: 1 },
    agreement: 'confirmed',
    ...overrides,
  }
}

export function runnerView(overrides: Partial<RunnerView> = {}): RunnerView {
  return {
    id: 'rnr_1',
    name: 'rm-build-mac-abc123',
    state: 'waiting',
    stateReason: null,
    contactLost: false,
    hostId: 'host_1',
    hostName: 'Build Mac',
    repoFullName: 'octo/private-repo',
    labels: ['self-hosted', 'linux', 'ARM64', 'docker-container', 'running-man-mac'],
    offering: 'linux/arm64/docker-container',
    runnerOs: 'linux',
    runnerArch: 'arm64',
    executionMethod: 'docker-container',
    imageRef: 'ghcr.io/actions/actions-runner:latest',
    imageId: 'sha256:' + 'a'.repeat(64),
    imageDigest: null,
    createdAt: 1,
    updatedAt: 1,
    endedAt: null,
    stopRequestedAt: null,
    containerRemoved: null,
    registrationRetired: null,
    display: 'idle',
    stateChangedAt: 1,
    startCause: 'fill',
    retireRequestedAt: null,
    retireReason: null,
    processExitCode: null,
    outcome: null,
    whatToDo: null,
    job: { known: false },
    jobFrom: null,
    interruption: null,
    lastConfirmedAt: null,
    adopted: false,
    ...overrides,
  }
}

export function offeringView(overrides: Partial<OfferingView> = {}): OfferingView {
  return {
    offering: 'linux/arm64/docker-container',
    os: 'linux',
    arch: 'arm64',
    method: 'docker-container',
    labels: ['self-hosted', 'linux', 'ARM64', 'docker-container', 'running-man-mac'],
    known: true,
    withdrawnAt: null,
    offeringMax: null,
    source: 'reported',
    capacity: capacityView(),
    ...overrides,
  }
}

/** What a host measured of an engine kind with every gate true (013). */
export const engineView = (overrides: Partial<EngineView> = {}): EngineView => ({
  tool: 'sbx 0.57.0',
  ownKernel: 'by_method',
  separation: { host: 'not_reached', lan: 'not_measured', peer: 'not_reached' },
  hostAgent: 'not_reachable',
  innerEngine: 'ok',
  observed: 'The control arrived; nothing else did (5 tests).',
  egress: 'limited',
  egressNames: 25,
  egressBlocked: null,
  machine: { cpus: 2, memoryMb: 4096 },
  survivesWorker: null,
  measuredAt: 1_800_000_000_000,
  validation: { passed: 0, failed: 0, lastFailure: null, recheckAt: null },
  hold: null,
  ...overrides,
})

/** A hold of an engine kind, with the words the server sends for it. */
export const engineHold = (code: string, detail: string | null = null): NonNullable<EngineView['hold']> => ({ code, ...engineHoldText(code), detail })

/** An engine runner's kind on a Mac, beside its containers. */
export const engineOffering = (overrides: Partial<OfferingView> = {}): OfferingView =>
  offeringView({
    offering: 'linux/arm64/sbx-sandbox',
    method: 'sbx-sandbox',
    labels: ['self-hosted', 'linux-sandbox', 'ARM64', 'sbx-sandbox', 'running-man-mac-sandbox'],
    offeringMax: 1,
    engine: engineView(),
    ...overrides,
  })

/** A Linux x64 offering, as a second host reports it. */
export const x64Offering = (overrides: Partial<OfferingView> = {}): OfferingView =>
  offeringView({
    offering: 'linux/x64/docker-container',
    arch: 'x64',
    labels: ['self-hosted', 'linux', 'X64', 'docker-container', 'running-man-2'],
    ...overrides,
  })

/**
 * One paired host. `capacity` is a shorthand for the capacity of its one offering (null: it has
 * reported no offering yet).
 */
/** A host's worker: by default the server's own version, installed by the setup command, with no update asked. */
export function workerView(overrides: Partial<WorkerView> = {}): WorkerView {
  return { version: '0.6.0', match: true, supported: true, relation: 'same', selfUpdate: { able: true }, install: { layout: 'managed', service: 'managed' }, update: null, ...overrides }
}

/** An update of a host's worker asked for here: by default just asked, from 0.5.0 to the server's 0.6.0. */
export function updateView(overrides: Partial<HostUpdateView> = {}): HostUpdateView {
  return {
    id: 'upd_1', fromVersion: '0.5.0', targetVersion: '0.6.0', requestedBy: 'alice', requestedAt: 1, state: 'requested', phase: null, since: 1, code: null,
    message: null, advice: null, hold: false, origin: 'dashboard', draining: null, turn: null, restoring: false, contactLost: null, look: null, notYet: null, again: false, runners: 0, waitingFor: [], returnBy: null,
    canCancel: true, canHold: false, canDismiss: false, canGoOn: false, runId: null,
    ...overrides,
  }
}

export function hostView(overrides: Partial<HostView> & { capacity?: CapacityView | null } = {}): HostView {
  const { capacity, ...rest } = overrides
  return {
    id: 'host_1',
    name: 'Build Mac',
    deploymentLabel: 'running-man-mac',
    extraLabels: [],
    reservedLabels: [],
    sharedLabels: [],
    kind: 'paired',
    os: 'darwin',
    maximum: { value: 1, setOn: 'host', known: true },
    offerings: capacity === null ? [] : [offeringView(capacity ? { capacity } : {})],
    counts: { records: { active: 0, at: 1 }, github: null, host: null, agree: null },
    recovery: { contactEpisodes: [], unrecognised: { containers: [], registrations: [] } },
    worker: workerView(),
    displayName: 'Build Mac',
    model: 'Mac14,12',
    chip: 'Apple M2',
    osVersion: '15.1',
    hwArch: 'arm64',
    workerVersion: '0.6.0',
    pairedAt: 1,
    lastSeenAt: 1,
    inContact: true,
    maxRunners: 1,
    maxRunnersKnown: true,
    architecture: { value: 'arm64', source: 'pairing', verifiedAt: 1 },
    engine: { available: true, observed: 'local, linux/aarch64', reason: null, reportedAt: 1 },
    perRunner: { cpus: null, memoryBytes: null, pidsLimit: 4096, hardened: true },
    reserved: null,
    reconcile: { state: 'complete', reason: null, since: null },
    lastCheck: null,
    isolation: { result: 'isolated', observed: 'same network: connection refused (the peer answered); other network: no answer (timed out)', at: 1 },
    ...rest,
  }
}

/** A second host: a Linux x64 machine with its own name and label. */
export const linuxHost = (overrides: Partial<HostView> & { capacity?: CapacityView | null } = {}): HostView =>
  hostView({
    id: 'host_2',
    name: 'rack-01',
    deploymentLabel: 'running-man-2',
    os: 'linux',
    displayName: 'rack-01',
    model: 'x86_64',
    chip: 'Intel(R) Xeon(R)',
    osVersion: 'Debian GNU/Linux 12',
    hwArch: 'x86_64',
    architecture: { value: 'x86_64', source: 'pairing', verifiedAt: 1 },
    engine: { available: true, observed: 'local, linux/x86_64', reason: null, reportedAt: 1 },
    offerings: [x64Offering(overrides.capacity ? { capacity: overrides.capacity } : {})],
    ...overrides,
  })

export function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  const hosts = overrides.hosts ?? [hostView()]
  const made: Snapshot = {
    operator: 'alice',
    github: { appCreated: true, connected: true, owner: 'octo', accessOk: true, missing: [], installations: { count: 1, approvalPending: false } },
    repo: { id: 1, fullName: 'octo/private-repo' },
    settings: { defaultDeploymentLabel: 'running-man-mac', runnerImage: 'ghcr.io/actions/actions-runner:latest', defaultRunnerImage: 'ghcr.io/get2knowio/running-man-runner:0.0.0' },
    hosts,
    pool: { hosts: hosts.length, hostCeiling: 16, runners: { wanted: 0, idle: 0, busy: 0 } },
    runners: [],
    recentRunners: [],
    targets: [],
    notServed: [],
    versions: { server: '0.6.0' },
    updateRun: null,
    lastRevocation: null,
    cloud: cloudSummary(),
    heartbeat: heartbeatView(),
    ...overrides,
  }
  return { ...made, landscape: overrides.landscape ?? landscapeFor(made) }
}

/**
 * The landscape as the server would state it for a snapshot of these fixtures: its accounts from the targets, a
 * target's waiting jobs on its first repository, a busy runner under the repository of its job. A test that is
 * about the landscape gives its own.
 */
export function landscapeFor(made: Snapshot, overrides: Partial<LandscapeView> = {}): LandscapeView {
  const senders: LandscapeSender[] = []
  for (const target of made.targets.filter((entry) => (entry.repositories?.length ?? 0) > 0)) {
    const mine = made.runners.filter((runner) => runner.target?.id === target.id)
    const sent = {
      id: target.id,
      group: target.group ? { name: target.group.name } : null,
      runners: target.runners,
      hosts: [...new Map(mine.map((runner) => [runner.hostId, { id: runner.hostId, name: runner.hostName }])).values()],
      repositories: target.repositories.map((repo, index) => ({
        id: repo.id, fullName: repo.fullName, waiting: index === 0 ? target.waiting : 0, oldestWaitingSince: null,
        running: mine.filter((runner) => runner.state === 'busy' && runner.jobFrom?.repository === repo.fullName)
          .map((runner) => ({ runnerId: runner.id, runnerName: runner.name, hostId: runner.hostId, hostName: runner.hostName, since: runner.stateChangedAt, url: runner.jobFrom?.url ?? null })),
        servedLately: [], noHostOffers: [], completeSince: null, behind: false, notLookedAt: null,
      })),
    }
    const sender = senders.find((entry) => entry.account.toLowerCase() === target.account.toLowerCase())
    if (sender) sender.targets.push(sent)
    else senders.push({
      account: target.account, accountType: target.accountType, via: target.kind === 'organization' ? 'runner_group' : 'each_repository', fallback: target.fallback,
      app: { ref: target.appRef ?? 'app_1', slug: 'running-man-test', installedOn: target.through?.account ?? target.account }, targets: [sent],
    })
  }
  const live = made.runners.filter((runner) => runner.endedAt === null)
  const of = (...states: string[]) => live.filter((runner) => states.includes(runner.state)).length
  const [busy, idle, starting] = [of('busy'), of('waiting'), of('requested', 'verifying', 'starting')]
  const repositories = senders.flatMap((sender) => sender.targets.flatMap((target) => target.repositories))
  return {
    at: NOW,
    totals: {
      hosts: made.hosts.length, runners: live.length, busy, idle, starting,
      other: live.length - busy - idle - starting, wanted: live.length, repositories: repositories.length, accounts: senders.length,
      waiting: repositories.reduce((sum, repo) => sum + (repo.waiting ?? 0), 0),
      waitingAtLeast: repositories.some((repo) => repo.notLookedAt !== null),
    },
    attention: [], senders, nothingServed: [], actsOn: made.repo?.fullName ?? null,
    ...overrides,
  }
}

export const NOW = 1_700_000_000_000

/** Off, as it is until an operator turns it on. */
export function heartbeatView(overrides: Partial<HeartbeatView> = {}): HeartbeatView {
  return { setting: null, status: 'off', reason: null, everyHost: true, lastDispatchedAt: null, lastSuccessAt: null, checkedAt: null, nextAttemptAt: null, permission: 'granted', ...overrides }
}

export function heartbeatSetting(overrides: Partial<HeartbeatSetting> = {}): HeartbeatSetting {
  return { enabled: true, workflow: 'runner-heartbeat.yml', ref: 'main', refIsDefault: false, intervalMinutes: 10, label: null, changedBy: 'alice', changedAt: NOW - 3_600_000, ...overrides }
}

export function stateView(overrides: Partial<StateView> = {}): StateView {
  return {
    kind: 'own',
    current: { kind: 'own', explicit: false, labels: null },
    changedOutside: false,
    changedBy: null,
    since: NOW - 3_600_000,
    sinceFrom: 'observed',
    durationMs: 3_600_000,
    readingAt: NOW - 20_000,
    attemptAt: NOW - 20_000,
    stale: false,
    error: null,
    ...overrides,
  }
}

export function cloudSummary(overrides: Partial<CloudSummary> = {}): CloudSummary {
  return {
    access: 'write',
    state: stateView(),
    pending: null,
    switchBack: null,
    warnings: [],
    availability: {
      ownCanTakeWork: true,
      reason: null,
      idle: 1,
      hosts: [{ hostId: 'host_1', name: 'Build Mac', canTakeWork: true, reason: null, idle: 1 }],
      waiting: 0,
      oldestWaitingSince: null,
    },
    unserved: 0,
    waitingForCloud: { jobs: 0, oldestSince: null, by: [] },
    spend: { period: '2023-11', totalMicros: null, budgetMicros: null, includesEstimate: false, incomplete: false, readAt: null, repositoriesCounted: 1, missing: [], unknownDestinations: [] },
    ...overrides,
  }
}

export function destinationView(overrides: Partial<DestinationView> = {}): DestinationView {
  return {
    id: 'dst_hosted',
    name: 'GitHub-hosted',
    kind: 'github_hosted',
    labels: ['ubuntu-24.04-arm'],
    declaredArch: 'arm64',
    rateMicrosPerMinute: 5_000,
    budgetMicros: null,
    included: { kind: 'none', value: null },
    usageSource: 'github_billing',
    usageUrl: null,
    credential: { configured: false, savedBy: null, savedAt: null },
    on: false,
    ...overrides,
  }
}

export const permissions = (statuses: Partial<Record<string, PermissionComparison['status']>> = {}): PermissionComparison[] =>
  // `heartbeat:actions` names the heartbeat's need apart from the runners' need of the same permission.
  // The two optional groups are not requested, as for every App Running Man creates.
  PERMISSIONS_NEEDED.map((need) => ({ ...need, status: statuses[`${need.group}:${need.key}`] ?? (need.group === 'heartbeat' ? undefined : statuses[need.key]) ?? (need.group === 'spend' || need.group === 'heartbeat' ? 'not_requested' : 'granted') }))

export function cloudView(overrides: Partial<CloudView> = {}): CloudView {
  return {
    ...cloudSummary(),
    at: NOW,
    repository: 'octo/private-repo',
    variableName: 'RUNNING_MAN_RUNS_ON',
    workflowLine: `runs-on: \${{ fromJSON(vars.RUNNING_MAN_RUNS_ON || '["self-hosted","linux","ARM64","running-man-mac"]') }}`,
    ownLabelSets: [{ hostId: 'host_1', hostName: 'Build Mac', offering: 'linux/arm64/docker-container', labels: ['self-hosted', 'linux', 'ARM64', 'docker-container', 'running-man-mac'] }],
    ownMeasuredArchs: ['arm64'],
    permissions: permissions(),
    pendingDetail: null,
    switchBackDetail: null,
    destinations: [destinationView()],
    unservedJobs: [],
    notRouted: [],
    waitingByRepository: [{ repository: 'octo/private-repo', waiting: 0 }],
    notLookedAt: [],
    observation: {
      completeSince: NOW - 86_400_000,
      behindSince: null,
      requestsThisHour: 42,
      requestsLimit: 600,
      repositories: [{ repository: 'octo/private-repo', completeSince: NOW - 86_400_000, behindSince: null }],
      installations: [{ account: 'octo', requestsThisHour: 42, requestsLimit: 600 }],
    },
    budget: { totalMicros: null, thresholds: [50, 80, 100], action: 'warn', comparisonDestinationId: null },
    githubUsage: { via: 'none', account: 'octo', accountType: 'Organization', tokenConfigured: false, tokenScopes: null, tokenSavedBy: null, tokenSavedAt: null, excludedSkus: [] },
    events: [],
    ...overrides,
  }
}

export function figure(overrides: Partial<Figure> = {}): Figure {
  return {
    basis: 'reported',
    minutes: 1240,
    valueMicros: 3_100_000,
    billedMicros: 0,
    coveredMicros: 3_100_000,
    readAt: NOW - 600_000,
    appliesAt: NOW - 900_000,
    source: 'github_billing',
    old: false,
    enteredBy: null,
    rateMicrosPerMinute: null,
    ...overrides,
  }
}

export function destinationSpend(overrides: Partial<DestinationSpend> = {}): DestinationSpend {
  return {
    id: 'dst_hosted',
    name: 'GitHub-hosted',
    kind: 'github_hosted',
    removed: false,
    figure: figure(),
    usageSource: 'github_billing',
    account: 'octo',
    failure: null,
    estimate: { jobs: 12, minutes: 96, rateMicrosPerMinute: 5_000, valueMicros: 480_000, observedAt: NOW - 60_000 },
    budgetMicros: 5_000_000,
    budgetLeftMicros: 1_900_000,
    allowance: null,
    byCategory: null,
    byRepository: null,
    byWorkflow: null,
    observedByRepository: [],
    observedByWorkflow: [],
    toKnow: null,
    ...overrides,
  }
}

export function spendView(overrides: Partial<SpendView> = {}): SpendView {
  return {
    at: NOW,
    period: '2023-11',
    current: true,
    periods: ['2023-11', '2023-10', '2023-09'],
    currency: 'USD',
    repository: 'octo/private-repo',
    counted: [{ repository: 'octo/private-repo', account: 'octo', served: true, completeSince: NOW - 86_400_000, behindSince: null }],
    countingWidenedAt: null,
    missing: [],
    destinations: [destinationSpend()],
    total: { valueMicros: 3_100_000, billedMicros: 0, minutes: 1240, basis: 'reported', includesEstimate: false, incomplete: false, estimatedParts: [], unknownParts: [] },
    budgets: [],
    thresholds: [50, 80, 100],
    action: 'warn',
    crossed: [],
    ownRunners: { jobs: 40, minutes: 310, comparison: null, savingMicros: null, byHost: [], basis: 'estimate', completeSince: NOW - 86_400_000, behindSince: null, observedAt: NOW - 60_000 },
    ...overrides,
  }
}

export function installationsView(overrides: Partial<InstallationsView> = {}): InstallationsView {
  return {
    readAt: NOW,
    fresh: true,
    app: {
      slug: 'running-man-test',
      owner: 'octo',
      ownerType: 'Organization',
      createdPublic: null,
      links: {
        install: '/github-app/install',
        settings: { url: 'https://github.com/organizations/octo/settings/apps/running-man-test', confirmed: false },
        permissions: { url: 'https://github.com/organizations/octo/settings/apps/running-man-test/permissions', confirmed: false },
      },
    },
    installations: [
      { id: 7, account: 'octo', accountType: 'Organization', repositorySelection: 'selected', suspended: false, inUse: true, accepted: true, permissions: permissions(), settingsUrl: 'https://github.com/organizations/octo/settings/installations/7' },
    ],
    gone: [],
    ...overrides,
  }
}

/** A stand-in for the server: answers with what it was given, and remembers each call. */
export function fakeCloudApi(start: { view?: CloudView; spend?: SpendView; installations?: InstallationsView } = {}) {
  const calls: Array<[keyof CloudApi, ...unknown[]]> = []
  const state = { view: start.view ?? cloudView(), spend: start.spend ?? spendView(), installations: start.installations ?? installationsView() }
  /** Set to make the next call of a method fail with this. */
  const failures = new Map<keyof CloudApi, unknown>()
  const answer = <T,>(name: keyof CloudApi, args: unknown[], value: () => T): Promise<T> => {
    calls.push([name, ...args])
    if (failures.has(name)) {
      const failure = failures.get(name)
      failures.delete(name)
      return Promise.reject(failure)
    }
    return Promise.resolve(value())
  }
  const view = (name: keyof CloudApi) => (...args: unknown[]) => answer(name, args, () => state.view)
  const api: CloudApi = {
    getCloud: view('getCloud'),
    refresh: view('refresh'),
    switchTo: view('switchTo'),
    setSwitchBack: view('setSwitchBack'),
    getEvents: (...args) => answer('getEvents', args, () => ({ events: state.view.events })),
    createDestination: view('createDestination'),
    updateDestination: view('updateDestination'),
    removeDestination: view('removeDestination'),
    saveCredential: view('saveCredential'),
    removeCredential: view('removeCredential'),
    enterReading: view('enterReading'),
    setBudget: view('setBudget'),
    setGithubUsage: view('setGithubUsage'),
    setVariableName: view('setVariableName'),
    getSpend: (...args) => answer('getSpend', args, () => state.spend),
    getInstallations: (...args) => answer('getInstallations', args, () => state.installations),
    acceptInstallation: (...args) => answer('acceptInstallation', args, () => state.installations),
    getRepos: (...args) => answer('getRepos', args, () => [{ id: 1, fullName: 'octo/private-repo', installationId: 7, account: 'octo' }]),
    chooseRepo: (...args) => answer('chooseRepo', args, () => snapshot()),
    removeApp: (...args) => answer('removeApp', args, () => ({})),
  }
  return { api, calls, state, failures, called: (name: keyof CloudApi) => calls.filter(([method]) => method === name).map(([, ...args]) => args) }
}
