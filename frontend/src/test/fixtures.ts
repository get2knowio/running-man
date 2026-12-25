import type { CapacityView, RunnerView, Snapshot } from '../../../shared/snapshot'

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
    labels: ['self-hosted', 'linux', 'ARM64', 'running-man-mac'],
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
    ...overrides,
  }
}

export function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    operator: 'alice',
    github: { appCreated: true, connected: true, owner: 'octo', accessOk: true, missing: [] },
    repo: { id: 1, fullName: 'octo/private-repo' },
    settings: { deploymentLabel: 'running-man-mac', runnerImage: 'ghcr.io/actions/actions-runner:latest' },
    host: {
      id: 'host_1',
      displayName: 'Build Mac',
      model: 'Mac14,12',
      chip: 'Apple M2',
      osVersion: '15.1',
      hwArch: 'arm64',
      workerVersion: '0.2.0',
      pairedAt: 1,
      lastSeenAt: 1,
      inContact: true,
      maxRunners: 1,
      maxRunnersKnown: true,
      architecture: { value: 'arm64', source: 'pairing', verifiedAt: 1 },
      engine: { available: true, observed: 'local, linux/aarch64', reason: null, reportedAt: 1 },
    },
    capacity: capacityView(),
    runners: [],
    recentRunners: [],
    ...overrides,
  }
}
