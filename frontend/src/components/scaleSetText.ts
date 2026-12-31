import type { ScaleSetView } from '../../../shared/snapshot'

/**
 * Why no runner can be started for a scale set now, in the words a host's own row uses for the same thing: the
 * host that offers its kind is drained for an update of its worker (or restarting on it), or the kind is held there.
 */
export const noHostText = (set: Pick<ScaleSetView, 'noHostBecause'>): string =>
  set.noHostBecause === 'updating' ? 'no host: draining for an update' : set.noHostBecause === 'held' ? 'no host: its kind is held' : 'no host'
