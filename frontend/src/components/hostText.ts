import { kindOnHostLabels } from '../../../shared/offerings'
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
const METHOD: Record<string, string> = { 'docker-container': 'in a container', 'tart-vm': 'in a virtual machine', 'sbx-sandbox': 'engine runner (Docker Sandboxes)' }

const MANY: Record<string, string> = { 'docker-container': 'Docker', 'tart-vm': 'VM', 'sbx-sandbox': 'engine' }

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

type Kind = Pick<OfferingView, 'offering' | 'labels' | 'known'>

/** The other kinds of runner this release can start on the same host. One the host no longer reports counts: it can come back. */
export const siblings = (host: Pick<HostView, 'offerings'>, offering: Pick<OfferingView, 'offering'>): OfferingView[] =>
  // An engine kind is not one of them: its runners carry none of the host's labels, so it is no reason to name more.
  host.offerings.filter((other) => other.known && other.offering !== offering.offering && other.engine === undefined)

/** The licence constraint of engine runners in Docker Sandboxes, said wherever the kind is shown as on (013 FR-046). */
export const SBX_LICENCE = "Docker's terms accepted for now; not for commercial or multi-tenant use until re-read."

/** What macOS guests may be used for, said wherever the kind is shown (005 FR-027). */
export const MACOS_OWN_USE = "For the Mac owner's own development and testing only; at most two guests on one Mac."

/**
 * The labels that name a kind of runner on any host: `self-hosted`, the operating system and the architecture — and the
 * method too where the same host has another kind with that system and architecture, which those three would not tell apart.
 */
export const kindLabels = (offering: Kind, others: Kind[] = []): string[] => {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const twin = others.some((other) => same(other.labels[1] ?? '', offering.labels[1] ?? '') && same(other.labels[2] ?? '', offering.labels[2] ?? ''))
  return offering.labels.slice(0, twin ? 4 : 3)
}

/**
 * What a job names besides `self-hosted` and a label of the host (its own, or an extra one) to get this kind of runner
 * there: nothing where the host has one kind; the three measured labels where it has several, because every runner of
 * the host carries the host's labels whatever it runs (issue #59).
 */
export const kindOnHost = (offering: Kind, others: Kind[]): string[] => kindOnHostLabels(offering.labels.slice(1, 4), others.length)

/** One word for a kind among the others on its host, for a row: the method where the methods differ, else the system. */
export const offeringShort = (offering: Pick<OfferingView, 'os' | 'method'>, all: Array<Pick<OfferingView, 'os' | 'method'>>): string =>
  new Set(all.map((other) => other.method)).size === all.length ? (MANY[offering.method] ?? offering.method) : (OS[offering.os] ?? offering.os)

/** Said of a kind whose method did not answer when its host last listed what it runs (issue #59): its runners are as last known. */
export const cannotAskText = (host: Pick<HostView, 'name'>): string => `${host.name} could not ask what runs this kind at its last list: its runners are as last known, not confirmed.`
