import type { HostView, OfferingView } from '../../../shared/snapshot'

/** What a host is called in a sentence. Chosen from the operating system its worker measured, never from its name. */
export const hostNoun = (host: Pick<HostView, 'os'> | null | undefined): 'Mac' | 'host' => (host?.os === 'darwin' ? 'Mac' : 'host')

/**
 * The operating system of the machine itself, as measured, in one word for a row. A worker older than 0.6.0 does
 * not say, and ran only on macOS: the row says macOS, and `hostOsNote` says, where there is room, why it is not measured.
 */
export const hostOs = (host: Pick<HostView, 'os'>): string => (host.os === 'linux' ? 'Linux' : 'macOS')

/** Said in the opened row, never in the row itself, where it was cut off on a phone. */
export const hostOsNote = (host: Pick<HostView, 'os'>): string | null =>
  host.os === 'linux' || host.os === 'darwin' ? null : 'Shown as macOS (its worker is too old to say): a worker older than 0.6.0 ran only on macOS and does not report the system it runs on.'

const OS: Record<string, string> = { linux: 'Linux', macos: 'macOS', windows: 'Windows' }
const ARCH: Record<string, string> = { arm64: 'ARM64', x64: 'x64' }
const METHOD: Record<string, string> = { 'docker-container': 'in a container', 'tart-vm': 'in a virtual machine' }

const MANY: Record<string, string> = { 'docker-container': 'Docker', 'tart-vm': 'VM' }

/**
 * What a host's runners are, for its row: "Linux ARM64 Docker", a Linux runner in a Docker container. The row used to give the machine's own system
 * alone, so a Mac read as offering macOS runners when every runner on it is a Linux container (0.8.3). An offering
 * this release cannot start, or one the host no longer reports, is not what it runs.
 */
export const hostRuns = (host: Pick<HostView, 'offerings'>): string => {
  const kinds = host.offerings
    .filter((offering) => offering.known && offering.withdrawnAt === null)
    .map((offering) => `${OS[offering.os] ?? offering.os} ${ARCH[offering.arch] ?? offering.arch} ${MANY[offering.method] ?? offering.method}`)
  return kinds.length > 0 ? [...new Set(kinds)].join(', ') : 'no runners offered'
}

/** "Linux ARM64 in a container", from what the host measured. */
export const offeringTitle = (offering: Pick<OfferingView, 'os' | 'arch' | 'method'>): string =>
  `${OS[offering.os] ?? offering.os} ${ARCH[offering.arch] ?? offering.arch} ${METHOD[offering.method] ?? `by ${offering.method}`}`

/** A `runs-on` line for a list of labels. */
export const runsOn = (labels: string[]): string => `runs-on: [${labels.join(', ')}]`

/** The labels that name a kind of runner on any host: `self-hosted`, the operating system and the architecture. */
export const kindLabels = (offering: Pick<OfferingView, 'labels'>): string[] => offering.labels.slice(0, 3)
