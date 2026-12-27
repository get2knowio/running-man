import type { HostView, OfferingView } from '../../../shared/snapshot'

/** What a host is called in a sentence. Chosen from the operating system its worker measured, never from its name. */
export const hostNoun = (host: Pick<HostView, 'os'> | null | undefined): 'Mac' | 'host' => (host?.os === 'darwin' ? 'Mac' : 'host')

/** The operating system of the machine itself, as measured; a worker older than 0.6.0 does not say, and ran only on macOS. */
export const hostOs = (host: Pick<HostView, 'os'>): string => (host.os === 'linux' ? 'Linux' : host.os === 'darwin' ? 'macOS' : 'macOS (its worker is too old to say)')

const OS: Record<string, string> = { linux: 'Linux', macos: 'macOS', windows: 'Windows' }
const ARCH: Record<string, string> = { arm64: 'ARM64', x64: 'x64' }
const METHOD: Record<string, string> = { 'docker-container': 'in a container', 'tart-vm': 'in a virtual machine' }

/** "Linux ARM64 in a container", from what the host measured. */
export const offeringTitle = (offering: Pick<OfferingView, 'os' | 'arch' | 'method'>): string =>
  `${OS[offering.os] ?? offering.os} ${ARCH[offering.arch] ?? offering.arch} ${METHOD[offering.method] ?? `by ${offering.method}`}`

/** A `runs-on` line for a list of labels. */
export const runsOn = (labels: string[]): string => `runs-on: [${labels.join(', ')}]`

/** The labels that name a kind of runner on any host: `self-hosted`, the operating system and the architecture. */
export const kindLabels = (offering: Pick<OfferingView, 'labels'>): string[] => offering.labels.slice(0, 3)
